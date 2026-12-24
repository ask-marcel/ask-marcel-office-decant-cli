// A saved email, read out of the raw MIME a mail client writes. The library converts every other
// kind for us but has no parser for this one, and its passthrough hands back the file whole: a
// header block, the text in whatever encoding survived a 7-bit transport, and every attachment as
// base64 in the middle of it. What a reader wants is the message and the files as files.
import { HEADER_BREAK, decodeBytes, decodeHeader, decodeText, unfold } from './mime-text.ts';

type Headers = ReadonlyArray<string>;

// A header as the message holds it, decoded once: a parameter is taken out of the raw value and
// decoded alone, since text decoded twice comes out wrong.
const rawHeaderOf = (headers: Headers, name: string): string | undefined => {
  const prefix = `${name.toLowerCase()}:`;
  return headers
    .find((line) => line.toLowerCase().startsWith(prefix))
    ?.slice(prefix.length)
    .trim();
};

const headerOf = (headers: Headers, name: string): string | undefined => {
  const raw = rawHeaderOf(headers, name);
  return raw === undefined ? undefined : decodeHeader(raw);
};

// A parameter of a header, quoted or bare. One pattern per parameter rather than one built from a
// name: a quoted value may hold a semicolon, so splitting the header on `;` would cut it in half.
const BOUNDARY = /boundary\s*=\s*("[^"]*"|[^;\s]+)/i;
const FILENAME = /filename\s*=\s*("[^"]*"|[^;\s]+)/i;
const NAME = /\bname\s*=\s*("[^"]*"|[^;\s]+)/i;
// A charset is a token, quoted or bare, so it needs no decoding of its own.
const CHARSET = /charset\s*=\s*"?([^";\s]+)/i;

const parameterOf = (header: string, pattern: RegExp): string | undefined => {
  const [value] = pattern.exec(header)?.slice(1, 2) ?? [];
  return value === undefined ? undefined : decodeHeader(value.replace(/^"|"$/g, ''));
};

// `contentId` is what the HTML of the message shows a picture by, `<img src="cid:…">`.
export type MimePart = { readonly name: string; readonly contentType: string; readonly bytes: Uint8Array; readonly contentId?: string };

// `rich` is a message written in HTML alone: its header lines, and the HTML of its body apart, to be read as a mail
// body is. `text` then holds the HTML as it came, for when nothing can read it.
export type MimeMessage = {
  readonly text: string;
  readonly parts: ReadonlyArray<MimePart>;
  readonly rich?: { readonly head: string; readonly html: string };
};

type Section = { readonly headers: Headers; readonly body: string };

const sectionOf = (raw: string): Section => {
  const found = HEADER_BREAK.exec(raw);
  if (found === null) return { headers: [], body: raw };
  return { headers: unfold(raw.slice(0, found.index)), body: raw.slice(found.index + found[0].length) };
};

// The parts between one boundary and the next. Split on the delimiter as the text it is: a boundary
// is chosen by the sending client and routinely carries `=`, `_`, `+` and `.`, which a pattern built
// around it would read as syntax of its own. The preamble before the first one and the epilogue
// after the last are what no client shows, so both ends go.
const splitParts = (body: string, boundary: string): ReadonlyArray<string> =>
  body
    .split(`--${boundary}`)
    .slice(1, -1)
    .map((part) => part.replace(/^\r?\n/, ''))
    .filter((part) => part.trim().length > 0);

// The line end before a boundary belongs to the boundary, so the body of a part ends before it: a file
// sent as it is ends where it ends. Taken from the body, once the headers are read, so a part of headers
// and no body keeps the break that ends them.
const bodyOfPart = (section: Section): Section => ({ ...section, body: section.body.replace(/\r?\n$/, '') });

const contentTypeOf = (headers: Headers): string => rawHeaderOf(headers, 'content-type') ?? 'text/plain';

const kindOf = (headers: Headers): string => (contentTypeOf(headers).split(';')[0] ?? '').trim().toLowerCase();

const encodingOf = (headers: Headers): string => (headerOf(headers, 'content-transfer-encoding') ?? '7bit').trim().toLowerCase();

// A map, not an object: an object also answers for `constructor` and `__proto__`, which every object
// has, and a part of either type took that answer as its extension.
const EXTENSION_BY_KIND: ReadonlyMap<string, string> = new Map(
  Object.entries({ 'application/pdf': 'pdf', 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'text/plain': 'txt', 'text/html': 'html', 'text/csv': 'csv' })
);

// A part the message never named still has to land under something, and the kind is the only thing
// left to name it by.
const nameOf = (headers: Headers, at: number): string => {
  const named = parameterOf(rawHeaderOf(headers, 'content-disposition') ?? '', FILENAME) ?? parameterOf(contentTypeOf(headers), NAME);
  return named ?? `part-${at}.${EXTENSION_BY_KIND.get(kindOf(headers)) ?? 'bin'}`;
};

// A text file that the message carried, which is no words of the message itself. A client that shows it in the message
// names it on its disposition too.
const isFile = (headers: Headers): boolean => {
  const disposition = rawHeaderOf(headers, 'content-disposition') ?? '';
  return /^attachment\b/i.test(disposition) || parameterOf(disposition, FILENAME) !== undefined;
};

type Body = { readonly text: string; readonly html: boolean };

type Gathered = { readonly text: ReadonlyArray<Body>; readonly parts: ReadonlyArray<MimePart> };

const textOf = ({ headers, body }: Section): Body => ({
  text: decodeText(body, encodingOf(headers), CHARSET.exec(contentTypeOf(headers))?.[1]),
  html: kindOf(headers) === 'text/html',
});

const fileOf = ({ headers, body }: Section, at: number): ReadonlyArray<MimePart> => {
  const bytes = decodeBytes(body, encodingOf(headers));
  if (bytes === undefined || bytes.length === 0) return [];
  const contentId = headerOf(headers, 'content-id')?.replace(/^<|>$/g, '');
  return [{ name: nameOf(headers, at), contentType: kindOf(headers), bytes, ...(contentId === undefined ? {} : { contentId }) }];
};

// `at` is the place of a part in its message, and absent for the message itself, whose text is never a file.
const gather = (section: Section, at?: number): Gathered => {
  const boundary = parameterOf(contentTypeOf(section.headers), BOUNDARY);
  if (boundary !== undefined) return gatherParts(splitParts(section.body, boundary));
  const isText = kindOf(section.headers).startsWith('text/') && (at === undefined || !isFile(section.headers));
  return isText ? { text: [textOf(section)], parts: [] } : { text: [], parts: fileOf(section, at ?? 1) };
};

// A `multipart/alternative` offers the same message twice; the plain one is the one worth reading,
// and taking the first text at every level keeps that true however deep the nesting goes.
const gatherParts = (raws: ReadonlyArray<string>): Gathered => {
  const gathered = raws.map((raw, at) => gather(bodyOfPart(sectionOf(raw)), at + 1));
  return { text: gathered.flatMap((one) => one.text).slice(0, 1), parts: gathered.flatMap((one) => one.parts) };
};

const HEADER_ROWS: ReadonlyArray<readonly [string, string]> = [
  ['Subject', 'subject'],
  ['From', 'from'],
  ['To', 'to'],
  ['Cc', 'cc'],
  ['Date', 'date'],
];

const headerBlock = (headers: Headers): ReadonlyArray<string> =>
  HEADER_ROWS.flatMap(([label, name]) => {
    const value = headerOf(headers, name);
    return value === undefined || value.length === 0 ? [] : [`**${label}:** ${value}`];
  });

// A transport writes every line ending as a carriage return and a newline. Markdown on disk here is
// written with newlines alone, so the pair is folded before the text ever reaches a file.
const asLines = (text: string): string => text.replace(/\r\n/g, '\n').trim();

export const readMime = (raw: string): MimeMessage => {
  const section = sectionOf(raw);
  const gathered = gather(section);
  const [body] = gathered.text;
  const head = headerBlock(section.headers).join('\n');
  const text = asLines([head, '', asLines(body?.text ?? '')].join('\n'));
  return { text, parts: gathered.parts, ...(body?.html === true ? { rich: { head, html: asLines(body.text) } } : {}) };
};
