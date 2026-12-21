#!/bin/bash
# Starts a SECOND AutoFill Desk, hidden, to read the student's past courses on their own portal into
# private test material (docs/live-testing.md "Past courses"): its own data folder and dev-harness
# port, the app's own browser on the portal, and no window on screen except the portal's sign-in
# window, where the student signs in themselves. The student's own app, data folder and sign-in are
# not read or changed.
#
#   PAST_COURSES_PORTAL=https://lms.example.edu/ PAST_COURSES_DATA=<a new folder> bash apps/desktop/scripts/past-courses/app.sh
#   SKIP_BUILD=1 ...   (the app is already built)
#
# Stop it with kill $(lsof -ti tcp:<port> -sTCP:LISTEN), then delete its data folder: the folder
# holds the signed-in session.
set -euo pipefail

PORTAL="${PAST_COURSES_PORTAL:?set PAST_COURSES_PORTAL to the portal home, e.g. https://lms.example.edu/}"
DATA="${PAST_COURSES_DATA:?set PAST_COURSES_DATA to a new folder for this app}"
PORT="${PAST_COURSES_HARNESS_PORT:-17973}"
ROOT="$(cd "$(dirname "$0")/../../../.." && pwd)"
HARNESS="http://127.0.0.1:$PORT"

case "$PORTAL" in https://*) ;; *) echo "PAST_COURSES_PORTAL must be an https address."; exit 1 ;; esac
if curl -s --max-time 2 "$HARNESS/health" > /dev/null 2>&1; then echo "An app already answers on port $PORT."; exit 1; fi

mkdir -p "$DATA"
chmod 700 "$DATA"
[ -f "$DATA/config.json" ] || printf '{"portalHomeUrl":"%s","browserTransport":"app-browser"}\n' "$PORTAL" > "$DATA/config.json"

cd "$ROOT"
[ "${SKIP_BUILD:-}" = "1" ] || npm run build:desktop > "$DATA/app-build.log" 2>&1

# Hidden (hidden-mode.ts) with the sign-in window as its one exception (browser/hidden-sign-in.ts);
# submitting stays off, and no AI key is set in a new data folder
env -u ELECTRON_RUN_AS_NODE -u AUTOFILL_DEV_ALLOW_SUBMIT -u MOCK_SOLVER -u MOCK_BROWSER \
  AUTOFILL_HIDDEN=1 AUTOFILL_HIDDEN_SHOW_SIGN_IN=1 \
  AUTOFILL_DEV_USER_DATA="$DATA" AUTOFILL_DELIVERABLES_DIR="$DATA/deliverables" \
  DEV_HARNESS=1 DEV_HARNESS_PORT="$PORT" \
  node_modules/.bin/electron apps/desktop > "$DATA/app.log" 2>&1 &

for _ in $(seq 1 60); do
  curl -s --max-time 2 "$HARNESS/health" > /dev/null 2>&1 && break
  sleep 1
done
curl -s --max-time 2 "$HARNESS/health" > /dev/null 2>&1 || { echo "The app did not start (see $DATA/app.log)."; exit 1; }

state() { curl -s --max-time 90 "$HARNESS/browser/sign-in?check=1" | python3 -c "import json,sys; print(json.load(sys.stdin).get('signIn',{}).get('state'))"; }
if [ "$(state)" = "signed-in" ]; then
  echo "Signed in already."
else
  curl -s --max-time 30 -X POST -H 'Content-Type: application/json' -d '{}' "$HARNESS/browser/sign-in" > /dev/null
  echo "The portal's sign-in window is open: sign in there, then check with: curl -s '$HARNESS/browser/sign-in?check=1'"
fi
echo "Past-course app: harness $HARNESS · data $DATA · log $DATA/app.log · stop: kill \$(lsof -ti tcp:$PORT -sTCP:LISTEN)"
