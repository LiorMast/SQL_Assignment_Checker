// The fact checklist in the document view's comments pane: each fact of the exercise's fact sheet, as the AI review
// found it in this submission. A missing or wrong fact opens where it is on the pages.
import type { FactCheck } from '../../shared/doc';
import { el, num } from '../dom';

const PARTS: [FactCheck['part'], string][] = [
  ['erd', 'תרשים ERD'],
  ['nf', 'טבלאות בנרמול 3'],
  ['ddl', 'DDL'],
];
const STATUS: Record<FactCheck['status'], { mark: string; label: string }> = {
  missing: { mark: '✗', label: 'חסר' },
  wrong: { mark: '!', label: 'שגוי' },
  unclear: { mark: '?', label: 'לא ברור' },
  done: { mark: '✓', label: 'בוצע' },
};
/** Missing and wrong facts first. */
const ORDER: FactCheck['status'][] = ['missing', 'wrong', 'unclear', 'done'];
const OPEN_KEY = 'grader.doc.facts.open';

export interface FactsPanel {
  element: HTMLElement;
  /** Shows the submission's checklist; none (no sheet or no review) hides the panel. */
  render(facts: FactCheck[] | undefined): void;
}

export function createFactsPanel(opts: { reveal(fact: FactCheck): void }): FactsPanel {
  const element = el('details', { class: 'facts', hidden: true });
  element.open = localStorage.getItem(OPEN_KEY) === '1';
  element.addEventListener('toggle', () => localStorage.setItem(OPEN_KEY, element.open ? '1' : '0'));

  const row = (f: FactCheck) => {
    const s = STATUS[f.status];
    const body = [
      el('span', { class: `fact-mark ${f.status}`, 'aria-label': s.label, title: s.label }, s.mark),
      el('span', { class: 'fact-text' }, el('span', { dir: 'auto' }, f.text), f.note ? el('span', { class: 'fact-note', dir: 'auto' }, f.note) : null),
    ];
    // A fact that is done needs no visit.
    return el(
      'li',
      {},
      f.status === 'done'
        ? el('div', { class: 'fact-row' }, ...body)
        : el('button', { class: 'fact-row', type: 'button', 'data-k': `fact-${f.id}`, onclick: () => opts.reveal(f) }, ...body),
    );
  };

  return {
    element,
    render(facts) {
      element.hidden = !facts?.length;
      if (!facts?.length) return element.replaceChildren();
      const count = (status: FactCheck['status']) => facts.filter((f) => f.status === status).length;
      element.replaceChildren(
        el(
          'summary',
          { class: 'facts-head' },
          el('h3', {}, 'רשימת עובדות'),
          ...ORDER.filter((st) => count(st)).map((st) => el('span', { class: `fact-count ${st}`, title: STATUS[st].label }, STATUS[st].mark, ' ', num(count(st)))),
        ),
        ...PARTS.filter(([part]) => facts.some((f) => f.part === part)).map(([part, title]) =>
          el(
            'section',
            {},
            el('h4', { class: 'bank-group-title' }, title),
            el(
              'ul',
              { class: 'fact-rows' },
              facts
                .filter((f) => f.part === part)
                .sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status))
                .map(row),
            ),
          ),
        ),
      );
    },
  };
}
