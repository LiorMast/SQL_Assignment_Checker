/**
 * Access to Moodle's teacher pages over plain HTTP. The client makes GET requests, the login form's POST, and the
 * three writes `checkWrite` allows (the publisher's: grades without a notification), and follows redirects only on the
 * Moodle site. No other request can be sent.
 */

/** The live site: off limits whenever GRADER_DATA_ROOT is set (selftests, the test GUI, the mirror's check). */
const LIVE_URL = 'https://moodle.ruppin.ac.il';
/** The Moodle site; tests point GRADER_MOODLE_URL at a fake, the mirror's check at the mirror. */
const MOODLE_URL = process.env.GRADER_MOODLE_URL || LIVE_URL;

const LOGIN = '/login/index.php';
const MAX_REDIRECTS = 10;
/** A whole course's "download all" can be large. */
const TIMEOUT_MS = 5 * 60_000;

export interface Page {
  body: Buffer;
  contentType: string;
  /** Where the redirects ended. */
  url: URL;
}

const isLoginPage = (url: URL) => url.pathname === LOGIN;

/** A file for the draft upload, sent as the file picker sends it (`repo_upload_file`). */
export interface UploadFile {
  name: string;
  data: Buffer;
}

/** The fields of each write the publisher makes, as the pages' own forms have them. */
const WRITES = {
  /** The grading table's quick-grading save. */
  quickgrade: [/^(id|action|lastpage|sesskey|_qf__mod_assign_quick_grading_form|sendstudentnotifications)$/, /^(grademodified|gradeattempt|quickgrade|quickgrade_comments)_\d+$/],
  /** The single-student grade form, saved with "save changes". */
  submitgrade: [
    /^(editpdf_source_userid|id|rownum|useridlistid|attemptnumber|ajax|userid|action|sesskey|grade|assignfeedback_editpdf_haschanges|addattempt|sendstudentnotifications|savegrade)$/,
    /^_qf__mod_assign_grade_form_\d+$/,
    /^assignfeedbackcomments_editor\[(text|format|itemid)\]$/,
    /^files_\d+_filemanager$/,
  ],
  /** A file into the teacher's own draft area (the file picker's upload), for the grade form to save. */
  upload: [/^(sesskey|repo_id|itemid|author|savepath|title|overwrite|ctx_id|client_id|env|license|maxbytes|areamaxbytes)$/],
};
const GRADING = '/mod/assign/view.php';
const UPLOAD = '/repository/repository_ajax.php';

function refused(why: string): never {
  throw new Error(`Moodle write refused: ${why}`);
}

/**
 * Throws unless the request is one of the publisher's writes (docs/superpowers/specs/2026-12-15-moodle-publish-design.md),
 * with only its form's fields, each once. A grading save must carry exactly one sendstudentnotifications, 0: Moodle
 * reads a missing one as "notify", and of two PHP keeps the last. The grade form must not reopen the attempt.
 */
export function checkWrite(target: string, fields: [string, string][], file?: UploadFile): void {
  const url = new URL(target, 'http://moodle.invalid');
  const names = fields.map(([name]) => name);
  const repeated = names.find((name, i) => names.indexOf(name) !== i);
  if (repeated !== undefined) refused(`the field ${repeated} is repeated`);
  const value = (name: string) => fields.find(([n]) => n === name)?.[1];
  let write: keyof typeof WRITES;
  if (url.pathname === UPLOAD && url.search === '?action=upload') write = 'upload';
  else if (url.pathname === GRADING && !url.search) {
    const action = value('action');
    if (action !== 'quickgrade' && action !== 'submitgrade') refused(`action ${JSON.stringify(action ?? '')} is not a grading save`);
    write = action;
  } else refused(`${url.pathname}${url.search} is not a write the publisher makes`);
  const stray = names.find((name) => !WRITES[write].some((re) => re.test(name)));
  if (stray !== undefined) refused(`the field ${stray} is not part of that form`);
  if ((write === 'upload') !== !!file) refused(file ? 'a file goes only with a draft upload' : 'a draft upload without its file');
  if (write === 'upload') return;
  const notify = fields.filter(([name]) => name === 'sendstudentnotifications');
  if (notify.length !== 1 || notify[0][1] !== '0') refused('a grading save must carry exactly one sendstudentnotifications=0 (Moodle reads a missing one as "notify")');
  if (write === 'submitgrade') {
    if (value('addattempt') !== '0') refused('the grade form must carry addattempt=0 (1 reopens the attempt)');
    if (value('savegrade') === undefined) refused('the grade form is saved only with savegrade ("save changes")');
  }
}

export class MoodleClient {
  /** The Moodle site this client talks to. */
  readonly base: URL;
  private readonly cookies = new Map<string, string>();

  constructor(base = MOODLE_URL) {
    this.base = new URL(base);
    if (process.env.GRADER_DATA_ROOT && this.base.origin === new URL(LIVE_URL).origin) {
      throw new Error('GRADER_DATA_ROOT is set (a test or a check): the live Moodle is off limits');
    }
  }

  /** Logs in through the login form. Called once per run and never retried: failed attempts can lock the account. */
  async login(username: string, password: string): Promise<void> {
    const form = await this.request(LOGIN);
    const token = /name="logintoken" value="([^"]*)"/.exec(form.body.toString('utf8'))?.[1];
    if (token === undefined) throw new Error(`Moodle's login page has no login form (${form.url.href})`);
    const page = await this.request(LOGIN, new URLSearchParams({ logintoken: token, username, password }));
    if (isLoginPage(page.url)) throw new Error('Moodle login failed: check MOODLE_USERNAME and MOODLE_PASSWORD in .env');
  }

  /** A page or a download. Being sent to the login page instead is an error: the session is gone. */
  async get(target: string): Promise<Page> {
    const page = await this.request(target);
    if (isLoginPage(page.url)) throw new Error(`Moodle sent ${target} to the login page: not logged in`);
    return page;
  }

  /**
   * One of the writes `checkWrite` allows, posted as the page's form would post it; anything else throws before a
   * byte is sent. Never retried: the caller reads the page again to see what was saved.
   */
  async write(target: string, fields: [string, string][], file?: UploadFile): Promise<Page> {
    checkWrite(target, fields, file);
    let body: URLSearchParams | FormData = new URLSearchParams(fields);
    if (file) {
      body = new FormData();
      for (const [name, value] of fields) body.append(name, value);
      body.append('repo_upload_file', new Blob([new Uint8Array(file.data)]), file.name);
    }
    const page = await this.request(target, body);
    if (isLoginPage(page.url)) throw new Error(`Moodle sent the save of ${target} to the login page: not logged in`);
    return page;
  }

  /** GET, or POST of `form` (the login form, or a checked write); redirects become GETs, as Moodle's 303s mean. */
  private async request(target: string, form?: URLSearchParams | FormData): Promise<Page> {
    let url = new URL(target, this.base);
    let body = form;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      if (url.origin !== this.base.origin) throw new Error(`Moodle redirected to another site (${url.origin}): stopped`);
      const res = await fetch(url, {
        method: body ? 'POST' : 'GET',
        body,
        redirect: 'manual',
        headers: { cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ') },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      this.keepCookies(res.headers.getSetCookie());
      const location = res.headers.get('location');
      if (res.status >= 300 && res.status < 400 && location) {
        await res.body?.cancel();
        url = new URL(location, url);
        body = undefined;
        continue;
      }
      if (!res.ok) throw new Error(`Moodle answered ${res.status} for ${url.pathname}${url.search}`);
      return { body: Buffer.from(await res.arrayBuffer()), contentType: res.headers.get('content-type') ?? '', url };
    }
    throw new Error(`Moodle redirected more than ${MAX_REDIRECTS} times (${target})`);
  }

  private keepCookies(setCookies: string[]): void {
    for (const header of setCookies) {
      const [pair, ...attributes] = header.split(';');
      const eq = pair.indexOf('=');
      if (eq < 1) continue;
      const name = pair.slice(0, eq).trim();
      const expired = attributes.some((a) => {
        const [key, value = ''] = a.split('=').map((s) => s.trim());
        return (/^max-age$/i.test(key) && Number(value) <= 0) || (/^expires$/i.test(key) && Date.parse(value) < Date.now());
      });
      if (expired) this.cookies.delete(name);
      else this.cookies.set(name, pair.slice(eq + 1).trim());
    }
  }
}

/** A client that can only read: what may be handed to code that must never write to Moodle (the dry run's live site). */
export type MoodleReader = Pick<MoodleClient, 'get'>;
