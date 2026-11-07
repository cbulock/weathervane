# Retro loading stream implementation

Approved specification: the Retro weather loading stream plan in this chat.

Implement in the existing clean checkout; do not deploy or commit automatically.

- [x] Publisher: write failing deterministic tests for continuous HLS, transitions, retention and stale capture; implement a dependency-free Node publisher with a private live spool.
- [x] Artwork: generate looping retro sky frames and FFmpeg H.264/AAC clips with startup/recovery text; inspect a rendered frame and loop.
- [x] Lifecycle: generate clips and seed the publisher before nginx, supervise it, retry failed browser startup, preserve public segments on capture shutdown, and check live/public health separately.
- [x] Verification: run unit tests, shell syntax checks, image build and Docker lifecycle/decoder tests; verify iptv-web playback when the local runtime/proxy is available.

Defaults: existing HLS timing/output settings; silent audio; stale timeout max(20s, 3 segments); retry backoff 5–60s; no viewer changes. Public media sequence and segment identities never reset during a container lifetime. Public retention is at least the last advertising time plus playlist duration plus segment duration. Loading loop boundaries and source changes carry discontinuities.

Review decisions: bridge missing capture segments after 1.5 segment durations + 0.5 seconds, retaining the longer stale threshold for restarting the browser. This prevents buffer exhaustion during a frozen capture. Use bounded encoder shutdown on both idle and container exit, including resuming suspended encoders before TERM. Production deployment/proxy session verification remains separate; the browser test exercises the actual viewer module through a local proxy.

Verification (2026-11-07): final image `weathervane-loading:test` built successfully; all 12 tests passed (publisher/artwork, deterministic Docker lifecycle and decoder, exact iptv-web player/HLS.js through a local proxy, real Chromium idle/wake, always-on, and captured-page closure). Linux shell syntax and nginx configuration checks passed. Artwork screenshot inspected and both full animation loops encoded/decoded locally. Continuous viewer test reported no terminal errors or stalls across browser recovery and suspended capture. Negative stale-publisher health and suspended-encoder shutdown checks passed. No production deployment or production authenticated gateway verification performed. Intel VAAPI hardware was not available locally.
