import { afterAll, describe, expect, it } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// A computer that sleeps in the middle of its run: a stopped process stands for it, since its time does not go on either.
const SRC = join(import.meta.dir, '..', 'src');
const root = mkdtempSync(join(tmpdir(), 'lock-sleep-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

// Writes its place into the note, and again when the file `go` is there. `place` stands for the computer.
const SCRIPT = `import { createHoldStore } from ${JSON.stringify(join(SRC, 'use-cases', 'hold-store.ts'))};
import { createLockGuard } from ${JSON.stringify(join(SRC, 'use-cases', 'lock-guard.ts'))};
import { createLockBeat } from ${JSON.stringify(join(SRC, 'infra', 'lock-beat.ts'))};
import { createBunFiles, renamingAfter } from ${JSON.stringify(join(SRC, 'infra', 'files-bun.ts'))};
import { createLockFileAt } from ${JSON.stringify(join(SRC, 'infra', 'lock-file.ts'))};
const [kbRoot, place, moveMs] = process.argv.slice(2);
const mark = { process: 'boot a ' + process.pid, where: place };
const lock = createLockFileAt(kbRoot + '/.sync.lock');
// 1000 times as fast, so the 5 minutes of the real run are short here.
const guard = createLockGuard({ lock, now: () => Date.now() * 1000, stop: (message) => { console.log(message); process.exit(4); }, kbRoot });
const beat = createLockBeat(kbRoot + '/.sync.lock', { moveMs: Number(moveMs), lookMs: 10 });
const hold = createHoldStore({ lock, guard, beat, alive: () => false, start: { own: async () => mark, of: async () => undefined }, pid: process.pid, clock: { nowIso: () => 'now' }, kbRoot });
const files = createBunFiles(process.platform, renamingAfter(guard.beforeWrite));
const done = await hold('update', async () => {
  await files.writeText(kbRoot + '/note.md', place);
  if (place === 'two') return;
  while (!(await Bun.file(kbRoot + '/go').exists())) await Bun.sleep(5);
  await files.writeText(kbRoot + '/note.md', place + ' again');
});
console.log(done.ok ? 'done' : done.error.message);
`;
const script = join(root, 'run.ts');
writeFileSync(script, SCRIPT);

const until = async (isTrue: () => boolean): Promise<void> => {
  for (let tries = 0; tries < 2000 && !isTrue(); tries += 1) await Bun.sleep(10);
};

describe.skipIf(process.platform === 'win32')('a computer that slept in the middle of its run', () => {
  it.each([
    ['before its next write, long before the next move of the time', '600000', true],
    ['at the next move of the time, when it writes nothing', '20', false],
  ])(
    'stops when another run took over, %s, and changes nothing any more',
    async (_, moveMs, isWriting) => {
      const kbRoot = mkdtempSync(join(root, 'kb-'));
      const note = join(kbRoot, 'note.md');
      const run = (place: string, move: string): Bun.Subprocess<'ignore', 'pipe', 'inherit'> =>
        Bun.spawn([process.execPath, script, kbRoot, place, move], { stdin: 'ignore', stdout: 'pipe', stderr: 'inherit' });

      const first = run('one', moveMs);
      await until(() => existsSync(note));
      first.kill('SIGSTOP');
      const second = run('two', '20');
      expect([await second.exited, await new Response(second.stdout).text()]).toEqual([0, 'done\n']);
      if (isWriting) writeFileSync(join(kbRoot, 'go'), '');
      first.kill('SIGCONT');

      expect(await first.exited).toBe(4);
      expect(await new Response(first.stdout).text()).toStartWith(`This run stopped, because another run took over ${kbRoot}`);
      expect(readFileSync(note, 'utf8')).toBe('two');
      expect(existsSync(join(kbRoot, '.sync.lock'))).toBe(false);
    },
    60_000
  );
});
