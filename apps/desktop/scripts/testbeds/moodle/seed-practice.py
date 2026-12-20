#!/usr/bin/env python3
"""Fills the local Moodle test bed with the two practice courses (docs/live-testing.md, "Practice courses"),
beside the invented HIST 210 course, which stays as it is.

  python3 apps/desktop/scripts/testbeds/moodle/seed-practice.py        # both courses, from scratch

Downloads the openly licensed textbooks (and MIT OpenCourseWare practice exams) into
~/moodle-testbed/practice-content/ the first time (manifest: ../practice-courses/manifest.json), makes the
weekly readings, scanned handouts and slides, then runs Moodle's own data generator in the web container
(seed-practice.php): 12 weekly sections each, forums, assignments with rubrics, quizzes (one timed with a
single attempt), an exam date in the syllabus, the test student and a second student. A new run removes
the two courses an earlier run made and makes them again. Local only: it talks to the containers of
~/moodle-testbed and to nothing else.
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, '..', 'practice-courses'))
import common  # noqa: E402

HOME = os.path.expanduser(os.environ.get('MOODLE_TESTBED_DIR', '~/moodle-testbed'))


def dc(*args, timeout=1800):
    return subprocess.run(['docker-compose', *args], cwd=HOME, check=True, capture_output=True, timeout=timeout)


def main():
    specs, _ = common.load_specs(HOME)
    with tempfile.TemporaryDirectory() as tmp:
        stage = os.path.join(tmp, 'practice')
        os.makedirs(stage)
        with open(os.path.join(stage, 'specs.json'), 'w') as f:
            json.dump(list(specs.values()), f)
        for key, spec in specs.items():
            for q in spec['quizzes']:
                with open(os.path.join(stage, f'{key}-quiz-{q["key"]}.gift'), 'w') as f:
                    f.write(common.gift(q['questions']))
            # `docker cp` does not follow links inside a folder: link the files themselves (copy when on another disk)
            def link(src, dst):
                try:
                    os.link(src, dst)
                except OSError:
                    shutil.copy2(src, dst)
            shutil.copytree(os.path.join(HOME, 'practice-content', key, 'files'), os.path.join(stage, key, 'files'), copy_function=link)
        for name in ('seed-practice.php', 'rubric.php'):
            with open(os.path.join(HERE, name), 'rb') as src, open(os.path.join(stage, name), 'wb') as dst:
                dst.write(src.read())
        dc('exec', '-T', 'web', 'rm', '-rf', '/tmp/practice')
        subprocess.run(['docker', 'cp', stage, 'moodle-testbed-web-1:/tmp/practice'], check=True, capture_output=True, timeout=1800)
        dc('exec', '-T', 'web', 'chown', '-R', 'www-data:www-data', '/tmp/practice')
        try:
            run = dc('exec', '-T', '-u', 'www-data', 'web', 'php', '/tmp/practice/seed-practice.php')
        except subprocess.CalledProcessError as e:
            sys.exit('seed-practice.php failed:\n' + (e.stdout or b'').decode()[-1500:] + (e.stderr or b'').decode()[-1500:])
        dc('exec', '-T', 'web', 'rm', '-rf', '/tmp/practice')
    line = next((l for l in run.stdout.decode().splitlines() if l.startswith('SEED-RESULT ')), '')
    if not line:
        sys.exit('seed-practice.php printed no result:\n' + run.stdout.decode()[-1500:])
    result = json.loads(line[len('SEED-RESULT '):])
    with open(os.open(os.path.join(HOME, 'practice-result.json'), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), 'w') as f:
        json.dump(result, f, indent=1)
    for key, c in result['courses'].items():
        print(f'{key}: course {c["id"]}, {c["sections"]} sections, quiz questions {c.get("quizQuestions")}')
    for n in result.get('notes', []):
        print('  note:', n)


if __name__ == '__main__':
    main()
