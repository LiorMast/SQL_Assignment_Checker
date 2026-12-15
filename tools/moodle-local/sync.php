<?php
// Brings the running mirror in line with the live grading tables a publish's dry run just read
// (grader/moodle/dry-run.ts, tools/moodle-local/mirror.ts): for each course, the students with their live user ids and
// names, enrolled, and any other student unenrolled; then the exercise's assignment's per-student state (state.php).
// Run inside the Moodle container: php /tools/sync.php /seed/sync.json
define('CLI_SCRIPT', true);
require('/var/www/html/config.php');
require_once(__DIR__ . '/state.php');

$sync = json_decode(file_get_contents($argv[1]), true, 512, JSON_THROW_ON_ERROR);
\core\session\manager::set_user(get_admin());
$teacher = (int)$DB->get_field('user', 'id', ['username' => $sync['teacher']], MUST_EXIST);

$students = 0;
$rows = 0;
foreach ($sync['courses'] as $c) {
    foreach ($c['students'] as $s) {
        mirror_student($s);
    }
    [$course, $cm] = get_course_and_cm_from_cmid($c['cmid'], 'assign');
    if ((int)$course->id !== (int)$c['id']) {
        cli_error("assignment {$c['cmid']} is in course {$course->id}, not {$c['id']}: rebuild the mirror (--rebuild)");
    }
    mirror_enrolments($course, array_column($c['students'], 'userid'), $teacher);
    mirror_grading_state(new assign(context_module::instance($cm->id), $cm, $course), $c['rows'], $teacher);
    $students += count($c['students']);
    $rows += count($c['rows']);
}
restore_sequences();
echo "Synced {$students} students and {$rows} grading rows\n";
