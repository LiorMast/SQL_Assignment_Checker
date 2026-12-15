import { expect, test } from '@playwright/test';
import { attrs, findForm, formFields, text } from './html';

test.describe('Moodle HTML readers', () => {
  test('attrs reads attributes across new lines, decodes values, and keeps the first of a repeated name', () => {
    expect(attrs(`<input type="hidden"\n      name="grademodified_214"\n      value="a&amp;b" data-x='1' checked name="other">`)).toEqual({
      type: 'hidden',
      name: 'grademodified_214',
      value: 'a&b',
      'data-x': '1',
      checked: '',
    });
  });

  test('text drops tags, decodes entities and collapses white space', () => {
    expect(text('<b>שינויי&nbsp;הציון</b>\n  נשמרו &#1488;')).toBe('שינויי הציון נשמרו א');
  });

  test('formFields sends what a browser sends: no disabled fields, buttons or unchecked boxes', () => {
    // The quick-grading footer: a disabled hidden 0 next to a checked box. A browser sends only the box.
    const form = `<form>
      <input type="hidden" name="sendstudentnotifications" value="0" disabled>
      <input type="checkbox" name="sendstudentnotifications" checked="checked">
      <input type="checkbox" name="unchecked" value="1">
      <input type="submit" name="savegrade" value="שמירה">
      <input type="text" name="grade" value="85.00">
      <input name="plain">
    </form>`;
    expect(formFields(form)).toEqual([
      ['sendstudentnotifications', 'on'],
      ['grade', '85.00'],
      ['plain', ''],
    ]);
  });

  test("formFields takes a select's selected option, else its first, and a textarea's decoded text", () => {
    const form = `<form>
      <select name="sendstudentnotifications"><option value="0">לא</option><option value="1" selected>כן</option></select>
      <select name="first"><option value="a">a</option><option value="b">b</option></select>
      <textarea name="assignfeedbackcomments_editor[text]">
&lt;p&gt;שורה&lt;/p&gt;</textarea>
    </form>`;
    expect(formFields(form)).toEqual([
      ['sendstudentnotifications', '1'],
      ['first', 'a'],
      ['assignfeedbackcomments_editor[text]', '<p>שורה</p>'],
    ]);
  });

  test('findForm finds the form whose attributes match, up to its end', () => {
    const html = `<form class="other"><input name="a"></form><form class="gradeform mform" id="f"><input name="b"></form>`;
    expect(findForm(html, (a) => /\bgradeform\b/.test(a.class ?? ''))).toBe('<form class="gradeform mform" id="f"><input name="b"></form>');
    expect(findForm(html, (a) => a.id === 'none')).toBeUndefined();
  });
});
