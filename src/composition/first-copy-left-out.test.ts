import { describe, expect, it } from 'bun:test';
import type { World } from '../test-helpers/first-copy-world.ts';
import { BUSY, OTHER, SITE, liveFiles, nothingLeft, run, update, worldOf } from '../test-helpers/first-copy-world.ts';
import { EXIT_DONE } from './exit-code.ts';

const PLACE = 'Budget (library)';
const LEFT_OUT = { places: [{ id: 'sites:/groups/t1/drive', name: PLACE }], archived: 3 };
const VENUES = { id: 'sites:/drives/d9', name: 'https://tenant.example/sites/Venues' };
const EVERY = { every: ['site', 'loop', 'lists', 'notebook'] } as const;

const stop = async (): Promise<never> => {
  await Bun.sleep(20);
  throw new Error('the computer stopped');
};
const stored = (world: World): Readonly<Record<string, unknown>> => JSON.parse(world.files.written.get('kb/.sites.json') ?? '{}');

const naming = (ran: { readonly shown: ReadonlyArray<string> }): ReadonlyArray<string> => ran.shown.filter((text) => text.includes(PLACE));

describe('what a new list of the sites does not have and no later run asks for', () => {
  it('is said one time in the run that reads the list, and keeps nothing open', async () => {
    const world = worldOf();
    world.leftOut = LEFT_OUT;

    const first = await run(world, EVERY);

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
    expect(naming(await run(world, EVERY))).toHaveLength(1);

    world.short = undefined;
    const after = await update(world);
    expect([naming(after), after.shown.filter((text) => text === '')]).toStrictEqual([[], []]);
    nothingLeft(world);
  });

  it('is said by the update that first gets the list with it, and by no later run', async () => {
    const world = worldOf();
    [world.short, world.leftOut] = [BUSY, LEFT_OUT];
    await run(world, EVERY);

    world.short = undefined;
    world.leftOut = { ...LEFT_OUT, places: [...LEFT_OUT.places, VENUES] };
    const after = await update(world);

    const said = after.shown.filter((text) => text.includes(VENUES.name));
    expect(said).toHaveLength(1);
    expect(said[0]).not.toContain('archived');
    expect(naming(after)).toStrictEqual([]);
    nothingLeft(world);
    const later = [await update(world), await run(world, EVERY)];
    expect(later.flatMap(({ shown }) => shown).join('\n')).not.toContain(VENUES.name);
    expect(naming(await run(world, { ...EVERY, refresh: true }))).toHaveLength(1);
  });

  it('is said again when it was open between, and not when the list came in part between', async () => {
    const world = worldOf();
    const named: number[] = [];
    const lists = [
      [LEFT_OUT, undefined],
      [undefined, undefined],
      [LEFT_OUT, undefined],
      [undefined, BUSY],
      [LEFT_OUT, undefined],
    ] as const;
    for (const [left, short] of lists) {
      [world.leftOut, world.short] = [left, short];
      // Each picker run reads the list one time.
      named.push(naming(await run(world, {}, ['1', '1'])).length);
    }

    expect(named).toEqual([1, 0, 1, 0, 0]);
  });

  it.each(['1', 'all', 'u'])('is not kept as told when a picker run with "%s" is stopped before it said it', async (choice) => {
    const files = liveFiles();
    const world = worldOf(files);
    world.short = BUSY;
    await run(world, EVERY);

    [world.short, world.leftOut] = [undefined, LEFT_OUT];
    const stopping = { ...files, writeText: async (path: string, text: string) => (path.endsWith('.sites.json') ? files.writeText(path, text) : stop()) };
    const shown: string[] = [];
    await expect(run({ ...world, files: stopping }, {}, [choice, '1'], shown)).rejects.toThrow('the computer stopped');

    const after = await run(world, EVERY);
    expect([...shown, ...after.shown].filter((text) => text.includes(PLACE))).toHaveLength(1);
  });

  it('a list that came in part and is shorter changes only what was told in the stored one', async () => {
    const world = worldOf();
    await run(world, EVERY);
    const before = stored(world);
    expect(before['sites']).toHaveLength(2);

    [world.day, world.short, world.leftOut] = ['2026-10-13', BUSY, LEFT_OUT];
    await run(world, {}, ['1', '1']);

    expect(stored(world)).toEqual({ ...before, told: { ids: ['sites:/groups/t1/drive'], archived: 3 } });
  });

  it('is said at the end of a picker run that lists the sites again beside its work', async () => {
    const world = worldOf();
    world.files.written.set('kb/.sites.json', JSON.stringify({ version: 1, listedAt: '2026-10-01T08:00:00Z', sites: [SITE] }));
    [world.leftOut, world.unfound] = [LEFT_OUT, 2];

    const picked = await run(world, {}, ['1', '1']);

    expect(naming(picked)).toHaveLength(1);
    expect(picked.shown.some((text) => text.includes('2 sites that it then did not find'))).toBe(true);
    expect(world.asked.filter((one) => one === 'sites')).toHaveLength(1);
  });
});

it('the list of sites that version 0.3.0 stored is not taken as whole: every site is read again, and the one it lacked comes', async () => {
  const world = worldOf();
  world.files.written.set('kb/.sites.json', JSON.stringify({ version: 1, listedAt: '2026-10-01T08:00:00Z', sites: [SITE] }));

  const ran = await run(world, { every: ['site'] });

  expect(ran.runs.map((one) => one.source)).toEqual([SITE.name, OTHER.name]);
  expect(world.asked.filter((one) => one === 'sites')).toHaveLength(1);
});
