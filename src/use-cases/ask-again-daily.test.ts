import { describe, expect, it } from 'bun:test';
import type { Result } from '../domain/result.ts';
import { ASKED_SOURCES } from '../test-helpers/ask-again-sources.ts';
import type { AskedSource } from '../test-helpers/ask-again-sources.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { withGivenUpAgain } from './given-up-again.ts';
import type { StepError } from './ports/step-error.ts';
import type { SourceRun } from './sync-site.ts';

// Each run in turn on one disk: `x` is refused, `o` is not, and each word is one day.
const runs = async (source: AskedSource, days: string): Promise<{ readonly files: FilesFake; readonly done: ReadonlyArray<SourceRun>; readonly landed: () => boolean }> => {
  const files = createFilesFake();
  const done: SourceRun[] = [];
  for (const [at, day] of days.split(' ').entries()) {
    for (const [hour, mark] of [...day].entries()) {
      const run = await source.run({ files, now: `2026-09-${String(10 + at)}T${String(10 + hour)}:00:00Z`, refused: mark === 'x', first: done.length === 0 });
      if (!run.ok) throw new Error(run.error.message);
      done.push(run.value);
    }
  }
  return { files, done, landed: () => [...files.written.keys(), ...files.binary.keys()].some((path) => path.endsWith(source.landed)) };
};

const named = (run: SourceRun | undefined): number => run?.notes.gaveUp?.length ?? 0;

describe('an item given up on after three runs, that nothing changes at the source', () => {
  for (const source of ASKED_SOURCES) {
    it(`${source.name}: is left alone for the rest of the day`, async () => {
      const { landed, done } = await runs(source, 'xxxo');

      expect(landed()).toBe(false);
      expect(done[3]?.summary.failed).toBe(0);
    });

    it(`${source.name}: is asked for on the next day, lands, and is named no more`, async () => {
      const { landed, done } = await runs(source, 'xxx oo');

      expect(landed()).toBe(true);
      expect(done[3]?.summary.failed).toBe(0);
      expect(done[4]?.notes.givenUp).toStrictEqual([]);
    });

    it(`${source.name}: is named one time in the run that gives it up`, async () => {
      const { done } = await runs(source, 'xxx');
      const notes = done[2]?.notes;

      expect(notes?.givenUp ?? []).toHaveLength(1);
      expect(notes?.failed ?? []).toStrictEqual([]);
    });

    it(`${source.name}: is asked for one time a day while it stays refused, and each such run says so`, async () => {
      const { done, landed } = await runs(source, 'xxx xx o');

      expect(done.map((run) => run.summary.failed > 0)).toEqual([true, true, true, true, false, false]);
      expect(done.map((run) => named(run) > 0)).toEqual([false, false, true, true, false, false]);
      expect(landed()).toBe(true);
    });
  }
});

const isJson = (path: string): boolean => path.endsWith('.sync-state.json');

// The disk as version 0.3.0 left it: the ledger keeps no day.
const olderDisk = (files: FilesFake): FilesFake => {
  for (const [path, text] of files.written) if (isJson(path)) files.written.set(path, text.replaceAll(/,\s*"asked": "[^"]*"/g, ''));
  return { ...files, readText: withGivenUpAgain(files).readText };
};

const landedOn = (files: FilesFake, source: AskedSource): boolean => [...files.written.keys(), ...files.binary.keys()].some((path) => path.endsWith(source.landed));

// A file of a thread is left out: version 0.3.0 dropped its entry, so there is nothing to ask from.
const KEPT = ASKED_SOURCES.filter((source) => !source.name.startsWith('a file of'));

const failedIn = (run: Result<SourceRun, StepError>): number | undefined => (run.ok ? run.value.summary.failed : undefined);

describe('an item that version 0.3.0 gave up', () => {
  for (const source of KEPT) {
    it(`${source.name}: is asked for by the first run, and lands`, async () => {
      const files = olderDisk((await runs(source, 'xxx')).files);

      await source.run({ files, now: '2026-09-10T14:00:00Z', refused: false, first: false });

      expect(landedOn(files, source)).toBe(true);
    });

    it(`${source.name}: is asked for one time a day from then on while it stays refused`, async () => {
      const files = olderDisk((await runs(source, 'xxx')).files);
      const turn = { files, now: '2026-09-10T14:00:00Z', refused: true, first: false };

      expect(failedIn(await source.run(turn))).toBe(1);
      expect(failedIn(await source.run({ ...turn, now: '2026-09-10T15:00:00Z' }))).toBe(0);
      expect(failedIn(await source.run({ ...turn, now: '2026-09-11T14:00:00Z' }))).toBe(1);
    });
  }
});

describe('the ledger of a store, read back', () => {
  const readBack = async (text: string, path = 'kb/Mailbox/.sync-state.json'): Promise<string | undefined> => {
    const read = await withGivenUpAgain(createFilesFake({ texts: { [path]: text } })).readText(path);
    return read.ok ? read.value : undefined;
  };

  it('gives a day only to an entry out of tries that has none', async () => {
    const retry = {
      over: { attempts: 3, reason: 'a' },
      dated: { attempts: 4, reason: 'b', asked: '2026-09-10' },
      open: { attempts: 2, reason: 'c' },
      odd: 'x',
      none: null,
      uncounted: { reason: 'd' },
    };

    expect(JSON.parse((await readBack(JSON.stringify({ version: 1, retry }))) ?? '')).toStrictEqual({
      version: 1,
      retry: { ...retry, over: { attempts: 3, reason: 'a', asked: '1970-01-01' } },
    });
  });

  it('is left as it is when it is no state, holds no ledger, or is another file', async () => {
    const over = '{"retry": {"over": {"attempts": 3}}}';

    expect(await readBack('not json')).toBe('not json');
    expect(await readBack('[1]')).toBe('[1]');
    expect(await readBack('null')).toBe('null');
    expect(await readBack('{"retry": [1]}')).toBe('{"retry": [1]}');
    expect(await readBack(over, 'kb/Mailbox/other.json')).toBe(over);
    expect((await withGivenUpAgain(createFilesFake()).readText('kb/Mailbox/.sync-state.json')).ok).toBe(false);
  });
});
