#!/bin/bash
# What the local Moodle test bed has on record for the invented students (hand-ins, quiz attempts,
# forum posts, editor drafts): the check after a run of the app that nothing was saved or sent.
# Read only; talks to the containers of ~/moodle-testbed and to nothing else.
#   bash apps/desktop/scripts/testbeds/moodle/state.sh
set -euo pipefail
DIR="${MOODLE_TESTBED_DIR:-$HOME/moodle-testbed}"
HERE="$(cd "$(dirname "$0")" && pwd)"
cd "$DIR"
docker-compose cp "$HERE/state.php" web:/tmp/testbed-state.php > /dev/null 2>&1
docker-compose exec -T -u www-data web php /tmp/testbed-state.php | sed -n 's/^STATE //p' | python3 -m json.tool
