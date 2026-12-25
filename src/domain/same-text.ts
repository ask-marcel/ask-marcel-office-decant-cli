import { withoutJoinBlocks } from './join-block.ts';
import { unwrapSafelinks } from './safelink.ts';

// Whether a mail says what the invitation inside it says. A mail writes the same words with marks, links
// and breaks of its own, so the words are compared and not the letters. In doubt the answer is no: a text
// given twice costs a few lines, and a text left out by mistake is nowhere.

// A number keeps its sign and what stands between its digits, and a sign of money, of a sum or of a
// comparison counts as a word, as a symbol does: `-1.5` is not `15`, and `5 %` is not `5`. `<` and `>` count
// before a number only, for they also stand around addresses.
const WORDS = /[-−]?[\p{L}\p{M}\p{N}]+(?:[.,:/-](?=\p{N})[\p{L}\p{M}\p{N}]+)*/gu;
const SIGNS = /[\p{Sc}\p{So}%+#=±×÷≤≥≠]|[<>](?=\s?\p{N})/gu;
const asWord = (sign: string): string => ` sign${sign.codePointAt(0) ?? ''} `;

const wordsIn = (text: string): ReadonlyArray<string> => (text.replace(SIGNS, asWord).match(WORDS) ?? []).map((word) => word.replace(/^[-−](?!\p{N})/u, ''));

// A link whose text is its own address: `[address](address)` in a mail, `address<address>` in an
// invitation. An address longer than the bound is no address a person wrote, and is not looked at.
const LINKED = /\[([^[\]]{1,4000})\]\(([^()]{1,4000})\)/g;
const ADDRESSED = /(https?:\/\/[^\s<>]{1,4000})\s?<([^<>]{1,4000})>/g;
const once = (whole: string, text: string, address: string): string => (wordsIn(text).join(' ') === wordsIn(address).join(' ') ? address : whole);

type Read = { readonly words: ReadonlyArray<string>; readonly joinLinks: ReadonlyArray<string> };

// The lines about how to join are not compared, since each program writes its own. Their link is.
const read = (text: string): Read => {
  const joinLinks: string[] = [];
  const rest = withoutJoinBlocks(text, (joinUrl) => {
    joinLinks.push(joinUrl);
    return '';
  });
  return { words: wordsIn(rest.replace(LINKED, once).replace(ADDRESSED, once)), joinLinks };
};

const joined = (words: ReadonlyArray<string>): string => ` ${words.join(' ')} `;

// The address with nothing of a longer one after it.
const holdsAddress = (text: string, address: string): boolean =>
  text
    .split(address)
    .slice(1)
    .some((after) => /^(?:$|[\s)<>\]"'])/.test(after));

// A few words can stand in a long mail by chance, so a text as short as that never counts as said.
const TOO_FEW = 8;

// Whether the mail says the text, whose links Outlook no longer wraps.
export const sayingOf = (mail: string): ((text: string) => boolean) => {
  const plain = unwrapSafelinks(mail);
  const known = joined(read(plain).words);
  return (text) => {
    const { words, joinLinks } = read(text);
    return words.length >= TOO_FEW && known.includes(joined(words)) && joinLinks.every((link) => holdsAddress(plain, link));
  };
};
