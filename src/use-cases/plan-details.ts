import type { PlannedTask } from '../domain/plan-state.ts';
import type { PlanTask, TaskDetails } from '../domain/planner.ts';
import { UNREAD, isGivenUp, isLeftAlone, lastAsked } from '../domain/retry-ledger.ts';
import type { Attempts, Unread } from '../domain/retry-ledger.ts';
import { isBusyKind, lastTriesLast } from '../domain/retry-policy.ts';
import type { LastTries } from './last-tries.ts';
import { tried } from './last-tries.ts';
import type { PlanReader } from './ports/plan-reader.ts';

export type PlanDetailsDeps = { readonly reader: Pick<PlanReader, 'details'>; readonly lastTries?: LastTries };

// A task with its details, or with why they could not be read. Neither is there for a task out of tries
// that this run did not ask for: it keeps its card on the board and its note as it was.
export type DetailedRead = { readonly task: PlanTask; readonly details: TaskDetails; readonly failed?: undefined };

export type TaskRead = DetailedRead | { readonly task: PlanTask; readonly details?: undefined; readonly failed?: string };

// Planner tells no change of the details in the list of the tasks, so each run reads those of every task.
// A task whose details were refused in three runs is asked for once a day, with one question and no wait.
export const readDetails = async (deps: PlanDetailsDeps, retry: Attempts | undefined, task: PlanTask, today: string): Promise<TaskRead> => {
  const attempt = retry?.[task.id];
  if (isLeftAlone(attempt, UNREAD, today)) return { task };
  const details = await tried(
    deps.lastTries,
    isGivenUp(attempt, UNREAD),
    async () => deps.reader.details(task.id),
    (answer) => !answer.ok && isBusyKind(answer.error.kind)
  );
  if (details === undefined) return { task };
  return details.ok ? { task, details: details.value } : { task, failed: details.error.message };
};

// The order to read the tasks in: those out of tries come last, the longest waiting first.
export const inReadOrder = (planned: ReadonlyArray<PlannedTask>, retry: Attempts | undefined): ReadonlyArray<PlannedTask> =>
  lastTriesLast(planned, ({ task }) => lastAsked(retry?.[task.id], UNREAD));

// The tasks this run asked for in vain, for the ledger.
export const unreadTasks = (reads: ReadonlyArray<TaskRead>): ReadonlyArray<Unread> =>
  reads.flatMap(({ task, failed }) => (failed === undefined ? [] : [{ id: task.id, name: task.title, reason: failed }]));
