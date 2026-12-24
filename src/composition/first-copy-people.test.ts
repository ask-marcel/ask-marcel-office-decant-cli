import { describe, expect, it } from 'bun:test';
import { EXIT_DONE, EXIT_DONE_WITH_FAILURES, EXIT_STOPPED } from './exit-code.ts';
import { BUSY, CHOSEN, SIGNED_OUT, chosen, missing, nothingLeft, rowsOf, run, update, worldOf } from '../test-helpers/first-copy-world.ts';
import type { World } from '../test-helpers/first-copy-world.ts';

const AGAIN = 'People: no update asks for it by itself. To ask again, run ask-marcel-office-sync --people.';

const nobodyAsksAgain = async (world: World): Promise<void> => {
  world.refused.clear();
  const later = await update(world);

  expect(later.exit).toBe(EXIT_DONE);
  expect(later.runs.map((one) => one.kind)).not.toContain('people');
  nothingLeft(world);
};

describe('the people directory, which costs a call for each person', () => {
  it('in the copy and refused when an update names it is not owed: the next update asks for nobody', async () => {
    const world = worldOf();
    await run(world, { people: true, mailbox: true });
    world.refused.set('teams', BUSY);

    const refused = await update(world, { people: true });

    expect(refused.exit).toBe(EXIT_DONE_WITH_FAILURES);
    expect(refused.shown.filter((line) => line.startsWith('People:'))).toEqual(['People: failed at listTeams: HTTP 429']);
    expect(missing(refused)).toBeUndefined();
    world.asked.length = 0;
    await nobodyAsksAgain(world);
    expect(world.asked).not.toContain('teams');
  });

  it('named beside another source and refused is named as failed with the way to ask again, and no later run owes it', async () => {
    const world = worldOf();
    world.refused.set('teams', BUSY);

    const first = await run(world, { people: true, mailbox: true });

    expect(first.exit).toBe(EXIT_DONE_WITH_FAILURES);
    expect(rowsOf(world)).toContainEqual(expect.objectContaining({ source_kind: 'people', source: 'People', list: 'failed', message: 'failed at listTeams: HTTP 429' }));
    expect(first.shown.filter((line) => line.startsWith('People:'))).toEqual([AGAIN, 'People: failed at listTeams: HTTP 429']);
    const report = world.files.written.get('kb/_sync-report.md') ?? '';
    expect(report).toContain('To try again, run ask-marcel-office-sync --people:\n- People: failed at listTeams: HTTP 429');
    expect(report.split('People: ')).toHaveLength(2);
    expect(world.files.written.get(CHOSEN)).not.toContain('"people"');
    expect(missing(first) ?? '').not.toContain('People');
    await nobodyAsksAgain(world);
  });

  it('chosen by hand in the picker and refused stops the run with the way to ask again, and no later run owes it', async () => {
    const world = worldOf();
    world.refused.set('teams', BUSY);

    const first = await run(world, {}, ['p']);

    expect([first.exit, first.message]).toEqual([EXIT_STOPPED, 'HTTP 429']);
    expect(first.shown).toContain(AGAIN);
    expect(world.files.written.get(CHOSEN) ?? '').not.toContain('"people"');
    expect(missing(first)).toBeUndefined();
    await nobodyAsksAgain(world);
  });

  it('refused by a sign-in that ended says only that', async () => {
    const world = worldOf();
    world.refused.set('teams', SIGNED_OUT);

    const { exit, message, shown } = await run(world, { people: true, mailbox: true });

    expect([exit, message]).toEqual([EXIT_STOPPED, 'sign in again']);
    expect(shown).not.toContain(AGAIN);
  });

  it('that an earlier version kept as missing leaves the file at the next run, and nobody asks for it', async () => {
    const world = worldOf();
    const sources = [
      { kind: 'people', id: 'people', name: 'People', since: '2026-10-11' },
      { kind: 'group', id: 'group-1', name: 'North', since: '2026-10-11' },
    ];
    const kept = JSON.stringify({ version: 1, sources, asked: [] });
    world.files.written.set(CHOSEN, kept);
    await update(world, { dryRun: true });
    expect(world.files.written.get(CHOSEN)).toBe(kept);
    world.refused.set('threads of group-1', BUSY);

    const ran = await update(world);

    expect(missing(ran)).not.toContain('People');
    expect(chosen(world).sources.map(({ id }) => id)).toEqual(['group-1']);
    expect(world.asked).not.toContain('teams');
  });

  it('that is all an earlier version kept as missing leaves an empty file', async () => {
    const world = worldOf();
    world.files.written.set(CHOSEN, JSON.stringify({ version: 1, sources: [{ kind: 'people', id: 'people', name: 'People', since: '2026-10-11' }], asked: [] }));

    expect((await update(world)).exit).toBe(EXIT_DONE);
    nothingLeft(world);
  });
});
