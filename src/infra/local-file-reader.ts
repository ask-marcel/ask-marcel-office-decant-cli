import { basename, dirname, isAbsolute, relative, resolve } from 'node:path';
import type { Result } from '../domain/result.ts';
import { err, ok } from '../domain/result.ts';
import { formatError } from '../domain/utilities/format-error.ts';
import type { ConvertReader } from '../use-cases/convert-file.ts';
import type { DriveReaderError } from '../use-cases/ports/drive-reader.ts';
import type { LocalEntry, LocalFiles, LocalFilesError, LocalPath } from '../use-cases/ports/local-files.ts';
import { mediaOf, toArchiveEntries } from './drive-reader-marcel.ts';
import type { MarcelCall } from './drive-reader-marcel.ts';

const readString = (value: unknown, key: string): string | undefined => {
  if (typeof value !== 'object' || value === null) return undefined;
  const found: unknown = Reflect.get(value, key);
  return typeof found === 'string' ? found : undefined;
};

// A PDF render uploads the file to OneDrive. ask-marcel-office-sync does not send a file of the disk there, so a kind
// that needs the render gives its text alone (a deck), or fails with this reason.
const NO_RENDER: DriveReaderError = {
  kind: 'unrenderable',
  message: 'a PDF render needs an upload to OneDrive, and ask-marcel-office-sync does not send a file of the disk there',
};

// One file of the disk, read the way a library file is read, with no Graph call. The local commands
// read the path themselves, and the run sends the text conversion to the child process, which it
// stops at --convert-timeout. The ref of the conversion names nothing here: this reader has one file.
export const createDiskFileReader = (call: MarcelCall, path: string): ConvertReader => {
  const textOf = async (params: Record<string, string>): Promise<Result<string, DriveReaderError>> => {
    const raw = await call('convert-local-file-to-markdown', params, true);
    return raw.ok ? ok(readString(raw.value, 'text') ?? '') : raw;
  };
  return {
    markdown: async (_ref, options) => textOf({ path, includeMetadata: 'true', ...(options?.pictures === true ? { inlineImages: 'true' } : {}) }),
    pdf: async () => err(NO_RENDER),
    bytes: async () => {
      try {
        return ok(await Bun.file(path).bytes());
      } catch (error) {
        return err({ kind: 'permanent', message: formatError(error) });
      }
    },
    images: async () => {
      const raw = await call('extract-local-file-images', { path }, true);
      return raw.ok ? ok(mediaOf(raw.value)) : raw;
    },
    localMarkdown: async (member) => textOf({ path: member }),
    localArchive: async (archive) => {
      const raw = await call('convert-local-file-to-markdown', { path: archive }, true);
      return raw.ok ? ok(toArchiveEntries(raw.value)) : raw;
    },
  };
};

const NO_ENTRY = 'ENOENT';

const entryOf = async (path: string): Promise<LocalEntry> => {
  const found = await Bun.file(path).stat();
  return found.isDirectory() ? { kind: 'folder' } : { kind: 'file', size: found.size, modified: found.mtime.toISOString() };
};

// The path module of this computer: on Windows, `relative` compares a path in any case and gives a
// full path for a path on another drive, which is then not in the export folder.
const locate = (path: string, exportFolder: string): LocalPath => {
  const full = resolve(path);
  const from = relative(resolve(exportFolder), full);
  return { full, name: basename(full), folder: dirname(full), inExport: from === '' || (!from.startsWith('..') && !isAbsolute(from)) };
};

export const createBunLocalFiles = (): LocalFiles => ({
  locate,
  stat: async (path) => {
    try {
      return ok(await entryOf(path));
    } catch (error) {
      if (formatError(error).includes(NO_ENTRY)) return ok({ kind: 'missing' });
      return err<LocalFilesError>({ kind: 'read-failed', message: formatError(error) });
    }
  },
});
