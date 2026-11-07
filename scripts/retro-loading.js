// Local, deterministic raster artwork: no browser, remote assets or font downloads.
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');

const FONT = {
  A: ['01110','10001','10001','11111','10001','10001','10001'],
  C: ['01111','10000','10000','10000','10000','10000','01111'],
  E: ['11111','10000','10000','11110','10000','10000','11111'],
  F: ['11111','10000','10000','11110','10000','10000','10000'],
  G: ['01111','10000','10000','10111','10001','10001','01111'],
  H: ['10001','10001','10001','11111','10001','10001','10001'],
  I: ['111','010','010','010','010','010','111'],
  L: ['10000','10000','10000','10000','10000','10000','11111'],
  N: ['10001','11001','11001','10101','10011','10011','10001'],
  O: ['01110','10001','10001','10001','10001','10001','01110'],
  P: ['11110','10001','10001','11110','10000','10000','10000'],
  R: ['11110','10001','10001','11110','10100','10010','10001'],
  S: ['01111','10000','10000','01110','00001','00001','11110'],
  T: ['11111','00100','00100','00100','00100','00100','00100'],
  U: ['10001','10001','10001','10001','10001','10001','01110'],
  V: ['10001','10001','10001','10001','10001','01010','00100'],
  W: ['10001','10001','10001','10101','10101','10101','01010'],
  Y: ['10001','10001','01010','00100','00100','00100','00100'],
  '.': ['0','0','0','0','0','1','1'],
  ' ': ['000','000','000','000','000','000','000'],
};

function frame(phase, reconnecting = false, width = 640, height = 480) {
  const pixels = Buffer.alloc(width * height * 3);
  const sx = width / 640, sy = height / 480;
  function rect(x, y, w, h, color) {
    for (let py = Math.max(0, Math.floor(y * sy)); py < Math.min(height, Math.ceil((y + h) * sy)); py++) {
      for (let px = Math.max(0, Math.floor(x * sx)); px < Math.min(width, Math.ceil((x + w) * sx)); px++) {
        const i = (py * width + px) * 3;
        pixels[i] = color[0]; pixels[i + 1] = color[1]; pixels[i + 2] = color[2];
      }
    }
  }
  for (let y = 0; y < height; y++) {
    const shade = y / height;
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 3;
      pixels[i] = 7 + shade * 12;
      pixels[i + 1] = 22 + shade * 49;
      pixels[i + 2] = 74 + shade * 65;
    }
  }
  // Layered ellipsoids give the clouds a shaded, early computer graphics appearance.
  for (const [baseX, baseY, scale] of [[-80,100,1.4],[280,63,1],[450,383,1.5],[-100,380,0.9]]) {
    const cx = baseX + Math.sin(phase * Math.PI * 2) * 28;
    for (const [dx, dy, rx, ry] of [[0,20,100,27],[45,0,52,44],[-34,4,47,36],[87,17,48,25]]) {
      const centerX = cx + dx * scale, centerY = baseY + dy * scale;
      for (let y = Math.max(0, Math.floor((centerY - ry * scale) * sy)); y < Math.min(height, (centerY + ry * scale) * sy); y++) {
        for (let x = Math.max(0, Math.floor((centerX - rx * scale) * sx)); x < Math.min(width, (centerX + rx * scale) * sx); x++) {
          const distance = ((x / sx - centerX) / (rx * scale)) ** 2 + ((y / sy - centerY) / (ry * scale)) ** 2;
          if (distance > 1) continue;
          const alpha = Math.min(0.76, (1 - distance) * 4);
          const light = 155 + 65 * (1 - (y / sy - centerY + ry * scale) / (ry * scale * 2));
          const i = (y * width + x) * 3;
          for (let c = 0; c < 3; c++) pixels[i + c] = pixels[i + c] * (1 - alpha) + (light + c * 12) * alpha;
        }
      }
    }
  }
  rect(47,158,552,205,[2,10,37]);
  rect(40,150,552,205,[91,222,246]);
  rect(43,153,546,199,[36,94,169]);
  rect(48,158,536,189,[10,39,105]);
  rect(48,158,536,3,[98,152,211]);
  rect(48,344,536,3,[3,20,65]);
  rect(65,216,502,2,[70,170,215]);
  function text(value, y, size, color) {
    const glyphs = [...value].map(letter => FONT[letter]);
    const textWidth = glyphs.reduce((sum, glyph) => sum + (glyph[0].length + 1) * size, -size);
    let x = (640 - textWidth) / 2;
    for (const glyph of glyphs) {
      glyph.forEach((row, gy) => [...row].forEach((bit, gx) => {
        if (bit === '1') {
          rect(x + gx * size + 2, y + gy * size + 2, size, size, [1,12,43]);
          rect(x + gx * size, y + gy * size, size, size, color);
        }
      }));
      x += (glyph[0].length + 1) * size;
    }
  }
  text('WEATHERVANE', 178, 4, [249,237,170]);
  text(reconnecting ? 'RECONNECTING YOUR' : 'PREPARING YOUR', 240, 3, [224,241,255]);
  text('LOCAL FORECAST...', 271, 3, [224,241,255]);
  for (let n = 0; n < 12; n++) {
    rect(178 + n * 24, 313, 17, 10, n === Math.floor(phase * 48) % 12 ? [250,233,150] : [41,105,160]);
  }
  text('LOCAL WEATHER', 424, 2, [142,193,228]);
  for (let y = 0; y < height; y += 3) {
    for (let x = 0; x < width * 3; x++) pixels[y * width * 3 + x] *= 0.95;
  }
  return pixels;
}

async function generate(root) {
  const width = Number(process.env.SCREEN_WIDTH || 640), height = Number(process.env.SCREEN_HEIGHT || 480);
  const fps = Number(process.env.FRAMERATE || 15), segment = Number(process.env.HLS_SEGMENT_DURATION || 4);
  if (![width, height, fps, segment].every(n => Number.isFinite(n) && n > 0) || width % 2 || height % 2 || segment < 1) {
    throw new Error('Loading video requires positive dimensions/fps, even dimensions and segment duration >= 1');
  }
  const duration = segment * 5;
  for (const kind of ['loading', 'reconnecting']) {
    const directory = path.join(root, kind);
    fs.mkdirSync(directory, { recursive: true });
    const encoder = spawn(process.env.FFMPEG_BIN || 'ffmpeg', ['-y', '-v', 'error', '-f', 'rawvideo',
      '-pixel_format', 'rgb24', '-video_size', `${width}x${height}`, '-framerate', String(fps), '-i', 'pipe:0',
      '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo', '-t', String(duration),
      '-c:v', 'libx264', '-preset', 'ultrafast', '-profile:v', 'main', '-level', '4.0',
      '-pix_fmt', 'yuv420p', '-b:v', process.env.VIDEO_BITRATE || '1200k',
      '-g', String(Math.round(fps * segment)), '-sc_threshold', '0',
      '-force_key_frames', `expr:gte(t,n_forced*${segment})`,
      '-c:a', 'aac', '-b:a', process.env.AUDIO_BITRATE || '128k',
      '-f', 'hls', '-hls_time', String(segment), '-hls_list_size', '0',
      '-hls_segment_filename', path.join(directory, 'clip_%03d.ts'), path.join(directory, 'stream.m3u8')],
    { stdio: ['pipe', 'inherit', 'inherit'] });
    let failure;
    encoder.on('error', error => { failure = error; });
    encoder.stdin.on('error', error => { failure = error; });
    const closed = once(encoder, 'close');
    for (let n = 0; n < Math.ceil(duration * fps); n++) {
      if (failure || encoder.exitCode !== null) break;
      if (!encoder.stdin.write(frame(n / (duration * fps), kind === 'reconnecting', width, height))) {
        await Promise.race([once(encoder.stdin, 'drain'), closed.then(() => { throw new Error('Encoder stopped'); })]);
      }
    }
    encoder.stdin.end();
    const [code] = await closed;
    if (failure || code !== 0) throw failure || new Error(`Loading encoder exited ${code}`);
  }
}

if (require.main === module) {
  if (process.argv[2] === '--frame') {
    const file = process.argv[3];
    fs.writeFileSync(file, Buffer.concat([Buffer.from('P6\n640 480\n255\n'), frame(0.2)]));
  } else generate(process.argv[2] || '/tmp/hls').catch(error => { console.error(error); process.exit(1); });
}
module.exports = { frame, generate };
