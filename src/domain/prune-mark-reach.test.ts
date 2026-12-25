import { describe, expect, it } from 'bun:test';
import type { PruneMark } from './prune-mark.ts';
import { partsOf, pruneMarkOf, reachingBack, withPruneMark, withReachNoted } from './prune-mark.ts';

const MARKED: PruneMark = { prunedBefore: '2026-11-25' };

describe('an earlier day and the mark of a prune', () => {
  it('takes the mark away one time, and a prune after that counts again', () => {
    const first = reachingBack(MARKED, { a: '2026-11-20', b: '2026-08-01' }, '2026-08-01');
    expect(first).toEqual({ reachedBack: { a: '2026-08-01' } });

    const pruned = withPruneMark(first, '2026-11-26', []);
    expect(reachingBack(pruned, { a: '2026-11-20', b: '2026-08-01' }, '2026-08-01')).toBe(pruned);
  });

  it('takes it away again for a day that is still earlier, for everything, and for another part', () => {
    const state: PruneMark = { ...MARKED, reachedBack: { a: '2026-08-01' } };

    expect(reachingBack(state, { a: '2026-11-20' }, '2026-07-31')).toEqual({ reachedBack: { a: '2026-07-31' } });
    expect(reachingBack(state, { a: '2026-11-20' }, undefined)).toEqual({ reachedBack: { a: '' } });
    expect(reachingBack(state, { b: '2026-11-20' }, '2026-08-01')).toEqual({ reachedBack: { a: '2026-08-01', b: '2026-08-01' } });
  });

  it('leaves it for a later day, and keeps the earliest day', () => {
    const state: PruneMark = { ...MARKED, reachedBack: { a: '2026-08-01' } };

    expect(reachingBack(state, { a: '2026-11-20' }, '2026-09-01')).toBe(state);
  });

  it('forgets the day when the part was read back to it, so the same day given later counts', () => {
    const state: PruneMark = { ...MARKED, reachedBack: { a: '2026-08-01', b: '2026-08-01' } };

    expect(reachingBack(state, { a: '2026-08-01' }, '2026-08-01')).toEqual({ ...MARKED, reachedBack: { b: '2026-08-01' } });
    expect(reachingBack({ ...MARKED, reachedBack: { a: '2026-08-01' } }, { a: '2026-08-01' }, '2026-08-01').reachedBack).toBeUndefined();
  });

  it('leaves a part never read, one read whole, and a state with nothing to forget', () => {
    expect(reachingBack(MARKED, { a: undefined }, '2026-08-01')).toBe(MARKED);
    expect(reachingBack(MARKED, {}, '2026-08-01')).toBe(MARKED);
  });

  it('is noted by a prune for each part that is not read back to the kept day, and takes an older mark away', () => {
    const parts = partsOf({ a: { since: '2026-11-20' }, b: { since: '2026-08-01' }, c: {} });

    expect(withReachNoted(MARKED, parts, { since: '2026-08-01' })).toEqual({ reachedBack: { a: '2026-08-01' } });
    expect(withReachNoted(MARKED, parts, { since: undefined })).toEqual({ reachedBack: { a: '', b: '' } });
    const known: PruneMark = { ...MARKED, reachedBack: { a: '2026-08-01' } };
    expect(withReachNoted(known, parts, { since: '2026-08-01' })).toBe(known);
    expect(withReachNoted(MARKED, parts, undefined)).toBe(MARKED);
  });

  it('is read from the state with its days only', () => {
    expect(pruneMarkOf({ reachedBack: { a: '2026-08-01', b: 3 } })).toStrictEqual({ reachedBack: { a: '2026-08-01' } });
    expect(pruneMarkOf({ reachedBack: 'a' })).toStrictEqual({});
  });
});
