// Uses the exact iptv-web player module and hls.js from the adjacent checkout.
// A local proxy with the gateway's /media/stream/... URL shape avoids production changes.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { execFileSync, spawn } = require('node:child_process');
const viewer = process.env.IPTV_WEB_ROOT || path.resolve(__dirname, '../../iptv-web');
const image = process.env.WEATHERVANE_TEST_IMAGE || 'weathervane-loading:test';
function docker(...args) { return execFileSync('docker', args, { encoding: 'utf8', timeout: 30000 }).trim(); }
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

test('iptv-web player stays playing through loading, live, browser recovery and frozen capture', {
  timeout: 180000,
  skip: !fs.existsSync(path.join(viewer, 'node_modules/hls.js/dist/hls.js')) && 'Requires adjacent iptv-web dependencies',
}, async () => {
  const name = `weathervane-browser-${process.pid}`;
  let server;
  try {
    docker('run', '-d', '--rm', '--name', name, '--shm-size', '1g', '-p', '127.0.0.1::8080',
      '--mount', `type=bind,source=${path.resolve(__dirname, 'fixtures/start-chromium.sh')},target=/app/scripts/start-chromium.sh,readonly`,
      '--mount', `type=bind,source=${path.resolve(__dirname, 'fixtures/setup-weather.js')},target=/app/automation/setup-weather.js,readonly`,
      '-e', 'HLS_SEGMENT_DURATION=2', '-e', 'HLS_LIST_SIZE=3', image);
    const port = docker('port', name, '8080/tcp').split(':').at(-1);
    let available = false;
    for (let n = 0; n < 80; n++) {
      try { available = (await fetch(`http://127.0.0.1:${port}/health`)).ok; } catch {}
      if (available) break;
      await sleep(500);
    }
    assert.ok(available, 'nginx ready');
    server = http.createServer(async (req, res) => {
      try {
        const route = req.url.split('?')[0];
        if (route.startsWith('/media/stream/weathervane/')) {
          const resource = path.posix.basename(route);
          const upstream = await fetch(`http://127.0.0.1:${port}/hls/${resource}`);
          res.writeHead(upstream.status, { 'Content-Type': upstream.headers.get('content-type'), 'Cache-Control': 'no-store' });
          res.end(Buffer.from(await upstream.arrayBuffer()));
        } else if (route === '/hls.js') {
          res.setHeader('Content-Type', 'text/javascript');
          res.end(fs.readFileSync(path.join(viewer, 'node_modules/hls.js/dist/hls.mjs')));
        } else if (['/browser-player.mjs', '/playback.mjs', '/guide.mjs'].includes(route)) {
          res.setHeader('Content-Type', 'text/javascript');
          res.end(fs.readFileSync(path.join(viewer, 'lib', route.slice(1))));
        } else {
          res.setHeader('Content-Type', 'text/html');
          res.end(`<video muted style="width:640px;height:480px"></video>
            <script type="importmap">{"imports":{"hls.js":"/hls.js"}}</script>
            <script type="module">
            import {openBrowserPlayer} from '/browser-player.mjs';
            window.failures=[]; window.stalls=0; window.started=0;
            window.dispose=await openBrowserPlayer(document.querySelector('video'), {
              channel:{formatHint:'hls',streamUrl:'/media/stream/weathervane/stream.m3u8'},
              compatible:false, signal:new AbortController().signal,
              fail:e=>window.failures.push(e), playing:()=>window.started++, paused:()=>{},
              blocked:()=>window.failures.push('autoplay blocked'), stalled:()=>window.stalls++});
            </script>`);
        }
      } catch (error) { res.writeHead(500); res.end(String(error)); }
    });
    await new Promise(resolve => server.listen(0, '0.0.0.0', resolve));
    const url = `http://host.docker.internal:${server.address().port}`;
    const script = `
      const fs=require('fs'), {execFileSync}=require('child_process');
      const p=require('puppeteer-core');
      const sleep=ms=>new Promise(r=>setTimeout(r,ms));
      (async()=>{
        const b=await p.launch({executablePath:'/usr/bin/chromium',headless:true,
          args:['--no-sandbox','--autoplay-policy=no-user-gesture-required']});
        try {
          const page=await b.newPage(); const errors=[]; page.on('pageerror',e=>errors.push(e.message));
          await page.goto(${JSON.stringify(url)});
          await page.waitForFunction(()=>document.querySelector('video').currentTime>0.5,{timeout:30000});
          await page.screenshot({path:'/tmp/loading-viewer.png'});
          for(let n=0;n<60&&!fs.existsSync('/tmp/hls/live/stream.m3u8');n++) await sleep(500);
          if(!fs.existsSync('/tmp/hls/live/stream.m3u8')) throw Error('No live capture');
          await sleep(8000);
          const initial=await page.$eval('video',v=>v.currentTime);
          execFileSync('bash',['-c','touch /tmp/fail-browser; kill $(cat /tmp/chromium.pid)']);
          await sleep(8000); fs.unlinkSync('/tmp/fail-browser');
          await sleep(20000);
          execFileSync('bash',['-c','kill -STOP $(cat /tmp/ffmpeg.pid)']);
          await sleep(30000);
          const result=await page.evaluate(()=>({failures,stalls,started,time:document.querySelector('video').currentTime}));
          result.errors=errors; result.initial=initial;
          console.log(JSON.stringify(result));
        } finally {await b.close();}
      })().catch(e=>{console.error(e);process.exit(1)});`;
    const output = await new Promise((resolve, reject) => {
      const child = spawn('docker', ['exec', '-w', '/app/automation', name, 'node', '-e', script]);
      let stdout = '', stderr = '';
      child.stdout.on('data', chunk => { stdout += chunk; });
      child.stderr.on('data', chunk => { stderr += chunk; });
      child.on('error', reject);
      child.on('close', code => code === 0 ? resolve(stdout) : reject(new Error(stderr)));
    });
    const result = JSON.parse(output.trim());
    assert.deepEqual(result.errors, []);
    assert.deepEqual(result.failures, []);
    assert.equal(result.stalls, 0);
    assert.ok(result.time > result.initial + 45, JSON.stringify(result));
    fs.mkdirSync(path.resolve(__dirname, '../.preview'), { recursive: true });
    docker('cp', `${name}:/tmp/loading-viewer.png`, path.resolve(__dirname, '../.preview/loading-viewer.png'));
  } finally {
    if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
    try { docker('rm', '-f', name); } catch {}
  }
});
