import type { CalendarState, EventRecord } from '../domain/calendar-state.ts';
import { missingFile, owingEventFiles } from '../domain/event-files.ts';
import type { LostFile } from '../domain/lost-files.ts';
import type { ReportEntry } from '../domain/report.ts';
import { isBusyKind } from '../domain/retry-policy.ts';
import { tried } from './last-tries.ts';
import type { LastTries } from './last-tries.ts';
import type { CalendarReader } from './ports/calendar-reader.ts';

export type FindCutEventsDeps = { readonly reader: Pick<CalendarReader, 'attachments'>; readonly lastTries?: LastTries; readonly pathBudget?: number };

// `NOT_READ` when Microsoft was busy, or was busy before and is not asked: that says nothing of the event.
const NOT_READ = 'not-read';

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

export type WholeLists = { readonly state: CalendarState; readonly notRead: ReadonlyArray<ReportEntry> };

// Version 0.3.0 read only the first page of the list of files of an event and wrote down nothing of a
// next one. So the list of each event with a file is read one time, and no file: the events that lack one
// are written again in the same run, and what was read is saved with them.
export const withWholeLists = async (deps: FindCutEventsDeps, state: CalendarState, removed: ReadonlySet<string>, concurrency: number): Promise<WholeLists> => {
  const asked = (state.unlisted ?? []).flatMap((id) => {
    const record = state.events[id];
    return record === undefined || record.owed === true || removed.has(id) ? [] : [{ id, record }];
  });
  const lost = new Map<string, LostFile>();
  const unlisted: string[] = [];
  for (let from = 0; from < asked.length; from += concurrency) {
    const lacks = await Promise.all(asked.slice(from, from + concurrency).map(async ({ id, record }) => ({ id, lack: await lackedBy(deps, id, record) })));
    for (const { id, lack } of lacks) {
      if (lack === NOT_READ) unlisted.push(id);
      else if (lack !== undefined) lost.set(id, lack);
    }
  }
  return { state: { ...owingEventFiles(state, lost), unlisted }, notRead: notReadLine(unlisted.length) };
};
