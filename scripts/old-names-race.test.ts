import { afterAll, describe, expect, it } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OLD_SETTINGS_FILE } from '../src/composition/old-names.ts';
import { LOCK_FILE } from '../src/domain/store-lock.ts';
import { SETTINGS_FILE } from '../src/domain/sync-window.ts';

// Starts at the same moment on a knowledge base from before the program had its name of today. The settings hold the
// first day and the prune number: a start that takes the notice of another one for settings would lose them for good.
const SRC = join(import.meta.dir, '..', 'src');
const TEST_LIMIT = 120_000;
const STARTS = 6;
const SETTINGS = '{ "sinceDays": 14, "timezone": "Europe/Paris", "pruneDays": 30 }';
const root = mkdtempSync(join(tmpdir(), 'old-names-race-'));

afterAll(() => rmSync(root, { recursive: true, force: true }));

const knowledgeBase = (name: string): string => {
  const folder = join(root, name);
  mkdirSync(folder);
  writeFileSync(join(folder, OLD_SETTINGS_FILE), SETTINGS);
  return folder;
};
const textIn = (kb: string, file: string): string => readFileSync(join(kb, file), 'utf8');
const start = async (...args: ReadonlyArray<string>): Promise<number> => Bun.spawn([process.execPath, ...args], { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' }).exited;
const prune = async (kb: string): Promise<number> => start(join(SRC, 'main.ts'), 'prune', '--out', kb, '--older-than', '30');

describe('starts at the same moment on a knowledge base of the old version', () => {
  it(
    'a run that another one keeps out moves nothing: the settings move only under the lock',
    async () => {
      const kb = knowledgeBase('held');
      writeFileSync(join(kb, LOCK_FILE), JSON.stringify({ pid: process.pid, started: '2026-12-23T08:00:00.000Z', command: 'update' }));

      expect(await prune(kb)).toBe(4);
      expect(existsSync(join(kb, SETTINGS_FILE))).toBe(false);
      expect(textIn(kb, OLD_SETTINGS_FILE)).toBe(SETTINGS);
    },
    TEST_LIMIT
  );

  it(
    'the program keeps the settings, and leaves the notice',
    async () => {
      for (const round of [1, 2, 3]) {
        const kb = knowledgeBase(`program-${round}`);

        const codes = await Promise.all(Array.from({ length: STARTS }, async () => prune(kb)));

        expect(codes).toContain(0);
        expect(JSON.parse(textIn(kb, SETTINGS_FILE))).toMatchObject({ sinceDays: 14, pruneDays: 30 });
        expect(textIn(kb, OLD_SETTINGS_FILE)).toContain('movedTo');
      }
    },
    TEST_LIMIT
  );

  // The move alone, with no lock around it, and many rounds in each process at a time that they all wait for.
  it(
    'the move keeps the settings also with no lock',
    async () => {
      const rounds = Array.from({ length: 40 }, (_, round) => knowledgeBase(`move-${round}`));
      const script = join(root, 'move.ts');
      writeFileSync(
        script,
        `import { takeOverOldFiles } from ${JSON.stringify(join(SRC, 'composition', 'old-names.ts'))};
import { createBunFiles } from ${JSON.stringify(join(SRC, 'infra', 'files-bun.ts'))};
import { createLockFileAt } from ${JSON.stringify(join(SRC, 'infra', 'lock-file.ts'))};
import { moveToNew } from ${JSON.stringify(join(SRC, 'infra', 'move-new.ts'))};
const [first, ...folders] = process.argv.slice(2);
for (const [round, kbRoot] of folders.entries()) {
  while (Date.now() < Number(first) + round * 25);
  await takeOverOldFiles({ files: { ...createBunFiles(), move: moveToNew }, oldLock: createLockFileAt(kbRoot + '/.decant.lock'), alive: () => false, kbRoot });
}
`
      );
      const first = String(Date.now() + 1500);

      const codes = await Promise.all(Array.from({ length: STARTS }, async () => start(script, first, ...rounds)));

      expect(codes).toEqual(Array.from({ length: STARTS }, () => 0));
      expect(rounds.map((kb) => textIn(kb, SETTINGS_FILE)).filter((text) => text !== SETTINGS)).toStrictEqual([]);
      expect(rounds.filter((kb) => !textIn(kb, OLD_SETTINGS_FILE).includes('movedTo'))).toStrictEqual([]);
    },
    TEST_LIMIT
  );
});
