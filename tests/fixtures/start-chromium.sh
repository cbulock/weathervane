#!/bin/bash
# Deterministic lifecycle fixture; production integration tests use real Chromium.
[ ! -f /tmp/fail-browser ] || exit 1
sleep 100000 &
echo $! > /tmp/chromium.pid
