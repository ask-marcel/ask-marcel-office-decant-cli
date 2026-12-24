import { describe, expect, it } from 'bun:test';
import {
  UNREAD,
  clearAttempt,
  forgetAttempts,
  gaveUpNotes,
  givenUpNotes,
  heldAttempts,
  holdsCursor,
  isGivenUp,
  nextAttempt,
  parseAttempts,
  recordAttempt,
  triedReads,
  withRefusedDays,
} from './retry-ledger.ts';
import type { Attempt } from './retry-ledger.ts';

describe('counting the runs that tried an item and failed', () => {
  it('each run that fails on the same version adds a try, and a new version of the item starts the count over', () => {
    const first = nextAttempt(undefined, 'v1', 'Book the venue', 'write-failed: locked');
    const second = nextAttempt(first, 'v1', 'Book the venue', 'write-failed: still locked');
    const edited = nextAttempt(second, 'v2', 'Book the venue', 'write-failed: locked');

    expect(first).toEqual({ attempts: 1, version: 'v1', name: 'Book the venue', reason: 'write-failed: locked' });
    expect(second).toEqual({ attempts: 2, version: 'v1', name: 'Book the venue', reason: 'write-failed: still locked' });
    expect(edited.attempts).toBe(1);
  });

  it('an item is given up on after three runs on the same version, and tried again once the source changes it', () => {
    const third = nextAttempt(nextAttempt(nextAttempt(undefined, 'v1', 'A', 'r'), 'v1', 'A', 'r'), 'v1', 'A', 'r');

    expect(isGivenUp(nextAttempt(nextAttempt(undefined, 'v1', 'A', 'r'), 'v1', 'A', 'r'), 'v1')).toBe(false);
    expect(isGivenUp(third, 'v1')).toBe(true);
    expect(isGivenUp(third, 'v2')).toBe(false);
    expect(isGivenUp(undefined, 'v1')).toBe(false);
  });

  // No ledger at all is what a state with no failure holds, so a source that never failed keeps the
  // state it had before the ledger existed.
  it('a ledger holds what failed, and an item that worked leaves it, the ledger going when it is empty', () => {
    const ledger = recordAttempt(undefined, 't1', nextAttempt(undefined, 'v1', 'A', 'r'));
    const two = recordAttempt(ledger, 't2', nextAttempt(undefined, 'v1', 'B', 'r'));

    expect(Object.keys(two)).toEqual(['t1', 't2']);
    expect(clearAttempt(two, 't1')).toEqual({ t2: { attempts: 1, version: 'v1', name: 'B', reason: 'r' } });
    expect(clearAttempt(ledger, 't1')).toBeUndefined();
    expect(clearAttempt(undefined, 't1')).toBeUndefined();
  });

  // Every item still out of tries goes to the report of the whole run, on every run. A source's own
  // report is a log of runs and names an item once, in the run that gave up on it.
  it('the items given up on are named by what the report calls them, and the ones this run gave up on are told apart', () => {
    const out = (version: string): ReturnType<typeof nextAttempt> => ({ attempts: 3, version, name: 'Book the venue', reason: 'write-failed: locked' });
    const before = { t1: out('v1'), t2: { ...out('v1'), attempts: 2, name: 'Call the caterer' } };
    const after = { ...before, t2: { ...out('v1'), name: 'Call the caterer' }, t3: { ...out('v1'), attempts: 1, name: 'Print the badges' } };

    expect(givenUpNotes(after)).toEqual([
      { path: 'Book the venue', reason: 'write-failed: locked' },
      { path: 'Call the caterer', reason: 'write-failed: locked' },
    ]);
    expect(gaveUpNotes(before, after)).toEqual([{ path: 'Call the caterer', reason: 'write-failed: locked' }]);
    expect(gaveUpNotes(undefined, { t1: out('v2') })).toEqual([{ path: 'Book the venue', reason: 'write-failed: locked' }]);
    expect(gaveUpNotes({ t1: out('v1') }, { t1: out('v2') })).toEqual([{ path: 'Book the venue', reason: 'write-failed: locked' }]);
    expect(givenUpNotes(undefined)).toHaveLength(0);
  });

  it('a ledger read back keeps every entry it can trust and drops the rest, and none at all is no ledger', () => {
    const raw = { t1: { attempts: 2, version: 'v1', name: 'A', reason: 'r' }, t2: { attempts: '2' }, t3: 'odd', t4: { attempts: 1, version: 'v1', name: 'B' } };

    expect(parseAttempts(raw)).toEqual({ t1: { attempts: 2, version: 'v1', name: 'A', reason: 'r' } });
    expect(parseAttempts({})).toBeUndefined();
    expect(parseAttempts(undefined)).toBeUndefined();
    expect(parseAttempts([1])).toBeUndefined();
  });

  it('an entry with any field of another kind is dropped, and a count of refused runs is read back only as a number', () => {
    const whole = { attempts: 1, version: 'v1', name: 'A', reason: 'r' };

    for (const wrong of [{ attempts: '1' }, { version: 1 }, { name: 1 }, { reason: 1 }]) expect(parseAttempts({ t1: { ...whole, ...wrong } })).toBeUndefined();
    expect(parseAttempts({ t1: { ...whole, refused: 2 } })).toStrictEqual({ t1: { ...whole, refused: 2 } });
    expect(parseAttempts({ t1: { ...whole, refused: '2' } })).toStrictEqual({ t1: whole });
  });

  // A profile or a section listing is read on every run, so it cannot be left alone like a document:
  // after three runs it is still read, but no longer named as a failure, and its count stays put.
  it('a thing read on every run is counted while it fails, given up after three runs without moving again, and cleared once read', () => {
    const jane = { id: 'jane', name: 'Jane Doe', reason: 'no such user' };
    const first = triedReads(undefined, [], [jane]);
    const third = triedReads(triedReads(first.retry, [], [jane]).retry, [], [jane]);
    const fourth = triedReads(third.retry, ['dana'], [jane]);

    expect(first).toEqual({
      retry: { jane: { attempts: 1, version: UNREAD, name: 'Jane Doe', reason: 'no such user' } },
      tried: 1,
      failed: [{ path: 'Jane Doe', reason: 'no such user' }],
    });
    expect(third.tried).toBe(1);
    expect(third.failed).toHaveLength(0);
    expect(fourth).toEqual({ retry: third.retry, tried: 0, failed: [] });
    expect(triedReads(third.retry, ['jane'], []).retry).toBeUndefined();
  });

  it('a thing read again is cleared only when it was counted as unread, not when it failed in another way', () => {
    const written = recordAttempt(undefined, 'jane', nextAttempt(undefined, 'fingerprint-1', 'Jane Doe', 'write-failed'));

    expect(triedReads(written, ['jane'], []).retry).toEqual(written);
  });
});

describe('forgetting the tries of an item the source no longer holds', () => {
  const tries = { attempts: 3, version: 'v1', name: 'Budget', reason: 'locked' };
  const ledger = { kept: tries, gone: { ...tries, name: 'Old budget' } };

  it('a source read whole keeps the tries of what it still holds and forgets the rest', () => {
    expect(heldAttempts(ledger, new Set(['kept']))).toEqual({ kept: tries });
    expect(heldAttempts(ledger, new Set())).toBeUndefined();
  });

  it('a source read as changes forgets what the changes say is gone', () => {
    expect(forgetAttempts(ledger, ['gone'])).toEqual({ kept: tries });
    expect(forgetAttempts(ledger, ['gone', 'kept'])).toBeUndefined();
  });

  // The same ledger, not an equal copy: a run that forgot nothing has nothing to save.
  it('a ledger that loses nothing is handed back as it was', () => {
    expect(heldAttempts(ledger, new Set(['kept', 'gone']))).toBe(ledger);
    expect(forgetAttempts(ledger, ['elsewhere'])).toBe(ledger);
    expect(heldAttempts(undefined, new Set(['kept']))).toBeUndefined();
  });
});

describe('the cursor of a source, while an item fails', () => {
  const failing = (versions: ReadonlyArray<string>): ReturnType<typeof nextAttempt> | undefined =>
    versions.reduce<ReturnType<typeof nextAttempt> | undefined>((known, version) => nextAttempt(known, version, 'A', 'r'), undefined);
  const held = (versions: ReadonlyArray<string>): boolean => {
    const known = failing(versions);
    return holdsCursor(known === undefined ? undefined : { a: known }, { a: nextAttempt(known, 'v9', 'A', 'r') });
  };

  it('waits for the first three runs, and for no later one', () => {
    expect([held([]), held(['v1']), held(['v1', 'v1']), held(['v1', 'v1', 'v1'])]).toEqual([true, true, true, false]);
  });

  it('counts the runs of an item that has another version in each of them', () => {
    expect(held(['v1', 'v2'])).toBe(true);
    expect(held(['v1', 'v2', 'v3'])).toBe(false);
    expect(failing(['v1', 'v2', 'v2'])).toStrictEqual({ attempts: 2, version: 'v2', name: 'A', reason: 'r', runs: 3 });
  });

  it('does not wait for an item that this run did not try, nor for an empty ledger', () => {
    const known = { attempts: 1, version: 'v1', name: 'A', reason: 'r' };

    expect(holdsCursor({ a: known }, { a: known })).toBe(false);
    expect(holdsCursor({ a: known }, undefined)).toBe(false);
  });

  it('keeps the count of the runs on the disk', () => {
    const known = { attempts: 1, version: 'v3', name: 'A', reason: 'r', runs: 3 };

    expect(parseAttempts({ a: known, b: { ...known, runs: 'x' } })).toStrictEqual({ a: known, b: { attempts: 1, version: 'v3', name: 'A', reason: 'r' } });
  });
});

describe('the days on which a channel refused the search for a post, read back', () => {
  it('are kept for each channel, and only when they are text', () => {
    const known = { attempts: 3, version: 'v', name: 'General/Launch', reason: 'busy' };

    expect(parseAttempts({ a: { ...known, searchRefused: { c1: '2026-09-11', c2: 5 } }, b: { ...known, searchRefused: 'c1' } })).toStrictEqual({
      a: { ...known, searchRefused: { c1: '2026-09-11' } },
      b: known,
    });
  });
});

describe('the channels searched for a post, read back', () => {
  it('are kept, and what is no id is left out', () => {
    const known = { attempts: 3, version: 'v1', name: 'General/A', reason: 'r' };

    expect(parseAttempts({ a: { ...known, searched: ['c1', 5] }, b: { ...known, searched: 'c1' } })).toStrictEqual({ a: { ...known, searched: ['c1'] }, b: known });
  });
});

describe('counting the days of a refusal that does not pass by itself', () => {
  const tried = (attempts: number, version = 'v1'): Attempt => ({ attempts, version, name: 'A', reason: 'permanent: accessDenied' });
  const [FIRST, SECOND, THIRD] = ['2026-09-10', '2026-09-11', '2026-09-12'] as const;

  it('is out of tries, with no later day, on the third day, however few tries there were', () => {
    const once = withRefusedDays(undefined, tried(1), FIRST);
    const twice = withRefusedDays(once, tried(1), SECOND);

    expect(once).toEqual({ ...tried(1), refusedOn: [FIRST] });
    expect(withRefusedDays(twice, tried(1), THIRD)).toEqual({ ...tried(3), asked: '9999-12-31', refusedOn: [FIRST, SECOND, THIRD] });
    expect(withRefusedDays(twice, tried(5), THIRD).attempts).toBe(5);
  });

  it('counts a day one time, keeps the days over another refusal, and forgets them at a new version', () => {
    const once = withRefusedDays(undefined, tried(1), FIRST);

    expect(withRefusedDays(once, tried(2), FIRST).refusedOn).toEqual([FIRST]);
    expect(withRefusedDays(once, tried(2), undefined).refusedOn).toEqual([FIRST]);
    expect(withRefusedDays(once, tried(1, 'v2'), SECOND).refusedOn).toEqual([SECOND]);
    expect(withRefusedDays(undefined, tried(1), undefined)).toStrictEqual(tried(1));
  });

  it('is read back from the state with its days, and with no other value', () => {
    expect(parseAttempts({ a: { ...tried(1), refusedOn: [FIRST, 7] }, b: { ...tried(1), refusedOn: 'no' } })).toStrictEqual({
      a: { ...tried(1), refusedOn: [FIRST] },
      b: tried(1),
    });
  });
});
