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
  /** Each uploader's name as their Moodle folder gives it (participant ID → name): names one the worksheets lack. */
  uploaderNames?: Record<string, string>;
}

/** A comment from the exercise's comments table that applies to a submission. */
export interface Flag {
  key: string;
  no: number;
  text: string;
  /** Points actually deducted (0 = note only). */
  points: number;
  /** A per-unit comment's count of items (`pointsFor`'s times); absent on results from before it was recorded. */
  times?: number;
  /** What exactly was found, e.g. which table or which file. */
  detail?: string;
  section?: string;
  /** Cap of the section's deductions. */
  sectionPoints?: number;
}

/** One item of an AI suggestion where it sits in the PDF: x and y are fractions of the page; quote is the text there. */
export interface Place {
  page: number;
  x: number;
  y: number;
  quote?: string;
  /** Hebrew: this item (e.g. which entity is missing). */
  detail: string;
  /** The fact sheet's facts this item is about. */
  facts?: string[];
}

/** A judgment-call comment proposed by the AI; it costs nothing until the grader accepts it. */
export interface Suggestion extends Flag {
  evidence: string;
  /** The page the evidence names (suggestions from before places). */
  page?: number;
  /** One per item, where the item sits in the PDF. */
  places?: Place[];
  reason: string;
  status?: 'pending' | 'accepted' | 'rejected';
  /** The grader's decision on each place, one per place (set with the hand edits, like `status`). */
  items?: ('pending' | 'accepted' | 'rejected')[];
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
  /** Points the grader added (negative: took off) on top of 100 minus the deductions (grade-edits.json `adjust`). */
  adjustment?: number;
  /** The grader changed this result by hand (grade-edits.json). */
  edited?: boolean;
  /** The grader marked this submission as checked (grade-edits.json). */
  checked?: boolean;
}
