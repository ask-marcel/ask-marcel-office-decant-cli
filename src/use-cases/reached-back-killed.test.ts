import { describe, expect, it } from 'bun:test';
import type { CalendarEvent } from '../domain/calendar-event.ts';
import type { CalendarState } from '../domain/calendar-state.ts';
import { emptyCalendarState, serializeCalendarState } from '../domain/calendar-state.ts';
import { emptyGroupState, serializeGroupState } from '../domain/group-state.ts';
import type { GroupState } from '../domain/group-state.ts';
import type { MailMessage } from '../domain/mail-message.ts';
import { emptyMailboxState, serializeMailboxState } from '../domain/mail-state.ts';
import { ok } from '../domain/result.ts';
import type { Result } from '../domain/result.ts';
import { compareText } from '../domain/utilities/compare-text.ts';
import { createCalendarReaderFake } from '../test-helpers/calendar-reader-fake.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createGroupReaderFake } from '../test-helpers/group-reader-fake.ts';
import { copyOf, killedAfter } from '../test-helpers/killed-files.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createMailReaderFake } from '../test-helpers/mail-reader-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import { pruneCopy } from '../test-helpers/pruned-copy.ts';
import type { Files } from './ports/files.ts';
import type { RenderThreadOutcome } from './render-thread.ts';
import { createSyncCalendar } from './sync-calendar.ts';
import type { SyncCalendarDeps, SyncCalendarInput } from './sync-calendar.ts';
import { createSyncGroup } from './sync-group.ts';
import { createSyncMailbox } from './sync-mailbox.ts';

const EARLIER = '2026-08-01';
const FIRST = '2026-11-20';
const OLD = '2026-09-01T09:00:00Z';
const MARK = { since: FIRST, prunedBefore: '2026-11-25' };

type Shared = Pick<SyncCalendarDeps, 'clock' | 'logger' | 'progress' | 'kbRoot' | 'timezone'>;
const shared = (): Shared => ({ clock: createClockFake('2026-12-03T09:00:00Z'), logger: createLoggerFake(), progress: createProgressFake(), kbRoot: 'kb', timezone: 'UTC' });
const dayless: Pick<SyncCalendarInput, 'dryRun' | 'concurrency' | 'recordChanges'> = { dryRun: false, concurrency: 1, recordChanges: async () => ok(undefined) };

const CALENDAR = 'kb/Calendar/.sync-state.json';
const event = (id: string, day: string): CalendarEvent => ({
  ...{ id, subject: id, kind: 'singleInstance', start: `${day}T09:00:00Z`, end: `${day}T10:00:00Z`, allDay: false, cancelled: false, organizer: undefined, attendees: [] },
  ...{ location: '', joinUrl: '', webLink: '', recurrence: '', response: 'accepted', categories: [], hasAttachments: false, lastModified: OLD, body: '' },
});

// A pruned meeting, one that is live, and one that Microsoft does not give when `held`, so the cursor waits.
const EVENTS = { kickoff: event('kickoff', '2026-09-01'), review: { ...event('review', '2026-12-10'), hasAttachments: true }, stuck: event('stuck', '2026-12-11') };
const syncCalendar = async (files: Files, held = false): Promise<unknown> =>
  createSyncCalendar({
    ...shared(),
    files,
    reader: createCalendarReaderFake({
      changes: Object.keys(EVENTS).map((id) => ({ id, removed: false })),
      deltaLink: 'next',
      events: EVENTS,
      attachments: { review: ['a.txt', 'b.txt'].map((name) => ({ id: name, name, contentType: 'text/plain', size: 3 })) },
      failEvents: held ? ['stuck'] : [],
    }),
  })({ ...dayless, since: EARLIER });

const calendarOf = (files: FilesFake): CalendarState => JSON.parse(files.written.get(CALENDAR) ?? '{}');
const loseCursor = (files: FilesFake): void => {
  files.written.set(CALENDAR, JSON.stringify({ ...calendarOf(files), deltaLink: undefined }));
};

// `review` lacks a file that version 0.3.0 did not name, so the run saves its state before it writes a meeting.
const review = { file: 'kb/Calendar/2026-12-10/review.md', lastModified: OLD, subject: 'review', outputs: ['kb/Calendar/2026-12-10/review.md', 'kb/Calendar/2026-12-10/a.txt'] };
const prunedCalendar = (): FilesFake =>
  createFilesFake({ texts: { [CALENDAR]: serializeCalendarState({ ...emptyCalendarState(), ...MARK, deltaLink: 'first', events: { review }, unlisted: ['review'] }) } });

describe('a run with an earlier day after a prune of the calendar', () => {
  it('gets the old meeting, also when it is killed at any write and run again', async () => {
    const counting = killedAfter(prunedCalendar(), Infinity);
    await syncCalendar(counting.files);
    expect(counting.writes()).toBeGreaterThan(3);

    for (let last = 0; last <= counting.writes(); last += 1) {
      const files = prunedCalendar();
      await syncCalendar(killedAfter(files, last).files).catch(() => undefined);
      await syncCalendar(files);
      expect({ last, events: Object.keys(calendarOf(files).events).toSorted(compareText) }).toEqual({ last, events: ['kickoff', 'review', 'stuck'] });
    }
  });

  it('does not get it again after the next prune, with the cursor lost, wherever the run was killed after it read back', async () => {
    const counting = killedAfter(prunedCalendar(), Infinity);
    await syncCalendar(counting.files);
    let tried = 0;

    for (let last = 1; last <= counting.writes(); last += 1) {
      const files = prunedCalendar();
      await syncCalendar(killedAfter(files, last).files).catch(() => undefined);
      if (calendarOf(files).events['kickoff'] === undefined) continue;
      tried += 1;
      await pruneCopy(files);
      loseCursor(files);
      await syncCalendar(files);
      expect({ last, events: Object.keys(calendarOf(files).events).toSorted(compareText) }).toEqual({ last, events: ['review', 'stuck'] });
    }
    expect(tried).toBeGreaterThan(1);
  });

  it('does not get it again after the next prune while the cursor waits for another meeting', async () => {
    const files = prunedCalendar();
    await syncCalendar(files, true);
    expect(calendarOf(files)).toMatchObject({ since: FIRST, deltaLink: 'first', events: { kickoff: expect.anything() } });

    await pruneCopy(files);
    await syncCalendar(files, true);

    expect(Object.keys(calendarOf(files).events)).toEqual(['review']);
  });
});

const GROUP = { id: 'g1', name: 'Crew', mail: 'crew@example.com' };
const INBOX = 'kb/Group inboxes/Crew/.sync-state.json';

const syncGroup = async (files: Files): Promise<unknown> =>
  createSyncGroup({
    ...shared(),
    files,
    reader: createGroupReaderFake({ threads: { g1: [{ id: 't1', topic: 'Budget', lastDelivered: OLD, hasAttachments: false }] } }),
    renderThreadFor: () => async (input) => {
      const record = {
        folder: 'budget',
        conversationIds: input.conversationIds,
        file: 'threads/budget/budget.md',
        messageIds: ['p1'],
        lastMessage: OLD,
        attachments: [],
        inlineImages: [],
        messages: [],
      };
      return ok({ kind: 'rendered' as const, thread: { record, linked: {}, attachments: {}, filesSkipped: [], filesFailed: [] } });
    },
  })({ ...dayless, group: GROUP, maxBytes: 1024, since: EARLIER });

const groupOf = (files: FilesFake): GroupState => JSON.parse(files.written.get(INBOX) ?? '{}');

describe('a run with an earlier day after a prune of an inbox', () => {
  it('of a group, killed after it filed the old thread, does not file it again after the next prune', async () => {
    const start = createFilesFake({ texts: { [INBOX]: serializeGroupState({ ...emptyGroupState(GROUP.id, GROUP.name), ...MARK }) } });
    const files = copyOf(start);
    await syncGroup(killedAfter(files, 1).files).catch(() => undefined);
    expect(groupOf(files)).toMatchObject({ since: FIRST, threads: { t1: expect.anything() } });

    await pruneCopy(files, [{ kind: 'group', id: GROUP.id, name: GROUP.name }]);
    await syncGroup(files);

    expect(groupOf(files)).toMatchObject({ since: EARLIER, threads: {}, prunedBefore: '2026-11-25' });
  });

  it('of the mailbox gets the old thread one time for each time that the day is given', async () => {
    const path = 'kb/Mailbox/.sync-state.json';
    const message: MailMessage = {
      ...{ id: 'm1', conversationId: 'c1', subject: 'Budget', received: OLD, hasAttachments: false, from: { name: 'Jane', address: 'jane@example.com' }, to: [], isDeleted: false },
      ...{ folderId: 'inbox', flag: 'notFlagged', importance: 'normal', categories: [] },
    };
    const asked = async (files: FilesFake, since: string): Promise<number> => {
      let rendered = 0;
      const reader = createMailReaderFake({
        folders: [{ id: 'inbox', name: 'Inbox', childCount: 0, itemCount: 1 }],
        pages: [{ messages: [message], skipped: 0, deltaLink: 'next' }],
      });
      const renderThread = async (): Promise<Result<RenderThreadOutcome, never>> => {
        rendered += 1;
        return ok({ kind: 'empty' });
      };
      await createSyncMailbox({ ...shared(), files, reader, renderThread })({ ...dayless, maxBytes: 1024, since });
      return rendered;
    };
    const files = createFilesFake({ texts: { [path]: serializeMailboxState({ ...emptyMailboxState(), ...MARK, reachedBack: { [emptyMailboxState().source.id]: EARLIER } }) } });

    expect(await asked(files, EARLIER)).toBe(0);
    expect(await asked(files, FIRST)).toBe(0);
    expect(await asked(files, EARLIER)).toBe(1);
  });
});
