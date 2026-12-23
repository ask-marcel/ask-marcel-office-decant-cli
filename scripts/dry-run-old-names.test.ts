import { afterAll, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OLD_LOCK_FILE, OLD_SETTINGS_FILE } from '../src/composition/old-names.ts';

// The program itself on a knowledge base of a version under the old name. A prune makes no call to
// Microsoft 365, so its dry run needs no sign-in.
const MAIN = join(import.meta.dir, '..', 'src', 'main.ts');
const TEST_LIMIT = 60_000;
const SETTINGS = '{ "sinceDays": 14, "timezone": "Europe/Paris" }';
const root = mkdtempSync(join(tmpdir(), 'dry-run-old-names-'));

afterAll(() => rmSync(root, { recursive: true, force: true }));

const knowledgeBase = (name: string, files: Readonly<Record<string, string>>): string => {
  const folder = join(root, name);
  mkdirSync(folder);
  for (const [file, text] of Object.entries(files)) writeFileSync(join(folder, file), text);
  return folder;
};

const prune = (kb: string, ...args: ReadonlyArray<string>): { readonly exitCode: number; readonly output: string } => {
  const ran = Bun.spawnSync([process.execPath, MAIN, 'prune', '--out', kb, '--older-than', ...args], { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' });
  return { exitCode: ran.exitCode, output: ran.stdout.toString() };
};

describe('a dry run on a knowledge base from before the program had its name of today', () => {
  it(
    'writes nothing and is not stopped by the lock of the old version, and the run after it that writes is',
    () => {
      const lock = JSON.stringify({ pid: process.pid, started: '2026-12-02T08:59:00.000Z', command: 'update' });
      const kb = knowledgeBase('held', { [OLD_SETTINGS_FILE]: SETTINGS, [OLD_LOCK_FILE]: lock });

      expect(prune(kb, '30', '--dry-run').exitCode).toBe(0);
      expect(readdirSync(kb).toSorted((a, b) => a.localeCompare(b))).toEqual([OLD_SETTINGS_FILE, OLD_LOCK_FILE]);
      expect([readFileSync(join(kb, OLD_SETTINGS_FILE), 'utf8'), readFileSync(join(kb, OLD_LOCK_FILE), 'utf8')]).toEqual([SETTINGS, lock]);
      expect(prune(kb, '30').exitCode).toBe(4);
    },
    TEST_LIMIT
  );

  it(
    'counts with the settings of the old version, and names their file when they refuse the prune',
    () => {
      const kb = knowledgeBase('narrow', { [OLD_SETTINGS_FILE]: SETTINGS });

      const { exitCode, output } = prune(kb, '7', '--dry-run');

      expect(exitCode).toBe(2);
      expect(output).toContain(`sinceDays 14 in ${kb}/${OLD_SETTINGS_FILE} reaches further back than --older-than 7`);
      expect(readdirSync(kb)).toEqual([OLD_SETTINGS_FILE]);
    },
    TEST_LIMIT
  );
});
