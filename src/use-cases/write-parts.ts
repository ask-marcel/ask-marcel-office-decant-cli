import { kbDocument } from '../domain/kb-document.ts';
import type { DocumentStamp } from '../domain/kb-document.ts';
import { fitSegment, safeSegment } from '../domain/kb-path.ts';
import { besideTheNote, largeSheets } from '../domain/library-hints.ts';
import type { MimeMessage } from '../domain/mime.ts';
import { ok } from '../domain/result.ts';
import type { Result } from '../domain/result.ts';
import type { CarriedPart } from '../domain/saved-mail.ts';
import { carriedText } from './carried-text.ts';
import type { CarriedReader } from './carried-text.ts';
import type { Files, FilesError } from './ports/files.ts';

export type WritePartsDeps = { readonly files: Pick<Files, 'writeBytes' | 'writeText'>; readonly reader: CarriedReader; readonly pathBudget?: number };

// `text` is the text of the mail itself, for its note.
export type WritePartsInput = { readonly mail: MimeMessage; readonly text: string; readonly folder: string; readonly stamp: DocumentStamp };

export type WrittenParts = { readonly paths: ReadonlyArray<string>; readonly carried: ReadonlyArray<CarriedPart>; readonly tooLarge: ReadonlyArray<string> };

const NOT_THERE = { empty: 'it is an empty file', broken: 'it did not come whole in the mail, so it is not here' } as const;

const whyUnread = (kind: string): string => (kind === 'protected' ? 'a password closes it' : 'no text could be read from it');

// Each file a saved email carried, written as it was and read where the library can read it. A kind
// it refuses keeps the file and loses only the text, the same bargain a picture in a document gets.
// `convert-local-file-to-markdown` refuses an image outright: "png is an image, read the file
// directly with a vision-capable model". So a picture is kept and shown, for such a reader to open.
export const writeParts = async (deps: WritePartsDeps, { mail, text: said, folder, stamp }: WritePartsInput): Promise<Result<WrittenParts, FilesError>> => {
  const paths: string[] = [];
  const carried: CarriedPart[] = [];
  const tooLarge: string[] = [];
  for (const part of mail.parts) {
    const name = fitSegment(folder, safeSegment(part.name), deps.pathBudget);
    const path = `${folder}/${name}`;
    const wrote = await deps.files.writeBytes(path, part.bytes);
    if (!wrote.ok) return wrote;
    paths.push(path);
    const picture = part.contentType.startsWith('image/');
    const text = await carriedText(deps.reader, path, said);
    if (text.ok) {
      const wroteText = await deps.files.writeText(`${path}.md`, kbDocument({ ...stamp, original: `./${name}` }, besideTheNote(text.value)));
      if (!wroteText.ok) return wroteText;
      tooLarge.push(...largeSheets(text.value).map((sheet) => `${part.name}: ${sheet}`));
      paths.push(`${path}.md`);
    }
    carried.push(text.ok ? { name, opens: `${name}.md`, picture } : { name, opens: name, picture, said: whyUnread(text.error.kind) });
  }
  const missing = (mail.missing ?? []).map(({ name, why }) => ({ name, picture: false, said: NOT_THERE[why] }));
  return ok({ paths, carried: [...carried, ...missing], tooLarge });
};
