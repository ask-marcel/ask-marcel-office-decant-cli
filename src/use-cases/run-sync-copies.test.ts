import { describe, expect, it } from 'bun:test';
import { pickerView } from '../composition/picker-view.ts';
import { err, ok } from '../domain/result.ts';
import type { Result } from '../domain/result.ts';
import type { SourceKind } from '../domain/sync-state.ts';
import { createDriveReaderFake } from '../test-helpers/drive-reader-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createPromptFake } from '../test-helpers/prompt-fake.ts';
import type { StepError } from './ports/step-error.ts';
import type { RunFiles } from './record-rows.ts';
import { createRunSync } from './run-sync.ts';
import type { RunSyncInput } from './run-sync.ts';
import { namingRun } from './stopped-run.ts';
import type { SourceRun } from './sync-site.ts';

type Refused = Result<never, StepError & { readonly kind: 'permanent' }>;
const unasked = async (): Promise<Refused> => err({ kind: 'permanent', step: 'asked', cause: 'permanent', message: 'not a source of this run' });

const LINE = '1 note in which somebody had written was written again. A copy of it, as it was, is in _archive/2026-12-25/.';
const PLAN = { id: 'x', title: 'Offsite', groupId: 'g1' };
const KINDS = ['site', 'mailbox', 'group', 'calendar', 'chats', 'plan'] as const;
const UPDATE: RunSyncInput = { command: 'update', driveIds: [], maxBytes: 1, concurrency: 1, dryRun: false };

// A run of one source, an update when nothing else is asked, that copies a note and stops before it recorded anything, as at the limit of the waits.
const update = async (kind: SourceKind, asked: Partial<RunSyncInput> = {}): Promise<{ readonly shown: ReadonlyArray<string>; readonly reported: ReadonlyArray<SourceRun> }> => {
  let reported: ReadonlyArray<SourceRun> = [];
  const prompt = createPromptFake();
  const stops = async ({ beforeStop }: RunFiles): Promise<Result<never, StepError>> => {
    beforeStop?.({ putAside: () => LINE });
    return err({ step: 'waits', cause: 'throttled', message: 'too long' });
  };
  const site = { id: 'x', name: 'Offsite', webUrl: 'https://contoso.sharepoint.com/sites/x' };
  const runSync = createRunSync({
    ...{ reader: createDriveReaderFake({ sites: [site], drives: [{ id: 'd1', name: 'Docs' }] }), prompt, view: pickerView, logger: createLoggerFake(), syncPeople: unasked },
    ...{ syncSite: stops, syncMailbox: stops, syncGroup: stops, syncTodo: unasked, syncTeam: unasked, syncCalendar: stops, syncChats: stops },
    ...{ syncNotebook: unasked, syncLists: unasked, syncPlan: stops },
    ...{ groups: { listGroups: async () => ok([{ id: 'x', name: 'Offsite', mail: '' }]) }, todo: { taskLists: unasked }, teams: { listTeams: unasked, listChannels: unasked } },
    ...{ notebooks: { listNotebooks: unasked }, plans: { listPlans: async () => ok([PLAN]), plan: async () => ok(PLAN) } },
    ...{ savedDrives: async () => [{ id: 'd1', name: 'Docs' }], savedChannels: async () => [], savedNotebook: async () => undefined, savedPlan: async () => PLAN },
    listSyncedSources: async () => ok([{ kind, id: 'x', name: 'Offsite', lastRun: '', fileCount: 0 }]),
    ...{ cachedSites: async () => undefined, rememberSites: async () => undefined },
    ...{ storedSince: async () => ok('all' as const), rememberSince: async () => undefined, today: () => '2026-12-25' },
    writeGlobalReport: async ({ ran }) => {
      reported = ran;
      return undefined;
    },
  });
  await runSync({ ...UPDATE, ...asked });
  return { shown: prompt.shown, reported };
};

describe('a source that stops before it recorded anything', () => {
  for (const kind of KINDS) {
    it(`says on the screen and in the report that it copied a note: ${kind}`, async () => {
      const { shown, reported } = await update(kind);

      expect(shown.filter((line) => line === LINE)).toHaveLength(1);
      expect(reported.map(({ notes }) => notes.putAside)).toEqual([LINE]);
    });
  }

  it.each([
    ['site', 'Offsite', { siteId: 'x', driveIds: ['d1'] }],
    ['mailbox', 'Mailbox', { mailbox: true }],
    ['group', 'Offsite (group inbox)', { groupId: 'x' }],
    ['calendar', 'Calendar', { calendar: true }],
    ['chats', 'Chats', { chats: true }],
    ['plan', 'Offsite', { planId: 'x' }],
  ] as const)('is in the report under its kind and its name: %s, %s', async (kind, name, asked) => {
    for (const { reported } of [await update(kind), await update(kind, { ...asked, command: 'sync' })]) {
      expect(reported.map((ran) => [ran.kind, ran.source, ran.notes.putAside])).toEqual([[kind, name, LINE]]);
    }
  });
});

describe('a source that only copied a note, in a run that stops after it', () => {
  const ran: SourceRun = {
    ...{ id: 'x', kind: 'plan', source: 'Offsite', summary: { converted: 1, moved: 0, archived: 0, skipped: 0, failed: 0, queued: 0 } },
    notes: { skipped: [], failed: [], givenUp: [], archived: [] },
  };

  it('is named in the report for that copy, and not without one', () => {
    const copied = { ...ran, notes: { ...ran.notes, putAside: LINE } };
    expect(namingRun(copied)).toEqual([copied]);
    expect(namingRun(ran)).toStrictEqual([]);
  });
});
