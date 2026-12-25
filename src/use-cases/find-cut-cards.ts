import { cardsOf, fileOf, isRepaired, lacksPart } from '../domain/cut-files.ts';
import type { HeldFiles } from '../domain/cut-files.ts';
import type { Files } from './ports/files.ts';

type Reading = Pick<Files, 'readText'>;

// The cards to ask for again, each with the text it has: none for one that the disk did not give.
export type CutCards = ReadonlyMap<string, string | undefined>;

// The cards that lack a part of their file, by what version 0.3.0 left in them. It reads the disk and makes no call.
// A card that the disk does not give now counts as one, since nobody can tell.
export const findCutCards = async (files: Reading, held: ReadonlyArray<string>): Promise<CutCards> => {
  const all = new Set(held);
  const cut = new Map<string, string | undefined>();
  for (const card of cardsOf(held)) {
    const text = await files.readText(card);
    if (text.ok && lacksPart(card, text.value, all)) cut.set(card, text.value);
    if (!text.ok && text.error.kind !== 'not-found') cut.set(card, undefined);
  }
  return cut;
};

// How many of these cards are better now. One that the disk did not give before is not told as one: it was maybe whole.
export const countRepairedCards = async (files: Reading, cards: CutCards, held: HeldFiles): Promise<number> => {
  let repaired = 0;
  for (const [card, before] of cards) {
    if (before === undefined) continue;
    const text = await files.readText(card);
    if (text.ok && isRepaired({ card, before, now: text.value }, held)) repaired += 1;
  }
  return repaired;
};

// The notes that belong to a card: its own, and those of the files that a zip or a saved mail unpacked into its folder.
const notesOf = (card: string, held: ReadonlyArray<string>): ReadonlyArray<string> => {
  const file = fileOf(card);
  return [card, ...held.filter((path) => path.startsWith(`${file.slice(0, file.lastIndexOf('.'))}/`))];
};

// A mail, an event or a day of a chat that failed before: its own note, and the files it holds.
export type TriedNote = { readonly note: string; readonly files: ReadonlyArray<string> };

// The notes that a repair still has to write among these: those of each card that lacks a part, and the note that names the
// card, which is written again with it.
export const notesToRepair = async (files: Reading, tried: ReadonlyArray<TriedNote>): Promise<ReadonlyArray<string>> => {
  const named: string[] = [];
  for (const one of tried) {
    const cards = [...(await findCutCards(files, one.files)).keys()];
    if (cards.length > 0) named.push(one.note, ...cards.flatMap((card) => notesOf(card, one.files)));
  }
  return named;
};
