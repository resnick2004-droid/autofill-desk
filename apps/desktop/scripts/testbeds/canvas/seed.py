#!/usr/bin/env python3
"""
Seeds the local open-source Canvas test bed (docs/live-testing.md, "Canvas test bed") with an
invented course, so the read-only Canvas course reader and the checklist can be run against real
Canvas pages and its real API with no school account.

Everything here is made up (course, people, readings). Nothing touches a real school.

  python3 seed.py --base http://localhost:3000 --token-file ~/canvas-lms-testbed/seed-token.txt \
                  --out ~/canvas-lms-testbed/seed-result.json

The token is an admin token of the LOCAL instance. The result file lists the ids made and the test
student's sign-in (a throwaway for this instance only). Python standard library only.
"""
import argparse
import datetime as dt
import io
import json
import os
import secrets
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request
import zipfile

# ── tiny HTTP helpers ──────────────────────────────────────────────────────────────────────────

BASE = ''
TOKEN = ''


def flat(prefix, value, out):
    """Canvas takes nested params as a[b][c]=v and lists as a[]=v."""
    if isinstance(value, dict):
        for k, v in value.items():
            flat(f'{prefix}[{k}]' if prefix else k, v, out)
    elif isinstance(value, (list, tuple)):
        for v in value:
            flat(f'{prefix}[]', v, out)
    elif isinstance(value, bool):
        out.append((prefix, 'true' if value else 'false'))
    elif value is not None:
        out.append((prefix, str(value)))
    return out


def api(method, path, params=None, as_user=None):
    pairs = flat('', params or {}, [])
    if as_user:
        pairs.append(('as_user_id', str(as_user)))
    url = BASE + '/api/v1' + path
    data = None
    if method == 'GET':
        if pairs:
            url += '?' + urllib.parse.urlencode(pairs)
    else:
        data = urllib.parse.urlencode(pairs).encode()
    req = urllib.request.Request(url, data=data, method=method, headers={'Authorization': 'Bearer ' + TOKEN})
    try:
        with urllib.request.urlopen(req, timeout=120) as res:
            body = res.read().decode('utf-8', 'replace')
            return json.loads(body) if body.strip() else {}
    except urllib.error.HTTPError as e:
        detail = e.read().decode('utf-8', 'replace')[:400]
        raise SystemExit(f'{method} {path} failed: {e.code} {detail}')


def upload(course_id, name, content_type, data, folder):
    """The documented three steps: say what is coming, send the bytes where told, confirm."""
    first = api('POST', f'/courses/{course_id}/files', {
        'name': name, 'size': len(data), 'content_type': content_type, 'parent_folder_path': folder, 'on_duplicate': 'overwrite'
    })
    boundary = '----seed' + secrets.token_hex(8)
    body = io.BytesIO()
    for k, v in (first.get('upload_params') or {}).items():
        body.write(f'--{boundary}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode())
    body.write(f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="{name}"\r\nContent-Type: {content_type}\r\n\r\n'.encode())
    body.write(data)
    body.write(f'\r\n--{boundary}--\r\n'.encode())
    req = urllib.request.Request(first['upload_url'], data=body.getvalue(), method='POST', headers={
        'Content-Type': f'multipart/form-data; boundary={boundary}', 'Authorization': 'Bearer ' + TOKEN
    })

    class NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, *a, **k):
            return None

    opener = urllib.request.build_opener(NoRedirect)
    try:
        with opener.open(req, timeout=120) as res:
            out = json.loads(res.read().decode() or '{}')
    except urllib.error.HTTPError as e:
        if e.code in (301, 302, 303) and e.headers.get('Location'):
            confirm = urllib.request.Request(e.headers['Location'], method='GET', headers={'Authorization': 'Bearer ' + TOKEN})
            with urllib.request.urlopen(confirm, timeout=120) as res:
                out = json.loads(res.read().decode() or '{}')
        else:
            raise SystemExit(f'upload of {name} failed: {e.code} {e.read().decode("utf-8", "replace")[:300]}')
    if not out.get('id'):
        raise SystemExit(f'upload of {name} gave no file id: {str(out)[:200]}')
    return out


# ── invented documents ─────────────────────────────────────────────────────────────────────────

def text_pdf(title, paragraphs, lines_per_page=40):
    """A plain text PDF (Helvetica, one column), several pages: enough for a real PDF reader."""
    import textwrap
    lines = [title, '']
    for p in paragraphs:
        lines += textwrap.wrap(p, 88) + ['']
    pages = [lines[i:i + lines_per_page] for i in range(0, len(lines), lines_per_page)] or [[]]
    objs = []

    def esc(s):
        return s.replace('\\', '\\\\').replace('(', '\\(').replace(')', '\\)')

    n_pages = len(pages)
    font_id = 3 + 2 * n_pages
    kids = ' '.join(f'{3 + 2 * i} 0 R' for i in range(n_pages))
    objs.append('<< /Type /Catalog /Pages 2 0 R >>')
    objs.append(f'<< /Type /Pages /Kids [{kids}] /Count {n_pages} >>')
    for i, pl in enumerate(pages):
        stream = 'BT /F1 11 Tf 72 740 Td 15 TL\n' + '\n'.join(f'({esc(l)}) Tj T*' for l in pl) + '\nET'
        objs.append(f'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents {4 + 2 * i} 0 R /Resources << /Font << /F1 {font_id} 0 R >> >> >>')
        objs.append(f'<< /Length {len(stream.encode("latin-1", "replace"))} >>\nstream\n{stream}\nendstream')
    objs.append('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>')
    out = io.BytesIO()
    out.write(b'%PDF-1.4\n')
    offsets = []
    for i, o in enumerate(objs):
        offsets.append(out.tell())
        out.write(f'{i + 1} 0 obj\n{o}\nendobj\n'.encode('latin-1', 'replace'))
    xref = out.tell()
    out.write(f'xref\n0 {len(objs) + 1}\n0000000000 65535 f \n'.encode())
    for off in offsets:
        out.write(f'{off:010d} 00000 n \n'.encode())
    out.write(f'trailer\n<< /Size {len(objs) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n'.encode())
    return out.getvalue()


def xml_text(s):
    return s.replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;')


def docx(title, paragraphs):
    body = ''.join(f'<w:p><w:r><w:t xml:space="preserve">{xml_text(p)}</w:t></w:r></w:p>' for p in [title] + paragraphs)
    doc = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
           '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>'
           f'{body}<w:sectPr/></w:body></w:document>')
    types = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
             '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
             '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
             '<Default Extension="xml" ContentType="application/xml"/>'
             '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
             '</Types>')
    rels = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>'
            '</Relationships>')
    out = io.BytesIO()
    with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as z:
        z.writestr('[Content_Types].xml', types)
        z.writestr('_rels/.rels', rels)
        z.writestr('word/document.xml', doc)
    return out.getvalue()


def pptx(slides):
    """slides: [(title, [bullets])]. The parts a presentation must have, kept to the least."""
    ns = ('xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" '
          'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" '
          'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"')
    rel_ns = 'http://schemas.openxmlformats.org/package/2006/relationships'
    od = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
    head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    empty_tree = '<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld>'

    def shape(i, name, paras):
        runs = ''.join(f'<a:p><a:r><a:rPr lang="en-US"/><a:t>{xml_text(t)}</a:t></a:r></a:p>' for t in paras)
        return (f'<p:sp><p:nvSpPr><p:cNvPr id="{i}" name="{name}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr/>'
                f'<p:txBody><a:bodyPr/><a:lstStyle/>{runs}</p:txBody></p:sp>')

    out = io.BytesIO()
    with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as z:
        overrides = ''.join(
            f'<Override PartName="/ppt/slides/slide{i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>'
            for i in range(len(slides)))
        z.writestr('[Content_Types].xml', head + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
                   '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
                   '<Default Extension="xml" ContentType="application/xml"/>'
                   '<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>'
                   '<Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>'
                   '<Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>'
                   '<Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>'
                   f'{overrides}</Types>')
        z.writestr('_rels/.rels', head + f'<Relationships xmlns="{rel_ns}"><Relationship Id="rId1" Type="{od}/officeDocument" Target="ppt/presentation.xml"/></Relationships>')
        ids = ''.join(f'<p:sldId id="{256 + i}" r:id="rId{i + 2}"/>' for i in range(len(slides)))
        z.writestr('ppt/presentation.xml', head + f'<p:presentation {ns}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>'
                   f'<p:sldIdLst>{ids}</p:sldIdLst><p:sldSz cx="9144000" cy="6858000"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>')
        prels = f'<Relationship Id="rId1" Type="{od}/slideMaster" Target="slideMasters/slideMaster1.xml"/>' + ''.join(
            f'<Relationship Id="rId{i + 2}" Type="{od}/slide" Target="slides/slide{i + 1}.xml"/>' for i in range(len(slides)))
        z.writestr('ppt/_rels/presentation.xml.rels', head + f'<Relationships xmlns="{rel_ns}">{prels}</Relationships>')
        z.writestr('ppt/slideMasters/slideMaster1.xml', head + f'<p:sldMaster {ns}>{empty_tree}'
                   '<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>'
                   '<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst></p:sldMaster>')
        z.writestr('ppt/slideMasters/_rels/slideMaster1.xml.rels', head + f'<Relationships xmlns="{rel_ns}">'
                   f'<Relationship Id="rId1" Type="{od}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>'
                   f'<Relationship Id="rId2" Type="{od}/theme" Target="../theme/theme1.xml"/></Relationships>')
        z.writestr('ppt/slideLayouts/slideLayout1.xml', head + f'<p:sldLayout {ns} type="titleOnly">{empty_tree}</p:sldLayout>')
        z.writestr('ppt/slideLayouts/_rels/slideLayout1.xml.rels', head + f'<Relationships xmlns="{rel_ns}">'
                   f'<Relationship Id="rId1" Type="{od}/slideMaster" Target="../slideMasters/slideMaster1.xml"/></Relationships>')
        colours = ''.join(f'<a:{n}><a:srgbClr val="{v}"/></a:{n}>' for n, v in [
            ('dk1', '000000'), ('lt1', 'FFFFFF'), ('dk2', '1F2937'), ('lt2', 'F3F4F6'), ('accent1', '2563EB'), ('accent2', '059669'),
            ('accent3', 'D97706'), ('accent4', 'DC2626'), ('accent5', '7C3AED'), ('accent6', '0891B2'), ('hlink', '2563EB'), ('folHlink', '7C3AED')])
        font = '<a:latin typeface="Arial"/><a:ea typeface=""/><a:cs typeface=""/>'
        fill = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>'
        line = '<a:ln><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln>'
        z.writestr('ppt/theme/theme1.xml', head + '<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Plain"><a:themeElements>'
                   f'<a:clrScheme name="Plain">{colours}</a:clrScheme>'
                   f'<a:fontScheme name="Plain"><a:majorFont>{font}</a:majorFont><a:minorFont>{font}</a:minorFont></a:fontScheme>'
                   f'<a:fmtScheme name="Plain"><a:fillStyleLst>{fill * 3}</a:fillStyleLst><a:lnStyleLst>{line * 3}</a:lnStyleLst>'
                   '<a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst>'
                   f'<a:bgFillStyleLst>{fill * 3}</a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>')
        for i, (title, bullets) in enumerate(slides):
            z.writestr(f'ppt/slides/slide{i + 1}.xml', head + f'<p:sld {ns}><p:cSld><p:spTree>'
                       '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>'
                       f'{shape(2, "Title", [title])}{shape(3, "Content", bullets)}</p:spTree></p:cSld></p:sld>')
            z.writestr(f'ppt/slides/_rels/slide{i + 1}.xml.rels', head + f'<Relationships xmlns="{rel_ns}">'
                       f'<Relationship Id="rId1" Type="{od}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/></Relationships>')
    return out.getvalue()


# ── the invented course ────────────────────────────────────────────────────────────────────────

def when(days, hour=23, minute=59):
    d = (dt.datetime.utcnow() + dt.timedelta(days=days)).replace(hour=hour, minute=minute, second=0, microsecond=0)
    return d.strftime('%Y-%m-%dT%H:%M:%SZ')


LEDGER = [
    'Okafor opens with the ledger kept by the harbor master of the invented port of Saltmere between 1612 and 1640. '
    'Each line names a ship, its home port, its cargo, the duty paid and the days it waited for a berth.',
    'Her first claim is that waiting time, not distance, set the price of pepper in Saltmere. A ship that waited '
    'twelve days for a berth paid crew wages and spoilage that no map could show, and the ledger lets her count them.',
    'Her second claim is that the duty was collected unevenly. Ships of the chartered company paid a flat duty per '
    'voyage; independent masters paid by the bale. In years of large cargoes the company paid far less per bale.',
    'She argues that this difference, more than skill or capital, explains why independent masters left the pepper '
    'trade for salted fish by 1630: fish was taxed by the barrel for everyone.',
    'The chapter closes with a caution. A ledger records what the harbor master chose to write down. Night landings '
    'on the north beach appear nowhere, and Okafor estimates from court records that they were a fifth of all pepper.',
] * 4

SHIPS = [
    'Lindqvist compares two hull designs used on the Saltmere run: the broad cog, cheap to build and slow, and the '
    'narrow fluyt, which needed a smaller crew for the same hold.',
    'He shows from crew lists that a fluyt of 200 tons sailed with eighteen hands where a cog needed thirty. Wages were '
    'the largest running cost of a voyage, so the saving was decisive on long routes.',
    'The fluyt carried few guns. Lindqvist argues it spread only where convoys or treaties made piracy rare, and that '
    'the cog survived on routes where a master had to defend his own cargo.',
] * 5

NOTES_1 = ('<h2>Week 1 lecture notes: Ports</h2><p>A port is a place where a cargo changes hands and a price is set. '
           'This week we ask what made one port cheaper to use than another.</p><ul><li>Berths and waiting time</li>'
           '<li>Duties: by the voyage, by the bale, by the barrel</li><li>What a ledger leaves out</li></ul>'
           '<p>Read <em>The Harbor Ledger</em> before Thursday. Bring one line of the ledger you found surprising.</p>')
NOTES_2 = ('<h2>Week 2 lecture notes: Ships</h2><p>Hull design decided crew size, and crew size decided cost. '
           'Compare the cog and the fluyt using Lindqvist.</p><p>Key terms: tonnage, crew ratio, convoy.</p>')
SYLLABUS = ('<h2>HIST 210 Maritime Trade</h2><p>Instructor: Dr. Imani Vale (invented). This course studies how goods '
            'moved by sea between 1500 and 1700 and who paid for it.</p><h3>Written work</h3><p>All papers are double '
            'spaced, 12 point Times New Roman, with one inch margins, and are submitted as a PDF. Late work loses five '
            'points a day.</p><h3>Readings</h3><ul><li>The Harbor Ledger - Okafor (6 pp)</li><li>Hulls and Hands - '
            'Lindqvist (5 pp)</li></ul><h3>Grading</h3><p>Responses 30%, discussions 20%, quiz 10%, final paper 40%.</p>')


def save_student_token(user_id, home, file_name):
    """A token for one test student, saved (mode 600) beside the instance. A token an admin makes for
    another user through the API starts "pending" and is refused, so it is made inside the web
    container, the way setup.sh makes the admin's."""
    token_path = os.path.join(home, file_name)
    compose_dir = os.path.join(home, 'canvas-lms')
    inside = '/usr/src/app/tmp/student-token.txt'
    ruby = (f'File.write("{inside}", User.find({int(user_id)}).access_tokens'
            '.create!(purpose: "testbed student read").full_token)')
    token = ''
    try:
        subprocess.run(['docker-compose', 'exec', '-T', 'web', 'bundle', 'exec', 'rails', 'runner', ruby],
                       cwd=compose_dir, check=True, capture_output=True, timeout=300)
        token = subprocess.run(['docker-compose', 'exec', '-T', 'web', 'cat', inside], cwd=compose_dir,
                               check=True, capture_output=True, timeout=60).stdout.decode().strip()
        subprocess.run(['docker-compose', 'exec', '-T', 'web', 'rm', '-f', inside], cwd=compose_dir,
                       capture_output=True, timeout=60)
    except (OSError, subprocess.SubprocessError):
        token = ''
    if token:
        with open(os.open(token_path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), 'w') as f:
            f.write(token)
    else:
        print(f'Could not make the student token in {compose_dir}. Make one for user {user_id} '
              f'in the web container and save it as {token_path}')
    return bool(token)


def add_student(out_path, label, locale):
    """One more test student in the seeded course, with nothing handed in and no quiz attempt: a clean
    state for a run that may start something. `locale` sets the language Canvas shows them."""
    home = os.path.dirname(os.path.expanduser(out_path))
    seeded = json.load(open(os.path.expanduser(out_path)))
    course = seeded['course']['id']
    accounts = [a for a in api('GET', '/accounts') if (a.get('name') or '') != 'Site Admin']
    account = sorted(accounts, key=lambda a: a['id'])[0]['id']
    user = {'name': f'Test Student {label.title()}', 'skip_registration': True}
    if locale:
        user['locale'] = locale
    student = api('POST', f'/accounts/{account}/users', {
        'user': user,
        'pseudonym': {'unique_id': f'student{secrets.token_hex(3)}@canvas.test', 'password': secrets.token_urlsafe(12), 'send_confirmation': False},
        'communication_channel': {'skip_confirmation': True}
    })
    api('POST', f'/courses/{course}/enrollments', {'enrollment': {'user_id': student['id'], 'type': 'StudentEnrollment', 'enrollment_state': 'active', 'notify': False}})
    if save_student_token(student['id'], home, f'student-token-{label}.txt'):
        print(f'added test student "{label}" (user {student["id"]}, language {locale or "the instance default"})')


def seed(out_path):
    result = {'base': BASE}
    # The school's own account, not Site Admin (courses cannot live there)
    accounts = [a for a in api('GET', '/accounts') if (a.get('name') or '') != 'Site Admin']
    if not accounts:
        raise SystemExit('no school account found on this instance')
    account = sorted(accounts, key=lambda a: a['id'])[0]['id']

    # People (throwaways of this instance)
    student_password = secrets.token_urlsafe(12)
    student = api('POST', f'/accounts/{account}/users', {
        'user': {'name': 'Test Student', 'short_name': 'Test Student', 'sortable_name': 'Student, Test', 'skip_registration': True},
        'pseudonym': {'unique_id': f'student{secrets.token_hex(3)}@canvas.test', 'password': student_password, 'send_confirmation': False},
        'communication_channel': {'skip_confirmation': True}
    })
    other = api('POST', f'/accounts/{account}/users', {
        'user': {'name': 'Other Classmate', 'skip_registration': True},
        'pseudonym': {'unique_id': f'classmate{secrets.token_hex(3)}@canvas.test', 'password': secrets.token_urlsafe(12), 'send_confirmation': False},
        'communication_channel': {'skip_confirmation': True}
    })
    result['student'] = {'id': student['id'], 'login': student['login_id'], 'password': student_password, 'name': 'Test Student'}

    # The current course
    course = api('POST', f'/accounts/{account}/courses', {
        'course': {'name': 'HIST 210 Maritime Trade', 'course_code': 'HIST-210', 'syllabus_body': SYLLABUS, 'default_view': 'modules'},
        'offer': True
    })
    c = course['id']
    result['course'] = {'id': c, 'url': f'{BASE}/courses/{c}'}
    for u in (student, other):
        api('POST', f'/courses/{c}/enrollments', {'enrollment': {'user_id': u['id'], 'type': 'StudentEnrollment', 'enrollment_state': 'active', 'notify': False}})

    # Files
    files = {
        'ledger': upload(c, 'The Harbor Ledger - Okafor.pdf', 'application/pdf', text_pdf('The Harbor Ledger', LEDGER), 'readings'),
        'ships': upload(c, 'Hulls and Hands - Lindqvist.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', docx('Hulls and Hands', SHIPS), 'readings'),
        'slides': upload(c, 'Week 2 Slides - Ships.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation', pptx([
            ('Ships of the Saltmere run', ['Cog: broad, cheap, thirty hands', 'Fluyt: narrow, eighteen hands for the same hold']),
            ('Why crew size mattered', ['Wages were the largest running cost', 'A smaller crew paid for the ship in a few voyages']),
            ('Where the fluyt did not spread', ['Few guns', 'Only where convoys or treaties made piracy rare'])]), 'slides'),
        'handbook': upload(c, 'Final Paper Handout.pdf', 'application/pdf', text_pdf('Final Paper Handout', [
            'Write a paper of 3 to 4 pages answering one question: did taxes or ship design do more to decide who could trade pepper at Saltmere?',
            'Use both course readings. Quote the ledger at least once. Double spaced, 12 point Times New Roman, one inch margins. Submit as a PDF.',
            'A strong paper takes a side, deals with the best evidence against it, and says what the ledger cannot show.']), 'handouts'),
    }
    result['files'] = {k: v['id'] for k, v in files.items()}

    # Pages (more than ten, so a listing needs a second page)
    pages = {}
    for title, body in [('Week 1 Lecture Notes', NOTES_1), ('Week 2 Lecture Notes', NOTES_2),
                        ('How to Read a Ledger', '<p>Read down a column before you read across a line. Count before you quote.</p>')]:
        pages[title] = api('POST', f'/courses/{c}/pages', {'wiki_page': {'title': title, 'body': body, 'published': True}})
    for i in range(1, 11):
        api('POST', f'/courses/{c}/pages', {'wiki_page': {
            'title': f'Glossary {i:02d}', 'body': f'<p>Glossary entry {i}: an invented term of the Saltmere trade, kept outside the modules.</p>', 'published': True}})

    # Assignments
    def assignment(name, description, types, due, points=20, **more):
        return api('POST', f'/courses/{c}/assignments', {'assignment': {
            'name': name, 'description': description, 'submission_types': types, 'due_at': due, 'points_possible': points, 'published': True, **more}})

    past = assignment('Week 0 Check-in', '<p>Introduce yourself in three sentences and say which port you would most like to visit.</p>', ['online_text_entry'], when(-5), 5)
    overdue = assignment('Week 1 Reading Notes', '<p>Post half a page of notes on <em>The Harbor Ledger</em>: its two claims and its caution.</p>', ['online_text_entry'], when(-1), 10)
    response = assignment('Week 1 Response', (
        '<p>In 300 to 400 words, answer: according to <em>The Harbor Ledger</em>, why did waiting time matter more than distance '
        'for the price of pepper at Saltmere? Use at least one detail from the ledger and one from the lecture notes.</p>'
        '<p>Type your answer in the text box.</p>'), ['online_text_entry'], when(2))
    paper = assignment('Final Paper', (
        '<p>Write the final paper described in the <a href="%s/courses/%s/files/%s">Final Paper Handout</a>.</p>'
        '<p>3 to 4 pages, double spaced, 12 point Times New Roman, submitted as a PDF.</p>') % (BASE, c, files['handbook']['id']),
        ['online_upload'], when(10), 100, allowed_extensions=['pdf'])
    future = api('POST', f'/courses/{c}/assignments', {'assignment': {
        'name': 'Week 4 Response (not open yet)', 'description': '<p>Opens later.</p>', 'submission_types': ['online_text_entry'],
        'due_at': when(20), 'points_possible': 20, 'published': False}})
    result['assignments'] = {'past_submitted': past['id'], 'overdue_open': overdue['id'], 'response': response['id'], 'paper': paper['id'], 'unpublished': future['id']}

    # A rubric on the paper
    api('POST', f'/courses/{c}/rubrics', {
        'rubric': {'title': 'Final Paper Rubric', 'criteria': {
            '0': {'description': 'Argument', 'long_description': 'Takes a side and answers the best evidence against it', 'points': 40,
                  'ratings': {'0': {'description': 'Clear and defended', 'points': 40}, '1': {'description': 'Stated, thinly defended', 'points': 25}, '2': {'description': 'No position', 'points': 0}}},
            '1': {'description': 'Use of both readings', 'long_description': 'Quotes the ledger at least once; uses Lindqvist on crews', 'points': 40,
                  'ratings': {'0': {'description': 'Both, accurately', 'points': 40}, '1': {'description': 'One reading only', 'points': 20}, '2': {'description': 'Neither', 'points': 0}}},
            '2': {'description': 'Format', 'long_description': 'Double spaced, 12 point, 3 to 4 pages, PDF', 'points': 20,
                  'ratings': {'0': {'description': 'As asked', 'points': 20}, '1': {'description': 'Not as asked', 'points': 0}}}}},
        'rubric_association': {'association_id': paper['id'], 'association_type': 'Assignment', 'purpose': 'grading', 'use_for_grading': True}
    })

    # A graded discussion
    discussion = api('POST', f'/courses/{c}/discussion_topics', {
        'title': 'Week 1 Discussion: What does a ledger hide?',
        'message': ('<p>Okafor warns that a ledger records only what the harbor master chose to write. In about 150 words, name one '
                    'thing the Saltmere ledger hides and say how a historian could find it another way. Then reply to one classmate.</p>'),
        'published': True, 'discussion_type': 'threaded',
        'assignment': {'points_possible': 10, 'due_at': when(3)}
    })
    api('POST', f'/courses/{c}/discussion_topics/{discussion["id"]}/entries', {
        'message': '<p>The ledger hides the night landings on the north beach. Court records of smuggling trials could be counted instead.</p>'}, as_user=other['id'])
    result['discussion'] = discussion['id']

    # A classic quiz (never attempted by the seed)
    quiz = api('POST', f'/courses/{c}/quizzes', {'quiz': {
        'title': 'Week 2 Quiz: Ships', 'description': '<p>Five questions on Lindqvist. One attempt. Open notes.</p>',
        'quiz_type': 'assignment', 'due_at': when(5), 'allowed_attempts': 1, 'published': False}})
    q = quiz['id']
    api('POST', f'/courses/{c}/quizzes/{q}/questions', {'question': {
        'question_name': 'Crew of a fluyt', 'question_type': 'multiple_choice_question', 'points_possible': 2,
        'question_text': '<p>According to Lindqvist, how many hands sailed a fluyt of 200 tons?</p>',
        'answers': {'0': {'answer_text': 'Eighteen', 'answer_weight': 100}, '1': {'answer_text': 'Thirty', 'answer_weight': 0}, '2': {'answer_text': 'Fifty', 'answer_weight': 0}}}})
    api('POST', f'/courses/{c}/quizzes/{q}/questions', {'question': {
        'question_name': 'Largest running cost', 'question_type': 'short_answer_question', 'points_possible': 2,
        'question_text': '<p>What was the largest running cost of a voyage? (one word)</p>',
        'answers': {'0': {'answer_text': 'wages', 'answer_weight': 100}}}})
    api('POST', f'/courses/{c}/quizzes/{q}/questions', {'question': {
        'question_name': 'True or false', 'question_type': 'true_false_question', 'points_possible': 2,
        'question_text': '<p>The fluyt carried many guns.</p>',
        'answers': {'0': {'answer_text': 'True', 'answer_weight': 0}, '1': {'answer_text': 'False', 'answer_weight': 100}}}})
    api('POST', f'/courses/{c}/quizzes/{q}/questions', {'question': {
        'question_name': 'Tonnage', 'question_type': 'numerical_question', 'points_possible': 2,
        'question_text': '<p>A cog needed thirty hands and a fluyt eighteen for the same hold. How many fewer hands is that?</p>',
        'answers': {'0': {'numerical_answer_type': 'exact_answer', 'answer_exact': 12, 'answer_error_margin': 0, 'answer_weight': 100}}}})
    api('POST', f'/courses/{c}/quizzes/{q}/questions', {'question': {
        'question_name': 'Explain', 'question_type': 'essay_question', 'points_possible': 2,
        'question_text': '<p>In two or three sentences, explain why the cog survived on some routes.</p>'}})
    api('PUT', f'/courses/{c}/quizzes/{q}', {'quiz': {'published': True}})
    result['quiz'] = q

    # Modules
    def module(name, items, published=True):
        m = api('POST', f'/courses/{c}/modules', {'module': {'name': name}})
        for it in items:
            made = api('POST', f'/courses/{c}/modules/{m["id"]}/items', {'module_item': it})
            if it.get('type') != 'SubHeader':
                api('PUT', f'/courses/{c}/modules/{m["id"]}/items/{made["id"]}', {'module_item': {'published': True}})
        if published:
            api('PUT', f'/courses/{c}/modules/{m["id"]}', {'module': {'published': True}})
        return m['id']

    result['modules'] = [
        module('Start Here', [
            {'type': 'Page', 'page_url': pages['How to Read a Ledger']['url'], 'title': 'How to Read a Ledger'},
            {'type': 'Assignment', 'content_id': past['id'], 'title': 'Week 0 Check-in'},
            {'type': 'ExternalUrl', 'external_url': 'https://example.org/saltmere-map', 'title': 'Map of Saltmere (outside link)', 'new_tab': True}]),
        module('Week 1: Ports', [
            {'type': 'SubHeader', 'title': 'Read'},
            {'type': 'Page', 'page_url': pages['Week 1 Lecture Notes']['url'], 'title': 'Week 1 Lecture Notes'},
            {'type': 'File', 'content_id': files['ledger']['id'], 'title': 'The Harbor Ledger - Okafor (6 pp)'},
            {'type': 'SubHeader', 'title': 'Do'},
            {'type': 'Assignment', 'content_id': overdue['id'], 'title': 'Week 1 Reading Notes'},
            {'type': 'Assignment', 'content_id': response['id'], 'title': 'Week 1 Response'},
            {'type': 'Discussion', 'content_id': discussion['id'], 'title': 'Week 1 Discussion: What does a ledger hide?'}]),
        module('Week 2: Ships', [
            {'type': 'Page', 'page_url': pages['Week 2 Lecture Notes']['url'], 'title': 'Week 2 Lecture Notes'},
            {'type': 'File', 'content_id': files['ships']['id'], 'title': 'Hulls and Hands - Lindqvist (5 pp)'},
            {'type': 'File', 'content_id': files['slides']['id'], 'title': 'Week 2 Slides'},
            {'type': 'Quiz', 'content_id': q, 'title': 'Week 2 Quiz: Ships'}]),
        module('Week 3: Final Paper', [
            {'type': 'File', 'content_id': files['handbook']['id'], 'title': 'Final Paper Handout'},
            {'type': 'Assignment', 'content_id': paper['id'], 'title': 'Final Paper'}]),
        # More than ten items: the module list does not carry them inline
        module('Archive: Extra Glossary', [{'type': 'ExternalUrl', 'external_url': f'https://example.org/glossary/{i}', 'title': f'Glossary link {i:02d}'} for i in range(1, 13)]),
        module('Week 4 (not open yet)', [{'type': 'Assignment', 'content_id': future['id'], 'title': 'Week 4 Response (not open yet)'}], published=False),
    ]

    # The student's own state: one thing already handed in
    api('POST', f'/courses/{c}/assignments/{past["id"]}/submissions', {
        'submission': {'submission_type': 'online_text_entry', 'body': '<p>Hello, I am the test student. I would visit Saltmere.</p>'}}, as_user=student['id'])

    # A class from a past term (concluded): the checklist must leave it out
    old = api('POST', f'/accounts/{account}/courses', {'course': {'name': 'HIST 110 Ancient Ports', 'course_code': 'HIST-110'}, 'offer': True})
    api('POST', f'/courses/{old["id"]}/enrollments', {'enrollment': {'user_id': student['id'], 'type': 'StudentEnrollment', 'enrollment_state': 'active', 'notify': False}})
    api('POST', f'/courses/{old["id"]}/assignments', {'assignment': {
        'name': 'Old Essay', 'description': '<p>From a past term.</p>', 'submission_types': ['online_text_entry'], 'due_at': when(-200), 'published': True}})
    api('DELETE', f'/courses/{old["id"]}', {'event': 'conclude'})
    result['past_course'] = old['id']

    # A read token for the test student (what probe.ts reads the course with), kept beside the result
    save_student_token(student['id'], os.path.dirname(os.path.expanduser(out_path)), 'student-token.txt')

    with open(os.open(os.path.expanduser(out_path), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), 'w') as f:
        json.dump(result, f, indent=2)
    print(f'seeded course {c} ({result["course"]["url"]}); result in {out_path}')


if __name__ == '__main__':
    ap = argparse.ArgumentParser()
    ap.add_argument('--base', default='http://localhost:3000')
    ap.add_argument('--token-file', default='~/canvas-lms-testbed/seed-token.txt')
    ap.add_argument('--out', default='~/canvas-lms-testbed/seed-result.json')
    ap.add_argument('--add-student', metavar='LABEL', help='add one more test student to the seeded course (letters and digits)')
    ap.add_argument('--locale', default='', help='with --add-student: the language Canvas shows them, e.g. en')
    a = ap.parse_args()
    BASE = a.base.rstrip('/')
    host = urllib.parse.urlparse(BASE).hostname or ''
    if host not in ('localhost', '127.0.0.1'):
        sys.exit('This seeds a LOCAL test instance only: --base must be on localhost.')
    TOKEN = open(os.path.expanduser(a.token_file)).read().strip()
    if a.add_student:
        if not a.add_student.isalnum():
            sys.exit('--add-student takes letters and digits only')
        add_student(a.out, a.add_student.lower(), a.locale)
    else:
        seed(a.out)
