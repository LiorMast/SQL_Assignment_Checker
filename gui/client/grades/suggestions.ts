// The "הצעות AI" section of a group: the AI's suggested comments, each accepted or rejected by the grader. An accepted
// suggestion becomes a flag of the group (a row of the comments list); a rejected one costs nothing and stays listed here.
import { el, fmt, icon, num } from '../dom';
import type { GradesModel, GroupView } from './model';

type Row = GroupView['suggestions'][number];

const STATUS_TAG = { accepted: 'אושרה', rejected: 'נדחתה', pending: '' } as const;

/**
 * The section for `g`; null when the AI suggested nothing. `changed` gets what the model's op returned
 * (true: something changed) and the group's name.
 */
export function suggestionsSection(g: GroupView, ops: GradesModel['ops'], changed: (didChange: boolean, name: string) => void): HTMLElement | null {
  if (!g.suggestions.length) return null;
  const act = (run: () => boolean) => () => changed(run(), g.name);
  const button = (k: string, label: string, run: () => boolean, cls = '') =>
    el('button', { class: `btn small ${cls}`.trim(), type: 'button', 'data-k': k, onclick: act(run) }, label);

  const row = (s: Row): HTMLElement =>
    el(
      'li',
      { class: `suggestion ${s.status}`, 'data-k': `sug-${s.no}`, 'data-status': s.status },
      num(s.no, 'no'),
      el(
        'div',
        { class: 'text' },
        el('span', { class: 'ctext-plain' }, s.text),
        STATUS_TAG[s.status] ? el('span', { class: `mark ${s.status}` }, STATUS_TAG[s.status]) : null,
        s.detail ? el('p', { class: 'sug-detail', dir: 'auto' }, s.detail) : null,
        el('p', { class: 'sug-evidence', dir: 'auto' }, s.evidence, s.page !== undefined ? el('span', { class: 'sug-page' }, ` עמ' ${s.page}`) : null),
        el('p', { class: 'sug-reason', dir: 'auto' }, el('b', {}, 'הסיבה: '), s.reason),
      ),
      el('span', { class: 'sug-points num' }, `−${fmt(s.points)}`),
      el(
        'div',
        { class: 'sug-actions' },
        s.status === 'pending'
          ? [button(`sug-accept-${s.no}`, 'אישור', () => ops.acceptSuggestion(g.name, s.no), 'primary'), button(`sug-reject-${s.no}`, 'דחייה', () => ops.rejectSuggestion(g.name, s.no))]
          : button(`sug-undo-${s.no}`, 'ביטול', () => ops.resetSuggestion(g.name, s.no), 'ghost'),
      ),
    );

  const rejected = g.suggestions.filter((s) => s.status === 'rejected');
  return el(
    'section',
    { class: 'suggestions', 'data-k': 'suggestions', 'aria-label': 'הצעות AI' },
    el(
      'div',
      { class: 'sug-head' },
      el('strong', {}, 'הצעות AI'),
      el('span', { class: 'label' }, g.aiPending ? `${g.aiPending} ממתינות להחלטה` : 'כל ההצעות הוכרעו'),
      g.aiPending ? el('button', { class: 'btn small primary', type: 'button', 'data-k': 'sug-accept-all', onclick: act(() => ops.acceptAllSuggestions(g.name)) }, icon('check'), 'אישור הכל') : null,
    ),
    el('ul', { class: 'sug-list' }, g.suggestions.filter((s) => s.status !== 'rejected').map(row)),
    rejected.length ? el('div', { class: 'sug-rejected', 'data-k': 'sug-rejected' }, el('strong', {}, `נדחו (${rejected.length})`), el('ul', { class: 'sug-list' }, rejected.map(row))) : null,
  );
}
