/** Small readers for Moodle's HTML: enough for the pages the fetch and the publisher read. */

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/** HTML entities decoded. */
export function decode(s: string): string {
  return s.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (entity, name: string) =>
    name[0] !== '#' ? (ENTITIES[name.toLowerCase()] ?? entity) : String.fromCodePoint(name[1].toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1))),
  );
}

/** The text of an HTML fragment: tags dropped, entities decoded, white space collapsed. */
export function text(html: string): string {
  return decode(html.replace(/<[^>]*>/g, ''))
    .replace(/\s+/g, ' ')
    .trim();
}

/** A start tag's attributes by lower-case name, values decoded; one without a value maps to ''. The first of a repeated name wins. */
export function attrs(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  const inner = tag.replace(/^<[^\s>/]+/, '').replace(/\/?>$/, '');
  for (const m of inner.matchAll(/([^\s=/>"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+)))?/g)) {
    out[m[1].toLowerCase()] ??= decode(m[2] ?? m[3] ?? m[4] ?? '');
  }
  return out;
}

/** The attributes of every `<name …>` start tag in the fragment, in order. */
export function tags(html: string, name: string): Record<string, string>[] {
  return [...html.matchAll(new RegExp(`<${name}\\b[^>]*>`, 'gi'))].map((m) => attrs(m[0]));
}

const SKIPPED_INPUTS = new Set(['submit', 'button', 'image', 'reset', 'file']);

/**
 * The name/value pairs a browser would submit for a form, in order: enabled fields only, checkboxes and radios only
 * when checked, a select's selected options (else its first), a textarea's decoded text. Buttons are left out.
 */
export function formFields(form: string): [string, string][] {
  const out: [string, string][] = [];
  const lower = form.toLowerCase();
  const re = /<(input|select|textarea)\b[^>]*>/gi;
  for (let m = re.exec(form); m; m = re.exec(form)) {
    const kind = m[1].toLowerCase();
    let body = '';
    if (kind !== 'input') {
      const end = lower.indexOf(`</${kind}>`, re.lastIndex);
      body = form.slice(re.lastIndex, end < 0 ? undefined : end);
      if (end >= 0) re.lastIndex = end;
    }
    const a = attrs(m[0]);
    if (!a.name || 'disabled' in a) continue;
    if (kind === 'textarea') out.push([a.name, decode(body.replace(/^\r?\n/, ''))]);
    else if (kind === 'select') {
      const options = tags(body, 'option');
      const selected = options.filter((o) => 'selected' in o);
      for (const o of selected.length || 'multiple' in a ? selected : options.slice(0, 1)) out.push([a.name, o.value ?? '']);
    } else {
      const type = (a.type ?? 'text').toLowerCase();
      if (SKIPPED_INPUTS.has(type) || ((type === 'checkbox' || type === 'radio') && !('checked' in a))) continue;
      out.push([a.name, a.value ?? (type === 'checkbox' || type === 'radio' ? 'on' : '')]);
    }
  }
  return out;
}

/** The first `<form …>…</form>` whose start tag's attributes pass `test`. */
export function findForm(html: string, test: (a: Record<string, string>) => boolean): string | undefined {
  for (const m of html.matchAll(/<form\b[^>]*>/gi)) {
    if (!test(attrs(m[0]))) continue;
    const end = html.indexOf('</form>', m.index);
    return html.slice(m.index, end < 0 ? undefined : end + '</form>'.length);
  }
  return undefined;
}
