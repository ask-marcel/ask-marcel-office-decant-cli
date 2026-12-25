import { parseCalendarEvent, parseEventDelta, parseOccurrence } from '../domain/calendar-event.ts';
import { KEEP_QUOTED, quotedPart } from '../domain/library-hints.ts';
import type { Result } from '../domain/result.ts';
import { err, ok } from '../domain/result.ts';
import type { CalendarReader, CalendarReaderError, EventAttachment } from '../use-cases/ports/calendar-reader.ts';
import { convertedText, fileAttachmentOf, textFrom } from './drive-reader-marcel.ts';
import type { ConvertBytes, MarcelCall } from './drive-reader-marcel.ts';
import { everyPage, everyEntry } from './every-page.ts';
import { readString } from './mail-reader-marcel.ts';

// The delta takes a page size and nothing else, and answers `id, type, start, end` per event, so
// the event itself is fetched afterwards with the fields a reader wants named, the way a mail thread
// is fetched after the folder delta names it.
const PAGE_SIZE = '50';

const EVENT_FIELDS =
  'id,subject,body,start,end,isAllDay,isCancelled,type,seriesMasterId,recurrence,organizer,attendees,location,webLink,onlineMeeting,isOnlineMeeting,hasAttachments,lastModifiedDateTime,responseStatus,categories';

// What the agenda shows of an occurrence, and a page size for an ordinary collection: the
// cursor of a smaller page is followed.
const OCCURRENCE_FIELDS = 'id,seriesMasterId,type,start,end,subject,responseStatus,isCancelled,lastModifiedDateTime,sensitivity,showAs';
const VIEW_PAGE_SIZE = '100';

const readNumber = (value: unknown, key: string): number => {
  const found = typeof value === 'object' && value !== null ? (value as Record<string, unknown>)[key] : undefined;
  return typeof found === 'number' ? found : 0;
};

const attachmentOf = (raw: unknown): EventAttachment | undefined => {
  const id = readString(raw, 'id');
  return id === undefined ? undefined : { id, name: readString(raw, 'name') ?? id, contentType: readString(raw, 'contentType') ?? '', size: readNumber(raw, 'size') };
};

// One attachment out of an event read with its attachments. Graph gives the bytes as `contentBytes`; the
// library copies them to `base64` for a mail or a post, and here nothing does.
const fileOnEvent = (raw: unknown, attachmentId: string): ReturnType<typeof fileAttachmentOf> => {
  const attachments = typeof raw === 'object' && raw !== null && 'attachments' in raw && Array.isArray(raw.attachments) ? raw.attachments : [];
  const found: unknown = attachments.find((entry: unknown) => readString(entry, 'id') === attachmentId);
  return typeof found === 'object' && found !== null ? fileAttachmentOf({ ...found, base64: readString(found, 'contentBytes') }) : undefined;
};

// What the child process made of a file. An archive answers the files inside it and no text: the calendar
// writes one note for each attachment, so an archive is left out with a reason, not written as an empty note.
const textOfFile = (raw: Awaited<ReturnType<ConvertBytes>>): Result<string, CalendarReaderError> =>
  raw.ok && readString(raw.value, 'text') === undefined ? err({ kind: 'unrenderable', message: 'the file gives no text of its own, as an archive does' }) : textFrom(raw);

// `convertBytes` converts a file on an event in a child process with a time limit: an invitation comes
// from outside, and a file made to be slow would hold up the whole run. Absent, the library converts it here.
export const createCalendarReaderFromCall = (call: MarcelCall, convertBytes?: ConvertBytes): CalendarReader => {
  const markdownFromGraph = async (eventId: string, attachmentId: string, quoted: Record<string, string> = {}): Promise<Result<string, CalendarReaderError>> => {
    const raw = await call('convert-calendar-event-attachment-to-markdown', { eventId, attachmentId, includeMetadata: 'true', ...quoted });
    return raw.ok ? ok(convertedText(raw.value)) : raw;
  };

  return {
    // Followed to its end before anything is handed back: a delta cut short would hand over a cursor
    // standing past events nobody has read. The page size goes with each page.
    eventsDelta: async (cursor) => {
      const onward = { top: PAGE_SIZE };
      const pages = await everyPage(
        call,
        cursor === undefined ? { name: 'list-calendar-events-delta', params: { top: PAGE_SIZE }, onward } : { name: 'next-page', params: { url: cursor, top: PAGE_SIZE }, onward },
        parseEventDelta
      );
      if (!pages.ok) return pages;
      const changes = pages.value.flatMap((page) => page.changes);
      const deltaLink = pages.value.findLast((page) => page.deltaLink !== undefined)?.deltaLink;
      return ok(deltaLink === undefined ? { changes } : { changes, deltaLink });
    },
    event: async (eventId) => {
      const raw = await call('get-calendar-event', { eventId, select: EVENT_FIELDS });
      if (!raw.ok) return raw;
      const event = parseCalendarEvent(raw.value);
      return event === undefined ? err({ kind: 'permanent', message: `Graph returned no event for ${eventId}` }) : ok(event);
    },
    attachments: (eventId) => everyEntry(call, { name: 'list-calendar-event-attachments', params: { eventId } }, attachmentOf),
    // With its metadata, the way a mail attachment is converted, so the library's own stamp on the
    // text says what it converted; the document drops that stamp for one of its own. The library has no
    // command for the bytes of one attachment of an event, so the event is read with all of them.
    attachmentMarkdown: async (eventId, attachmentId, onBytes) => {
      if (convertBytes === undefined) return markdownFromGraph(eventId, attachmentId);
      const raw = await call('get-calendar-event', { eventId, select: 'id', expand: 'attachments' });
      if (!raw.ok) return raw;
      const file = fileOnEvent(raw.value, attachmentId);
      if (file === undefined) return markdownFromGraph(eventId, attachmentId, KEEP_QUOTED);
      onBytes?.(file.bytes);
      return textOfFile(await convertBytes(file.bytes, file.name, { includeMetadata: 'true', ...quotedPart(file.name) }));
    },
    // Read whole before it is handed back: half an agenda would read as occurrences that are gone.
    occurrences: (start, end) =>
      everyEntry(
        call,
        { name: 'list-calendar-view', params: { startDateTime: start, endDateTime: end, select: OCCURRENCE_FIELDS, top: VIEW_PAGE_SIZE }, onward: { top: VIEW_PAGE_SIZE } },
        parseOccurrence
      ),
  };
};
