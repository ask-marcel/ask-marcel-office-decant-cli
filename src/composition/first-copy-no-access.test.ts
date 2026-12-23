import { describe, expect, it } from 'bun:test';
import type { RunSyncInput } from '../use-cases/run-sync.ts';
import { EXIT_DONE, EXIT_DONE_WITH_FAILURES } from './exit-code.ts';
import { DENIED, SITE, SLOW, missing, nothingLeft, reasons, run, update, worldOf } from '../test-helpers/first-copy-world.ts';

const SOURCES: ReadonlyArray<readonly [string, string, Partial<RunSyncInput>]> = [
  ['Mailbox', 'mail', { mailbox: true }],
  ['Calendar', 'calendar', { calendar: true }],
  ['People', 'teams', { people: true }],
  ['Chats', 'chats', { chats: true }],
  ['Tasks', 'tasks of list-1', { every: ['todo'] }],
  ['Notes', 'sections of notebook-1', { every: ['notebook'] }],
  ['Projects (lists)', 'lists', { listsSite: SITE.webUrl }],
];

describe('a source that Microsoft refuses for good with a 403, beside one that comes', () => {
  for (const [name, key, input] of SOURCES) {
    it(
      `${name} is told as no access on the third day, and rests after that`,
      async () => {
        const world = worldOf();
        world.refused.set(key, DENIED);
        expect((await run(world, { groupId: 'group-1', ...input })).exit).toBe(EXIT_DONE_WITH_FAILURES);

        world.day = '2026-10-13';
        expect((await update(world)).exit).toBe(EXIT_DONE_WITH_FAILURES);
        world.day = '2026-10-14';
        const third = await update(world);
        world.day = '2026-10-15';
        const fourth = await update(world);

        expect([third.exit, fourth.exit]).toEqual([EXIT_DONE, EXIT_DONE]);
        expect(reasons(third, 'skipped')).toEqual([expect.stringContaining(`${name}: no access`)]);
        expect([missing(fourth), reasons(fourth, 'skipped'), reasons(fourth, 'failed')]).toEqual([undefined, [], []]);
        world.refused.clear();
        world.day = '2026-10-16';
        await update(world);
        nothingLeft(world);
      },
      SLOW
    );
  }
});
