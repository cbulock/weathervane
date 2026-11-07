const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Publisher } = require('../scripts/hls-publisher');

function fixture(t) {
  fs.mkdirSync(path.join(__dirname, '.tmp'), { recursive: true });
  const root = fs.mkdtempSync(path.join(__dirname, '.tmp', 'weathervane-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const kind of ['loading', 'reconnecting', 'live']) {
    fs.mkdirSync(path.join(root, kind));
    fs.writeFileSync(path.join(root, kind, 'clip.ts'), kind);
    fs.writeFileSync(path.join(root, kind, 'stream.m3u8'), '#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4,\nclip.ts\n');
  }
  let now = 100000;
  let ready = false;
  const publisher = new Publisher({ root, segmentDuration: 4, listSize: 3,
    now: () => now, isLiveReady: () => ready });
  return { root, publisher, tick(seconds = 4) { now += seconds * 1000; publisher.tick(); },
    ready(value) { ready = value; },
    playlist() { return fs.readFileSync(path.join(root, 'stream.m3u8'), 'utf8'); } };
}

test('seeds a playable loading window and keeps identities and sequence advancing', t => {
  const f = fixture(t);
  f.publisher.tick();
  const first = f.playlist();
  assert.match(first, /#EXT-X-MEDIA-SEQUENCE:0/);
  assert.equal(f.publisher.entries.length, 3);
  assert.doesNotMatch(first, /ENDLIST/);
  const old = f.publisher.entries[0].uri;
  f.tick();
  assert.match(f.playlist(), /#EXT-X-MEDIA-SEQUENCE:1/);
  assert.notEqual(f.publisher.entries.at(-1).uri, old);
  assert.ok(fs.existsSync(path.join(f.root, old)), 'buffered segment remains available');
  for (let i = 0; i < 30; i++) f.tick();
  assert.ok(!fs.existsSync(path.join(f.root, old)), 'expired segment removed');
  assert.ok(fs.readdirSync(f.root).filter(name => name.endsWith('.ts')).length < 15);
  assert.ok(!fs.existsSync(path.join(f.root, 'stream.m3u8.tmp')));
});

test('switches loading/live/reconnecting/live without resetting sequence', t => {
  const f = fixture(t); f.publisher.tick(); f.ready(true); f.tick();
  assert.equal(f.publisher.entries.at(-1).source, 'live');
  assert.equal(f.publisher.entries.at(-1).discontinuity, true);
  f.ready(false); f.tick();
  assert.equal(f.publisher.entries.at(-1).source, 'reconnecting');
  f.ready(true);
  fs.writeFileSync(path.join(f.root, 'live', 'new.ts'), 'new live');
  fs.writeFileSync(path.join(f.root, 'live', 'stream.m3u8'), '#EXTM3U\n#EXTINF:4,\nnew.ts\n');
  f.tick();
  assert.equal(f.publisher.entries.at(-1).source, 'live');
  assert.match(f.playlist(), /#EXT-X-MEDIA-SEQUENCE:3/);
  assert.match(f.playlist(), /#EXT-X-DISCONTINUITY-SEQUENCE:\d+/);
});

test('a stalled live playlist falls back without publishing duplicate live media', t => {
  const f = fixture(t); f.publisher.tick(); f.ready(true); f.tick();
  f.tick(); f.tick();
  assert.equal(f.publisher.entries.at(-1).source, 'reconnecting', 'bridge the gap before the viewer buffer drains');
  assert.equal(f.publisher.liveStale, false, 'browser restart uses the longer stale threshold');
  for (let i = 0; i < 6; i++) f.tick();
  assert.equal(f.publisher.entries.at(-1).source, 'reconnecting');
  assert.equal(f.publisher.liveStale, true);
});

test('does not advertise partial segments or escape the private spool', t => {
  const f = fixture(t); f.publisher.tick(); f.ready(true);
  fs.writeFileSync(path.join(f.root, 'live', 'stream.m3u8'), '#EXTM3U\n#EXTINF:4,\nmissing.ts\n');
  f.tick(); assert.notEqual(f.publisher.entries.at(-1).source, 'live');
  fs.writeFileSync(path.join(f.root, 'live', 'stream.m3u8'), '#EXTM3U\n#EXTINF:4,\n../loading/clip.ts\n');
  f.tick(); assert.notEqual(f.publisher.entries.at(-1).source, 'live');
});

test('leaves the playlist untouched between updates and gives a late browser a full startup grace', t => {
  const f = fixture(t); f.publisher.tick();
  const playlist = path.join(f.root, 'stream.m3u8');
  fs.utimesSync(playlist, 1, 1);
  f.tick(0.25);
  assert.equal(fs.statSync(playlist).mtimeMs, 1000);
  f.tick(60);
  fs.writeFileSync(path.join(f.root, 'live', 'stream.m3u8'), '#EXTM3U\n');
  f.ready(true); f.tick();
  assert.equal(f.publisher.liveStale, false, 'first live segments have time to arrive');
  for (let i = 0; i < 5; i++) f.tick();
  assert.equal(f.publisher.liveStale, true);
});

test('keeps the target duration fixed and counts discontinuities removed from the window', t => {
  const f = fixture(t); f.publisher.tick();
  const target = f.playlist().match(/#EXT-X-TARGETDURATION:(\d+)/)[1];
  f.tick(); f.tick();
  assert.equal(f.playlist().match(/#EXT-X-TARGETDURATION:(\d+)/)[1], target);
  assert.match(f.playlist(), /#EXT-X-DISCONTINUITY-SEQUENCE:2/);
});
