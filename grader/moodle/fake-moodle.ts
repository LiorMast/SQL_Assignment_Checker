/**
 * A fake Moodle 4.5 for the selftests: the login form, the courses' assignment lists, the grading table with quick
 * grading, the single-student grade form and the file picker's draft upload. The markup copies the local mirror's pages
 * (tools/moodle-local/), names and ids made up. The saves model mod/assign's own code: PHP keeps the last of a repeated
 * field, a save whose `sendstudentnotifications` is missing or true records a notification, and a quick-grading save
 * of a grade changed since the page was read is refused whole (errorrecordmodified).
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';

export const FAKE_USER = 'tester';
export const FAKE_PASSWORD = '#secret';

/** Moodle's own Hebrew strings (lang/he/assign.php). */
export const SAVED = 'שינויי הציון נשמרו';
export const RECORD_MODIFIED = 'הציונים לא נשמרו מפני שמישהו עידכן מספר נתונים הרבה לפני  שטענת את עמוד זה.';
const NO_USERS = 'לא נבחרו משתמשים';
const UPLOAD_REPO = '5';

export interface FakeStudent {
  userid: number;
  name: string;
  /** null: no grade. */
  grade: number | null;
  /** Stored as Moodle stores it (HTML). */
  comments: string;
  files: Map<string, Buffer>;
  /** The grade row's timemodified; '' before the student has one (as the page shows it). */
  modified: number | '';
  attempt: number | '';
}

export interface FakeAssignment {
  course: number;
  cmid: number;
  section: string;
  name: string;
  students: FakeStudent[];
}

export interface FakeRequest {
  method: string;
  path: string;
  /** The POSTed fields in order (a multipart file as its file name). */
  fields: [string, string][];
}

export interface Notification {
  cmid: number;
  userid: number;
  via: 'quickgrade' | 'gradeform';
}

export const student = (userid: number, name: string, over: Partial<FakeStudent> = {}): FakeStudent => ({
  userid,
  name,
  grade: null,
  comments: '',
  files: new Map(),
  modified: '',
  attempt: '',
  ...over,
});

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const page = (title: string, body: string) => `<!DOCTYPE html><html dir="rtl" lang="he" xml:lang="he"><head><title>${title}</title></head><body><div role="main">${body}</div></body></html>`;
const alert = (kind: 'success' | 'danger', message: string) =>
  `<div class="alert alert-${kind} alert-block fade in  alert-dismissible" role="alert" data-aria-autofocus="true">${message}<button type="button" class="close" data-dismiss="alert"><span aria-hidden="true">&times;</span><span class="sr-only">סגירת הודעה</span></button></div>`;

/** PHP's optional_param(…, true, PARAM_BOOL) of a form field: missing means true. */
const phpTrue = (value: string | undefined) => value === undefined || !['', '0', 'false', 'no', 'off'].includes(value.toLowerCase());

export interface FakeSession {
  token: string;
  sesskey: string;
  in: boolean;
}

/**
 * Moodle's login, for the fakes: the form with its token, a new session on login (with the real site's `testsession`
 * hop), and every other page behind it. `gate` answers the login pages and the logged-out requests itself
 * (undefined), else gives the request's session.
 */
export function loginGate() {
  const sessions = new Map<string, FakeSession>();
  let next = 1;
  const start = (res: http.ServerResponse, loggedIn = false): FakeSession => {
    const id = `s${next++}`;
    const s = { token: `t${next++}`, sesskey: `k${next++}`, in: loggedIn };
    sessions.set(id, s);
    res.setHeader('set-cookie', [`MoodleSession=${id}; path=/; HttpOnly`]);
    return s;
  };
  const redirect = (res: http.ServerResponse, to: string) => res.writeHead(303, { location: to }).end();
  return {
    gate(req: http.IncomingMessage, res: http.ServerResponse, url: URL, form: Map<string, string>): FakeSession | undefined {
      const session = sessions.get(/MoodleSession=(\w+)/.exec(req.headers.cookie ?? '')?.[1] ?? '') ?? start(res);
      if (url.pathname === '/login/index.php') {
        if (req.method === 'POST') {
          if (form.get('logintoken') !== session.token || form.get('username') !== FAKE_USER || form.get('password') !== FAKE_PASSWORD) redirect(res, '/login/index.php?loginredirect=1');
          else {
            start(res, true);
            redirect(res, '/login/index.php?testsession=7');
          }
        } else if (url.searchParams.has('testsession') && session.in) redirect(res, '/my/');
        else res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(`<form id="login"><input type="hidden" name="logintoken" value="${session.token}"></form>`);
        return undefined;
      }
      if (!session.in) return void redirect(res, '/login/index.php');
      return session;
    },
    /** A logged-in session for a request sent around the client: its cookie and sesskey. */
    session(): { cookie: string; sesskey: string } {
      const id = `s${next++}`;
      const s = { token: '', sesskey: `k${next++}`, in: true };
      sessions.set(id, s);
      return { cookie: `MoodleSession=${id}`, sesskey: s.sesskey };
    },
  };
}

export async function startFakeMoodle(assignments: FakeAssignment[]) {
  const state = {
    assignments,
    requests: [] as FakeRequest[],
    notifications: [] as Notification[],
    /** Rows per grading page. */
    perpage: 3,
    quickgrading: true,
    /** Students whose saves Moodle drops without a word (to test the check after saving). */
    ignore: new Set<number>(),
    /** Runs before a quick-grading save is applied (to change a grade "meanwhile"). */
    beforeSave: undefined as (() => void) | undefined,
  };
  let clock = 1_800_000_000;
  let next = 1;
  const login = loginGate();
  const drafts = new Map<string, Map<string, Buffer>>();
  let base = '';

  const find = (cmid: number) => state.assignments.find((a) => a.cmid === cmid);
  const ctx = (a: FakeAssignment) => a.cmid + 1000;

  function gradingRow(a: FakeAssignment, s: FakeStudent, r: number, sesskey: string): string {
    const id = `mod_assign_grading-${ctx(a)}_r${r}`;
    const grade = s.grade === null ? '' : s.grade.toFixed(2);
    const files = [...s.files.keys()]
      .map((f) => `<li yuiConfig='{"type":"html"}'><div><div class="fileuploadsubmission"><img class="icon icon" alt="${esc(f)}" title="${esc(f)}" src="${base}/theme/image.php/boost_union/core/1/f/pdf" /> <a target="_blank" href="${base}/pluginfile.php/${ctx(a)}/assignfeedback_file/feedback_files/${s.userid + 500}/${encodeURIComponent(f)}?forcedownload=1">${esc(f)}</a>   </div></div></li>`)
      .join('');
    return `<tr class="user${s.userid}" id="${id}"><td class="cell c0" id="${id}_c0"><label class="accesshide" for="selectuser_${s.userid}">בחירת ${esc(s.name)}</label><input type="checkbox"
                              class="ignoredirty"
                              id="selectuser_${s.userid}"
                              name="selectedusers"
                              value="${s.userid}"/><input type="hidden"
                              name="grademodified_${s.userid}"
                              value="${s.modified}"/><input type="hidden"
                              name="gradeattempt_${s.userid}"
                              value="${s.attempt}"/></td><td class="cell c1 username" id="${id}_c1"><a href="${base}/user/view.php?id=${s.userid}&amp;course=${a.course}" class="d-inline-block aabtn"><span class="userinitials size-35" title="${esc(s.name)}" aria-label="${esc(s.name)}" role="img">${esc(s.name.slice(0, 1))}</span>${esc(s.name)}</a></td><td class="cell c2 status" id="${id}_c2"><div class="submissionstatussubmitted">הוגש למתן ציון</div><a href="${base}/mod/assign/view.php?id=${a.cmid}&amp;sesskey=${sesskey}&amp;page=0&amp;userid=${s.userid}&amp;action=lock" class="dropdown-item menu-action" role="menuitem" tabindex="-1" ><span class="menu-action-text">מניעת הגשת שינויים</span></a></td><td class="cell c3 grade" id="${id}_c3"><div class="d-flex"><div class="w-100"><label class="accesshide" for="quickgrade_${s.userid}">ציון</label><input type="text"
                              id="quickgrade_${s.userid}"
                              name="quickgrade_${s.userid}"
                              value="${grade}"
                              size="6"
                              maxlength="10"
                              class="quickgrade"/>&nbsp;/&nbsp;100.00</div></div></td><td class="cell c6" id="${id}_c6"><div class="comment-area"><textarea name="content" rows="2" id="dlg-content-${s.userid}" cols="20"></textarea></div></td><td class="cell c8" id="${id}_c8"><label for="quickgrade_comments_${s.userid}" class="accesshide">הערות משוב</label><textarea name="quickgrade_comments_${s.userid}" id="quickgrade_comments_${s.userid}" class="quickgrade">${s.comments}</textarea></td><td class="cell c10" id="${id}_c10"><div id="assign_files_tree${s.userid}">${files ? `<ul>${files}</ul>` : ''}</div></td><td class="cell c11" id="${id}_c11">${grade || '-'}</td></tr>`;
  }

  function gradingPage(a: FakeAssignment, pageNo: number, sesskey: string): string {
    const pages = Math.max(1, Math.ceil(a.students.length / state.perpage));
    const rows = a.students.slice(pageNo * state.perpage, (pageNo + 1) * state.perpage).map((s, i) => gradingRow(a, s, i, sesskey));
    const link = (p: number) => `${base}/mod/assign/view.php?action=grading&amp;id=${a.cmid}&amp;page=${p}`;
    const items = Array.from({ length: pages }, (_, p) =>
      p === pageNo
        ? `<li class="page-item active" data-page-number="${p + 1}"><a href="#" class="page-link" aria-current="page"><span aria-hidden="true">${p + 1}</span></a></li>`
        : `<li class="page-item " data-page-number="${p + 1}"><a href="${link(p)}" class="page-link" ><span aria-hidden="true">${p + 1}</span></a></li>`,
    );
    const nav = pages > 1 ? `<nav aria-label="דף" class="pagination pagination-centered justify-content-center"><ul class="mt-1 pagination flex-wrap justify-content-center" data-page-size="${state.perpage}">${items.join('\n')}</ul></nav>` : '';
    const table = `<div class="box py-3 boxaligncenter gradingtable position-relative"><table class="flexible table table-striped table-hover generaltable generalbox" id="submissions"><thead><tr><th class="header c1" data-column="fullname">שם חלופי / שם פרטי / שם משפחה</th></tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
    if (!state.quickgrading) return page('מטלה', table.replace(/<input type="text"[\s\S]*?class="quickgrade"\/>/g, '-').replace(/<textarea name="quickgrade_comments_\d+"[^>]*>[\s\S]*?<\/textarea>/g, '') + nav);
    return page(
      'מטלה',
      `<form autocomplete="off" action="${base}/mod/assign/view.php" method="post" accept-charset="utf-8" id="mform1_q" class="mform">
	<div style="display: none;"><input name="id" type="hidden" value="${a.cmid}" />
<input name="action" type="hidden" value="quickgrade" />
<input name="lastpage" type="hidden" value="${pageNo || ''}" />
<input name="sesskey" type="hidden" value="${sesskey}" />
<input name="_qf__mod_assign_quick_grading_form" type="hidden" value="1" />
</div>
${table}${nav}
<div class="d-flex align-items-center" data-region="quick-grading-save">
    <div class="me-4">
        <input type="hidden" name="sendstudentnotifications" value="0" disabled>
        <input type="checkbox" id="send-student-notifications-1" name="sendstudentnotifications" checked="checked">
        <label for="send-student-notifications-1" class="m-0">הודעה לסטודנטים</label>
    </div>
    <button type="submit" class="btn btn-primary">שמירה</button>
</div>
</form>`,
    );
  }

  function gradeForm(a: FakeAssignment, s: FakeStudent, sesskey: string): string {
    // Opening the form creates the student's grade (get_user_grade with create) and fills a draft area with the feedback files.
    if (s.modified === '') s.modified = clock++;
    const draft = String(100_000_000 + next++);
    drafts.set(draft, new Map(s.files));
    const options = {
      path: [{ name: 'קבצים', path: '/' }],
      itemid: Number(draft),
      list: [],
      maxbytes: '104857600',
      maxfiles: -1,
      client_id: `c${draft}`,
      target: `id_files_${s.userid}_filemanager`,
      context: { id: ctx(a), contextlevel: 70, instanceid: String(a.cmid) },
      areamaxbytes: -1,
      author: 'מורה בודק',
      filepicker: { defaultlicense: 'unknown', repositories: { 4: { id: '4', type: 'recent' }, [UPLOAD_REPO]: { id: UPLOAD_REPO, type: 'upload', name: 'העלאת קובץ' } } },
    };
    return page(
      'ציון',
      `<form class="gradeform mform" autocomplete="off" action="${base}/mod/assign/view.php" method="post" accept-charset="utf-8" id="mform1_g">
	<div style="display: none;"><input name="editpdf_source_userid" type="hidden" value="${s.userid}" />
<input name="id" type="hidden" value="${a.cmid}" />
<input name="rownum" type="hidden" value="0" />
<input name="useridlistid" type="hidden" value="" />
<input name="attemptnumber" type="hidden" value="-1" />
<input name="ajax" type="hidden" value="0" />
<input name="userid" type="hidden" value="${s.userid}" />
<input name="action" type="hidden" value="submitgrade" />
<input name="sesskey" type="hidden" value="${sesskey}" />
<input name="_qf__mod_assign_grade_form_${s.userid}" type="hidden" value="1" />
</div>
<input type="text"
                class="form-control "
                name="grade"
                id="id_grade"
                value="${s.grade === null ? '' : s.grade.toFixed(2)}"
                 >
<textarea id="id_assignfeedbackcomments_editor" name="assignfeedbackcomments_editor[text]" class="form-control" rows="15" cols="80" spellcheck="true" >${esc(s.comments)}</textarea>
<input type="hidden" name="assignfeedbackcomments_editor[format]" value="1">
<input type="hidden" name="assignfeedbackcomments_editor[itemid]" value="${200_000_000 + next++}">
<input type="hidden" name="assignfeedback_editpdf_haschanges" value="false">
<input value="${draft}" name="files_${s.userid}_filemanager" type="hidden" />
<input type="hidden" name="addattempt" value="0">
<select class="custom-select" name="sendstudentnotifications" id="id_sendstudentnotifications">
            <option value="0">לא</option>
            <option value="1" selected>כן</option>
        </select>
<input type="submit" class="btn btn-primary" name="savegrade" id="id_savegrade" value="שמירת שינויים">
<input type="submit" class="btn btn-primary" name="cancelbutton" id="id_cancelbutton" value="ביטול" data-skip-validation="1" data-cancel="1">
</form>
<script>
M.form_filemanager.init(Y, ${JSON.stringify(options)});  M.util.js_complete('x');
</script>`,
    );
  }

  /** process_save_quick_grades: only rows with a posted grademodified; refused whole when one changed since the page was read. */
  function quickgrade(a: FakeAssignment, form: Map<string, string>): string {
    const posted = a.students.filter((s) => form.has(`grademodified_${s.userid}`));
    if (!posted.length) return alert('danger', NO_USERS);
    state.beforeSave?.();
    const changes = posted.flatMap((s) => {
      const raw = form.get(`quickgrade_${s.userid}`) ?? '';
      const grade = raw.trim() === '' ? s.grade : Number(raw.replace(',', '.'));
      const comments = form.get(`quickgrade_comments_${s.userid}`);
      const changed = grade !== s.grade || (comments !== undefined && comments !== s.comments);
      return changed ? [{ s, grade, comments }] : [];
    });
    for (const { s } of changes) if (s.modified !== '' && s.modified > (Number(form.get(`grademodified_${s.userid}`)) || 0)) return alert('danger', RECORD_MODIFIED);
    for (const { s, grade, comments } of changes) {
      if (state.ignore.has(s.userid)) continue;
      s.grade = grade;
      if (comments !== undefined) s.comments = comments;
      s.modified = clock++;
      if (phpTrue(form.get('sendstudentnotifications'))) state.notifications.push({ cmid: a.cmid, userid: s.userid, via: 'quickgrade' });
    }
    return alert('success', SAVED);
  }

  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const raw = Buffer.concat(chunks);
    const url = new URL(req.url!, 'http://moodle');
    const multipart = /^multipart\/form-data/.test(req.headers['content-type'] ?? '');
    let fields: [string, string][] = [];
    let upload: File | undefined;
    if (req.method === 'POST' && multipart) {
      const data = await new Response(raw, { headers: { 'content-type': req.headers['content-type']! } }).formData();
      for (const [name, value] of data) {
        if (typeof value === 'string') fields.push([name, value]);
        else {
          fields.push([name, value.name]);
          upload = value;
        }
      }
    } else if (req.method === 'POST') fields = [...new URLSearchParams(raw.toString())];
    state.requests.push({ method: req.method!, path: url.pathname + url.search, fields });
    // PHP's $_POST: the last of a repeated field wins.
    const form = new Map(fields);

    const redirect = (to: string) => res.writeHead(303, { location: to }).end();
    const send = (data: string, type = 'text/html; charset=utf-8') => res.writeHead(200, { 'content-type': type }).end(data);
    const session = login.gate(req, res, url, form);
    if (!session) return;
    if (url.pathname === '/my/') return send(page('לוח', '<h1>לוח מחוונים</h1>'));
    if (url.pathname === '/mod/assign/index.php') {
      const course = Number(url.searchParams.get('id'));
      const list = state.assignments.filter((a) => a.course === course);
      const rows = list.map(
        (a, i) =>
          `<tr class=""><td class="cell c0">${i === 0 || list[i - 1].section !== a.section ? a.section : ''}</td><td class="cell c1"><a href="${base}/mod/assign/view.php?id=${a.cmid}">${a.name}</a></td><td class="cell c2"></td><td class="cell c3">${a.students.length}</td><td class="cell c4 lastcol"></td></tr>`,
      );
      return send(page('מטלות', `<table class="generaltable"><thead><tr><th>יחידת־הוראה</th><th>מטלות</th></tr></thead><tbody>${rows.join('\n')}</tbody></table>`));
    }
    if (url.pathname === '/repository/repository_ajax.php' && req.method === 'POST') {
      const json = (data: object) => send(JSON.stringify(data), 'application/json');
      if (url.search !== '?action=upload' || form.get('sesskey') !== session.sesskey || form.get('repo_id') !== UPLOAD_REPO || !upload) return json({ error: 'בקשה לא תקינה' });
      const area = drafts.get(form.get('itemid') ?? '');
      if (!area) return json({ error: 'אזור טיוטה לא קיים' });
      let name = form.get('title') || upload.name;
      if (area.has(name) && form.get('overwrite') !== '1') name = name.replace(/(\.[^.]*)?$/, ' (1)$1');
      area.set(name, Buffer.from(await upload.arrayBuffer()));
      return json({ url: `${base}/draftfile.php/5/user/draft/${form.get('itemid')}/${encodeURIComponent(name)}`, id: Number(form.get('itemid')), file: name });
    }
    if (url.pathname !== '/mod/assign/view.php') return res.writeHead(404).end();

    if (req.method === 'POST') {
      const a = find(Number(form.get('id')));
      if (!a || form.get('sesskey') !== session.sesskey) return send(page('שגיאה', alert('danger', 'sesskey')));
      if (form.get('action') === 'quickgrade') return send(page('מתן ציון מהיר', `<h4>מתן ציון מהיר</h4>${quickgrade(a, form)}`));
      if (form.get('action') === 'submitgrade') {
        const s = a.students.find((x) => x.userid === Number(form.get('userid')));
        if (!s || !form.has(`_qf__mod_assign_grade_form_${s.userid}`)) return send(gradeForm(a, s ?? a.students[0], session.sesskey));
        if (!form.has('savegrade')) return redirect(`/mod/assign/view.php?id=${a.cmid}&action=grading`);
        if (!state.ignore.has(s.userid)) {
          const grade = form.get('grade') ?? '';
          s.grade = grade.trim() === '' ? null : Number(grade);
          s.comments = form.get('assignfeedbackcomments_editor[text]') ?? s.comments;
          s.files = new Map(drafts.get(form.get(`files_${s.userid}_filemanager`) ?? '') ?? s.files);
          s.modified = clock++;
          if (phpTrue(form.get('sendstudentnotifications'))) state.notifications.push({ cmid: a.cmid, userid: s.userid, via: 'gradeform' });
        }
        return redirect(`/mod/assign/view.php?id=${a.cmid}&action=savegradingresult`);
      }
      return send(page('שגיאה', alert('danger', 'פעולה לא מוכרת')));
    }

    const a = find(Number(url.searchParams.get('id')));
    if (!a) return res.writeHead(404).end();
    const action = url.searchParams.get('action');
    if (action === 'grading') return send(gradingPage(a, Number(url.searchParams.get('page') ?? 0), session.sesskey));
    if (action === 'grade') {
      const s = a.students.find((x) => x.userid === Number(url.searchParams.get('userid')));
      return s ? send(gradeForm(a, s, session.sesskey)) : send(page('שגיאה', alert('danger', 'אין משתמש')));
    }
    if (action === 'savegradingresult') return send(page('ציון', `<h4>ציון</h4>${alert('success', 'השינויים של הציון נשמרו')}`));
    return send(page(a.name, `<h2>${a.name}</h2>`));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return { state, url: base, session: login.session, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

export type FakeMoodle = Awaited<ReturnType<typeof startFakeMoodle>>;
