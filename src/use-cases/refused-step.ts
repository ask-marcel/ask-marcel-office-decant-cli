import type { Result } from '../domain/result.ts';
import { err } from '../domain/result.ts';
import type { DriveReaderError } from './ports/drive-reader.ts';
import type { StepError } from './ports/step-error.ts';

// A step that Microsoft refused, with the HTTP status when it gave one: a 403 for a whole source is
// handled as "no access", and not as a refusal that passes.
export const refusedStep = (step: string, error: DriveReaderError): Result<never, StepError> => {
  const { status } = { status: undefined, ...error };
  return err({ step, cause: error.kind, message: error.message, ...(status === undefined ? {} : { status }) });
};
