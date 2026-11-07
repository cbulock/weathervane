const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const image = process.env.WEATHERVANE_TEST_IMAGE || 'weathervane-loading:test';
const name = `weathervane-loading-${process.pid}`;
function docker(...args) {
  return execFileSync('docker', args, { encoding: 'utf8', timeout: 30000 }).trim();
}
function inside(command) { return docker('exec', name, 'bash', '-c', command); }
async function waitFor(check, timeout = 40000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try { if (check()) return; } catch { /* processes starting/stopping */ }
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  assert.fail('Timed out waiting for container state');
}
function publicWindow() {
  const manifest = inside('curl -fsS http://localhost:8080/hls/stream.m3u8');
  assert.doesNotMatch(manifest, /ENDLIST/);
  for (const uri of manifest.split('\n').filter(line => line.endsWith('.ts'))) {
    inside(`curl -fsS http://localhost:8080/hls/${uri} > /dev/null`);
  }
  return Number(manifest.match(/MEDIA-SEQUENCE:(\d+)/)[1]);
}

test('cold start, failed startup, capture failure, retry, idle and wake keep playable public media', { timeout: 240000 }, async () => {
  try {
    docker('run', '-d', '--rm', '--name', name, '--shm-size', '1g',
      '--mount', `type=bind,source=${path.resolve(__dirname, 'fixtures/start-chromium.sh')},target=/app/scripts/start-chromium.sh,readonly`,
      '--mount', `type=bind,source=${path.resolve(__dirname, 'fixtures/setup-weather.js')},target=/app/automation/setup-weather.js,readonly`,
      '-e', 'FFMPEG_IDLE_TIMEOUT=8', '-e', 'FFMPEG_MANAGER_POLL_INTERVAL=1',
      '-e', 'HLS_SEGMENT_DURATION=2', '-e', 'HLS_LIST_SIZE=3', image);
    await waitFor(() => inside('curl -fsS http://localhost:8080/health') === 'OK');
    inside('touch /tmp/fail-browser');
    const first = publicWindow();
    await waitFor(() => docker('logs', name).includes('Browser startup failed; retrying in 5s'));
    assert.ok(publicWindow() > first);
    inside('rm /tmp/fail-browser');
    await waitFor(() => {
      publicWindow();
      return inside('test -s /tmp/hls/live/stream.m3u8 && echo live') === 'live';
    });
    assert.equal(inside('bash /app/scripts/healthcheck.sh && echo healthy'), 'healthy');
    const beforeFailure = publicWindow();
    inside('touch /tmp/fail-browser; kill $(cat /tmp/chromium.pid)');
    await waitFor(() => {
      publicWindow();
      return inside('test ! -f /tmp/retrocast-ready && echo recovery') === 'recovery';
    });
    assert.ok(publicWindow() >= beforeFailure);
    inside('rm /tmp/fail-browser');
    await waitFor(() => {
      publicWindow();
      return inside('test -s /tmp/hls/live/stream.m3u8 && test -f /tmp/retrocast-ready && echo live') === 'live';
    });
    // FFmpeg failure must recover without resetting the public playlist.
    const oldEncoder = inside('cat /tmp/ffmpeg.pid');
    inside('kill $(cat /tmp/ffmpeg.pid)');
    await waitFor(() => {
      publicWindow();
      return inside('cat /tmp/ffmpeg.pid') !== oldEncoder && inside('test -s /tmp/hls/live/stream.m3u8 && echo live') === 'live';
    });
    assert.ok(publicWindow() > beforeFailure);
    // Frozen capture is unhealthy and forces browser recovery while fallback remains playable.
    const beforeFreeze = inside('cat /tmp/chromium.pid');
    inside('kill -STOP $(cat /tmp/ffmpeg.pid)');
    await waitFor(() => {
      publicWindow();
      return inside('cat /tmp/chromium.pid') !== beforeFreeze;
    }, 50000);
    await waitFor(() => inside('test ! -f /tmp/chromium.pid && test ! -f /tmp/ffmpeg.pid && echo idle') === 'idle', 40000);
    assert.equal(inside('bash /app/scripts/healthcheck.sh && echo healthy'), 'healthy');
    const afterIdle = publicWindow();
    assert.ok(afterIdle > first);
    await waitFor(() => {
      publicWindow();
      return inside('test -s /tmp/hls/live/stream.m3u8 && echo live') === 'live';
    });
    assert.equal(inside('curl -s -o /dev/null -w "%{http_code}" http://localhost:8080/hls/live/stream.m3u8'), '404');
    assert.ok(Number(inside('find /tmp/hls -maxdepth 1 -name "published_*.ts" | wc -l')) < 35);
    inside('ffmpeg -v error -i http://localhost:8080/hls/stream.m3u8 -t 6 -f null - >/tmp/decode.log 2>&1');
    // Playable fallback must not conceal a publisher that has stopped advancing.
    inside('kill -STOP $(cat /tmp/hls-publisher.pid); touch -d "2 minutes ago" /tmp/hls/stream.m3u8; if bash /app/scripts/healthcheck.sh; then exit 1; fi; kill -CONT $(cat /tmp/hls-publisher.pid)');
    inside('kill -STOP $(cat /tmp/ffmpeg.pid); kill -TERM $(cat /tmp/ffmpeg-manager.pid)');
    await waitFor(() => !docker('ps', '-q', '--filter', `name=^/${name}$`), 15000);
  } finally {
    try { docker('rm', '-f', name); } catch { /* already removed */ }
  }
});
