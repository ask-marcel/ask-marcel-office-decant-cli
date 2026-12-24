import { describe, expect, it } from 'bun:test';
import type { Chosen, ChosenSource, Part } from '../domain/chosen-sources.ts';
import { sourceKey } from '../domain/sync-state.ts';
import type { Result } from '../domain/result.ts';
import { err, ok } from '../domain/result.ts';
import { createPromptFake } from '../test-helpers/prompt-fake.ts';
import type { FirstCopy } from './first-copy.ts';
import { openFirstCopy } from './first-copy.ts';
import type { StepError } from './ports/step-error.ts';
import type { Holder, Item } from './run-items.ts';
import { idsOf, keptParts, refreshHolder, runInTurn } from './run-items.ts';
import type { RunSyncDeps } from './run-sync.ts';
import type { SourceRun } from './sync-site.ts';

const TODAY = '2026-10-14';
const SITE: ChosenSource = { kind: 'site', id: 'site-1', name: 'Projects' };
const TEAM: ChosenSource = { kind: 'team', id: 'team-1', name: 'Sales' };
const PLAN: ChosenSource = { kind: 'plan', id: 'plan-1', name: 'Board' };
const [DOCS, DRAWINGS] = [
  { id: 'drive-1', name: 'Documents' },
  { id: 'drive-2', name: 'Drawings' },
];
const DENIED = { refused: ['2026-10-12', '2026-10-13', TODAY], asked: TODAY };
const BUSY: StepError = { step: 'listDrives', cause: 'throttled', message: 'HTTP 429', status: 429 };
const SIGNED_OUT: StepError = { step: 'listDrives', cause: 'auth', message: 'sign in again' };
const UNWRITTEN: StepError = { step: 'saveChosen', cause: 'write-failed', message: 'EIO' };

const runOf = (source: ChosenSource): SourceRun => ({
  ...{ id: sourceKey(source), kind: source.kind, source: source.name },
  summary: { converted: 1, moved: 0, archived: 0, skipped: 0, failed: 0, queued: 0 },
  notes: { skipped: [], failed: [], givenUp: [], archived: [] },
});

const copyOf = async (sources: ReadonlyArray<ChosenSource> = [], saved: Result<void, StepError> = ok(undefined)): Promise<FirstCopy> => {
  const chosen: Chosen = { sources, asked: [] };
  const copy = await openFirstCopy({ load: async () => ok(chosen), save: async () => saved }, TODAY, false);
  if (!copy.ok) throw new Error(copy.error.message);
  return copy.value;
};

// The runner reads only the day, the prompt and one text of the view.
const depsOf = (): { readonly deps: RunSyncDeps; readonly shown: ReadonlyArray<string> } => {
  const prompt = createPromptFake();
  const view = { sourceFailed: (name: string, step: string, message: string): string => `${name} | ${step} | ${message}` };
  return { deps: { prompt, view, today: () => TODAY } as unknown as RunSyncDeps, shown: prompt.shown };
};

describe('the sources of a run, each in its turn', () => {
  const item = (source: ChosenSource, outcome: Result<SourceRun | undefined, StepError>): Item => ({ source, step: async () => outcome });

  it('go on past one that is refused: it is named, on the screen and in the report', async () => {
    const { deps, shown } = depsOf();
    const ran = await runInTurn(deps, await copyOf([PLAN, TEAM]), [item(PLAN, err(BUSY)), item(TEAM, ok(runOf(TEAM)))], false, [runOf(SITE)]);

    expect(ran.ok && ran.value.map(({ id, summary }) => [id, summary.failed])).toEqual([
      [sourceKey(SITE), 0],
      [sourceKey(PLAN), 1],
      [sourceKey(TEAM), 0],
    ]);
    expect(shown).toEqual(['Board | listDrives | HTTP 429']);
  });

  it('stop at a sign-in that ended, and at the only source that was chosen, with what ran before', async () => {
    const [first, last] = [item(SITE, ok(runOf(SITE))), item(TEAM, ok(runOf(TEAM)))];

    const signedOut = await runInTurn(depsOf().deps, await copyOf([PLAN]), [first, item(PLAN, err(SIGNED_OUT)), last], false);
    const alone = await runInTurn(depsOf().deps, await copyOf([PLAN]), [item(PLAN, err(BUSY))], true);

    expect(signedOut).toMatchObject({ ok: false, error: { ...SIGNED_OUT, ran: [{ id: sourceKey(SITE) }] } });
    expect(alone).toMatchObject({ ok: false, error: { ...BUSY, ran: [] } });
  });

  it('say nothing of a source that had nothing to ask for today', async () => {
    const { deps, shown } = depsOf();

    expect(await runInTurn(deps, await copyOf([PLAN]), [item(PLAN, ok(undefined))], false)).toEqual({ ok: true, value: [] });
    expect(shown).toStrictEqual([]);
  });

  it('say on the screen that a list chosen later was refused, and keep the run of its source', async () => {
    const { deps, shown } = depsOf();
    const held = { ...SITE, parts: [], unlisted: true as const };
    const ran = await runInTurn(deps, await copyOf([held]), [item(SITE, ok({ ...runOf(SITE), unlisted: BUSY }))], true);

    expect(ran.ok && ran.value.map(({ summary }) => summary.converted)).toEqual([1]);
    expect(shown).toEqual(['Projects | listDrives | HTTP 429']);
  });

  it('say a sentence for the person as it is, with no step before it', async () => {
    const { deps, shown } = depsOf();
    const open = { ...SITE, open: true as const };
    const step = async (): ReturnType<Item['step']> => refreshHolder(deps, await copyOf([open]), holderOf(open, { listed: ok([DOCS, DRAWINGS]) }).holder);
    await runInTurn(deps, await copyOf([open]), [{ source: open, step }], false);

    expect(shown).toEqual(['You have not chosen the libraries of Projects yet. Run ask-marcel-office-sync, choose Projects, then its libraries.']);
  });

  it('stop when what is left cannot be written down', async () => {
    const ran = await runInTurn(depsOf().deps, await copyOf([PLAN], err(UNWRITTEN)), [item(SITE, ok(runOf(SITE))), item(PLAN, ok(runOf(PLAN)))], false);

    expect(ran).toMatchObject({ ok: false, error: { ...UNWRITTEN, ran: [{ id: sourceKey(SITE) }] } });
  });

  it('take a library out of the list only when its documents are in the copy', async () => {
    const copy = await copyOf([{ ...SITE, parts: [DOCS, DRAWINGS] }]);
    await runInTurn(depsOf().deps, copy, [{ ...item(SITE, ok(runOf(SITE))), landed: async () => [DOCS.id] }], false);

    expect(copy.held().sources[0]?.parts).toEqual([DRAWINGS]);

    await runInTurn(depsOf().deps, copy, [item(SITE, ok(runOf(SITE)))], false);
    expect(copy.held().sources[0]?.parts).toEqual([DRAWINGS]);
  });
});

type Answers = { readonly saved?: ReadonlyArray<Part>; readonly listed?: Result<ReadonlyArray<Part>, StepError> };
const holderOf = (source: ChosenSource, { saved = [], listed = ok([]) }: Answers): { readonly holder: Holder; readonly calls: ReadonlyArray<unknown> } => {
  const calls: unknown[] = [];
  const holder: Holder = {
    source,
    saved: async () => saved,
    list: async () => {
      calls.push('list');
      return listed;
    },
    sync: async (parts) => {
      calls.push(idsOf(parts));
      return ok(runOf(source));
    },
  };
  return { holder, calls };
};

describe('the libraries of a site in an update', () => {
  const updated = async (
    held: ReadonlyArray<ChosenSource>,
    answers: Answers,
    save?: Result<void, StepError>
  ): Promise<{ readonly ran: Awaited<ReturnType<typeof refreshHolder>>; readonly calls: ReadonlyArray<unknown>; readonly left: ChosenSource | undefined }> => {
    const source = held[0] ?? SITE;
    const { holder, calls } = holderOf(source, answers);
    const copy = await copyOf(held, save);
    const ran = await refreshHolder(depsOf().deps, copy, holder);
    return { ran, calls, left: copy.held().sources[0] };
  };

  it('are those of the copy when nothing is missing, with no list to read', async () => {
    expect((await updated([], { saved: [DOCS] })).calls).toEqual([[DOCS.id]]);
  });

  it('are those of the copy and those that are missing, each one time', async () => {
    const { calls } = await updated([{ ...SITE, parts: [DOCS, DRAWINGS] }], { saved: [DOCS] });

    expect(calls).toEqual([[DOCS.id, DRAWINGS.id]]);
  });

  it('leave out one without access that was asked for today, and nothing is asked when it is the only one', async () => {
    const denied = { ...DRAWINGS, ...DENIED };

    expect((await updated([{ ...SITE, parts: [DOCS, denied] }], {})).calls).toEqual([[DOCS.id]]);
    expect(await updated([{ ...SITE, parts: [denied] }], {})).toMatchObject({ ran: { ok: true, value: undefined }, calls: [] });
  });

  it('are all of the list, or those that were named, and that is written down', async () => {
    const listed = ok([DOCS, DRAWINGS]);
    const every = await updated([SITE], { listed });
    const named = await updated([{ ...SITE, wanted: [DRAWINGS.id] }], { listed });

    expect([every.calls, every.left?.parts]).toEqual([
      ['list', [DOCS.id, DRAWINGS.id]],
      [DOCS, DRAWINGS],
    ]);
    expect([named.calls, named.left?.parts, named.left?.wanted]).toEqual([['list', [DRAWINGS.id]], [DRAWINGS], undefined]);
  });

  it('are the only one there is when the person did not say which, and none of several', async () => {
    const open = { ...SITE, open: true as const };
    const one = await updated([open], { listed: ok([DOCS]) });
    const several = await updated([open], { listed: ok([DOCS, DRAWINGS]) });

    expect([one.calls, one.left?.open]).toEqual([['list', [DOCS.id]], undefined]);
    expect(several).toMatchObject({ ran: { ok: false, error: { step: 'sync', cause: 'choose-again' } }, calls: ['list'], left: { open: true } });
  });

  it('take the one that was named, and keep the question for the others', async () => {
    const both = await updated([{ ...SITE, open: true, wanted: [DOCS.id] }], { listed: ok([DOCS, DRAWINGS]) });

    expect(both).toMatchObject({
      ran: { ok: true, value: { unlisted: { cause: 'choose-again' } } },
      calls: ['list', [DOCS.id]],
      left: { open: true, parts: [DOCS], unlisted: true },
    });
  });

  it('go on without a list that is refused, and the run says so', async () => {
    const more = { ...SITE, parts: [DRAWINGS], unlisted: true as const };
    const beside = await updated([more], { saved: [DOCS], listed: err(BUSY) });
    const nothing = await updated([SITE], { listed: err(BUSY) });

    expect(beside).toMatchObject({ ran: { ok: true, value: { unlisted: BUSY } }, calls: ['list', [DOCS.id, DRAWINGS.id]] });
    expect([nothing.ran, nothing.calls]).toEqual([err(BUSY), ['list']]);
  });

  it('stop with a sign-in that ended, also when the copy holds a library', async () => {
    const { ran, calls } = await updated([{ ...SITE, parts: [DRAWINGS], unlisted: true }], { saved: [DOCS], listed: err(SIGNED_OUT) });

    expect([ran, calls]).toEqual([err(SIGNED_OUT), ['list']]);
  });

  it('are not listed again today when the list has no access', async () => {
    const { calls, ran } = await updated([{ ...SITE, ...DENIED }], { saved: [DOCS] });

    expect([calls, ran.ok && ran.value?.unlisted]).toEqual([[[DOCS.id]], undefined]);
  });

  it('are synced one last time when none is left to wait for', async () => {
    expect((await updated([{ ...SITE, parts: [] }], {})).calls).toEqual([[]]);
  });

  it('stop when the list cannot be written down', async () => {
    const { ran, calls } = await updated([SITE], { listed: ok([DOCS]) }, err(UNWRITTEN));

    expect([ran, calls]).toEqual([err(UNWRITTEN), ['list']]);
  });
});

describe('a copy that version 0.3.0 left without what was chosen', () => {
  const old = async (source: ChosenSource, listed: Result<ReadonlyArray<Part>, StepError>, save?: Result<void, StepError>): Promise<ReadonlyArray<unknown>> => {
    const { holder, calls } = holderOf(source, { listed });
    return [await refreshHolder(depsOf().deps, await copyOf([], save), holder), ...calls];
  };

  it('takes the one library that is there', async () => {
    expect(await old(SITE, ok([DOCS]))).toEqual([ok(runOf(SITE)), 'list', [DOCS.id]]);
  });

  it('asks the person to choose when there are several', async () => {
    const message = 'Nothing of Sales is in your copy: the first copy was interrupted. Run ask-marcel-office-sync, choose Sales again, and it brings the rest.';

    expect(await old(TEAM, ok([DOCS, DRAWINGS]))).toEqual([err({ step: 'sync', cause: 'choose-again', message }), 'list']);
  });

  it('syncs nothing when the list is refused or cannot be written down', async () => {
    expect(await old(SITE, err(BUSY))).toEqual([err(BUSY), 'list']);
    expect(await old(SITE, ok([DOCS]), err(UNWRITTEN))).toEqual([err(UNWRITTEN), 'list']);
  });
});

describe('the channels of a team that a person chose', () => {
  it('are asked for by the word channels', async () => {
    const open = { ...TEAM, open: true as const };
    const ran = await refreshHolder(depsOf().deps, await copyOf([open]), holderOf(open, { listed: ok([DOCS, DRAWINGS]) }).holder);

    expect(ran.ok ? '' : ran.error.message).toBe('You have not chosen the channels of Sales yet. Run ask-marcel-office-sync, choose Sales, then its channels.');
  });

  it('are written down before they are read, by id and name only', async () => {
    const copy = await copyOf([TEAM]);
    const listed = ok([{ ...DOCS, webUrl: 'https://tenant.example/x' }]);

    expect(await keptParts(copy, TEAM, listed)).toEqual(listed);
    expect(copy.held().sources[0]?.parts).toStrictEqual([DOCS]);
  });

  it('leave the entry as it is when their list was refused, and stop when it cannot be written down', async () => {
    const copy = await copyOf([TEAM]);

    expect(await keptParts(copy, TEAM, err(BUSY))).toEqual(err(BUSY));
    expect(copy.held().sources[0]?.parts).toBeUndefined();
    expect(await keptParts(await copyOf([TEAM], err(UNWRITTEN)), TEAM, ok([DOCS]))).toEqual(err(UNWRITTEN));
  });
});
