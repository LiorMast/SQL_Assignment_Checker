/** A person on a submission (resolved from the Moodle worksheet or typed by hand). */
export interface Member {
  participantId?: string;
  name: string;
  idNumber?: string;
  dept?: string;
  email?: string;
  /** true = found in the worksheet roster. */
  matched: boolean;
}

export interface Submission {
  /** Submission ID (folder name under the submissions folder, or the manual folder name). */
  id: string;
  /** Original folder name. */
  source: string;
  dept?: string;
  /** Added by hand in manual-submissions/<exercise>/. */
  manual?: boolean;
  /** Absolute path of the submission folder. */
  rootDir?: string;
  mainPdf?: string;
  files?: string[];
  /** Set when the submission cannot be graded automatically (shown to the grader). */
  error?: string;
  /** PROCEDURE_C keys that apply to this submission ('NOT_PDF', 'LATE'...). */
  notes?: string[];
  /** Free-text review reasons produced before the tests run (prepare, members). */
  reviews?: string[];
  members?: Member[];
  uploaders?: string[];
}

/** A comment from the exercise's comments table that applies to a submission. */
export interface Flag {
  key: string;
  no: number;
  text: string;
  /** Points actually deducted (0 = note only). */
  points: number;
  /** What exactly was found, e.g. which table or which file. */
  detail?: string;
  section?: string;
  /** Cap of the section's deductions. */
  sectionPoints?: number;
}

/** A judgment-call comment proposed by the AI; it costs nothing until the grader accepts it. */
export interface Suggestion extends Flag {
  evidence: string;
  page?: number;
  reason: string;
  status?: 'pending' | 'accepted' | 'rejected';
}

export interface StudentResult {
  id: string;
  source?: string;
  /** false = could not be graded automatically; the grade is left empty. */
  graded: boolean;
  flags: Flag[];
  suggestions?: Suggestion[];
  /** Reasons for the grader to look at this submission. Never deducted. */
  review: string[];
  group?: string;
  students?: string[];
  memberNames?: string[];
  /** The members' ID numbers (ת״ז) found in the PDF, for the grader to see. */
  idNumbers?: string[];
  /** A grade the grader typed by hand (grade-edits.json); replaces 100 minus the deductions. */
  manualGrade?: number;
  /** The grader changed this result by hand (grade-edits.json). */
  edited?: boolean;
  /** The grader marked this submission as checked (grade-edits.json). */
  checked?: boolean;
}
