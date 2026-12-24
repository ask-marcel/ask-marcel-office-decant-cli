import { describe, expect, it } from 'bun:test';
import { EXIT_DONE, EXIT_DONE_WITH_FAILURES, EXIT_STOPPED } from './exit-code.ts';
import { BUSY, DENIED, SITE, DOCS, SALES, GENERAL, SLOW, worldOf, run, update, NOT_COMPLETE, missing, chosen, nothingLeft, pathsUnder } from '../test-helpers/first-copy-world.ts';

describe('a site chosen alone whose libraries are still to be chosen', () => {
  const OPEN = 'You have not chosen the libraries of Projects yet. Run ask-marcel-office-sync, choose Projects, then its libraries.';

  for (const [what, key] of [
    ['its list of libraries is refused', `drives of ${SITE.id}`],
    ['the site itself is refused', SITE.webUrl],
  ] as const) {
    it(
      `when ${what}, no update takes a library that nobody chose, and each says that the choice is open`,
      async () => {
        const world = worldOf();
        world.refused.set(key, BUSY);
        expect((await run(world, { siteUrl: SITE.webUrl })).exit).toBe(EXIT_STOPPED);
        world.refused.clear();

        for (const ran of [await update(world), await update(world)]) {
          expect(ran.exit).toBe(EXIT_DONE_WITH_FAILURES);
          expect(ran.shown).toContain(OPEN);
          expect(missing(ran)).toBe(`${NOT_COMPLETE} Projects`);
        }
        expect(pathsUnder(world, 'Projects/')).toStrictEqual([]);

        const answered = await run(world, { siteUrl: SITE.webUrl }, ['1']);
        expect(answered.exit).toBe(EXIT_DONE);
        expect((await update(world)).exit).toBe(EXIT_DONE);
        expect(pathsUnder(world, 'Projects/Documents').length).toBeGreaterThan(0);
        expect(pathsUnder(world, 'Projects/Drawings')).toStrictEqual([]);
        nothingLeft(world);
      },
      SLOW
    );
  }

  it('the only library of the site is taken, since there is no other to choose', async () => {
    const world = worldOf();
    world.drives.set(SITE.id, [DOCS]);
    world.refused.set(`drives of ${SITE.id}`, BUSY);
    await run(world, { siteUrl: SITE.webUrl });
    world.refused.clear();

    expect((await update(world)).exit).toBe(EXIT_DONE);
    expect(pathsUnder(world, 'Projects/Documents').length).toBeGreaterThan(0);
    nothingLeft(world);
  });

  it('the choice is no longer open once the only library is known, although it does not come yet', async () => {
    const world = worldOf();
    world.drives.set(SITE.id, [DOCS]);
    world.refused.set(`drives of ${SITE.id}`, BUSY);
    await run(world, { siteUrl: SITE.webUrl });
    expect(chosen(world).sources[0]).toMatchObject({ id: SITE.id, open: true });
    world.refused.clear();
    world.refused.set(DOCS.id, BUSY);

    expect(missing(await update(world))).toBe(`${NOT_COMPLETE} Projects (Documents)`);
    expect(chosen(world).sources[0]).not.toHaveProperty('open');
  });

  it('an answer that is not a choice keeps nothing', async () => {
    const world = worldOf();

    expect((await run(world, { siteUrl: SITE.webUrl }, ['9'])).exit).toBe(EXIT_STOPPED);

    nothingLeft(world);
  });
});

describe('a list of sites that came without a part', () => {
  it(
    'copies what it has, keeps the question open, and the site it lacked comes with the next update',
    async () => {
      const world = worldOf();
      world.short = BUSY;
      const first = await run(world, { every: ['site'] });
      expect(first.exit).toBe(EXIT_DONE_WITH_FAILURES);
      expect(missing(first)).toBe(`${NOT_COMPLETE} every site (sites shared with you)`);
      expect(pathsUnder(world, 'Projects/Documents').length).toBeGreaterThan(0);
      expect((await update(world)).exit).toBe(EXIT_DONE_WITH_FAILURES);
      world.short = undefined;

      expect((await update(world)).exit).toBe(EXIT_DONE);
      expect(pathsUnder(world, 'Archive/').length).toBeGreaterThan(0);
      nothingLeft(world);
    },
    SLOW
  );

  it('is asked for one time in a run, whatever is found through it', async () => {
    const world = worldOf();
    world.short = BUSY;
    await run(world, { every: ['site', 'loop', 'lists', 'notebook'] });

    expect(world.asked.filter((one) => one === 'sites')).toHaveLength(1);
  });

  it('says one time how many sites were not found, also when a missing part of it is asked for again', async () => {
    const world = worldOf();
    world.unfound = 2;
    world.short = BUSY;
    const named = (ran: { readonly shown: ReadonlyArray<string> }): ReadonlyArray<string> => ran.shown.filter((line) => line.includes('2 sites'));

    expect(named(await run(world, { every: ['site', 'loop', 'lists', 'notebook'] }))).toHaveLength(1);
    expect(named(await update(world))).toStrictEqual([]);

    world.short = undefined;
    await update(world);
    nothingLeft(world);
  });

  it('says in the picker how many sites were not found', async () => {
    const world = worldOf();
    world.unfound = 1;

    expect((await run(world, {}, ['q'])).shown.some((line) => line.includes('1 site that it then did not find'))).toBe(true);
  });

  it(
    'a part the person can never read keeps nothing open after the third day',
    async () => {
      const world = worldOf();
      world.short = DENIED;
      await run(world, { every: ['site'] });
      const exits: number[] = [];
      for (const day of [13, 14, 15]) {
        world.day = `2026-10-${day}`;
        exits.push((await update(world)).exit);
      }

      expect(exits).toEqual([EXIT_DONE_WITH_FAILURES, EXIT_DONE, EXIT_DONE]);
    },
    SLOW
  );

  it('does not take the place of a longer stored list, and the choice says that it may be short', async () => {
    const world = worldOf();
    await run(world, { every: ['site'] });
    const stored = world.files.written.get('kb/.sites.json');
    world.short = BUSY;

    const picked = await run(world, { refresh: true }, ['q']);

    expect(picked.shown.some((line) => line.includes('Microsoft did not give the list of sites'))).toBe(true);
    expect(world.files.written.get('kb/.sites.json')).toBe(stored);
  });

  it(
    'a stored list that is short, or of a version that did not say so, is read again for every site',
    async () => {
      const world = worldOf();
      world.short = BUSY;
      await run(world, {}, ['q']);
      world.short = undefined;
      await run(world, { every: ['site'] });
      expect(pathsUnder(world, 'Archive/').length).toBeGreaterThan(0);

      const older = worldOf();
      older.files.written.set('kb/.sites.json', JSON.stringify({ version: 1, listedAt: '2026-10-01T08:00:00Z', sites: [SITE] }));
      await run(older, { every: ['site'] });
      expect(pathsUnder(older, 'Archive/').length).toBeGreaterThan(0);
    },
    SLOW
  );
});

describe('an update of some kinds of source only', () => {
  it(
    'leaves what is missing of the other kinds in the file, and still says it',
    async () => {
      const world = worldOf();
      world.refused.set(GENERAL.id, BUSY);
      world.refused.set('tasks of plan-1', BUSY);
      await run(world, { every: ['team', 'plan'] });
      world.refused.clear();
      world.asked.length = 0;

      const plans = await update(world, { scope: { only: ['plan'] } });
      expect(plans.exit).toBe(EXIT_DONE_WITH_FAILURES);
      expect(missing(plans)).toBe(`${NOT_COMPLETE} Sales (General)`);
      expect(world.asked).not.toContain(GENERAL.id);
      expect(chosen(world).sources.map((one) => one.id)).toEqual([SALES.id]);

      expect((await update(world)).exit).toBe(EXIT_DONE);
      nothingLeft(world);
    },
    SLOW
  );
});
