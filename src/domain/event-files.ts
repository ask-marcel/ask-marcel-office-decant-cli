import { extensionOf } from './conversion-plan.ts';
import { filesOfEvent } from './calendar-state.ts';
import type { CalendarState, EventRecord } from './calendar-state.ts';
import { isPictureName, namedForType } from './file-kind.ts';
import { fitSegment, freeSegment, holdsIgnoringCase, safeSegment } from './kb-path.ts';
import type { LostFile } from './lost-files.ts';
import { recordAttempt } from './retry-ledger.ts';
import { MAX_CONVERSION_ATTEMPTS } from './retry-policy.ts';

const MARKDOWN = '.md';

// Beside the event, in a folder named after it, the way a thread keeps its `_attachments`.
export const attachmentFolder = (file: string): string => `${file.slice(0, -MARKDOWN.length)}.attachments`;

type Listed = { readonly id: string; readonly name: string; readonly contentType: string };

// The name of the note that stands for an attachment, or with no `ending` of the file itself, and that name put
// among those `taken`.
export const attachmentName = (attachment: Listed, taken: Set<string>, folder: string, budget: number | undefined, ending = MARKDOWN): string => {
  const fitted = fitSegment(folder, `${safeSegment(attachment.name)}${ending}`, budget);
  const name = freeSegment(fitted, attachment.id, (candidate) => holdsIgnoringCase(taken, candidate));
  taken.add(name);
  return name;
};

// A picture and an archive give no text of their own, so no version wrote a file for one.
const leavesNoFile = ({ name, contentType }: Listed): boolean => {
  const named = namedForType(name, contentType);
  return contentType.toLowerCase().startsWith('image/') || isPictureName(named) || extensionOf(named) === 'zip';
};

// The first entry of the whole list that the copy neither holds nor explains.
export const missingFile = (record: EventRecord, listed: ReadonlyArray<Listed>, budget: number | undefined): LostFile | undefined => {
  const held = new Set(filesOfEvent(record));
  const folder = attachmentFolder(record.file);
  const taken = new Set<string>();
  const missing = listed.find((entry) => !held.has(`${folder}/${attachmentName(entry, taken, folder, budget)}`) && !leavesNoFile(entry));
  return missing === undefined ? undefined : { name: missing.name, reason: 'not in the copy: version 0.3.0 read only the first page of the list of files' };
};

// Before every day a run can have, so this run asks.
const LONG_AGO = '1970-01-01';

// The events to write again with all their files, each with the first file it lacks. An entry that the
// event has already stays.
export const owingEventFiles = (state: CalendarState, lost: ReadonlyMap<string, LostFile>): CalendarState =>
  Object.entries(state.events).reduce((carried, [id, record]) => {
    const missing = lost.get(id);
    if (missing === undefined) return carried;
    const { name, reason } = missing;
    const entry = { attempts: MAX_CONVERSION_ATTEMPTS, version: record.lastModified, name: `${record.subject}/${name}`, reason, asked: LONG_AGO };
    return { ...carried, events: { ...carried.events, [id]: { ...record, owed: true, again: true } }, retry: recordAttempt(carried.retry, id, carried.retry?.[id] ?? entry) };
  }, state);

// The events that version 0.3.0 gave up for a file, marked as the ones that this version writes again. `unlisted` names
// the events of that version only.
export const eventsGivenUp = (state: CalendarState): CalendarState => {
  const isGiven = (id: string, record: EventRecord): boolean =>
    record.owed === true && state.unlisted?.includes(id) === true && (state.retry?.[id]?.attempts ?? 0) >= MAX_CONVERSION_ATTEMPTS;
  const given = Object.entries(state.events).flatMap(([id, record]) => (isGiven(id, record) ? [[id, { ...record, again: true as const }] as const] : []));
  return given.length === 0 ? state : { ...state, events: { ...state.events, ...Object.fromEntries(given) } };
};
