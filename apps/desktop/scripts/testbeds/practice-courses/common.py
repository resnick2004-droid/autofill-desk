"""What both test beds' practice-course seeds share: make the files, load the course data.

Stdlib only. Everything downloaded or built lands under <test-bed folder>/practice-content/ (and the
tools' virtual environment under <test-bed folder>/practice-venv/): never in the repo.
"""
import importlib.util
import json
import os
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
COURSES = ('econ', 'soc')


def build_files(home):
    """Downloads the textbooks and practice exams the first time, then makes the weekly files.
    Run again it keeps what it already has (delete practice-content/ to start from nothing)."""
    venv = os.path.join(home, 'practice-venv')
    py = os.path.join(venv, 'bin', 'python')
    if not os.path.isfile(py):
        print('making the tools\' virtual environment (PyMuPDF) in', venv)
        subprocess.run([sys.executable, '-m', 'venv', venv], check=True)
        subprocess.run([py, '-m', 'pip', 'install', '--quiet', '--disable-pip-version-check', 'pymupdf'], check=True)
    for course in COURSES:
        subprocess.run([py, os.path.join(HERE, 'build_content.py'), home, course], check=True)
    return {c: json.load(open(os.path.join(home, 'practice-content', c, 'index.json'))) for c in COURSES}


def load_specs(home):
    spec = importlib.util.spec_from_file_location('practice_courses', os.path.join(HERE, 'courses.py'))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    indexes = build_files(home)
    return {c: mod.spec(c, indexes[c]) for c in COURSES}, indexes


def file_path(home, course, name):
    return os.path.join(home, 'practice-content', course, 'files', name)


def gift_escape(s):
    for ch in ('\\', '~', '=', '#', '{', '}', ':'):
        s = s.replace(ch, '\\' + ch)
    return s


def gift(questions):
    """The quiz questions as a GIFT file (Moodle's own import format)."""
    out = []
    for i, q in enumerate(questions, start=1):
        text = gift_escape(q['text'])
        name = f'Q{i}'
        t = q['type']
        if t == 'mc':
            right, *wrong = q['choices']
            body = '=' + gift_escape(right) + ' ' + ' '.join('~' + gift_escape(w) for w in wrong)
        elif t == 'num':
            tol = q.get('tol') or 0
            body = '#%s:%s' % (q['answer'], tol)
        elif t == 'short':
            body = ' '.join('=' + gift_escape(a) for a in q['answers'])
        elif t == 'tf':
            body = 'TRUE' if q['truth'] else 'FALSE'
        else:
            body = ''
        out.append(f'::{name}::[html]{text} {{{body}}}\n')
    return '\n'.join(out)
