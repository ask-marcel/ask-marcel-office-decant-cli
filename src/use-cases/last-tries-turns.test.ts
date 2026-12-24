import { describe, expect, it } from 'bun:test';
import type { DriveItem } from '../domain/drive-item.ts';
import { err } from '../domain/result.ts';
import type { Attempt } from '../domain/retry-ledger.ts';
import { EVENT, depsOf } from '../test-helpers/ask-again-sources.ts';
import { createCalendarReaderFake } from '../test-helpers/calendar-reader-fake.ts';
import { createDriveReaderFake } from '../test-helpers/drive-reader-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createTeamReaderFake } from '../test-helpers/team-reader-fake.ts';
import { createConvertFile } from './convert-file.ts';
import { createLastTries } from './last-tries.ts';
import type { LastTries } from './last-tries.ts';
import { createSyncCalendar } from './sync-calendar.ts';
import { createSyncSite } from './sync-site.ts';
import { createSyncTeam } from './sync-team.ts';

// Three items that Microsoft never gives, and one that it would give, all given up. One run a day: the good
// one has to land, whatever part of the source it is in and in whatever order the parts come.
const DAYS = ['11', '12', '13'];
const CHANGED = '2026-09-08T09:00:00Z';
const LONG_AGO = '2026-09-10';
const BUSY = { kind: 'transient', message: 'timeout' } as const;
const TIMED_OUT = ['bad1', 'bad2', 'bad3'];

const oneRunADay = async (files: FilesFake, run: (now: string, lastTries: LastTries) => Promise<{ readonly ok: boolean }>): Promise<void> => {
  for (const day of DAYS) {
    const lastTries = createLastTries(async (work) => work());
    const done = await lastTries.fromZero(async (now: string) => run(now, lastTries))(`2026-09-${day}T10:00:00Z`);
    expect(done.ok).toBe(true);
  }
};

const holds = (files: FilesFake, end: string): boolean => [...files.written.keys(), ...files.binary.keys()].some((path) => path.endsWith(end));

const stateFile = (path: string, state: object): FilesFake => createFilesFake({ texts: { [path]: JSON.stringify(state) } });

const attempt = (over: Partial<Attempt>): Attempt => ({ attempts: 3, version: CHANGED, name: 'x', reason: 'transient: timeout', asked: LONG_AGO, ...over });

describe('three items that never answer, beside a good one that waits as long', () => {
  const documentOf = (id: string): DriveItem => ({ id, name: `${id}.pdf`, kind: 'file', size: 10, path: `${id}.pdf`, lastModified: CHANGED, cTag: 'c', webUrl: `https://x/${id}` });
  const library = (name: string, ids: ReadonlyArray<string>): object => ({
    name,
    deltaLink: 'cursor',
    items: {},
    folders: {},
    pending: [],
    retry: Object.fromEntries(ids.map((id) => [id, { item: documentOf(id), attempts: 3, reason: 'transient: timeout', asked: LONG_AGO }])),
  });

  it('does not keep a document of the next library from its turn', async () => {
    const files = stateFile('kb/SharePoint sites/Contoso/.sync-state.json', {
      version: 1,
      source: { kind: 'site', id: 's1', name: 'Contoso', webUrl: '' },
      lastRun: '',
      drives: { d1: library('Documents', TIMED_OUT), d2: library('Archive', ['good']) },
    });
    const reader = createDriveReaderFake({ failItems: Object.fromEntries(TIMED_OUT.map((id) => [id, BUSY])) });

    await oneRunADay(files, async (now, lastTries) => {
      const deps = depsOf({ files, now, refused: false, first: false, lastTries });
      const drives = [
        { id: 'd1', name: 'Documents' },
        { id: 'd2', name: 'Archive' },
      ];
      return createSyncSite({ ...deps, reader, convertFile: createConvertFile({ ...deps, reader }) })({
        site: { id: 's1', name: 'Contoso', webUrl: '' },
        drives,
        maxBytes: 1000,
        concurrency: 1,
        dryRun: false,
      });
    });

    expect(holds(files, 'Archive/good.pdf.md')).toBe(true);
    expect(reader.calls.filter((call) => call.endsWith('bad3'))).not.toHaveLength(0);
  });

  it('does not keep the note of an event from being written that was read beside them', async () => {
    const events = Object.fromEntries(['good', ...TIMED_OUT].map((id) => [id, { ...EVENT, id, subject: `Event ${id}` }]));
    const files = stateFile('kb/Calendar/.sync-state.json', {
      version: 1,
      source: { kind: 'calendar', id: 'calendar', name: 'Calendar' },
      lastRun: '',
      events: {},
      deltaLink: 'cursor',
      retry: Object.fromEntries(Object.keys(events).map((id) => [id, attempt({ version: 'unread' })])),
    });
    const fake = createCalendarReaderFake({ deltaLink: 'cursor', events });
    const reader: typeof fake = { ...fake, event: async (id) => (TIMED_OUT.includes(id) ? err(BUSY) : fake.event(id)) };

    await oneRunADay(files, async (now, lastTries) =>
      createSyncCalendar({ ...depsOf({ files, now, refused: false, first: false, lastTries }), reader })({ dryRun: false, concurrency: 4 })
    );

    expect(holds(files, 'Event good.md')).toBe(true);
  });

  it('does not keep a channel from being searched for a post that version 0.3.0 gave up', async () => {
    const ids = [...TIMED_OUT, 'good'];
    const files = stateFile('kb/Teams/Leads/.sync-state.json', {
      version: 1,
      source: { kind: 'team', id: 'team', name: 'Leads' },
      lastRun: '',
      channels: Object.fromEntries(ids.map((id) => [id, { name: id, posts: {}, deltaLink: id, replies: true }])),
      retry: { launch: attempt({ name: 'Before/Launch' }) },
    });
    const launch = { id: 'launch', subject: 'Launch', author: 'Jane Doe', created: CHANGED, lastModified: CHANGED, deleted: false, webUrl: '', preview: '' };
    const fake = createTeamReaderFake({ posts: { good: [launch] }, postsFrom: Object.fromEntries(ids.map((id) => [id, []])) });
    const reader: typeof fake = {
      ...fake,
      postsDelta: async (team, channel, cursor, since) => (cursor === undefined && TIMED_OUT.includes(channel) ? err(BUSY) : fake.postsDelta(team, channel, cursor, since)),
    };

    await oneRunADay(files, async (now, lastTries) =>
      createSyncTeam({ ...depsOf({ files, now, refused: false, first: false, lastTries }), reader })({
        team: { id: 'team', name: 'Leads' },
        channels: ids.map((id) => ({ id, name: id })),
        dryRun: false,
        concurrency: 1,
      })
    );

    expect(holds(files, 'Launch.md')).toBe(true);
  });
});
