<?php
// Seeds the local mirror (README.md) on a freshly installed site from seed.json, which seed-data.ts makes from the
// survey of the live site: site settings, the students with their live user ids, the two courses with their live ids
// and sections, the assignments with their live cmids and settings, the participant ids, the submissions with their
// files and times, and any grades. Run inside the Moodle container: php /tools/seed.php /seed/seed.json
define('CLI_SCRIPT', true);
require('/var/www/html/config.php');
require_once($CFG->dirroot . '/course/lib.php');
require_once($CFG->dirroot . '/course/modlib.php');
require_once($CFG->dirroot . '/mod/assign/locallib.php');
require_once($CFG->dirroot . '/user/lib.php');

const TIMEZONE = 'Asia/Jerusalem';

/** Makes the next insert into $table get $id, the live site's. */
function next_id(string $table, int $id): void {
    global $DB;
    $DB->execute("SELECT setval('" . $DB->get_prefix() . $table . "_id_seq', ?, false)", [$id]);
}

/** A date selector's timestamp, read in the live user's time zone; 0 when it is optional and unticked. */
function form_date(array $fields, string $name, bool $optional): int {
    if ($optional && empty($fields["{$name}[enabled]"])) {
        return 0;
    }
    $part = fn(string $p, int $default = 0) => (int)($fields["{$name}[{$p}]"] ?? $default);
    return make_timestamp($part('year'), $part('month', 1), $part('day', 1), $part('hour'), $part('minute'), 0, TIMEZONE);
}

/** An edit form's flat fields, minus the ones named. */
function flat_fields(array $fields, array $skip): array {
    $out = [];
    foreach ($fields as $key => $value) {
        if (strpos($key, '[') === false && !in_array($key, $skip, true)) {
            $out[$key] = $value;
        }
    }
    return $out;
}

/** The assignment edit form's fields, as the browser submitted them on the live site, as add_moduleinfo() data. */
function module_info(array $fields): stdClass {
    // The live site's own ids and the form's plumbing, which are not settings.
    $info = flat_fields($fields, ['course', 'coursemodule', 'instance', 'add', 'update', 'return', 'sr', 'beforemod',
        'showonly', 'introattachments', 'gradecat', 'availabilityconditionsjson', 'tags', 'cmidnumber', 'module']);
    foreach (array_keys($info) as $key) {
        if (str_starts_with($key, 'tomagrade_') || str_starts_with($key, 'competenc')) {
            unset($info[$key]); // TomaGrade is not in the mirror (README.md).
        } else if (str_ends_with($key, '_upload')) {
            $info[$key] = 0; // A draft area on the live site: no files here.
        }
    }
    $groups = [];
    foreach ($fields as $key => $value) {
        if (preg_match('/^(\w+)\[(\w+)\]$/', $key, $m)) {
            $groups[$m[1]][$m[2]] = $value;
        }
    }
    foreach ($groups as $name => $g) {
        if (isset($g['day'])) {
            $info[$name] = form_date($fields, $name, true);
        } else if (isset($g['number'])) {
            $info[$name] = array_key_exists('enabled', $g) && empty($g['enabled']) ? 0 : (int)round($g['number'] * $g['timeunit']);
        } else if (isset($g['filetypes'])) {
            $info[$name] = $g['filetypes'];
        } else if ($name === 'grade') {
            $info['grade'] = $g['modgrade_type'] === 'point' ? (int)$g['modgrade_point']
                : ($g['modgrade_type'] === 'scale' ? -(int)$g['modgrade_scale'] : 0);
        } else if (isset($g['text'])) {
            $info[$name] = ['text' => $g['text'], 'format' => (int)($g['format'] ?? FORMAT_HTML), 'itemid' => 0];
        }
    }
    return (object)$info;
}

$seed = json_decode(file_get_contents($argv[1]), true, 512, JSON_THROW_ON_ERROR);
\core\session\manager::set_user(get_admin());

// The site, as the survey saw it: Hebrew (installed so), the live theme, Jerusalem time, and the name format whose
// fields the grading table's name column lists (alternate name / first name / last name).
set_config('timezone', TIMEZONE);
set_config('forcetimezone', 99);
set_config('alternativefullnameformat', 'alternatename firstname lastname');
set_config('showuseridentity', ''); // no email or other identity column, on the grading page or in the worksheet
// The live site stores uploads as sent: its downloads keep the original bytes, which the EXIF remover (on by default
// since 4.5, re-encoding every JPEG without exiftool) would change.
set_config('file_redactor_exifremoverenabled', 0);
set_config('theme', $seed['theme']);

// The students, with their live user ids.
$students = [];
foreach ($seed['courses'] as $c) {
    foreach ($c['students'] as $s) {
        $students[$s['userid']] = $s;
    }
}
ksort($students);
// Made-up addresses under .test (RFC 2606): Moodle skips any address under .invalid without a word, so the check
// could not see an email that would go out. Every email goes to the mirror's Mailpit, which relays nothing.
foreach ($students as $id => $s) {
    next_id('user', $id);
    $created = user_create_user((object)[
        'username' => "u{$id}", 'auth' => 'manual', 'confirmed' => 1, 'mnethostid' => $CFG->mnet_localhost_id,
        'firstname' => $s['firstname'], 'lastname' => $s['lastname'], 'email' => "u{$id}@moodle-local.test",
        'password' => random_string(24) . 'Aa1-', 'lang' => 'he', 'timezone' => '99',
    ], true, false);
    if ((int)$created !== (int)$id) {
        throw new coding_exception("user {$id} was created as {$created}");
    }
}

// The teacher: the grader's account, with quick grading on as on the live site.
$teacher = user_create_user((object)[
    'username' => $seed['teacher']['username'], 'password' => $seed['teacher']['password'], 'auth' => 'manual',
    'confirmed' => 1, 'mnethostid' => $CFG->mnet_localhost_id, 'firstname' => 'מורה', 'lastname' => 'מקומי',
    'email' => 'teacher@moodle-local.invalid', 'lang' => 'he', 'timezone' => '99',
], true, false);
set_user_preference('assign_quickgrading', 1, $teacher);

$roles = $DB->get_records_menu('role', null, '', 'shortname, id');
$manual = enrol_get_plugin('manual');
$category = (int)$DB->get_field_sql('SELECT MIN(id) FROM {course_categories}');
$counts = ['courses' => 0, 'assignments' => 0, 'submissions' => 0, 'files' => 0, 'grades' => 0];

foreach ($seed['courses'] as $c) {
    $s = $c['settings'];
    $data = (object)flat_fields($s, ['id', 'returnto', 'returnurl', 'category', 'tags', 'addcourseformatoptionshere',
        'overviewfiles_filemanager', 'defaultgroupingid']);
    foreach (array_keys((array)$data) as $key) {
        if (str_starts_with($key, 'customfield_')) {
            unset($data->$key); // Ruppin's own course fields.
        }
    }
    $data->shortname = $s['shortname'] ?? $s['fullname'];
    $data->category = $category;
    $data->numsections = count($c['sections']) - 1;
    $data->startdate = form_date($s, 'startdate', false);
    $data->enddate = form_date($s, 'enddate', true);
    $data->summary = $s['summary_editor[text]'] ?? '';
    $data->summaryformat = (int)($s['summary_editor[format]'] ?? FORMAT_HTML);
    next_id('course', $c['id']);
    $course = create_course($data);
    if ((int)$course->id !== (int)$c['id']) {
        throw new coding_exception("course {$c['id']} was created as {$course->id}");
    }
    foreach ($c['sections'] as $section) {
        $record = $DB->get_record('course_sections', ['course' => $course->id, 'section' => $section['number']], '*', MUST_EXIST);
        course_update_section($course, $record, ['name' => $section['name']]);
    }
    $enrol = $DB->get_record('enrol', ['courseid' => $course->id, 'enrol' => 'manual'], '*', MUST_EXIST);
    $manual->enrol_user($enrol, $teacher, $roles['editingteacher']);
    foreach ($c['students'] as $student) {
        $manual->enrol_user($enrol, $student['userid'], $roles['student']);
    }
    $counts['courses']++;

    foreach ($c['assignments'] as $a) {
        $info = module_info($a['settings']);
        $info->modulename = 'assign';
        $info->module = $DB->get_field('modules', 'id', ['name' => 'assign'], MUST_EXIST);
        $info->section = (int)$a['settings']['section'];
        next_id('course_modules', $a['cmid']);
        $info = add_moduleinfo($info, $course);
        if ((int)$info->coursemodule !== (int)$a['cmid']) {
            throw new coding_exception("assignment {$a['cmid']} was created as {$info->coursemodule}");
        }
        [$course, $cm] = get_course_and_cm_from_cmid($a['cmid'], 'assign');
        $context = context_module::instance($cm->id);
        $assign = new assign($context, $cm, $course);
        $instance = $assign->get_instance();

        // The participant ids "download all" and the worksheet name each student by.
        foreach ($a['participants'] as $p) {
            $DB->insert_record_raw('assign_user_mapping',
                ['id' => $p['participantId'], 'assignment' => $instance->id, 'userid' => $p['userid']], false, false, true);
        }

        // The submissions: files and times as on the live site, and the file plugin's event, whose observers (the
        // PDF annotation's conversion) react as they did there.
        $fs = get_file_storage();
        foreach ($a['submissions'] as $sub) {
            $submission = $assign->get_user_submission($sub['userid'], true);
            foreach ($sub['files'] as $f) {
                $fs->create_file_from_pathname([
                    'contextid' => $context->id, 'component' => 'assignsubmission_file',
                    'filearea' => ASSIGNSUBMISSION_FILE_FILEAREA, 'itemid' => $submission->id, 'filepath' => $f['filepath'],
                    'filename' => $f['filename'], 'userid' => $sub['userid'], 'timecreated' => $sub['time'],
                    'timemodified' => $sub['time'],
                ], $f['path']);
                $counts['files']++;
            }
            $fileid = $DB->insert_record('assignsubmission_file',
                ['assignment' => $instance->id, 'submission' => $submission->id, 'numfiles' => count($sub['files'])]);
            $submission->status = ASSIGN_SUBMISSION_STATUS_SUBMITTED;
            $submission->timecreated = $sub['time'];
            $submission->timemodified = $sub['time'];
            $DB->update_record('assign_submission', $submission);
            $event = \assignsubmission_file\event\submission_created::create([
                'context' => $context, 'courseid' => $course->id, 'objectid' => $fileid, 'relateduserid' => $sub['userid'],
                'other' => ['submissionid' => $submission->id, 'submissionattempt' => $submission->attemptnumber,
                    'submissionstatus' => $submission->status, 'filesubmissioncount' => count($sub['files']),
                    'groupid' => 0, 'groupname' => null],
            ]);
            $event->set_assign($assign);
            $event->trigger();
            $counts['submissions']++;
        }

        // An empty ("new") submission wherever the live row has one: a student who only opened the assignment.
        foreach ($a['records'] as $row) {
            if ($row['attempt'] !== '') {
                $assign->get_user_submission($row['userid'], true);
            }
        }

        // Grades and feedback already on the live site, saved without a notification.
        foreach ($a['grades'] as $g) {
            $grade = $assign->get_user_grade($g['userid'], true);
            $grade->grade = $g['grade'];
            $grade->grader = $teacher;
            $assign->update_grade($grade);
            if ($g['feedback'] !== '') {
                $DB->insert_record('assignfeedback_comments', ['assignment' => $instance->id, 'grade' => $grade->id,
                    'commenttext' => $g['feedback'], 'commentformat' => FORMAT_HTML]);
            }
            $counts['grades']++;
        }
        // The grade records the live rows have, with their times: quick grading posts the time back (grademodified).
        foreach ($a['records'] as $row) {
            if ($row['modified'] !== '') {
                $grade = $assign->get_user_grade($row['userid'], true);
                $DB->update_record('assign_grades',
                    (object)['id' => $grade->id, 'timecreated' => (int)$row['modified'], 'timemodified' => (int)$row['modified']]);
            }
        }
        $counts['assignments']++;
    }
}

// Later inserts continue after the highest live id.
foreach (['user', 'course', 'course_modules', 'assign_user_mapping'] as $table) {
    $DB->execute("SELECT setval('" . $DB->get_prefix() . $table . "_id_seq', (SELECT MAX(id) FROM {" . $table . "}))");
}
theme_reset_all_caches();
purge_all_caches();

$summary = [];
foreach ($counts as $what => $n) {
    $summary[] = "{$n} {$what}";
}
echo 'Seeded ' . implode(', ', $summary) . ', ' . count($students) . " students\n";
