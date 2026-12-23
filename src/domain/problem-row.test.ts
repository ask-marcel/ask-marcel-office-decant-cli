import { describe, expect, it } from 'bun:test';
import { problemLines } from './problem-row.ts';
import type { ProblemSource } from './problem-row.ts';
import { NO_ACCESS_REASON } from './report.ts';
import type { ReportEntry, ReportNotes } from './report.ts';

const AT = '2026-11-17T09:00:02.123Z';
const NONE: ReportNotes = { skipped: [], failed: [], givenUp: [], archived: [] };
const chats = (notes: Partial<ReportNotes>): ProblemSource => ({ kind: 'chats', source: 'Chats', notes: { ...NONE, ...notes } });
const rowsOf = (sources: ReadonlyArray<ProblemSource>): ReadonlyArray<Record<string, unknown>> =>
  problemLines(AT, sources).map((line) => JSON.parse(line) as Record<string, unknown>);

const SHARED: ReportEntry = {
  path: 'Budget review/2026-11-13: Budget.xlsx',
  reason: 'transient: timeout',
  place: 'Budget review',
  day: '2026-11-13',
  item: 'Budget.xlsx',
  messageId: 'm2',
  url: 'https://contoso.example/budget',
};
const LIBRARY_FILE: ReportEntry = { path: 'Documents/Plan.docx', reason: 'write-failed: disk full' };

describe('the rows of the problem file of a run', () => {
  it('a failed entry gives a failed row with the source kind, the source, the place, the day and the item', () => {
    expect(rowsOf([chats({ failed: [SHARED] })])).toEqual([
      {
        version: 1,
        run: AT,
        source_kind: 'chats',
        source: 'Chats',
        list: 'failed',
        place: 'Budget review',
        day: '2026-11-13',
        item: 'Budget.xlsx',
        kind: 'transient',
        message: 'transient: timeout',
        message_id: 'm2',
        url: 'https://contoso.example/budget',
      },
    ]);
  });

  it('an item that ran out of tries in this run gives a given-up row, and an item given up in an earlier run gives none', () => {
    const earlier: ReportEntry = { path: 'Documents/Old.docx', reason: 'transient: timeout' };
    const rows = rowsOf([chats({ givenUp: [SHARED, earlier], gaveUp: [SHARED] })]);

    expect(rows.map((row) => [row['list'], row['item']])).toEqual([['given-up', 'Budget.xlsx']]);
  });

  it('a skipped entry with no access gives a no-access row, and a file of a kind ask-marcel-office-sync does not read or an archived file gives none', () => {
    const refused: ReportEntry = { ...SHARED, reason: NO_ACCESS_REASON };
    const unread: ReportEntry = { path: 'Documents/Demo.mp4', reason: 'a .mp4 file, which this tool does not read' };
    const rows = rowsOf([chats({ skipped: [refused, unread], archived: [LIBRARY_FILE] })]);

    expect(rows.map((row) => [row['list'], row['item'], row['kind']])).toEqual([['no-access', 'Budget.xlsx', 'accessDenied']]);
  });

  it('a row takes the first word of its reason as its kind, or unknown when the reason does not start with one word', () => {
    const unlisted: ReportEntry = { path: 'message m1', reason: 'could not list what it links to: timeout' };
    const rows = rowsOf([{ kind: 'site', source: 'Espace Contoso', notes: { ...NONE, failed: [LIBRARY_FILE, unlisted] } }]);

    expect(rows.map((row) => row['kind'])).toEqual(['write-failed', 'unknown']);
  });

  it('the message is the reason as the report gives it, without permanent', () => {
    const rows = rowsOf([chats({ failed: [{ ...SHARED, reason: 'permanent: itemNotFound' }] })]);

    expect(rows.map((row) => [row['kind'], row['message']])).toEqual([['permanent', 'itemNotFound']]);
  });

  it('two equal entries give one row', () => {
    expect(rowsOf([chats({ failed: [SHARED, SHARED] })])).toHaveLength(1);
  });

  it('a line has every field, null when absent, version 1 and the start time of the run', () => {
    expect(problemLines('2026-11-17T09:00:02Z', [{ kind: 'site', source: 'Espace Contoso', notes: { ...NONE, failed: [LIBRARY_FILE] } }])).toEqual([
      '{"version":1,"run":"2026-11-17T09:00:02.000Z","source_kind":"site","source":"Espace Contoso","list":"failed","place":null,"day":null,"item":"Documents/Plan.docx","kind":"write-failed","message":"write-failed: disk full","message_id":null,"url":null}',
    ]);
  });
});
