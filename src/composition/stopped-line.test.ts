import { describe, expect, it } from 'bun:test';
import { run, SALES, update, worldOf } from '../test-helpers/first-copy-world.ts';
import { EXIT_DONE, EXIT_STOPPED } from './exit-code.ts';
import { stoppedLine } from './stopped-line.ts';

const HOW = 'To choose from a list of the names, run ask-marcel-office-sync with no source flag.';

describe('the last line of a run that stopped', () => {
  for (const step of ['findGroup', 'findTodoList', 'findTeam', 'findNotebook', 'findListsSite', 'findPlan']) {
    it(`says how to see the right names when nothing has the name that was given: ${step}`, () => {
      expect(stoppedLine({ step, cause: 'bad-choice', message: 'nothing is called Slaes' })).toBe(`failed at ${step}: nothing is called Slaes. ${HOW}`);
    });
  }

  it('says only what failed for any other cause', () => {
    expect(stoppedLine({ step: 'findPlan', cause: 'transient', message: 'busy' })).toBe('failed at findPlan: busy');
    expect(stoppedLine({ step: 'pickSite', cause: 'bad-choice', message: 'no such choice: 9' })).toBe('failed at pickSite: no such choice: 9');
  });
});

describe('a wrong team name in the first set-up', () => {
  it('leaves no source behind, and the same command with the right name goes well', async () => {
    const world = worldOf();
    const named = { mailbox: true, every: ['todo' as const] };

    const wrong = await run(world, { ...named, teamId: 'Slaes' });
    const left = [...world.files.written.keys()];
    const right = await run(world, { ...named, teamId: SALES.name });

    expect({ exit: wrong.exit, message: wrong.message }).toEqual({ exit: EXIT_STOPPED, message: 'no team you belong to is Slaes' });
    expect(left.filter((path) => !path.startsWith('kb/.'))).toStrictEqual([]);
    expect(right.exit).toBe(EXIT_DONE);
    expect(right.runs.map((one) => one.kind).toSorted((a, b) => a.localeCompare(b))).toEqual(['mailbox', 'team', 'todo']);
    expect((await update(world)).exit).toBe(EXIT_DONE);
  }, 60_000);
});
