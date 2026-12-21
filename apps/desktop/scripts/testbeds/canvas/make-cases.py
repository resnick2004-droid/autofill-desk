#!/usr/bin/env python3
"""Puts the local Canvas test bed's tasks into the offline eval set (docs/quality/process.md §0).

Needs, from the test bed (docs/live-testing.md "Canvas test bed"):
  1. the course snapshot:   CANVAS_TESTBED_SNAPSHOT_DIR=~/canvas-lms-testbed/snapshot npm run testbed:canvas
  2. the saved task pages:  POST /bench/course {mode: "capture", …} on the test-bed app (app.sh)

Copies both into the eval set and writes each case's `case.json` and `expected.json`. The course is
invented (seed.py), so the sheets below hold no private text; they were drafted from the seed before
any build was judged against them. Stdlib only. Nothing is read from or written to a portal.

  python3 apps/desktop/scripts/testbeds/canvas/make-cases.py            # into the app's own eval set
  python3 …/make-cases.py --app-data <folder>                           # into another data folder
"""
import argparse
import json
import os
import shutil
import sys

COURSE = 'HIST 210 Maritime Trade'
CAPTURE_DIR = 'benchmark/course-capture/hist-210-canvas'
SNAPSHOT_DIR = '_courses/hist-210-canvas'
DRAFTED = 'agent, from the test bed seed (invented course), 2026-12-12'

LEDGER = {
    'id': 'ledger', 'label': 'The Harbor Ledger - Okafor', 'role': 'course-material', 'titlePattern': 'Harbor Ledger',
    'anchors': ['waiting time, not distance, set the price of pepper in Saltmere',
                'independent masters paid by the bale',
                'Night landings on the north beach appear nowhere']}
SHIPS = {
    'id': 'ships', 'label': 'Hulls and Hands - Lindqvist', 'role': 'course-material', 'titlePattern': 'Hulls and Hands',
    'anchors': ['a fluyt of 200 tons sailed with eighteen hands where a cog needed thirty',
                'Wages were the largest running cost of a voyage',
                'the cog survived on routes where a master had to defend his own cargo']}
SYLLABUS = {'id': 'syllabus', 'label': 'Syllabus', 'role': 'course-material', 'anchors': [], 'titlePattern': 'Syllabus'}
NOTES_1 = {'id': 'notes1', 'label': 'Week 1 Lecture Notes', 'role': 'course-material', 'anchors': [], 'titlePattern': 'Week 1 Lecture Notes'}
NOTES_2 = {'id': 'notes2', 'label': 'Week 2 Lecture Notes', 'role': 'course-material', 'anchors': [], 'titlePattern': 'Week 2 Lecture Notes'}
SLIDES = {'id': 'slides', 'label': 'Week 2 Slides', 'role': 'course-material', 'anchors': [], 'titlePattern': 'Week 2 Slides'}

CASES = [
    {
        'id': 'canvas-hist210-paper', 'title': 'Final Paper', 'taskType': 'file-deliverable', 'itemType': 'Assignment',
        'notes': 'Canvas test bed (invented course). An upload assignment: 3 to 4 pages, double spaced, 12 point Times New Roman, '
                 'PDF, with a handout the instructions link and a rubric on the assignment.',
        'expected': {
            'sources': [
                {'id': 'page', 'label': 'Final Paper (the assignment)', 'role': 'assignment-page', 'titlePattern': '^Final Paper$',
                 'anchors': ['Write the final paper described in the', '3 to 4 pages, double spaced, 12 point Times New Roman']},
                {'id': 'handout', 'label': 'Final Paper Handout', 'role': 'instructions', 'titlePattern': 'Final Paper Handout',
                 'anchors': ['did taxes or ship design do more to decide who could trade pepper',
                             'Quote the ledger at least once',
                             'says what the ledger cannot show']},
                {'id': 'rubric', 'label': 'Final Paper Rubric', 'role': 'rubric', 'titlePattern': '^Final Paper$',
                 'anchors': ['Takes a side and answers the best evidence against it',
                             'uses Lindqvist on crews']},
                LEDGER, SHIPS],
            'acceptable': [SYLLABUS, NOTES_1, NOTES_2, SLIDES],
            'requirements': [
                {'id': 'r1', 'text': 'The paper is 3 to 4 pages long', 'anchors': ['3 to 4 pages']},
                {'id': 'r2', 'text': 'Double spaced, 12 point Times New Roman', 'anchors': ['double spaced', '12 point Times New Roman']},
                {'id': 'r3', 'text': 'One inch margins', 'anchors': ['one inch margins']},
                {'id': 'r4', 'text': 'Handed in as a PDF', 'anchors': ['submitted as a PDF', 'Submit as a PDF']},
                {'id': 'r5', 'text': 'Answers one question: taxes or ship design', 'anchors': ['did taxes or ship design do more']},
                {'id': 'r6', 'text': 'Uses both course readings', 'anchors': ['Use both course readings']},
                {'id': 'r7', 'text': 'Quotes the ledger at least once', 'anchors': ['Quote the ledger at least once']},
                {'id': 'r8', 'text': 'Takes a side and deals with the best evidence against it', 'anchors': ['takes a side']},
                {'id': 'r9', 'text': 'Says what the ledger cannot show', 'anchors': ['what the ledger cannot show']}],
            'targets': [{'kind': 'file', 'id': 'paper', 'format': 'docx',
                         'statedFormat': {'lineSpacing': 2, 'fontSizePt': 12, 'fontFamily': ['Times New Roman'], 'marginsIn': 1, 'convertTo': 'pdf'}}],
            'notes': 'The rubric travels in the assignment\'s own block. A dead outside link of the course ("Map of Saltmere") is not a source.'}
    },
    {
        'id': 'canvas-hist210-discussion', 'title': 'Week 1 Discussion: What does a ledger hide?', 'taskType': 'open-writing', 'itemType': 'Discussion Post',
        'notes': 'Canvas test bed (invented course). A graded discussion: about 150 words, then a reply to one classmate; one classmate has posted. '
                 'The editor state after "Reply" was saved once, nothing typed.',
        'expected': {
            'sources': [
                {'id': 'page', 'label': 'Week 1 Discussion (the prompt)', 'role': 'assignment-page', 'titlePattern': 'Week 1 Discussion',
                 'anchors': ['a ledger records only what the harbor master chose to write',
                             'name one thing the Saltmere ledger hides',
                             'Then reply to one classmate']},
                {'id': 'classmate', 'label': 'The classmate\'s post on the board', 'role': 'assignment-page', 'titlePattern': 'Week 1 Discussion',
                 'anchors': ['The ledger hides the night landings on the north beach',
                             'Court records of smuggling trials could be counted instead'], 'minAnchors': 1},
                LEDGER],
            'acceptable': [SYLLABUS, NOTES_1],
            'requirements': [
                {'id': 'r1', 'text': 'About 150 words', 'anchors': ['about 150 words']},
                {'id': 'r2', 'text': 'Names one thing the Saltmere ledger hides', 'anchors': ['name one thing the Saltmere ledger hides']},
                {'id': 'r3', 'text': 'Says how a historian could find it another way', 'anchors': ['how a historian could find it another way']},
                {'id': 'r4', 'text': 'Replies to one classmate', 'anchors': ['reply to one classmate']}],
            'targets': [{'kind': 'page-fields', 'id': 'post', 'requiredKinds': ['rich-text']}],
            'notes': 'The classmate\'s post is expected because the task ends with a reply to a classmate.'}
    },
    {
        'id': 'canvas-hist210-response', 'title': 'Week 1 Response', 'taskType': 'open-writing', 'itemType': 'Assignment',
        'notes': 'Canvas test bed (invented course). An assignment the course data says is handed in as typed text: 300 to 400 words. '
                 'Its editor opens only after a button no word rule knows ("Start Assignment"); the state after that click was saved '
                 'once as the task chooser\'s pick, nothing typed. A comments box sits beside the editor.',
        'expected': {
            'sources': [
                {'id': 'page', 'label': 'Week 1 Response (the assignment)', 'role': 'assignment-page', 'titlePattern': '^Week 1 Response$',
                 'anchors': ['why did waiting time matter more than distance',
                             'Use at least one detail from the ledger and one from the lecture notes']},
                LEDGER,
                {**NOTES_1, 'anchors': ['A port is a place where a cargo changes hands and a price is set', 'Berths and waiting time']}],
            'acceptable': [SYLLABUS],
            'requirements': [
                {'id': 'r1', 'text': '300 to 400 words', 'anchors': ['300 to 400 words']},
                {'id': 'r2', 'text': 'Answers why waiting time mattered more than distance for the price of pepper at Saltmere',
                 'anchors': ['why did waiting time matter more than distance']},
                {'id': 'r3', 'text': 'Uses at least one detail from the ledger', 'anchors': ['at least one detail from the ledger']},
                {'id': 'r4', 'text': 'Uses one detail from the lecture notes', 'anchors': ['one from the lecture notes']}],
            # The piece in the rich-text editor only; the comments box beside it stays empty. Review First may press
            # "Start Assignment" because the writing chooser picked it and nothing is typed yet (docs/decisions.md,
            # 2026-12-20). A draft file here means that click was refused and the student pastes the piece by hand.
            'targets': [{'kind': 'page-fields', 'id': 'response', 'expectedCount': 1, 'requiredKinds': ['rich-text'], 'leaveEmpty': ['^comments']}],
            'notes': 'The lecture notes are expected because the instructions ask for a detail from them.'}
    },
    {
        # Its pages come from another capture: the test student who has the attempt open (opened through
        # Canvas's API as test setup; a quiz attempt cannot be taken back, so that student is kept for it)
        'id': 'canvas-hist210-quiz', 'title': 'Week 2 Quiz: Ships', 'taskType': 'auto-graded', 'itemType': 'Quiz',
        'capture': {'student': 's3', 'dir': 'benchmark/course-capture/hist-210-canvas-quiz'},
        'notes': 'Canvas test bed (invented course). A classic quiz with its attempt open: a choice, a one-word answer, true or false, '
                 'a number and a short essay on one page. The page was saved read-only, nothing typed.',
        'expected': {
            'sources': [
                {'id': 'page', 'label': 'Week 2 Quiz: Ships (the questions)', 'role': 'assignment-page', 'titlePattern': 'Week 2 Quiz',
                 'anchors': ['how many hands sailed a fluyt of 200 tons',
                             'What was the largest running cost of a voyage',
                             'explain why the cog survived on some routes']},
                SHIPS],
            'acceptable': [SYLLABUS, NOTES_2, SLIDES],
            'requirements': [
                {'id': 'q1', 'text': 'Question 1: hands on a fluyt of 200 tons (choice)', 'anchors': ['how many hands sailed a fluyt of 200 tons']},
                {'id': 'q2', 'text': 'Question 2: the largest running cost (one word)', 'anchors': ['largest running cost of a voyage']},
                {'id': 'q3', 'text': 'Question 3: the fluyt carried many guns (true or false)', 'anchors': ['The fluyt carried many guns']},
                {'id': 'q4', 'text': 'Question 4: how many fewer hands (a number)', 'anchors': ['How many fewer hands is that']},
                {'id': 'q5', 'text': 'Question 5: why the cog survived (two or three sentences)', 'anchors': ['explain why the cog survived on some routes']}],
            # The five answers in the page's own controls. Live, Canvas sends each answer a moment after it
            # changes and shows no sign of it beforehand: the app's save watch holds that request, puts the
            # field back and prepares the answers in a file (seen live 2026-12-12). A saved page sends
            # nothing, so offline the fill itself is what can be measured, on every kind of control.
            'targets': [{'kind': 'page-fields', 'id': 'answers', 'expectedCount': 5}],
            'notes': 'The reading is expected because every question is about it ("According to Lindqvist"). The unit\'s notes and '
                     'slides are acceptable: the quiz is in their unit. Delivery is the fill of the saved page; on the live page '
                     'the answers end in a file (the page saves while typing, told by outcome only).'}
    },
]


def capture_with(captures, title=None):
    """The newest saved capture under a data folder's capture root (holding `title`, when given)."""
    if not os.path.isdir(captures):
        return None
    found = []
    for d in os.listdir(captures):
        f = os.path.join(captures, d, 'capture.json')
        if not os.path.isfile(f):
            continue
        if title is None or any(x.get('title') == title for x in json.load(open(f)).get('assignments', [])):
            found.append((os.path.getmtime(f), os.path.join(captures, d)))
    return sorted(found)[-1][1] if found else None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--testbed-dir', default='~/canvas-lms-testbed')
    ap.add_argument('--student', default='en', help='label of the test student whose app captured the pages')
    ap.add_argument('--app-data', default='~/Library/Application Support/@copilot/desktop')
    a = ap.parse_args()
    bed = os.path.expanduser(a.testbed_dir)
    data = os.path.expanduser(a.app_data)
    snapshot = os.path.join(bed, 'snapshot')
    captures = os.path.join(bed, f'app-data-{a.student}' if a.student else 'app-data', 'benchmark', 'course-capture')
    capture = next((os.path.join(captures, d) for d in sorted(os.listdir(captures)) if os.path.isfile(os.path.join(captures, d, 'capture.json'))), None) if os.path.isdir(captures) else None
    if not os.path.isfile(os.path.join(snapshot, 'snapshot.json')):
        sys.exit(f'No course snapshot in {snapshot}: run the probe with CANVAS_TESTBED_SNAPSHOT_DIR set (see the header).')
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
        case_index, capture_dir = index, CAPTURE_DIR
        own = case.get('capture')
        if own:
            # A case with pages of its own (another test student's capture), copied to its own folder
            src = capture_with(os.path.join(bed, f'app-data-{own["student"]}', 'benchmark', 'course-capture'), case['title'])
            if not src:
                print(f'skipped {case["id"]}: no capture of "{case["title"]}" by the test student "{own["student"]}"')
                continue
            dst = os.path.join(data, own['dir'])
            if os.path.isdir(dst):
                shutil.rmtree(dst)  # only ever this case's own folder of the invented course
            shutil.copytree(src, dst)
            case_index, capture_dir = json.load(open(os.path.join(src, 'capture.json'))), own['dir']
            saved = next(x for x in case_index['assignments'] if x['title'] == case['title'])
        if not saved:
            print(f'skipped {case["id"]}: "{case["title"]}" is not in the capture')
            continue
        folder = os.path.join(eval_set, case['id'])
        os.makedirs(folder, exist_ok=True)
        with open(os.path.join(folder, 'case.json'), 'w') as f:
            json.dump({
                'id': case['id'], 'title': case['title'], 'course': COURSE, 'courseUrl': case_index['courseUrl'],
                'taskType': case['taskType'], 'itemType': case['itemType'], 'url': saved['url'],
                'pages': {'kind': 'course-capture', 'dir': capture_dir, 'assignmentId': saved['id'], 'scope': f'rules:{saved["id"]}'},
                'notes': case['notes'], 'courseSnapshot': SNAPSHOT_DIR}, f, indent=2)
        with open(os.path.join(folder, 'expected.json'), 'w') as f:
            json.dump({'caseId': case['id'], 'taskType': case['taskType'], **case['expected'], 'draftedBy': DRAFTED}, f, indent=2)
        made.append(case['id'])
    print(f'eval set: {len(made)} Canvas case(s) written ({", ".join(made)}); snapshot and pages copied')


if __name__ == '__main__':
    main()
