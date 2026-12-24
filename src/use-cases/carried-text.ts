import { extensionOf } from '../domain/conversion-plan.ts';
import { UNOPENED_ZIP_NOTE } from '../domain/kb-document.ts';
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
// are those of a zip in a library, and the note says what it leaves out. The zip is beside its note, so one that does
// not open has a note that says so.
export const carriedZipText = async (reader: Pick<CarriedReader, 'localArchive'>, path: string): Promise<string> => {
  const entries = await reader.localArchive(path);
  return entries.ok ? unwrapSafelinks(renderZipText(entries.value, entries.value.totalEntries)) : UNOPENED_ZIP_NOTE;
};

// The text for the note of a file that a saved mail carried.
export const carriedText = async (reader: CarriedReader, path: string): Promise<Result<string, Refusal>> => {
  if (extensionOf(path) === 'zip') return ok(await carriedZipText(reader, path));
  const text = await reader.localMarkdown(path);
  return text.ok ? ok(readOrSaid(text.value, { name: path, isBeside: true })) : text;
};
