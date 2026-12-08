/** The settings page: what the grader needs on this machine (claude, SQL Server, sqlglot, the worksheets), the LAN addresses (with the WSL steps) and the self-test. */
import { api } from '../api';
import { el, setBusy, toast } from '../dom';

interface Settings {
  claude: string | null;
  sql: { ok: boolean; problem?: string };
  sqlglot: boolean;
  worksheets: { exercise: string; files: string[] }[];
  urls: string[];
  wslNat: boolean;
  port: number;
}

const yes = (ok: boolean, text: string) => el('li', { class: ok ? 'status ok' : 'status warn' }, `${ok ? '✓' : '✗'} ${text}`);

const section = (name: string, title: string, ...body: Parameters<typeof el>[2][]) => el('section', { class: 'card', 'data-section': name }, el('h2', {}, title), ...body);

export async function settingsPage(main: HTMLElement): Promise<void> {
  document.title = 'הגדרות · לוח בקרה';
  const s = await api<Settings>('GET', '/api/settings');
  const selftest = el('button', { class: 'btn', type: 'button' }, 'בדיקה עצמית');
  selftest.addEventListener('click', async () => {
    setBusy(selftest, true);
    try {
      await api('POST', '/api/jobs', { kind: 'selftest' });
      toast('הבדיקה העצמית התחילה');
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(selftest, false);
    }
  });
  main.append(
    el('h1', {}, 'הגדרות'),
    section(
      'tools',
      'כלים',
      el(
        'ul',
        {},
        yes(!!s.claude, s.claude ? `Claude Code: ${s.claude}` : 'Claude Code: לא נמצא'),
        yes(s.sql.ok, s.sql.ok ? 'SQL Server זמין' : `SQL Server: ${s.sql.problem}`),
        yes(s.sqlglot, s.sqlglot ? 'sqlglot ב-.venv' : 'sqlglot לא נמצא. להריץ npm run setup:py'),
      ),
    ),
    section(
      'worksheets',
      'גיליונות מודל',
      el(
        'ul',
        {},
        s.worksheets.map((w) => yes(w.files.length > 0, `${w.exercise}: ${w.files.length ? w.files.join(', ') : 'לא נמצאו קובצי CSV ב-exercises/' + w.exercise + '/moodle'}`)),
      ),
    ),
    section(
      'network',
      'כתובות ברשת',
      s.urls.length
        ? el('ul', {}, s.urls.map((u) => el('li', {}, el('code', {}, u))))
        : el(
            'p',
            { class: 'placeholder' },
            'השרת פועל במחשב הזה בלבד. לגישה ממכשירים אחרים ברשת: ',
            el('code', {}, 'npm run gui -- --lan'),
            ' (אין בממשק סיסמה: כל מי שברשת יוכל לראות את נתוני הסטודנטים ולערוך ציונים).',
          ),
      s.wslNat &&
        el(
          'div',
          { class: 'note', 'data-wsl': '' },
          el('p', {}, 'WSL2 במצב NAT: מכשירים אחרים ברשת עדיין לא מגיעים לשרת. פעם אחת, ב-Windows:'),
          el(
            'ol',
            {},
            el('li', {}, 'ב-', el('code', {}, '%UserProfile%\\.wslconfig'), ' להוסיף ', el('code', {}, '[wsl2]'), ' ו-', el('code', {}, 'networkingMode=mirrored')),
            el('li', {}, 'להריץ ', el('code', {}, 'wsl --shutdown'), ', לפתוח שוב את WSL ולהפעיל מחדש את ', el('code', {}, 'npm run gui')),
            el('li', {}, 'לפתוח את הפורט בחומת האש, ב-PowerShell כמנהל: ', el('code', {}, `New-NetFirewallRule -DisplayName "SQL Checker GUI" -Direction Inbound -Protocol TCP -LocalPort ${s.port} -Action Allow`)),
          ),
        ),
    ),
    section('selftest', 'בדיקה עצמית', el('p', { class: 'sub' }, 'מריצה את הבדיקות העצמיות של הבודק. זה לוקח כמה דקות.'), selftest),
  );
}
