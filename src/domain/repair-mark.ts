// The mark of what a one-time repair still has to write. `files` says that the note is written, and that only the files of
// it are left.
export type Mark = true | 'files';

export type Again = { readonly again?: Mark };

export const againOf = (raw: Record<string, unknown>): Again => (raw['again'] === true || raw['again'] === 'files' ? { again: raw['again'] } : {});

// The mark after a write that did not look at all files: the repair wrote the note, and still has those files to write.
export const markLeft = (before: Again | undefined, unlisted: boolean | undefined): Again => (unlisted === true && before?.again !== undefined ? { again: 'files' } : {});

// Of a note and its files, those that the repair still writes.
export const leftOf = (again: Mark | undefined, note: string, files: ReadonlyArray<string>): ReadonlyArray<string> =>
  again === 'files' ? files.filter((path) => path !== note) : [note, ...files];
