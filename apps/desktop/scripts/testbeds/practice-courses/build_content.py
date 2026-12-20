#!/usr/bin/env python3
"""Builds the files of the practice courses (docs/live-testing.md, "Practice courses").

Run through the test bed's own virtual environment (seed-practice.py makes it): needs PyMuPDF.

  <venv>/bin/python build_content.py <test-bed folder> econ|soc

Downloads the openly licensed textbook (and, for econ, MIT OpenCourseWare practice exams) into
<test-bed folder>/practice-content/ the first time, then writes into
<test-bed folder>/practice-content/<course>/files/:
  - one reading PDF per chapter of the weekly schedule (text pages cut out of the textbook)
  - one image-only ("scanned") PDF per scanned week: pages drawn as pictures with no text layer
  - one slide deck per week as .pptx and as .pdf, made from the chapter's own summary
and index.json listing them by week. Nothing here is kept in the repo: see manifest.json.
"""
import importlib.util
import io
import json
import os
import re
import sys
import urllib.request

import fitz  # PyMuPDF

HERE = os.path.dirname(os.path.abspath(__file__))
MANIFEST = json.load(open(os.path.join(HERE, 'manifest.json')))

# (week title is the chapter's own title). `scan`: the last pages of that week's last chapter are
# handed out as an image-only PDF, as a photocopied handout would be.
WEEKS = {
    'econ': [
        {'chapters': [1, 2]}, {'chapters': [3, 4]}, {'chapters': [5], 'scan': 8}, {'chapters': [6]},
        {'chapters': [7]}, {'chapters': [8], 'scan': 8}, {'chapters': [9]}, {'chapters': [10]},
        {'chapters': [11], 'scan': 8}, {'chapters': [12]}, {'chapters': [13]}, {'chapters': [16]}],
    'soc': [
        {'chapters': [1]}, {'chapters': [2]}, {'chapters': [3], 'scan': 8}, {'chapters': [4, 5]},
        {'chapters': [6]}, {'chapters': [7, 8], 'scan': 8}, {'chapters': [9]}, {'chapters': [11]},
        {'chapters': [12], 'scan': 8}, {'chapters': [14]}, {'chapters': [15]}, {'chapters': [16]}],
}


def load_pptx_builder():
    spec = importlib.util.spec_from_file_location('canvas_seed', os.path.join(HERE, '..', 'canvas', 'seed.py'))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod.pptx


def fetch(url, dest):
    if os.path.isfile(dest) and os.path.getsize(dest) > 1000:
        return
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    req = urllib.request.Request(url, headers={'User-Agent': 'practice-course-seed/1.0'})
    with urllib.request.urlopen(req, timeout=300) as res, open(dest + '.part', 'wb') as out:
        while True:
            chunk = res.read(1 << 20)
            if not chunk:
                break
            out.write(chunk)
    os.replace(dest + '.part', dest)


def fetch_ocw(page_url, dest):
    """An OpenCourseWare resource page names its PDF with a hashed file name: read it off the page."""
    if os.path.isfile(dest) and os.path.getsize(dest) > 1000:
        return True
    req = urllib.request.Request(page_url, headers={'User-Agent': 'practice-course-seed/1.0'})
    html = urllib.request.urlopen(req, timeout=60).read().decode('utf-8', 'replace')
    m = re.search(r'(/courses/[a-z0-9\-]+/[0-9a-f]{32}_[A-Za-z0-9_\-]+\.pdf)', html)
    if not m:
        return False
    fetch('https://ocw.mit.edu' + m.group(1), dest)
    return True


def chapters_of(doc):
    toc = [(p, t.replace('\xa0', ' ')) for lvl, t, p in doc.get_toc() if lvl == 1]
    found = {}
    for i, (p, t) in enumerate(toc):
        m = re.match(r'Chapter (\d+)\.\s*(.+)', t)
        if not m:
            continue
        end = toc[i + 1][0] - 1 if i + 1 < len(toc) else len(doc)
        found[int(m.group(1))] = {'n': int(m.group(1)), 'title': m.group(2).strip(), 'first': p, 'last': end}
    return found


def cut(doc, first, last, dest):
    out = fitz.open()
    out.insert_pdf(doc, from_page=first - 1, to_page=last - 1)
    out.save(dest, garbage=3, deflate=True)
    out.close()


def scan(doc, first, last, dest):
    """Pages drawn as grey pictures with no text under them: only reading them with OCR gives words."""
    out = fitz.open()
    for i in range(first - 1, last):
        pix = doc[i].get_pixmap(dpi=150, colorspace=fitz.csGRAY)
        page = out.new_page(width=doc[i].rect.width, height=doc[i].rect.height)
        page.insert_image(page.rect, stream=pix.tobytes('jpeg', jpg_quality=55))
    out.save(dest, garbage=3, deflate=True)
    out.close()


FURNITURE = re.compile(r'^(\d{1,3}|Chapter \d+ \| .*|Access for free at openstax\.org.*|.*\| Chapter \d+)$')


def clean_lines(text):
    return [l.strip() for l in text.splitlines() if l.strip() and not FURNITURE.match(l.strip())]


def summary_sections(doc, first, last):
    """The chapter's own summary, by section: [(heading, [sentences])]."""
    text = '\n'.join(doc[i].get_text() for i in range(first - 1, last))
    start = re.search(r'^(KEY CONCEPTS AND SUMMARY|Section Summary)\s*$', text, re.M)
    if not start:
        return []
    rest = text[start.end():]
    stop = re.search(r'^(SELF-CHECK QUESTIONS|REVIEW QUESTIONS|Multiple Choice|Short Answer|Further Research|Critical Thinking)', rest, re.M)
    block = rest[:stop.start()] if stop else rest
    sections, current = [], None
    for line in clean_lines(block):
        if re.match(r'^\d+\.\d+[ .|]', line):
            current = [re.sub(r'\s*\|\s*', ' ', line), []]
            sections.append(current)
        elif current:
            current[1].append(line)
    out = []
    for heading, lines in sections:
        sentences = re.split(r'(?<=[.!?])\s+', ' '.join(lines))
        out.append((heading, [s for s in sentences if 25 < len(s) < 260]))
    return [s for s in out if s[1]]


def objectives(doc, first):
    text = doc[first - 1].get_text() + doc[first].get_text()
    m = re.search(r'^Learning Objectives\s*$', text, re.M)
    if not m:
        return []
    lines = clean_lines(text[m.end():])
    out = []
    for l in lines:
        if l == 'Introduction' or l.startswith('Introduction to'):
            break
        if l != '•' and not re.match(r'^\d+\.\d+\.', l):
            out.append(l)
    return out[:8]


def html_esc(s):
    return s.replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;')


def latin1(s):
    # The built-in Helvetica of the slide PDFs has no curly quotes, dashes or bullets
    for a, b in (('\u2019', "'"), ('\u2018', "'"), ('\u201c', '"'), ('\u201d', '"'), ('\u2013', '-'), ('\u2014', '-'), ('\u2022', '-'), ('\u2026', '...')):
        s = s.replace(a, b)
    return s.encode('latin-1', 'replace').decode('latin-1')


def slide_pdf(slides, dest):
    doc = fitz.open()
    for title, bullets in slides:
        page = doc.new_page(width=792, height=612)
        page.draw_rect(fitz.Rect(0, 0, 792, 96), color=None, fill=(0.12, 0.25, 0.5))
        page.insert_textbox(fitz.Rect(40, 22, 752, 90), latin1(title), fontsize=26, fontname='helv', color=(1, 1, 1))
        y = 130
        for b in bullets:
            box = fitz.Rect(70, y, 740, y + 90)
            used = page.insert_textbox(box, '- ' + latin1(b), fontsize=17, fontname='helv', color=(0.1, 0.1, 0.1))
            y += 36 + 21 * max(1, round((90 - used) / 21))
            if y > 560:
                break
    doc.save(dest, garbage=3, deflate=True)
    doc.close()


def build(home, course):
    cfg = MANIFEST['courses'][course]
    book = cfg['textbook']
    root = os.path.join(home, 'practice-content')
    src = os.path.join(root, 'sources', course + '-textbook.pdf')
    fetch(book['url'], src)
    doc = fitz.open(src)
    chapters = chapters_of(doc)
    outdir = os.path.join(root, course, 'files')
    os.makedirs(outdir, exist_ok=True)
    pptx = load_pptx_builder()
    weeks, total = [], 0
    for n, plan in enumerate(WEEKS[course], start=1):
        chs = [chapters[c] for c in plan['chapters']]
        reading, objs = [], []
        slides = [(f'Week {n}: ' + ' and '.join(c['title'] for c in chs), [f'{cfg["name"]}', f'Based on {book["title"]} ({book["licence"]})'])]
        notes_sections = []
        for ci, ch in enumerate(chs):
            first, last = ch['first'], ch['last']
            scanned_pages = plan.get('scan', 0) if ci == len(chs) - 1 else 0
            text_last = last - scanned_pages
            base = f'Week {n:02d} Reading - Chapter {ch["n"]} {re.sub(r"[^A-Za-z0-9 ,-]", "", ch["title"])}'
            name = f'{base} (pp {first}-{text_last}).pdf'
            cut(doc, first, text_last, os.path.join(outdir, name))
            reading.append({'name': name, 'title': f'Chapter {ch["n"]}: {ch["title"]} ({text_last - first + 1} pp)', 'pages': text_last - first + 1, 'scanned': False})
            total += text_last - first + 1
            if scanned_pages:
                sname = f'{base} (scanned handout, pp {text_last + 1}-{last}).pdf'
                scan(doc, text_last + 1, last, os.path.join(outdir, sname))
                reading.append({'name': sname, 'title': f'Chapter {ch["n"]}: {ch["title"]}, scanned handout ({scanned_pages} pp)', 'pages': scanned_pages, 'scanned': True})
                total += scanned_pages
            objs += objectives(doc, first)
            for heading, sentences in summary_sections(doc, first, last):
                notes_sections.append((heading, sentences))
                slides.append((heading, [s if len(s) < 170 else s[:167].rsplit(' ', 1)[0] + '...' for s in sentences[:3]]))
        if objs:
            slides.insert(1, ('What you should be able to do', objs[:5]))
        slides = slides[:11]
        slides_name = f'Week {n:02d} Slides'
        with open(os.path.join(outdir, slides_name + '.pptx'), 'wb') as f:
            f.write(pptx(slides))
        slide_pdf(slides, os.path.join(outdir, slides_name + '.pdf'))
        notes = [f'<h2>Week {n} notes: {html_esc(" and ".join(c["title"] for c in chs))}</h2>',
                 f'<p>Read {" and ".join("Chapter %d" % c["n"] for c in chs)} of <em>{html_esc(book["title"])}</em> ({html_esc(book["licence"])}, OpenStax).</p>']
        if objs:
            notes.append('<h3>Learning objectives</h3><ul>' + ''.join(f'<li>{html_esc(o)}</li>' for o in objs[:8]) + '</ul>')
        for heading, sentences in notes_sections[:6]:
            notes.append(f'<h3>{html_esc(heading)}</h3><p>{html_esc(" ".join(sentences[:4]))}</p>')
        weeks.append({'n': n, 'title': ' and '.join(c['title'] for c in chs), 'chapters': plan['chapters'], 'reading': reading,
                      'slidesPptx': slides_name + '.pptx', 'slidesPdf': slides_name + '.pdf', 'notesHtml': ''.join(notes)})
    ocw = []
    for item in (cfg.get('ocw') or {}).get('resourcePages', []):
        dest_name = re.sub(r'[^A-Za-z0-9 ().-]', '', item['name']) + '.pdf'
        try:
            ok = fetch_ocw(item['url'], os.path.join(outdir, dest_name))
        except OSError as e:
            ok, _ = False, print(f'could not download {item["name"]}: {e}', file=sys.stderr)
        if ok:
            ocw.append({'name': dest_name, 'title': item['name']})
    index = {'course': course, 'textbook': book, 'weeks': weeks, 'readingPages': total, 'ocw': ocw,
             'scannedPages': sum(r['pages'] for w in weeks for r in w['reading'] if r['scanned'])}
    with open(os.path.join(root, course, 'index.json'), 'w') as f:
        json.dump(index, f, indent=1)
    print(f'{course}: {len(weeks)} weeks, {total} reading pages ({index["scannedPages"]} scanned), {len(ocw)} practice exams')


if __name__ == '__main__':
    build(os.path.expanduser(sys.argv[1]), sys.argv[2])
