<?php
// The paper's rubric, through Moodle's own advanced-grading classes (required by seed.php).
// The data generator's rubric helper needs the unit-test environment, which a plain site has not.
function testbed_rubric(int $cmid, ?string $name = null, ?array $given = null): void {
    global $CFG;
    require_once($CFG->dirroot . '/grade/grading/lib.php');
    require_once($CFG->dirroot . '/grade/grading/form/rubric/lib.php');
    $manager = get_grading_manager(context_module::instance($cmid), 'mod_assign', 'submissions');
    $manager->set_active_method('rubric');
    $controller = $manager->get_controller('rubric');
    $rows = $given ?? [
        'Argument: takes a side and answers the best evidence against it' => ['Clear and defended' => 40, 'Stated, thinly defended' => 25, 'No position' => 0],
        'Use of both readings: quotes the ledger at least once; uses Lindqvist on crews' => ['Both, accurately' => 40, 'One reading only' => 20, 'Neither' => 0],
        'Format: double spaced, 12 point, 3 to 4 pages, PDF' => ['As asked' => 20, 'Not as asked' => 0],
    ];
    $criteria = [];
    $n = 0;
    foreach ($rows as $description => $levels) {
        $n += 1;
        $made = [];
        $l = 0;
        foreach ($levels as $definition => $score) {
            $l += 1;
            $made["NEWID$l"] = ['definition' => $definition, 'score' => $score];
        }
        $criteria["NEWID$n"] = ['description' => $description, 'sortorder' => $n, 'levels' => $made];
    }
    $definition = new stdClass();
    $definition->name = $name ?? 'Final Paper Rubric';
    $definition->description_editor = ['text' => 'How the final paper is marked', 'format' => FORMAT_HTML, 'itemid' => 0];
    $definition->rubric = ['criteria' => $criteria, 'options' => gradingform_rubric_controller::get_default_options()];
    $definition->status = gradingform_controller::DEFINITION_STATUS_READY;
    $controller->update_definition($definition);
}
