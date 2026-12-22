// The quoted part of a mail: the reply chain or the forwarded block below what the sender wrote. The
// library gives the full body with one line where that part starts (`--mark-quoted true`), the fourth
// literal from `ask-marcel-office-cli` that domain code leans on. A body with no quoted part has no line.
const LIBRARY_LINE = '<!-- ask-marcel:quoted-part -->';

// What the note writes in place of the library line, alone on its line, and only where a quoted part
// follows. A reader of the note cuts a section at it: the README gives it, so never reword it. A
// comment, so a Markdown viewer does not show it, and the converter drops the comments of a mail, so a
// body does not hold it by chance.
export const QUOTED_PART_MARKER = '<!-- ask-marcel-office-sync:quoted-part -->';

// What the sender wrote, and the quoted part with no blank lines at its ends: empty when there is none.
export type SplitBody = { readonly own: string; readonly quoted: string };

// At the first line that IS the library line. The own text is everything above it, to the byte.
export const splitQuoted = (body: string): SplitBody => {
  const lines = body.split('\n');
  const at = lines.findIndex((line) => line.trim() === LIBRARY_LINE);
  if (at < 0) return { own: body, quoted: '' };
  return {
    own: lines.slice(0, at).join('\n'),
    quoted: lines
      .slice(at + 1)
      .join('\n')
      .trim(),
  };
};

// The body again, with what goes after the own text put before the quoted part: the files a message
// carried are the message's own, whatever it quoted.
export const withQuoted = (own: string, quoted: string): string => (quoted.length === 0 ? own : `${own}\n\n${LIBRARY_LINE}\n\n${quoted}`);

// A reader cuts one message by its `## ` heading, so each line of a quoted part that opens with `#`
// gets `> ` before it. No other line changes: a reader takes these marks off and has the text the mail
// quoted.
export const asQuote = (quoted: string): string =>
  quoted
    .split('\n')
    .map((line) => (line.startsWith('#') ? `> ${line}` : line))
    .join('\n');

// How many words the quoted part holds, as the note gives it without the `> ` marks: 0 for none.
export const quotedWordsOf = (body: string): number =>
  splitQuoted(body)
    .quoted.split(/\s+/)
    .filter((word) => word.length > 0).length;
