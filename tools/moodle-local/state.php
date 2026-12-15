<?php
// What seed.php (a fresh mirror) and sync.php (the running mirror, for a publish's dry run) share: the students with
// their live user ids, their enrolments, and an assignment's per-student state as the live grading table shows it.
// Required by both, inside the Moodle container, after config.php.
require_once($CFG->libdir . '/clilib.php');
require_once($CFG->libdir . '/gradelib.php');
require_once($CFG->dirroot . '/mod/assign/locallib.php');
require_once($CFG->dirroot . '/user/lib.php');

/** Makes the next insert into $table get $id, the live site's. */
function next_id(string $table, int $id): void {
    global $DB;
    $DB->execute("SELECT setval('" . $DB->get_prefix() . $table . "_id_seq', ?, false)", [$id]);
}

/** Later inserts continue after the highest id, whatever next_id() set. */
function restore_sequences(): void {
    global $DB;
    foreach (['user', 'course', 'course_modules', 'assign_user_mapping'] as $table) {
        $DB->execute("SELECT setval('" . $DB->get_prefix() . $table . "_id_seq', (SELECT MAX(id) FROM {" . $table . "}))");
    }
}

/**
 * The student with their live user id and name: created when missing, renamed when the name changed. Made-up username
 * and address under .test (RFC 2606): Moodle skips any address under .invalid without a word, so the checks could not
 * see an email that would go out. Every email goes to the mirror's Mailpit, which relays nothing.
 */
function mirror_student(array $s): void {
    global $DB, $CFG;
    $id = (int)$s['userid'];
    $user = $DB->get_record('user', ['id' => $id]);
    if ($user) {
        if ($user->username !== "u{$id}") {
            cli_error("user {$id} is the mirror's own account {$user->username}: rebuild the mirror (--rebuild)");
        }
        if ($user->firstname !== $s['firstname'] || $user->lastname !== $s['lastname']) {
            user_update_user((object)['id' => $id, 'firstname' => $s['firstname'], 'lastname' => $s['lastname']], false, false);
        }
        return;
    }
    next_id('user', $id);
    $created = user_create_user((object)[
        'username' => "u{$id}", 'auth' => 'manual', 'confirmed' => 1, 'mnethostid' => $CFG->mnet_localhost_id,
        'firstname' => $s['firstname'], 'lastname' => $s['lastname'], 'email' => "u{$id}@moodle-local.test",
        'password' => random_string(24) . 'Aa1-', 'lang' => 'he', 'timezone' => '99',
    ], true, false);
    if ((int)$created !== $id) {
        cli_error("user {$id} was created as {$created}");
    }
}

/** The course's students are exactly $userids (manual enrolment, student role); the teacher stays. */
function mirror_enrolments(stdClass $course, array $userids, int $teacherid): void {
    global $DB;
    $manual = enrol_get_plugin('manual');
    $enrol = $DB->get_record('enrol', ['courseid' => $course->id, 'enrol' => 'manual'], '*', MUST_EXIST);
    $student = (int)$DB->get_field('role', 'id', ['shortname' => 'student'], MUST_EXIST);
    $enrolled = array_map('intval', $DB->get_fieldset_select('user_enrolments', 'userid', 'enrolid = ?', [$enrol->id]));
    foreach ($userids as $uid) {
        if (!in_array((int)$uid, $enrolled, true)) {
            $manual->enrol_user($enrol, (int)$uid, $student);
        }
    }
    foreach ($enrolled as $uid) {
        if ($uid !== $teacherid && !in_array($uid, array_map('intval', $userids), true)) {
            $manual->unenrol_user($enrol, $uid);
        }
    }
}

/**
 * The assignment's per-student state as the live grading table's rows show it, whatever the mirror held before: a
 * submission record wherever a row shows an attempt, and a grade record wherever a row has one (`modified`), with its
 * grade, comments, times, and a stand-in file for each feedback file (the name is all the grading table shows).
 */
function mirror_grading_state(assign $assign, array $rows, int $teacherid): void {
    global $DB;
    $instance = $assign->get_instance();
    $context = $assign->get_context();
    $fs = get_file_storage();

    // No grade state but the live one: grades, comments, feedback files, flags, and the gradebook's copy.
    foreach ($DB->get_records('assign_grades', ['assignment' => $instance->id], '', 'id') as $g) {
        $fs->delete_area_files($context->id, 'assignfeedback_file', 'feedback_files', $g->id);
    }
    $DB->delete_records('assignfeedback_comments', ['assignment' => $instance->id]);
    $DB->delete_records('assignfeedback_file', ['assignment' => $instance->id]);
    $DB->delete_records('assign_grades', ['assignment' => $instance->id]);
    $DB->delete_records('assign_user_flags', ['assignment' => $instance->id]);
    $item = grade_item::fetch(['itemtype' => 'mod', 'itemmodule' => 'assign', 'iteminstance' => $instance->id,
        'courseid' => $instance->course, 'itemnumber' => 0]);
    if ($item) {
        $DB->delete_records('grade_grades', ['itemid' => $item->id]);
    }

    // Submission records: an empty one where the mirror lacks it (a student who submitted after the last rebuild
    // gets no files), none where the live row shows no attempt.
    foreach ($rows as $row) {
        $uid = (int)$row['userid'];
        if ($row['attempt'] === '') {
            foreach ($DB->get_records('assign_submission', ['assignment' => $instance->id, 'userid' => $uid]) as $sub) {
                $fs->delete_area_files($context->id, 'assignsubmission_file', 'submission_files', $sub->id);
                $DB->delete_records('assignsubmission_file', ['submission' => $sub->id]);
                $DB->delete_records('assignsubmission_onlinetext', ['submission' => $sub->id]);
                $DB->delete_records('assign_submission', ['id' => $sub->id]);
            }
        } else {
            $sub = $assign->get_user_submission($uid, true);
            if ((int)$sub->attemptnumber !== (int)$row['attempt']) {
                $DB->set_field('assign_submission', 'attemptnumber', (int)$row['attempt'], ['id' => $sub->id]);
            }
        }
    }

    // Grade records, saved without a notification; quick grading posts their time back (grademodified).
    foreach ($rows as $row) {
        if ($row['modified'] === '') {
            continue;
        }
        $grade = $assign->get_user_grade((int)$row['userid'], true);
        $value = trim(str_replace(',', '.', $row['grade']));
        if ($value !== '') {
            $grade->grade = (float)$value;
            $grade->grader = $teacherid;
            $assign->update_grade($grade);
        }
        if ($row['comments'] !== '') {
            $DB->insert_record('assignfeedback_comments', ['assignment' => $instance->id, 'grade' => $grade->id,
                'commenttext' => $row['comments'], 'commentformat' => FORMAT_HTML]);
        }
        foreach ($row['feedbackFiles'] as $name) {
            $fs->create_file_from_string(['contextid' => $context->id, 'component' => 'assignfeedback_file',
                'filearea' => 'feedback_files', 'itemid' => $grade->id, 'filepath' => '/', 'filename' => $name],
                "Stand-in for a feedback file on the live Moodle: the mirror copies only its name.\n");
        }
        if ($row['feedbackFiles']) {
            $DB->insert_record('assignfeedback_file', ['assignment' => $instance->id, 'grade' => $grade->id,
                'numfiles' => count($row['feedbackFiles'])]);
        }
        $DB->update_record('assign_grades',
            (object)['id' => $grade->id, 'timecreated' => (int)$row['modified'], 'timemodified' => (int)$row['modified']]);
    }
}
