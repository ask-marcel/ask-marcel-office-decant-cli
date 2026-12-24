import { describe, expect, it } from 'bun:test';
import type { DriveReaderError } from '../use-cases/ports/drive-reader.ts';
import type { RunSyncInput } from '../use-cases/run-sync.ts';
import { EXIT_DONE, EXIT_DONE_WITH_FAILURES, EXIT_STOPPED } from './exit-code.ts';
import {
  CHOSEN,
  BUSY,
  DENIED,
  SIGNED_OUT,
  SITE,
  DOCS,
  PLANS,
  SALES,
  GENERAL,
  DEALS,
  SLOW,
  worldOf,
  run,
  update,
  missing,
  nothingLeft,
  pathsUnder,
  reasons,
  rowsOf,
} from '../test-helpers/first-copy-world.ts';
import type { World, Ran } from '../test-helpers/first-copy-world.ts';

describe('the set-up of an assistant: To Do, mail, calendar, people and chats in one command', () => {
  const SET_UP: Partial<RunSyncInput> = { sinceDays: 3, since: undefined, every: ['todo'], mailbox: true, calendar: true, people: true, chats: true };
  const STEPS = [
    ['to do', 'To Do', 'todo', 'listTaskLists'],
    ['tasks of list-1', 'Tasks', 'todo', 'listTasks'],
    ['mail', 'Mailbox', 'mailbox', 'listFolders'],
    ['calendar', 'Calendar', 'calendar', 'eventsDelta'],
    ['chats', 'Chats', 'chats', 'listChats'],
  ] as const;

  for (const [key, source, kind, step] of STEPS) {
    it(
      `${source} refused at ${step}: the others come, each run gives its row, and it comes later`,
      async () => {
        const world = worldOf();
        world.refused.set(key, BUSY);
        const first = await run(world, SET_UP);
        expect(first.exit).toBe(EXIT_DONE_WITH_FAILURES);
        expect(first.runs.filter((one) => one.summary.failed > 0).map((one) => one.source)).toEqual([source]);
        expect(new Set(first.runs.map((one) => one.kind))).toEqual(new Set(['todo', 'mailbox', 'calendar', 'people', 'chats']));

        const row = expect.objectContaining({ source_kind: kind, source, list: 'failed', item: source, message: `failed at ${step}: HTTP 429` });
        expect(rowsOf(world)).toEqual([row]);
        await update(world);
        expect(rowsOf(world)).toEqual([row]);

        world.refused.clear();
        expect((await update(world)).exit).toBe(EXIT_DONE);
        nothingLeft(world);
      },
      SLOW
    );
  }

  it(
    'To Do switched off for good stops nothing, and is quiet after the third day',
    async () => {
      const world = worldOf();
      world.refused.set('to do', DENIED);
      const first = await run(world, SET_UP);
      expect(first.runs.map((one) => one.source)).toEqual(['To Do', 'Mailbox', 'Calendar', 'People', 'Chats']);
      const exits: number[] = [];
      for (const day of [13, 14]) {
        world.day = `2026-10-${day}`;
        exits.push((await update(world)).exit);
      }
      expect(rowsOf(world)).toEqual([expect.objectContaining({ source_kind: 'todo', source: 'To Do', list: 'no-access', place: 'To Do', item: 'To Do', day: null })]);
      for (const day of [15, 16]) {
        world.day = `2026-10-${day}`;
        exits.push((await update(world)).exit);
      }

      expect(exits).toEqual([EXIT_DONE_WITH_FAILURES, EXIT_DONE, EXIT_DONE, EXIT_DONE]);
    },
    SLOW
  );

  it('the list of groups refused costs the groups, and not the teams', async () => {
    const world = worldOf();
    world.refused.set('groups', DENIED);

    const first = await run(world, { every: ['team', 'group'] });

    expect(first.exit).toBe(EXIT_DONE_WITH_FAILURES);
    expect(pathsUnder(world, 'First of channel-1')).toHaveLength(1);
    expect(rowsOf(world).map((row) => [row.source, row.message])).toEqual([['Group inboxes', 'failed at listGroups: HTTP 403']]);
  });

  it('a sign-in that ended gives a row for each source, also those the run did not reach, and the file names them with no folder there', async () => {
    const world = worldOf();
    for (const key of ['to do', 'mail', 'calendar', 'teams', 'chats']) world.refused.set(key, SIGNED_OUT);

    expect((await run(world, SET_UP)).exit).toBe(EXIT_STOPPED);

    expect(rowsOf(world).map((row) => row.source)).toEqual(['To Do', 'Mailbox', 'Calendar', 'Chats']);
    expect(rowsOf(world)[0]?.message).toBe('failed at listTaskLists: sign in again');
    expect(JSON.parse(world.files.written.get(CHOSEN) ?? '')).toMatchObject({
      version: 1,
      asked: [{ kind: 'todo', name: 'every To Do list', since: '2026-10-12', reason: 'failed at listTaskLists: sign in again' }],
      sources: [{ kind: 'mailbox', name: 'Mailbox', since: '2026-10-12' }, { kind: 'calendar' }, { kind: 'chats' }],
    });
    world.refused.clear();
    const later = await update(world);
    expect(later.exit).toBe(EXIT_DONE);
    expect(later.runs.map((one) => one.source)).toEqual(['Mailbox', 'Calendar', 'Chats', 'Tasks']);
  });

  it('a group whose plans are refused is a row with its name and the step that was refused', async () => {
    const world = worldOf();
    world.refused.set('plans of group-2', DENIED);

    await run(world, { every: ['plan'] });

    expect(rowsOf(world)).toEqual([
      expect.objectContaining({ source_kind: 'plan', source: 'Planner', list: 'failed', place: 'South', item: 'South', message: 'failed at listPlans: HTTP 403' }),
    ]);
  });

  it('a refused channel is a row with its id and the id of its team, on the first day and on the third', async () => {
    const world = worldOf();
    world.refused.set(DEALS.id, DENIED);
    const ids = { place: 'Deals', team_id: SALES.id, channel_id: DEALS.id };

    await run(world, { teamId: SALES.name });
    expect(rowsOf(world)).toEqual([expect.objectContaining({ list: 'failed', ...ids })]);

    for (const day of ['2026-10-13', '2026-10-14']) {
      world.day = day;
      await update(world);
    }
    expect(rowsOf(world)).toEqual([expect.objectContaining({ list: 'no-access', ...ids })]);
  });

  it('a refused library is a row with no id of a team or of a channel', async () => {
    const world = worldOf();
    world.refused.set(DOCS.id, DENIED);

    await run(world, { siteUrl: SITE.webUrl, driveIds: [DOCS.id, PLANS.id] });

    expect(rowsOf(world)).toHaveLength(1);
    expect(rowsOf(world)[0]).not.toHaveProperty('team_id');
    expect(rowsOf(world)[0]).not.toHaveProperty('channel_id');
  });

  it('a refused channel is a row with its name, and keeps the status of the refusal', async () => {
    const world = worldOf();
    world.refused.set(DEALS.id, { ...DENIED, message: 'Access denied' });

    await run(world, { teamId: SALES.name });

    expect(rowsOf(world)).toEqual([
      expect.objectContaining({
        source_kind: 'team',
        source: 'Sales',
        list: 'failed',
        place: 'Deals',
        item: 'Deals',
        message: 'its posts could not be listed: Access denied (HTTP 403)',
      }),
    ]);
  });

  it('a channel that Microsoft does not find is one row too', async () => {
    const world = worldOf();
    world.refused.set(DEALS.id, { kind: 'permanent', status: 404, message: 'Not found' });

    await run(world, { teamId: SALES.name });

    expect(rowsOf(world).map(({ place, message }) => [place, message])).toEqual([['Deals', 'its posts could not be listed: Not found (HTTP 404)']]);
  });
});

describe('a source that the person has no access to', () => {
  const days = async (world: World, from: number, to: number): Promise<ReadonlyArray<Ran>> => {
    const ran: Ran[] = [];
    for (let day = from; day <= to; day += 1) {
      world.day = `2026-10-${day}`;
      ran.push(await update(world));
    }
    return ran;
  };

  for (const [name, key, input, path] of [
    ['a library', DOCS.id, { siteUrl: SITE.webUrl, driveIds: [DOCS.id, PLANS.id] }, 'Documents'],
    ['a channel', DEALS.id, { teamId: SALES.name }, 'Deals'],
    ['a plan', 'tasks of plan-1', { every: ['plan'] }, 'Offsite'],
    ['a group', 'threads of group-1', { every: ['group'] }, 'North (group inbox)'],
  ] as const) {
    it(
      `${name}: not complete for two days, named one time as no access on the third, then quiet and asked once a day`,
      async () => {
        const world = worldOf();
        world.refused.set(key, DENIED);
        const first = await run(world, { ...input, every: 'every' in input ? [...input.every] : undefined });
        expect(first.exit).toBe(EXIT_DONE_WITH_FAILURES);
        const sameDay = await update(world);
        expect(sameDay.exit).toBe(EXIT_DONE_WITH_FAILURES);

        const [second, third, fourth] = await days(world, 13, 15);
        expect(second?.exit).toBe(EXIT_DONE_WITH_FAILURES);
        expect(third?.exit).toBe(EXIT_DONE);
        expect(third === undefined ? [] : reasons(third, 'skipped')).toEqual([`${path}: no access: you cannot open it at the source, ask its owner to share it with you`]);
        expect(fourth?.exit).toBe(EXIT_DONE);
        expect(fourth === undefined ? [] : [...reasons(fourth, 'skipped'), ...reasons(fourth, 'failed')]).toStrictEqual([]);
        expect(fourth === undefined ? '' : missing(fourth)).toBeUndefined();

        world.asked.length = 0;
        await update(world);
        expect(world.asked).not.toContain(key);
        await days(world, 16, 16);
        expect(world.asked.filter((one) => one === key)).toHaveLength(1);

        world.refused.clear();
        await days(world, 17, 17);
        nothingLeft(world);
      },
      SLOW
    );
  }
});

describe('an outage of Microsoft', () => {
  for (const outage of [
    BUSY,
    { kind: 'transient', message: 'HTTP 503' },
    { kind: 'transient', message: 'no network' },
    { kind: 'permanent', status: 408, message: 'HTTP 408' },
    { kind: 'permanent', status: 401, message: 'HTTP 401' },
    { kind: 'permanent', status: 500, message: 'HTTP 500' },
  ] satisfies ReadonlyArray<DriveReaderError>) {
    it(
      `${outage.message} for five days makes nothing final, and all comes the day it ends`,
      async () => {
        const world = worldOf();
        for (const key of [DOCS.id, GENERAL.id, 'tasks of plan-1', 'groups']) world.refused.set(key, outage);
        const input = { every: ['site', 'team', 'plan', 'group'] } as const;
        await run(world, input);
        for (const day of [13, 14, 15, 16]) {
          world.day = `2026-10-${day}`;
          const ran = await update(world);
          expect(ran.exit).toBe(EXIT_DONE_WITH_FAILURES);
          expect(ran.runs.flatMap((one) => one.notes.gaveUp ?? [])).toStrictEqual([]);
        }
        world.refused.clear();

        expect((await update(world)).exit).toBe(EXIT_DONE);
        expect(pathsUnder(world, 'Projects/Documents').length).toBeGreaterThan(0);
        nothingLeft(world);
      },
      SLOW
    );
  }

  it(
    'a group without access stays quiet when another group is refused in a second run of the same day',
    async () => {
      const world = worldOf();
      world.refused.set('plans of group-1', BUSY);
      world.refused.set('plans of group-2', DENIED);
      await run(world, { every: ['plan'] });
      for (const day of [13, 14, 14, 15]) {
        world.day = `2026-10-${day}`;
        await update(world);
      }

      expect(rowsOf(world).map((row) => [row.list, row.item])).toEqual([['failed', 'North']]);
    },
    SLOW
  );

  it(
    'a refusal that lasts and is no 403 is given up on the third day, named one time, and asked once a day',
    async () => {
      const world = worldOf();
      world.refused.set('plans of group-2', { kind: 'permanent', status: 400, message: 'item limit reached' });
      await run(world, { every: ['plan'] });
      const ran: Ran[] = [];
      for (const day of [13, 14, 15]) {
        world.day = `2026-10-${day}`;
        ran.push(await update(world));
      }

      expect(ran.map((one) => one.exit)).toEqual([EXIT_DONE_WITH_FAILURES, EXIT_DONE, EXIT_DONE]);
      expect(ran.map((one) => one.runs.flatMap((source) => source.notes.gaveUp ?? []).map((note) => note.path))).toEqual([[], ['South'], []]);
      world.asked.length = 0;
      await update(world);
      expect(world.asked).not.toContain('plans of group-2');
    },
    SLOW
  );
});
