import type { MailFolder } from './mail-folder.ts';

// The folders that a run did not ask Microsoft for, because it was busy for the ones before them, by id and the
// longest waiting first: `mail` for their new mail, `inside` for the folders inside them. The next run asks for
// them first, so a few folders that are always busy cannot keep the others out.
export type AskFirst = { readonly mail: ReadonlyArray<string>; readonly inside: ReadonlyArray<string> };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

const idsOf = (raw: unknown): ReadonlyArray<string> => (Array.isArray(raw) ? raw.filter((id): id is string => typeof id === 'string') : []);

// Absent from a state that owes no folder a question.
export const parseAskFirst = (raw: unknown): { readonly askFirst?: AskFirst } => {
  if (!isRecord(raw)) return {};
  return askFirstOf({ mail: idsOf(raw['mail']), inside: idsOf(raw['inside']) });
};

export const askFirstOf = (waiting: AskFirst): { readonly askFirst?: AskFirst } => (waiting.mail.length + waiting.inside.length === 0 ? {} : { askFirst: waiting });

// The folders that wait, then the others in the order they came.
export const inTurn = (folders: ReadonlyArray<MailFolder>, waiting: ReadonlyArray<string>): ReadonlyArray<MailFolder> => [
  ...waiting.flatMap((id) => folders.filter((folder) => folder.id === id)),
  ...folders.filter((folder) => !waiting.includes(folder.id)),
];

// Who waits after a run: a folder that is there was asked for, or was passed over and waits again. One that is
// not there is gone, unless this run is `unsure` because the list of the folder it sits in was refused.
export const stillWaiting = (waiting: ReadonlyArray<string>, there: ReadonlyArray<MailFolder>, passed: ReadonlyArray<string>, unsure: boolean): ReadonlyArray<string> => [
  ...(unsure ? waiting.filter((id) => !there.some((folder) => folder.id === id)) : []),
  ...passed,
];
