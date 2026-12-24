import { describe, expect, it } from 'bun:test';
import { EXIT_DONE, EXIT_DONE_WITH_FAILURES, EXIT_STOPPED } from './exit-code.ts';
import {
  BUSY,
  DENIED,
  DOCS,
  NOT_COMPLETE,
  PLANS,
  SIGNED_OUT,
  SITE,
  SLOW,
  chosen,
  missing,
  nothingLeft,
  pathsUnder,
  rowsOf,
  run,
  update,
  worldOf,
} from '../test-helpers/first-copy-world.ts';
import type { World } from '../test-helpers/first-copy-world.ts';

const LIBRARIES = `drives of ${SITE.id}`;
const OPEN = 'You have not chosen the libraries of Projects yet. Run ask-marcel-office-sync, choose Projects, then its libraries.';

const holding = async (): Promise<World> => {
  const world = worldOf();
  await run(world, { siteUrl: SITE.webUrl, driveIds: [DOCS.id] });
  expect(pathsUnder(world, 'Projects/Documents')).not.toHaveLength(0);
  return world;
};

const comes = async (world: World, folder: string): Promise<void> => {
  world.refused.clear();
  expect((await update(world)).exit).toBe(EXIT_DONE);
  expect(pathsUnder(world, folder)).not.toHaveLength(0);
  nothingLeft(world);
};

describe('a site chosen again', () => {
  it('keeps its missing library when the answer is no choice', async () => {
    const world = worldOf();
    world.refused.set(PLANS.id, BUSY);
    await run(world, { siteUrl: SITE.webUrl, driveIds: [DOCS.id, PLANS.id] });
    const before = chosen(world);

    expect((await run(world, { siteUrl: SITE.webUrl }, ['zz'])).exit).toBe(EXIT_STOPPED);

    expect(chosen(world)).toEqual(before);
    await comes(world, 'Projects/Drawings');
  });

  it('keeps an open question when the answer is no choice', async () => {
    const world = worldOf();
    world.refused.set(LIBRARIES, BUSY);
    await run(world, { siteUrl: SITE.webUrl });
    world.refused.clear();

    await run(world, { siteUrl: SITE.webUrl }, ['zz']);

    expect(missing(await update(world))).toBe(`${NOT_COMPLETE} Projects`);
  });

  it('gets a further library that was chosen while the site itself was refused', async () => {
    const world = await holding();
    world.refused.set(SITE.webUrl, BUSY);
    await run(world, { siteUrl: SITE.webUrl, driveIds: [PLANS.id] });

    await comes(world, 'Projects/Drawings');
  });

  it('gets all of its libraries when every site was chosen while the list of sites was refused', async () => {
    const world = await holding();
    world.refused.set('teams', BUSY);
    world.short = BUSY;
    world.refused.set(LIBRARIES, BUSY);
    await run(world, { every: ['site'] });
    world.short = undefined;

    await comes(world, 'Projects/Drawings');
  });

  it('a list of sites read again for what it lacked asks no site for its libraries again', async () => {
    const world = worldOf();
    world.short = BUSY;
    await run(world, { every: ['site'] });
    world.asked.length = 0;

    await update(world);

    expect(world.asked).not.toContain(LIBRARIES);
  });

  it('gets both libraries that were chosen one after the other', async () => {
    const world = worldOf();
    world.refused.set(LIBRARIES, BUSY);
    await run(world, { siteUrl: SITE.webUrl, driveIds: [DOCS.id] });
    await run(world, { siteUrl: SITE.webUrl, driveIds: [PLANS.id] });

    await comes(world, 'Projects/Drawings');
    expect(pathsUnder(world, 'Projects/Documents')).not.toHaveLength(0);
  });

  it('keeps the library named before when the person then answers with another one', async () => {
    const world = worldOf();
    world.refused.set(LIBRARIES, BUSY);
    await run(world, { siteUrl: SITE.webUrl, driveIds: [PLANS.id] });
    world.refused.clear();

    const answered = await run(world, { siteUrl: SITE.webUrl }, ['1']);

    expect(missing(answered)).toBe(`${NOT_COMPLETE} Projects`);
    expect(rowsOf(world).map(({ item }) => item)).toEqual(['Projects']);
    expect(pathsUnder(world, 'Projects/Documents')).not.toHaveLength(0);
    await comes(world, 'Projects/Drawings');
  });

  it(
    'names the library that is missing and the list that is refused, and keeps the days of the library',
    async () => {
      const world = worldOf();
      world.refused.set(DOCS.id, DENIED);
      await run(world, { siteUrl: SITE.webUrl, driveIds: [DOCS.id] });
      world.refused.set(LIBRARIES, DENIED);
      await run(world, { siteUrl: SITE.webUrl, driveIds: [PLANS.id] });

      const parts = [{ id: DOCS.id, refused: ['2026-10-12'] }];
      expect(chosen(world).sources).toMatchObject([{ refused: ['2026-10-12'], wanted: [PLANS.id], unlisted: true, parts }]);
      expect(rowsOf(world).map(({ item }) => item)).toEqual(['Projects', 'Documents']);

      for (const day of [13, 14]) {
        world.day = `2026-10-${day}`;
        await update(world);
      }
      expect(rowsOf(world).map(({ item, list }) => `${list}: ${item}`)).toEqual(['no-access: Documents', 'no-access: Projects']);
      expect((await update(world)).exit).toBe(EXIT_DONE);
      world.day = '2026-10-15';
      world.refused.delete(DOCS.id);
      expect((await update(world)).exit).toBe(EXIT_DONE);
      expect(pathsUnder(world, 'Projects/Documents')).not.toHaveLength(0);
      world.day = '2026-10-16';
      await comes(world, 'Projects/Drawings');
    },
    SLOW
  );

  it('still misses a library whose documents a killed run had listed and not written', async () => {
    const world = worldOf();
    const document = { id: 'item-drive-2', name: 'Note.docx', kind: 'file', size: 10, path: 'Note.docx', lastModified: '2026-09-08T16:20:11Z', cTag: 'c1', webUrl: '' };
    const drives = { [PLANS.id]: { name: PLANS.name, pending: [{ kind: 'convert', item: document }], items: {}, retry: {} } };
    const state = { version: 1, source: { kind: 'site', ...SITE }, lastRun: '', drives };
    world.files.written.set('kb/SharePoint sites/Projects/.sync-state.json', JSON.stringify(state));
    world.files.written.set('kb/.chosen-sources.json', JSON.stringify({ version: 1, sources: [{ kind: 'site', ...SITE, parts: [PLANS] }], asked: [] }));

    expect(missing(await run(world, { siteUrl: SITE.webUrl, driveIds: [DOCS.id] }))).toBe(`${NOT_COMPLETE} Projects (Drawings)`);

    await comes(world, 'Projects/Drawings');
  });

  it('gets its named library on a day on which its list rests', async () => {
    const world = worldOf();
    const refusal = { refused: ['2026-10-10', '2026-10-11', '2026-10-12'], asked: '2026-10-12' };
    const entry = { kind: 'site', ...SITE, ...refusal, unlisted: true, parts: [DOCS] };
    world.files.written.set('kb/.chosen-sources.json', JSON.stringify({ version: 1, sources: [entry], asked: [] }));

    expect((await update(world)).exit).toBe(EXIT_DONE);

    expect(world.asked).not.toContain(LIBRARIES);
    expect(pathsUnder(world, 'Projects/Documents')).not.toHaveLength(0);
  });

  it('stops the update when the sign-in ended at its list, also with a library in the copy', async () => {
    const world = await holding();
    world.refused.set(LIBRARIES, BUSY);
    await run(world, { siteUrl: SITE.webUrl, driveIds: [PLANS.id] });
    world.refused.set(LIBRARIES, SIGNED_OUT);

    expect((await update(world)).exit).toBe(EXIT_STOPPED);
    await comes(world, 'Projects/Drawings');
  });

  it('updates what the copy has while its question is open', async () => {
    const world = await holding();
    world.refused.set(LIBRARIES, BUSY);
    await run(world, { siteUrl: SITE.webUrl });
    world.refused.clear();
    world.asked.length = 0;

    const ran = await update(world);

    expect(ran.exit).toBe(EXIT_DONE_WITH_FAILURES);
    expect(ran.shown).toContain(OPEN);
    expect(world.asked).toContain(`delta-${DOCS.id}`);
    expect(pathsUnder(world, 'Projects/Drawings')).toStrictEqual([]);
  });

  it('takes the named library of a site whose question is open, and leaves the question', async () => {
    const world = worldOf();
    world.refused.set(LIBRARIES, BUSY);
    await run(world, { siteUrl: SITE.webUrl });
    await run(world, { siteUrl: SITE.webUrl, driveIds: [PLANS.id] });
    world.refused.clear();

    const ran = await update(world);

    expect(ran.shown).toContain(OPEN);
    expect(pathsUnder(world, 'Projects/Drawings')).not.toHaveLength(0);
    expect(pathsUnder(world, 'Projects/Documents')).toStrictEqual([]);
    expect((await run(world, { siteUrl: SITE.webUrl }, ['1'])).exit).toBe(EXIT_DONE);
    nothingLeft(world);
  });

  it('lets a library go that the site does not have, and keeps the one that it has', async () => {
    const world = worldOf();
    world.refused.set(LIBRARIES, BUSY);
    await run(world, { siteUrl: SITE.webUrl, driveIds: ['drive-9'] });
    world.refused.clear();
    expect((await update(world)).exit).toBe(EXIT_DONE_WITH_FAILURES);
    nothingLeft(world);

    world.refused.set(DOCS.id, BUSY);
    await run(world, { siteUrl: SITE.webUrl, driveIds: [DOCS.id] });
    expect((await run(world, { siteUrl: SITE.webUrl, driveIds: ['drive-9'] })).exit).toBe(EXIT_STOPPED);
    await comes(world, 'Projects/Documents');
  });
});

describe('a plan chosen again on a day on which no list names it', () => {
  it('stays in the file at each write of that run, so a kill at any of them loses nothing', async () => {
    const world = worldOf();
    world.refused.set('plans', BUSY);
    await run(world, { planId: 'Budget' });
    world.refused.clear();
    world.refused.set('groups', DENIED);
    const kept: number[] = [];
    const { writeText } = world.files;
    const files = {
      ...world.files,
      writeText: async (path: string, text: string): ReturnType<typeof writeText> => {
        const written = await writeText(path, text);
        kept.push(chosen(world).asked.length);
        return written;
      },
    };

    const again = await run({ ...world, files }, { planId: 'Budget' });

    expect(again.message).toBe('no plan you can read is Budget');
    expect(kept.length).toBeGreaterThan(0);
    expect(kept).not.toContain(0);

    world.refused.clear();
    await update(world);
    expect(pathsUnder(world, 'Planner/Budget')).not.toHaveLength(0);
    nothingLeft(world);
  });
});

describe('the name of a chat that nobody has', () => {
  const beside = { chat: 'Nobody', siteUrl: SITE.webUrl, driveIds: [DOCS.id] };

  it('takes no refused source that was chosen with it out of the file', async () => {
    const world = worldOf();
    world.refused.set(LIBRARIES, BUSY);

    const first = await run(world, beside);

    expect(first.exit).toBe(EXIT_DONE_WITH_FAILURES);
    expect(first.shown.some((line) => line.includes('no chat of yours is named Nobody'))).toBe(true);
    expect(missing(first)).toBe(`${NOT_COMPLETE} Projects`);
    await comes(world, 'Projects/Documents');
  });

  it('goes when the list of the chats comes, after a day on which it was refused', async () => {
    const world = worldOf();
    world.refused.set('chats', BUSY);
    world.refused.set(LIBRARIES, BUSY);
    await run(world, beside);
    expect(chosen(world).sources).toHaveLength(2);

    world.refused.clear();
    const said = await update(world);
    expect(said.exit).toBe(EXIT_DONE_WITH_FAILURES);
    expect(said.shown.some((line) => line.includes('no chat of yours is named Nobody'))).toBe(true);
    expect(pathsUnder(world, 'Projects/Documents')).not.toHaveLength(0);
    nothingLeft(world);
    expect((await update(world)).exit).toBe(EXIT_DONE);
  });
});
