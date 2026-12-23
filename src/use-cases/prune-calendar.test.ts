import { describe, expect, it } from 'bun:test';
import type { CalendarState, EventRecord } from '../domain/calendar-state.ts';
import { emptyCalendarState, serializeCalendarState } from '../domain/calendar-state.ts';
import type { ItemAge } from '../domain/prune-mark.ts';
import { ok } from '../domain/result.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createPruneDiskFake } from '../test-helpers/prune-disk-fake.ts';
import { createPrune } from './prune.ts';

const STATE = 'kb/Calendar/.sync-state.json';
const AGENDA = 'kb/Calendar/_agenda.jsonl';

const event = (name: string, day: string, series?: EventRecord['series'], marks?: EventRecord['marks']): EventRecord => {
  const file = `kb/Calendar/${day}/${name}.md`;
  return { file, lastModified: '2026-01-05T08:00:00Z', subject: name, outputs: [file], ...(series === undefined ? {} : { series }), ...(marks === undefined ? {} : { marks }) };
};

const stateOf = (events: Readonly<Record<string, EventRecord>>, ages: Readonly<Record<string, ItemAge>>): CalendarState => ({ ...emptyCalendarState(), events, ages });

const diskOf = (state: CalendarState, more: Readonly<Record<string, string>> = {}): FilesFake =>
  createFilesFake({
    texts: { [STATE]: serializeCalendarState(state), ...Object.fromEntries(Object.values(state.events).map((record) => [record.file, `# ${record.subject}`])), ...more },
  });

const prune = async (files: FilesFake, dryRun = false): Promise<Awaited<ReturnType<ReturnType<typeof createPrune>>>> =>
  createPrune({
    files,
    disk: createPruneDiskFake(files),
    logger: createLoggerFake(),
    kbRoot: 'kb',
    timezone: 'UTC',
    today: () => '2026-12-02',
    sources: async () => ok([]),
    owesDelete: async () => undefined,
  })({
    days: 7,
    dryRun,
    skip: [],
    keepFolders: [],
    keepList: new Set(),
    recordChanges: async () => ok(undefined),
  });

const linesOf = (outcome: Awaited<ReturnType<typeof prune>>): unknown => outcome.ok && outcome.value[0]?.lines;

describe('pruning the events of the calendar', () => {
  it('a series with no end that started before the limit stays, and a series whose last day is before the limit is deleted', async () => {
    const files = diskOf(
      stateOf(
        { standup: event('Standup', '2026-01-05', { exceptions: [] }), retro: event('Retro', '2026-01-05', { exceptions: [] }) },
        { standup: { end: '2026-01-05T09:15:00Z', seriesEnd: 'none' }, retro: { end: '2026-01-05T09:15:00Z', seriesEnd: '2026-06-30' } }
      )
    );
    const outcome = await prune(files);

    expect(files.written.has('kb/Calendar/2026-01-05/Standup.md')).toBe(true);
    expect(files.written.has('kb/Calendar/2026-01-05/Retro.md')).toBe(false);
    expect(Object.keys(JSON.parse(files.written.get(STATE) ?? '{}').events)).toEqual(['standup']);
    expect(Object.keys(JSON.parse(files.written.get(STATE) ?? '{}').ages)).toEqual(['standup']);
    expect(linesOf(outcome)).toEqual([
      { action: 'keep', path: 'Calendar/2026-01-05/Standup.md', why: 'the series has no end' },
      { action: 'prune', path: 'Calendar/2026-01-05/Retro.md', why: 'ended 2026-07-01' },
    ]);
  });

  it('an old exception of a live series goes, a single event that ends in the future stays, and an event with no end ask-marcel-office-sync trusts stays', async () => {
    const files = diskOf(
      stateOf(
        {
          moved: event('Standup', '2026-10-06', { master: 'standup' }),
          offsite: event('Offsite', '2026-12-10'),
          old: event('Kickoff', '2025-03-01'),
          counted: event('Training', '2026-01-05', { exceptions: [] }),
        },
        { moved: { end: '2026-10-06T09:15:00Z' }, offsite: { end: '2026-12-11T17:00:00Z' }, counted: { end: '2026-01-05T10:00:00Z', seriesEnd: 'numbered' } }
      )
    );
    const outcome = await prune(files, true);

    expect(linesOf(outcome)).toEqual([
      { action: 'prune', path: 'Calendar/2026-10-06/Standup.md', why: 'ended 2026-10-06' },
      { action: 'keep', path: 'Calendar/2025-03-01/Kickoff.md', why: 'date not known' },
      { action: 'keep', path: 'Calendar/2026-01-05/Training.md', why: 'date not known' },
    ]);
  });

  it('an event written before its age was kept is aged by the end its marks compare, but a series with no age stays', async () => {
    const files = diskOf(
      stateOf(
        { call: event('Call', '2026-09-01', undefined, { time: '2026-09-01T09:00:00Z 2026-09-01T09:30:00Z false' }), weekly: event('Weekly', '2026-01-05', { exceptions: [] }) },
        {}
      )
    );
    const outcome = await prune(files, true);

    expect(linesOf(outcome)).toEqual([
      { action: 'prune', path: 'Calendar/2026-09-01/Call.md', why: 'ended 2026-09-01' },
      { action: 'keep', path: 'Calendar/2026-01-05/Weekly.md', why: 'date not known' },
    ]);
  });

  it('a prune killed after its state save leaves the files owed, and the next prune deletes them, but not a note an event holds again', async () => {
    const back = event('Retro', '2026-12-01');
    const state = {
      ...stateOf({ retro: back, offsite: event('Offsite', '2026-12-10') }, { retro: { end: '2026-12-01T09:15:00Z' }, offsite: { end: '2026-12-10T17:00:00Z' } }),
      pruneOwed: ['kb/Calendar/2026-12-01/Retro.md', 'kb/Calendar/2026-01-05/Retro.md'],
    };
    const files = diskOf(state, { 'kb/Calendar/2026-01-05/Retro.md': '# Retro, old copy' });
    await prune(files);

    expect(files.written.has('kb/Calendar/2026-01-05/Retro.md')).toBe(false);
    expect(files.written.get('kb/Calendar/2026-12-01/Retro.md')).toBe('# Retro');
    expect(JSON.parse(files.written.get(STATE) ?? '{}').pruneOwed).toBeUndefined();
  });

  it('the line of a pruned event in the agenda keeps the occurrence and loses its note', async () => {
    const line = { event_id: 'retro', series_id: null, start: '2026-11-28T09:00:00Z', end: '2026-11-28T09:15:00Z', subject: 'Retro', my_response: 'accepted', cancelled: false };
    const shown = { sensitivity: 'private', show_as: 'free' };
    const other = { ...line, event_id: 'standup', note: 'Calendar/2026-01-05/Standup.md', ...shown };
    const files = diskOf(stateOf({ retro: event('Retro', '2026-01-05') }, { retro: { end: '2026-01-05T09:15:00Z' } }), {
      [AGENDA]: `${JSON.stringify({ ...line, note: 'Calendar/2026-01-05/Retro.md', ...shown })}\n${JSON.stringify(other)}\n`,
    });
    await prune(files);

    expect(files.written.get(AGENDA)).toBe(`${JSON.stringify({ ...line, note: null, ...shown })}\n${JSON.stringify(other)}\n`);
  });
});
