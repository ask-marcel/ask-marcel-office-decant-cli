import { parseBucket, parseLabelNames, parsePlan, parsePlanTask, parseTaskDetails } from '../domain/planner.ts';
import type { Plan } from '../domain/planner.ts';
import { err, ok } from '../domain/result.ts';
import { firstText } from '../domain/utilities/first-text.ts';
import type { PlanGroup, PlanReader } from '../use-cases/ports/plan-reader.ts';
import type { MarcelCall } from './drive-reader-marcel.ts';
import { everyEntry } from './every-page.ts';
import { readString } from './mail-reader-marcel.ts';

// Planner through the shared call. The plans a person can read are found two ways: the user's own
// listing, and each group's (`list-group-planner-plans`); a group that refuses costs nothing but its
// own plans. Graph gives no page
// size on the plan endpoints, and a next page is read when it names one.

const NAME_FIELDS = 'displayName,mail';

// A plan the user was added to is also its group's, so it can be listed twice; once is enough.
const distinct = (plans: ReadonlyArray<Plan>): ReadonlyArray<Plan> => {
  const seen = new Set<string>();
  const kept: Plan[] = [];
  for (const plan of plans) {
    if (seen.has(plan.id)) continue;
    seen.add(plan.id);
    kept.push(plan);
  }
  return kept;
};

// `zone` is the one the run counts its days in.
export const createPlanReaderFromCall = (call: MarcelCall, zone?: string): PlanReader => {
  const groupPlans = async (group: PlanGroup, refused: Parameters<PlanReader['listPlans']>[1]): Promise<ReadonlyArray<Plan>> => {
    const plans = await everyEntry(call, { name: 'list-group-planner-plans', params: { groupId: group.id } }, parsePlan);
    if (!plans.ok) refused?.(group, plans.error);
    // The answer can lack the owner. A plan that the list of a group gives is of that group.
    return plans.ok ? plans.value.map((plan) => ({ ...plan, groupId: group.id })) : [];
  };

  return {
    listPlans: async (groups, refused) => {
      const mine = await everyEntry(call, { name: 'list-planner-plans', params: {} }, parsePlan);
      if (!mine.ok) return mine;
      const theirs = (await Promise.all(groups.map(async (group) => groupPlans(group, refused)))).flat();
      const groupOf = new Map(theirs.map((plan) => [plan.id, plan.groupId]));
      const own = mine.value.map((plan) => ({ ...plan, groupId: groupOf.get(plan.id) ?? plan.groupId }));
      return ok(distinct([...own, ...theirs]));
    },
    plan: async (planId) => {
      const raw = await call('get-planner-plan', { plannerPlanId: planId });
      if (!raw.ok) return raw;
      const plan = parsePlan(raw.value);
      return plan === undefined ? err({ kind: 'permanent', message: `plan ${planId} answered without an id` }) : ok(plan);
    },
    buckets: (planId) => everyEntry(call, { name: 'list-plan-buckets', params: { plannerPlanId: planId } }, parseBucket),
    tasks: (planId) => everyEntry(call, { name: 'list-plan-tasks', params: { plannerPlanId: planId } }, (entry) => parsePlanTask(entry, zone)),
    details: async (taskId) => {
      const raw = await call('get-planner-task-details', { plannerTaskId: taskId });
      return raw.ok ? ok(parseTaskDetails(raw.value)) : raw;
    },
    userName: async (userId) => {
      const raw = await call('get-user', { userId, select: NAME_FIELDS });
      return raw.ok ? ok(firstText(readString(raw.value, 'displayName'), readString(raw.value, 'mail'), userId)) : raw;
    },
    // A refused read is not fatal: the plan is synced without its labels.
    labelNames: async (planId) => {
      const raw = await call('get-planner-plan-details', { plannerPlanId: planId });
      return raw.ok ? ok(parseLabelNames(raw.value)) : raw;
    },
  };
};
