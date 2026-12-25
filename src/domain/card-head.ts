import { withoutFrontMatter } from './front-matter.ts';
import { withoutOldRefusal } from './library-hints.ts';
import { linkDestination } from './markdown-link.ts';
import { withoutPermanent } from './report.ts';
import { textOfStored } from './thread-card.ts';

// A card in two: its heading with the lines on where the file came from and what is missing of it, and the text below.
export type CardParts = { readonly head: ReadonlyArray<string>; readonly text: string };

// What the stamp of the card says, by which its head is known.
export type CardNames = { readonly name: string; readonly sender?: string; readonly original?: string };

const LINES_OF_HEAD = 3;

const MISSING = 'Not all of it was read: ';

export const partsOfCard = (card: string): CardParts => {
  const whole = withoutFrontMatter(card).trimEnd();
  const stored = textOfStored(card);
  const below = stored === whole ? whole.split('\n').slice(LINES_OF_HEAD).join('\n').trimStart() : stored;
  const text = below.startsWith(MISSING) ? below.split('\n').slice(1).join('\n') : below;
  return {
    head: whole.slice(0, whole.length - text.length).split('\n'),
    text,
  };
};

const withoutSpaces = (text: string): string => text.replaceAll(/\s/g, '');

const NO_TEXT = new Set(['Nothing was read out of it.', 'It was not pulled into the knowledge base.'].map(withoutSpaces));

// What a line says after the names of the card and the day, or none when it does not have them.
const reasonIn = (line: string, { name, sender, original }: CardNames): string | undefined => {
  const said = withoutSpaces(withoutOldRefusal(line));
  const start = [sender === undefined ? 'Carried on' : `Carried by ${sender} on`, 'Pointed at on'].map(withoutSpaces).find((one) => said.startsWith(one));
  const day = start === undefined ? undefined : /^\d{4}-\d{2}-\d{2}\./.exec(said.slice(start.length))?.[0];
  if (start === undefined || day === undefined) return undefined;
  const rest = said.slice(start.length + day.length);
  const file = original === undefined ? '' : withoutSpaces(`The file is [${name}](${linkDestination(original)}).`);
  return rest.startsWith(file) ? rest.slice(file.length) : rest;
};

const REASON = /^(?:Carried(?: by .*?)?|Pointed at) on \d{4}-\d{2}-\d{2}\.(?: The file is \[.*\]\(.*?\)\.)? (.+)$/;

// The line of a mail or of a chat day that names a file.
const REASON_IN_LIST = /^- \[.*\]\((?:<[^>]*>|[^()\s]*)\)(?: \([\d.,]+ \w+\))?(?:, |: )(.+)$/;

// What a note can give as the reason why a file was left out. A run that was killed can have written the card again, and not
// yet the mail or the day that names the file, so both are read.
export const reasonsSaid = (note: string): ReadonlyArray<string> =>
  note.split('\n').flatMap((line) => (REASON.exec(line.trimEnd()) ?? REASON_IN_LIST.exec(line.trimEnd()))?.[1] ?? []);

// Those of them that are in the words of version 0.3.0: only a reason that the report of the source gave too, so what somebody
// wrote behind one is none. The report did not say `permanent`.
export const reasonsIn = (said: ReadonlySet<string>, report: string): ReadonlyArray<string> => {
  const lines = report.split('\n').map((line) => line.trimEnd());
  return [...said].filter((reason) => lines.some((line) => line.startsWith('- ') && line.endsWith(`: ${withoutPermanent(reason)}`)));
};

// Whether somebody wrote into the head: a line of it is neither as this tool writes it for these names nor in the new
// note. A reason that is neither there nor one of `reasons` cannot be told from the words of a person.
export const isChangedHead = (head: ReadonlyArray<string>, names: CardNames, next: string, reasons: ReadonlyArray<string>): boolean => {
  const known = new Set([...NO_TEXT, ...reasons.map(withoutSpaces)]);
  const now = new Set(next.split('\n').map(withoutSpaces));
  const heading = withoutSpaces(`# ${names.name}`);
  const isOfTool = (line: string): boolean => {
    const reason = reasonIn(line, names);
    return withoutSpaces(line) === heading || now.has(withoutSpaces(line)) || (reason !== undefined && (reason === '' || known.has(reason)));
  };
  return !head.every(isOfTool);
};
