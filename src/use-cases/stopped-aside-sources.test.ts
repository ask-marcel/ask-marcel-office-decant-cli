import { describe, expect, it } from 'bun:test';
import { err } from '../domain/result.ts';
import { ASKED_SOURCES } from '../test-helpers/ask-again-sources.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { stoppedOn } from '../test-helpers/stopped-note.ts';
import type { Stopped } from '../test-helpers/stopped-note.ts';

const NEXT = '2026-09-14T06:00:00Z';

// The sources that put the version before under the archive before they write the new one.
const WRITING = [
  ['a document of a library', 'Plan.pdf.md'],
  ['a post of a channel', 'Launch.md'],
  ['a picture of a chat', '2026-09-08.md'],
  ['a To Do task that the disk refuses', 'Book.md'],
] as const;

describe('a note under the archive when its place is empty and its new version cannot be written', () => {
  for (const [source, note] of WRITING) {
    const refusedOn = async (day: string): Promise<Stopped> => {
      const stopped = await stoppedOn(source, note, day);
      const writeText: FilesFake['writeText'] = async (to, text) =>
        to === stopped.path ? err({ kind: 'write-failed', path: to, message: 'disk full' }) : stopped.files.writeText(to, text);
      await ASKED_SOURCES.find(({ name }) => name === source)?.run({ files: { ...stopped.files, writeText }, now: NEXT, refused: false, first: true });
      return stopped;
    };

    it(`${source}: comes back when it went there after the last save`, async () => {
      const { files, path, copy } = await refusedOn('2026-09-12');

      expect(files.written.get(path)).toBe('the version before');
      expect(files.written.has(copy)).toBe(false);
    });

    it(`${source}: stays there when it is older than the last save`, async () => {
      const { files, path, copy } = await refusedOn('2026-09-09');

      expect(files.written.has(path)).toBe(false);
      expect(files.written.get(copy)).toBe('the version before');
    });
  }
});
