#!/bin/bash

source /app/scripts/on-demand-common.sh

curl -sf http://localhost:8080/health > /dev/null || exit 1

PLAYLIST=/tmp/hls/stream.m3u8
LIVE_PLAYLIST=/tmp/hls/live/stream.m3u8

if [ ! -f /tmp/hls-publisher.pid ] || ! kill -0 "$(cat /tmp/hls-publisher.pid)" 2>/dev/null; then
  exit 1
fi
[ -s "$PLAYLIST" ] || exit 1
PUBLIC_MAX_AGE=$(awk -v segment="${HLS_SEGMENT_DURATION:-4}" 'BEGIN {printf "%.0f", segment * 4 + 20}')
[ $(( $(date +%s) - $(stat -c %Y "$PLAYLIST") )) -le "$PUBLIC_MAX_AGE" ] || exit 1

if is_on_demand_enabled; then
  if [ ! -f /tmp/ffmpeg-manager.pid ] || ! kill -0 "$(cat /tmp/ffmpeg-manager.pid)" 2>/dev/null; then
    exit 1
  fi

  if has_recent_hls_activity; then
    if ! is_chromium_running && ! is_browser_starting; then
      exit 1
    fi
    if ! is_ffmpeg_running && ! is_browser_starting; then
      exit 1
    fi
    if { [ ! -f /tmp/automation-watch.pid ] || ! kill -0 "$(cat /tmp/automation-watch.pid)" 2>/dev/null; } && ! is_browser_starting; then
      exit 1
    fi
  fi
else
  if ! is_chromium_running; then
    exit 1
  fi
  if ! is_ffmpeg_running; then
    exit 1
  fi
fi

if is_ffmpeg_running; then
  if [ ! -f "$LIVE_PLAYLIST" ]; then
    if ! is_within_ffmpeg_startup_grace; then
      exit 1
    fi
  elif [ -f /tmp/hls/live-stale ] && ! is_within_ffmpeg_startup_grace; then
    exit 1
  fi
fi

exit 0
