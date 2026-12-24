import { describe, expect, it } from 'bun:test';
import { EXIT_DONE, EXIT_DONE_WITH_FAILURES, EXIT_STOPPED } from './exit-code.ts';
import {
  CHOSEN,
  BUSY,
  DENIED,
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
  NOT_COMPLETE,
  missing,
  nothingLeft,
  pathsUnder,
} from '../test-helpers/first-copy-world.ts';
import type { World } from '../test-helpers/first-copy-world.ts';

describe('a library or a channel that Microsoft refuses in the first copy', () => {
  for (const [what, key, refusal] of [
    ['its list of files is busy', DOCS.id, BUSY],
    ['its list of files is refused', DOCS.id, DENIED],
    ['its root is refused', `root of ${DOCS.id}`, DENIED],
  ] as const) {
    it(
      `a library comes with the next update when ${what}`,
      async () => {
        const world = worldOf();
        world.refused.set(key, refusal);

        const first = await run(world, { siteUrl: SITE.webUrl, driveIds: [DOCS.id, PLANS.id] });
        expect(first.exit).toBe(EXIT_DONE_WITH_FAILURES);
        expect(missing(first)).toBe(`${NOT_COMPLETE} Projects (Documents)`);
        expect(pathsUnder(world, 'Projects/Documents')).toStrictEqual([]);

        const still = await update(world);
        expect(still.exit).toBe(EXIT_DONE_WITH_FAILURES);
        expect(missing(still)).toBe(`${NOT_COMPLETE} Projects (Documents)`);

        world.refused.clear();
        const later = await update(world);
        expect(later.exit).toBe(EXIT_DONE);
        expect(missing(later)).toBeUndefined();
        expect(pathsUnder(world, 'Projects/Documents').length).toBeGreaterThan(0);
        nothingLeft(world);
      },
      SLOW
    );
  }

  it('the only library chosen comes too, and one that was not chosen stays out', async () => {
    const world = worldOf();
    world.refused.set(DOCS.id, BUSY);
    await run(world, { siteUrl: SITE.webUrl, driveIds: [DOCS.id] });
    world.refused.clear();

    const later = await update(world);

    expect(later.exit).toBe(EXIT_DONE);
    expect(pathsUnder(world, 'Projects/Documents').length).toBeGreaterThan(0);
    expect(pathsUnder(world, 'Projects/Drawings')).toStrictEqual([]);
  });

  it('a site whose list of libraries is refused beside another site comes whole with the next update', async () => {
    const world = worldOf();
    world.refused.set(`drives of ${SITE.id}`, BUSY);
    const first = await run(world, { every: ['site'] });
    expect(missing(first)).toBe(`${NOT_COMPLETE} Projects`);
    expect(pathsUnder(world, 'Archive/').length).toBeGreaterThan(0);
    world.refused.clear();

    await update(world);

    expect(pathsUnder(world, 'Projects/Documents').length).toBeGreaterThan(0);
    expect(pathsUnder(world, 'Projects/Drawings').length).toBeGreaterThan(0);
    nothingLeft(world);
  });

  for (const refusal of [BUSY, DENIED]) {
    it(`a channel refused with ${refusal.message} is named, does not end with 0, and comes with the next update`, async () => {
      const world = worldOf();
      for (const channel of [GENERAL, DEALS]) world.refused.set(channel.id, refusal);

      const first = await run(world, { teamId: SALES.name });
      expect(first.exit).toBe(EXIT_DONE_WITH_FAILURES);
      expect(missing(first)).toBe(`${NOT_COMPLETE} Sales (General, Deals)`);

      world.refused.clear();
      const later = await update(world);
      expect(later.exit).toBe(EXIT_DONE);
      expect(pathsUnder(world, 'First of channel-1')).toHaveLength(1);
      expect(pathsUnder(world, 'First of channel-2')).toHaveLength(1);
      nothingLeft(world);
    });
  }
});

describe('two libraries of one name', () => {
  it('are both named and counted when both are refused', async () => {
    const world = worldOf();
    const twin = { ...DOCS, id: 'drive-twin' };
    world.drives.set(SITE.id, [DOCS, twin]);
    for (const drive of [DOCS, twin]) world.refused.set(drive.id, BUSY);

    const first = await run(world, { siteUrl: SITE.webUrl, driveIds: [DOCS.id, twin.id] });

    expect(first.exit).toBe(EXIT_DONE_WITH_FAILURES);
    expect(first.runs.map((source) => source.summary.failed)).toStrictEqual([2]);
    expect(first.runs.flatMap((source) => source.notes.failed.map((note) => note.path))).toStrictEqual([DOCS.name, DOCS.name]);
  });
});

describe('several sources in one first copy', () => {
  for (const [name, key, input] of [
    ['a To Do list', 'tasks of list-1', { every: ['todo'] }],
    ['a plan', 'tasks of plan-1', { every: ['plan'] }],
    ['a group', 'threads of group-1', { every: ['group'] }],
    ['the list of the teams', 'teams', { every: ['team'] }],
    ['the list of the To Do lists', 'to do', { every: ['todo'] }],
  ] as const) {
    it(`${name} that is refused stops no other source, and comes with the next update`, async () => {
      const world = worldOf();
      world.refused.set(key, BUSY);

      const first = await run(world, { ...input, every: [...input.every, 'site'] });
      expect(first.exit).toBe(EXIT_DONE_WITH_FAILURES);
      expect(missing(first)).toBeDefined();
      expect(pathsUnder(world, 'Projects/Documents').length).toBeGreaterThan(0);

      const before = [...world.files.written.keys()].filter((path) => path.endsWith('.sync-state.json')).length;
      world.refused.clear();
      const later = await update(world);
      expect(later.exit).toBe(EXIT_DONE);
      expect([...world.files.written.keys()].filter((path) => path.endsWith('.sync-state.json')).length).toBeGreaterThan(before);
      nothingLeft(world);
    });
  }

  it('the only source chosen still ends the run with its reason when it is refused, and comes later', async () => {
    const world = worldOf();
    world.refused.set('teams', BUSY);
    const first = await run(world, { teamId: SALES.name });
    expect(first.exit).toBe(EXIT_STOPPED);
    expect(first.message).toBe('HTTP 429');
    expect(missing(first)).toBe(`${NOT_COMPLETE} Sales`);
    world.refused.clear();

    expect((await update(world)).exit).toBe(EXIT_DONE);
    expect(pathsUnder(world, 'First of channel-1')).toHaveLength(1);
  });

  it('a name that nobody answers to stops the run and is not kept', async () => {
    const world = worldOf();

    const first = await run(world, { teamId: 'Salse', every: ['site'] });

    expect(first.exit).toBe(EXIT_STOPPED);
    nothingLeft(world);
    expect((await update(world)).exit).toBe(EXIT_DONE);
  });

  it('the plans of one group that is refused are named, asked for again, and only those are added', async () => {
    const world = worldOf();
    world.refused.set('plans of group-2', BUSY);

    const first = await run(world, { every: ['plan'] });
    expect(first.exit).toBe(EXIT_DONE_WITH_FAILURES);
    expect(missing(first)).toBe(`${NOT_COMPLETE} every plan (South)`);

    world.refused.clear();
    const later = await update(world);
    expect(later.exit).toBe(EXIT_DONE);
    expect(later.runs.map((one) => one.source)).toEqual(['Offsite', 'Budget']);
    nothingLeft(world);
  });

  it('all in the picker keeps a kind whose list is refused, and says that the list is short', async () => {
    const world = worldOf();
    world.refused.set('teams', BUSY);

    const first = await run(world, {}, ['all']);
    expect(first.exit).toBe(EXIT_DONE_WITH_FAILURES);
    expect(missing(first)).toBe(`${NOT_COMPLETE} every team`);
    expect(first.shown.some((line) => line.includes('Microsoft did not give the list of teams'))).toBe(true);

    world.refused.clear();
    await update(world);
    expect(pathsUnder(world, 'First of channel-1')).toHaveLength(1);
    nothingLeft(world);
  });
});

describe('a copy that version 0.3.0 left without its library or channel', () => {
  const damaged = async (drives: ReadonlyArray<{ readonly id: string; readonly name: string }>): Promise<World> => {
    const world = worldOf();
    world.drives.set(SITE.id, drives);
    for (const drive of drives) world.refused.set(drive.id, BUSY);
    await run(world, { siteUrl: SITE.webUrl, driveIds: drives.map((drive) => drive.id) });
    world.refused.clear();
    world.files.written.delete(CHOSEN);
    return world;
  };

  it('takes the only library the site has, since there was no other to choose', async () => {
    const world = await damaged([DOCS]);

    expect((await update(world)).exit).toBe(EXIT_DONE);
    expect(pathsUnder(world, 'Projects/Documents').length).toBeGreaterThan(0);
  });

  it('says in plain words what to do when the site has more than one', async () => {
    const world = await damaged([DOCS, PLANS]);

    const ran = await update(world);

    expect(ran.exit).toBe(EXIT_DONE_WITH_FAILURES);
    expect(ran.runs[0]?.notes.failed).toEqual([
      {
        path: 'Projects',
        reason: 'Nothing of Projects is in your copy: the first copy was interrupted. Run ask-marcel-office-sync, choose Projects again, and it brings the rest.',
      },
    ]);
  });
});
