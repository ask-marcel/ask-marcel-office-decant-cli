import { isChangedHead, partsOfCard } from './card-head.ts';
import { withoutFrontMatter } from './front-matter.ts';
import { explained } from './person-lines.ts';
import { withPlanDays } from './plan-days.ts';
import { withPlanPeople } from './plan-people.ts';

// How a note takes the place of an old one in a repair. `text` is what is written. `keepsOld` says that the old note holds
// something that the repair does not explain, so it can be of a person: a copy of the old note is kept first.
export type Rewritten = { readonly text: string; readonly keepsOld: boolean };

const FENCE = '---';

// The lines between the two fences that open a note.
const stampOf = (note: string): ReadonlyArray<string> => {
  const lines = note.split('\n').map((line) => line.trimEnd());
  return lines[0] === FENCE ? lines.slice(1, Math.max(1, lines.indexOf(FENCE, 1))) : [];
};

const unquoted = (value: string): string => (value.startsWith('"') ? value.slice(1, -1).replaceAll(/\\(.)/g, '$1') : value);

const saidIn = (stamp: ReadonlyArray<string>, key: string): string | undefined => {
  const line = stamp.find((one) => one.startsWith(`${key}: `));
  return line === undefined ? undefined : unquoted(line.slice(`${key}: `.length));
};

export const isOfCard = (note: string): boolean => ['attachment_of', 'linked_from'].some((key) => note.startsWith(`---\n${key}: `));

const bodyOf = (note: string): string => (isOfCard(note) ? partsOfCard(note).text : withoutFrontMatter(note));

const hasOtherHead = (held: string, next: string, reasons: ReadonlyArray<string>): boolean => {
  if (!isOfCard(held)) return false;
  const stamp = stampOf(held);
  const names = { name: saidIn(stamp, 'filename') ?? saidIn(stamp, 'title') ?? '', sender: saidIn(stamp, 'sender'), original: saidIn(stamp, 'original') };
  return isChangedHead(partsOfCard(held).head, names, next, reasons);
};

// What a card says of the file it stands for.
const CARD_LINE = /^(?:attachment_of|message_id|filename|sender|received|bytes|original|linked_from|title|url|in_message|last_modified|modified_by): /;

// What the converter says in its own note.
const CONVERTER_LINE = /^(?:source|site|library|path|item_id|drive_id|last_modified|modified_by|synced_at|pdf|image|original|zip_entry): /;

// The converter writes its own note over a card, and the new card comes over that one. There the names of the card are
// not to compare.
export const isCardOver = (held: string, next: string): boolean => isOfCard(held) && !isOfCard(next);

// What a mail or a day of a chat says of its messages, which another one of them changes.
const COUNT_LINE = /^(?:message_count|messages): (\d+)$/;
const OF_MESSAGES = /^(?:message_count|messages|last_message): /;

const messagesIn = (stamp: ReadonlyArray<string>): number => Number(stamp.flatMap((line) => COUNT_LINE.exec(line)?.[1] ?? [])[0] ?? 0);

// Whether a line of the stamp is not one that this tool writes there now: a property that somebody gave the note, a
// value that is another one, a comment.
const hasOtherStamp = (held: string, next: string): boolean => {
  if (isCardOver(held, next)) return stampOf(held).some((line) => !CARD_LINE.test(line));
  // A run that was killed between the two leaves the note of the converter.
  if (isOfCard(next) && !isOfCard(held)) return stampOf(held).some((line) => !CONVERTER_LINE.test(line));
  const [old, now] = [stampOf(held), stampOf(next)];
  const hasMore = messagesIn(now) > messagesIn(old);
  return old.some((line) => !now.includes(line) && !line.startsWith('synced_at: ') && !(hasMore && OF_MESSAGES.test(line)));
};

const NOBODY: ReadonlyMap<string, string> = new Map();

// Lines that somebody wrote below the text go below the new one too. They do so only when the stamps agree, so that both
// are of one version of the file: else the old text can have other last lines. `reasons` are those that version 0.3.0 gave
// for a file that it left out, and `people` the names of those whom a card showed by an id.
export const rewritten = (old: string, next: string, reasons: ReadonlyArray<string> = [], people: ReadonlyMap<string, string> = NOBODY): Rewritten => {
  const held = withPlanDays(withPlanPeople(old, people), next);
  const isOther = hasOtherStamp(held, next);
  const { isWhole, end } = explained(bodyOf(held), bodyOf(next), reasons);
  return { text: isOther || end === '' ? next : `${next.trimEnd()}\n\n${end}\n`, keepsOld: isOther || !isWhole || hasOtherHead(held, next, reasons) };
};
