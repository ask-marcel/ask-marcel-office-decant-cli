import { err, ok } from '../domain/result.ts';
import type { Result } from '../domain/result.ts';
import { sameBytes } from '../domain/steady-write.ts';
import type { Files, FilesError } from './ports/files.ts';
import type { WordGuard } from './word-guard.ts';

// The text of these bytes, when they are nothing else than that.
const textOf = (bytes: Uint8Array): string | undefined => {
  const text = new TextDecoder().decode(bytes);
  return sameBytes(bytes, new TextEncoder().encode(text)) ? text : undefined;
};

// The one way to the disk for a note, whoever writes it: a sync, a repair, or the second write of the same run. It reads
// the note as it is on the disk now, and lets another text take its place only when the guard has nothing to keep, or has
// a copy of it. It knows nothing of what the texts say. No write goes round it, and no caller can tell it that a copy is
// not needed. Another file goes the same way by its bytes: what was read and judged is what is copied. A move takes the note along as it is, and the disk moves nothing over a file that is there.
export const withNoteGate = (files: Files, words: WordGuard): Files => {
  const opened = async (path: string, next: string | undefined): Promise<Result<void, FilesError>> => {
    const held = await files.readText(path);
    if (held.ok) return held.value === next ? ok(undefined) : words.keep(path, held.value);
    return held.error.kind === 'not-found' ? ok(undefined) : err({ kind: 'write-failed', path, message: held.error.message });
  };
  // Equal bytes are recorded too: so a file of an older version is known without a copy.
  const putFile: Files['writeBytes'] = async (path, bytes) => {
    const held = await files.readBytes(path);
    if (!held.ok && held.error.kind !== 'not-found') return err({ kind: 'write-failed', path, message: held.error.message });
    const isThere = held.ok && sameBytes(held.value, bytes);
    const open = held.ok && !isThere ? await words.keep(path, held.value) : ok(undefined);
    const written = open.ok && !isThere ? await files.writeBytes(path, bytes) : open;
    await words.wrote(path, written.ok ? bytes : undefined);
    return written;
  };
  return {
    ...files,
    writeText: async (path, text) => {
      if (!words.guards(path)) return files.writeText(path, text);
      const open = await opened(path, text);
      const written = open.ok ? await files.writeText(path, text) : open;
      await words.wrote(path, written.ok ? text : undefined);
      return written;
    },
    writeBytes: async (path, bytes) => {
      if (words.guardsFile(path)) return putFile(path, bytes);
      if (!words.guards(path)) return files.writeBytes(path, bytes);
      const open = await opened(path, undefined);
      const written = open.ok ? await files.writeBytes(path, bytes) : open;
      await words.wrote(path, written.ok ? textOf(bytes) : undefined);
      return written;
    },
    move: async (from, to) => {
      const moved = await files.move(from, to);
      if (moved.ok) await words.moved(from, to);
      return moved;
    },
  };
};
