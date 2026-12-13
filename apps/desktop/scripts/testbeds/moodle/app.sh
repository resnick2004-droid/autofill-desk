#!/bin/bash
# Starts a SECOND AutoFill Desk for the local Moodle test bed (docs/live-testing.md "Moodle test bed"):
# its own data folder, its own dev-harness port, the app's own browser pointed at the local Moodle and
# signed in as the invented test student. Nothing of the student's own app is read or changed: not
# their data folder, not their Documents, not their sign-in.
#
#   bash apps/desktop/scripts/testbeds/moodle/app.sh          # build, start, sign the test student in
#   SKIP_BUILD=1 bash apps/desktop/scripts/testbeds/moodle/app.sh
#
# The session starts from the test bed's own sign-in page (testbed-login.php, put there by seed.py),
# opened once with the instance's one-time key: no password is typed and the key is never printed.
# Submitting stays off (a run an agent starts is Review First).
set -euo pipefail

DIR="${MOODLE_TESTBED_DIR:-$HOME/moodle-testbed}"
# MOODLE_TESTBED_STUDENT=<username>: another invented student of the seed, on a data folder of
# their own. Unset: the first test student.
WHO="${MOODLE_TESTBED_STUDENT:-tstudent}"
SUFFIX=""
[ "$WHO" = "tstudent" ] || SUFFIX="-$WHO"
DATA="$DIR/app-data$SUFFIX"
KEY_FILE="$DIR/login-key.txt"
PORT="${MOODLE_TESTBED_HARNESS_PORT:-17972}"
BASE="http://localhost:8080"
ROOT="$(cd "$(dirname "$0")/../../../../.." && pwd)"
HARNESS="http://127.0.0.1:$PORT"

[ -s "$KEY_FILE" ] || { echo "No sign-in key: run setup.sh, then seed.py."; exit 1; }
curl -s -o /dev/null --max-time 20 "$BASE/login/index.php" || { echo "The local Moodle is not answering at $BASE (colima start; cd $DIR && docker-compose up -d)."; exit 1; }
if curl -s --max-time 2 "$HARNESS/health" > /dev/null 2>&1; then echo "A test-bed app already answers on port $PORT."; exit 1; fi

mkdir -p "$DATA"
[ -f "$DATA/config.json" ] || printf '{"portalHomeUrl":"%s/my/","browserTransport":"app-browser"}\n' "$BASE" > "$DATA/config.json"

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

# The test student's session: the test bed's sign-in page, loaded once in a tab never shown
python3 - "$KEY_FILE" "$BASE" "$HARNESS" "$WHO" <<'EOF'
import json, sys, urllib.parse, urllib.request
key_file, base, harness, who = sys.argv[1:5]
key = open(key_file).read().strip()
url = base + '/testbed-login.php?' + urllib.parse.urlencode({'u': who, 'k': key})
post = urllib.request.Request(harness + '/testbed/open-local', data=json.dumps({'url': url}).encode(),
                              headers={'Content-Type': 'application/json'}, method='POST')
try:
    out = json.loads(urllib.request.urlopen(post, timeout=90).read().decode())
except urllib.error.HTTPError as e:
    out = json.loads(e.read().decode() or '{}')
print('session:', 'started' if out.get('ok') else 'not started: ' + str(out.get('error')))
EOF

curl -s --max-time 90 "$HARNESS/browser/sign-in?check=1" | python3 -c "import json,sys; d=json.load(sys.stdin); print('signed in:', d.get('signIn',{}).get('state'))"
echo "Test-bed app: harness $HARNESS · data $DATA · log $DIR/app$SUFFIX.log · stop: kill \$(lsof -ti tcp:$PORT -sTCP:LISTEN)"
