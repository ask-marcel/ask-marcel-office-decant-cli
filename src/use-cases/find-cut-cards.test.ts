import { describe, expect, it } from 'bun:test';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import { err } from '../domain/result.ts';
import { countRepairedCards, findCutCards } from './find-cut-cards.ts';

const card = (name: string): string => `kb/_attachments/${name}.md`;
const CUT = 'Yes.\n\n[Quoted reply chain removed — pass --keep-quoted true to include it]\n';

const holding = (): Parameters<typeof findCutCards>[0] => {
  const files = createFilesFake({ texts: { [card('Cut.msg')]: CUT, [card('Whole.msg')]: 'Yes.', [card('Locked.msg')]: CUT } });
  return { readText: async (path) => (path === card('Locked.msg') ? err({ kind: 'read-failed', path, message: 'locked' }) : files.readText(path)) };
};

describe('the cards that version 0.3.0 cut', () => {
  it('are found by what they say, and one that the disk does not give now counts as one', async () => {
    const names = ['Cut.msg', 'Whole.msg', 'Locked.msg', 'Gone.msg'];

    expect([...(await findCutCards(holding(), names.map(card)))]).toEqual([
      [card('Cut.msg'), CUT],
      [card('Locked.msg'), undefined],
    ]);
  });

  it('are counted when their words are better now, not when the disk does not give them or they are still cut', async () => {
    const cards = new Map([card('Cut.msg'), card('Whole.msg'), card('Locked.msg'), card('Gone.msg')].map((path) => [path, CUT] as const));

    expect(await countRepairedCards(holding(), cards, { before: [], now: [] })).toBe(1);
    expect(await countRepairedCards(holding(), new Map([[card('Whole.msg'), undefined]]), { before: [], now: [] })).toBe(0);
  });
});
