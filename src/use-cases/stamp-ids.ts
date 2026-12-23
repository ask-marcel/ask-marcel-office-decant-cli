import { withFields } from '../domain/front-matter.ts';
import type { FrontMatterField } from '../domain/front-matter.ts';
import type { ReportEntry } from '../domain/report.ts';
import type { Files } from './ports/files.ts';

// One note on disk and the ids it gets, with the name the report gives its item.
export type IdsOwed = { readonly label: string; readonly path: string; readonly fields: ReadonlyArray<FrontMatterField> };

// The ids a note written before ask-marcel-office-sync kept them gets one time, from the record of its item, with no
// read at the source: a note that already has them, or whose stamp ask-marcel-office-sync cannot read, stays as it is.
// A note that will not write is named, and the source tries again on its next run.
export const stampIds = async (files: Pick<Files, 'readText' | 'writeText'>, owed: ReadonlyArray<IdsOwed>): Promise<ReadonlyArray<ReportEntry>> => {
  const failed: ReportEntry[] = [];
  for (const note of owed) {
    const text = await files.readText(note.path);
    const stamped = text.ok ? withFields(text.value, note.fields) : undefined;
    if (stamped === undefined) continue;
    const written = await files.writeText(note.path, stamped);
    if (!written.ok) failed.push({ path: note.label, reason: `its note did not get its ids: ${written.error.message}` });
  }
  return failed;
};
