import { describe, expect, it } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isOtherProcess } from '../domain/store-lock.ts';
import { askSystem, createProcessStart } from './process-start.ts';

const answering = (text: string | undefined): { readonly asked: string[][]; readonly ask: typeof askSystem } => {
  const asked: string[][] = [];
  return { asked, ask: async (command) => (asked.push([...command]), text) };
};
const NOBODY = 2_147_483_000;

describe('the start of a process', () => {
  it('on this computer, this process is the one with its own id', async () => {
    const start = createProcessStart();
    const [own, same] = [await start.own(), await start.of(process.pid)];

    expect(own).toBeString();
    expect(same).toBeString();
    expect(isOtherProcess(own, same)).toBe(false);
    expect(await start.of(NOBODY)).toBeUndefined();
  }, 30_000);

  it('on this computer, a process that started later is not the same one', async () => {
    const child = Bun.spawn([process.execPath, '-e', 'await Bun.sleep(20000)'], { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' });
    const start = createProcessStart();
    const [own, other] = [await start.own(), await start.of(child.pid)];
    child.kill();

    expect(other).toBeString();
    expect(other).not.toBe(own);
  }, 30_000);

  it.skipIf(process.platform !== 'linux')('Linux gives it also for a program with a space and a bracket in its name', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'contoso-start-'));
    const program = join(folder, 'a) b (c');
    symlinkSync('/bin/sleep', program);
    const child = Bun.spawn([program, '20'], { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' });
    // The process has the name only after its program is loaded.
    const stat = (): string => readFileSync(`/proc/${child.pid}/stat`, 'utf8');
    for (let waited = 0; waited < 200 && !stat().includes('(a) b (c)'); waited += 1) await Bun.sleep(10);
    const start = await createProcessStart('linux').of(child.pid);
    const named = stat();
    const fields = named.split(') ').at(-1)?.split(' ') ?? [];
    child.kill();
    rmSync(folder, { recursive: true, force: true });

    expect(named).toContain('(a) b (c)');
    expect(start?.split(' ').at(-1)).toBe(fields[19]);
  });

  it('Windows gives it in steps from the year 1601', async () => {
    const { asked, ask } = answering('133485408000000000');

    expect(await createProcessStart('win32', ask).of(12)).toBe('2024-01-01T00:00:00.000Z');
    expect(asked).toStrictEqual([['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', '(Get-Process -Id 12 -ErrorAction Stop).StartTime.ToFileTimeUtc()']]);
  });

  it('macOS gives it as a line of ps, in UTC, also on a computer in another zone', async () => {
    const { asked, ask } = answering('Wed Dec 23 09:05:07 2026');
    const zone = process.env['TZ'];
    process.env['TZ'] = 'Asia/Tokyo';
    const start = await createProcessStart('darwin', ask).of(12);
    if (zone === undefined) delete process.env['TZ'];
    else process.env['TZ'] = zone;

    expect(start).toBe('2026-12-23T09:05:07.000Z');
    expect(asked).toStrictEqual([['ps', '-o', 'lstart=', '-p', '12']]);
  });

  it('is not known when the system gives no answer, or one that is no time', async () => {
    for (const platform of ['win32', 'darwin'])
      for (const text of [undefined, '', 'access denied']) expect(await createProcessStart(platform, answering(text).ask).of(12)).toBeUndefined();
  });

  it('on Windows and macOS, a run knows its own start and asks no program for it', async () => {
    for (const platform of ['win32', 'darwin']) {
      const { asked, ask } = answering('1');

      expect(await createProcessStart(platform, ask).own()).toBe(new Date(performance.timeOrigin).toISOString());
      expect(asked).toStrictEqual([]);
    }
  });
});

describe('a question to a program of the system', () => {
  it('gives what the program prints, in the zone UTC and in English', async () => {
    expect(await askSystem([process.execPath, '-e', 'console.log(process.env.TZ, process.env.LC_ALL)'])).toBe('UTC C');
  });

  it('has no answer when the program fails or is not there', async () => {
    expect(await askSystem([process.execPath, '-e', 'console.log(1); process.exit(3)'])).toBeUndefined();
    expect(await askSystem(['no-such-program-here'])).toBeUndefined();
  });
});
