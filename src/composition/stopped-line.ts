import type { StepError } from '../use-cases/ports/step-error.ts';

// The steps that look for the one source that a flag names, on the list that the picker shows too.
const LOOKUPS: ReadonlySet<string> = new Set(['findGroup', 'findTodoList', 'findTeam', 'findNotebook', 'findListsSite', 'findPlan']);

// The last line of a run that stopped. A name that is on no list is a mistake that the person can put right.
export const stoppedLine = ({ step, cause, message }: StepError): string => {
  const said = `failed at ${step}: ${message}`;
  return cause === 'bad-choice' && LOOKUPS.has(step) ? `${said}. To choose from a list of the names, run ask-marcel-office-sync with no source flag.` : said;
};
