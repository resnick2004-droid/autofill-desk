#!/usr/bin/env python3
"""Puts the local Moodle test bed's tasks into the offline eval set (docs/quality/process.md §0).

Needs, from the test bed (docs/live-testing.md "Moodle test bed"):
  1. the course snapshot:   MOODLE_TESTBED_SNAPSHOT_DIR=~/moodle-testbed/snapshot npm run testbed:moodle
  2. the saved task pages:  POST /bench/course {mode: "capture", …} on the test-bed app (app.sh)

The course is the one the Canvas test bed holds (same seed texts), so the sheets are the Canvas
script's own (../canvas/make-cases.py), drafted from the seed before any build was judged against
them; only what Moodle itself changes is stated here. Stdlib only. Nothing is read from or written
to a portal.

  python3 apps/desktop/scripts/testbeds/moodle/make-cases.py            # into the app's own eval set
  python3 …/make-cases.py --app-data <folder>                           # into another data folder
"""
import argparse
import importlib.util
import json
import os
import shutil
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
_spec = importlib.util.spec_from_file_location('canvas_cases', os.path.join(HERE, '..', 'canvas', 'make-cases.py'))
canvas = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(canvas)

COURSE = canvas.COURSE
CAPTURE_DIR = 'benchmark/course-capture/hist-210-moodle'
SNAPSHOT_DIR = '_courses/hist-210-moodle'
DRAFTED = 'agent, from the test bed seed (invented course; the Canvas sheets of the same seed), 2026-12-12'

# What only the Moodle course holds: a folder of two optional files, and an outside link that answers
EXTRAS = [
    {'id': 'glossary', 'label': 'Glossary of Ship Terms (optional folder)', 'role': 'course-material', 'anchors': [], 'titlePattern': 'Glossary of Ship Terms'},
    {'id': 'crew', 'label': 'Crew List Sample (optional folder)', 'role': 'course-material', 'anchors': [], 'titlePattern': 'Crew List Sample'},
    {'id': 'map', 'label': 'A map of the Saltmere coast (outside link)', 'role': 'course-material', 'anchors': [],
     'titlePattern': 'map of the Saltmere coast|Example Domain'}]


def from_canvas(case_id):
    return json.loads(json.dumps(next(c for c in canvas.CASES if c['id'] == case_id)))


def paper():
    c = from_canvas('canvas-hist210-paper')
    c['id'] = 'moodle-hist210-paper'
    c['notes'] = ('Moodle test bed (invented course). An upload assignment: 3 to 4 pages, double spaced, 12 point Times New Roman, PDF, '
                  'with a handout the instructions link and a rubric on the assignment. Moodle does not say how an assignment is handed '
                  'in before something is handed in: the item\'s words decide.')
    c['expected']['acceptable'] += EXTRAS
    c['expected']['notes'] = 'The rubric travels in the assignment\'s own block.'
    return c


def discussion():
    c = from_canvas('canvas-hist210-discussion')
    c['id'] = 'moodle-hist210-discussion'
    c['notes'] = ('Moodle test bed (invented course). A forum with a due date: about 150 words, then a reply to one classmate; one classmate '
                  'has started a discussion. The editor state after "Add discussion topic" was saved once, nothing typed. Moodle\'s editor '
                  'keeps a draft on the server while one types, so the post is prepared in a file.')
    # The classmate's post sits on the discussion's own page, one link from the forum's page
    c['expected']['targets'] = [{'kind': 'file', 'id': 'post-draft', 'format': 'txt'}]
    c['expected']['notes'] = ('The classmate\'s post is expected because the task ends with a reply to a classmate. The page saves while '
                              'typing: the draft goes to a file (met on the page in a --type-on-saving-pages run).')
    return c


CASES = [paper(), discussion()]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--testbed-dir', default='~/moodle-testbed')
    ap.add_argument('--app-data', default='~/Library/Application Support/@copilot/desktop')
    a = ap.parse_args()
    bed = os.path.expanduser(a.testbed_dir)
    data = os.path.expanduser(a.app_data)
    snapshot = os.path.join(bed, 'snapshot')
    captures = os.path.join(bed, 'app-data', 'benchmark', 'course-capture')
    capture = next((os.path.join(captures, d) for d in sorted(os.listdir(captures)) if os.path.isfile(os.path.join(captures, d, 'capture.json'))), None) if os.path.isdir(captures) else None
    if not os.path.isfile(os.path.join(snapshot, 'snapshot.json')):
        sys.exit(f'No course snapshot in {snapshot}: run the probe with MOODLE_TESTBED_SNAPSHOT_DIR set (see the header).')
    if not capture:
        sys.exit(f'No saved task pages under {captures}: capture them on the test-bed app first (see the header).')
    index = json.load(open(os.path.join(capture, 'capture.json')))
    by_title = {x['title']: x for x in index['assignments']}

    eval_set = os.path.join(data, 'eval-set')
    for src, dst in ((capture, os.path.join(data, CAPTURE_DIR)), (snapshot, os.path.join(eval_set, SNAPSHOT_DIR))):
        if os.path.isdir(dst):
            shutil.rmtree(dst)  # only ever these two folders of the invented course
        shutil.copytree(src, dst)

    made = []
    for case in CASES:
        saved = by_title.get(case['title'])
        if not saved:
            print(f'skipped {case["id"]}: "{case["title"]}" is not in the capture')
            continue
        # The pages are saved per capture mode (`ai: true` in the request → "ai", else "rules")
        mode = next((m for m in ('rules', 'ai') if any(k.startswith(f'{m}:{saved["id"]}::') for k in index['pages'])), 'rules')
        folder = os.path.join(eval_set, case['id'])
        os.makedirs(folder, exist_ok=True)
        with open(os.path.join(folder, 'case.json'), 'w') as f:
            json.dump({
                'id': case['id'], 'title': case['title'], 'course': COURSE, 'courseUrl': index['courseUrl'],
                'taskType': case['taskType'], 'itemType': case['itemType'], 'url': saved['url'],
                'pages': {'kind': 'course-capture', 'dir': CAPTURE_DIR, 'assignmentId': saved['id'], 'scope': f'{mode}:{saved["id"]}'},
                'notes': case['notes'], 'courseSnapshot': SNAPSHOT_DIR}, f, indent=2)
        with open(os.path.join(folder, 'expected.json'), 'w') as f:
            json.dump({'caseId': case['id'], 'taskType': case['taskType'], **case['expected'], 'draftedBy': DRAFTED}, f, indent=2)
        made.append(case['id'])
    print(f'eval set: {len(made)} Moodle case(s) written ({", ".join(made)}); snapshot and pages copied')


if __name__ == '__main__':
    main()
