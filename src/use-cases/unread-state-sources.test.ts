import { describe, expect, it } from 'bun:test';
import { err } from '../domain/result.ts';
import { ASKED_SOURCES } from '../test-helpers/ask-again-sources.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';

const isState = (path: string): boolean => path.endsWith('.sync-state.json');

describe('a source whose state the disk will not read', () => {
  for (const { name, run, landed } of ASKED_SOURCES) {
    it(`stops before it changes anything for ${name}, and the next run goes on from the old state`, async () => {
      const disk = createFilesFake();
      const turn = async (files: FilesFake, day: string): ReturnType<typeof run> => run({ files, now: `2026-09-${day}T06:00:00Z`, refused: false, first: disk.written.size === 0 });
      await turn(disk, '10');
      const before = new Map(disk.written);
      const [writes, moves] = [disk.writeLog.length, disk.moves.length];

      const locked: FilesFake = { ...disk, readText: async (path) => (isState(path) ? err({ kind: 'read-failed', path, message: 'EBUSY: locked' }) : disk.readText(path)) };
      const stopped = await turn(locked, '11');

      expect(stopped).toMatchObject({ ok: false, error: { step: 'readState', cause: 'read-failed' } });
      expect(stopped.ok || stopped.error.message).toContain([...before.keys()].find(isState) ?? 'no state');
      expect(disk.written).toEqual(before);
      expect([disk.writeLog.length, disk.moves.length]).toEqual([writes, moves]);

      expect((await turn(disk, '12')).ok).toBe(true);
      expect([...disk.written.keys(), ...disk.binary.keys()].some((path) => path.endsWith(`/${landed}`))).toBe(true);
    });
  }
});
