import path from 'node:path';

/** Project root (the folder that holds package.json). */
export const ROOT = path.resolve(__dirname, '..');

/** Where the data folders live: the project root, or GRADER_DATA_ROOT (tests run against a temp copy). Code and exercises/ stay at ROOT. */
export const DATA_ROOT = process.env.GRADER_DATA_ROOT ? path.resolve(process.env.GRADER_DATA_ROOT) : ROOT;

/** The exercise's material (code, PDFs): stays at ROOT. */
export const materialDir = (exercise: string) => path.join(ROOT, 'exercises', exercise);

/** Input: exercises/<ex>/הגשות/<dept>/<Full name>_<participantId>_assignsubmission_file/. */
export const submissionsDir = (exercise: string) => path.join(DATA_ROOT, 'exercises', exercise, 'הגשות');

/** Worksheets downloaded from Moodle: <dept>.csv. */
export const moodleDir = (exercise: string) => path.join(DATA_ROOT, 'exercises', exercise, 'moodle');

/** Caches that survive `prepare` (AI answers). */
export const cacheDir = path.join(DATA_ROOT, '.cache');

/** The local CA and the HTTPS server certificate of `npm run gui -- --lan` (gui/tls.ts). */
export const tlsDir = path.join(cacheDir, 'tls');

/** The SQL Server login `runner`'s password. It belongs to the server, not to a data root, so it stays at ROOT:
 *  processes with different GRADER_DATA_ROOTs would otherwise keep resetting each other's password. */
export const runnerPasswordFile = path.join(ROOT, '.cache', 'runner-password');

/** Extracted copies of the submissions, rebuilt on every run. */
export const workDir = (exercise: string) => path.join(DATA_ROOT, '.work', exercise);

export const manifestPath = (exercise: string) => path.join(workDir(exercise), 'manifest.json');

/** Output: grades.xlsx, results.json, feedback/, summary.html. */
export const resultsDir = (exercise: string) => path.join(DATA_ROOT, 'results', exercise);

/** Added by hand: manual-submissions/<exercise>/<participantId|ID>/…, plus pairs.json and grade-edits.json. */
export const manualDir = (exercise: string) => path.join(DATA_ROOT, 'manual-submissions', exercise);

/** Saved by the GUI's grades tab: the grader's hand edits, applied whenever the reports are written (grader/edits.ts). */
export const editsFile = (exercise: string) => path.join(manualDir(exercise), 'grade-edits.json');

/** Pairs the grader approved by hand (a submission of one person, or a changed pair). */
export const pairsFile = (exercise: string) => path.join(manualDir(exercise), 'pairs.json');

/** The grader's marks on the submissions' pages (the GUI's document view), and the copies pulled back from the tablet. */
export const annotationsDir = (exercise: string) => path.join(manualDir(exercise), 'annotations');

/** A submission's marks: annotations/<id>.json. */
export const marksFile = (exercise: string, id: string) => path.join(annotationsDir(exercise), `${id}.json`);

/** A submission's copy handwritten on the tablet: annotations/<id>.tablet.pdf. */
/** The document view's settings of the exercise (gui/doc/settings.ts). */
export const docSettingsFile = (exercise: string) => path.join(annotationsDir(exercise), 'settings.json');

export const tabletCopyFile = (exercise: string, id: string) => path.join(annotationsDir(exercise), `${id}.tablet.pdf`);
