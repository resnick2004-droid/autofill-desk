#!/bin/bash
# Starts a SECOND AutoFill Desk for the local Canvas test bed (docs/live-testing.md "Canvas test bed"):
# its own data folder, its own dev-harness port, the app's own browser pointed at the local Canvas and
# signed in as the invented test student. Nothing of the student's own app is read or changed: not
# their data folder, not their Documents, not their sign-in.
#
#   bash apps/desktop/scripts/testbeds/canvas/app.sh          # build, start, sign the test student in
#   SKIP_BUILD=1 bash apps/desktop/scripts/testbeds/canvas/app.sh
#
# The session starts from Canvas's own one-time session address, asked for with the test student's
# token: no password is typed. Submitting stays off (a run an agent starts is Review First).
set -euo pipefail

DIR="${CANVAS_TESTBED_DIR:-$HOME/canvas-lms-testbed}"
# CANVAS_TESTBED_STUDENT=<label>: a student added with `seed.py --add-student <label>`, on a data
# folder of their own. Unset: the first test student.
WHO="${CANVAS_TESTBED_STUDENT:-}"
SUFFIX="${WHO:+-$WHO}"
DATA="$DIR/app-data$SUFFIX"
TOKEN_FILE="$DIR/student-token$SUFFIX.txt"
PORT="${CANVAS_TESTBED_HARNESS_PORT:-17971}"
BASE="http://localhost:3000"
ROOT="$(cd "$(dirname "$0")/../../../../.." && pwd)"
HARNESS="http://127.0.0.1:$PORT"

[ -s "$TOKEN_FILE" ] || { echo "No token for this test student: run seed.py (or seed.py --add-student $WHO) first."; exit 1; }
curl -s -o /dev/null --max-time 20 "$BASE/login/canvas" || { echo "The local Canvas is not answering at $BASE (colima start; docker-compose up -d web jobs)."; exit 1; }
if curl -s --max-time 2 "$HARNESS/health" > /dev/null 2>&1; then echo "A test-bed app already answers on port $PORT."; exit 1; fi

mkdir -p "$DATA"
[ -f "$DATA/config.json" ] || printf '{"portalHomeUrl":"%s/","browserTransport":"app-browser"}\n' "$BASE" > "$DATA/config.json"

cd "$ROOT"
[ "${SKIP_BUILD:-}" = "1" ] || npm run build:desktop > "$DIR/app-build.log" 2>&1

env -u ELECTRON_RUN_AS_NODE -u AUTOFILL_DEV_ALLOW_SUBMIT -u MOCK_SOLVER -u MOCK_BROWSER \
  AUTOFILL_DEV_USER_DATA="$DATA" AUTOFILL_DELIVERABLES_DIR="$DATA/deliverables" \
  DEV_HARNESS=1 DEV_HARNESS_PORT="$PORT" \
  node_modules/.bin/electron apps/desktop > "$DIR/app$SUFFIX.log" 2>&1 &

for _ in $(seq 1 60); do
  curl -s --max-time 2 "$HARNESS/health" > /dev/null 2>&1 && break
  sleep 1
done
curl -s --max-time 2 "$HARNESS/health" > /dev/null 2>&1 || { echo "The test-bed app did not start (see $DIR/app$SUFFIX.log)."; exit 1; }

# The test student's session: Canvas's one-time session address, loaded once in a tab never shown
python3 - "$TOKEN_FILE" "$BASE" "$HARNESS" <<'EOF'
import json, sys, urllib.request
token_file, base, harness = sys.argv[1:4]
token = open(token_file).read().strip()
req = urllib.request.Request(base + '/login/session_token', headers={'Authorization': 'Bearer ' + token})
session_url = json.loads(urllib.request.urlopen(req, timeout=60).read().decode())['session_url']
post = urllib.request.Request(harness + '/testbed/open-local', data=json.dumps({'url': session_url}).encode(),
                              headers={'Content-Type': 'application/json'}, method='POST')
try:
    out = json.loads(urllib.request.urlopen(post, timeout=90).read().decode())
except urllib.error.HTTPError as e:
    out = json.loads(e.read().decode() or '{}')
print('session:', 'started' if out.get('ok') else 'not started: ' + str(out.get('error')))
EOF

curl -s --max-time 90 "$HARNESS/browser/sign-in?check=1" | python3 -c "import json,sys; d=json.load(sys.stdin); print('signed in:', d.get('signIn',{}).get('state'))"
echo "Test-bed app: harness $HARNESS · data $DATA · log $DIR/app$SUFFIX.log · stop: kill \$(lsof -ti tcp:$PORT -sTCP:LISTEN)"
