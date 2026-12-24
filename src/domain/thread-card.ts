import { linkDestination } from './markdown-link.ts';
import { renderFrontMatter, withoutFrontMatter } from './front-matter.ts';
import { saysNoTextLayer } from './kb-document.ts';
import { fitSegment, holdsIgnoringCase, safeSegment } from './kb-path.ts';
import type { SafeSegment } from './kb-path.ts';
import { dayIn } from './zoned-day.ts';

// What one thread carried, standing beside that thread rather than in the store the file itself
// lives in. The card is small on purpose: the bytes and the text read out of them are held once,
// addressed by content, so a signature logo riding on two hundred threads is two hundred cards of a
// few hundred bytes and one copy of the image. What cannot be shared is exactly what is here, since
// it belongs to the arrival rather than to the file: who sent it, when, and under which message.
export type ThreadCard = {
  readonly threadId: string;
  readonly messageId: string;
  readonly filename: string;
  readonly sender?: string;
  readonly received: string;
  // The zone the knowledge base counts its days in, so the card tells the same day as the folder.
  readonly zone: string;
  readonly bytes?: number;
  // The text read out of the file, carried here rather than pointed at, so a thread folder reads on
  // its own without following a path three levels up. Absent when nothing could be read: a file past
  // the size cap, or a kind nothing reads, which then has only its original.
  readonly body?: string;
  // The file itself, which stays in the store however many threads carried it. The bytes are the
  // expensive thing to duplicate; the text is a fraction of them, which is why only the text moves.
  readonly original?: string;
  readonly note?: string;
};

const carriedLine = (card: ThreadCard): string => {
  const who = card.sender === undefined ? 'Carried' : `Carried by ${card.sender}`;
  return `${who} on ${dayIn(card.received, card.zone)}.`;
};

// The file itself, linked from the card standing for it. The front matter already names it, but a
// reader following a card wants to open the thing, not read a path and retype it, and a document
// whose text is a reading of a spreadsheet or a scan is exactly where that matters most.
const fileLine = (card: ThreadCard): string => (card.original === undefined ? '' : ` The file is [${card.filename}](${linkDestination(card.original)}).`);

// A card with nothing behind it still earns its place: it is the record that the file arrived at
// all, and the reason the knowledge base does not hold it.
const bodyOf = (card: ThreadCard): string => {
  if (card.body === undefined) return `${carriedLine(card)}${fileLine(card)} ${card.note ?? 'Nothing was read out of it.'}`;
  // A note beside a body says what the source refused of the file, and stands above the text, which
  // would otherwise pass for the whole of it.
  const missing = card.note === undefined ? '' : `Not all of it was read: ${card.note}\n\n`;
  return `${carriedLine(card)}${fileLine(card)}\n\n${missing}${card.body}`;
};

export const renderThreadCard = (card: ThreadCard): string =>
  [
    renderFrontMatter([
      ['attachment_of', card.threadId],
      ['message_id', card.messageId],
      ['filename', card.filename],
      ['sender', card.sender],
      ['received', card.received],
      ['bytes', card.bytes],
      ['original', card.original],
    ]),
    '',
    `# ${card.filename}`,
    '',
    bodyOf(card),
    '',
  ].join('\n');

// Written by `renderThreadCard`, and not by the converter, whose document has the same name before it.
export const isCard = (document: string): boolean => document.startsWith('---\nattachment_of: ');

// The head of a card with a text below it, and no line that a part of the file is missing.
const WHOLE_HEAD = /^\s*# .*\n\nCarried(?: by .+)? on [\w-]+\.(?: The file is \[.*\]\(.*\)\.)?\n\n(?!Not all of it was read: )/;

// A card with all that was read out of its file. The sentence that a PDF has no text layer does not
// count: version 0.3.0 also wrote it when the source refused the text.
export const holdsWholeText = (document: string): boolean => isCard(document) && WHOLE_HEAD.test(withoutFrontMatter(document)) && !saysNoTextLayer(document);

// The line under the heading of a card, as `bodyOf` writes it with a text below it.
const CARRIED_LINE = /^Carried(?: by .+)? on [\w-]+\.(?: The file is \[.*\]\(.*\)\.)?$/;

// The line that a part of the file is missing, which the next write says again when it is still so.
const MISSING = /^Not all of it was read: .*\n\n/;

// The text under one heading of a card, or nothing when the text does not open with one.
const underHeading = (text: string, heading: string): string | undefined => {
  const [first, gap, carried, ...rest] = text.split('\n');
  return first === heading && gap === '' && CARRIED_LINE.test(carried ?? '') ? rest.join('\n').trimStart() : undefined;
};

// The text read out of a file, from the document it is stored in. That is the converter's document on
// the write that converted the file, and from then on the card written over it, whose heading and
// first line are made again and come off. Version 0.3.0 left them on, so a card can hold one more pair
// for each time its thread was written. A heading that the text has of its own stays: only the pair
// a card writes, under the name in the card's own heading, is taken for one.
export const textOfStored = (document: string): string => {
  const text = withoutFrontMatter(document).trimEnd();
  if (!isCard(document)) return text;
  const heading = text.split('\n', 1).join('');
  const strip = (from: string): string => {
    const under = underHeading(from, heading);
    return under === undefined ? from : strip(under.replace(MISSING, ''));
  };
  return strip(text);
};

// A leading dot names a hidden file rather than opening an extension, so `.gitignore` is numbered
// whole. Matches how the shared store splits a name for the same reason.
const extensionStart = (name: string): number => {
  const lastDot = name.lastIndexOf('.');
  return lastDot <= 0 ? name.length : lastDot;
};

// The file itself, under a name no other file in this thread has taken. Two attachments of one name
// in a single thread is ordinary, a form resent after correction being the usual way, and both are
// kept: the second is numbered. The card beside it is this plus `.md`, so the pair is one decision
// rather than two that have to be kept in step.
export const uniqueName = (filename: string, taken: ReadonlyArray<string>): SafeSegment => {
  const cut = extensionStart(filename);
  const stem = filename.slice(0, cut);
  const extension = filename.slice(cut);
  let attempt = 1;
  let candidate = safeSegment(filename);
  while (holdsIgnoringCase(taken, candidate)) {
    attempt += 1;
    candidate = safeSegment(`${stem}-${attempt}${extension}`);
  }
  return candidate;
};

// The first name for a file in a folder that no name taken holds, compared as it lands on disk: a name
// cut to fit a deep disk is not the name the sender gave, and a second file of that name would be cut
// to the same one. Without a budget, nothing is cut.
export const freeName = (folder: string, filename: string, taken: ReadonlyArray<string>, budget: number | undefined): string => {
  const fitted = (name: string): string => fitSegment(folder, name, budget);
  const tried: string[] = [];
  for (;;) {
    const candidate = uniqueName(filename, tried);
    if (!holdsIgnoringCase(taken, fitted(candidate))) return fitted(candidate);
    tried.push(candidate);
  }
};
