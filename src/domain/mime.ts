// A saved email, read out of the raw MIME a mail client writes. The library converts every other
// kind for us but has no parser for this one, and its passthrough hands back the file whole: a
// header block, the text in whatever encoding survived a 7-bit transport, and every attachment as
// base64 in the middle of it. What a reader wants is the message and the files as files.
import { holdsIgnoringCase, safeSegment } from './kb-path.ts';
import { HEADER_BREAK, UNSAID, decodeBytes, decodeHeader, decodeText, unfold } from './mime-text.ts';
import { uniqueName } from './thread-card.ts';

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

export type MissingPart = { readonly name: string; readonly why: 'empty' | 'broken' };

// `rich` is a message written in HTML alone: its header lines, and the HTML of its body apart, to be read as a mail
// body is. `text` then holds the HTML as it came, for when nothing can read it.
export type MimeMessage = {
  readonly text: string;
  readonly parts: ReadonlyArray<MimePart>;
  readonly rich?: { readonly head: string; readonly html: string };
  // The files that are named in the message and are not in it: one with nothing in it, and one whose bytes are damaged.
  readonly missing?: ReadonlyArray<MissingPart>;
};

type Section = { readonly headers: Headers; readonly body: string };

const HEADER_LINE = /^[!-9;-~]+:/m;

// Words before the first empty line that hold no header are words of the message, so all of it is its body. Words such
// as `Lunch: noon` look like a header and are taken for one.
const sectionOf = (raw: string): Section => {
  const found = HEADER_BREAK.exec(raw);
  const head = raw.slice(0, found?.index ?? 0);
  if (found === null || !HEADER_LINE.test(head)) return { headers: [], body: raw };
  return { headers: unfold(head), body: raw.slice(found.index + found[0].length) };
};

const EMPTY_LINE = /^\r?\n/;

// A part has no headers when an empty line comes first, unless the next line is a header of a part: some programs write
// an empty line too many before the headers.
const NO_HEADERS = /^\r?\n(?!content-[a-z-]+:)/i;

const partOf = (raw: string): Section => (NO_HEADERS.test(raw) ? { headers: [], body: raw.replace(EMPTY_LINE, '') } : sectionOf(raw));

// The parts between one boundary and the next. Split on the delimiter as the text it is: a boundary
// is chosen by the sending client and routinely carries `=`, `_`, `+` and `.`, which a pattern built
// around it would read as syntax of its own. The preamble before the first one and the epilogue
// after the last are what no client shows, so both ends go.
const splitParts = (body: string, boundary: string): ReadonlyArray<string> =>
  body
    .split(`--${boundary}`)
    .slice(1, -1)
    .map((part) => part.replace(EMPTY_LINE, ''))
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
  Object.entries({
    'application/pdf': 'pdf',
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/gif': 'gif',
    'message/rfc822': 'eml',
    'text/calendar': 'ics',
    'text/plain': 'txt',
    'text/html': 'html',
    'text/css': 'css',
    'text/csv': 'csv',
  })
);

// The form of a name with stars: percent by percent in its charset, which only the first piece names, and cut in
// numbered pieces when it is long. A piece with no star at its end is taken as it is written.
const PIECE = /name\*(?:(\d+)(\*)?)?\s*=\s*("[^"]*"|[^;\s]+)/gi;
const CHARSET_AHEAD = /^([^']*)'[^']*'/;

const piecedOf = (header: string): string | undefined => {
  const pieces = [...header.matchAll(PIECE)].map(([, at, star, value]) => ({
    at: Number(at ?? 0),
    isEncoded: at === undefined || star !== undefined,
    value: (value ?? '').replace(/^"|"$/g, ''),
  }));
  if (pieces.length === 0) return undefined;
  const inOrder = [...pieces].sort((one, other) => one.at - other.at);
  const charset = inOrder[0]?.isEncoded === true ? CHARSET_AHEAD.exec(inOrder[0].value)?.[1] : undefined;
  const escaped = inOrder.map(({ isEncoded, value }, at) => {
    const plain = (isEncoded && at === 0 ? value.replace(CHARSET_AHEAD, '') : value).replaceAll('=', '=3D');
    return isEncoded ? plain.replaceAll('%', '=') : plain;
  });
  return decodeText(escaped.join(''), 'quoted-printable', charset);
};

const fileNameOf = (headers: Headers): string | undefined => {
  const [disposition, type] = [rawHeaderOf(headers, 'content-disposition') ?? '', contentTypeOf(headers)];
  return piecedOf(disposition) ?? parameterOf(disposition, FILENAME) ?? piecedOf(type) ?? parameterOf(type, NAME);
};

// A part the message never named still has to land under something, and the kind is the only thing
// left to name it by.
const nameOf = (headers: Headers, at: number): string => {
  return fileNameOf(headers) ?? `part-${at}.${EXTENSION_BY_KIND.get(kindOf(headers)) ?? 'bin'}`;
};

// The kinds of text that are never the words of a message, only something sent with them.
const DATA: ReadonlySet<string> = new Set(['text/css', 'text/csv', 'text/calendar', 'text/vcard', 'text/x-vcard']);

// What a part is to its message: its words, a file of it, or a text shown in it that has the name of a file too.
type Role = 'words' | 'named' | 'file';

const roleOf = (headers: Headers): Role => {
  const disposition = rawHeaderOf(headers, 'content-disposition') ?? '';
  const kind = kindOf(headers);
  if (!kind.startsWith('text/') || DATA.has(kind) || /^attachment\b/i.test(disposition)) return 'file';
  return fileNameOf(headers) === undefined ? 'words' : 'named';
};

// `parts` of a body is the same text as a file.
type Body = { readonly text: string; readonly html: boolean; readonly parts: ReadonlyArray<MimePart> };

// `named` is the first text that has the name of a file. It is one of the files, and the words of a message that has no other.
type Gathered = { readonly body?: Body; readonly named?: Body; readonly parts: ReadonlyArray<MimePart>; readonly missing?: ReadonlyArray<MissingPart> };

const textOf = ({ headers, body }: Section): string => decodeText(body, encodingOf(headers), CHARSET.exec(contentTypeOf(headers))?.[1]);

// A text that names another charset is kept in UTF-8, which is what every reader of the copy takes it for.
const bytesOf = (section: Section): Uint8Array | undefined => {
  const charset = CHARSET.exec(contentTypeOf(section.headers))?.[1]?.toLowerCase();
  const isOther = kindOf(section.headers).startsWith('text/') && charset !== undefined && !UNSAID.has(charset);
  return isOther ? new TextEncoder().encode(textOf(section)) : decodeBytes(section.body, encodingOf(section.headers));
};

const fileOf = (section: Section, at: number): ReadonlyArray<MimePart> => {
  const bytes = bytesOf(section);
  if (bytes === undefined || bytes.length === 0) return [];
  const contentId = headerOf(section.headers, 'content-id')?.replace(/^<|>$/g, '');
  return [{ name: nameOf(section.headers, at), contentType: kindOf(section.headers), bytes, ...(contentId === undefined ? {} : { contentId }) }];
};

const missingOf = (section: Section, at: number): MissingPart => ({ name: nameOf(section.headers, at), why: bytesOf(section) === undefined ? 'broken' : 'empty' });

// `at` is the place of a part in its message, and absent for the message itself, whose text is never a file.
const gather = (section: Section, at?: number): Gathered => {
  const boundary = parameterOf(contentTypeOf(section.headers), BOUNDARY);
  if (boundary !== undefined) return gatherParts(splitParts(section.body, boundary), kindOf(section.headers));
  const parts = fileOf(section, at ?? 1);
  const isText = kindOf(section.headers).startsWith('text/');
  const role = at === undefined && isText ? 'words' : roleOf(section.headers);
  if (role === 'file') return parts.length > 0 ? { parts } : { parts, missing: [missingOf(section, at ?? 1)] };
  const body = { text: textOf(section), html: kindOf(section.headers) === 'text/html', parts };
  return role === 'words' ? { body, parts: [] } : { named: body, parts };
};

const ESCAPES: ReadonlyArray<readonly [string, string]> = [
  ['&', '&amp;'],
  ['<', '&lt;'],
  ['>', '&gt;'],
];

const asHtml = ({ text, html }: Body): string =>
  html ? text : `<p>${ESCAPES.reduce((made, [from, to]) => made.replaceAll(from, to), asLines(text)).replaceAll('\n', '<br>')}</p>`;

// The texts of a message in their order, for one that shows a picture or a file between them.
const joined = (all: ReadonlyArray<Body>): Body | undefined => {
  if (all.length < 2) return all[0];
  const html = all.some((one) => one.html);
  return { text: all.map((one) => (html ? asHtml(one) : asLines(one.text))).join('\n\n'), html, parts: all.flatMap((one) => one.parts) };
};

const hasWords = ({ text }: Body): boolean => text.trim().length > 0;

// A `multipart/alternative` offers the same message twice. The plain one comes first and is the one worth reading, unless
// it is empty. In a `multipart/related` the first part is the message, and the others are what it shows. Anywhere else,
// each text is a part of the message. After a first text that is empty, the others are kept as files.
const gatherParts = (raws: ReadonlyArray<string>, kind: string): Gathered => {
  const gathered = raws.map((raw, at) => gather(bodyOfPart(partOf(raw)), at + 1));
  const bodies = gathered.flatMap(({ body }) => (body === undefined ? [] : [body]));
  const [first, ...others] = bodies;
  const parts = gathered.flatMap((one) => one.parts);
  const missing = gathered.flatMap((one) => one.missing ?? []);
  const named = gathered.find((one) => one.named !== undefined)?.named;
  if (first === undefined || kind === 'multipart/alternative') return { body: bodies.find(hasWords) ?? first, named, parts, missing };
  if (kind === 'multipart/related' || !hasWords(first)) return { body: first, named, parts: [...parts, ...others.flatMap((one) => one.parts)], missing };
  return { body: joined(bodies), named, parts, missing };
};

// Two files of one name are both kept: the second is numbered.
const underOwnNames = (parts: ReadonlyArray<MimePart>): ReadonlyArray<MimePart> => {
  const taken: string[] = [];
  return parts.map((part) => {
    const name = holdsIgnoringCase(taken, safeSegment(part.name)) ? uniqueName(part.name, taken) : part.name;
    taken.push(safeSegment(name));
    return { ...part, name };
  });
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
  const body = gathered.body ?? gathered.named;
  const files = gathered.body === undefined ? gathered.parts.filter((part) => gathered.named?.parts.includes(part) !== true) : gathered.parts;
  const head = headerBlock(section.headers).join('\n');
  const text = asLines([head, '', asLines(body?.text ?? '')].join('\n'));
  const { missing = [] } = gathered;
  return { text, parts: underOwnNames(files), ...(missing.length === 0 ? {} : { missing }), ...(body?.html === true ? { rich: { head, html: asLines(body.text) } } : {}) };
};
