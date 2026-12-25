import { describe, expect, it } from 'bun:test';
import { emptyCalendarState } from '../domain/calendar-state.ts';
import type { CalendarState } from '../domain/calendar-state.ts';
import { err } from '../domain/result.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import { withWholeLists } from './find-cut-events.ts';
import type { FindCutEventsDeps } from './find-cut-events.ts';

const FILE = 'kb/Calendar/2026-09-12/Offsite.md';

const copied: CalendarState = {
  ...emptyCalendarState(),
  events: { a: { file: FILE, lastModified: '2026-09-01T07:00:00Z', subject: 'Offsite', outputs: [FILE, 'kb/Calendar/2026-09-12/Offsite.attachments/Plan.docx.md'] } },
  unlisted: ['a'],
};

const refusing: FindCutEventsDeps['reader'] = { attachments: async () => err({ kind: 'permanent', message: 'ErrorAccessDenied' }) };

describe('an event whose list of files Microsoft refuses for good', () => {
  it('owes its files from then on, named by its subject and with the reason that Microsoft gave', async () => {
    const { state, notRead } = await withWholeLists({ files: createFilesFake(), reader: refusing }, copied, new Set(), 2);

    expect(state.events['a']?.owed).toBe(true);
    expect(state.retry?.['a']).toMatchObject({ name: 'Offsite/attachments', reason: 'ErrorAccessDenied' });
    expect([state.unlisted, notRead]).toEqual([[], []]);
  });
});
