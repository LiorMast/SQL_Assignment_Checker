<?php
// The local mirror's Moodle config (README.md); setup.sh copies it into the Moodle code folder.
unset($CFG);
global $CFG;
$CFG = new stdClass();

$CFG->dbtype    = 'pgsql';
$CFG->dblibrary = 'native';
$CFG->dbhost    = 'db';
$CFG->dbname    = 'moodle';
$CFG->dbuser    = 'moodle';
$CFG->dbpass    = 'moodle';
$CFG->prefix    = 'mdl_';
$CFG->dboptions = ['dbport' => 5432];

$CFG->wwwroot   = 'http://127.0.0.1:8085';
$CFG->dataroot  = '/var/www/moodledata';
$CFG->admin     = 'admin';
$CFG->directorypermissions = 02777;

// The Hebrew language pack, unpacked by setup.sh.
$CFG->langotherroot = '/var/www/langpacks';
$CFG->langlocalroot = '/var/www/langpacks';

// Every email goes to the local Mailpit, which relays nothing: check.ts counts what arrives there.
$CFG->smtphosts = 'mail:1025';
$CFG->noreplyaddress = 'noreply@moodle-local.invalid';

// The PDF annotation (assignfeedback_editpdf) needs Ghostscript, as on the live site.
$CFG->pathtogs = '/usr/bin/gs';

require_once(__DIR__ . '/lib/setup.php');
