import type { AppendText, Files, RemoveFile, RemoveFolder } from '../use-cases/ports/files.ts';
import { appendTextAt, createBunFiles, removeFolderAt, renamingAfter } from './files-bun.ts';
import { createRemoveFileWithin } from './remove-file.ts';

export type Disk = { readonly files: Files; readonly removeFile: RemoveFile; readonly appendText: AppendText; readonly removeFolder: RemoveFolder };

// What a sync changes in the knowledge base goes through here, with `before` in front of each change (`lock-guard.ts`). Not the
// move of the old files and of the settings, just after the run took the lock, and not the removal of an empty folder.
// Between the look and the change stays a very small time in which another run can take the lock over, since no system has a
// "change only if". It is one file at most: the next change looks again.
export const createDisk = (before: () => Promise<void>, kbRoot: string): Disk => {
  const remove = createRemoveFileWithin(kbRoot);
  const files = createBunFiles(process.platform, renamingAfter(before));
  return {
    // A write makes its file beside the last place first. A run that has to stop looks before that too, so it leaves no rest there.
    files: {
      ...files,
      writeText: async (path, content) => {
        await before();
        return files.writeText(path, content);
      },
      writeBytes: async (path, content) => {
        await before();
        return files.writeBytes(path, content);
      },
    },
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
