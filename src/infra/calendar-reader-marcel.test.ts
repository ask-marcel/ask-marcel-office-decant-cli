import { describe, expect, it } from 'bun:test';
import { err, ok } from '../domain/result.ts';
import type { Result } from '../domain/result.ts';
import { createCalendarReaderFromCall } from './calendar-reader-marcel.ts';
import type { GraphErrorShape } from './drive-reader-marcel.ts';

type Recorded = { readonly name: string; readonly params: Record<string, string> };

const readerFor = (
  answers: Readonly<Partial<Record<string, ReadonlyArray<Result<unknown, GraphErrorShape>>>>>
): { reader: ReturnType<typeof createCalendarReaderFromCall>; recorded: Recorded[] } => {
  const recorded: Recorded[] = [];
  const served: Record<string, number> = {};
  const reader = createCalendarReaderFromCall(async (name, params) => {
    recorded.push({ name, params });
    const at = served[name] ?? 0;
    served[name] = at + 1;
    const answer = answers[name]?.[at] ?? answers[name]?.[0] ?? ok({});
    return answer.ok ? ok(answer.value) : err({ kind: 'permanent', message: answer.error.message });
  });
  return { reader, recorded };
};

const CHANGE = { id: 'AAMkAGI-event', type: 'singleInstance', start: { dateTime: '2026-09-12T07:00:00.0000000', timeZone: 'UTC' }, end: {} };

describe('reading the calendar through the ask-marcel library', () => {
  it('a first read asks the delta for everything, fifty a page, and a later one follows the saved cursor', async () => {
    const { reader, recorded } = readerFor({
      'list-calendar-events-delta': [ok({ value: [CHANGE], '@odata.deltaLink': 'https://graph.microsoft.com/v1.0/me/events/delta?%24deltatoken=abc' })],
      'next-page': [ok({ value: [{ id: 'gone', '@removed': { reason: 'deleted' } }], '@odata.deltaLink': 'https://graph.microsoft.com/v1.0/x?$deltatoken=def' })],
    });

    const fresh = await reader.eventsDelta(undefined);
    const later = await reader.eventsDelta('https://graph.microsoft.com/v1.0/me/events/delta?$deltatoken=abc');

    expect(fresh).toEqual({
      ok: true,
      value: { changes: [{ id: 'AAMkAGI-event', removed: false }], deltaLink: 'https://graph.microsoft.com/v1.0/me/events/delta?$deltatoken=abc' },
    });
    expect(recorded[0]).toEqual({ name: 'list-calendar-events-delta', params: { top: '50' } });
    expect(recorded[1]).toEqual({ name: 'next-page', params: { url: 'https://graph.microsoft.com/v1.0/me/events/delta?$deltatoken=abc', top: '50' } });
    expect(later).toEqual({ ok: true, value: { changes: [{ id: 'gone', removed: true }], deltaLink: 'https://graph.microsoft.com/v1.0/x?$deltatoken=def' } });
  });

  it('a delta answered a page at a time is followed to its end, a cursor pointing at itself ends it, and a failing page fails the read', async () => {
    const paged = readerFor({
      'list-calendar-events-delta': [ok({ value: [CHANGE], '@odata.nextLink': 'https://graph.microsoft.com/v1.0/page2?%24skiptoken=s' })],
      'next-page': [ok({ value: [{ ...CHANGE, id: '2' }], '@odata.deltaLink': 'https://graph.microsoft.com/v1.0/x?$deltatoken=end' })],
    });
    const delta = await paged.reader.eventsDelta(undefined);
    expect(delta.ok && delta.value.changes.map((change) => change.id)).toEqual(['AAMkAGI-event', '2']);
    expect(delta.ok && delta.value.deltaLink).toBe('https://graph.microsoft.com/v1.0/x?$deltatoken=end');

    const looping = ok({ value: [CHANGE], '@odata.nextLink': 'https://graph.microsoft.com/v1.0/loop' });
    const loop = readerFor({ 'list-calendar-events-delta': [looping], 'next-page': [looping] });
    expect((await loop.reader.eventsDelta(undefined)).ok).toBe(true);
    expect(loop.recorded.filter((entry) => entry.name === 'next-page')).toHaveLength(1);

    const failing = readerFor({
      'list-calendar-events-delta': [ok({ value: [CHANGE], '@odata.nextLink': 'https://graph.microsoft.com/v1.0/page2' })],
      'next-page': [err({ type: 'api_error', status: 503, message: 'Graph is busy' })],
    });
    expect(await failing.reader.eventsDelta(undefined)).toEqual({ ok: false, error: { kind: 'permanent', message: 'Graph is busy' } });
  });

  it('an event is asked for with the fields a reader wants, and answers as an event; an answer that is not one fails the read', async () => {
    const { reader, recorded } = readerFor({
      'get-calendar-event': [ok({ id: 'AAMkAGI-event', subject: 'Offsite planning', start: { dateTime: '2026-09-12T07:00:00.0000000', timeZone: 'UTC' } })],
    });

    const event = await reader.event('AAMkAGI-event');

    expect(event.ok && event.value).toMatchObject({ id: 'AAMkAGI-event', subject: 'Offsite planning', start: '2026-09-12T07:00:00Z' });
    expect(recorded[0]?.params['eventId']).toBe('AAMkAGI-event');
    expect(recorded[0]?.params['select']).toContain('subject,body,start,end');

    const blank = readerFor({ 'get-calendar-event': [ok({ subject: 'no id' })] });
    expect(await blank.reader.event('x')).toEqual({ ok: false, error: { kind: 'permanent', message: 'Graph returned no event for x' } });
  });

  it('what an event carries is listed by name, kind and size, and one is converted through the library', async () => {
    const { reader, recorded } = readerFor({
      'list-calendar-event-attachments': [
        ok({
          value: [
            { '@odata.type': '#microsoft.graph.fileAttachment', id: 'att-1', name: 'Venues.xlsx', contentType: 'application/vnd.ms-excel', size: 2048, isInline: false },
            { name: 'no id' },
          ],
        }),
      ],
      'convert-calendar-event-attachment-to-markdown': [ok({ contentType: 'text/markdown', size: 40, text: '| Venue | Cost |' })],
    });

    expect(await reader.attachments('AAMkAGI-event')).toEqual({ ok: true, value: [{ id: 'att-1', name: 'Venues.xlsx', contentType: 'application/vnd.ms-excel', size: 2048 }] });
    expect(await reader.attachmentMarkdown('AAMkAGI-event', 'att-1')).toEqual({ ok: true, value: '| Venue | Cost |' });
    expect(recorded[1]).toEqual({ name: 'convert-calendar-event-attachment-to-markdown', params: { eventId: 'AAMkAGI-event', attachmentId: 'att-1', includeMetadata: 'true' } });
  });

  it('a file inside an attached mail that gives no text says so in plain words', async () => {
    const text =
      '_ppt (legacy PowerPoint, OLE binary) has no markdown path — extract it, convert it to PDF first (e.g. upload to OneDrive and use `download-drive-item-as-pdf`), then read it with a vision model_';
    const { reader } = readerFor({ 'convert-calendar-event-attachment-to-markdown': [ok({ text })] });

    expect(await reader.attachmentMarkdown('AAMkAGI-event', 'att-1')).toEqual({
      ok: true,
      value: '_The text of an old PowerPoint file (ppt) cannot be read here. Open it in the mail or the archive that it came in._',
    });
  });

  it('a mail attached to an invitation, or saved as a file, is asked for with the mails it quotes', async () => {
    const asked: Array<Record<string, string>> = [];
    const attachments = [
      { '@odata.type': '#microsoft.graph.itemAttachment', id: 'att-item', name: 'Re: Venue' },
      { '@odata.type': '#microsoft.graph.fileAttachment', id: 'att-file', name: 'Venue.msg', contentBytes: 'AQI=' },
    ];
    const reader = createCalendarReaderFromCall(
      async (name, params) => (name === 'get-calendar-event' ? ok({ id: 'AAMkAGI-event', attachments }) : (asked.push(params), ok({ text: 'Yes.' }))),
      async (_bytes, _name, params) => (asked.push({ ...params }), ok({ text: 'Yes.' }))
    );

    await reader.attachmentMarkdown('AAMkAGI-event', 'att-item');
    await reader.attachmentMarkdown('AAMkAGI-event', 'att-file');

    expect(asked).toEqual([
      { eventId: 'AAMkAGI-event', attachmentId: 'att-item', includeMetadata: 'true', keepQuoted: 'true' },
      { includeMetadata: 'true', keepQuoted: 'true' },
    ]);
  });

  it('a file on an event is handed over with its text, from one read, and a mail attached to it has none', async () => {
    const asked: string[] = [];
    const attachments = [
      { '@odata.type': '#microsoft.graph.fileAttachment', id: 'att-file', name: 'Plan.docx', contentBytes: 'AQI=' },
      { '@odata.type': '#microsoft.graph.itemAttachment', id: 'att-item', name: 'Re: Plan' },
    ];
    const reader = createCalendarReaderFromCall(
      async (name) => (asked.push(name), name === 'get-calendar-event' ? ok({ id: 'AAMkAGI-event', attachments }) : ok({ text: 'Yes.' })),
      async () => ok({ text: 'The plan' })
    );
    const given: Uint8Array[] = [];

    await reader.attachmentMarkdown('AAMkAGI-event', 'att-file', (bytes) => given.push(bytes));
    const forFile = [...asked];
    await reader.attachmentMarkdown('AAMkAGI-event', 'att-item', (bytes) => given.push(bytes));

    expect(forFile).toEqual(['get-calendar-event']);
    expect(given).toEqual([Uint8Array.from([1, 2])]);
  });

  it('a file on an invitation is converted in a child process with its metadata, and an embedded email still by Graph', async () => {
    const recorded: Recorded[] = [];
    const children: Array<{ readonly text: string; readonly name: string; readonly params: Record<string, string> }> = [];
    const attachments = [
      { '@odata.type': '#microsoft.graph.fileAttachment', id: 'att-other', name: 'Map.pdf', contentBytes: Buffer.from('%PDF').toString('base64') },
      { '@odata.type': '#microsoft.graph.fileAttachment', id: 'att-file', name: 'Venues.xlsx', contentBytes: Buffer.from('PK sheet').toString('base64') },
      { '@odata.type': '#microsoft.graph.itemAttachment', id: 'att-item', name: 'Re: Venues' },
    ];
    const reader = createCalendarReaderFromCall(
      async (name, params) => {
        recorded.push({ name, params });
        return ok(name === 'get-calendar-event' ? { id: 'AAMkAGI-event', attachments } : { text: '# Re: Venues' });
      },
      async (bytes, name, params) => {
        children.push({ text: new TextDecoder().decode(bytes), name, params });
        return ok({ text: '| Venue | Cost |' });
      }
    );

    expect(await reader.attachmentMarkdown('AAMkAGI-event', 'att-file')).toEqual({ ok: true, value: '| Venue | Cost |' });
    expect(await reader.attachmentMarkdown('AAMkAGI-event', 'att-item')).toEqual({ ok: true, value: '# Re: Venues' });
    expect(children).toEqual([{ text: 'PK sheet', name: 'Venues.xlsx', params: { includeMetadata: 'true' } }]);
    expect(recorded.map((call) => call.name)).toEqual(['get-calendar-event', 'get-calendar-event', 'convert-calendar-event-attachment-to-markdown']);
    expect(recorded[0]?.params).toEqual({ eventId: 'AAMkAGI-event', select: 'id', expand: 'attachments' });
  });

  // An archive answers the files inside it and no text. Taken as a text of nothing, it became an empty
  // note that the report counted as converted.
  it('an archive on an invitation has no text of its own, so it is reported as a file that gives none and never as an empty one', async () => {
    const archive = { '@odata.type': '#microsoft.graph.fileAttachment', id: 'att-zip', name: 'Slides.zip', contentBytes: 'UEs=' };
    const empty = { ...archive, id: 'att-empty', name: 'Notes.txt' };
    const reader = createCalendarReaderFromCall(
      async () => ok({ attachments: [archive, empty] }),
      async (_bytes, name) => ok(name === 'Slides.zip' ? { count: 1, files: [{ path: 'a.txt', text: 'hello' }] } : { text: '' })
    );

    expect(await reader.attachmentMarkdown('AAMkAGI-event', 'att-zip')).toEqual({
      ok: false,
      error: { kind: 'unrenderable', message: 'the file gives no text of its own, as an archive does' },
    });
    expect(await reader.attachmentMarkdown('AAMkAGI-event', 'att-empty')).toEqual({ ok: true, value: '' });
  });

  it('a file on an invitation that passes the time limit fails with the limit as its reason, and an event that will not read fails the same way', async () => {
    const attachment = { '@odata.type': '#microsoft.graph.fileAttachment', id: 'att-file', name: 'Agenda.docx', contentBytes: 'UEs=' };
    const late = createCalendarReaderFromCall(
      async () => ok({ attachments: [attachment] }),
      async () => err({ type: 'api_error', message: 'the conversion took longer than 120 s and was stopped' })
    );
    const unread = createCalendarReaderFromCall(
      async () => err({ kind: 'permanent', message: 'Graph is busy' }),
      async () => ok({ text: 'never asked' })
    );

    expect(await late.attachmentMarkdown('AAMkAGI-event', 'att-file')).toEqual({
      ok: false,
      error: { kind: 'permanent', message: 'the conversion took longer than 120 s and was stopped' },
    });
    expect(await unread.attachmentMarkdown('AAMkAGI-event', 'att-file')).toEqual({ ok: false, error: { kind: 'permanent', message: 'Graph is busy' } });
  });

  it('the occurrences of a range are asked of the calendar view with the fields the agenda shows, page after page, and a failing page fails the read', async () => {
    const occurrence = (id: string, day: string): Record<string, unknown> => ({
      id,
      seriesMasterId: 's',
      type: 'occurrence',
      start: { dateTime: `${day}T09:00:00.0000000`, timeZone: 'UTC' },
      end: { dateTime: `${day}T10:00:00.0000000`, timeZone: 'UTC' },
      subject: 'Weekly sync',
      responseStatus: { response: 'accepted' },
      isCancelled: day === '2026-09-21',
      lastModifiedDateTime: '2026-09-01T10:00:00Z',
    });
    const { reader, recorded } = readerFor({
      'list-calendar-view': [
        ok({
          value: [{ ...occurrence('occ-14', '2026-09-14'), sensitivity: 'private', showAs: 'free' }, { subject: 'no id' }],
          '@odata.nextLink': 'https://graph.microsoft.com/v1.0/me/calendarView?%24skip=1',
        }),
      ],
      'next-page': [ok({ value: [occurrence('occ-21', '2026-09-21')] })],
    });

    const read = await reader.occurrences('2026-09-05T14:00:00.000Z', '2026-09-26T14:00:00.000Z');

    expect(recorded).toEqual([
      {
        name: 'list-calendar-view',
        params: {
          startDateTime: '2026-09-05T14:00:00.000Z',
          endDateTime: '2026-09-26T14:00:00.000Z',
          select: 'id,seriesMasterId,type,start,end,subject,responseStatus,isCancelled,lastModifiedDateTime,sensitivity,showAs',
          top: '100',
        },
      },
      { name: 'next-page', params: { url: 'https://graph.microsoft.com/v1.0/me/calendarView?$skip=1', top: '100' } },
    ]);
    const shared = { seriesMasterId: 's', subject: 'Weekly sync', response: 'accepted', lastModified: '2026-09-01T10:00:00Z' };
    expect(read).toEqual({
      ok: true,
      value: [
        { id: 'occ-14', start: '2026-09-14T09:00:00Z', end: '2026-09-14T10:00:00Z', cancelled: false, sensitivity: 'private', showAs: 'free', ...shared },
        { id: 'occ-21', start: '2026-09-21T09:00:00Z', end: '2026-09-21T10:00:00Z', cancelled: true, sensitivity: null, showAs: null, ...shared },
      ],
    });

    const failing = readerFor({ 'list-calendar-view': [err({ type: 'api_error', message: 'Graph is busy' })] });
    expect(await failing.reader.occurrences('2026-09-05T14:00:00.000Z', '2026-09-26T14:00:00.000Z')).toEqual({ ok: false, error: { kind: 'permanent', message: 'Graph is busy' } });
  });
});
