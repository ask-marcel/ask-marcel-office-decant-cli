import { extensionOf } from './conversion-plan.ts';
import { withoutFrontMatter } from './front-matter.ts';
import type { RetryLedger } from './retry-policy.ts';
import { givenUp } from './retry-policy.ts';
import { isTextKind } from './utf8-bytes.ts';

// Version 0.3.0 read every text as UTF-8. A table or a page in Windows-1252 has a replacement character in the place
// of each accent, one in UTF-16 has zeros between its letters, and any other text was refused.
const READ_ANYWAY: ReadonlySet<string | undefined> = new Set(['csv', 'htm', 'html']);

export const isWrong = (text: string): boolean => text.includes('\uFFFD') || text.includes('\0');

// Whether the note of this file shows that the file was read so.
export const hasWrongLetters = (file: string, note: string): boolean => READ_ANYWAY.has(extensionOf(file)) && isWrong(withoutFrontMatter(note));

const NOT_A_TEXT = ' is not a convertible Office/text format';

// Before every day a run can have, so the next run asks.
const LONG_AGO = '1970-01-01';

// The texts that were refused in three runs get one more try. One that is refused again keeps no day, so it waits for a
// change as any other file that cannot be converted.
export const textsAskedAgain = (retry: RetryLedger): RetryLedger =>
  Object.fromEntries(
    Object.entries(retry).map(([id, entry]) => {
      const again = givenUp(entry) && isTextKind(entry.item.name) && entry.reason.includes(NOT_A_TEXT);
      return [id, again ? { ...entry, asked: LONG_AGO } : entry] as const;
    })
  );
