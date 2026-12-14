// The document view's settings of an exercise (manual-submissions/<ex>/annotations/settings.json): one size for the
// written comments, on every device and in the export.
import fs from 'node:fs';
import { writeFileAtomic } from '../../grader/files';
import { docSettingsFile } from '../../grader/paths';
import { DEFAULT_DOC_SETTINGS, isTextSize, type DocSettings } from '../shared/doc';

/** The settings; the defaults when there is no file, or for a value that is not valid. */
export function loadDocSettings(ex: string): DocSettings {
  const file = docSettingsFile(ex);
  let data: Partial<DocSettings> = {};
  try {
    if (fs.existsSync(file)) data = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<DocSettings>;
  } catch {
    // A damaged file: the defaults, until the next change writes it again.
  }
  return { textSize: isTextSize(data?.textSize) ? data.textSize : DEFAULT_DOC_SETTINGS.textSize };
}

export function saveDocSettings(ex: string, settings: DocSettings): void {
  writeFileAtomic(docSettingsFile(ex), `${JSON.stringify(settings, null, 2)}\n`);
}
