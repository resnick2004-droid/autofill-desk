<?php
// What the LOCAL Moodle test bed has on record for the invented students: hand-ins, quiz attempts,
// forum posts, editor drafts. Read only. Run by state.sh inside the web container.
define('CLI_SCRIPT', true);
require('/var/www/html/config.php');
$out = [];
foreach ($DB->get_records_list('user', 'username', ['tstudent', 'tclassmate']) as $u) {
    $row = ['submissions' => [], 'quizAttempts' => [], 'forumPosts' => 0, 'editorDrafts' => []];
    foreach ($DB->get_records_sql('SELECT s.id, a.name, s.status, s.timemodified FROM {assign_submission} s JOIN {assign} a ON a.id = s.assignment
            WHERE s.userid = ? AND s.latest = 1 ORDER BY a.id', [$u->id]) as $s) {
        $text = $DB->get_field('assignsubmission_onlinetext', 'onlinetext', ['submission' => $s->id]);
        $row['submissions'][] = ['assignment' => $s->name, 'status' => $s->status, 'textChars' => strlen((string) $text),
            'files' => $DB->count_records_select('files', "component = 'assignsubmission_file' AND itemid = ? AND filename <> '.'", [$s->id])];
    }
    foreach ($DB->get_records_sql('SELECT qa.id, q.name, qa.state, qa.attempt FROM {quiz_attempts} qa JOIN {quiz} q ON q.id = qa.quiz
            WHERE qa.userid = ? ORDER BY qa.id', [$u->id]) as $qa) {
        $row['quizAttempts'][] = ['quiz' => $qa->name, 'state' => $qa->state, 'attempt' => (int) $qa->attempt];
    }
    $row['forumPosts'] = $DB->count_records('forum_posts', ['userid' => $u->id]);
    if ($DB->get_manager()->table_exists('tiny_autosave')) {
        foreach ($DB->get_records('tiny_autosave', ['userid' => $u->id]) as $d) {
            $row['editorDrafts'][] = ['element' => $d->elementid, 'chars' => strlen((string) $d->drafttext)];
        }
    }
    $out[$u->username] = $row;
}
echo "STATE " . json_encode($out) . "\n";
