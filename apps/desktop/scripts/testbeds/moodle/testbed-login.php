<?php
// Test bed only: signs an invented test student in without a password, for the one-time key kept
// beside this local instance. Placed in the web root of the LOCAL Moodle by seed.py; the instance
// answers on this computer only (127.0.0.1). Never for a site administrator.
require(__DIR__ . '/config.php');
$want = trim((string) @file_get_contents($CFG->dataroot . '/testbed-login-key.txt'));
$key = optional_param('k', '', PARAM_ALPHANUM);
$name = optional_param('u', '', PARAM_USERNAME);
if ($want === '' || !hash_equals($want, $key)) {
    http_response_code(403);
    die('refused');
}
$user = $DB->get_record('user', ['username' => $name, 'deleted' => 0, 'suspended' => 0], '*', MUST_EXIST);
if (is_siteadmin($user)) {
    http_response_code(403);
    die('refused');
}
complete_user_login($user);
redirect(new moodle_url('/my/'));
