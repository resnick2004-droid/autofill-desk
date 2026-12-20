#!/usr/bin/env python3
"""The two practice courses, as plain data both test beds read (docs/live-testing.md, "Practice courses").

spec(course, index) -> a dict of weeks, files, assignments, discussions and quizzes. `index` is what
build_content.py wrote (the weekly reading and slide files). Stdlib only. The homework, quizzes and
exams are written here, in the manner of MIT 14.01's problem sets and midterms (several lettered
parts, numbers to work out, one timed exam); no OpenCourseWare text is copied into this file.

Dates are days from the day of seeding (negative: already past) so a fresh seed always has a
course in its third week. Every answer a quiz expects is worked out in code from the numbers in
its question.
"""
import datetime as dt


def anchor(week):
    """The Monday-ish start of a week: week 3 is under way on the day of seeding."""
    return -17 + 7 * (week - 1)


# ── question helpers (type, text, answer) ──────────────────────────────────────────────────────

def mc(text, right, wrong, pts=2):
    return {'type': 'mc', 'text': text, 'choices': [right] + list(wrong), 'points': pts}


def num(text, answer, tol=0.0, pts=2):
    return {'type': 'num', 'text': text, 'answer': answer, 'tol': tol, 'points': pts}


def short(text, answers, pts=2):
    return {'type': 'short', 'text': text, 'answers': list(answers), 'points': pts}


def tf(text, truth, pts=2):
    return {'type': 'tf', 'text': text, 'truth': truth, 'points': pts}


def essay(text, pts=4):
    return {'type': 'essay', 'text': text, 'points': pts}


def ps(items):
    """Lettered parts of a problem set as one block of HTML."""
    return '<ol type="a">' + ''.join(f'<li>{x}</li>' for x in items) + '</ol>'


def midpoint_elasticity(q1, q2, p1, p2):
    return abs(((q2 - q1) / ((q1 + q2) / 2)) / ((p2 - p1) / ((p1 + p2) / 2)))


# ── ECON 101 ───────────────────────────────────────────────────────────────────────────────────

def econ_problem_sets():
    # PS1: scarcity and trade-offs
    ps1 = ps([
        'Dana has 40 hours a week. In one hour she can bake 8 loaves of bread or knit 2 scarves. What is her opportunity cost of one scarf, in loaves?',
        'Draw her production possibilities frontier. What is the most bread she can make in a week, and the most scarves?',
        'If she knits 50 scarves, how many loaves can she still bake?',
        'Explain in two sentences why her frontier is a straight line rather than bowed out.',
        'Eli can bake 5 loaves or knit 2 scarves in an hour. Who has the comparative advantage in scarves, and what price of a scarf (in loaves) would make both better off if they trade?'])
    # PS2: demand and supply, Qd = 120 - 4P, Qs = 20 + 6P
    ps2 = ps([
        'The demand for lattes in a town is Qd = 120 - 4P and the supply is Qs = 20 + 6P (P in dollars, Q in cups a day). Find the equilibrium price and quantity.',
        'The council sets a price ceiling of $8. How many cups are demanded and supplied, and how large is the shortage?',
        'A new office opens and demand becomes Qd = 150 - 4P. Find the new equilibrium price and quantity.',
        'Return to the original demand. A tax of $2 a cup is collected from sellers, so sellers behave as if supply were Qs = 20 + 6(P - 2). What price do buyers pay, and what price do sellers keep?',
        'In two sentences, say who bears more of the tax and why that depends on how steep the two curves are.'])
    # PS3: elasticity and consumer choice
    ps3 = ps([
        'The price of a monthly pass rises from $10 to $12 and the quantity bought falls from 80 to 70. Using the midpoint formula, compute the price elasticity of demand. Is demand elastic or inelastic?',
        'Does the transit agency\'s total revenue rise or fall? Give the revenue before and after.',
        'A family\'s income rises from $40,000 to $44,000 and its purchases of restaurant meals rise from 50 to 56 a year. Compute the income elasticity of demand (midpoint formula) and say whether meals are a normal good.',
        'When the price of bus rides rises 10%, the quantity of bike rentals rises 4%. Compute the cross-price elasticity and say whether the two are substitutes or complements.',
        'Maya has $60 to spend on movies at $4 each and snacks at $2 each. Give the most movies she can buy, the most snacks, and the slope of her budget line.',
        'At her best bundle, what must be true about the ratio of her marginal utility to price for the two goods? Explain in two sentences.'])
    # PS4: costs and perfect competition, TC = 50 + 4q + q^2
    ps4 = ps([
        'A firm\'s total cost is TC = 50 + 4q + q^2. What are its fixed costs?',
        'Find its average variable cost at q = 5.',
        'Find the marginal cost of the fifth unit, TC(5) - TC(4).',
        'Find its average total cost at q = 5.',
        'The firm is a price taker and the market price is $20. Marginal cost of the q-th unit is 3 + 2q. How many units does it make, and what is its profit?'])
    # PS5: monopoly, P = 100 - 2Q, MC = 20
    ps5 = ps([
        'A monopolist faces the demand P = 100 - 2Q and has a constant marginal cost of $20 and no fixed cost. Write its marginal revenue curve.',
        'Find the profit-maximizing quantity and price.',
        'Find its profit.',
        'What quantity would a competitive industry with the same marginal cost produce?',
        'Compute the deadweight loss of the monopoly and explain in one sentence where it comes from.'])
    return ps1, ps2, ps3, ps4, ps5


def econ_quizzes():
    q1 = [
        mc('Dana gives up 4 loaves of bread to knit one scarf. The 4 loaves are her:', 'opportunity cost of the scarf', ['sunk cost of the scarf', 'marginal revenue of the scarf', 'fixed cost of bread']),
        tf('A point inside a production possibilities frontier is efficient.', False),
        num('Aiko can make 6 shirts or 3 jackets an hour. How many shirts does one jacket cost her?', 2),
        mc('A new study says coffee is bad for health. In the market for coffee, the likely effect is:', 'demand shifts left, price falls', ['supply shifts left, price rises', 'demand shifts right, price rises', 'supply shifts right, price falls']),
        short('A price below equilibrium creates a surplus or a shortage? (one word)', ['shortage']),
        essay('In three or four sentences, explain the difference between a movement along a demand curve and a shift of the curve. Give one example of each.', 4)]
    e = midpoint_elasticity(80, 70, 10, 12)
    q2 = [
        num('Demand is Qd = 120 - 4P and supply is Qs = 20 + 6P. What is the equilibrium price, in dollars?', 10),
        num('With the same curves, what is the equilibrium quantity?', 80),
        num('With the same curves, a price ceiling of $8 creates a shortage of how many units?', (120 - 4 * 8) - (20 + 6 * 8)),
        num('The price of a pass rises from $10 to $12 and the quantity bought falls from 80 to 70. Using the midpoint formula, what is the price elasticity of demand (absolute value, two decimals)?', round(e, 2), 0.01),
        mc('A price elasticity of demand of 0.73 means demand is:', 'inelastic', ['elastic', 'unit elastic', 'perfectly elastic']),
        mc('If demand is inelastic, raising the price will:', 'raise total revenue', ['lower total revenue', 'leave total revenue unchanged', 'lower the quantity to zero']),
        num('Income rises from $40,000 to $44,000 and meals out rise from 50 to 56. What is the income elasticity (midpoint formula, two decimals)?', round(midpoint_elasticity(50, 56, 40000, 44000), 2), 0.01),
        tf('Two goods with a positive cross-price elasticity are complements.', False)]
    mid = [
        num('Demand is Qd = 150 - 4P and supply is Qs = 20 + 6P. What is the equilibrium price?', 13),
        num('A $2-a-cup tax on sellers shifts supply to Qs = 20 + 6(P - 2) with demand Qd = 120 - 4P. What price do buyers pay (one decimal)?', 11.2, 0.05),
        num('Maya has $60, movies cost $4 and snacks $2. What is the most movies she can buy?', 15),
        num('With the same budget, how many snacks could she buy if she sees 5 movies?', (60 - 20) // 2),
        mc('At a consumer\'s best bundle:', 'MU of each good divided by its price is equal across goods', ['she spends nothing on the cheaper good', 'total utility is zero', 'the budget line is vertical']),
        num('A firm has TC = 50 + 4q + q^2. What is average variable cost at q = 5?', 9),
        num('With the same firm, what is the marginal cost of the fifth unit?', (50 + 20 + 25) - (50 + 16 + 16)),
        mc('A price taker maximizes profit by producing where:', 'price equals marginal cost', ['price equals average fixed cost', 'marginal cost is zero', 'total cost is lowest']),
        essay('A city caps rents below the market rate. Using supply and demand, explain in a short paragraph who gains, who loses and what happens to the quality of housing over time.', 6),
        essay('Part (a): define price elasticity of demand. Part (b): a bookstore raises prices 10% and sales fall 4%. Is demand elastic, and what happens to revenue? Show your arithmetic.', 6)]
    q3 = [
        num('TC = 50 + 4q + q^2. What is the average total cost at q = 5?', (50 + 20 + 25) / 5),
        mc('In the short run a competitive firm should shut down when price is below:', 'average variable cost', ['average total cost', 'marginal revenue', 'average fixed cost']),
        num('A monopolist faces P = 100 - 2Q with MC = 20. What quantity maximizes profit?', 20),
        num('What price does it charge at that quantity?', 60),
        num('Its profit, in dollars, at that quantity (no fixed cost)?', (60 - 20) * 20),
        num('The deadweight loss of the monopoly, in dollars?', 0.5 * (60 - 20) * (40 - 20))]
    return q1, q2, mid, q3


def econ(index):
    ps1, ps2, ps3, ps4, ps5 = econ_problem_sets()
    q1, q2, mid, q3 = econ_quizzes()
    weeks = index['weeks']
    files = {}
    pages = []
    out_weeks = []
    assignments, discussions, quizzes = [], [], []

    def add_file(name, mime):
        key = 'f%d' % (len(files) + 1)
        files[key] = {'name': name, 'mime': mime}
        return key

    PDF, PPTX = 'application/pdf', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
    plan = {  # week -> things to do
        1: ['d1'], 2: ['ps1', 'q1'], 3: ['ps2'], 4: ['ps3', 'q2'], 5: [], 6: ['ps4'], 7: ['mid'], 8: ['d2'],
        9: ['ps5', 'd3'], 10: ['q3'], 11: ['d4'], 12: []}
    for w in weeks:
        n = w['n']
        items = [{'kind': 'subheader', 'title': 'Read'}, {'kind': 'page', 'title': f'Week {n} Lecture Notes', 'html': w['notesHtml']}]
        for r in w['reading']:
            items.append({'kind': 'file', 'title': r['title'], 'file': add_file(r['name'], PDF)})
        items += [{'kind': 'subheader', 'title': 'Slides'},
                  {'kind': 'file', 'title': f'Week {n} Slides (PowerPoint)', 'file': add_file(w['slidesPptx'], PPTX)},
                  {'kind': 'file', 'title': f'Week {n} Slides (PDF)', 'file': add_file(w['slidesPdf'], PDF)}]
        todo = plan.get(n, [])
        if todo:
            items.append({'kind': 'subheader', 'title': 'Do'})
        a = anchor(n)
        for t in todo:
            items.append({'kind': 'ref', 'key': t})
        out_weeks.append({'title': f'Week {n}: {w["title"]}', 'items': items})

    def assign(key, title, intro, parts_html, due, points=20, submit='text', **more):
        assignments.append({'key': key, 'title': title, 'html': f'<p>{intro}</p>{parts_html}', 'points': points, 'due': due, 'submit': submit, **more})

    assign('ps1', 'Problem Set 1: Scarcity and Trade-offs', 'Answer every part, in order, and show your work. Type your answers in the box: label them (a) to (e).', ps1, anchor(2) + 4)
    assign('ps2', 'Problem Set 2: Demand, Supply and Taxes', 'Answer every part and show your work. Label your answers (a) to (e).', ps2, anchor(3) + 4)
    assign('ps3', 'Problem Set 3: Elasticity and Consumer Choice', 'This is the longest set of the term: six parts, each worth the same. It draws on Chapter 5 (Elasticity) and Chapter 6 (Consumer Choices). Use the midpoint formula where asked, show your arithmetic and label your answers (a) to (f).', ps3, anchor(4) + 4, 30)
    assign('ps4', 'Problem Set 4: Costs and Perfect Competition', 'Answer every part and show your work. Label your answers (a) to (e).', ps4, anchor(6) + 4)
    assign('ps5', 'Problem Set 5: Monopoly', 'Answer every part and show your work; the model is in Chapter 9 (Monopoly). Upload your solutions as one PDF, or type them in the box if you prefer.', ps5, anchor(9) + 4, 25, submit='file', exts=['pdf'])
    discussions += [
        {'key': 'd1', 'title': 'Week 1 Discussion: Scarcity in your own week', 'due': anchor(1) + 4, 'points': 10,
         'html': '<p>Everyone faces scarcity. In about 150 words, describe one choice you made this week that cost you something else you wanted, and name its opportunity cost. Then reply to one classmate.</p>',
         'classmate': [{'title': 'Sleep versus the study group', 'message': 'I skipped the study group to sleep eight hours. The opportunity cost was two hours of practice problems and the chance to ask questions.'}]},
        {'key': 'd2', 'title': 'Week 8 Discussion: A rent cap in your town', 'due': anchor(8) + 4, 'points': 10,
         'html': '<p>A city caps rents below the market price. Using the supply and demand diagram from Chapter 3, say in about 150 words who gains and who loses. Then reply to one classmate.</p>', 'classmate': []},
        {'key': 'd3', 'title': 'Week 9 Discussion: Market power near you', 'due': anchor(9) + 4, 'points': 10,
         'html': '<p>Name one business near you that seems to have some power over its price. In about 150 words, say why other firms do not enter, using Chapter 9 or 10. Reply to one classmate.</p>', 'classmate': []},
        {'key': 'd4', 'title': 'Week 11 Discussion: A tax on pollution', 'due': anchor(11) + 4, 'points': 10,
         'html': '<p>Chapter 12 says a tax can make a polluter face the full cost of what it does. In about 150 words, explain how, and name one reason the tax might be hard to set. Reply to one classmate.</p>', 'classmate': []}]
    syl_notes = {
        'midterm': (dt.date.today() + dt.timedelta(days=anchor(7) + 3)),
        'final': (dt.date.today() + dt.timedelta(days=anchor(12) + 12))}
    quizzes += [
        {'key': 'q1', 'title': 'Quiz 1: Scarcity, Supply and Demand', 'due': anchor(2) + 5, 'limit': 0, 'attempts': 2,
         'html': '<p>Six questions. Two attempts; the better one counts. Open notes.</p>', 'questions': q1},
        {'key': 'q2', 'title': 'Quiz 2: Elasticity (timed, one attempt)', 'due': anchor(4) + 5, 'limit': 30, 'attempts': 1,
         'html': '<p>Eight questions. You have <strong>30 minutes</strong> once you start and <strong>one attempt</strong>. A calculator is allowed.</p>', 'questions': q2},
        {'key': 'mid', 'title': 'Midterm Exam (timed, one attempt)', 'due': anchor(7) + 3, 'limit': 60, 'attempts': 1,
         'html': '<p>Ten questions, 60 minutes, one attempt, closed book. Part I is short answers and numbers; Part II is two written answers.</p>', 'questions': mid},
        {'key': 'q3', 'title': 'Quiz 3: Costs and Market Power', 'due': anchor(10) + 5, 'limit': 0, 'attempts': 2,
         'html': '<p>Six questions. Two attempts; the better one counts.</p>', 'questions': q3}]
    syllabus = (
        '<h2>ECON 101 Principles of Microeconomics</h2><p>Instructor: Prof. Lena Marsh (invented). A first course on how people, firms and '
        'governments choose when resources are scarce. The readings are <em>Principles of Microeconomics 2e</em> (OpenStax, CC BY 4.0). '
        'Problem sets, quizzes and exams are modelled on the problem sets and midterms of MIT OpenCourseWare 14.01.</p>'
        '<h3>Key dates</h3><ul>'
        f'<li>Midterm exam: {syl_notes["midterm"].strftime("%A, %B %d").replace(" 0", " ")}, 60 minutes, online, one attempt.</li>'
        f'<li>Final exam: {syl_notes["final"].strftime("%A, %B %d").replace(" 0", " ")}, 9:00 AM to 11:00 AM, cumulative.</li></ul>'
        '<h3>Work</h3><ul><li>Five problem sets (30%): lettered parts, show your work.</li><li>Three quizzes (15%), one of them timed with one attempt.</li>'
        '<li>Four discussions (5%).</li><li>Midterm exam (20%) and final exam (30%).</li></ul>'
        '<h3>Format</h3><p>Type problem-set answers in the box or upload one PDF. Label every part. Late work loses 10% a day.</p>'
        '<h3>Readings</h3><p>About 330 pages in twelve weekly modules, with slides each week. Some handouts are scans of book pages. Practice exams from MIT OpenCourseWare 14.01 are in the last module.</p>')
    out_weeks.append({'title': 'Practice exams (MIT OpenCourseWare 14.01)', 'items': [
        {'kind': 'file', 'title': o['title'], 'file': add_file(o['name'], PDF)} for o in index['ocw']]})
    return {'key': 'econ', 'name': 'ECON 101 Principles of Microeconomics', 'code': 'ECON-101', 'syllabus': syllabus, 'files': files,
            'weeks': out_weeks, 'assignments': assignments, 'discussions': discussions, 'quizzes': quizzes, 'rubrics': {}, 'pages': pages,
            'studentWork': {'assignment': 'ps1', 'text': '(a) 4 loaves. (b) 320 loaves or 80 scarves. (c) 120 loaves. (d) Constant trade-off. (e) Eli, at a price between 2.5 and 4 loaves.'}}


# ── SOC 201 ────────────────────────────────────────────────────────────────────────────────────

SOC_PROMPTS = {
    1: ('The sociological imagination', 'C. Wright Mills said the sociological imagination links a personal trouble to a public issue. Pick one trouble you or someone you know faces (paying for college, finding work, housing) and say how it is also a public issue.'),
    2: ('Choosing a method', 'Pick one claim you have heard about students (for example, that working while studying lowers grades). Which research method from Chapter 2 would you use, and what are its independent and dependent variables?'),
    3: ('A norm you only noticed when it broke', 'Describe a norm on your campus that you noticed only when someone broke it. Is it a folkway or a more? How did people react?'),
    4: ('The looking-glass self', 'Cooley says we imagine how others see us. Describe one moment when you changed how you act because of how you thought others saw you. Which agent of socialization was involved?'),
    5: ('Groups you belong to', 'Name one primary group and one secondary group you belong to. How do their rules and loyalties differ? Use the terms from Chapter 6.'),
    6: ('Deviance and labels', 'Choose a behaviour that some people call deviant and others do not. Using Chapter 7, explain it first with strain theory and then with labeling theory.'),
    7: ('Class in everyday life', 'Chapter 9 describes class by income, wealth and education. Point to one everyday sign of class in your town that is not about money alone, and explain it.'),
    8: ('Race, ethnicity and a shared history', 'Using Chapter 11, explain the difference between race and ethnicity with one example from your reading or your own community.'),
    9: ('Gender and expectations', 'Chapter 12 separates sex from gender. Give one expectation about gender that you were taught, and say who taught it.'),
    10: ('Families change', 'Pick one change in family life described in Chapter 14 and say what you think caused it and who it helps or hurts.'),
    11: ('Religion as a social fact', 'Durkheim, Marx and Weber saw religion differently. Choose one and apply the view to a ritual or belief you know of.'),
    12: ('What school is for', 'Chapter 16 offers functionalist, conflict and interactionist views of schooling. Which one best explains one thing about your own schooling?')}

SOC_PARTS_1 = [
    'Define the sociological imagination in your own words (two sentences) and give one example from the chapter.',
    'Name the three classic sociological perspectives and say in one sentence what each would ask about a university.',
    'In a research study of whether sleep affects grades, which variable is independent and which is dependent?',
    'Give one strength and one weakness of a survey as a research method.',
    'Explain the difference between ethnocentrism and cultural relativism with an example of each.',
    'Which is a stronger norm, a folkway or a more? Give an example of each from everyday life.']
SOC_PARTS_2 = [
    'Explain Durkheim\'s mechanical and organic solidarity and place a modern workplace on that scale.',
    'Describe Cooley\'s looking-glass self in three steps.',
    'What is a total institution? Name two examples from Chapter 5.',
    'Explain the difference between a primary group and a secondary group.',
    'Use Merton\'s strain theory to explain one kind of deviance.',
    'Summarize in three sentences how labeling theory differs from strain theory.']


def soc_quiz():
    return [
        mc('C. Wright Mills used the phrase "sociological imagination" to describe:', 'seeing the link between personal troubles and public issues', ['a way of predicting elections', 'a theory of personality', 'a method of counting people']),
        mc('A researcher asks 500 students how many hours they sleep and how they score on exams. This is a:', 'survey', ['field experiment', 'ethnography', 'case study of one person']),
        mc('In the claim "more sleep raises exam scores", exam scores are the:', 'dependent variable', ['independent variable', 'control group', 'hypothesis']),
        tf('Ethnocentrism means judging another culture by the standards of your own.', True),
        mc('Which of these is a more rather than a folkway?', 'a ban on theft', ['wearing pyjamas to class', 'not holding a door open', 'eating dessert first']),
        short('Whose idea of the "looking-glass self" says we imagine how others see us? (surname)', ['cooley']),
        mc('Durkheim called the solidarity of small, similar societies:', 'mechanical solidarity', ['organic solidarity', 'anomie', 'bureaucracy']),
        tf('A prison is an example of a total institution.', True),
        mc('Merton\'s strain theory says deviance can follow when:', 'people accept society\'s goals but lack the means to reach them', ['laws are never written down', 'groups are too small', 'media show violence']),
        essay('In four or five sentences, use one idea from Chapters 1 to 7 to explain a behaviour you have seen on campus.', 6)]


def soc(index):
    weeks = index['weeks']
    files = {}
    out_weeks = []
    assignments, discussions, quizzes = [], [], []

    def add_file(name, mime):
        key = 'f%d' % (len(files) + 1)
        files[key] = {'name': name, 'mime': mime}
        return key

    PDF, PPTX = 'application/pdf', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
    extra = {3: ['p1'], 4: ['rq1'], 6: ['qz', 'rq2'], 8: ['p2'], 12: ['p3']}
    for w in weeks:
        n = w['n']
        items = [{'kind': 'subheader', 'title': 'Read'}, {'kind': 'page', 'title': f'Week {n} Lecture Notes', 'html': w['notesHtml']}]
        for r in w['reading']:
            items.append({'kind': 'file', 'title': r['title'], 'file': add_file(r['name'], PDF)})
        items += [{'kind': 'subheader', 'title': 'Slides'},
                  {'kind': 'file', 'title': f'Week {n} Slides (PowerPoint)', 'file': add_file(w['slidesPptx'], PPTX)},
                  {'kind': 'file', 'title': f'Week {n} Slides (PDF)', 'file': add_file(w['slidesPdf'], PDF)},
                  {'kind': 'subheader', 'title': 'Do'}, {'kind': 'ref', 'key': f'd{n}'}]
        for t in extra.get(n, []):
            items.append({'kind': 'ref', 'key': t})
        out_weeks.append({'title': f'Week {n}: {w["title"]}', 'items': items})
    for n, (topic, body) in SOC_PROMPTS.items():
        discussions.append({'key': f'd{n}', 'title': f'Week {n} Discussion: {topic}', 'due': anchor(n) + 4, 'points': 10,
                            'html': f'<p>{body}</p><p>Post about 150 words, then reply to two classmates before the next seminar.</p>',
                            'classmate': [{'title': topic + ' (my take)', 'message': f'I started from Chapter {w_ch(weeks, n)}: {body.split(".")[0].lower()}. My own example is a shift change at a campus cafe.'}] if n <= 4 else []})
    assignments.append({'key': 'rq1', 'title': 'Reading Questions Set 1: Chapters 1 to 3', 'points': 30, 'due': anchor(4) + 4, 'submit': 'text',
                        'html': '<p>Six parts, each worth five points. Answer in your own words in two to four sentences each, and label the parts 1 to 6.</p><ol>' + ''.join(f'<li>{x}</li>' for x in SOC_PARTS_1) + '</ol>'})
    assignments.append({'key': 'rq2', 'title': 'Reading Questions Set 2: Chapters 4 to 8', 'points': 30, 'due': anchor(6) + 4, 'submit': 'text',
                        'html': '<p>Six parts, each worth five points. Answer in your own words in two to four sentences each, and label the parts 1 to 6.</p><ol>' + ''.join(f'<li>{x}</li>' for x in SOC_PARTS_2) + '</ol>'})
    paper_fmt = 'Double spaced, 12 point Times New Roman, one inch margins, with your name in the header. Upload a PDF or Word file.'
    assignments.append({'key': 'p1', 'title': 'Paper 1: A Field Observation', 'points': 50, 'due': anchor(4) + 2, 'submit': 'file', 'exts': ['pdf', 'docx'], 'rubric': 'p1',
                        'html': f'<p>Spend 30 minutes watching one public place (a cafe, a bus stop, a library floor) and take notes. Write 2 to 3 pages describing what you saw and explaining it with two concepts from Chapters 1 to 3. Quote the chapters at least once.</p><p>{paper_fmt}</p>'})
    assignments.append({'key': 'p2', 'title': 'Paper 2: Critique of a Study', 'points': 75, 'due': anchor(8) + 2, 'submit': 'file', 'exts': ['pdf', 'docx'], 'rubric': 'p2',
                        'html': f'<p>Choose one study described in Chapters 2 to 7 of the text. In 3 to 4 pages, state its question, its method and its finding, then say what the method could not show and how a different method would help.</p><p>{paper_fmt}</p>'})
    assignments.append({'key': 'p3', 'title': 'Final Paper: A Sociological Analysis', 'points': 150, 'due': anchor(12) + 5, 'submit': 'file', 'exts': ['pdf', 'docx'], 'rubric': 'p3',
                        'html': f'<p>Pick a social issue and analyse it in 5 to 6 pages with at least two of the three perspectives from Chapter 1 and one research finding from the course readings. State a thesis, defend it, and answer the best objection.</p><p>{paper_fmt}</p>'})
    rubrics = {
        'p1': ('Field Observation Rubric', [
            ('Observation', 'Specific, dated, in your own words; not opinion', [('Rich and specific', 20), ('General', 10), ('Missing', 0)]),
            ('Concepts', 'Uses two concepts from Chapters 1 to 3 correctly', [('Two, accurate', 20), ('One, or loosely used', 10), ('None', 0)]),
            ('Evidence from the text', 'Quotes the chapters at least once', [('Quoted and cited', 5), ('No quotation', 0)]),
            ('Format', 'Double spaced, 12 point, 2 to 3 pages', [('As asked', 5), ('Not as asked', 0)])]),
        'p2': ('Study Critique Rubric', [
            ('Summary of the study', 'Question, method and finding stated accurately', [('Accurate and complete', 25), ('Partly', 12), ('Inaccurate', 0)]),
            ('Critique of the method', 'Says what the method could not show', [('Insightful', 30), ('Generic', 15), ('Absent', 0)]),
            ('Alternative method', 'Proposes a different method and why it helps', [('Clear', 15), ('Vague', 7), ('Absent', 0)]),
            ('Writing and format', 'Organised, 3 to 4 pages, double spaced', [('As asked', 5), ('Not as asked', 0)])]),
        'p3': ('Final Paper Rubric', [
            ('Thesis', 'A claim that can be argued, stated early', [('Clear and arguable', 40), ('Stated, thin', 20), ('No thesis', 0)]),
            ('Use of perspectives', 'At least two perspectives applied accurately', [('Two or more, accurate', 40), ('One', 20), ('None', 0)]),
            ('Evidence', 'A research finding from the course readings', [('Used well', 30), ('Mentioned', 15), ('Absent', 0)]),
            ('Counter-argument', 'Answers the best objection', [('Answered', 25), ('Mentioned', 10), ('Absent', 0)]),
            ('Writing and format', '5 to 6 pages, double spaced, cited', [('As asked', 15), ('Not as asked', 0)])])}
    quizzes.append({'key': 'qz', 'title': 'Midterm Reading Quiz (timed, one attempt)', 'due': anchor(6) + 3, 'limit': 25, 'attempts': 1,
                    'html': '<p>Ten questions on Chapters 1 to 7. You have <strong>25 minutes</strong> once you start and <strong>one attempt</strong>. Open book is allowed.</p>', 'questions': soc_quiz()})
    midterm = dt.date.today() + dt.timedelta(days=anchor(7) + 3)
    final = dt.date.today() + dt.timedelta(days=anchor(12) + 12)
    syllabus = (
        '<h2>SOC 201 Introduction to Sociology: Reading Seminar</h2><p>Instructor: Dr. Priya Raman (invented). A seminar course: we read a chapter or two a week from '
        '<em>Introduction to Sociology 2e</em> (OpenStax, CC BY 4.0), post a short response, and meet to argue about it.</p>'
        '<h3>Key dates</h3><ul>'
        f'<li>Midterm reading quiz: closes {midterm.strftime("%A, %B %d").replace(" 0", " ")}, 25 minutes, one attempt.</li>'
        f'<li>Final exam (take-home essay in class time): {final.strftime("%A, %B %d").replace(" 0", " ")}, 1:00 PM to 3:00 PM.</li></ul>'
        '<h3>Work</h3><ul><li>Twelve weekly discussions (20%): about 150 words, then reply to two classmates.</li><li>Two sets of reading questions (15%).</li>'
        '<li>Three papers with rubrics (45%): a field observation, a study critique, a final analysis.</li><li>Midterm reading quiz (5%) and final exam (15%).</li></ul>'
        '<h3>Format</h3><p>Papers are double spaced, 12 point Times New Roman, with one inch margins, uploaded as PDF or Word. Late work loses 10% a day.</p>'
        '<h3>Readings</h3><p>About 316 pages in twelve weekly modules, with slides each week. Some handouts are scans of book pages.</p>')
    return {'key': 'soc', 'name': 'SOC 201 Introduction to Sociology: Reading Seminar', 'code': 'SOC-201', 'syllabus': syllabus, 'files': files,
            'weeks': out_weeks, 'assignments': assignments, 'discussions': discussions, 'quizzes': quizzes, 'rubrics': rubrics, 'pages': [],
            'studentWork': {'assignment': 'rq1', 'text': '1. The sociological imagination links a personal trouble to a public issue. 2. Functionalism, conflict theory and symbolic interactionism.'}}


def w_ch(weeks, n):
    return '/'.join(str(c) for c in weeks[n - 1]['chapters'])


def spec(course, index):
    return {'econ': econ, 'soc': soc}[course](index)
