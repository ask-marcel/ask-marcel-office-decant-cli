import type { Result } from '../../domain/result.ts';

// What a path of the disk names, for `ask-marcel-office-sync get` of a file on the disk: a file with its size and the
// time it changed, a folder, or nothing.
export type LocalEntry = { readonly kind: 'file'; readonly size: number; readonly modified: string } | { readonly kind: 'folder' } | { readonly kind: 'missing' };

export type LocalFilesError = { readonly kind: 'read-failed'; readonly message: string };

// A path as the disk reads it: full, with the name of the file and its folder, and whether it is in the
// export folder. On Windows these follow the rules of Windows (a backslash, a drive letter, a name
// in any case), which only an adapter knows.
export type LocalPath = { readonly full: string; readonly name: string; readonly folder: string; readonly inExport: boolean };

export type LocalFiles = {
  readonly locate: (path: string, exportFolder: string) => LocalPath;
  readonly stat: (path: string) => Promise<Result<LocalEntry, LocalFilesError>>;
};
