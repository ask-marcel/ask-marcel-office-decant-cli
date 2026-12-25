import { dayAfter, dayBefore } from './zoned-day.ts';

const DAY = /\d{4}-\d{2}-\d{2}/g;

// Where a note of Planner has a day of its task: its stamp, and the table of the board.
const HAS_DAY = /^(?:(?:start|due|completed): |\| )/;

export const isOfPlanner = (note: string): boolean => /^---\nsource: "?https:\/\/planner\.cloud\.microsoft\//.test(note);

// The days that can be right for a wrong one. Version 0.3.0 cut each time in UTC: a day with no time of its own came out a day
// early in the east, and the moment a task was completed a day early there and a day late in the west.
const rightDays = (line: string, day: string): ReadonlyArray<string> =>
  (line.startsWith('completed: ') ? [dayAfter(day), dayBefore(day)] : [dayAfter(day)]).filter((one) => one !== undefined);

// The line with one of its days put right, when the new note has it so.
const putRight = (line: string, now: ReadonlySet<string>): string => {
  if (now.has(line) || !HAS_DAY.test(line)) return line;
  const others = [...line.matchAll(DAY)].flatMap(({ 0: day, index }) => rightDays(line, day).map((one) => `${line.slice(0, index)}${one}${line.slice(index + day.length)}`));
  return others.find((one) => now.has(one)) ?? line;
};

// An older note of a plan with the days of the new one. Version 0.3.0 could give the day beside the right one.
export const withPlanDays = (held: string, next: string): string => {
  if (!isOfPlanner(held)) return held;
  const now = new Set(next.split('\n'));
  return held
    .split('\n')
    .map((line) => putRight(line, now))
    .join('\n');
};
