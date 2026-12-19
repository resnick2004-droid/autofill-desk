#!/bin/bash
# Local open-source Moodle for AutoFill Desk tests (docs/live-testing.md, "Moodle test bed").
# Free and local: Moodle's own code in a container beside a database, in the same small virtual
# machine as the Canvas test bed (colima), served on this computer only at http://localhost:8080.
# Nothing here touches a real school.
#
# Needs (free, no admin rights):  brew install colima docker docker-compose   (colima running)
# First run takes about 10 minutes and about 2 GB of disk. Safe to run again.
#
#   apps/desktop/scripts/testbeds/moodle/setup.sh      # then: seed.sh
#
# Stop it:   (cd ~/moodle-testbed && docker-compose stop)
# Remove it: (cd ~/moodle-testbed && docker-compose down -v) ; rm -rf ~/moodle-testbed
set -u
DIR="${MOODLE_TESTBED_DIR:-$HOME/moodle-testbed}"
BRANCH="${MOODLE_TESTBED_BRANCH:-MOODLE_500_STABLE}"
PORT="${MOODLE_TESTBED_PORT:-8080}"
LOG="$DIR/setup.log"
mkdir -p "$DIR" && cd "$DIR" || exit 1
umask 077
step() { echo "STEP $(date +%H:%M:%S) $*" | tee -a "$LOG"; }
run() { step "start: $*"; "$@" >> "$LOG" 2>&1; local rc=$?; if [ $rc -ne 0 ]; then step "FAILED($rc): $*"; echo "SETUP-FAILED" >> "$LOG"; exit $rc; fi; step "ok: $*"; }
: > "$LOG"

# Throwaways of this local instance, kept beside it, never in the repo. Moodle wants a password
# with upper and lower case, a digit and a sign.
rand() { LC_ALL=C tr -dc 'A-Za-z0-9' < /dev/urandom | head -c "$1"; }
[ -f admin-password.txt ] || printf 'Aa1!%s' "$(rand 18)" > admin-password.txt
[ -f db-password.txt ] || rand 24 > db-password.txt
[ -f login-key.txt ] || rand 40 > login-key.txt

if ! colima status >/dev/null 2>&1; then
  run colima start --cpu 4 --memory 8 --disk 60 --vm-type vz
fi

# Moodle's code goes into the image (no folder of this computer is shared with the machine)
cat > Dockerfile <<DOCKER
FROM moodlehq/moodle-php-apache:8.3
RUN curl -fsSL https://github.com/moodle/moodle/archive/refs/heads/${BRANCH}.tar.gz | tar -xz --strip-components=1 -C /var/www/html \\
 && mkdir -p /var/www/moodledata && chown -R www-data:www-data /var/www/html /var/www/moodledata
DOCKER
cat > docker-compose.yml <<YML
services:
  db:
    image: postgres:16
    environment:
      POSTGRES_USER: moodle
      POSTGRES_DB: moodle
      POSTGRES_PASSWORD: \${MOODLE_DB_PASSWORD}
    volumes: [dbdata:/var/lib/postgresql/data]
  web:
    build: .
    depends_on: [db]
    ports:
      - "127.0.0.1:${PORT}:80"
    volumes: [moodledata:/var/www/moodledata, moodlecode:/var/www/html]
volumes:
  dbdata:
  moodledata:
  moodlecode:
YML
# No folder of this computer is shared with the machine: the database password goes in through
# compose's own .env file (read on this side), never a mounted file
printf 'MOODLE_DB_PASSWORD=%s\n' "$(cat db-password.txt)" > .env
DC="docker-compose"
run $DC build --pull web
run $DC up -d
# The database takes a moment on its first start
for i in $(seq 1 30); do $DC exec -T db pg_isready -U moodle >/dev/null 2>&1 && break; sleep 2; done

if ! $DC exec -T web test -f /var/www/html/config.php; then
  # Not through `run`: its log line would carry the two throwaway passwords
  step "start: moodle install (admin/cli/install.php)"
  $DC exec -T -u www-data web php admin/cli/install.php --non-interactive --agree-license \
    --wwwroot="http://localhost:${PORT}" --dataroot=/var/www/moodledata \
    --dbtype=pgsql --dbhost=db --dbname=moodle --dbuser=moodle --dbpass="$(cat db-password.txt)" \
    --fullname="AutoFill Desk test school" --shortname=testbed \
    --adminuser=admin --adminpass="$(cat admin-password.txt)" --adminemail=admin@example.invalid >> "$LOG" 2>&1 \
    || { step "FAILED: moodle install"; echo "SETUP-FAILED" >> "$LOG"; exit 1; }
  step "ok: moodle install"
fi
code=$(curl -s -o /dev/null -m 20 -w '%{http_code}' "http://localhost:${PORT}/login/index.php")
step "login page answers: HTTP $code"
[ "$code" = "200" ] && echo "SETUP-DONE" >> "$LOG" || { echo "SETUP-FAILED" >> "$LOG"; exit 1; }
