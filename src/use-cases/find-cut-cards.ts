import { cardsOf, isRepaired, lacksPart } from '../domain/cut-files.ts';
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
