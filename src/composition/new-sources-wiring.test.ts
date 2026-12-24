import { describe, expect, it } from 'bun:test';
import { ok } from '../domain/result.ts';
import type { MarcelCommand } from '../infra/drive-reader-marcel.ts';
import type { UpdateInput } from '../use-cases/update-when-stale.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createDriveReaderFake } from '../test-helpers/drive-reader-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createOpenSourcesFake } from '../test-helpers/open-sources-fake.ts';
import type { OpenSourcesFake, OpenSourcesSeed } from '../test-helpers/open-sources-fake.ts';
import { createPlanReaderFake } from '../test-helpers/plan-reader-fake.ts';
import { createPromptFake } from '../test-helpers/prompt-fake.ts';
import { createTeamReaderFake } from '../test-helpers/team-reader-fake.ts';
import type { TeamReaderSeed } from '../test-helpers/team-reader-fake.ts';
import type { HoldStore } from '../use-cases/hold-store.ts';
import type { Wait } from '../use-cases/ports/wait.ts';
import { buildDeps } from './build-deps.ts';
import type { DepOverrides } from './build-deps.ts';
import { readConfig } from './config.ts';

const FILE = 'kb/.new-sources.json';
const REPORT = 'kb/_sync-report.md';
const TEAM = { id: 't1', name: 'Contoso' };
const TEAM_STATE = JSON.stringify({ version: 1, source: { kind: 'team', ...TEAM }, lastRun: '2026-12-01T00:00:00Z', channels: { c1: { name: 'General', posts: {} } } });

const storeFiles = (): FilesFake => createFilesFake({ directories: { kb: ['Teams'], 'kb/Teams': ['Contoso'] }, texts: { 'kb/Teams/Contoso/.sync-state.json': TEAM_STATE } });

const UPDATE: UpdateInput = { command: 'update', driveIds: [], maxBytes: 1000, concurrency: 1, dryRun: false };

const OPEN: OpenSourcesSeed = { teams: [TEAM, { id: 't2', name: 'Payroll' }], channels: { t1: [{ id: 'c1', name: 'General' }] } };
const LATER: OpenSourcesSeed = {
  ...OPEN,
  teams: [...(OPEN.teams ?? []), { id: 't3', name: 'Budget' }],
  channels: {
    t1: [
      { id: 'c1', name: 'General' },
      { id: 'c2', name: 'Planning' },
    ],
  },
  siteUrls: { t3: 'https://contoso.sharepoint.com/sites/budget' },
};

// The knowledge base is free, and a look has all the time in the world.
const HOLD: HoldStore = async (_, work) => ok(await work());
const NEVER: Wait = async () => new Promise(() => undefined);

type Ran = { readonly shown: ReadonlyArray<string>; readonly open: OpenSourcesFake; readonly report: string };

// The run as the command line builds it, with a fake in place of each part that this store reaches.
const runAt = async (files: FilesFake, now: string, seed: OpenSourcesSeed, input: Partial<UpdateInput> = {}, team: TeamReaderSeed = {}): Promise<Ran> => {
  const [open, prompt] = [createOpenSourcesFake(seed), createPromptFake()];
  const { runSync, tellNew } = buildDeps(readConfig({ env: {}, interactive: false, timezone: '', machineTimezone: 'UTC' }), {
    files,
    logger: createLoggerFake(),
    reader: createDriveReaderFake(),
    team: createTeamReaderFake({ teams: [TEAM], ...team }),
    plan: createPlanReaderFake(),
    openSources: open,
    wait: NEVER,
    prompt,
    clock: createClockFake(now),
  });
  const asked = { ...UPDATE, ...input };
  await tellNew({ input: asked, ran: await runSync(asked), hold: HOLD });
  return { shown: prompt.shown, open, report: files.written.get(REPORT) ?? '' };
};

const DAY_1 = '2026-12-01T08:00:00Z';
const DAY_2 = '2026-12-02T08:00:00Z';

describe('the look for new sources at the end of an update', () => {
  it('says the number one time after the first look, in the report alone', async () => {
    const files = storeFiles();
    const { shown, report } = await runAt(files, DAY_1, OPEN);

    expect(report).toContain('\n## New, not copied\n\n1 source that you can open is not copied. Each source that is new from now on gets a line here.\n');
    expect(shown.filter((line) => line.startsWith('new sources:'))).toHaveLength(0);
    expect((await runAt(files, DAY_2, OPEN)).report).not.toContain('New, not copied');
  });

  it('says which listing gave no answer at the first look, and nothing at all when the store holds everything', async () => {
    const two = { ...OPEN, groups: [{ id: 'g1', name: 'Budget' }], failing: ['notebooks:own', 'plans:own'] };
    expect((await runAt(storeFiles(), DAY_1, two)).report).toContain(
      '2 sources that you can open are not copied. Each source that is new from now on gets a line here. Microsoft gave no full list for: plan, notebook.\n'
    );
    expect((await runAt(storeFiles(), DAY_1, { teams: [TEAM] })).report).not.toContain('New, not copied');
  });

  it('names each new source in the report and their number on stdout, until it is copied, and copies nothing', async () => {
    const files = storeFiles();
    await runAt(files, DAY_1, OPEN);
    const before = new Set(files.written.keys());
    const { shown, report } = await runAt(files, DAY_2, LATER);

    expect(report).toContain(
      '\n## New, not copied\n\nYou can open these since the first look for new sources, and nothing of them is copied.\n\n- Team: Budget, with its site\n- Channel: Planning (Contoso)\n'
    );
    expect(shown.filter((line) => line.startsWith('new sources:'))).toEqual(['new sources: 2']);
    expect([...files.written.keys()].filter((path) => !before.has(path) && !path.startsWith('kb/_runs/'))).toHaveLength(0);

    // An hour later: no look, and the same answer.
    const again = await runAt(files, '2026-12-02T09:00:00Z', LATER);
    expect([again.open.calls, again.shown.filter((line) => line.startsWith('new sources:'))]).toEqual([[], ['new sources: 2']]);
    // A run of some kinds writes the report again, and leaves the section in it.
    expect((await runAt(files, '2026-12-04T09:00:00Z', LATER, { scope: { only: ['team'] } })).report).toContain('- Team: Budget, with its site\n');
  });

  it('names a new team that waits for its site, and a site alone, and no name can break the report', async () => {
    const files = storeFiles();
    await runAt(files, DAY_1, OPEN);
    const teams = [...(OPEN.teams ?? []), { id: 't3', name: 'Budget\n## Not rechecked by this run\u202e' }];
    const waiting = await runAt(files, DAY_2, { ...LATER, teams, failing: ['address:t3'] });

    expect(waiting.report).toContain(
      '\n- Channel: Planning (Contoso)\n\nYou can open these too. Each one waits for the next look, because Microsoft did not say yet which site it has.\n\n- Team: Budget ## Not rechecked by this run\n'
    );
    expect(waiting.shown.filter((line) => line.startsWith('new sources:'))).toEqual(['new sources: 1']);

    const later = await runAt(files, '2026-12-02T14:00:00Z', { ...LATER, teams, sites: [{ id: 's9', name: 'Fair', webUrl: 'https://contoso.sharepoint.com/sites/fair' }] });
    expect(later.report).toContain('- Channel: Planning (Contoso)\n- Team: Budget ## Not rechecked by this run, with its site\n- Site: Fair\n');
    expect(later.report).not.toContain('waits for the next look');
  });

  it('comes after the sources are copied', async () => {
    const files = storeFiles();
    const team = createTeamReaderFake({ teams: [TEAM] });
    const order: string[] = [];
    const openSources = { ...createOpenSourcesFake(OPEN), teams: async () => ok([...order, ...team.calls].map((name) => ({ id: name, name }))) };
    const fakes: DepOverrides = {
      files,
      logger: createLoggerFake(),
      reader: createDriveReaderFake(),
      team,
      openSources,
      wait: NEVER,
      prompt: createPromptFake(),
      clock: createClockFake(DAY_1),
    };
    const { runSync, tellNew } = buildDeps(readConfig({ env: {}, interactive: false, timezone: '', machineTimezone: 'UTC' }), fakes);
    await tellNew({ input: UPDATE, ran: await runSync(UPDATE), hold: HOLD });

    expect(JSON.parse(files.written.get(FILE) ?? '{}').known).toContainEqual({ kind: 'team', id: 'postsDelta:c1:fresh', name: 'postsDelta:c1:fresh' });
  });

  it.each([
    ['an update with --only', { scope: { only: ['team' as const] } }, {}],
    ['an update with --skip', { scope: { skip: ['mailbox' as const] } }, {}],
    ['a dry run', { dryRun: true }, {}],
    ['a named run', { command: 'sync' as const, teamId: 't1' }, {}],
    ['a run that stops', {}, { failDelta: { kind: 'auth' as const, message: 'signed out' } }],
  ])('%s does not look', async (_, input, team) => {
    const files = storeFiles();
    const { open } = await runAt(files, DAY_1, OPEN, input, team);

    expect([open.calls, files.written.has(FILE)]).toEqual([[], false]);
  });

  it('an update of an empty knowledge base does not look', async () => {
    expect((await runAt(createFilesFake({ directories: { kb: [] } }), DAY_1, OPEN)).open.calls).toHaveLength(0);
  });

  it('a run with the reader of a test and no listing for the look does not look, and one with the commands of a test asks these', async () => {
    const asked: string[] = [];
    const names = ['search-all-accessible-sites', 'list-joined-teams', 'list-my-memberships', 'list-planner-plans', 'list-team-channels', 'list-onenote-notebooks'];
    const commandFor = (name: string): readonly [string, MarcelCommand] => [
      name,
      {
        execute: async () => {
          asked.push(name);
          return ok({ value: [] });
        },
      },
    ];
    const api = { graph: {}, fs: {}, commands: Object.fromEntries(names.map(commandFor)) };
    const run = async (more: DepOverrides): Promise<boolean> => {
      const files = storeFiles();
      const fakes = {
        files,
        logger: createLoggerFake(),
        team: createTeamReaderFake({ teams: [TEAM] }),
        prompt: createPromptFake(),
        clock: createClockFake(DAY_1),
        api,
        wait: NEVER,
        ...more,
      };
      const { runSync, tellNew } = buildDeps(readConfig({ env: {}, interactive: false, timezone: '', machineTimezone: 'UTC' }), fakes);
      await tellNew({ input: UPDATE, ran: await runSync(UPDATE), hold: HOLD });
      return files.written.has(FILE);
    };

    expect([await run({ reader: createDriveReaderFake() }), asked]).toEqual([false, []]);
    expect([await run({}), asked.toSorted((a, b) => a.localeCompare(b))]).toEqual([true, names.toSorted((a, b) => a.localeCompare(b))]);
  });
});
