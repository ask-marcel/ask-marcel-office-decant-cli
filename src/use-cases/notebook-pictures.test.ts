import { describe, expect, it } from 'bun:test';
import type { LostPicture } from '../domain/notebook-pictures.ts';
import type { Change } from '../domain/change-row.ts';
import { ok } from '../domain/result.ts';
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

const NO_ACCESS: LostPicture = { reason: 'refused', answer: 'permanent: accessDenied', status: 403 };
const NOT_THERE: LostPicture = { reason: 'refused', answer: 'permanent: itemNotFound', status: 404 };
const BUSY: LostPicture = { reason: 'refused', answer: 'throttled: slow down', status: 429 };
const LEFT = '![](https://graph.microsoft.com/v1.0/me/onenote/resources/1-a/$value)';
const CAME = '![](data:image/png;base64,AQID)';

type Turn = {
  readonly now: string;
  readonly lost: ReadonlyArray<LostPicture>;
  readonly edited?: string;
  readonly text?: string;
  readonly since?: string;
  readonly section?: string;
};

const readerOf = (turn: Turn): NotebookReader => {
  const page = { id: 'a', title: 'Kick-off', created: '2026-09-01T09:00:00Z', lastModified: turn.edited ?? '2026-09-01T09:00:00Z', webUrl: '' };
  const reader = createNotebookReaderFake({ sections: { nb: [{ id: 's', name: turn.section ?? 'Meetings', group: '' }] }, pages: { s: [page] } });
  return {
    ...reader,
    pageMarkdown: async (notebook, pageId, report) => {
      for (const picture of turn.lost) report?.(picture);
      return turn.text === undefined ? reader.pageMarkdown(notebook, pageId) : ok(turn.text);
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
      ...(turn.since === undefined ? {} : { since: turn.since }),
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

describe('a page of a notebook whose note has more pictures than the new reading', () => {
  const ONE_LEFT = `A ${CAME} B ${CAME} C ${LEFT}`;
  const ALL_LEFT = `A ${LEFT} B ${LEFT} C ${LEFT}`;

  it('keeps its note, counts the try, and gets the pictures when they come', async () => {
    const { done, notes, rows } = await runs([
      { now: at(10, 10), lost: [REFUSED], text: ONE_LEFT },
      { now: at(10, 11), lost: [BUSY, BUSY, BUSY], text: ALL_LEFT },
      { now: at(10, 12), lost: [], text: `A ${CAME} B ${CAME} C ${CAME}` },
    ]);

    expect(notes[1]).toBe(notes[0] ?? '');
    expect(done[1]?.summary).toMatchObject({ converted: 0, failed: 1 });
    expect(done[1]?.notes.failed).toEqual([{ path: 'Meetings/Kick-off', reason: 'the pictures could not be read: throttled: slow down' }]);
    expect(notes[2]).toContain(`C ${CAME}`);
    expect(failures(done)).toEqual([1, 1, 0]);
    expect(rows).toEqual([['added'], [], []]);
  });

  it('is out of tries after three of them, as any other page', async () => {
    const { done, notes } = await runs([
      { now: at(10, 10), lost: [REFUSED], text: ONE_LEFT },
      ...[11, 12, 13].map((hour) => ({ now: at(10, hour), lost: [BUSY, BUSY, BUSY], text: ALL_LEFT })),
    ]);

    expect(failures(done)).toEqual([1, 1, 1, 0]);
    expect(done[2]?.notes.givenUp).toHaveLength(1);
    expect(notes[3]).toBe(notes[0] ?? '');
  });

  it('gets the new reading when it lacks as many, or fewer', async () => {
    const { notes } = await runs([
      { now: at(10, 10), lost: [REFUSED, REFUSED], text: `A ${LEFT} B ${LEFT}` },
      { now: at(10, 11), lost: [REFUSED, REFUSED], text: `A2 ${LEFT} B ${LEFT}` },
      { now: at(10, 12), lost: [REFUSED], text: `A3 ${CAME} B ${LEFT}` },
    ]);

    expect(notes[1]).toContain('A2 ');
    expect(notes[2]).toContain('A3 ');
  });

  it('gets the new reading when the page was changed', async () => {
    const { notes } = await runs([
      { now: at(10, 10), lost: [REFUSED], text: ONE_LEFT },
      { now: at(10, 11), lost: [REFUSED, REFUSED, REFUSED], text: `New ${ALL_LEFT}`, edited: '2026-09-10T10:30:00Z' },
    ]);

    expect(notes[1]).toContain('New A ');
  });

  it('keeps its note where it is while its section has a new name and a picture is refused', async () => {
    const { done, notes, moves } = await runs([
      { now: at(10, 10), lost: [], text: CAME },
      { now: at(10, 11), lost: [BUSY], text: LEFT, section: 'Reviews' },
    ]);

    expect(notes[1]).toBe(notes[0] ?? '');
    expect(moves).toBe(0);
    expect(failures(done)).toEqual([0, 1]);
  });
});

describe('a page of a notebook with a picture that Microsoft 365 refuses for good', () => {
  it.each([
    ['no access', NO_ACCESS],
    ['no such picture', NOT_THERE],
  ])('is named on three days, and is no failure after that: %s', async (_name, picture) => {
    const { done, notes } = await runs([10, 11, 12, 13, 14].map((day) => ({ now: at(day, 10), lost: [picture] })));

    expect(failures(done)).toEqual([1, 1, 1, 0, 0]);
    expect(converted(done)).toEqual([1, 1, 1, 0, 0]);
    expect(done[2]?.notes.givenUp).toHaveLength(1);
    expect(notes[4]).toContain('Not all pictures');
  });

  it('counts days and not tries', async () => {
    const { done } = await runs([at(10, 10), at(10, 11), at(10, 12), at(10, 13), at(11, 10), at(12, 10), at(13, 10)].map((now) => ({ now, lost: [NO_ACCESS] })));

    expect(failures(done)).toEqual([1, 1, 1, 0, 1, 1, 0]);
  });

  it('counts no day on which a picture was refused in another way, and keeps the days before it', async () => {
    const mixed = [NO_ACCESS, BUSY];
    const lost = [[NO_ACCESS], [NO_ACCESS], mixed, [BUSY], [NO_ACCESS], [NO_ACCESS]];
    const { done } = await runs(lost.map((pictures, nth) => ({ now: at(10 + nth, 10), lost: pictures })));

    expect(failures(done)).toEqual([1, 1, 1, 1, 1, 0]);
  });

  it('is asked for again when the page was changed', async () => {
    const refused = [10, 11, 12, 13].map((day) => ({ now: at(day, 10), lost: [NO_ACCESS] }));
    const edited = '2026-09-13T12:00:00Z';
    const { done } = await runs([...refused, ...[14, 15, 16, 17].map((day) => ({ now: at(day, 10), lost: [NO_ACCESS], edited }))]);

    expect(failures(done)).toEqual([1, 1, 1, 0, 1, 1, 1, 0]);
  });
});

describe('a page of a notebook that is older than the first day of the run', () => {
  it('is asked for while a picture of it is owed, and then no more', async () => {
    const { done, notes } = await runs([
      { now: at(10, 10), lost: [REFUSED], since: '2026-08-15' },
      { now: at(11, 10), lost: [], since: '2026-09-05' },
      { now: at(12, 10), lost: [], since: '2026-09-05' },
    ]);

    expect(converted(done)).toEqual([1, 1, 0]);
    expect(notes[1]).not.toContain('Not all pictures');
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
