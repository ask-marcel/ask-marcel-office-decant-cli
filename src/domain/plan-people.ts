import { scalar } from './front-matter.ts';
import { isOfPlanner } from './plan-days.ts';
import { cell } from './plan-document.ts';

const BETWEEN = ' | ';

// The column of the board with the people of a card.
const PEOPLE = 3;

const inRow = (row: string, shown: ReadonlyMap<string, string>): string =>
  row
    .split(BETWEEN)
    .map((text, at) =>
      at === PEOPLE
        ? text
            .split(', ')
            .map((one) => shown.get(one) ?? one)
            .join(', ')
        : text
    )
    .join(BETWEEN);

// An older note of a plan with the names of the people whom it shows by an id, as the tool writes them now: in the stamp of a
// card, and in the table of the board.
export const withPlanPeople = (held: string, names: ReadonlyMap<string, string>): string => {
  if (!isOfPlanner(held)) return held;
  const inStamp = new Map([...names].map(([id, name]) => [`  - ${scalar(id)}`, `  - ${scalar(name)}`]));
  const inTable = new Map([...names].map(([id, name]) => [id, cell(name)]));
  return held
    .split('\n')
    .map((line) => inStamp.get(line) ?? (line.startsWith('| ') ? inRow(line, inTable) : line))
    .join('\n');
};
