import { describe, expect, it } from 'bun:test';
import type { Asked, Chosen, ChosenSource } from '../domain/chosen-sources.ts';
import { withSource } from '../domain/chosen-sources.ts';
import { PEOPLE_COMMAND } from '../domain/people-state.ts';
import { NO_ACCESS_REASON } from '../domain/report.ts';
import type { Result } from '../domain/result.ts';
import { err, ok } from '../domain/result.ts';
import { sourceKey } from '../domain/sync-state.ts';
import type { FirstCopy, PartRefusal } from './first-copy.ts';
import { NO_FIRST_COPY, askedKey, lostParts, openFirstCopy, refusedParts, resolvedAsk, stopsTheRun } from './first-copy.ts';
import type { StepError } from './ports/step-error.ts';
import type { RefusedPart, SourceRun } from './sync-site.ts';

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
const EVERY_PLAN: Asked = { kind: 'plan', name: 'every plan', since: DAY_1, ask: { every: ['plan'] } };
const [NORTH, SOUTH] = [
  { id: 'group-1', name: 'North' },
  { id: 'group-2', name: 'South' },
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

const refusedRun = (source: ChosenSource, ...refused: ReadonlyArray<RefusedPart>): SourceRun => {
  const failed = refused.map(({ id, message }) => ({ path: [GENERAL, DEALS].find((part) => part.id === id)?.name ?? id, reason: message }));
  return runOf(source, { refusedParts: refused, summary: { ...NONE, converted: 2, failed: failed.length }, notes: { ...NO_NOTES, failed } });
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

describe('a source that was synced', () => {
  it('stops the run when the list cannot be written after it', async () => {
    const unwritten: StepError = { step: 'saveChosen', cause: 'write-failed', message: 'EIO' };
    const { copy } = await opened({ sources: [BOARD] }, false, err(unwritten));

    expect(await copy.settle(BOARD, ok(runOf(BOARD)), async () => [])).toEqual(err(unwritten));
  });

  it('leaves the list, except a site or a team whose libraries nobody wrote down', async () => {
    const { copy } = await opened({ sources: [BOARD, SITE, SALES] });
    const run = runOf(BOARD);

    expect(await copy.settle(BOARD, ok(run), async () => [])).toEqual(ok({ run, unlisted: undefined }));
    await copy.settle(SITE, ok(runOf(SITE)), async () => []);
    await copy.settle(SALES, ok(runOf(SALES)), async () => []);
    expect(copy.held().sources).toEqual([SITE, SALES]);
  });

  it('that nobody waited for gives its run as it is', async () => {
    const { copy } = await opened();

    expect(await copy.settle(BOARD, ok(runOf(BOARD)), async () => [])).toEqual(ok({ run: runOf(BOARD) }));
  });

  it('misses only the channels that did not come, and leaves the list with the last one', async () => {
    const { copy } = await opened({ sources: [{ ...SALES, parts: [GENERAL, DEALS] }] });
    await copy.settle(SALES, ok(runOf(SALES)), async () => [GENERAL.id]);
    expect(copy.missing()).toEqual(['Sales (Deals)']);

    await copy.settle(SALES, ok(runOf(SALES)), async () => [GENERAL.id, DEALS.id]);
    expect([copy.held().sources, copy.missing()]).toStrictEqual([[], []]);
  });
});

describe('a channel or a library that is refused in a run', () => {
  const partSettled = async (held: ChosenSource, refused: RefusedPart): Promise<{ readonly run: SourceRun | undefined; readonly left: ChosenSource | undefined }> => {
    const { copy } = await opened({ sources: [held] });
    const told = await copy.settle(held, ok(refusedRun(held, refused)), async () => []);
    return { run: told.ok ? told.value.run : undefined, left: copy.held().sources[0] };
  };
  const denied: RefusedPart = { id: GENERAL.id, status: 403, message: 'Access denied' };

  it('has one row, with its own reason and the ids of its team', async () => {
    const { run, left } = await partSettled({ ...SALES, parts: [GENERAL, DEALS] }, denied);
    const reason = 'its posts could not be listed: Access denied (HTTP 403)';

    expect(run?.summary).toEqual({ ...NONE, converted: 2, failed: 1 });
    expect(run?.notes.failed).toEqual([{ path: 'General', reason, place: 'General', teamId: 'team-1', channelId: 'channel-1' }]);
    expect(left?.parts).toEqual([{ ...GENERAL, refused: [TODAY], asked: TODAY, reason }, DEALS]);
  });

  it('of a site has no ids of a team, and says that its documents could not be listed', async () => {
    const { run } = await partSettled({ ...SITE, parts: [GENERAL] }, { id: GENERAL.id, message: 'busy' });

    expect(run?.notes.failed).toEqual([{ path: 'General', reason: 'its documents could not be listed: busy', place: 'General' }]);
  });

  it('is told as no access by the third day, and then no more', async () => {
    const third = await partSettled({ ...SALES, parts: [{ ...GENERAL, ...TWICE }] }, denied);
    const later = await partSettled({ ...SALES, parts: [{ ...GENERAL, ...DENIED }] }, denied);

    expect(third.run?.summary).toEqual({ ...NONE, converted: 2, skipped: 1 });
    expect(third.run?.notes.skipped).toMatchObject([{ path: 'General', reason: NO_ACCESS_REASON }]);
    expect([later.run?.summary, later.run?.notes]).toEqual([{ ...NONE, converted: 2 }, NO_NOTES]);
  });

  it('takes its own row out of the skipped ones too, and leaves the others', async () => {
    const other = { path: 'Deals/plan.docx', reason: 'too large' };
    const { copy } = await opened({ sources: [{ ...SALES, parts: [{ ...GENERAL, ...DENIED }] }] });
    const run = runOf(SALES, {
      refusedParts: [denied],
      summary: { ...NONE, skipped: 2, failed: 1 },
      notes: { ...NO_NOTES, skipped: [{ path: 'General', reason: 'x' }, other], failed: [other] },
    });
    const told = await copy.settle(SALES, ok(run), async () => []);

    expect(told.ok && told.value.run).toMatchObject({ summary: { ...NONE, skipped: 1, failed: 1 }, notes: { skipped: [other], failed: [other] } });
  });
});

describe('a list that is refused beside a source that was synced', () => {
  type Told = { readonly run?: SourceRun; readonly unlisted?: StepError };
  const beside = async (held: ChosenSource, error: StepError): Promise<{ readonly told: Told; readonly left: ChosenSource | undefined }> => {
    const { copy } = await opened({ sources: [held] });
    const told = await copy.settle(held, ok({ ...runOf(held), unlisted: error }), async () => []);
    return { told: told.ok ? told.value : {}, left: copy.held().sources[0] };
  };
  const more: ChosenSource = { ...SITE, parts: [], unlisted: true };

  it('is one failure of the run, and stays to be read', async () => {
    const { told, left } = await beside(more, NO_ACCESS);
    const reason = 'failed at listTasks: Access denied (HTTP 403)';

    expect(told).toEqual({
      run: runOf(SITE, { summary: { ...NONE, converted: 2, failed: 1 }, notes: { ...NO_NOTES, failed: [{ path: 'Projects', reason, place: 'Projects' }] } }),
      unlisted: NO_ACCESS,
    });
    expect(left).toEqual({ ...more, refused: [TODAY], asked: TODAY, reason });
  });

  it('is told as no access on the third day, not on the screen, and then no more', async () => {
    const third = await beside({ ...more, ...TWICE }, NO_ACCESS);
    const later = await beside({ ...more, ...DENIED }, NO_ACCESS);

    expect(third.told).toMatchObject({ run: { summary: { skipped: 1, failed: 0 } } });
    expect([third.told.unlisted, later.told]).toEqual([undefined, { run: runOf(SITE), unlisted: undefined }]);
  });
});

describe('the people directory', () => {
  it('names the command that asks for it again when it is refused, and no other source does', async () => {
    const people: ChosenSource = { kind: 'people', id: 'people', name: 'People' };
    const told = await Promise.all([people, BOARD].map(async (source) => NO_FIRST_COPY.settle(source, err(BUSY), async () => [])));

    expect(told.map((one) => one.ok && one.value.run?.notes.askAgain)).toEqual([PEOPLE_COMMAND, undefined]);
  });
});

describe('a list of sources that is refused', () => {
  it('has a key that no source and no other list has', () => {
    expect(askedKey(EVERY_PLAN)).toBe('asked:{"every":["plan"]}');
  });

  it('is named after the folder of its kind, and stays with the reason', async () => {
    const { copy } = await opened();
    const told = await copy.refuse(EVERY_PLAN, BUSY);

    expect(told).toMatchObject({ ok: true, value: { error: BUSY, run: { id: askedKey(EVERY_PLAN), kind: 'plan', source: 'Planner', notes: { failed: [{ path: 'Planner' }] } } } });
    expect(copy.held().asked).toEqual([{ ...EVERY_PLAN, reason: 'failed at listTasks: HTTP 429' }]);
  });

  it('has the name that the person gave when it is one source', async () => {
    const { copy } = await opened();
    const told = await copy.refuse({ kind: 'plan', name: 'the plan Board', ask: { plan: 'Board' } }, BUSY);

    expect(told).toMatchObject({ ok: true, value: { run: { source: 'the plan Board' } } });
  });
});

describe('what no run of today named', () => {
  it('has a failed run of its own, or a row in the run of its source, and each row one time', async () => {
    const held = { ...SALES, parts: [{ ...GENERAL, reason: 'its posts could not be listed: HTTP 429' }, DEALS] };
    const { copy } = await opened({ sources: [held, BOARD], asked: [EVERY_PLAN, { ...EVERY_PLAN, ask: { every: ['x'] }, of: [NORTH] }] });
    const notYet = 'failed at sync: not in the copy yet, and this run did not ask for it; the next update does';
    const ran = runOf(SALES, { summary: { ...NONE, failed: 1 }, notes: { ...NO_NOTES, failed: [{ path: 'Deals', reason: 'busy' }] } });
    const [sales, site, everyPlan, ofNorth, board, ...rest] = copy.named([ran, runOf(SITE)]);

    expect(sales?.notes.failed).toEqual([
      { path: 'Deals', reason: 'busy' },
      { path: 'General', reason: 'its posts could not be listed: HTTP 429', place: 'General' },
    ]);
    expect([sales?.summary.failed, site]).toEqual([2, runOf(SITE)]);
    expect(everyPlan?.notes.failed).toEqual([{ path: 'Planner', reason: notYet }]);
    expect(ofNorth?.notes.failed).toEqual([{ path: 'North', reason: notYet, place: 'North' }]);
    expect(board).toEqual(runOf(BOARD, { summary: { ...NONE, failed: 1 }, notes: { ...NO_NOTES, failed: [{ path: 'Board', reason: notYet }] } }));
    expect(rest).toStrictEqual([]);
    expect(copy.missing()).toEqual(['every plan', 'every plan (North)', 'Sales (General, Deals)', 'Board']);
  });

  it('is nothing for what has no access', async () => {
    const { copy } = await opened({ sources: [{ ...BOARD, ...DENIED }], asked: [{ ...EVERY_PLAN, ...DENIED }] });

    expect([copy.named([]), copy.missing()]).toStrictEqual([[], []]);
  });
});

describe('the groups whose own list is refused', () => {
  const refusal = (part: PartRefusal['part'], status?: number): PartRefusal => ({ part, step: 'listPlans', message: 'no', ...(status === undefined ? {} : { status }) });
  const asked: Asked = {
    ...EVERY_PLAN,
    of: [
      { ...NORTH, ...TWICE },
      { ...SOUTH, ...DENIED },
    ],
  };

  it('keep their days, and one that rests today stays beside them', () => {
    expect(refusedParts(asked, [refusal(NORTH, 403)], TODAY)).toEqual([
      { ...SOUTH, ...DENIED },
      { ...NORTH, ...DENIED, reason: 'failed at listPlans: no (HTTP 403)' },
    ]);
    expect(refusedParts(EVERY_PLAN, [refusal(NORTH)], TODAY)).toEqual([{ ...NORTH, reason: 'failed at listPlans: no' }]);
    expect(refusedParts(asked, [refusal(SOUTH, 403)], TODAY)).toEqual([{ ...SOUTH, ...DENIED, reason: 'failed at listPlans: no (HTTP 403)' }]);
  });

  it('are told by the run of their last refusal, in one run of the kind', () => {
    const refused = [refusal(NORTH, 403), refusal(SOUTH, 403)];
    const lost = lostParts(asked, refusedParts(asked, refused, TODAY), refused);

    expect(lost).toMatchObject({ source: 'Planner', summary: { ...NONE, skipped: 1 }, notes: { skipped: [{ path: 'North', place: 'North', reason: NO_ACCESS_REASON }] } });
    expect(lostParts(EVERY_PLAN, refusedParts(EVERY_PLAN, refused, TODAY), refused)).toBeUndefined();
  });

  it('that gave something else than no access are told as given up', () => {
    const refused = [refusal(NORTH, 404)];
    const lost = lostParts(asked, refusedParts(asked, refused, TODAY), refused);

    expect(lost?.notes.gaveUp).toMatchObject([{ path: 'North', reason: expect.stringContaining('failed at listPlans: no (HTTP 404)') }]);
  });

  it('stay in the list of what is asked for, and it goes when no group is left', () => {
    const chosen: Chosen = { sources: [], asked: [EVERY_PLAN] };

    expect(resolvedAsk(chosen, EVERY_PLAN, [BOARD], [SOUTH])).toEqual({ sources: [BOARD], asked: [{ ...EVERY_PLAN, of: [SOUTH] }] });
    expect(resolvedAsk(chosen, EVERY_PLAN, [BOARD], [])).toEqual({ sources: [BOARD], asked: [] });
  });
});

describe('a run that keeps nothing', () => {
  it('tells the outcome of each source, and knows nothing that is missing', async () => {
    expect(await NO_FIRST_COPY.settle(BOARD, ok(runOf(BOARD)), async () => [])).toEqual(ok({ run: runOf(BOARD) }));
    expect(await NO_FIRST_COPY.settle(BOARD, err(BUSY), async () => [])).toMatchObject({ ok: true, value: { error: BUSY, run: { source: 'Board', summary: { failed: 1 } } } });
    expect(await NO_FIRST_COPY.refuse(EVERY_PLAN, BUSY)).toMatchObject({ ok: true, value: { error: BUSY, run: { source: 'Planner', summary: { failed: 1 } } } });
    expect(await NO_FIRST_COPY.change((now) => withSource(now, BOARD))).toEqual(ok(undefined));
    expect([NO_FIRST_COPY.held(), NO_FIRST_COPY.missing(), NO_FIRST_COPY.named([runOf(BOARD)])]).toEqual([{ sources: [], asked: [] }, [], [runOf(BOARD)]]);
  });
});
