#!/bin/sh
# Container entrypoint (bash-free image glue): start a virtual display and a
# minimal window manager, then run wdio. The sample plugin's CI does the same;
# the service does not start a display itself.
set -eu
mkdir -p test-results
export DISPLAY=:99
Xvfb "$DISPLAY" -screen 0 1280x1024x24 +extension GLX -noreset >test-results/xvfb.log 2>&1 &
herbstluftwm >/dev/null 2>&1 &
sleep 1
# E2E_SPEC: optional comma-separated spec paths from Test-E2E.ps1 -Spec.
exec npx wdio run ./wdio.conf.mts ${E2E_SPEC:+--spec "$E2E_SPEC"}
