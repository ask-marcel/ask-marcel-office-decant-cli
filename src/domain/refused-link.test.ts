import { describe, expect, it } from 'bun:test';
import { isDue, keyOf, parseRefusedLinks, refusedNow, refusedOn, serializeRefusedLinks } from './refused-link.ts';
import { problemLines } from './problem-row.ts';
import { NO_ACCESS_REASON, withLastRead, withPerhapsLastRead } from './report.ts';
import type { RefusedLink } from './refused-link.ts';

const ITEM = { driveId: 'b!one', itemId: '01ABC' };
const ADDRESS = { url: 'https://contoso.sharepoint.com/x' };
const entry = (over: Partial<RefusedLink> = {}): RefusedLink => ({ where: 't1', link: ITEM, days: 1, asked: '2026-09-10', ...over });

describe('the linked files that a source refused', () => {
  it('are due on a later day, until they were refused on three days', () => {
    expect(isDue(entry(), '2026-09-10')).toBe(false);
    expect(isDue(entry(), '2026-09-11')).toBe(true);
    expect(isDue(entry({ days: 2 }), '2026-09-11')).toBe(true);
    expect(isDue(entry({ days: 3 }), '2026-09-11')).toBe(false);
  });

  it('count one refusal a day, and no more than three', () => {
    expect(refusedOn(entry(), '2026-09-10')).toEqual(entry());
    expect(refusedOn(entry(), '2026-09-11')).toEqual(entry({ days: 2, asked: '2026-09-11' }));
    expect(refusedOn(entry({ days: 3 }), '2026-09-11')).toEqual(entry({ days: 3, asked: '2026-09-11' }));
  });

  it('keep their days when the note is written again, each one time, and those that opened leave the list', () => {
    const other = entry({ where: 't2' });
    const known = [entry(), entry({ link: ADDRESS }), other];

    expect(refusedNow(known, 't1', [ITEM, ITEM, { driveId: 'b!one', itemId: '01NEW' }], '2026-09-11')).toEqual([
      other,
      entry({ days: 2, asked: '2026-09-11' }),
      entry({ link: { driveId: 'b!one', itemId: '01NEW' }, asked: '2026-09-11' }),
    ]);
    expect(refusedNow(known, 't1', [ADDRESS], '2026-09-10')).toEqual([other, entry({ link: ADDRESS })]);
  });

  it('are kept under the drive and the item, or under the address, in a file with a version', () => {
    expect([keyOf(ITEM), keyOf(ADDRESS)]).toEqual(['b!one:01ABC', 'https://contoso.sharepoint.com/x']);
    expect(serializeRefusedLinks([])).toBe('{\n  "version": 1,\n  "links": []\n}\n');
  });

  it('are read back as they were written, without an entry that is not whole', () => {
    const links = [entry(), entry({ link: ADDRESS })];
    expect(parseRefusedLinks(JSON.parse(serializeRefusedLinks(links)))).toEqual(links);

    const broken = [
      undefined,
      { where: 't1', days: 1, asked: '2026-09-10' },
      { ...entry(), where: 1 },
      { ...entry(), days: '1' },
      { ...entry(), asked: 1 },
      { ...entry(), link: 'x' },
      { ...entry(), link: { driveId: 'b' } },
      { ...entry(), link: { itemId: 'i' } },
    ];
    expect(parseRefusedLinks({ links: [...broken, entry()] })).toEqual([entry()]);
    for (const raw of [undefined, null, [], 'x', { links: {} }]) expect(parseRefusedLinks(raw)).toHaveLength(0);
  });
});

describe('a refused file of which a copy stays', () => {
  it('is still a row of the kind no access, with the word on its copy', () => {
    for (const reason of [withLastRead(NO_ACCESS_REASON), withPerhapsLastRead(NO_ACCESS_REASON)]) {
      const notes = { skipped: [{ path: 'Venue.docx', reason }], failed: [], givenUp: [], archived: [] };

      const rows = problemLines('2026-11-17T09:00:02.123Z', [{ kind: 'mailbox', source: 'Mailbox', notes }]).map((line) => JSON.parse(line));

      expect(rows).toMatchObject([{ list: 'no-access', item: 'Venue.docx', kind: 'accessDenied', message: reason }]);
    }
  });
});
