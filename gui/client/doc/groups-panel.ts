// The document view's groups pane: every group in the grades tab's search, filter and sort (shared with the list),
// to open another submission without leaving the pages. Built once and kept across redraws, so its search box keeps
// its text and focus; render() redraws the rows.
import { el, plural } from '../dom';
import type { GroupFilter } from '../grades/group-filter';
import { checkButton, gradeNum, groupTags } from '../grades/group-tags';
import type { GradesModel } from '../grades/model';

export interface GroupsPanelOptions {
  model: GradesModel;
  filter: GroupFilter;
  /** The group shown. */
  current(): string | undefined;
  open(name: string): void;
  setChecked(name: string, on: boolean): void;
}

export interface GroupsPanel {
  element: HTMLElement;
  render(): void;
  /** Scrolls the shown group's row into view (when the pane opens). */
  reveal(): void;
}

export function createGroupsPanel(opts: GroupsPanelOptions): GroupsPanel {
  const count = el('p', { class: 'count', 'data-k': 'groups-count', 'aria-live': 'polite' });
  const list = el('ul', { class: 'groups-rows' });
  const element = el('section', { class: 'groups-pane', 'aria-label': 'ההגשות' }, opts.filter.courseTabs(), opts.filter.controls({ ids: false }), count, list);
  /** The group the rows last showed as current: scrolled into view when it changes. */
  let shown: string | undefined;

  function render(): void {
    const groups = opts.filter.visible();
    const total = opts.filter.inCourse().length;
    count.textContent = groups.length === total ? plural(total, 'קבוצה אחת', 'קבוצות') : `מוצגות ${groups.length} מתוך ${total} קבוצות`;
    const current = opts.current();
    list.replaceChildren(
      ...groups.map((g) =>
        el(
          'li',
          { class: `groups-row ${g.checked ? 'checked' : ''}`, 'data-k': `groups-${g.name}`, 'aria-current': g.name === current ? 'true' : null },
          checkButton(g, (on) => opts.setChecked(g.name, on)),
          el(
            'button',
            { class: 'groups-open', type: 'button', 'data-k': 'groups-open', onclick: () => opts.open(g.name) },
            el('span', { class: 'name' }, el('span', { dir: 'auto' }, g.name), groupTags(g)),
            g.students.length ? el('span', { class: 'ids num' }, g.students.join(' · ')) : null,
          ),
          gradeNum(g),
        ),
      ),
    );
    if (!groups.length) list.append(el('li', { class: 'empty' }, 'אין קבוצות שמתאימות לחיפוש.'));
    if (current !== shown) {
      shown = current;
      reveal();
    }
  }
  const reveal = () => list.querySelector('[aria-current=true]')?.scrollIntoView({ block: 'nearest' });

  return { element, render, reveal };
}
