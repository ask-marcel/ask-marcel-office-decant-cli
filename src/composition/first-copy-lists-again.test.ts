import { describe, expect, it } from 'bun:test';
import { EXIT_DONE, EXIT_DONE_WITH_FAILURES } from './exit-code.ts';
import {
  BUSY,
  DENIED,
  DEALS,
  DOCS,
  GENERAL,
  NOT_COMPLETE,
  SALES,
  SITE,
  SLOW,
  missing,
  nothingLeft,
  pathsUnder,
  run,
  update,
  worldOf,
} from '../test-helpers/first-copy-world.ts';
import type { World } from '../test-helpers/first-copy-world.ts';

const LIBRARIES = `drives of ${SITE.id}`;

const holding = async (): Promise<World> => {
  const world = worldOf();
  await run(world, { siteUrl: SITE.webUrl, driveIds: [DOCS.id] });
  expect(pathsUnder(world, 'Projects/Documents')).not.toHaveLength(0);
  return world;
};

describe('the list of libraries or channels of a source that the copy has', () => {
  for (const [what, key, choose] of [
    ['a site', LIBRARIES, async (world: World) => run(world, { every: ['site'] })],
    ['a team', `channels of ${SALES.id}`, async (world: World) => run(world, { every: ['team'] })],
  ] as const) {
    it(
      `rests after three days without access, for ${what}, and what the copy has is updated all the time`,
      async () => {
        const world = await holding();
        const only = { ...world, refused: new Map([[DEALS.id, BUSY]]) };
        await run(only, { teamId: SALES.name });
        world.files.written.set('kb/.chosen-sources.json', '{"version":1,"sources":[],"asked":[]}');
        world.refused.set(key, DENIED);
        await choose(world);

        const exits: number[] = [];
        for (const day of [13, 14, 15, 16]) {
          world.day = `2026-10-${day}`;
          world.asked.length = 0;
          const ran = await update(world);
          exits.push(ran.exit);
          expect(ran.shown.some((line) => line.includes('failed at list'))).toBe(day === 13);
          expect(world.asked).toEqual(expect.arrayContaining([key, `delta-${DOCS.id}`]));
        }

        expect(exits).toEqual([EXIT_DONE_WITH_FAILURES, EXIT_DONE, EXIT_DONE, EXIT_DONE]);
        world.asked.length = 0;
        await update(world);
        expect(world.asked).not.toContain(key);
        world.day = '2026-10-17';
        world.refused.clear();
        expect((await update(world)).exit).toBe(EXIT_DONE);
        nothingLeft(world);
        expect(what === 'a site' ? pathsUnder(world, 'Projects/Drawings') : pathsUnder(world, `First of ${DEALS.id}`)).not.toHaveLength(0);
        expect(pathsUnder(world, `First of ${GENERAL.id}`)).not.toHaveLength(0);
      },
      SLOW
    );
  }
});

describe('a source named while Microsoft was busy', () => {
  for (const [what, input, busy, denied] of [
    ['a plan', { planId: 'Budget' }, 'plans', 'plans of group-2'],
    ['a notebook', { notebookId: 'Diary' }, 'notebooks of site-2', 'notebooks of site-2'],
  ] as const) {
    it(
      `${what} is not lost by one day without access to its group or site`,
      async () => {
        const world = worldOf();
        world.refused.set(busy, BUSY);
        await run(world, input);
        world.refused.clear();
        world.refused.set(denied, DENIED);
        const exits: number[] = [];
        for (const day of [13, 14, 15, 16]) {
          world.day = `2026-10-${day}`;
          exits.push((await update(world)).exit);
        }

        expect(exits).toEqual([EXIT_DONE_WITH_FAILURES, EXIT_DONE_WITH_FAILURES, EXIT_DONE, EXIT_DONE]);
        world.day = '2026-10-17';
        world.refused.clear();
        const last = await update(world);
        expect(last.exit).toBe(EXIT_DONE);
        expect(last.runs).toHaveLength(1);
        nothingLeft(world);
      },
      SLOW
    );
  }

  it('is kept when only the plan itself gives no access', async () => {
    const world = worldOf();
    world.refused.set('plans', BUSY);
    await run(world, { planId: 'plan-3' });
    world.refused.clear();
    world.refused.set('plan plan-3', DENIED);

    expect(missing(await update(world))).toBe(`${NOT_COMPLETE} plan-3`);
  });

  it('is let go by an update when every list came and none has it', async () => {
    const world = worldOf();
    world.refused.set('plans', BUSY);
    await run(world, { planId: 'Bugdet' });
    world.refused.clear();

    expect((await update(world)).exit).toBe(EXIT_DONE_WITH_FAILURES);
    nothingLeft(world);
    expect((await update(world)).exit).toBe(EXIT_DONE);
  });

  it('that no list has, one of them without access, stops the run at once and is not kept', async () => {
    const world = worldOf();
    world.refused.set('plans of group-2', DENIED);

    const first = await run(world, { planId: 'Budget' });

    expect(first.message).toBe('no plan you can read is Budget');
    nothingLeft(world);
  });
});
