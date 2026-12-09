// The grades tab's search, filter and sort: one state shared by the list and the document view's groups pane, so
// both show the same groups and prev/next follow them. Each place gets its own bar of controls; changing one bar
// updates the others.
import { el } from '../dom';
import type { GradesModel, GroupView } from './model';

export type Filter = 'all' | 'deduct' | 'review' | 'ai' | 'edited' | 'unchecked' | 'checked';
export type Sort = 'group' | 'asc' | 'desc';

export interface FilterState {
  query: string;
  sort: Sort;
  filter: Filter;
}

const FILTERS: { key: Filter; label: string }[] = [
  { key: 'all', label: 'הכול' },
  { key: 'deduct', label: 'עם הורדות' },
  { key: 'review', label: 'לבדיקה ידנית' },
  { key: 'ai', label: 'הצעות AI' },
  { key: 'edited', label: 'נערכו' },
  { key: 'unchecked', label: 'לא נבדקו' },
  { key: 'checked', label: 'נבדקו' },
];

const SORTS: { key: Sort; label: string }[] = [
  { key: 'group', label: 'מיון: קבוצה' },
  { key: 'asc', label: 'מיון: ציון מהנמוך לגבוה' },
  { key: 'desc', label: 'מיון: ציון מהגבוה לנמוך' },
];

export interface GroupFilter {
  readonly state: Readonly<FilterState>;
  /** The groups that pass the search and the filter, in the sort order. */
  visible(): GroupView[];
  /** Changes the state: every bar shows it, then `onChange` runs. */
  set(change: Partial<FilterState>): void;
  /**
   * A new bar of controls (search, sort, filter chips). `ids`: the list's bar, with the ids the page and its tests
   * use (#search, #sort, #filters); other bars use data-k only.
   */
  controls(opts: { ids: boolean }): HTMLElement;
}

export function createGroupFilter(model: GradesModel, onChange: () => void): GroupFilter {
  const state: FilterState = { query: '', sort: 'group', filter: 'all' };
  /** Each bar's way to show the current state. */
  const bars: (() => void)[] = [];

  function visible(): GroupView[] {
    const query = state.query.trim().toLowerCase();
    const commentNo = /^#\s*(\d+)$/.exec(query)?.[1];
    const groups = model.view.groups.filter((g) => {
      if (state.filter === 'deduct' && !g.deducted) return false;
      if (state.filter === 'review' && !g.needsReview) return false;
      if (state.filter === 'ai' && !g.aiPending) return false;
      if (state.filter === 'edited' && !g.edited) return false;
      if (state.filter === 'checked' && !g.checked) return false;
      if (state.filter === 'unchecked' && g.checked) return false;
      if (!query) return true;
      if (commentNo) return g.r.flags.some((f) => f.no === Number(commentNo));
      return g.haystack.includes(query);
    });
    const byName = (a: GroupView, b: GroupView) => a.name.localeCompare(b.name, 'he', { numeric: true });
    if (state.sort === 'group') return groups.sort(byName);
    // Ungraded groups come first when looking for low grades, last otherwise.
    const sign = state.sort === 'asc' ? 1 : -1;
    return groups.sort((a, b) => sign * ((a.grade ?? -1) - (b.grade ?? -1)) || byName(a, b));
  }

  function set(change: Partial<FilterState>): void {
    Object.assign(state, change);
    bars.forEach((show) => show());
    onChange();
  }

  function controls({ ids }: { ids: boolean }): HTMLElement {
    const search = el('input', { type: 'search', id: ids ? 'search' : null, 'data-k': 'filter-search', placeholder: 'חיפוש: קבוצה, ת״ז, טקסט, או #43 למספר הערה', 'aria-label': 'חיפוש', autocomplete: 'off' });
    const sortSelect = el('select', { id: ids ? 'sort' : null, 'data-k': 'filter-sort', 'aria-label': 'מיון' }, SORTS.map((s) => el('option', { value: s.key }, s.label)));
    const chips = el(
      'div',
      { class: 'chips', id: ids ? 'filters' : null, role: 'group', 'aria-label': 'סינון' },
      FILTERS.map((f) => el('button', { class: 'chip', type: 'button', 'data-filter': f.key }, f.label)),
    );
    const show = () => {
      // Not while typing in it: the caret would jump.
      if (search.value !== state.query) search.value = state.query;
      sortSelect.value = state.sort;
      for (const chip of chips.querySelectorAll<HTMLElement>('[data-filter]')) chip.setAttribute('aria-pressed', String(chip.dataset.filter === state.filter));
    };
    search.addEventListener('input', () => set({ query: search.value }));
    sortSelect.addEventListener('change', () => set({ sort: sortSelect.value as Sort }));
    chips.addEventListener('click', (event) => {
      const chip = (event.target as Element).closest<HTMLElement>('[data-filter]');
      if (chip) set({ filter: chip.dataset.filter as Filter });
    });
    bars.push(show);
    show();
    return el('div', { class: 'tools' }, search, sortSelect, chips);
  }

  return { state, visible, set, controls };
}
