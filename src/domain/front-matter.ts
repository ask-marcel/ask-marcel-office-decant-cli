export type FrontMatterValue = string | number | boolean | ReadonlyArray<string>;

export type FrontMatterField = readonly [key: string, value: FrontMatterValue | undefined];

// Names and subjects come from SharePoint and Outlook, so they may hold anything. Three rules keep
// a value bare: it must open with a character that starts no YAML construct and no number or date
// (so a URL and a path stay bare while a timestamp is quoted), it must carry no syntax that would
// end the value early, and it must not read as a boolean or null.
const BARE_START = /^[A-Za-z_/.]/;
const SYNTAX = /:\s|\s#|["\\]/;
const COERCIBLE = /^(true|false|null|yes|no|on|off|~)$/i;

const needsQuoting = (raw: string, folded: string): boolean => folded !== raw || !BARE_START.test(folded) || SYNTAX.test(folded) || COERCIBLE.test(folded);

const quote = (value: string): string => `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

// A line break would end the value, so the lines are joined with one space, each trimmed where it
// was broken. A run of spaces inside a line stays: a path names a file that can hold two spaces in a
// row, and folding them named a file that is not on disk.
const LINE_BREAK = /\r\n|\r|\n/;

export const scalar = (raw: string): string => {
  const folded = raw
    .split(LINE_BREAK)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .join(' ');
  return needsQuoting(raw, folded) ? quote(folded) : folded;
};

// A boolean is written bare, which is the one way the word `true` reaches a reader as a flag: the
// same word arriving as a string is quoted, so a subject that happens to be "true" stays a subject.
const renderField = (key: string, value: FrontMatterValue): ReadonlyArray<string> => {
  if (typeof value === 'number' || typeof value === 'boolean') return [`${key}: ${value}`];
  if (typeof value === 'string') return [`${key}: ${scalar(value)}`];
  return [`${key}:`, ...value.map((entry) => `  - ${scalar(entry)}`)];
};

const isEmpty = (value: FrontMatterValue | undefined): boolean => value === undefined || (Array.isArray(value) && value.length === 0);

export const renderFrontMatter = (fields: ReadonlyArray<FrontMatterField>): string => {
  const lines = fields.filter(([, value]) => !isEmpty(value)).flatMap(([key, value]) => renderField(key, value as FrontMatterValue));
  return ['---', ...lines, '---'].join('\n');
};

const withoutTrailingNewlines = (body: string): string => {
  let end = body.length;
  while (end > 0 && body[end - 1] === '\n') end -= 1;
  return body.slice(0, end);
};

// Generated files end with exactly one newline, the way every other text file on disk does.
export const withFrontMatter = (frontMatter: string, body: string): string => (body.length === 0 ? `${frontMatter}\n` : `${frontMatter}\n\n${withoutTrailingNewlines(body)}\n`);

const FENCE = '---';

const NOT_FOUND = -1;

// The stamp off a document that already carries one, so it can be carried into another that has its
// own. Only a stamp: a document must OPEN with the fence, and the fence must close, or it is left
// exactly as it came. A rule between paragraphs is not a stamp, and half a stamp is not one either,
// so neither is allowed to eat the document.
export const withoutFrontMatter = (document: string): string => {
  const lines = document.split('\n');
  if (lines[0] !== FENCE) return document;
  // Exactly "not found": searched from the second line, `indexOf` answers -1 or an index of at least
  // one, never zero, so a `< 0` test carries a case nothing can reach.
  const close = lines.indexOf(FENCE, 1);
  return close === NOT_FOUND
    ? document
    : lines
        .slice(close + 1)
        .join('\n')
        .trim();
};

// A stamp with fields added before its closing fence, so a note written before ask-marcel-office-sync kept them gets
// them with no new conversion. A note that does not open with a whole stamp, or whose stamp already
// has the first field, is not one to change: none.
export const withFields = (document: string, fields: ReadonlyArray<FrontMatterField>): string | undefined => {
  const lines = document.split('\n');
  const close = lines.indexOf(FENCE, 1);
  const first = `${fields[0]?.[0] ?? ''}:`;
  if (lines[0] !== FENCE || close === NOT_FOUND || lines.slice(1, close).some((line) => line.startsWith(first))) return undefined;
  return [...lines.slice(0, close), ...renderFrontMatter(fields).split('\n').slice(1, -1), ...lines.slice(close)].join('\n');
};

// The lines of the stamp a document opens with, its fences included, or none when it opens with no whole one.
const stampLinesOf = (document: string): ReadonlyArray<string> => {
  const lines = document.split('\n');
  return lines[0] === FENCE ? lines.slice(0, lines.indexOf(FENCE, 1) + 1) : [];
};

// Whether the stamp of a document has this field at this value, as this module writes it.
export const isStampedWith = (document: string, field: FrontMatterField): boolean =>
  stampLinesOf(document).includes(renderFrontMatter([field]).split('\n').slice(1, -1).join('\n'));

// A document with other words at its end, and every line before them as it was. One that does not end with the old words
// is not one to change: none.
export const withEnd = (document: string, old: string, next: string): string | undefined => {
  const [text, end] = [document.trimEnd(), old.trim()];
  if (end.length === 0 || !text.endsWith(end)) return undefined;
  return `${text.slice(0, text.length - end.length)}${next.trim()}${document.slice(text.length)}`;
};

// A document with another body below the stamp it has. One with no whole stamp is not one to change: none.
export const withBody = (document: string, body: string): string | undefined => {
  const stamp = stampLinesOf(document);
  return stamp.length === 0 ? undefined : withFrontMatter(stamp.join('\n'), body);
};
