<?php
// The invented course of the Moodle test bed (run inside the web container by seed.py).
// Moodle's own data generator and question import: no page is driven, nothing leaves this machine.
define('CLI_SCRIPT', true);
require('/var/www/html/config.php');
require_once($CFG->libdir . '/testing/generator/lib.php');
require_once($CFG->libdir . '/filelib.php');
require_once($CFG->dirroot . '/course/lib.php');
require_once($CFG->dirroot . '/mod/quiz/locallib.php');
require_once($CFG->dirroot . '/question/format.php');
require_once($CFG->dirroot . '/question/format/gift/format.php');

\core\session\manager::set_user(get_admin());
$dir = '/tmp/seed';
$text = json_decode(file_get_contents("$dir/texts.json"), true);
$gen = new testing_data_generator();
$now = time();
$day = 86400;
$when = function (int $days) use ($now, $day): int {
    return (int) (floor(($now + $days * $day) / $day) * $day + 23 * 3600 + 59 * 60);
};
$out = ['notes' => []];
$try = function (string $what, callable $fn) use (&$out) {
    try {
        return $fn();
    } catch (\Throwable $e) {
        $out['notes'][] = "$what: " . get_class($e) . ': ' . substr($e->getMessage(), 0, 200);
        return null;
    }
};

// Students: invented, with a password nobody is given (they sign in through testbed-login.php)
$user = function (string $name, string $first, string $last, string $lang = 'en') use ($gen, $DB) {
    if ($u = $DB->get_record('user', ['username' => $name])) {
        return $u;
    }
    return $gen->create_user(['username' => $name, 'firstname' => $first, 'lastname' => $last, 'email' => "$name@example.invalid", 'lang' => $lang,
        'password' => 'Aa1!' . bin2hex(random_bytes(12))]);
};
// One invented course at a time: what an earlier seed made is removed first
foreach ($DB->get_records_select('course', "shortname LIKE 'HIST-210-%' OR shortname LIKE 'HIST-110-%'") as $earlier) {
    delete_course($earlier, false);
}
$student = $user('tstudent', 'Tamsin', 'Okoro');
$other = $user('tclassmate', 'Bram', 'Halloran');

$course = $gen->create_course(['fullname' => 'HIST 210 Maritime Trade', 'shortname' => 'HIST-210-' . date('His'), 'format' => 'topics', 'numsections' => 3,
    'summary' => 'How goods moved by sea between 1500 and 1700 and who paid for it.', 'startdate' => $now - 14 * $day, 'enddate' => $now + 90 * $day,
    'enablecompletion' => 1]);
$old = $gen->create_course(['fullname' => 'HIST 110 Coastal Towns (last term)', 'shortname' => 'HIST-110-' . date('His'), 'startdate' => $now - 220 * $day, 'enddate' => $now - 60 * $day]);
foreach ([$student, $other] as $u) {
    $gen->enrol_user($u->id, $course->id, 'student');
    $gen->enrol_user($u->id, $old->id, 'student');
}
foreach ([1 => 'Week 1: Ports', 2 => 'Week 2: Ships', 3 => 'Final paper'] as $n => $name) {
    $DB->set_field('course_sections', 'name', $name, ['course' => $course->id, 'section' => $n]);
}
$out['course'] = ['id' => (int) $course->id, 'url' => "$CFG->wwwroot/course/view.php?id=$course->id"];
$out['oldCourse'] = (int) $old->id;

$mod = function (string $type, array $rec) use ($gen, $course) {
    return $gen->create_module($type, ['course' => $course->id, 'introformat' => FORMAT_HTML] + $rec);
};
$file = function (string $name, int $section, string $path) use ($mod, $USER) {
    $draft = file_get_unused_draft_itemid();
    get_file_storage()->create_file_from_pathname(['contextid' => context_user::instance($USER->id)->id, 'component' => 'user', 'filearea' => 'draft',
        'itemid' => $draft, 'filepath' => '/', 'filename' => basename($path)], $path);
    return $mod('resource', ['section' => $section, 'name' => $name, 'files' => $draft, 'intro' => '']);
};

// Course material
$mod('page', ['section' => 0, 'name' => 'Syllabus', 'content' => $text['syllabus'], 'contentformat' => FORMAT_HTML, 'intro' => '']);
$mod('page', ['section' => 1, 'name' => 'Week 1 Lecture Notes', 'content' => $text['notes1'], 'contentformat' => FORMAT_HTML, 'intro' => '']);
$ledger = $file('The Harbor Ledger - Okafor (6 pp)', 1, "$dir/The Harbor Ledger - Okafor.pdf");
$mod('label', ['section' => 1, 'intro' => '<p>Read the ledger before Thursday\'s seminar and bring one line of it you do not believe.</p>']);
$mod('page', ['section' => 2, 'name' => 'Week 2 Lecture Notes', 'content' => $text['notes2'], 'contentformat' => FORMAT_HTML, 'intro' => '']);
$file('Hulls and Hands - Lindqvist (5 pp)', 2, "$dir/Hulls and Hands - Lindqvist.docx");
$file('Week 2 Slides', 2, "$dir/Week 2 Slides - Ships.pptx");
$try('folder', function () use ($mod, $dir, $USER) {
    $draft = file_get_unused_draft_itemid();
    foreach (['Glossary of Ship Terms.pdf', 'Crew List Sample.docx'] as $name) {
        get_file_storage()->create_file_from_pathname(['contextid' => context_user::instance($USER->id)->id, 'component' => 'user', 'filearea' => 'draft',
            'itemid' => $draft, 'filepath' => '/', 'filename' => $name], "$dir/$name");
    }
    $mod('folder', ['section' => 2, 'name' => 'Week 2 Extras', 'files' => $draft, 'intro' => '<p>Optional: a glossary and a sample crew list.</p>']);
});
$handout = $file('Final Paper Handout', 3, "$dir/Final Paper Handout.pdf");
$mod('url', ['section' => 3, 'name' => 'A map of the Saltmere coast (outside site)', 'externalurl' => 'https://example.com/', 'intro' => '']);

// Assignments: typed on the page, or a file
$typed = ['assignsubmission_onlinetext_enabled' => 1, 'assignsubmission_file_enabled' => 0, 'submissiondrafts' => 1];
$past = $mod('assign', ['section' => 1, 'name' => 'Week 0 Check-in', 'grade' => 5, 'duedate' => $when(-5),
    'intro' => '<p>Introduce yourself in three sentences and say which port you would most like to visit.</p>'] + $typed);
$overdue = $mod('assign', ['section' => 1, 'name' => 'Week 1 Reading Notes', 'grade' => 10, 'duedate' => $when(-1),
    'intro' => '<p>Post half a page of notes on <em>The Harbor Ledger</em>: its two claims and its caution.</p>'] + $typed);
$response = $mod('assign', ['section' => 1, 'name' => 'Week 1 Response', 'grade' => 20, 'duedate' => $when(2),
    'intro' => '<p>In 300 to 400 words, answer: according to <em>The Harbor Ledger</em>, why did waiting time matter more than distance '
        . 'for the price of pepper at Saltmere? Use at least one detail from the ledger and one from the lecture notes.</p><p>Type your answer in the text box.</p>'] + $typed);
$paper = $mod('assign', ['section' => 3, 'name' => 'Final Paper', 'grade' => 100, 'duedate' => $when(10),
    'intro' => '<p>Write the final paper described in the <a href="' . "$CFG->wwwroot/mod/resource/view.php?id=$handout->cmid" . '">Final Paper Handout</a>.</p>'
        . '<p>3 to 4 pages, double spaced, 12 point Times New Roman, submitted as a PDF.</p>',
    'assignsubmission_onlinetext_enabled' => 0, 'assignsubmission_file_enabled' => 1, 'assignsubmission_file_maxfiles' => 1,
    'assignsubmission_file_maxsizebytes' => 0, 'assignsubmission_file_filetypes' => '.pdf', 'submissiondrafts' => 1]);
$mod('assign', ['section' => 3, 'name' => 'Week 4 Response (not open yet)', 'grade' => 20, 'duedate' => $when(20), 'visible' => 0, 'intro' => '<p>Opens later.</p>'] + $typed);
$out['assignments'] = ['past_submitted' => (int) $past->cmid, 'overdue_open' => (int) $overdue->cmid, 'response' => (int) $response->cmid, 'paper' => (int) $paper->cmid];

// The first student already handed in the check-in
$try('submission', function () use ($gen, $past, $student, $DB) {
    $gen->get_plugin_generator('mod_assign')->create_submission(['userid' => $student->id, 'cmid' => $past->cmid,
        'onlinetext' => 'I am Tamsin. I study history. I would most like to visit Saltmere.']);
    $DB->set_field('assign_submission', 'status', 'submitted', ['assignment' => $past->id, 'userid' => $student->id]);
});

// A rubric on the paper
$try('rubric', function () use ($paper) {
    require_once(__DIR__ . '/rubric.php');
    testbed_rubric((int) $paper->cmid);
});

// A forum with the prompt and one classmate's discussion
$forum = $mod('forum', ['section' => 1, 'name' => 'Week 1 Discussion: What does a ledger hide?', 'type' => 'general', 'duedate' => $when(3),
    'intro' => '<p>Okafor warns that a ledger records only what the harbor master chose to write. In about 150 words, name one thing the Saltmere '
        . 'ledger hides and say how a historian could find it another way. Then reply to one classmate.</p>']);
$try('forum post', function () use ($gen, $forum, $course, $other) {
    $gen->get_plugin_generator('mod_forum')->create_discussion(['course' => $course->id, 'forum' => $forum->id, 'userid' => $other->id,
        'name' => 'Night landings', 'message' => 'The ledger hides the night landings on the north beach. Court records of smuggling trials could be counted instead.']);
});
$out['forum'] = (int) $forum->cmid;

// Questions come from a GIFT file through Moodle's own import
$addQuestions = function ($quiz, string $giftFile) use ($gen, $course, $dir, $DB): int {
    $context = context_module::instance($quiz->cmid);
    $cat = $gen->get_plugin_generator('core_question')->create_question_category(['contextid' => $context->id, 'name' => $quiz->name]);
    $import = new qformat_gift();
    $import->setCategory($cat);
    $import->setContexts([$context]);
    $import->setCourse($course);
    $import->setFilename("$dir/$giftFile");
    $import->setRealfilename($giftFile);
    $import->setMatchgrades('error');
    $import->setCatfromfile(false);
    $import->setContextfromfile(false);
    $import->setStoponerror(true);
    ob_start();
    $ok = $import->importpreprocess() && $import->importprocess() && $import->importpostprocess();
    ob_end_clean();
    if (!$ok) {
        throw new \RuntimeException('question import failed');
    }
    $ids = $DB->get_fieldset_sql('SELECT q.id FROM {question} q JOIN {question_versions} qv ON qv.questionid = q.id '
        . 'JOIN {question_bank_entries} qbe ON qbe.id = qv.questionbankentryid WHERE qbe.questioncategoryid = ? ORDER BY q.id', [$cat->id]);
    $record = $DB->get_record('quiz', ['id' => $quiz->id], '*', MUST_EXIST);
    foreach ($ids as $id) {
        quiz_add_quiz_question($id, $record, 0);
    }
    \mod_quiz\quiz_settings::create($quiz->id)->get_grade_calculator()->recompute_quiz_sumgrades();
    return count($ids);
};

// A first quiz the first student has already finished (test setup, written through Moodle's own
// attempt code for the invented student: no page is driven)
$quiz0 = $mod('quiz', ['section' => 1, 'name' => 'Week 1 Quiz: Ports', 'intro' => '<p>Two questions on the ledger. One attempt.</p>',
    'timeclose' => $when(1), 'attempts' => 1, 'grade' => 4, 'questionsperpage' => 0, 'preferredbehaviour' => 'deferredfeedback']);
$out['quizDone'] = (int) $quiz0->cmid;
$try('finished quiz', function () use ($addQuestions, $quiz0, $student, &$out) {
    $addQuestions($quiz0, 'quiz0.gift');
    $quizobj = \mod_quiz\quiz_settings::create($quiz0->id, $student->id);
    $quba = question_engine::make_questions_usage_by_activity('mod_quiz', $quizobj->get_context());
    $quba->set_preferred_behaviour($quizobj->get_quiz()->preferredbehaviour);
    $t = time();
    $attempt = quiz_create_attempt($quizobj, 1, false, $t, false, $student->id);
    quiz_start_new_attempt($quizobj, $quba, $attempt, 1, $t);
    quiz_attempt_save_started($quizobj, $quba, $attempt);
    $attemptobj = \mod_quiz\quiz_attempt::create($attempt->id);
    if (method_exists($attemptobj, 'process_submit')) {
        $attemptobj->process_submit($t, false);
        $attemptobj->process_grade_submission($t);
    } else {
        $attemptobj->process_finish($t, false);
    }
    $out['quizDoneAttempt'] = (int) $attempt->id;
});

// A quiz of five questions, never attempted by the seed. Interactive: each question has its own Check button (the per-question submit Step-by-Step presses)
$quiz = $mod('quiz', ['section' => 2, 'name' => 'Week 2 Quiz: Ships', 'intro' => '<p>Five questions on Lindqvist. One attempt. Open notes.</p>',
    'timeclose' => $when(5), 'attempts' => 1, 'grade' => 10, 'questionsperpage' => 0, 'preferredbehaviour' => 'interactive']);
$out['quiz'] = (int) $quiz->cmid;
$try('quiz questions', function () use ($addQuestions, $quiz, &$out) {
    $out['quizQuestions'] = $addQuestions($quiz, 'quiz.gift');
});

rebuild_course_cache($course->id, true);
$out['students'] = ['first' => $student->username, 'classmate' => $other->username];
$out['release'] = $CFG->release;
echo "SEED-RESULT " . json_encode($out) . "\n";
