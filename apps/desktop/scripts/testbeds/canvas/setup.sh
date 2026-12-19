#!/bin/bash
# Local open-source Canvas for AutoFill Desk tests (docs/live-testing.md, "Canvas test bed").
# Free and local: Instructure's own code and compose files, in a small virtual machine (colima),
# served on this computer only at http://localhost:3000. Nothing here touches a real school.
#
# Needs (free, no admin rights):  brew install colima docker docker-compose
# First run takes about 20 minutes and about 15 GB of disk. Safe to run again: finished steps are quick.
#
#   apps/desktop/scripts/testbeds/canvas/setup.sh      # then: seed.py, then: npm run testbed:canvas
#
# Stop it:   (cd ~/canvas-lms-testbed/canvas-lms && docker-compose stop) ; colima stop
# Remove it: colima delete ; rm -rf ~/canvas-lms-testbed
set -u
DIR="${CANVAS_TESTBED_DIR:-$HOME/canvas-lms-testbed}"
LOG="$DIR/setup.log"
mkdir -p "$DIR" && cd "$DIR" || exit 1
umask 077
step() { echo "STEP $(date +%H:%M:%S) $*" | tee -a "$LOG"; }
run() { step "start: $*"; "$@" >> "$LOG" 2>&1; local rc=$?; if [ $rc -ne 0 ]; then step "FAILED($rc): $*"; echo "SETUP-FAILED" >> "$LOG"; exit $rc; fi; step "ok: $*"; }
: > "$LOG"

# The admin of this local instance: a throwaway, kept beside the instance, never in the repo
[ -f admin-password.txt ] || LC_ALL=C tr -dc 'A-Za-z0-9' < /dev/urandom | head -c 20 > admin-password.txt

[ -d canvas-lms ] || run git clone --depth 1 --branch prod https://github.com/instructure/canvas-lms.git canvas-lms
cd canvas-lms || exit 1

# Only the test-bed folder is shared with the virtual machine
if ! colima status >/dev/null 2>&1; then
  run colima start --cpu 4 --memory 8 --disk 60 --vm-type vz --mount-type virtiofs --mount "$DIR:w"
fi

# The steps of canvas-lms/script/docker_dev_setup.sh, without its questions
cp docker-compose/config/*.yml config/ 2>>"$LOG"
python3 - <<'PY'
import re
p = 'config/domain.yml'
s = open(p).read()
s = re.sub(r'(development:\n\s+domain:\s*)"[^"]*"', r'\1"localhost:3000"', s)
open(p, 'w').write(s)
PY
[ -f docker-compose.override.yml ] || cp config/docker-compose.override.yml.example docker-compose.override.yml
cat > docker-compose.local.yml <<'YML'
services:
  web:
    ports:
      - "127.0.0.1:3000:80"
YML
printf 'COMPOSE_FILE=docker-compose.yml:docker-compose.override.yml:docker-compose.local.yml' > .env
DC="docker-compose"
run $DC build --pull web postgres
run $DC run --rm web ./script/install_assets.sh -c bundle
run $DC run --rm web ./script/install_assets.sh -c yarn
# A release can import a public package its package.json forgot (seen 2026-12: one feature's
# @instructure/platform-alerts). Add what is imported and not listed, then build.
if grep -rqs "@instructure/platform-alerts" ui && ! grep -qs '"@instructure/platform-alerts"' package.json; then
  run $DC run --rm web yarn add -W --ignore-scripts @instructure/platform-alerts@1.0.1
fi
run $DC run --rm web ./script/install_assets.sh -c compile
run $DC run --rm web bundle exec rake db:create
run $DC run --rm web bundle exec rake db:migrate RAILS_ENV=development
run $DC run --rm -e CANVAS_LMS_ADMIN_EMAIL=admin@canvas.test -e CANVAS_LMS_ADMIN_PASSWORD="$(cat "$DIR/admin-password.txt")" \
  -e CANVAS_LMS_ACCOUNT_NAME="Test School" -e CANVAS_LMS_STATS_COLLECTION=opt_out web bundle exec rake db:initial_setup
run $DC up -d web jobs

# An admin token for the seed script (kept beside the instance)
if [ ! -s "$DIR/seed-token.txt" ]; then
  $DC exec -T web bundle exec rails runner 'p = Pseudonym.where(unique_id: "admin@canvas.test").first; t = p.user.access_tokens.create!(purpose: "testbed seed"); File.write("/usr/src/app/tmp/seed-token.txt", t.full_token)' >> "$LOG" 2>&1
  $DC exec -T web cat /usr/src/app/tmp/seed-token.txt > "$DIR/seed-token.txt"
  $DC exec -T web rm -f /usr/src/app/tmp/seed-token.txt
fi
echo "SETUP-DONE" >> "$LOG"
echo "Canvas is at http://localhost:3000 — next: python3 apps/desktop/scripts/testbeds/canvas/seed.py"
