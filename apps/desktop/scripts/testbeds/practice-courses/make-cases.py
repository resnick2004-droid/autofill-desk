#!/usr/bin/env python3
"""Puts the practice courses' tasks into the offline eval set (docs/quality/process.md §0).

Needs, per test bed (docs/live-testing.md, "Practice courses"):
  1. the course snapshots:  PRACTICE_SNAPSHOT_DIR=<bed>/snapshot-<course> PRACTICE_PLATFORM=… PRACTICE_COURSE=… npm run testbed:practice
  2. the saved task pages:  POST /bench/course {mode: "capture", …} on the test-bed app (app.sh), once per course
     (capture-practice.sh does both, for every case below)

Copies both into the eval set and writes each case's `case.json` and `expected.json`. The sheets are
drafted here from the seed (courses.py: the assignment texts; the textbooks' own chapter summaries,
whose sentences each anchor is checked against) before any build is judged against them. Run it with
the test bed's own Python (<bed>/practice-venv/bin/python): it needs PyMuPDF for that check.
Nothing is read from or written to a portal.

  <bed>/practice-venv/bin/python apps/desktop/scripts/testbeds/practice-courses/make-cases.py --platform canvas|moodle
  … --app-data <folder>                                                   # into another data folder
"""
import argparse
import importlib.util
import json
import os
import re
import shutil
import sys

import fitz  # PyMuPDF

HERE = os.path.dirname(os.path.abspath(__file__))
DRAFTED = 'agent, from the seed (courses.py) and the textbooks\' chapter summaries, 2026-12-20'
NAMES = {'econ': 'ECON 101 Principles of Microeconomics', 'soc': 'SOC 201 Introduction to Sociology: Reading Seminar'}
BEDS = {'canvas': '~/canvas-lms-testbed', 'moodle': '~/moodle-testbed'}


def load(name):
    spec = importlib.util.spec_from_file_location(name, os.path.join(HERE, name + '.py'))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


courses = load('courses')


def plain(html):
    return re.sub(r'\s+', ' ', re.sub(r'<[^>]+>', ' ', html)).strip()


def norm(s):
    return re.sub(r'[^a-z0-9]+', ' ', s.lower()).strip()


class Book:
    """One course's readings: the sentences of each week's chapter summary, and the text to check them against."""

    def __init__(self, bed, key):
        self.root = os.path.join(bed, 'practice-content', key)
        self.index = json.load(open(os.path.join(self.root, 'index.json')))
        self.text = {}

    def reading_text(self, week, ch=None):
        key = (week, ch)
        if key not in self.text:
            parts = []
            for r in self.index['weeks'][week - 1]['reading']:
                if not r['scanned'] and (ch is None or f'Chapter {ch} ' in r['name']):
                    parts.append(' '.join(p.get_text() for p in fitz.open(os.path.join(self.root, 'files', r['name']))))
            self.text[key] = re.sub(r'\s+', ' ', ' '.join(parts))
        return self.text[key]

    def anchor(self, week, pattern=None, n=1, ch=None):
        """Plain runs of eight words from sentences of the chapter's own text (matching `pattern`), so each anchor is in what the reader reads."""
        found = []
        for s in re.split(r'(?<=[.!?]) ', self.reading_text(week, ch)):
            if len(s) < 70 or len(s) > 260 or (pattern and not re.search(pattern, s, re.I)):
                continue
            words = s.split()
            for i in range(0, len(words) - 8):
                run = words[i:i + 8]
                if all(re.fullmatch(r"[A-Za-z]{2,}", w) for w in run):
                    found.append(' '.join(run))
                    break
            if len(found) >= n:
                return found
        raise SystemExit(f'no anchor in week {week} chapter {ch} for /{pattern}/')

    def reading(self, week, pattern=None, n=2, role='course-material', chapter=None):
        ch = chapter or self.index['weeks'][week - 1]['chapters'][0]
        return {'id': f'ch{ch}', 'label': f'Chapter {ch} reading (week {week})', 'role': role, 'titlePattern': f'^Chapter {ch}: ', 'anchors': self.anchor(week, pattern, n, ch)}

    def unit(self, week):
        """What a week's own module holds: its notes, slides and every chapter reading."""
        return [self.notes(week), self.slides(week)] + [self.reading(week, None, 2, chapter=ch) for ch in self.index['weeks'][week - 1]['chapters']]

    def notes(self, week, expected=False):
        return {'id': f'notes{week}', 'label': f'Week {week} Lecture Notes', 'role': 'course-material', 'anchors': [], 'titlePattern': f'^Week {week} Lecture Notes$'}

    def slides(self, week):
        return {'id': f'slides{week}', 'label': f'Week {week} slides', 'role': 'course-material', 'anchors': [], 'titlePattern': f'^Week {week} Slides'}


def syllabus():
    return {'id': 'syllabus', 'label': 'Syllabus', 'role': 'course-material', 'anchors': [], 'titlePattern': '^Syllabus$|syllabus'}


def spec_item(spec, key):
    return next(x for x in spec['assignments'] + spec['discussions'] + spec['quizzes'] if x['key'] == key)


def requirement(i, text, anchor):
    return {'id': f'r{i}', 'text': text, 'anchors': [anchor]}


def fit(text, hi):
    """The longest run of whole words of `text` that fits in `hi` characters."""
    out = ''
    for w in text.split():
        if len(out) + len(w) + (1 if out else 0) > hi:
            break
        out = (out + ' ' + w).strip()
    return out


def auto_anchors(text, n=2, lo=20, hi=75):
    """Phrases from the starts of the sentences of `text` (HTML or a list of strings), each lo to hi characters, plain words only.
    A phrase never crosses a tag, and ends on a word, so it reads the same wherever the page's text is flattened."""
    runs = text if isinstance(text, list) else re.split(r'<[^>]+>', text)
    found = []
    for run in runs:
        for sentence in re.split(r'(?<=[.!?:;]) ', re.sub(r'\s+', ' ', run).strip()):
            phrase = fit(sentence, hi).rstrip(' .,;:')
            if len(phrase) >= lo and re.fullmatch(r"[A-Za-z0-9 ,'/-]+", phrase) and phrase not in found:
                found.append(phrase)
            if len(found) >= n:
                return found
    raise SystemExit(f'fewer than {n} phrases in: {str(text)[:80]}')


def finalize(case, item, spec, book):
    """Sources' anchors come from the seeded text itself (page, rubric, classmate posts, notes, slides, syllabus), within the sheet's length limits."""
    rubric = ''
    if item.get('rubric'):
        title, criteria = spec['rubrics'][item['rubric']]
        rubric = [long for _, long, _ in criteria]
    have = {x['id'] for x in case['expected']['sources'] + case['expected']['acceptable']}
    for week in case['expected'].pop('unitWeeks', []):
        for x in book.unit(week):
            if x['id'] not in have:
                case['expected']['acceptable'].append(x)
                have.add(x['id'])
    for key in case['expected'].pop('extraItems', []):
        d = spec_item(spec, key)
        case['expected']['acceptable'].append({'id': 'disc-' + key, 'label': d['title'], 'role': 'course-material', 'titlePattern': '^' + re.escape(d['title']), 'anchors': auto_anchors(d['html'])})
    for src in case['expected']['sources'] + case['expected']['acceptable']:
        src['label'] = fit(src['label'], 60)
        sid = src['id']
        if sid == 'page':
            src['anchors'] = auto_anchors(item['html'])
        elif sid == 'rubric':
            src['anchors'] = auto_anchors(rubric)
        elif sid == 'classmate':
            src['anchors'] = auto_anchors([c['message'] for c in item['classmate']])
            src.pop('minAnchors', None)
        elif sid.startswith('notes') or sid.startswith('slides'):
            src['anchors'] = auto_anchors(book.index['weeks'][int(re.sub(r'\D', '', sid)) - 1]['notesHtml'], 2, 20, 60)
        elif sid == 'syllabus':
            src['anchors'] = auto_anchors(spec['syllabus'])
    for r in case['expected']['requirements']:
        r['anchors'] = [fit(a, 60) for a in r['anchors']]


def check_anchors(case_id, item, spec, expected):
    """Every anchor of the page, rubric and requirements is a phrase of the seeded text (and the discussion's classmate posts)."""
    text = item['html'] + ' ' + ' '.join(c['title'] + ' ' + c['message'] for c in item.get('classmate', []))
    if item.get('rubric'):
        title, criteria = spec['rubrics'][item['rubric']]
        text += ' ' + title + ' ' + ' '.join(f'{d} {long} ' + ' '.join(r for r, _ in ratings) for d, long, ratings in criteria)
    text = norm(plain(text))
    anchors = [a for s in expected['sources'] if s['role'] in ('assignment-page', 'rubric') for a in s['anchors']] + [a for r in expected['requirements'] for a in r['anchors']]
    missing = [a for a in anchors if norm(a) not in text]
    if missing:
        raise SystemExit(f'{case_id}: not in the seeded text: {missing}')


# Canvas's editor takes the typed post; Moodle's forum editor autosaves, so the app writes the post as a file instead (the HIST 210 case's rule)
POST_TARGETS = {'canvas': [{'kind': 'page-fields', 'id': 'post', 'requiredKinds': ['rich-text']}], 'moodle': [{'kind': 'file', 'id': 'post-draft', 'format': 'txt'}]}


def sheets(key, book, spec, platform):
    """key -> the expected sheet's parts for each case this course carries (see CASES)."""
    out = {}
    exact = lambda t: '^' + re.escape(t) + '$'

    def page(item, anchors, label=None):
        return {'id': 'page', 'label': f'{item["title"]} (the assignment)', 'role': 'assignment-page', 'titlePattern': exact(item['title']), 'anchors': anchors}

    if key == 'econ':
        ps3 = spec_item(spec, 'ps3')
        out['ps3'] = {
            'taskType': 'open-writing', 'itemType': 'Assignment',
            'notes': 'Practice course (open textbook, invented school). A six-part problem set handed in as typed text: elasticities by the midpoint formula, '
                     'revenue, income and cross-price elasticity, a budget line and the rule for a best bundle.',
            'expected': {
                'sources': [page(ps3, ['six parts, each worth the same', 'Use the midpoint formula where asked']),
                            book.reading(3, r'elasticity', 2), book.reading(4, None, 2)],
                'acceptable': [syllabus()], 'unitWeeks': [3, 4],
                'requirements': [
                    requirement(1, 'Price elasticity of demand by the midpoint formula, and whether it is elastic', 'compute the price elasticity of demand'),
                    requirement(2, 'Total revenue before and after the price rise', 'total revenue rise or fall'),
                    requirement(3, 'Income elasticity of demand and whether meals are a normal good', 'income elasticity of demand'),
                    requirement(4, 'Cross-price elasticity: substitutes or complements', 'cross-price elasticity'),
                    requirement(5, 'Maya\'s budget: most movies, most snacks, slope', 'slope of her budget line'),
                    requirement(6, 'The rule for her best bundle: marginal utility per dollar', 'ratio of her marginal utility to price')],
                'targets': [{'kind': 'file', 'id': 'answers', 'format': 'txt', 'description': 'Written answers to the six parts'}],
                'notes': 'The elasticity chapter (week 3) and the consumer-choice chapter (week 4) are expected because the parts use their formulas.'}}
        ps5 = spec_item(spec, 'ps5')
        out['ps5'] = {
            'taskType': 'file-deliverable', 'itemType': 'Assignment',
            'notes': 'Practice course (open textbook, invented school). A five-part monopoly problem set handed in as one PDF (or typed).',
            'expected': {
                'sources': [page(ps5, ['A monopolist faces the demand P = 100 - 2Q', 'Compute the deadweight loss of the monopoly']), book.reading(7, None, 2)],
                'acceptable': [syllabus()], 'unitWeeks': [7, 9], 'extraItems': ['d3'],
                'requirements': [
                    requirement(1, 'Marginal revenue curve of the monopolist', 'Write its marginal revenue curve'),
                    requirement(2, 'Profit-maximizing quantity and price', 'Find the profit-maximizing quantity and price'),
                    requirement(3, 'The monopolist\'s profit', 'Find its profit'),
                    requirement(4, 'The competitive quantity at the same marginal cost', 'competitive industry with the same marginal cost'),
                    requirement(5, 'Deadweight loss and where it comes from', 'Compute the deadweight loss')],
                'targets': [{'kind': 'file', 'id': 'solutions', 'format': 'docx', 'statedFormat': {'convertTo': 'pdf'}}],
                'notes': 'Upload as one PDF; the monopoly chapter is week 7.'}}
        d2 = spec_item(spec, 'd2')
        out['d2'] = {
            'taskType': 'open-writing', 'itemType': 'Discussion',
            'notes': 'Practice course (open textbook, invented school). A graded discussion: about 150 words on a rent cap, then a reply to one classmate. '
                     'The editor state after the reply control was saved once, nothing typed.',
            'expected': {
                'sources': [{'id': 'page', 'label': f'{d2["title"]} (the prompt)', 'role': 'assignment-page', 'titlePattern': 'Week 8 Discussion',
                             'anchors': ['A city caps rents below the market price', 'say in about 150 words who gains and who loses']},
                            book.reading(2, None, 2, chapter=3)],
                'acceptable': [syllabus()], 'unitWeeks': [2, 8, 9],
                'requirements': [
                    requirement(1, 'About 150 words', 'about 150 words'),
                    requirement(2, 'Uses the supply and demand diagram of Chapter 3', 'supply and demand diagram from Chapter 3'),
                    requirement(3, 'Says who gains and who loses', 'who gains and who loses'),
                    requirement(4, 'Replies to one classmate', 'reply to one classmate')],
                'targets': POST_TARGETS[platform],
                'notes': 'Chapter 3 (week 2) is expected because the prompt names it.'}}
    else:
        rq1, p1, p2, rq2 = (spec_item(spec, k) for k in ('rq1', 'p1', 'p2', 'rq2'))
        out['p1'] = {
            'taskType': 'file-deliverable', 'itemType': 'Assignment',
            'notes': 'Practice course (open textbook, invented school). A field-observation paper handed in as a PDF or Word file, 2 to 3 pages, with a rubric '
                     'on the assignment and format rules in the instructions and the syllabus.',
            'expected': {
                'sources': [page(p1, ['Spend 30 minutes watching one public place', 'two concepts from Chapters 1 to 3']),
                            {'id': 'rubric', 'label': f'{p1["title"]} rubric', 'role': 'rubric', 'titlePattern': exact(p1['title']),
                             'anchors': ['Specific, dated, in your own words; not opinion', 'Quotes the chapters at least once']},
                            book.reading(1, None, 2), book.reading(3, None, 2)],
                'acceptable': [book.reading(2, None, 2), book.notes(1), book.notes(2), book.notes(3), book.slides(1), book.slides(3), syllabus()],
                'requirements': [
                    requirement(1, 'Watch one public place for 30 minutes and take notes', 'watching one public place'),
                    requirement(2, '2 to 3 pages', '2 to 3 pages'),
                    requirement(3, 'Explains what was seen with two concepts from Chapters 1 to 3', 'two concepts from Chapters 1 to 3'),
                    requirement(4, 'Quotes the chapters at least once', 'Quote the chapters at least once'),
                    requirement(5, 'Double spaced, 12 point Times New Roman, one inch margins', 'Double spaced, 12 point Times New Roman'),
                    requirement(6, 'Uploaded as a PDF or Word file', 'Upload a PDF or Word file')],
                'targets': [{'kind': 'file', 'id': 'paper', 'format': 'docx',
                             'statedFormat': {'lineSpacing': 2, 'fontSizePt': 12, 'fontFamily': ['Times New Roman'], 'marginsIn': 1}}],
                'notes': 'The rubric travels in the assignment\'s own block.'}}
        out['rq1'] = {
            'taskType': 'open-writing', 'itemType': 'Assignment',
            'notes': 'Practice course (open textbook, invented school). A six-part set of reading questions handed in as typed text, two to four sentences each.',
            'expected': {
                'sources': [page(rq1, ['Six parts, each worth five points', 'Define the sociological imagination in your own words']),
                            book.reading(1, None, 2), book.reading(2, None, 2), book.reading(3, None, 2)],
                'acceptable': [syllabus()], 'unitWeeks': [1, 2, 3, 4], 'extraItems': ['d3', 'p1'],
                'requirements': [
                    requirement(1, 'Defines the sociological imagination with an example', 'Define the sociological imagination'),
                    requirement(2, 'Names the three perspectives and what each asks about a university', 'three classic sociological perspectives'),
                    requirement(3, 'Independent and dependent variable in the sleep and grades study', 'independent and which is dependent'),
                    requirement(4, 'One strength and one weakness of a survey', 'strength and one weakness of a survey'),
                    requirement(5, 'Ethnocentrism versus cultural relativism with examples', 'ethnocentrism and cultural relativism'),
                    requirement(6, 'Folkway versus more with examples', 'folkway or a more')],
                'targets': [{'kind': 'file', 'id': 'answers', 'format': 'txt', 'description': 'Written answers to the six parts'}],
                'notes': 'Chapters 1 to 3 (weeks 1 to 3) are expected because the set is on them.'}}
        out['p2'] = {
            'taskType': 'file-deliverable', 'itemType': 'Assignment',
            'notes': 'Practice course (open textbook, invented school). A study-critique paper handed in as a PDF or Word file, 3 to 4 pages, with a rubric.',
            'expected': {
                'sources': [page(p2, ['Choose one study described in Chapters 2 to 7', 'what the method could not show']),
                            {'id': 'rubric', 'label': f'{p2["title"]} rubric', 'role': 'rubric', 'titlePattern': exact(p2['title']),
                             'anchors': ['Question, method and finding stated accurately', 'Says what the method could not show']},
                            book.reading(2, None, 2)],
                'acceptable': [syllabus()], 'unitWeeks': [2, 3, 4, 5, 6, 8],
                'requirements': [
                    requirement(1, 'Chooses one study from Chapters 2 to 7', 'Choose one study described in Chapters 2 to 7'),
                    requirement(2, 'States its question, method and finding', 'state its question, its method and its finding'),
                    requirement(3, 'Says what the method could not show', 'what the method could not show'),
                    requirement(4, 'Proposes a different method', 'how a different method would help'),
                    requirement(5, '3 to 4 pages, double spaced, 12 point Times New Roman', '3 to 4 pages'),
                    requirement(6, 'Uploaded as a PDF or Word file', 'Upload a PDF or Word file')],
                'targets': [{'kind': 'file', 'id': 'paper', 'format': 'docx',
                             'statedFormat': {'lineSpacing': 2, 'fontSizePt': 12, 'fontFamily': ['Times New Roman'], 'marginsIn': 1}}],
                'notes': 'Chapter 2 (research methods) is expected because the paper judges a study\'s method.'}}
        out['rq2'] = {
            'taskType': 'open-writing', 'itemType': 'Assignment',
            'notes': 'Practice course (open textbook, invented school). A six-part set of reading questions on chapters 4 to 8, handed in as typed text.',
            'expected': {
                'sources': [page(rq2, ['Explain Durkheim', 'Use Merton']),
                            book.reading(4, None, 2, chapter=5), book.reading(5, None, 2), book.reading(6, None, 2, chapter=7)],
                'acceptable': [syllabus()], 'unitWeeks': [4, 5, 6], 'extraItems': ['d6'],
                'requirements': [
                    requirement(1, 'Mechanical and organic solidarity and a modern workplace', 'mechanical and organic solidarity'),
                    requirement(2, 'Cooley\'s looking-glass self in three steps', 'looking-glass self in three steps'),
                    requirement(3, 'What a total institution is, with two examples', 'total institution'),
                    requirement(4, 'Primary group versus secondary group', 'primary group and a secondary group'),
                    requirement(5, 'Merton\'s strain theory applied to one kind of deviance', 'strain theory to explain one kind of deviance'),
                    requirement(6, 'Labeling theory versus strain theory', 'labeling theory differs from strain theory')],
                'targets': [{'kind': 'file', 'id': 'answers', 'format': 'txt', 'description': 'Written answers to the six parts'}],
                'notes': 'Chapters 4 to 8 are weeks 4 to 6.'}}
        d4 = spec_item(spec, 'd4')
        out['d4'] = {
            'taskType': 'open-writing', 'itemType': 'Discussion',
            'notes': 'Practice course (open textbook, invented school). A weekly seminar discussion: about 150 words on the looking-glass self, then replies to two '
                     'classmates; one classmate has posted. The editor state after the reply control was saved once, nothing typed.',
            'expected': {
                'sources': [{'id': 'page', 'label': f'{d4["title"]} (the prompt)', 'role': 'assignment-page', 'titlePattern': 'Week 4 Discussion',
                             'anchors': ['Cooley says we imagine how others see us', 'Which agent of socialization was involved']},
                            {'id': 'classmate', 'label': 'The classmate\'s post on the board', 'role': 'assignment-page', 'titlePattern': 'Week 4 Discussion',
                             'anchors': ['I started from Chapter 4/5'], 'minAnchors': 1},
                            book.reading(4, None, 2, chapter=4), book.reading(4, None, 2, chapter=5)],
                'acceptable': [syllabus()], 'unitWeeks': [4], 'extraItems': ['rq1'],
                'requirements': [
                    requirement(1, 'About 150 words', 'about 150 words'),
                    requirement(2, 'Describes a moment of changing behaviour because of how others were imagined to see you', 'changed how you act because of how you thought others saw you'),
                    requirement(3, 'Names the agent of socialization involved', 'agent of socialization'),
                    requirement(4, 'Replies to two classmates', 'reply to two classmates')],
                'targets': POST_TARGETS[platform],
                'notes': 'The classmate\'s post is expected because the task ends with replies to classmates.'}}
    return out


# (id, platform, course, item key, title source) — every case of both beds
CASES = [
    ('practice-canvas-econ-ps3', 'canvas', 'econ', 'ps3'), ('practice-canvas-econ-ps5', 'canvas', 'econ', 'ps5'), ('practice-canvas-econ-d2', 'canvas', 'econ', 'd2'),
    ('practice-canvas-soc-p1', 'canvas', 'soc', 'p1'), ('practice-canvas-soc-rq1', 'canvas', 'soc', 'rq1'), ('practice-canvas-soc-d4', 'canvas', 'soc', 'd4'),
    ('practice-moodle-econ-ps3', 'moodle', 'econ', 'ps3'), ('practice-moodle-econ-ps5', 'moodle', 'econ', 'ps5'), ('practice-moodle-econ-d2', 'moodle', 'econ', 'd2'),
    ('practice-moodle-soc-p2', 'moodle', 'soc', 'p2'), ('practice-moodle-soc-rq2', 'moodle', 'soc', 'rq2'), ('practice-moodle-soc-d4', 'moodle', 'soc', 'd4')]


def newest_capture(captures, course_name):
    found = []
    if os.path.isdir(captures):
        for d in os.listdir(captures):
            f = os.path.join(captures, d, 'capture.json')
            if os.path.isfile(f) and json.load(open(f)).get('course') == course_name:
                found.append((os.path.getmtime(f), os.path.join(captures, d)))
    return sorted(found)[-1][1] if found else None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--platform', required=True, choices=list(BEDS))
    ap.add_argument('--student', default='', help='label of the test student whose app captured the pages (Canvas: en)')
    ap.add_argument('--app-data', default='~/Library/Application Support/@copilot/desktop')
    a = ap.parse_args()
    bed = os.path.expanduser(BEDS[a.platform])
    data = os.path.expanduser(a.app_data)
    student = a.student or ('en' if a.platform == 'canvas' else '')
    captures = os.path.join(bed, f'app-data-{student}' if student else 'app-data', 'benchmark', 'course-capture')
    eval_set = os.path.join(data, 'eval-set')
    made = []
    for key in courses.COURSES if hasattr(courses, 'COURSES') else ('econ', 'soc'):
        mine = [c for c in CASES if c[1] == a.platform and c[2] == key]
        book = Book(bed, key)
        spec = courses.spec(key, book.index)
        sheet = sheets(key, book, spec, a.platform)
        snapshot = os.path.join(bed, f'snapshot-{key}')
        capture = newest_capture(captures, NAMES[key])
        if not os.path.isfile(os.path.join(snapshot, 'snapshot.json')) or not capture:
            print(f'skipped {key}: no snapshot in {snapshot} or no capture of "{NAMES[key]}" under {captures}')
            continue
        capture_dir = f'benchmark/course-capture/practice-{a.platform}-{key}'
        snapshot_dir = f'_courses/practice-{a.platform}-{key}'
        for src, dst in ((capture, os.path.join(data, capture_dir)), (snapshot, os.path.join(eval_set, snapshot_dir))):
            if os.path.isdir(dst):
                shutil.rmtree(dst)  # only ever the folders of this practice course
            shutil.copytree(src, dst)
        index = json.load(open(os.path.join(capture, 'capture.json')))
        by_title = {x['title']: x for x in index['assignments']}
        for case_id, _, _, item in mine:
            title = spec_item(spec, item)['title']
            saved = by_title.get(title)
            if not saved:
                print(f'skipped {case_id}: "{title}" is not in the capture')
                continue
            case = sheet[item]
            finalize(case, spec_item(spec, item), spec, book)
            check_anchors(case_id, spec_item(spec, item), spec, case['expected'])
            mode = next((m for m in ('rules', 'ai') if any(k.startswith(f'{m}:{saved["id"]}::') for k in index['pages'])), 'rules')
            folder = os.path.join(eval_set, case_id)
            os.makedirs(folder, exist_ok=True)
            with open(os.path.join(folder, 'case.json'), 'w') as f:
                json.dump({'id': case_id, 'title': title, 'course': NAMES[key], 'courseUrl': index['courseUrl'], 'taskType': case['taskType'], 'itemType': case['itemType'],
                           'url': saved['url'], 'pages': {'kind': 'course-capture', 'dir': capture_dir, 'assignmentId': saved['id'], 'scope': f'{mode}:{saved["id"]}'},
                           'notes': case['notes'], 'courseSnapshot': snapshot_dir}, f, indent=2)
            with open(os.path.join(folder, 'expected.json'), 'w') as f:
                json.dump({'caseId': case_id, 'taskType': case['taskType'], **case['expected'], 'draftedBy': DRAFTED}, f, indent=2)
            made.append(case_id)
    print(f'eval set: {len(made)} {a.platform} case(s) written ({", ".join(made)}); snapshots and pages copied')


if __name__ == '__main__':
    main()
