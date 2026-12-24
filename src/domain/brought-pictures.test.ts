import { describe, expect, it } from 'bun:test';
import { picturesMarkOf } from './brought-pictures.ts';

describe('the mark of a source whose pictures were looked for', () => {
  it('reads back whole, done or with the cards that are left', () => {
    expect(picturesMarkOf({ picturesBrought: true })).toEqual({ picturesBrought: true });
    expect(picturesMarkOf({ picturesOwed: { tries: 1, cards: ['a.md'] } })).toEqual({ picturesOwed: { tries: 1, cards: ['a.md'] } });
  });

  it.each([
    ['nothing', {}],
    ['a mark that is no yes', { picturesBrought: 'yes' }],
    ['a list in the place of the record', { picturesOwed: ['a.md'] }],
    ['no record', { picturesOwed: null }],
    ['no number of tries', { picturesOwed: { cards: ['a.md'] } }],
    ['no list of cards', { picturesOwed: { tries: 1, cards: 'a.md' } }],
  ])('is no mark with %s, so the pass starts from its beginning', (_, raw) => {
    expect(picturesMarkOf(raw)).toStrictEqual({});
  });

  it('reads back the files that no report named yet, also beside a mark that is done, and drops what is no entry', () => {
    const large = { path: 'a.xlsx', reason: 'large' };

    expect(picturesMarkOf({ picturesBrought: true, picturesToName: { skipped: [large, null, 'a', { path: 'b' }, { reason: 'c' }], givenUp: 7 } })).toStrictEqual({
      picturesBrought: true,
      picturesToName: { skipped: [large], givenUp: [] },
    });
    expect(picturesMarkOf({ picturesToName: { givenUp: [large] } })).toStrictEqual({ picturesToName: { skipped: [], givenUp: [large] } });
    expect([null, 'x', { skipped: [], givenUp: [] }].map((picturesToName) => picturesMarkOf({ picturesToName }))).toStrictEqual([{}, {}, {}]);
  });

  it('drops a card that is no path', () => {
    expect(picturesMarkOf({ picturesOwed: { tries: 2, cards: ['a.md', 7] } })).toEqual({ picturesOwed: { tries: 2, cards: ['a.md'] } });
  });
});
