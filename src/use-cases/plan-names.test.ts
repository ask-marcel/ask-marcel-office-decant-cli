import { describe, expect, it } from 'bun:test';
import { emptyPlanState, withTask } from '../domain/plan-state.ts';
import type { PlanState } from '../domain/plan-state.ts';
import type { PlanTask } from '../domain/planner.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createPlanReaderFake } from '../test-helpers/plan-reader-fake.ts';
import type { Labels, People } from './plan-names.ts';
import { boardShowsId, owedNames, readNames, showsId, unreadNames, withIdsShown } from './plan-names.ts';

const PLAN = { id: 'plan-1', title: 'Offsite 2026', groupId: 'group-1' };
const card = (id: string, over: Partial<PlanTask>): PlanTask => ({
  ...{ id, title: `Card ${id}`, bucketId: 'b-todo', orderHint: '1', percentComplete: 0, priority: 5 },
  ...{ start: '', due: '', completed: '', created: '', assigneeIds: [], labels: [], createdBy: 'Jane Doe', etag: 'W/"1"' },
  ...over,
});
const PLAIN = card('a', {});
const WITH_LABEL = card('b', { labels: ['category1'] });
const OF_SAM = card('c', { assigneeIds: ['u-ann', 'u-sam'] });

const KNOWN: Labels = { names: new Map([['category1', 'Urgent']]), known: true };
const NOT_ASKED: Labels = { names: new Map(), known: false };
const REFUSED: Labels = { ...NOT_ASKED, reason: 'throttled: too many requests' };
const NOBODY: People = { names: new Map(), unnamed: new Map() };
const SAM_REFUSED: People = { names: new Map([['u-ann', 'Ann Roy']]), unnamed: new Map([['u-sam', 'throttled: too many requests']]) };
const SAM_NOT_ASKED: People = { names: new Map(), unnamed: new Map([['u-sam', undefined]]) };

describe('the names of a plan that this run asked for in vain', () => {
  it('are one line for the labels when one card of several has a label, and none when no card has', () => {
    expect(unreadNames(PLAN, [PLAIN, WITH_LABEL], REFUSED, NOBODY)).toEqual([
      { id: 'labels', name: 'Offsite 2026', reason: 'the names of its labels could not be read: throttled: too many requests' },
    ]);
    expect(unreadNames(PLAN, [PLAIN], REFUSED, NOBODY)).toStrictEqual([]);
    expect(unreadNames(PLAN, [WITH_LABEL], NOT_ASKED, NOBODY)).toStrictEqual([]);
  });

  it('are one line for a person under the first card that has them, or under the plan when no card has', () => {
    const line = { id: 'person:u-sam', reason: 'the name of a person on this card could not be read: throttled: too many requests' };

    expect(unreadNames(PLAN, [PLAIN, OF_SAM], KNOWN, SAM_REFUSED)).toEqual([{ ...line, name: 'Card c' }]);
    expect(unreadNames(PLAN, [PLAIN], KNOWN, SAM_REFUSED)).toEqual([{ ...line, name: 'Offsite 2026' }]);
    expect(unreadNames(PLAN, [OF_SAM], KNOWN, SAM_NOT_ASKED)).toStrictEqual([]);
  });
});

describe('the names that a plan still needs', () => {
  it('are its labels as long as one card has a label and nobody has read them', () => {
    expect(owedNames([PLAIN, WITH_LABEL], NOT_ASKED, NOBODY)).toEqual(['labels']);
    expect(owedNames([PLAIN], NOT_ASKED, NOBODY)).toStrictEqual([]);
    expect(owedNames([WITH_LABEL], KNOWN, NOBODY)).toStrictEqual([]);
  });

  it('are the people shown by their id, asked for by this run or not', () => {
    expect(owedNames([OF_SAM], KNOWN, SAM_REFUSED)).toEqual(['person:u-sam']);
    expect(owedNames([OF_SAM], KNOWN, SAM_NOT_ASKED)).toEqual(['person:u-sam']);
  });
});

describe('the names that leave the ledger', () => {
  it('are the ones that were read, and the labels only when they were read', () => {
    const { names } = SAM_REFUSED;

    expect(readNames(KNOWN, { names, unnamed: new Map() })).toEqual(['labels', 'person:u-ann']);
    expect(readNames(REFUSED, SAM_REFUSED)).toEqual(['person:u-ann']);
    expect(readNames(NOT_ASKED, NOBODY)).toStrictEqual([]);
  });
});

describe('the notes of a copy that kept no names', () => {
  const stateOf = (file: string): PlanState => withTask(emptyPlanState(PLAN), 'c', { file, fingerprint: 'f', title: 'Card c' });
  const shownIn = async (file: string, texts: Readonly<Record<string, string>>, failRead = false): Promise<ReadonlyArray<string> | undefined> => {
    const files = createFilesFake({ texts });
    const unread = { ok: false as const, error: { kind: 'read-failed' as const, path: file, message: 'EIO' } };
    const deps = { files: { ...files, ...(failRead && { readText: async () => unread }) }, reader: createPlanReaderFake(), logger: createLoggerFake() };
    const state = await withIdsShown(deps, stateOf(file), [OF_SAM]);
    return state.tasks['c']?.unnamed;
  };

  it('say themselves which ids they show', async () => {
    expect(await shownIn('kb/c.md', { 'kb/c.md': 'assigned_to: [Ann Roy, u-sam]' })).toEqual(['u-sam']);
    expect(await shownIn('kb/c.md', { 'kb/c.md': 'assigned_to: [Ann Roy]' })).toBeUndefined();
  });

  it('can show each id when the disk does not give them, and none when they are gone', async () => {
    expect(await shownIn('kb/c.md', {}, true)).toEqual(['u-ann', 'u-sam']);
    expect(await shownIn('kb/c.md', {})).toBeUndefined();
  });
});

describe('an id in the copy that has a name now', () => {
  const NAMED: People = { names: new Map([['u-sam', 'Sam Lee']]), unnamed: new Map() };

  it('is found on a card when one of the ids it shows was named', () => {
    const record = { title: 'Card c', file: 'kb/c.md', fingerprint: 'f', unnamed: ['u-ann', 'u-sam'] };

    expect(showsId(record, NAMED)).toBe(true);
    expect(showsId(record, NOBODY)).toBe(false);
    expect(showsId(undefined, NAMED)).toBe(false);
  });

  it('is found on the board, but not when the name is the id itself, or when there is no board', async () => {
    const files = createFilesFake({ texts: { 'kb/_board.md': '| u-sam |', 'kb/_other.md': '| Sam Lee |' } });
    const two: People = { ...NAMED, names: new Map([['u-ann', 'Ann Roy'], ...NAMED.names]) };

    expect(await boardShowsId(files, 'kb/_board.md', two)).toBe(true);
    expect(await boardShowsId(files, 'kb/_other.md', two)).toBe(false);
    expect(await boardShowsId(files, 'kb/_board.md', { ...NAMED, names: new Map([['u-sam', 'u-sam']]) })).toBe(false);
    expect(await boardShowsId(files, 'kb/_none.md', two)).toBe(false);
  });
});
