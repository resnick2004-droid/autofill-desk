"""
Builds the study eval's case sheets (`<eval-set>/_study/<id>/study-case.json`) from course text kept on this
computer: the two practice courses' PDFs (testbed folders) and the owner's saved real courses (the app's
course snapshots). Course text stays in the private eval-set folder, never in the repository.

  <python with pymupdf> apps/desktop/scripts/eval/build-study-cases.py <eval-set> <practice-content> <snapshots>

A sheet starts with no expected concepts and no answer key; they are filled in after a model's answers are
recorded (`npm run eval -- --record-study`) and the answers have been checked against the source.
"""
import json, os, sys, re, glob

def pdf_text(path):
    import fitz
    doc = fitz.open(path)
    return '\n'.join(p.get_text() for p in doc)

def clean(t):
    return re.sub(r'[ \t]+\n', '\n', re.sub(r'\n{3,}', '\n\n', t)).strip()

def practice_unit(root, course, wk):
    idx = json.load(open(f'{root}/{course}/index.json'))
    w = next(x for x in idx['weeks'] if x['n'] == wk)
    files = f'{root}/{course}/files'
    sources = []
    for r in w['reading']:
        if r.get('scanned'): continue
        sources.append({'title': r['title'], 'text': clean(pdf_text(f"{files}/{r['name']}"))})
    sources.append({'title': f"Week {wk:02d} Slides", 'text': clean(pdf_text(f"{files}/{w['slidesPdf']}"))})
    return {'title': f"Week {wk}: {w['title']}", 'sources': sources}

def snapshot_units(snap, course_dir, groups):
    tree = json.load(open(f'{snap}/{course_dir}/tree.json'))
    by = {n['id']: n for n in tree['nodes']}
    texts = {}
    for f in glob.glob(f'{snap}/{course_dir}/items/*.json'):
        d = json.load(open(f))
        texts[d['nodeId']] = (d.get('doc') or {}).get('text', '')
    units = []
    for title, ids in groups:
        srcs = [{'title': by[i]['title'], 'text': texts[i]} for i in ids if texts.get(i)]
        if srcs: units.append({'title': title, 'sources': srcs})
    return tree['courseName'], units

def write(evalset, case):
    d = f"{evalset}/_study/{case['id']}"
    os.makedirs(d, exist_ok=True)
    json.dump(case, open(f'{d}/study-case.json', 'w'), indent=1)
    print(case['id'], sum(len(s['text']) for u in case['units'] for s in u['sources']), 'chars')

def main(evalset, practice, snap):
    write(evalset, {'id': 'practice-econ-quiz2', 'course': 'ECON 101 Principles of Microeconomics',
        'units': [practice_unit(practice, 'econ', 2), practice_unit(practice, 'econ', 3)],
        'exam': {'title': 'Quiz 2: Elasticity (timed, one attempt)', 'about': 'Eight questions. You have 30 minutes once you start and one attempt. A calculator is allowed.', 'expectedConcepts': []},
        'answerKey': [], 'notes': 'Practice course on the Canvas test bed (OpenStax Microeconomics 2e, CC BY 4.0). Quiz text is the test bed seed\'s own.'})
    write(evalset, {'id': 'practice-soc-midterm-quiz', 'course': 'SOC 201 Introduction to Sociology',
        'units': [practice_unit(practice, 'soc', n) for n in (1, 2, 3)],
        'exam': {'title': 'Midterm Reading Quiz (timed, one attempt)', 'about': 'Ten questions on Chapters 1 to 3. You have 25 minutes once you start and one attempt. Open book is allowed.', 'expectedConcepts': []},
        'answerKey': [], 'notes': 'Practice course on the Canvas test bed (OpenStax Sociology 2e, CC BY 4.0). The seed names Chapters 1 to 7; the sheet reads three of them to stay inside the free key.'})
    name, units = snapshot_units(snap, 'econ-wgss-361', [
        ('Module 1: Introduction to Feminist Economics', ['file:4719052', 'file:4719051', 'file:4719053', 'file:4689399']),
        ('Module 2: Introduction to Ethical Economics', ['file:4689480', 'file:4689479', 'file:4689670']),
        ('Module 3: The Woman Question in Development', ['file:4689485', 'file:4689484', 'file:4689671']),
        ('Syllabus', ['file:4676503'])])
    write(evalset, {'id': 'real-wgss361-modules-1-3-quiz', 'course': name, 'units': units,
        'exam': {'title': 'Modules 1 to 3 Quiz', 'about': 'A short quiz on the assigned readings and lecture slides of Modules 1 to 3.', 'expectedConcepts': []},
        'answerKey': [], 'notes': 'The owner\'s saved course (readings and slides as the app saved them). The course lists no quiz; the test is a stand-in the sheet names.'})
    name, units = snapshot_units(snap, 'econ-320-351', [
        ('Syllabus', ['file:4266351']),
        ('Weeks 6 to 12: lesson pages', ['file:4266337', 'file:4266349', 'file:4266350', 'file:4266366'])])
    write(evalset, {'id': 'real-econ320-week12-quiz', 'course': name, 'units': units,
        'exam': {'title': 'Week 12: Quiz', 'about': 'Access your week 12 quiz here! You will only get one attempt so make sure that you read the required reading(s), watch the lecture video, and review the slides before starting.', 'expectedConcepts': []},
        'answerKey': [], 'notes': 'The owner\'s saved course: the portal holds the lectures as video and the book in VitalSource, so the app saved only the syllabus and lesson landing pages. The quiz text is the portal\'s own wording of its quizzes.'})

if __name__ == '__main__':
    main(*sys.argv[1:4])
