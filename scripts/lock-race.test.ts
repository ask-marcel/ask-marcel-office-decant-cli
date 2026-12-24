import { afterAll, describe, expect, it } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LOCK_FILE } from '../src/domain/store-lock.ts';

// Starts at the same moment on a lock whose process is gone, and on no lock: one of them works at a time.
const SRC = join(import.meta.dir, '..', 'src');
const [STARTS, ROUNDS, TEST_LIMIT] = [8, 40, 120_000];
const NOBODY = 2_147_483_000;
const root = mkdtempSync(join(tmpdir(), 'lock-race-'));

afterAll(() => rmSync(root, { recursive: true, force: true }));

// The work takes a mark that only one can have. A second one at the same time leaves the file `two`.
const SCRIPT = `import { createHoldStore } from ${JSON.stringify(join(SRC, 'use-cases', 'hold-store.ts'))};
import { createLockFileAt, processAlive } from ${JSON.stringify(join(SRC, 'infra', 'lock-file.ts'))};
import { createProcessStart } from ${JSON.stringify(join(SRC, 'infra', 'process-start.ts'))};
import { rmSync, writeFileSync } from 'node:fs';
const [first, ...folders] = process.argv.slice(2);
for (const [round, kbRoot] of folders.entries()) {
  while (Date.now() < Number(first) + round * 60);
  const lock = createLockFileAt(kbRoot + '/${LOCK_FILE}');
  const hold = createHoldStore({ lock, alive: processAlive, start: createProcessStart(), pid: process.pid, clock: { nowIso: () => new Date().toISOString() }, kbRoot });
  await hold('update', async () => {
    try { writeFileSync(kbRoot + '/one', '', { flag: 'wx' }); } catch { writeFileSync(kbRoot + '/two', ''); }
    writeFileSync(kbRoot + '/worked', '');
    await Bun.sleep(8);
    rmSync(kbRoot + '/one', { force: true });
  });
}
`;

const race = async (name: string, lock?: string): Promise<ReadonlyArray<string>> => {
  const folders = Array.from({ length: ROUNDS }, (_, round) => join(root, `${name}-${round}`));
  for (const folder of folders) {
    mkdirSync(folder);
    if (lock === undefined) continue;
    writeFileSync(join(folder, LOCK_FILE), lock);
    // A cut lock counts as left only after a minute.
    utimesSync(join(folder, LOCK_FILE), new Date(0), new Date(0));
  }
  const script = join(root, 'race.ts');
  writeFileSync(script, SCRIPT);
  const first = String(Date.now() + 1500);
  const start = async (): Promise<number> => Bun.spawn([process.execPath, script, first, ...folders], { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' }).exited;
  expect(await Promise.all(Array.from({ length: STARTS }, start))).toEqual(Array.from({ length: STARTS }, () => 0));
  return folders;
};

describe('starts at the same moment on one knowledge base', () => {
  it.each([
    ['a lock whose process is gone', `${JSON.stringify({ pid: NOBODY, started: '2026-12-23T08:00:00.000Z', command: 'update' })}\n`],
    ['a lock that a crash cut', '{"pid":'],
    ['no lock', undefined],
  ])(
    '%s: never two at a time, one works, and nothing of the lock stays',
    async (name, lock) => {
      const folders = await race(name.replaceAll(' ', '-'), lock);

      expect(folders.filter((folder) => existsSync(join(folder, 'two')))).toStrictEqual([]);
      expect(folders.filter((folder) => !existsSync(join(folder, 'worked')))).toStrictEqual([]);
      expect(folders.flatMap((folder) => readdirSync(folder)).filter((file) => file.startsWith(LOCK_FILE))).toStrictEqual([]);
    },
    TEST_LIMIT
  );
});
