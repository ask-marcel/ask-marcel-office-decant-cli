import { showPicture } from './inline-image.ts';
import { linkDestination } from './markdown-link.ts';

// A saved email is unpacked into a folder of its own parts, and the document standing for it sat in
// that folder naming none of them. Its signature read `[cid:Logo5_f97c665d-….png]` with the picture
// on disk beside it under exactly that name, and the spreadsheet the mail was written to send,
// `Dane.xlsx`, was converted, stored, and mentioned nowhere: "Attached the format we are able
// to provide" and no way to reach it.

// How a plain-text MIME body points at a picture that travelled with it. The label is the part's
// filename, which is what the part is written under, so the two join up by name alone.
const CID = /\[cid:([^\]]+)\]/g;

// How the markdown of an HTML body points at one: by the id of the part. It is given the form of the plain text, with
// the name of the part when the message has it.
const HTML_CID = /!\[[^\]]*\]\(cid:([^)\s]+)\)/g;

export const namedPictures = (markdown: string, parts: ReadonlyArray<{ readonly name: string; readonly contentId?: string }>): string =>
  markdown.replace(HTML_CID, (_whole, id: string) => `[cid:${parts.find((part) => part.contentId === id)?.name ?? id}]`);

// Whether the note of a saved mail holds the HTML of its body as it came, which versions before 0.4.0 wrote. A line of
// text can begin with an address in the same brackets, so only the tags that a body begins with count.
const HEAD_LINES = /^(?:\*\*\w+:\*\* .*\n)*/;
const FIRST_TAG = /^<([a-z][a-z0-9]*)[\s>/]/i;
const TAGS: ReadonlySet<string | undefined> = new Set(
  'html head meta title style body div p table span font center h1 h2 h3 h4 h5 h6 br b i u a img ul ol strong em blockquote pre'.split(' ')
);

export const holdsRawHtml = (note: string): boolean => {
  const body = note.replace(HEAD_LINES, '').trimStart();
  return /^<(?:!|\?xml)/i.test(body) || TAGS.has(FIRST_TAG.exec(body)?.[1]?.toLowerCase());
};

// `name` is the file itself; `opens` is what a reader should be sent to, which is the reading of it
// when the converter made one and the file when it did not.
// `said` is why there is no reading, and a file that is not there has nothing to open.
export type CarriedPart = { readonly name: string; readonly opens?: string; readonly picture: boolean; readonly said?: string };

const listedAs = ({ name, opens, said }: CarriedPart): string => {
  const file = opens === undefined ? name : `[${name}](${linkDestination(opens)})`;
  return said === undefined ? `- ${file}` : `- ${file}: ${said}`;
};

export const CARRIED_LIST = '**Carried by this message:**';

// Shown where the message showed it, listed where it did not. The same rule a thread body follows,
// for the same reason: a signature logo put back in the signature is not also an inventory entry,
// and a spreadsheet nothing pointed at is nothing BUT an inventory entry.
export const savedMailBody = (text: string, parts: ReadonlyArray<CarriedPart>): string => {
  const shown = new Set<string>();
  const body = text.replace(CID, (marker, label: string) => {
    const part = parts.find((candidate) => candidate.name === label);
    if (part === undefined) return marker;
    shown.add(part.name);
    return showPicture(part.name, part.name);
  });
  const rest = parts.filter((part) => !shown.has(part.name));
  // A picture nothing pointed at is still shown, after the text, exactly as a thread shows one whose
  // placeholder the conversion lost. Only what is not a picture belongs in an inventory.
  const appended = rest.filter((part) => part.picture).map((part) => showPicture(part.name, part.name));
  const listed = rest.filter((part) => !part.picture).map(listedAs);
  const inventory = listed.length === 0 ? '' : [CARRIED_LIST, ...listed].join('\n');
  return [body.trim(), ...appended, inventory].filter((block) => block.length > 0).join('\n\n');
};
