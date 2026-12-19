#!/usr/bin/env python3
"""Seeds the local Moodle test bed with the same invented course as the Canvas one
(docs/live-testing.md, "Moodle test bed"): readings, lecture notes, typed-text assignments, a paper
handed in as a PDF with a rubric, a forum with a classmate's post, a five-question quiz.

Runs Moodle's own data generator inside the web container (seed.php). Local only: it talks to the
containers of ~/moodle-testbed and to nothing else. Repeatable: a new run removes the course an earlier run made and makes it again (new ids).

  python3 apps/desktop/scripts/testbeds/moodle/seed.py
  python3 apps/desktop/scripts/testbeds/moodle/seed.py --login-url tstudent   # prints nothing secret: see app.sh
"""
import argparse
import importlib.util
import json
import os
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
HOME = os.path.expanduser(os.environ.get('MOODLE_TESTBED_DIR', '~/moodle-testbed'))


def canvas_seed():
    """The invented course's texts and file builders live in the Canvas seed: one course, two portals."""
    spec = importlib.util.spec_from_file_location('canvas_seed', os.path.join(HERE, '..', 'canvas', 'seed.py'))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def dc(*args, **kw):
    return subprocess.run(['docker-compose', *args], cwd=HOME, check=True, capture_output=True, timeout=kw.get('timeout', 600))


GIFT = '''::Crew of a fluyt::According to Lindqvist, how many hands sailed a fluyt of 200 tons? {=Eighteen ~Thirty ~Fifty}

::Largest running cost::What was the largest running cost of a voyage? (one word) {=wages}

::True or false::The fluyt carried many guns. {FALSE}

::Tonnage::A cog needed thirty hands and a fluyt eighteen for the same hold. How many fewer hands is that? {#12}

::Explain::In two or three sentences, explain why the cog survived on some routes. {}
'''


GIFT_DONE = '''::Pepper price::According to the ledger, what mattered more for the price of pepper at Saltmere? {=Waiting time ~Distance ~Ship size}

::Harbor master::The ledger records everything that landed at Saltmere. {FALSE}
'''


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--out', default=os.path.join(HOME, 'seed-result.json'))
    args = ap.parse_args()
    c = canvas_seed()
    with tempfile.TemporaryDirectory() as tmp:
        seed_dir = os.path.join(tmp, 'seed')
        os.makedirs(seed_dir)
        files = {
            'The Harbor Ledger - Okafor.pdf': c.text_pdf('The Harbor Ledger', c.LEDGER),
            'Hulls and Hands - Lindqvist.docx': c.docx('Hulls and Hands', c.SHIPS),
            'Week 2 Slides - Ships.pptx': c.pptx([
                ('Ships of the Saltmere run', ['Cog: broad, cheap, thirty hands', 'Fluyt: narrow, eighteen hands for the same hold']),
                ('Why crew size mattered', ['Wages were the largest running cost', 'A smaller crew paid for the ship in a few voyages']),
                ('Where the fluyt did not spread', ['Few guns', 'Only where convoys or treaties made piracy rare'])]),
            'Final Paper Handout.pdf': c.text_pdf('Final Paper Handout', [
                'Write a paper of 3 to 4 pages answering one question: did taxes or ship design do more to decide who could trade pepper at Saltmere?',
                'Use both course readings. Quote the ledger at least once. Double spaced, 12 point Times New Roman, one inch margins. Submit as a PDF.',
                'A strong paper takes a side, deals with the best evidence against it, and says what the ledger cannot show.']),
        }
        files['Glossary of Ship Terms.pdf'] = c.text_pdf('Glossary of Ship Terms', [
            'Cog: a broad single-masted trading ship. Fluyt: a narrow Dutch cargo ship sailed by a small crew.',
            'Tonnage: the measure of a hold. Hand: one member of a crew.'])
        files['Crew List Sample.docx'] = c.docx('Crew List Sample', ['Master, mate, boatswain, cook, carpenter and thirteen hands: eighteen in all on the fluyt Marigold, 1642.'])
        for name, data in files.items():
            with open(os.path.join(seed_dir, name), 'wb') as f:
                f.write(data)
        with open(os.path.join(seed_dir, 'texts.json'), 'w') as f:
            json.dump({'syllabus': c.SYLLABUS, 'notes1': c.NOTES_1, 'notes2': c.NOTES_2}, f)
        with open(os.path.join(seed_dir, 'quiz.gift'), 'w') as f:
            f.write(GIFT)
        with open(os.path.join(seed_dir, 'quiz0.gift'), 'w') as f:
            f.write(GIFT_DONE)
        for name in ('seed.php', 'rubric.php'):
            with open(os.path.join(HERE, name), 'rb') as src, open(os.path.join(seed_dir, name), 'wb') as dst:
                dst.write(src.read())
        dc('exec', '-T', 'web', 'rm', '-rf', '/tmp/seed')
        dc('cp', seed_dir, 'web:/tmp/seed')
        # The sign-in page of the test bed and its key (the key stays in the instance's data folder)
        dc('cp', os.path.join(HERE, 'testbed-login.php'), 'web:/var/www/html/testbed-login.php')
        dc('cp', os.path.join(HOME, 'login-key.txt'), 'web:/var/www/moodledata/testbed-login-key.txt')
        dc('exec', '-T', 'web', 'chown', '-R', 'www-data:www-data', '/tmp/seed', '/var/www/html/testbed-login.php', '/var/www/moodledata/testbed-login-key.txt')
        try:
            run = dc('exec', '-T', '-u', 'www-data', 'web', 'php', '/tmp/seed/seed.php')
        except subprocess.CalledProcessError as e:
            sys.exit('seed.php failed:\n' + (e.stdout or b'').decode()[-1500:] + (e.stderr or b'').decode()[-1500:])
        dc('exec', '-T', 'web', 'rm', '-rf', '/tmp/seed')
    line = next((l for l in run.stdout.decode().splitlines() if l.startswith('SEED-RESULT ')), '')
    if not line:
        sys.exit('seed.php printed no result:\n' + run.stdout.decode()[-1500:])
    result = json.loads(line[len('SEED-RESULT '):])
    with open(os.open(args.out, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), 'w') as f:
        json.dump(result, f, indent=1)
    print('seeded: course', result['course']['id'], '· Moodle', result.get('release'), '· quiz questions', result.get('quizQuestions'))
    for n in result.get('notes', []):
        print('  note:', n)


if __name__ == '__main__':
    main()
