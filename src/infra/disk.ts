import type { AppendText, Files, RemoveFile, RemoveFolder } from '../use-cases/ports/files.ts';
import { appendTextAt, createBunFiles, removeFolderAt, renamingAfter } from './files-bun.ts';
import { createRemoveFileWithin } from './remove-file.ts';

export type Disk = { readonly files: Files; readonly removeFile: RemoveFile; readonly appendText: AppendText; readonly removeFolder: RemoveFolder };

// Everything a run changes on the disk goes through here, with `before` in front of each change (`lock-guard.ts`).
export const createDisk = (before: () => Promise<void>, kbRoot: string): Disk => {
  const remove = createRemoveFileWithin(kbRoot);
  return {
    files: createBunFiles(process.platform, renamingAfter(before)),
    removeFile: async (path) => {
      await before();
      return remove(path);
    },
    appendText: async (path, text) => {
      await before();
      return appendTextAt(path, text);
    },
    removeFolder: async (path) => {
      await before();
      return removeFolderAt(path);
    },
  };
};
