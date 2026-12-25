import { AGENDA_FILE, parseAgenda } from '../domain/agenda.ts';
import type { CalendarState } from '../domain/calendar-state.ts';
import { CALENDAR_NAME, parseCalendarState, serializeCalendarState, withoutEvent } from '../domain/calendar-state.ts';
import { calendarUnits } from '../domain/prune-calendar.ts';
import type { PruneUnit } from '../domain/prune-mail.ts';
import { withoutAge, withPruneMark, withReachNoted } from '../domain/prune-mark.ts';
import { clearAttempt } from '../domain/retry-ledger.ts';
import type { SourcePruneDeps } from './prune-mailbox.ts';
import { readState, saveState } from './prune-mailbox.ts';
import type { SourcePrune } from './prune-steps.ts';
import { CALENDAR_STATE_FILE, calendarRoot } from './sync-calendar.ts';

// A pruned event leaves its attempts too: a sync would go on to ask for the file it could not read, and
// name it, for a note that is gone.
const withoutOne = (state: CalendarState, id: string): CalendarState => {
  const left = withoutAge(withoutEvent(state, id), id);
  return left.retry?.[id] === undefined ? left : { ...left, retry: clearAttempt(left.retry, id) };
};

const withoutEvents = (state: CalendarState, pruned: ReadonlyArray<PruneUnit>): CalendarState => pruned.reduce((carried, unit) => withoutOne(carried, unit.row.key), state);

// The agenda lists occurrences of the calendar, not notes of the store: the line of a pruned event
// stays, with no note, as a sync writes an occurrence whose note the store does not hold.
const agendaWithout = async (deps: SourcePruneDeps, pruned: ReadonlyArray<PruneUnit>): Promise<void> => {
  const path = `${calendarRoot(deps.kbRoot)}/${AGENDA_FILE}`;
  const text = await deps.files.readText(path);
  if (!text.ok) return;
  const gone = new Set<string | null>(pruned.map((unit) => unit.note));
  const lines = parseAgenda(text.value);
  if (!lines.some((line) => gone.has(line.note))) return;
  const kept = lines.map((line) => `${JSON.stringify({ ...line, note: gone.has(line.note) ? null : line.note })}\n`);
  const written = await deps.files.writeText(path, kept.join(''));
  if (!written.ok) deps.logger.warn('agenda.failed', { cause: written.error.kind });
};

// The calendar, when the knowledge base holds one.
export const calendarPrunes = async (deps: SourcePruneDeps, limit: string): Promise<ReadonlyArray<SourcePrune>> => {
  const root = calendarRoot(deps.kbRoot);
  const path = `${root}/${CALENDAR_STATE_FILE}`;
  const loaded = await readState(deps, path, parseCalendarState);
  if (loaded === undefined) return [];
  let current = loaded;
  return [
    {
      name: CALENDAR_NAME,
      root,
      units: calendarUnits(loaded, deps.kbRoot),
      owed: loaded.pruneOwed ?? [],
      holds: (file) => Object.values(current.events).some((record) => [record.file, ...record.outputs].includes(file)),
      commit: async (pruned, owed) => {
        current = withPruneMark(withReachNoted(withoutEvents(current, pruned), { [current.source.id]: current.since }, deps.reach), limit, owed);
        return saveState(deps.files, path, serializeCalendarState(current));
      },
      indexes: async (pruned) => agendaWithout(deps, pruned),
    },
  ];
};
