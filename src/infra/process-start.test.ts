import { describe, expect, it } from 'bun:test';
import { mkdtempSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { isOtherProcess } from '../domain/store-lock.ts';
import { askSystem, createProcessStart } from './process-start.ts';

const answering = (text: string | undefined): { readonly asked: string[][]; readonly ask: typeof askSystem } => {
  const asked: string[][] = [];
  return { asked, ask: async (command) => (asked.push([...command]), text) };
};
const NOBODY = 2_147_483_000;
const stepsOf = (ms: number): string => String(Math.round(ms + 11_644_473_600_000) * 10_000);
// `Thu, 24 Dec 2026 01:10:00 GMT` as `ps` prints it.
const psOf = (ms: number): string => new Date(ms).toUTCString().replace(/^(\w+), (\d+) (\w+) (\d+) (\S+) GMT$/, '$1 $3 $2 $5 $4');

describe('the start of a process', () => {
  it('on this computer, this process is the one with its own id', async () => {
    const start = createProcessStart();
    const [own, same] = [await start.own(), await start.of(process.pid)];

    expect(own?.where).toBe(same?.where ?? 'none');
    expect(own?.where).not.toContain(hostname());
    expect(isOtherProcess(own, same)).toBe(false);
    expect(await start.of(NOBODY)).toBeUndefined();
  }, 30_000);

  it('on this computer, a process that started later is not the same one', async () => {
    const child = Bun.spawn([process.execPath, '-e', 'await Bun.sleep(20000)'], { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' });
    const start = createProcessStart();
    const [own, other] = [await start.own(), await start.of(child.pid)];
    child.kill();

    expect(other?.process).toBeString();
    expect(other?.process).not.toBe(own?.process);
  }, 30_000);

  it.skipIf(process.platform !== 'linux')('Linux gives it also for a program with a space and a bracket in its name', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'contoso-start-'));
    const program = join(folder, 'a) b (c');
    symlinkSync(process.execPath, program);
    const child = Bun.spawn([program, '-e', 'await Bun.sleep(20000)'], { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' });
    // The process has the name only after its program is loaded.
    const stat = (): string => readFileSync(`/proc/${child.pid}/stat`, 'utf8');
    for (let waited = 0; waited < 200 && !stat().includes('(a) b (c)'); waited += 1) await Bun.sleep(10);
    const start = await createProcessStart('linux').of(child.pid);
    const named = stat();
    const fields = named.split(') ').at(-1)?.split(' ') ?? [];
    child.kill();
    rmSync(folder, { recursive: true, force: true });

    expect(start?.where.endsWith(` ${readlinkSync('/proc/self/ns/pid')}`)).toBe(true);
    expect(named).toContain('(a) b (c)');
    expect(start?.process.split(' ').at(-1)).toBe(fields[19]);
  });

  it.skipIf(process.platform !== 'linux')('Linux with no id of the computer, as in many containers, takes the start of the computer for its place', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'contoso-machine-'));
    const file = join(folder, 'machine-id');
    const placeWith = async (text?: string): Promise<string | undefined> => {
      if (text !== undefined) writeFileSync(file, text);
      const mark = await createProcessStart('linux', askSystem, file).own();
      return mark?.where;
    };
    const [none, empty, one, two] = [await placeWith(), await placeWith('\n'), await placeWith('a1\n'), await placeWith('b2\n')];
    rmSync(folder, { recursive: true, force: true });

    const boot = readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
    const short = new Bun.CryptoHasher('sha256').update(boot).digest('hex').slice(0, 16);
    expect(none).toBe(`${short} ${readlinkSync('/proc/self/ns/pid')}`);
    expect(empty).toBe(none ?? '');
    expect(new Set([none, one, two]).size).toBe(3);
  });

  it.skipIf(process.platform !== 'linux')('Linux takes the id of the computer from its file, and a mark is one line', async () => {
    const [usual, named] = [await createProcessStart('linux').own(), await createProcessStart('linux', askSystem, '/etc/machine-id').own()];

    expect(usual?.where).toBe(named?.where ?? 'none');
    expect(usual?.process).not.toContain('\n');
  });

  it.skipIf(process.platform !== 'linux')('Linux tells two computers with the same id apart by their names, as after a copy of a virtual machine', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'contoso-names-'));
    const file = join(folder, 'machine-id');
    writeFileSync(file, 'a1\n');
    const placeOf = async (name?: string): Promise<string | undefined> => {
      const mark = await createProcessStart('linux', askSystem, file, name).own();
      return mark?.where;
    };
    const [one, same, two, usual, here] = [await placeOf('one'), await placeOf('one'), await placeOf('two'), await placeOf(), await placeOf(hostname())];
    rmSync(folder, { recursive: true, force: true });

    expect(one).toBe(same ?? 'none');
    expect(one).not.toBe(two);
    expect(usual).toBe(here ?? 'none');
  });

  it('Windows gives it in steps from the year 1601, with the one of this process', async () => {
    const { asked, ask } = answering(`12 133485408000000000\r\n${process.pid} ${stepsOf(performance.timeOrigin)}`);

    expect((await createProcessStart('win32', ask).of(12))?.process).toBe('2024-01-01T00:00:00.000Z');
    const script = `Get-Process -Id 12,${process.pid} -ErrorAction Stop | ForEach-Object { $_.Id.ToString() + ' ' + $_.StartTime.ToFileTimeUtc() }`;
    expect(asked).toStrictEqual([['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', script]]);
  });

  it('macOS gives it as a line of ps, in UTC, also on a computer in another zone', async () => {
    const { asked, ask } = answering(`   12 Tue Dec 23 09:05:07 2025\n${process.pid} ${psOf(performance.timeOrigin)}  `);
    const zone = process.env['TZ'];
    process.env['TZ'] = 'Asia/Tokyo';
    const start = await createProcessStart('darwin', ask).of(12);
    if (zone === undefined) delete process.env['TZ'];
    else process.env['TZ'] = zone;

    expect(start?.process).toBe('2025-12-23T09:05:07.000Z');
    expect(asked).toStrictEqual([['ps', '-o', 'pid=,lstart=', '-p', `12,${process.pid}`]]);
  });

  it('is not known when the same answer is wrong about this process, or gives a start that is still to come', async () => {
    const [old, own] = ['12 Tue Dec 23 09:05:07 2025', performance.timeOrigin];
    const answers = [
      old,
      `${old}\n${process.pid} ${psOf(own + 3_600_000)}`,
      `${old}\n${process.pid} ${psOf(own - 3_600_000)}`,
      `12 ${psOf(own + 3_600_000)}\n${process.pid} ${psOf(own)}`,
    ];

    for (const text of answers) expect(await createProcessStart('darwin', answering(text).ask).of(12)).toBeUndefined();
  });

  it('is not known when the system gives no answer, or one that is no time', async () => {
    const own = { win32: stepsOf(performance.timeOrigin), darwin: psOf(performance.timeOrigin) };
    for (const [platform, start] of Object.entries(own))
      for (const text of [undefined, '', 'access denied', `12 soon\n${process.pid} ${start}`, `12\n${process.pid} ${start}`])
        expect(await createProcessStart(platform, answering(text).ask).of(12)).toBeUndefined();
  });

  it('on Windows and macOS, a run knows its own start and asks no program for it', async () => {
    for (const platform of ['win32', 'darwin']) {
      const { asked, ask } = answering('1');

      expect((await createProcessStart(platform, ask).own())?.process).toBe(new Date(performance.timeOrigin).toISOString());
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
