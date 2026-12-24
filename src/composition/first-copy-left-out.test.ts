import { describe, expect, it } from 'bun:test';
import { refusedSource } from '../domain/site-list-part.ts';
import { BUSY, CHOSEN, OTHER, SITE, nothingLeft, run, update, worldOf } from '../test-helpers/first-copy-world.ts';
import { EXIT_DONE } from './exit-code.ts';

const PLACE = 'Budget (library)';
const LEFT_OUT = { places: [{ id: 'sites:/groups/t1/drive', name: PLACE }], archived: 3 };
const EVERY = { every: ['site', 'loop', 'lists', 'notebook'] } as const;
// The part that these runs lack when the list is short.
const SHARED_ID = refusedSource('/me/drive/sharedWithMe')?.id ?? '';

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

  it('is said when it was a missing part until now: only that place, one time', async () => {
    const world = worldOf();
    world.short = BUSY;
    await run(world, EVERY);

    world.short = undefined;
    world.leftOut = { ...LEFT_OUT, places: [...LEFT_OUT.places, { id: SHARED_ID, name: 'Venues (library)' }] };
    const after = await update(world);

    const said = after.shown.filter((text) => text.includes('Venues (library)'));
    expect(said).toHaveLength(1);
    expect(said[0]).not.toContain('archived');
    expect(naming(after)).toStrictEqual([]);
    nothingLeft(world);
    expect((await update(world)).shown.join('\n')).not.toContain('Venues');
  });

  it('is said whole when another list, never read until now, is asked for in the same update', async () => {
    const world = worldOf();
    world.short = BUSY;
    await run(world, { every: ['site'] });
    const kept = JSON.parse(world.files.written.get(CHOSEN) ?? '{}');
    const whole = { ...kept.asked[0], of: undefined, name: 'every Loop workspace', ask: { every: ['loop'] } };
    world.files.written.set(CHOSEN, JSON.stringify({ ...kept, asked: [...kept.asked, whole] }));

    [world.short, world.leftOut] = [undefined, LEFT_OUT];
    const after = await update(world);

    expect(naming(after)).toHaveLength(1);
    expect(naming(after)[0]).toContain('3 sites that are locked or archived');
  });

  it('is said for the second question too, when each one asks for a part of its own', async () => {
    const world = worldOf();
    world.short = BUSY;
    await run(world, { every: ['site'] });
    const kept = JSON.parse(world.files.written.get(CHOSEN) ?? '{}');
    const second = { ...kept.asked[0], of: LEFT_OUT.places, name: 'every Loop workspace', ask: { every: ['loop'] } };
    world.files.written.set(CHOSEN, JSON.stringify({ ...kept, asked: [...kept.asked, second] }));

    [world.short, world.leftOut] = [undefined, LEFT_OUT];

    expect(naming(await update(world))).toHaveLength(1);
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
