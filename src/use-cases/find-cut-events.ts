import { LEFT_OUT, fileOf } from '../domain/cut-files.ts';
import type { CalendarState, EventRecord } from '../domain/calendar-state.ts';
import { filesOfEvent } from '../domain/calendar-state.ts';
import { eventsGivenUp, missingFile, owingEventFiles } from '../domain/event-files.ts';
import type { LostFile } from '../domain/lost-files.ts';
import type { ReportEntry } from '../domain/report.ts';
import { isBusyKind } from '../domain/retry-policy.ts';
import { findCutCards } from './find-cut-cards.ts';
import type { CutCards } from './find-cut-cards.ts';
import { tried } from './last-tries.ts';
import type { LastTries } from './last-tries.ts';
import type { CalendarReader } from './ports/calendar-reader.ts';
import type { Files } from './ports/files.ts';

export type FindCutEventsDeps = {
  readonly reader: Pick<CalendarReader, 'attachments'>;
  readonly files: Pick<Files, 'readText'>;
  readonly lastTries?: LastTries;
  readonly pathBudget?: number;
};

// `NOT_READ` when Microsoft was busy, or was busy before and is not asked: that says nothing of the event.
const NOT_READ = 'not-read';

type Looked = { readonly lack: LostFile | typeof NOT_READ | undefined; readonly cards: CutCards };

// An event with a card that lacks a part is written again with all its files, so its list is not asked for here.
const lookedAt = async (deps: FindCutEventsDeps, id: string, record: EventRecord): Promise<Looked> => {
  const cards = await findCutCards(deps.files, filesOfEvent(record));
  const [first] = cards.keys();
  if (first === undefined) return { lack: await lackedBy(deps, id, record), cards };
  return { lack: { name: fileOf(first).slice(first.lastIndexOf('/') + 1), reason: LEFT_OUT }, cards };
};

// What an event lacks by its whole list. One refused for another reason is tried as any event is.
const lackedBy = async (deps: FindCutEventsDeps, id: string, record: EventRecord): Promise<LostFile | typeof NOT_READ | undefined> => {
  const listed = await tried(
    deps.lastTries,
    true,
    async () => deps.reader.attachments(id),
    (answer) => !answer.ok && isBusyKind(answer.error.kind)
  );
  if (listed === undefined) return NOT_READ;
  if (listed.ok) return missingFile(record, listed.value, deps.pathBudget);
  return isBusyKind(listed.error.kind) ? NOT_READ : { name: 'attachments', reason: listed.error.message };
};

const notReadLine = (count: number): ReadonlyArray<ReportEntry> =>
  count === 0
    ? []
    : [
        {
          path: 'attachments',
          reason: `Microsoft 365 was busy: the list of files of ${count} of the events of version 0.3.0 is not read yet, and some of their files can be missing`,
        },
      ];

// `cut` are the cards that the run asks for again.
export type WholeLists = { readonly state: CalendarState; readonly cut: CutCards; readonly notRead: ReadonlyArray<ReportEntry> };

// Version 0.3.0 read only the first page of the list of files of an event and wrote down nothing of a
// next one. So the list of each event with a file is read one time, and no file: the events that lack one
// are written again in the same run, and what was read is saved with them. An event whose cards lack a part that
// version 0.3.0 left out is one of them.
export const withWholeLists = async (deps: FindCutEventsDeps, state: CalendarState, removed: ReadonlySet<string>, concurrency: number): Promise<WholeLists> => {
  const asked = (state.unlisted ?? []).flatMap((id) => {
    const record = state.events[id];
    return record === undefined || record.owed === true || removed.has(id) ? [] : [{ id, record }];
  });
  const lost = new Map<string, LostFile>();
  const unlisted: string[] = [];
  const cut: Array<readonly [string, string | undefined]> = [];
  for (let from = 0; from < asked.length; from += concurrency) {
    const lacks = await Promise.all(asked.slice(from, from + concurrency).map(async ({ id, record }) => ({ id, ...(await lookedAt(deps, id, record)) })));
    for (const { id, lack, cards } of lacks) {
      cut.push(...cards);
      if (lack === NOT_READ) unlisted.push(id);
      else if (lack !== undefined) lost.set(id, lack);
    }
  }
  return { state: { ...owingEventFiles(eventsGivenUp(state), lost), unlisted }, cut: new Map(cut), notRead: notReadLine(unlisted.length) };
};
