import type { GetTarget } from '../domain/get-target.ts';
import type { Result } from '../domain/result.ts';
import type { GetFile, Got } from './get-file.ts';
import type { GetLocal } from './get-local.ts';
import type { GetMail } from './get-mail.ts';
import type { StepError } from './ports/step-error.ts';

// `ask-marcel-office-sync get`: one file of a library, one file of the disk or one mail conversation, by the one
// value that names it, where a sync takes a whole source. What kind of thing the value names was settled when it was read.
export type GetOneInput = { readonly target: GetTarget; readonly maxBytes: number };

export type GetOne = (input: GetOneInput) => Promise<Result<Got, StepError>>;

export type GetOneDeps = { readonly getFile: GetFile; readonly getMail: GetMail; readonly getLocal: GetLocal };

export const createGetOne =
  (deps: GetOneDeps): GetOne =>
  async (input) => {
    const { target, maxBytes } = input;
    if (target.kind === 'file') return deps.getFile({ url: target.url, maxBytes });
    return target.kind === 'local' ? deps.getLocal({ path: target.path, maxBytes }) : deps.getMail({ target, maxBytes });
  };
