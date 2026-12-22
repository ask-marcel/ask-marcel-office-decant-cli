import type { CalendarEvent, EventChange, Occurrence } from '../../domain/calendar-event.ts';
import type { Result } from '../../domain/result.ts';
import type { DriveReaderError } from './drive-reader.ts';

export type CalendarReaderError = DriveReaderError;

// What changed in the calendar since the cursor, or the whole calendar without one. Followed to its
// end before it is handed back, so the cursor that comes with it stands for all of it.
export type EventsDelta = { readonly changes: ReadonlyArray<EventChange>; readonly deltaLink?: string };

// A file an event carries, as far as it can be read: as markdown only. The port gives no bytes, so the
// knowledge base holds no PDF and no original of it, the way it does for a mail attachment.
export type EventAttachment = { readonly id: string; readonly name: string; readonly contentType: string; readonly size: number };

// The delta lists what changed and no more, so an event is read in two steps the way a mail thread
// is: the delta says which, and one call per event says what.
export type CalendarReader = {
  readonly eventsDelta: (cursor: string | undefined) => Promise<Result<EventsDelta, CalendarReaderError>>;
  readonly event: (eventId: string) => Promise<Result<CalendarEvent, CalendarReaderError>>;
  readonly attachments: (eventId: string) => Promise<Result<ReadonlyArray<EventAttachment>, CalendarReaderError>>;
  readonly attachmentMarkdown: (eventId: string, attachmentId: string) => Promise<Result<string, CalendarReaderError>>;
  // Each occurrence that starts or ends between two instants, with each series expanded, read whole.
  readonly occurrences: (start: string, end: string) => Promise<Result<ReadonlyArray<Occurrence>, CalendarReaderError>>;
};
