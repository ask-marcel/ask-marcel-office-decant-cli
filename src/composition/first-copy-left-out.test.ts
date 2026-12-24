import { describe, expect, it } from 'bun:test';
import { BUSY, OTHER, SITE, nothingLeft, run, update, worldOf } from '../test-helpers/first-copy-world.ts';
import { EXIT_DONE } from './exit-code.ts';

const LEFT_OUT = { places: ['Budget (library)'], archived: 3 };
const PLACE = 'Budget (library)';

const naming = (ran: { readonly shown: ReadonlyArray<string> }): ReadonlyArray<string> => ran.shown.filter((text) => text.includes(PLACE));

describe('what a new list of the sites does not have and no later run asks for', () => {
  it('is said one time in the run that reads the list, and keeps nothing open', async () => {
    const world = worldOf();
    world.leftOut = LEFT_OUT;

    const first = await run(world, { every: ['site', 'loop', 'lists', 'notebook'] });

    expect(naming(first)).toHaveLength(1);
    expect(naming(first)[0]).toContain('3 sites that are locked or archived');
    expect(first.exit).toBe(EXIT_DONE);
    nothingLeft(world);
    expect(naming(await update(world))).toStrictEqual([]);
  });

  it('is said before the choice in the picker', async () => {
    const world = worldOf();
    world.leftOut = LEFT_OUT;

    expect(naming(await run(world, {}, ['q']))).toHaveLength(1);
  });

  it('is not said again when a missing part of the list is asked for again', async () => {
    const world = worldOf();
    [world.leftOut, world.short] = [LEFT_OUT, BUSY];
    expect(naming(await run(world, { every: ['site', 'loop', 'lists', 'notebook'] }))).toHaveLength(1);

    world.short = undefined;
    expect(naming(await update(world))).toStrictEqual([]);
    nothingLeft(world);
  });
});

it('the list of sites that version 0.3.0 stored is not taken as whole: every site is read again, and the one it lacked comes', async () => {
  const world = worldOf();
  world.files.written.set('kb/.sites.json', JSON.stringify({ version: 1, listedAt: '2026-10-01T08:00:00Z', sites: [SITE] }));

  const ran = await run(world, { every: ['site'] });

  expect(ran.runs.map((one) => one.source)).toEqual([SITE.name, OTHER.name]);
  expect(world.asked.filter((one) => one === 'sites')).toHaveLength(1);
});
