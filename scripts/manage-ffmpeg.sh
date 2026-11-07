#!/bin/bash
set -e

source /app/scripts/on-demand-common.sh

mkdir -p /tmp/hls
CURRENT_FFMPEG_PID=
STARTUP_PID=
RETRY_DELAY=5
RETRY_AT=0

stop_startup() {
  if [ -n "${STARTUP_PID}" ]; then
    kill -- "-${STARTUP_PID}" 2>/dev/null || true
    wait "${STARTUP_PID}" 2>/dev/null || true
    STARTUP_PID=
  fi
  rm -f "${BROWSER_START_TS_FILE}"
}

cleanup_manager() {
  stop_startup
  stop_ffmpeg
  stop_browser
}

trap 'exit 0' SIGTERM SIGINT
trap cleanup_manager EXIT

stop_browser() {
  if [ -f /tmp/automation-watch.pid ]; then
    kill "$(cat /tmp/automation-watch.pid)" 2>/dev/null || true
    wait "$(cat /tmp/automation-watch.pid)" 2>/dev/null || true
    rm -f /tmp/automation-watch.pid
  fi

  if is_chromium_running; then
    local pid
    pid=$(cat /tmp/chromium.pid)
    echo "Stopping idle Chromium..."
    kill "${pid}" 2>/dev/null || true
    for _ in $(seq 1 10); do
      if ! kill -0 "${pid}" 2>/dev/null; then
        break
      fi
      sleep 1
    done
    if kill -0 "${pid}" 2>/dev/null; then
      kill -KILL "${pid}" 2>/dev/null || true
    fi
  fi

  rm -f /tmp/chromium.pid "${BROWSER_START_TS_FILE}"
}

start_browser() {
  stop_browser
  date +%s > "${BROWSER_START_TS_FILE}"
  echo "Recent HLS activity detected; starting Chromium..."
  # Own process group so viewer departure cancels startup and all its children.
  setsid timeout --kill-after=5 "${BROWSER_STARTUP_GRACE}" bash -c '
    set -e
    bash /app/scripts/start-chromium.sh
    sleep 5
    cd /app/automation
    node setup-weather.js
    node setup-weather.js --watch &
    echo $! > /tmp/automation-watch.pid
    touch /tmp/retrocast-ready
  ' &
  STARTUP_PID=$!
}

start_ffmpeg() {
  if is_ffmpeg_running; then
    return
  fi

  clear_ffmpeg_state
  clear_hls_stream_artifacts
  # Capture cleanup clears readiness; browser setup has already succeeded here.
  touch /tmp/retrocast-ready
  echo "Recent HLS activity detected; starting FFmpeg..."
  bash /app/scripts/start-ffmpeg.sh &
  local pid=$!
  CURRENT_FFMPEG_PID=${pid}
  echo "${pid}" > /tmp/ffmpeg.pid
  record_ffmpeg_start
}

stop_ffmpeg() {
  if ! is_ffmpeg_running; then
    clear_ffmpeg_state
    clear_hls_stream_artifacts
    return
  fi

  local pid
  pid=$(ffmpeg_pid)
  echo "No recent HLS activity; stopping FFmpeg..."
  # A suspended encoder must be able to receive TERM; never block the supervisor forever.
  kill -CONT "${pid}" 2>/dev/null || true
  kill "${pid}" 2>/dev/null || true
  for _ in $(seq 1 30); do
    kill -0 "${pid}" 2>/dev/null || break
    sleep 0.1
  done
  kill -KILL "${pid}" 2>/dev/null || true
  wait "${pid}" 2>/dev/null || true
  CURRENT_FFMPEG_PID=
  clear_ffmpeg_state
  clear_hls_stream_artifacts
}

echo "Starting stream on-demand manager (idle timeout: ${FFMPEG_IDLE_TIMEOUT}s, poll interval: ${FFMPEG_MANAGER_POLL_INTERVAL}s)..."

while true; do
  if ! is_on_demand_enabled || has_recent_hls_activity; then
    if [ -n "${STARTUP_PID}" ]; then
      if kill -0 "${STARTUP_PID}" 2>/dev/null; then
        sleep "${FFMPEG_MANAGER_POLL_INTERVAL}"
        continue
      fi
      if wait "${STARTUP_PID}"; then
        STARTUP_PID=
        rm -f "${BROWSER_START_TS_FILE}"
      else
        STARTUP_PID=
        rm -f /tmp/retrocast-ready "${BROWSER_START_TS_FILE}"
        stop_browser
        RETRY_AT=$(( $(date +%s) + RETRY_DELAY ))
        echo "Browser startup failed; retrying in ${RETRY_DELAY}s"
        RETRY_DELAY=$(( RETRY_DELAY * 2 ))
        [ "${RETRY_DELAY}" -le 60 ] || RETRY_DELAY=60
      fi
    fi
    if ! is_chromium_running || [ ! -f /tmp/retrocast-ready ] || [ ! -f /tmp/automation-watch.pid ] || ! kill -0 "$(cat /tmp/automation-watch.pid)" 2>/dev/null || [ -f "${HLS_FILES_DIR}/live-stale" ]; then
      rm -f /tmp/retrocast-ready
      stop_ffmpeg
      if [ "$(date +%s)" -ge "${RETRY_AT}" ]; then
        rm -f "${HLS_FILES_DIR}/live-stale"
        start_browser
      fi
    elif ! is_ffmpeg_running; then
      if [ "$(date +%s)" -lt "${RETRY_AT}" ]; then
        sleep "${FFMPEG_MANAGER_POLL_INTERVAL}"
        continue
      fi
      start_ffmpeg
      RETRY_AT=$(( $(date +%s) + RETRY_DELAY ))
    else
      # A failed encoder must not force a browser restart or a rapid retry loop.
      RETRY_DELAY=5
    fi
  else
    stop_startup
    if is_ffmpeg_running; then
      stop_ffmpeg
    else
      clear_ffmpeg_state
      clear_hls_stream_artifacts
    fi
    stop_browser
    RETRY_AT=0
    RETRY_DELAY=5
  fi

  sleep "${FFMPEG_MANAGER_POLL_INTERVAL}"
done
