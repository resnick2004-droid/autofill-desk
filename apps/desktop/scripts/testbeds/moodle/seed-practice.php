<?php
// The two practice courses of the Moodle test bed (run inside the web container by seed-practice.py).
// Moodle's own data generator and question import: no page is driven, nothing leaves this machine.
define('CLI_SCRIPT', true);
require('/var/www/html/config.php');
require_once($CFG->libdir . '/testing/generator/lib.php');
require_once($CFG->libdir . '/filelib.php');
require_once($CFG->dirroot . '/course/lib.php');
require_once($CFG->dirroot . '/mod/quiz/locallib.php');
require_once($CFG->dirroot . '/question/format.php');
require_once($CFG->dirroot . '/question/format/gift/format.php');
require_once(__DIR__ . '/rubric.php');

\core\session\manager::set_user(get_admin());
$dir = '/tmp/practice';
$specs = json_decode(file_get_contents("$dir/specs.json"), true);
$gen = new testing_data_generator();
$now = time();
$day = 86400;
$when = function (int $days) use ($now, $day): int {
    return (int) (floor(($now + $days * $day) / $day) * $day + 23 * 3600 + 59 * 60);
};
$out = ['notes' => [], 'courses' => []];
$try = function (string $what, callable $fn) use (&$out) {
    try {
        return $fn();
    } catch (\Throwable $e) {
        $out['notes'][] = "$what: " . get_class($e) . ': ' . substr($e->getMessage(), 0, 200);
        return null;
    }
};
$user = function (string $name, string $first, string $last) use ($gen, $DB) {
    if ($u = $DB->get_record('user', ['username' => $name])) {
        return $u;
    }
    return $gen->create_user(['username' => $name, 'firstname' => $first, 'lastname' => $last, 'email' => "$name@example.invalid", 'lang' => 'en',
        'password' => 'Aa1!' . bin2hex(random_bytes(12))]);
};
$student = $user('tstudent', 'Tamsin', 'Okoro');
$other = $user('tclassmate', 'Bram', 'Halloran');

foreach ($specs as $spec) {
    $key = $spec['key'];
    foreach ($DB->get_records_select('course', 'shortname LIKE ?', [$spec['code'] . '-%']) as $earlier) {
        delete_course($earlier, false);
    }
    $weeks = count($spec['weeks']);
    $course = $gen->create_course(['fullname' => $spec['name'], 'shortname' => $spec['code'] . '-' . date('His'), 'format' => 'topics', 'numsections' => $weeks,
        'summary' => 'A practice course made from an openly licensed textbook.', 'startdate' => $now - 17 * $day, 'enddate' => $now + 90 * $day, 'enablecompletion' => 1]);
    foreach ([$student, $other] as $u) {
        $gen->enrol_user($u->id, $course->id, 'student');
    }
    foreach ($spec['weeks'] as $i => $week) {
        $DB->set_field('course_sections', 'name', $week['title'], ['course' => $course->id, 'section' => $i + 1]);
    }
    $mod = function (string $type, array $rec) use ($gen, $course) {
        return $gen->create_module($type, ['course' => $course->id, 'introformat' => FORMAT_HTML] + $rec);
    };
    $file = function (string $name, int $section, string $path) use ($mod, $USER) {
        $draft = file_get_unused_draft_itemid();
        get_file_storage()->create_file_from_pathname(['contextid' => context_user::instance($USER->id)->id, 'component' => 'user', 'filearea' => 'draft',
            'itemid' => $draft, 'filepath' => '/', 'filename' => basename($path)], $path);
        return $mod('resource', ['section' => $section, 'name' => $name, 'files' => $draft, 'intro' => '']);
    };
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
    $byKey = [];
    foreach (['assignments', 'discussions', 'quizzes'] as $group) {
        foreach ($spec[$group] as $x) {
            $byKey[$x['key']] = [$group, $x];
        }
    }
    $made = [];
    $mod('page', ['section' => 0, 'name' => 'Syllabus', 'content' => $spec['syllabus'], 'contentformat' => FORMAT_HTML, 'intro' => '']);
    foreach ($spec['weeks'] as $i => $week) {
        $section = $i + 1;
        foreach ($week['items'] as $it) {
            $kind = $it['kind'];
            if ($kind === 'subheader') {
                $mod('label', ['section' => $section, 'intro' => '<h4>' . $it['title'] . '</h4>']);
            } elseif ($kind === 'page') {
                $mod('page', ['section' => $section, 'name' => $it['title'], 'content' => $it['html'], 'contentformat' => FORMAT_HTML, 'intro' => '']);
            } elseif ($kind === 'file') {
                $f = $spec['files'][$it['file']];
                $file($it['title'], $section, "$dir/$key/files/" . $f['name']);
            } else {
                [$group, $x] = $byKey[$it['key']];
                if ($group === 'assignments') {
                    $text = $x['submit'] === 'text';
                    $rec = ['section' => $section, 'name' => $x['title'], 'grade' => $x['points'], 'duedate' => $when($x['due']), 'intro' => $x['html'],
                        'assignsubmission_onlinetext_enabled' => $text ? 1 : 0, 'assignsubmission_file_enabled' => $text ? 0 : 1, 'submissiondrafts' => 1];
                    if (!$text) {
                        $rec += ['assignsubmission_file_maxfiles' => 1, 'assignsubmission_file_maxsizebytes' => 0,
                            'assignsubmission_file_filetypes' => implode(',', array_map(function ($e) { return '.' . $e; }, $x['exts'] ?? ['pdf']))];
                    }
                    $row = $mod('assign', $rec);
                    $made[$x['key']] = $row;
                    $out['courses'][$key]['items'][$x['key']] = ['mod' => 'assign', 'cmid' => (int) $row->cmid];
                    if (!empty($x['rubric'])) {
                        [$title, $criteria] = $spec['rubrics'][$x['rubric']];
                        $rows = [];
                        foreach ($criteria as [$desc, $long, $ratings]) {
                            $levels = [];
                            foreach ($ratings as [$d, $p]) {
                                $levels[$d] = $p;
                            }
                            $rows["$desc: $long"] = $levels;
                        }
                        $try('rubric', function () use ($row, $title, $rows) {
                            testbed_rubric((int) $row->cmid, $title, $rows);
                        });
                    }
                } elseif ($group === 'discussions') {
                    $forum = $mod('forum', ['section' => $section, 'name' => $x['title'], 'type' => 'general', 'duedate' => $when($x['due']), 'intro' => $x['html']]);
                    $out['courses'][$key]['items'][$x['key']] = ['mod' => 'forum', 'cmid' => (int) $forum->cmid];
                    foreach ($x['classmate'] ?? [] as $post) {
                        $try('forum post', function () use ($gen, $forum, $course, $other, $post) {
                            $gen->get_plugin_generator('mod_forum')->create_discussion(['course' => $course->id, 'forum' => $forum->id, 'userid' => $other->id,
                                'name' => $post['title'], 'message' => $post['message']]);
                        });
                    }
                } else {
                    $quiz = $mod('quiz', ['section' => $section, 'name' => $x['title'], 'intro' => $x['html'], 'timeclose' => $when($x['due']),
                        'timelimit' => $x['limit'] * 60, 'attempts' => $x['attempts'], 'grade' => array_sum(array_column($x['questions'], 'points')),
                        'questionsperpage' => 0, 'preferredbehaviour' => 'deferredfeedback']);
                    $n = $addQuestions($quiz, "$key-quiz-" . $x['key'] . '.gift');
                    $made[$x['key']] = $quiz;
                    $out['courses'][$key]['items'][$x['key']] = ['mod' => 'quiz', 'cmid' => (int) $quiz->cmid];
                    $out['courses'][$key]['quizQuestions'][$x['key']] = $n;
                }
            }
        }
    }
    // The first student has already handed one thing in
    $work = $spec['studentWork'];
    $try('submission', function () use ($gen, $made, $work, $student, $DB) {
        $a = $made[$work['assignment']];
        $gen->get_plugin_generator('mod_assign')->create_submission(['userid' => $student->id, 'cmid' => $a->cmid, 'onlinetext' => $work['text']]);
        $DB->set_field('assign_submission', 'status', 'submitted', ['assignment' => $a->id, 'userid' => $student->id]);
    });
    rebuild_course_cache($course->id, true);
    $out['courses'][$key]['id'] = (int) $course->id;
    $out['courses'][$key]['url'] = "$CFG->wwwroot/course/view.php?id=$course->id";
    $out['courses'][$key]['sections'] = $weeks;
}
$out['release'] = $CFG->release;
echo "SEED-RESULT " . json_encode($out) . "\n";
