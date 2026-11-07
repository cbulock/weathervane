// The only writer of the public playlist. Capture and fallback clips are private inputs.
const fs = require('node:fs');
const path = require('node:path');

function readSegments(directory) {
  try {
    const lines = fs.readFileSync(path.join(directory, 'stream.m3u8'), 'utf8').split(/\r?\n/);
    const segments = [];
    let duration;
    for (const line of lines) {
      if (line.startsWith('#EXTINF:')) duration = Number(line.slice(8).split(',')[0]);
      else if (line && !line.startsWith('#') && duration > 0) {
        // All producers write flat, local MPEG-TS files. Never expose arbitrary paths.
        if (!/^[a-zA-Z0-9_-]+\.ts$/.test(line)) return [];
        const file = path.join(directory, line);
        const stat = fs.statSync(file);
        if (!stat.size) return [];
        segments.push({ file, duration, key: `${line}:${stat.mtimeMs}:${stat.size}` });
        duration = undefined;
      }
    }
    return segments;
  } catch { return []; }
}

class Publisher {
  constructor({ root, segmentDuration = 4, listSize = 5, now = Date.now, isLiveReady = () => false }) {
    if (!(segmentDuration >= 1) || !Number.isInteger(listSize) || listSize < 3) {
      throw new Error('HLS_SEGMENT_DURATION must be >= 1 and HLS_LIST_SIZE must be an integer >= 3');
    }
    Object.assign(this, { root, segmentDuration, listSize, now, isLiveReady });
    this.entries = [];
    this.retired = [];
    this.nextSequence = 0;
    this.discontinuitySequence = 0;
    this.fallbackIndex = 0;
    this.seenLive = new Set();
    this.lastLiveProgress = this.now();
    this.liveStale = false;
    this.everLive = false;
    this.nextFallbackAt = 0;
    this.targetDuration = Math.ceil(segmentDuration);
    this.listSize = Math.max(listSize, Math.ceil(3 * this.targetDuration / segmentDuration));
    this.wasReady = false;
  }

  append(segment, source, discontinuity) {
    const uri = `published_${this.nextSequence}.ts`;
    try { fs.copyFileSync(segment.file, path.join(this.root, uri)); }
    catch (error) {
      if (error.code === 'ENOENT') return false; // capture can be retired between read and copy
      throw error;
    }
    this.nextSequence++;
    this.entries.push({ uri, source, duration: segment.duration, discontinuity,
      sequence: this.nextSequence - 1 });
    while (this.entries.length > this.listSize) {
      const old = this.entries.shift();
      if (old.discontinuity) this.discontinuitySequence++;
      // RFC 8216: retain removed media for segment duration + longest advertised window.
      this.retired.push({ uri: old.uri, until: this.now() +
        (this.listSize + 2) * this.targetDuration * 1000 });
    }
    return true;
  }

  tick() {
    const now = this.now();
    const ready = this.isLiveReady();
    if (ready && !this.wasReady) this.lastLiveProgress = now;
    this.wasReady = ready;
    const previousSequence = this.nextSequence;
    const live = ready ? readSegments(path.join(this.root, 'live'))
      .filter(segment => Math.round(segment.duration) <= this.targetDuration) : [];
    const fresh = live.filter(segment => !this.seenLive.has(segment.key));
    if (fresh.length) {
      this.lastLiveProgress = now;
      this.liveStale = false;
      // Start near the live edge; on subsequent polls preserve every new segment.
      const incoming = this.entries.at(-1)?.source === 'live' ? fresh : fresh.slice(-2);
      for (const segment of incoming) {
        this.append(segment, 'live', this.entries.at(-1)?.source !== 'live');
      }
      this.everLive = true;
      // Bound deduplication memory while retaining the complete current capture window.
      this.seenLive = new Set(live.map(segment => segment.key));
    } else if (now - this.lastLiveProgress >= Math.max(20, 3 * this.segmentDuration) * 1000) {
      this.liveStale = ready;
    }

    // Bridge missing media before the viewer's buffer empties; browser restart has
    // a separate, longer threshold to avoid restarting on a brief capture delay.
    const wantFallback = !live.length || this.liveStale ||
      now - this.lastLiveProgress >= (1.5 * this.segmentDuration + 0.5) * 1000;
    if (wantFallback && (now >= this.nextFallbackAt || !this.entries.length)) {
      const source = this.everLive ? 'reconnecting' : 'loading';
      const clips = readSegments(path.join(this.root, source));
      if (!clips.length) throw new Error(`No playable ${source} clip`);
      const count = this.entries.length ? 1 : this.listSize;
      for (let i = 0; i < count; i++) {
        const index = this.fallbackIndex++ % clips.length;
        this.append(clips[index], source, this.entries.at(-1)?.source !== source || index === 0);
      }
      this.nextFallbackAt = now + this.entries.at(-1).duration * 1000;
    }

    const body = ['#EXTM3U', '#EXT-X-VERSION:3', `#EXT-X-TARGETDURATION:${this.targetDuration}`,
      `#EXT-X-MEDIA-SEQUENCE:${this.entries[0].sequence}`,
      `#EXT-X-DISCONTINUITY-SEQUENCE:${this.discontinuitySequence}`];
    for (const entry of this.entries) {
      if (entry.discontinuity) body.push('#EXT-X-DISCONTINUITY');
      body.push(`#EXTINF:${entry.duration.toFixed(6)},`, entry.uri);
    }
    if (this.nextSequence !== previousSequence) {
      fs.writeFileSync(path.join(this.root, 'stream.m3u8.tmp'), body.join('\n') + '\n');
      fs.renameSync(path.join(this.root, 'stream.m3u8.tmp'), path.join(this.root, 'stream.m3u8'));
    }
    for (const entry of this.retired.filter(entry => now >= entry.until)) {
      fs.rmSync(path.join(this.root, entry.uri), { force: true });
    }
    this.retired = this.retired.filter(entry => now < entry.until);
  }
}

function running(pidfile) {
  try { process.kill(Number(fs.readFileSync(pidfile, 'utf8').trim()), 0); return true; }
  catch { return false; }
}

if (require.main === module) {
  const root = fs.realpathSync('/tmp/hls');
  const publisher = new Publisher({ root,
    segmentDuration: Number(process.env.HLS_SEGMENT_DURATION || 4),
    listSize: Number(process.env.HLS_LIST_SIZE || 5),
    isLiveReady: () => fs.existsSync('/tmp/retrocast-ready') &&
      ['/tmp/chromium.pid', '/tmp/automation-watch.pid', '/tmp/ffmpeg.pid'].every(running) });
  const tick = () => {
    publisher.tick();
    const stale = path.join(root, 'live-stale');
    if (publisher.liveStale) fs.writeFileSync(stale, 'stale\n');
    else fs.rmSync(stale, { force: true });
  };
  tick();
  setInterval(tick, 250);
}

module.exports = { Publisher, readSegments };
