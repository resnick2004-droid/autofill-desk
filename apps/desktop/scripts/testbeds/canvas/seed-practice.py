#!/usr/bin/env python3
"""Fills the local Canvas test bed with the two practice courses (docs/live-testing.md, "Practice courses"),
beside the invented HIST 210 course, which stays as it is.

  python3 apps/desktop/scripts/testbeds/canvas/seed-practice.py        # both courses, from scratch

Downloads the openly licensed textbooks (and MIT OpenCourseWare practice exams) into
~/canvas-lms-testbed/practice-content/ the first time (manifest: ../practice-courses/manifest.json),
makes the weekly readings, scanned handouts and slides, then makes the courses through Canvas's API:
12 weekly modules each, discussions, papers with rubrics or problem sets, quizzes (one timed with a
single attempt), an exam date in the syllabus, the test students and a second student. A new run
removes the two courses an earlier run made and makes them again. Needs seed.py to have run once
(the test student) and the instance up. Local only: --base must be on localhost.
"""
import argparse
import importlib.util
import json
import os
import secrets
import sys
import urllib.parse

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, '..', 'practice-courses'))
import common  # noqa: E402

_spec = importlib.util.spec_from_file_location('canvas_seed', os.path.join(HERE, 'seed.py'))
cs = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(cs)


def when(days, hour=23, minute=59):
    return cs.when(days, hour, minute)


def make_user(account, name, locale='en'):
    return cs.api('POST', f'/accounts/{account}/users', {
        'user': {'name': name, 'skip_registration': True, 'locale': locale},
        'pseudonym': {'unique_id': f'{name.lower().replace(" ", ".")}{secrets.token_hex(3)}@canvas.test', 'password': secrets.token_urlsafe(12), 'send_confirmation': False},
        'communication_channel': {'skip_confirmation': True}})


def question(q):
    t = q['type']
    base = {'question_name': q['text'][:40], 'points_possible': q['points'], 'question_text': f'<p>{q["text"]}</p>'}
    if t == 'mc':
        answers = {str(i): {'answer_text': c, 'answer_weight': 100 if i == 0 else 0} for i, c in enumerate(q['choices'])}
        return {**base, 'question_type': 'multiple_choice_question', 'answers': answers}
    if t == 'num':
        return {**base, 'question_type': 'numerical_question', 'answers': {'0': {
            'numerical_answer_type': 'exact_answer', 'answer_exact': q['answer'], 'answer_error_margin': q.get('tol') or 0, 'answer_weight': 100}}}
    if t == 'short':
        return {**base, 'question_type': 'short_answer_question', 'answers': {str(i): {'answer_text': a, 'answer_weight': 100} for i, a in enumerate(q['answers'])}}
    if t == 'tf':
        return {**base, 'question_type': 'true_false_question', 'answers': {
            '0': {'answer_text': 'True', 'answer_weight': 100 if q['truth'] else 0}, '1': {'answer_text': 'False', 'answer_weight': 0 if q['truth'] else 100}}}
    return {**base, 'question_type': 'essay_question'}


def rubric_params(title, criteria):
    out = {}
    for i, (desc, long, ratings) in enumerate(criteria):
        out[str(i)] = {'description': desc, 'long_description': long, 'points': max(p for _, p in ratings),
                       'ratings': {str(j): {'description': d, 'points': p} for j, (d, p) in enumerate(ratings)}}
    return {'title': title, 'criteria': out}


def seed_course(account, spec, home, students, classmate, result):
    # One of each: an earlier run's course of the same code goes first
    found = cs.api('GET', f'/accounts/{account}/courses?search_term={urllib.parse.quote(spec["code"])}&per_page=50')
    for old in found:
        if old.get('course_code') == spec['code']:
            cs.api('DELETE', f'/courses/{old["id"]}', {'event': 'delete'})
    course = cs.api('POST', f'/accounts/{account}/courses', {
        'course': {'name': spec['name'], 'course_code': spec['code'], 'syllabus_body': spec['syllabus'], 'default_view': 'modules'}, 'offer': True})
    c = course['id']
    for u in students + [classmate]:
        cs.api('POST', f'/courses/{c}/enrollments', {'enrollment': {'user_id': u['id'], 'type': 'StudentEnrollment', 'enrollment_state': 'active', 'notify': False}})

    uploaded = {}
    for key, f in spec['files'].items():
        with open(common.file_path(home, spec['key'], f['name']), 'rb') as fh:
            folder = 'slides' if f['name'].startswith('Week') and 'Slides' in f['name'] else ('practice-exams' if f['name'].startswith('MIT') else 'readings')
            uploaded[key] = cs.upload(c, f['name'], f['mime'], fh.read(), folder)

    made = {}  # key -> ('Assignment'|'Discussion'|'Quiz', id)
    for a in spec['assignments']:
        types = ['online_text_entry'] if a['submit'] == 'text' else ['online_upload']
        extra = {'allowed_extensions': a['exts']} if a.get('exts') else {}
        row = cs.api('POST', f'/courses/{c}/assignments', {'assignment': {
            'name': a['title'], 'description': a['html'], 'submission_types': types, 'due_at': when(a['due']), 'points_possible': a['points'], 'published': True, **extra}})
        made[a['key']] = ('Assignment', row['id'])
        if a.get('rubric'):
            title, criteria = spec['rubrics'][a['rubric']]
            cs.api('POST', f'/courses/{c}/rubrics', {'rubric': rubric_params(title, criteria), 'rubric_association': {
                'association_id': row['id'], 'association_type': 'Assignment', 'purpose': 'grading', 'use_for_grading': True}})
    for d in spec['discussions']:
        row = cs.api('POST', f'/courses/{c}/discussion_topics', {
            'title': d['title'], 'message': d['html'], 'published': True, 'discussion_type': 'threaded',
            'assignment': {'points_possible': d['points'], 'due_at': when(d['due'])}})
        made[d['key']] = ('Discussion', row['id'])
        for post in d.get('classmate', []):
            cs.api('POST', f'/courses/{c}/discussion_topics/{row["id"]}/entries', {'message': f'<p><strong>{post["title"]}.</strong> {post["message"]}</p>'}, as_user=classmate['id'])
    for q in spec['quizzes']:
        total = sum(x['points'] for x in q['questions'])
        body = {'title': q['title'], 'description': q['html'], 'quiz_type': 'assignment', 'due_at': when(q['due']), 'allowed_attempts': q['attempts'],
                'scoring_policy': 'keep_highest', 'published': False, 'points_possible': total}
        if q['limit']:
            body['time_limit'] = q['limit']
        row = cs.api('POST', f'/courses/{c}/quizzes', {'quiz': body})
        for x in q['questions']:
            cs.api('POST', f'/courses/{c}/quizzes/{row["id"]}/questions', {'question': question(x)})
        cs.api('PUT', f'/courses/{c}/quizzes/{row["id"]}', {'quiz': {'published': True}})
        made[q['key']] = ('Quiz', row['id'])

    modules = []
    for week in spec['weeks']:
        m = cs.api('POST', f'/courses/{c}/modules', {'module': {'name': week['title']}})
        for it in week['items']:
            kind = it['kind']
            if kind == 'subheader':
                item = {'type': 'SubHeader', 'title': it['title']}
            elif kind == 'page':
                page = cs.api('POST', f'/courses/{c}/pages', {'wiki_page': {'title': it['title'], 'body': it['html'], 'published': True}})
                item = {'type': 'Page', 'page_url': page['url'], 'title': it['title']}
            elif kind == 'file':
                item = {'type': 'File', 'content_id': uploaded[it['file']]['id'], 'title': it['title']}
            else:
                typ, ident = made[it['key']]
                title = next(x['title'] for x in spec['assignments'] + spec['discussions'] + spec['quizzes'] if x['key'] == it['key'])
                item = {'type': typ, 'content_id': ident, 'title': title}
            row = cs.api('POST', f'/courses/{c}/modules/{m["id"]}/items', {'module_item': item})
            if item['type'] != 'SubHeader':
                cs.api('PUT', f'/courses/{c}/modules/{m["id"]}/items/{row["id"]}', {'module_item': {'published': True}})
        cs.api('PUT', f'/courses/{c}/modules/{m["id"]}', {'module': {'published': True}})
        modules.append(m['id'])

    # The first test student has already handed one thing in
    work = spec['studentWork']
    cs.api('POST', f'/courses/{c}/assignments/{made[work["assignment"]][1]}/submissions', {
        'submission': {'submission_type': 'online_text_entry', 'body': f'<p>{work["text"]}</p>'}}, as_user=students[0]['id'])
    result[spec['key']] = {'id': c, 'url': f'{cs.BASE}/courses/{c}', 'modules': len(modules), 'files': len(uploaded),
                           'items': {k: {'kind': v[0], 'id': v[1]} for k, v in made.items()}}
    print(f'{spec["name"]}: course {c}, {len(modules)} modules, {len(uploaded)} files, {len(spec["quizzes"])} quizzes, '
          f'{len(spec["discussions"])} discussions, {len(spec["assignments"])} assignments')


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--base', default='http://localhost:3000')
    ap.add_argument('--testbed-dir', default='~/canvas-lms-testbed')
    a = ap.parse_args()
    cs.BASE = a.base.rstrip('/')
    if (urllib.parse.urlparse(cs.BASE).hostname or '') not in ('localhost', '127.0.0.1'):
        sys.exit('This seeds a LOCAL test instance only: --base must be on localhost.')
    home = os.path.expanduser(a.testbed_dir)
    cs.TOKEN = open(os.path.join(home, 'seed-token.txt')).read().strip()
    first = json.load(open(os.path.join(home, 'seed-result.json')))
    specs, _ = common.load_specs(home)
    accounts = [x for x in cs.api('GET', '/accounts') if (x.get('name') or '') != 'Site Admin']
    account = sorted(accounts, key=lambda x: x['id'])[0]['id']
    # Every test student the bed has (the first one and any added with --add-student), so each can be the app's student
    students = [{'id': first['student']['id']}]
    for u in cs.api('GET', f'/accounts/{account}/users?search_term=Test%20Student&per_page=50'):
        if u['id'] not in [s['id'] for s in students]:
            students.append({'id': u['id']})
    classmate = next((u for u in cs.api('GET', f'/accounts/{account}/users?search_term=Practice%20Classmate') if u['name'] == 'Practice Classmate'), None) or make_user(account, 'Practice Classmate')
    result = {'classmate': classmate['id'], 'students': [s['id'] for s in students]}
    for key in common.COURSES:
        seed_course(account, specs[key], home, students, classmate, result)
    out = os.path.join(home, 'practice-result.json')
    with open(os.open(out, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), 'w') as f:
        json.dump(result, f, indent=2)
    print('practice courses seeded; result in', out)


if __name__ == '__main__':
    main()
