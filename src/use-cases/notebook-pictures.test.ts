import { describe, expect, it } from 'bun:test';
import type { LostPicture } from '../domain/notebook-pictures.ts';
import type { Change } from '../domain/change-row.ts';
import { depsOf } from '../test-helpers/ask-again-sources.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import { createNotebookReaderFake } from '../test-helpers/notebook-reader-fake.ts';
import { withGivenUpAgain } from './given-up-again.ts';
import type { LastTries } from './last-tries.ts';
import type { NotebookReader } from './ports/notebook-reader.ts';
import { createSyncNotebook } from './sync-notebook.ts';
import type { SourceRun } from './sync-site.ts';

const REFUSED: LostPicture = { reason: 'refused', answer: 'permanent: accessDenied' };
const UNKNOWN: LostPicture = { reason: 'unknown' };
const LARGE: LostPicture = { reason: 'too-large' };
const OTHER: LostPicture = { reason: 'not-a-picture' };
const NOTE = 'kb/OneNote/Notes/Meetings/Kick-off.md';

type Turn = { readonly now: string; readonly lost: ReadonlyArray<LostPicture>; readonly edited?: string };

const readerOf = (turn: Turn): NotebookReader => {
  const page = { id: 'a', title: 'Kick-off', created: '2026-09-01T09:00:00Z', lastModified: turn.edited ?? '2026-09-01T09:00:00Z', webUrl: '' };
  const reader = createNotebookReaderFake({ sections: { nb: [{ id: 's', name: 'Meetings', group: '' }] }, pages: { s: [page] } });
  return {
    ...reader,
    pageMarkdown: async (notebook, pageId, report) => {
      for (const picture of turn.lost) report?.(picture);
      return reader.pageMarkdown(notebook, pageId);
    },
  };
};

// Each run in turn on one disk, with what each one named, the note after it, and every row it gave.
const runs = async (
  turns: ReadonlyArray<Turn>,
  lastTries?: LastTries
): Promise<{ readonly done: ReadonlyArray<SourceRun>; readonly notes: ReadonlyArray<string>; readonly rows: ReadonlyArray<ReadonlyArray<string>>; readonly moves: number }> => {
  const files = createFilesFake();
  const done: SourceRun[] = [];
  const notes: string[] = [];
  const rows: string[][] = [];
  for (const turn of turns) {
    const given: string[] = [];
    const run = await createSyncNotebook({
      ...depsOf({ files, now: turn.now, refused: false, first: false, ...(lastTries === undefined ? {} : { lastTries }) }),
      files: withGivenUpAgain(files),
      reader: readerOf(turn),
    })({
      notebook: { id: 'nb', name: 'Notes', webUrl: '', site: undefined },
      dryRun: false,
      concurrency: 1,
      recordChanges: async (changes) => {
        given.push(...changes.map((change: Pick<Change, 'kind'>) => change.kind));
        return { ok: true, value: undefined };
      },
    });
    if (!run.ok) throw new Error(run.error.message);
    done.push(run.value);
    notes.push(files.written.get(NOTE) ?? '');
    rows.push(given);
  }
  return { done, notes, rows, moves: files.moves.length };
};

const at = (day: number, hour: number): string => `2026-09-${String(day)}T${String(hour)}:00:00Z`;
const failures = (done: ReadonlyArray<SourceRun>): ReadonlyArray<number> => done.map((run) => run.summary.failed);
const converted = (done: ReadonlyArray<SourceRun>): ReadonlyArray<number> => done.map((run) => run.summary.converted);

describe('a page of a notebook, a picture of it refused', () => {
  it('lands with its text, says that a picture is missing, and is named as failed', async () => {
    const { done, notes } = await runs([{ now: at(10, 10), lost: [REFUSED] }]);

    expect(notes[0]).toContain('# Kick-off\n\n_Not all pictures of this page are in this note: 1 could not be read. Open the page in OneNote to see them._\n\ntext of a');
    expect(done[0]?.summary).toMatchObject({ converted: 1, failed: 1 });
    expect(done[0]?.notes.failed).toEqual([{ path: 'Meetings/Kick-off', reason: 'the pictures could not be read: permanent: accessDenied' }]);
  });

  it('is asked for by the next run, and once the picture came, no more', async () => {
    const { done, notes, rows, moves } = await runs([
      { now: at(10, 10), lost: [REFUSED] },
      { now: at(10, 11), lost: [] },
      { now: at(10, 12), lost: [] },
    ]);

    expect(failures(done)).toEqual([1, 0, 0]);
    expect(converted(done)).toEqual([1, 1, 0]);
    expect(notes[1]).not.toContain('Not all pictures');
    expect(rows).toEqual([['added'], [], []]);
    expect(moves).toBe(0);
  });

  it('is asked for one time a day after three tries, gives no news and no copy in the archive, and lands when the picture comes', async () => {
    const refused = [at(10, 10), at(10, 11), at(10, 12), at(10, 13), at(11, 10), at(11, 11)].map((now) => ({ now, lost: [REFUSED] }));
    const { done, notes, rows, moves } = await runs([...refused, { now: at(12, 10), lost: [] }, { now: at(13, 10), lost: [] }]);

    expect(failures(done)).toEqual([1, 1, 1, 0, 1, 0, 0, 0]);
    expect(done[2]?.notes.givenUp).toHaveLength(1);
    expect(done[2]?.notes.failed).toStrictEqual([]);
    expect(notes[5]).toContain('Not all pictures');
    expect(notes[6]).not.toContain('Not all pictures');
    expect(done[7]?.notes.givenUp).toStrictEqual([]);
    expect(converted(done)).toEqual([1, 1, 1, 0, 1, 0, 1, 0]);
    expect(rows.flat()).toEqual(['added']);
    expect(moves).toBe(0);
  });

  it('counts as a busy answer of the one try a day only when Microsoft was busy', async () => {
    const throttled: LostPicture = { reason: 'refused', answer: 'throttled: slow down' };
    const busy: Array<boolean | undefined> = [];
    const lastTries: LastTries = async (work, isBusy) => {
      const answer = await work();
      busy.push(isBusy(answer));
      return answer;
    };
    await runs(
      [[at(10, 10), REFUSED] as const, [at(10, 11), REFUSED] as const, [at(10, 12), REFUSED] as const, [at(11, 10), REFUSED] as const, [at(12, 10), throttled] as const].map(
        ([now, lost]) => ({ now, lost: [lost] })
      ),
      lastTries
    );

    expect(busy).toEqual([false, true]);
  });

  it('is asked for three times and then waits for a change of the page, when nothing says why', async () => {
    const lost = [UNKNOWN];
    const { done, notes } = await runs([
      ...[at(10, 10), at(10, 11), at(10, 12), at(11, 10), at(15, 10)].map((now) => ({ now, lost })),
      { now: at(16, 10), lost: [], edited: '2026-09-15T09:00:00Z' },
    ]);

    expect(failures(done)).toEqual([1, 1, 1, 0, 0, 0]);
    expect(done[0]?.notes.failed?.[0]?.reason).toBe('the pictures could not be read, for a reason that is not known');
    expect(notes[4]).toContain('1 could not be read');
    expect(notes[5]).not.toContain('Not all pictures');
  });
});

describe('a page of a notebook with a picture that is never given', () => {
  it('says so, is no failure, and is not asked for again', async () => {
    const { done, notes } = await runs([
      { now: at(10, 10), lost: [LARGE] },
      { now: at(11, 10), lost: [LARGE] },
    ]);

    expect(notes[0]).toContain('in this note: 1 is larger than 2 MB. Open');
    expect(failures(done)).toEqual([0, 0]);
    expect(converted(done)).toEqual([1, 0]);
  });

  it('counts each kind of loss apart, and is asked for again for the one that was refused', async () => {
    const { done, notes } = await runs([{ now: at(10, 10), lost: [LARGE, OTHER, LARGE, OTHER, REFUSED, UNKNOWN] }]);

    expect(notes[0]).toContain('in this note: 2 could not be read, 2 are larger than 2 MB, 2 are of a kind that is not kept. Open');
    expect(done[0]?.notes.failed?.[0]?.reason).toBe('the pictures could not be read: permanent: accessDenied');
  });

  it('says one of a kind that is not kept', async () => {
    expect((await runs([{ now: at(10, 10), lost: [OTHER] }])).notes[0]).toContain('in this note: 1 is of a kind that is not kept. Open');
  });
});
