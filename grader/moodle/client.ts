/**
 * Read-only access to Moodle's teacher pages over plain HTTP. The client makes GET requests and one POST, the login
 * form's, and follows redirects only on the Moodle site: no code path can submit a Moodle form that changes anything
 * or notifies a student.
 */

/** The Moodle site; tests point GRADER_MOODLE_URL at a fake. */
const MOODLE_URL = process.env.GRADER_MOODLE_URL || 'https://moodle.ruppin.ac.il';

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

export class MoodleClient {
  private readonly base: URL;
  private readonly cookies = new Map<string, string>();

  constructor(base = MOODLE_URL) {
    this.base = new URL(base);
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

  /** GET, or POST of `form` (login only); redirects become GETs, as Moodle's 303s mean. */
  private async request(target: string, form?: URLSearchParams): Promise<Page> {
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
