import { describe, expect, it } from 'bun:test';
import { err } from '../domain/result.ts';
import { BUSY, CHOSEN, DENIED, NOT_COMPLETE, OTHER, liveFiles, missing, nothingLeft, run, update, worldOf } from '../test-helpers/first-copy-world.ts';
import { EXIT_DONE, EXIT_DONE_WITH_FAILURES, EXIT_STOPPED } from './exit-code.ts';

describe('the notebooks of one site that Microsoft refuses to list', () => {
  for (const [how, input, answers] of [
    ['named by kind', { every: ['notebook'] }, []],
    ['taken with all in the picker', {}, ['all']],
  ] as const) {
    it(`${how}: they are named, asked for again, and only those are added`, async () => {
      const world = worldOf();
      world.refused.set('notebooks of site-2', BUSY);

      const first = await run(world, { ...input, every: 'every' in input ? [...input.every] : undefined }, answers);
      expect(first.exit).toBe(EXIT_DONE_WITH_FAILURES);
      expect(missing(first)).toBe(`${NOT_COMPLETE} every notebook (Archive)`);
      expect(first.runs.filter((one) => one.kind === 'notebook' && one.id !== '').map((one) => one.source)).toContain('Notes');

      world.refused.clear();
      const later = await update(world);
      expect(later.exit).toBe(EXIT_DONE);
      expect(later.runs.filter((one) => one.kind === 'notebook').map((one) => one.source)).toEqual(['Notes', 'Diary']);
      nothingLeft(world);
    });
  }

  it('a notebook named by itself that may be in that site is kept, and comes with the next update', async () => {
    const world = worldOf();
    world.refused.set('notebooks of site-2', BUSY);

    const first = await run(world, { notebookId: 'Diary' });
    expect(first.exit).toBe(EXIT_STOPPED);
    expect(first.message).toContain('HTTP 429');

    world.refused.clear();
    const later = await update(world);
    expect(later.runs.map((one) => one.source)).toEqual(['Diary']);
    nothingLeft(world);
  });

  it('a notebook named by itself that no site gives is a name nobody knows when the refusal is for good', async () => {
    const world = worldOf();
    world.refused.set('notebooks of site-2', DENIED);

    const first = await run(world, { notebookId: 'Diary' });

    expect(first.exit).toBe(EXIT_STOPPED);
    expect(first.message).toContain('no notebook you can read is Diary');
    nothingLeft(world);
  });
});

describe('one source named by itself while a list is not whole', () => {
  for (const [what, input, name] of [
    ['a notebook', { notebookId: 'Diary' }, 'Diary'],
    ['the lists of a site', { listsSite: OTHER.name }, `${OTHER.name} (lists)`],
  ] as const) {
    it(`${what} that can be on the part of the sites that was refused is kept, and comes with the next update`, async () => {
      const world = worldOf();
      world.short = BUSY;

      const first = await run(world, input);
      expect([first.exit, first.message]).toEqual([EXIT_STOPPED, expect.stringContaining('HTTP 429')]);

      world.short = undefined;
      const later = await update(world);
      expect(later.runs.map((one) => one.source)).toEqual([name]);
      nothingLeft(world);
    });
  }

  it('a plan that can be of the group that was refused is kept, and comes with the next update', async () => {
    const world = worldOf();
    world.refused.set('plans of group-2', BUSY);

    const first = await run(world, { planId: 'Budget' });
    expect([first.exit, first.message]).toEqual([EXIT_STOPPED, expect.stringContaining('HTTP 429')]);

    world.refused.clear();
    const later = await update(world);
    expect(later.runs.map((one) => one.source)).toEqual(['Budget']);
    nothingLeft(world);
  });
});

describe('a choice made in the picker while a list is not whole', () => {
  it('all keeps the plans of the group that was refused, and the next update adds only those', async () => {
    const world = worldOf();
    world.refused.set('plans of group-2', BUSY);

    expect(missing(await run(world, {}, ['all']))).toBe(`${NOT_COMPLETE} every plan (South)`);

    world.refused.clear();
    const later = await update(world);
    expect(later.runs.filter((one) => one.kind === 'plan').map((one) => one.source)).toEqual(['Offsite', 'Budget']);
    nothingLeft(world);
  });

  it('a stored list of sites that lacks a part still draws the choice, which says so', async () => {
    const world = worldOf();
    world.short = BUSY;
    await run(world, {}, ['q']);
    world.short = undefined;

    const second = await run(world, {}, ['q']);

    expect(second.shown.some((line) => line.includes('Microsoft did not give the list of sites'))).toBe(true);
    expect(world.asked.filter((one) => one === 'sites')).toHaveLength(1);
  });

  it('a list of sites read again beside the work, and that lacks a part, leaves the stored one', async () => {
    const world = worldOf();
    await run(world, {}, ['m']);
    const stored = world.files.written.get('kb/.sites.json');
    world.short = BUSY;

    await run(world, {}, ['m']);

    expect(stored).toContain(OTHER.name);
    expect(world.files.written.get('kb/.sites.json')).toBe(stored);
    expect(world.asked.filter((one) => one === 'sites')).toHaveLength(2);
  });
});

it('a choice made in the picker that cannot be written down stops the run before it copies anything', async () => {
  const disk = liveFiles();
  const world = worldOf({
    ...disk,
    writeText: async (path, text) => (path === CHOSEN ? err({ kind: 'write-failed', path, message: 'EACCES: permission denied' }) : disk.writeText(path, text)),
  });

  const first = await run(world, {}, ['m']);

  expect(first.exit).toBe(EXIT_STOPPED);
  expect(first.message).toContain(CHOSEN);
  expect(world.asked).not.toContain('mail');
});
