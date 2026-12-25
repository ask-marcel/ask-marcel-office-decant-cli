import { extensionOf } from '../domain/conversion-plan.ts';
import { isCalendar, renderCalendar } from '../domain/icalendar.ts';
import { UNOPENED_ZIP_NOTE, isUnopenedZip, zipUnreadNote } from '../domain/kb-document.ts';
import { readOrSaid } from '../domain/nothing-read.ts';
import { ok } from '../domain/result.ts';
import type { Result } from '../domain/result.ts';
import { unwrapSafelinks } from '../domain/safelink.ts';
import { renderZipText } from '../domain/zip-manifest.ts';
import type { ArchiveEntries } from './ports/drive-reader.ts';

type Refusal = { readonly kind: string; readonly message: string };

export type CarriedReader = {
  readonly localMarkdown: (path: string) => Promise<Result<string, Refusal>>;
  readonly localArchive: (path: string) => Promise<Result<ArchiveEntries, Refusal>>;
};

// A zip that a saved mail carried is not unpacked, so its note holds what was read out of each file in it. The limits
// are those of a zip in a library, and the note says what it leaves out. One that does not open is
// told as such, and any other refusal, a time limit for example, says nothing about the zip.
export const carriedZipText = async (reader: Pick<CarriedReader, 'localArchive'>, path: string): Promise<Result<string, Refusal>> => {
  const entries = await reader.localArchive(path);
  if (entries.ok) return ok(unwrapSafelinks(renderZipText(entries.value, entries.value.totalEntries)));
  return isUnopenedZip(entries.error.message) ? ok(UNOPENED_ZIP_NOTE) : entries;
};

// The text for the note of a file that a saved mail carried. An invitation is read as one on any mail is; `mail` is the
// text of the saved mail, so the note does not say it twice.
export const carriedText = async (reader: CarriedReader, path: string, mail: string): Promise<Result<string, Refusal>> => {
  if (extensionOf(path) === 'zip') {
    const zip = await carriedZipText(reader, path);
    return zip.ok ? zip : ok(zipUnreadNote(zip.error.message));
  }
  const text = await reader.localMarkdown(path);
  if (!text.ok) return text;
  const read = extensionOf(path) === 'ics' && isCalendar(text.value) ? renderCalendar(text.value, mail) : text.value;
  return ok(readOrSaid(read, { name: path, where: 'beside' }));
};
