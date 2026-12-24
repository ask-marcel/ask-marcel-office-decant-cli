import { describe, expect, it } from 'bun:test';
import type { Chosen, ChosenSource } from '../domain/chosen-sources.ts';
import { withSource } from '../domain/chosen-sources.ts';
import { NO_ACCESS_REASON } from '../domain/report.ts';
import type { Result } from '../domain/result.ts';
import { err, ok } from '../domain/result.ts';
import { sourceKey } from '../domain/sync-state.ts';
import type { FirstCopy } from './first-copy.ts';
import { openFirstCopy, stopsTheRun } from './first-copy.ts';
import type { StepError } from './ports/step-error.ts';
import type { SourceRun } from './sync-site.ts';

const [DAY_1, DAY_2, TODAY] = ['2026-10-12', '2026-10-13', '2026-10-14'];
const TWICE = { refused: [DAY_1, DAY_2], asked: DAY_2 };
const DENIED = { refused: [DAY_1, DAY_2, TODAY], asked: TODAY };
const SALES: ChosenSource = { kind: 'team', id: 'team-1', name: 'Sales', since: DAY_1 };
const SITE: ChosenSource = { kind: 'site', id: 'site-1', name: 'Projects', since: DAY_1 };
const BOARD: ChosenSource = { kind: 'plan', id: 'plan-1', name: 'Board', since: DAY_1 };
const [GENERAL, DEALS] = [
  { id: 'channel-1', name: 'General' },
  { id: 'channel-2', name: 'Deals' },
];

const BUSY: StepError = { step: 'listTasks', cause: 'throttled', message: 'HTTP 429', status: 429 };
const NO_ACCESS: StepError = { step: 'listTasks', cause: 'permanent', message: 'Access denied', status: 403 };
const GONE: StepError = { step: 'listTasks', cause: 'permanent', message: 'not here', status: 404 };

const NONE = { converted: 0, moved: 0, archived: 0, skipped: 0, failed: 0, queued: 0 };
const NO_NOTES = { skipped: [], failed: [], givenUp: [], archived: [] };
const runOf = (source: ChosenSource, over: Partial<SourceRun> = {}): SourceRun => ({
  ...{ id: sourceKey(source), kind: source.kind, source: source.name, summary: { ...NONE, converted: 2 }, notes: NO_NOTES },
  ...over,
});

type Opened = { readonly copy: FirstCopy; readonly saves: ReadonlyArray<Chosen> };
const opened = async (chosen: Partial<Chosen> = {}, dryRun = false, saved: Result<void, StepError> = ok(undefined)): Promise<Opened> => {
  const saves: Chosen[] = [];
  const store = {
    load: async () => ok({ sources: [], asked: [], ...chosen }),
    save: async (now: Chosen) => {
      saves.push(now);
      return saved;
    },
  };
  const copy = await openFirstCopy(store, TODAY, dryRun);
  if (!copy.ok) throw new Error(copy.error.message);
  return { copy: copy.value, saves };
};

describe('what stops a whole run', () => {
  it.each([
    ['a sign-in that ended', { cause: 'auth', message: 'x' }, true],
    ['a full disk', { cause: 'write-failed', message: 'ENOSPC: no space left' }, true],
    ['a quota that is used up', { cause: 'write-failed', message: 'EDQUOT' }, true],
    ['a disk that is read only', { cause: 'write-failed', message: 'EROFS' }, true],
    ['one file that cannot be written', { cause: 'write-failed', message: 'EACCES' }, false],
    ['a service that names a full disk', { cause: 'transient', message: 'ENOSPC' }, false],
  ])('%s', (_what, error, stops) => {
    expect(stopsTheRun({ step: 'sync', ...error })).toBe(stops);
  });
});

describe('what is written down of a choice', () => {
  it('is saved with the day of today, and not again when nothing changed', async () => {
    const { copy, saves } = await opened();
    const choose = (now: Chosen): Chosen => withSource(now, { kind: 'team', id: 'team-1', name: 'Sales' });

    expect(await copy.change(choose)).toEqual(ok(undefined));
    await copy.change((now) => now);

    expect(saves).toHaveLength(1);
    expect(copy.held()).toEqual({ sources: [{ kind: 'team', id: 'team-1', name: 'Sales', since: TODAY }], asked: [] });
  });

  it('is not saved by a dry run, which knows it all the same', async () => {
    const { copy, saves } = await opened({}, true);
    await copy.change((now) => withSource(now, SALES));

    expect([saves, copy.held().sources]).toEqual([[], [SALES]]);
  });

  it('has no people directory, not even one that an earlier version wrote down', async () => {
    const { copy, saves } = await opened({ sources: [{ kind: 'people', id: 'people', name: 'People' }, SALES] });

    expect([copy.held().sources, saves.length]).toEqual([[SALES], 1]);
    expect((await opened({ sources: [SALES] })).saves).toHaveLength(0);
  });

  it('stops the run at the start when the file cannot be read, or cannot be made clean', async () => {
    const unread: StepError = { step: 'loadChosen', cause: 'malformed', message: 'x' };
    const people = { sources: [{ kind: 'people' as const, id: 'people', name: 'People' }], asked: [] };

    expect(await openFirstCopy({ load: async () => err(unread), save: async () => ok(undefined) }, TODAY, false)).toEqual(err(unread));
    expect(await openFirstCopy({ load: async () => ok(people), save: async () => err(unread) }, TODAY, false)).toEqual(err(unread));
  });
});

describe('a source that is refused as a whole', () => {
  const settled = async (held: ChosenSource, error: StepError): Promise<{ readonly run?: SourceRun; readonly error?: StepError; readonly left?: ChosenSource }> => {
    const { copy } = await opened({ sources: [held] });
    const told = await copy.settle(held, err(error), async () => []);
    return { ...(told.ok ? told.value : {}), left: copy.held().sources[0] };
  };

  it('fails with the step, the message and the status, and stays missing', async () => {
    const { run, error, left } = await settled(BOARD, NO_ACCESS);
    const reason = 'failed at listTasks: Access denied (HTTP 403)';

    expect(run).toEqual(runOf(BOARD, { summary: { ...NONE, failed: 1 }, notes: { ...NO_NOTES, failed: [{ path: 'Board', reason }] } }));
    expect([error, left]).toEqual([NO_ACCESS, { ...BOARD, refused: [TODAY], asked: TODAY, reason }]);
  });

  it.each([
    [400, true],
    [404, true],
    [499, true],
    [399, false],
    [401, false],
    [408, false],
    [429, false],
    [500, false],
    [undefined, false],
  ])('counts the day for the status %p: %p', async (status, counts) => {
    const { left } = await settled(BOARD, { ...BUSY, message: 'x', status });

    expect(left?.refused).toEqual(counts ? [TODAY] : undefined);
  });

  it('is told as no access by its third day, one time', async () => {
    const third = await settled({ ...BOARD, ...TWICE }, NO_ACCESS);

    expect(third.run?.summary).toEqual({ ...NONE, skipped: 1 });
    expect(third.run?.notes).toEqual({ ...NO_NOTES, skipped: [{ path: 'Board', reason: NO_ACCESS_REASON, place: 'Board' }] });
    expect(third.error).toBeUndefined();
    expect(await settled({ ...BOARD, ...DENIED }, NO_ACCESS)).toEqual({ left: { ...BOARD, ...DENIED, reason: 'failed at listTasks: Access denied (HTTP 403)' } });
  });

  it('is told as given up when the refusal of the third day is not about access', async () => {
    const { run } = await settled({ ...BOARD, ...TWICE }, GONE);
    const reason = 'Microsoft refused it on three different days, so it is asked again only once a day: failed at listTasks: not here (HTTP 404)';
    const told = [{ path: 'Board', place: 'Board', reason }];

    expect([run?.summary, run?.notes]).toEqual([NONE, { ...NO_NOTES, givenUp: told, gaveUp: told }]);
  });

  it('says a sentence for the person with no step before it, and names an HTTP status only once', async () => {
    const plain = await settled(SITE, { step: 'sync', cause: 'choose-again', message: 'Choose again.' });
    const busy = await settled(BOARD, BUSY);

    expect([plain.left?.reason, busy.left?.reason]).toEqual(['Choose again.', 'failed at listTasks: HTTP 429']);
  });

  it('says only why the run stops when it stops', async () => {
    const signedOut: StepError = { step: 'listTasks', cause: 'auth', message: 'sign in again' };

    const { run, error } = await settled(BOARD, signedOut);

    expect([run, error]).toEqual([undefined, signedOut]);
  });

  it('that nobody had written down fails, and nothing is written', async () => {
    const { copy, saves } = await opened();

    expect(await copy.settle(BOARD, err(BUSY), async () => [])).toMatchObject({ ok: true, value: { run: { summary: { failed: 1 } }, error: BUSY } });
    expect(saves).toStrictEqual([]);
  });

  it('that has nothing of what was chosen goes, but not when more was chosen of it', async () => {
    const empty = (cause: string): StepError => ({ step: 'listDrives', cause, message: 'nothing' });

    expect((await settled({ ...SITE, parts: [] }, empty('no-library'))).left).toBeUndefined();
    expect((await settled({ ...SALES, parts: [] }, empty('no-channel'))).left).toBeUndefined();
    expect((await settled(SITE, empty('no-library'))).left).toEqual(SITE);
  });
});

describe('a wrong answer of the person', () => {
  const wrong = (step: string): StepError => ({ step, cause: 'bad-choice', message: 'choose by number' });

  it.each(['pickLibraries', 'pickChannels'])('to the question of %s leaves what was chosen before the run', async (step) => {
    const { copy } = await opened({ sources: [BOARD] });
    await copy.change((now) => withSource(now, SITE));

    expect(await copy.settle(SITE, err(wrong(step)), async () => [])).toMatchObject({ ok: true, value: { error: wrong(step), run: { summary: { failed: 1 } } } });
    expect(copy.held().sources).toEqual([BOARD]);
  });

  it.each(['pickLibraries', 'pickChannels'])('to the question of %s keeps a source that was missing before', async (step) => {
    const before = { ...SITE, parts: [DEALS] };
    const { copy } = await opened({ sources: [before] });
    await copy.change((now) => withSource(now, { ...SITE, parts: [GENERAL] }));
    await copy.settle(SITE, err(wrong(step)), async () => []);

    expect(copy.held().sources).toEqual([before]);
  });

  it('is told from a list of libraries that is refused: that one stays missing', async () => {
    const { copy } = await opened();
    await copy.change((now) => withSource(now, SITE));
    await copy.settle(SITE, err({ ...BUSY, step: 'pickLibraries' }), async () => []);

    expect(copy.held().sources).toMatchObject([{ id: SITE.id, reason: 'failed at pickLibraries: HTTP 429' }]);
  });

  it('that names no chat takes only this name out', async () => {
    const chat: ChosenSource = { kind: 'chats', id: 'chats#x', name: 'Chats (x)', since: TODAY };
    const { copy } = await opened({ sources: [BOARD] });
    await copy.change((now) => withSource(withSource(now, SITE), chat));
    await copy.settle(chat, err(wrong('findChat')), async () => []);

    expect(copy.held().sources).toEqual([BOARD, SITE]);
  });
});
