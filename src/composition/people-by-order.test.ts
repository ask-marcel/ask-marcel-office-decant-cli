import { describe, expect, it } from 'bun:test';
import type { Person } from '../domain/person.ts';
import { emptyPeopleState, serializePeopleState, withPerson } from '../domain/people-state.ts';
import { SETTINGS_FILE } from '../domain/sync-window.ts';
import { createCalendarReaderFake } from '../test-helpers/calendar-reader-fake.ts';
import { createChatReaderFake } from '../test-helpers/chat-reader-fake.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createDriveReaderFake } from '../test-helpers/drive-reader-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import { createGroupReaderFake } from '../test-helpers/group-reader-fake.ts';
import { createListReaderFake } from '../test-helpers/list-reader-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createMailReaderFake } from '../test-helpers/mail-reader-fake.ts';
import { createNotebookReaderFake } from '../test-helpers/notebook-reader-fake.ts';
import type { PeopleReaderFake, PeopleReaderSeed } from '../test-helpers/people-reader-fake.ts';
import { createPeopleReaderFake } from '../test-helpers/people-reader-fake.ts';
import { createPlanReaderFake } from '../test-helpers/plan-reader-fake.ts';
import type { PromptFake } from '../test-helpers/prompt-fake.ts';
import { createPromptFake } from '../test-helpers/prompt-fake.ts';
import { createTeamReaderFake } from '../test-helpers/team-reader-fake.ts';
import { createTodoReaderFake } from '../test-helpers/todo-reader-fake.ts';
import type { UpdateInput } from '../use-cases/update-when-stale.ts';
import { buildDeps } from './build-deps.ts';
import { readConfig } from './config.ts';

// The whole wiring on a knowledge base that already holds the directory: what an update leaves alone,
// and what it says one time.
const SETTINGS = `kb/${SETTINGS_FILE}`;
const LAST_UPDATE = 'kb/.last-update.json';
const DANA_PAGE = 'kb/People/Dana Farrow.md';
const GONE_PAGE = 'kb/People/Left Already.md';
const NOTICE = 'People: update no longer refreshes the people directory';

const dana: Person = {
  id: 'dana',
  name: 'Dana Farrow',
  title: 'Chief Executive',
  department: '',
  email: '',
  phones: [],
  office: '',
  enabled: true,
  member: true,
  manager: undefined,
};

const STATE = serializePeopleState(
  withPerson(withPerson(emptyPeopleState(), 'dana', { file: DANA_PAGE, name: 'Dana Farrow', fingerprint: 'old' }), 'gone', {
    file: GONE_PAGE,
    name: 'Left Already',
    fingerprint: 'old',
  })
);

const holding = (settings?: string): FilesFake =>
  createFilesFake({
    directories: { kb: ['People'] },
    texts: { 'kb/People/.sync-state.json': STATE, [DANA_PAGE]: 'the page', [GONE_PAGE]: 'the page', ...(settings === undefined ? {} : { [SETTINGS]: settings }) },
  });

type Ran = { readonly ok: boolean; readonly why?: string; readonly sources: ReadonlyArray<string>; readonly people: PeopleReaderFake; readonly prompt: PromptFake };

const runs = async (files: FilesFake, input: Partial<UpdateInput>, answers: ReadonlyArray<string> = [], refused: PeopleReaderSeed = {}): Promise<Ran> => {
  const people = createPeopleReaderFake({ members: { 'team-all': [{ userId: 'dana', name: 'Dana Farrow' }] }, profiles: { dana }, ...refused });
  const prompt = createPromptFake(answers);
  const deps = buildDeps(readConfig({ env: {}, interactive: false, timezone: 'UTC', machineTimezone: 'UTC' }), {
    files,
    prompt,
    logger: createLoggerFake(),
    reader: createDriveReaderFake(),
    mail: createMailReaderFake(),
    group: createGroupReaderFake(),
    todo: createTodoReaderFake(),
    team: createTeamReaderFake({ teams: [{ id: 'team-all', name: 'Everyone' }], channels: { 'team-all': [{ id: 'ch-general', name: 'General' }] } }),
    people,
    calendar: createCalendarReaderFake(),
    chat: createChatReaderFake(),
    notebook: createNotebookReaderFake(),
    list: createListReaderFake(),
    plan: createPlanReaderFake(),
    clock: createClockFake(),
  });
  const done = await deps.runSync({ command: 'update', driveIds: [], maxBytes: 1000, concurrency: 1, dryRun: false, ...input });
  return { ok: done.ok, why: done.ok ? undefined : done.error.message, sources: done.ok ? done.value.map((run) => run.source) : [], people, prompt };
};

const noticesIn = (ran: Ran): number => ran.prompt.shown.filter((text) => text.startsWith(NOTICE)).length;

const ofPeople = (paths: ReadonlyArray<string>): ReadonlyArray<string> => paths.filter((path) => path.startsWith('kb/People/'));

describe('an update of a knowledge base that holds the people directory', () => {
  it('asks for no person and leaves every page as it is, also the page of somebody who left', async () => {
    const files = holding('{ "since": "all", "timezone": "UTC" }');

    const ran = await runs(files, {});

    expect([ran.ok, ran.sources, ran.people.calls]).toEqual([true, [], []]);
    expect([ofPeople(files.writeLog), files.moves]).toStrictEqual([[], []]);
  });

  it('says one time that the directory is no longer refreshed, and how to refresh it', async () => {
    const files = holding('{ "since": "all", "timezone": "UTC", "todoLists": "all" }');

    const first = await runs(files, {});
    const second = await runs(files, {});

    expect(first.prompt.shown.join('\n')).toContain('To refresh it, run ask-marcel-office-sync --people.');
    expect([noticesIn(first), noticesIn(second)]).toEqual([1, 0]);
    expect(JSON.parse(files.written.get(SETTINGS) ?? '')).toEqual({ since: 'all', timezone: 'UTC', todoLists: 'all', peopleUpdate: 'by-order' });
  });

  it('keeps that it was said when a later run keeps another reach', async () => {
    const files = holding('{ "since": "all", "timezone": "UTC" }');
    await runs(files, {});

    const later = await runs(files, { sinceDays: 7 });

    expect(noticesIn(later)).toBe(0);
    expect(JSON.parse(files.written.get(SETTINGS) ?? '')).toEqual({ sinceDays: 7, timezone: 'UTC', peopleUpdate: 'by-order' });
  });

  it('says it with no settings file too, and the next update still runs', async () => {
    const files = holding();

    const first = await runs(files, {});
    const second = await runs(files, {});

    expect([noticesIn(first), first.ok, noticesIn(second), second.ok]).toEqual([1, true, 0, true]);
  });

  // Counted as an update of some kinds, it would never move `at`, and `--max-age` would skip nothing.
  it('still counts as a full update without the directory, so --max-age knows its time', async () => {
    const files = holding('{ "since": "all", "timezone": "UTC" }');
    await files.writeText(LAST_UPDATE, '{ "at": "2026-01-01T00:00:00.000Z" }');

    await runs(files, {});
    const kept = JSON.parse(files.written.get(LAST_UPDATE) ?? '{}');
    const soon = await runs(files, { maxAgeMinutes: 60 });

    expect([kept.at, typeof kept.at]).toEqual([kept.last_run, 'string']);
    expect(kept.at).not.toBe('2026-01-01T00:00:00.000Z');
    expect(soon.prompt.shown.join('\n')).toContain('within --max-age 60: nothing to do');
  });

  it('says it in a dry run and keeps nothing', async () => {
    const files = holding('{ "since": "all", "timezone": "UTC" }');

    const ran = await runs(files, { dryRun: true });

    expect([noticesIn(ran), files.writeLog]).toEqual([1, []]);
  });

  it('refreshes it when the command names it, with --only or with --people, and says nothing', async () => {
    for (const input of [{ scope: { only: ['people'] } }, { people: true }] as const) {
      const files = holding('{ "since": "all", "timezone": "UTC" }');

      const ran = await runs(files, input);

      expect([ran.sources, ran.people.calls, noticesIn(ran)]).toEqual([['People'], ['teamMembers:team-all', 'profile:dana'], 0]);
      expect(files.moves.map((move) => move.from)).toEqual([GONE_PAGE]);
    }
  });

  it('names a person who would not read with the way to ask again, not with a next run that asks for nobody', async () => {
    const files = holding('{ "since": "all", "timezone": "UTC" }');

    const ran = await runs(files, { scope: { only: ['people'] } }, [], { failProfiles: ['dana'] });

    expect(ran.ok).toBe(true);
    for (const report of ['kb/_sync-report.md', 'kb/People/_sync-report.md']) {
      expect(files.written.get(report)).toContain('To try again, run ask-marcel-office-sync --people:\n- Dana Farrow: no such user: dana');
      expect(files.written.get(report)).not.toContain('on the next run');
    }
  });

  it('promises no daily try either for a person who was refused three times', async () => {
    const files = holding('{ "since": "all", "timezone": "UTC" }');

    for (let time = 0; time < 4; time += 1) await runs(files, { scope: { only: ['people'] } }, [], { failProfiles: ['dana'] });

    const report = files.written.get('kb/_sync-report.md');
    expect(report).toContain('Failed 3 times, and no update tries again by itself. To ask for them again, run ask-marcel-office-sync --people:\n- Dana Farrow: ');
    expect(report).not.toContain('once a day');
  });

  it('says the same of a directory that is refused whole', async () => {
    const files = holding('{ "since": "all", "timezone": "UTC" }');

    await runs(files, { scope: { only: ['people'] } }, [], { failMembers: { kind: 'transient', message: 'Graph is busy' } });

    expect(files.written.get('kb/_sync-report.md')).toContain('To try again, run ask-marcel-office-sync --people:\n- People: failed at listMembers: Graph is busy');
  });

  it('that names it with --people and cannot take it says why in one line, and ends as any other', async () => {
    const leftOut = await runs(holding(), { people: true, scope: { only: ['mailbox'] } });
    const skipped = await runs(holding(), { people: true, scope: { skip: ['people'] } });
    const noneYet = await runs(createFilesFake({ directories: { kb: [] } }), { people: true });
    const told = (ran: Ran): ReadonlyArray<string> => ran.prompt.shown.filter((text) => text.startsWith('People: '));

    expect([leftOut, skipped, noneYet].map((ran) => [ran.ok, ran.people.calls.length])).toEqual([
      [true, 0],
      [true, 0],
      [true, 0],
    ]);
    const outside = 'People: not refreshed, because --only or --skip leaves the people directory out. To refresh it, run ask-marcel-office-sync --people.';
    expect([told(leftOut), told(skipped)]).toEqual([[outside], [outside]]);
    expect(told(noneYet)).toEqual(['People: not refreshed, because there is no people directory yet and an update makes none. To make it, run ask-marcel-office-sync --people.']);
  });

  it('says nothing to a caller who left the directory out, nor when there is none', async () => {
    const skipping = await runs(holding(), { scope: { skip: ['people'] } });
    const only = await runs(holding(), { scope: { only: ['mailbox'] } });
    const none = await runs(createFilesFake({ directories: { kb: [] } }), {});

    expect([skipping, only, none].map((ran) => [ran.ok, ran.prompt.shown.filter((text) => text.startsWith('People: ')).length, ran.people.calls.length])).toEqual([
      [true, 0, 0],
      [true, 0, 0],
      [true, 0, 0],
    ]);
  });
});

describe('a first copy', () => {
  const first = { command: 'sync' as const, since: 'all' };

  it('with all at the picker takes no person, and with p it takes the directory', async () => {
    const all = await runs(createFilesFake({ directories: { kb: [] } }), first, ['all']);
    const people = await runs(createFilesFake({ directories: { kb: [] } }), first, ['p']);

    expect([all.why, all.sources.includes('Mailbox'), all.sources.includes('People'), all.people.calls]).toEqual([undefined, true, false, []]);
    expect(people.sources).toEqual(['People']);
  });

  it('tells at the picker what p costs, and that all does not take it', async () => {
    const { prompt } = await runs(createFilesFake({ directories: { kb: [] } }), first, ['q']);

    expect(prompt.shown.join('\n')).toContain(
      'all for every source above, m, c and h included but not p, or paste a site address.\np asks Microsoft 365 for each person one by one, which takes long in a large company.'
    );
  });
});
