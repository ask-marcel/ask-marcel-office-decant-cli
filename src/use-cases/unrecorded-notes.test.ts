import { describe, expect, it } from 'bun:test';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import type { Files } from './ports/files.ts';
import { createRepairs } from './repairs.ts';
import { withKbRoot } from './rooted-files.ts';
import { withSteadyWrites } from './steady-files.ts';
import { createUnrecordedNotes } from './unrecorded-notes.ts';

const STATE = 'kb/Mailbox/.sync-state.json';
const NOTE = 'kb/Mailbox/threads/t1/_attachments/Mail/Costs.csv.md';
const OLD = '# Costs\n\n1\n\nAsk Ben\n';
const COPY = `kb/_archive/2026-12-25/${NOTE.slice('kb/'.length)}`;

const over = (disk: Files): Files =>
  withSteadyWrites(disk, {
    clock: createClockFake('2026-12-25T10:00:00Z'),
    kbRoot: 'kb',
    repairs: createRepairs(),
    unrecorded: createUnrecordedNotes(withKbRoot(disk, 'kb'), 'kb'),
  });

const copyAfter = async (record: string | undefined, note = NOTE, before: (files: Files) => Promise<unknown> = async () => undefined): Promise<string | undefined> => {
  const disk = createFilesFake({ texts: { [note]: OLD, ...(record === undefined ? {} : { [STATE]: record }) } });
  const files = over(disk);
  await before(files);
  await files.writeText(note, '# Costs\n\n2\n');
  expect(disk.written.get(note)).toStartWith('# Costs\n\n2\n');
  return disk.written.get(`kb/_archive/2026-12-25/${note.slice('kb/'.length)}`);
};

describe('a note on the disk that a run writes over', () => {
  it.each([
    ['another note', '{ "files": ["kb/Mailbox/threads/t1/_attachments/Mail/Other.md"] }'],
    ['a note whose name ends in the same way', '{ "files": ["kb/Mailbox/old-threads/t1/_attachments/Mail/Costs.csv.md"] }'],
    ['a note whose name starts in the same way', `{ "files": ["${NOTE}.bak"] }`],
    ['nothing', '{}'],
  ])('is copied first when the record of its source names %s', async (_, record) => {
    expect(await copyAfter(record)).toBe(OLD);
  });

  it('is copied first when its source has no record yet', async () => {
    expect(await copyAfter(undefined)).toBe(OLD);
  });

  it.each([
    ['by its whole path', `{ "files": ["${NOTE}"] }`],
    ['by its path in the source', '{ "file": "threads/t1/_attachments/Mail/Costs.csv.md" }'],
    ['by its path in a knowledge base that moved since', JSON.stringify({ $kbRoot: 'D:/old', files: [`D:/old/${NOTE.slice('kb/'.length)}`] })],
  ])('is written over with no copy when the record names it %s', async (_, record) => {
    expect(await copyAfter(record)).toBeUndefined();
  });

  it.each([
    ['with a quote in its name', 'kb/Mailbox/threads/t1/A "B".md', 'kb/Mailbox/threads/t1/A "B".md'],
    ['with other capitals', 'kb/Mailbox/threads/t1/BUDGET.md', 'kb/Mailbox/Threads/t1/Budget.md'],
    ['in the other Unicode form', 'kb/Mailbox/threads/t1/Caf\u00E9.md', 'kb/Mailbox/threads/t1/Cafe\u0301.md'],
  ])('is found in the record also %s', async (_, note, named) => {
    expect(await copyAfter(JSON.stringify({ files: ['kb/Mailbox/threads/t2/a.md', named] }), note)).toBeUndefined();
  });

  it('is found in what a damaged record still holds, and is copied when nothing of it is left', async () => {
    expect(await copyAfter(`{ "files": ["${NOTE}", "kb/Mail`)).toBeUndefined();
    expect(await copyAfter(`{ "files": ["${NOTE.slice(0, -4)}`)).toBe(OLD);
    expect(await copyAfter(`{ "files": ["\\x${NOTE}"] }`)).toBe(OLD);
  });

  it('stays as it is when the disk does not take the copy, and the write is refused', async () => {
    const disk = createFilesFake({ texts: { [STATE]: '{}', [NOTE]: OLD }, failWritesMatching: '_archive' });

    expect(await over(disk).writeText(NOTE, 'new')).toMatchObject({ ok: false, error: { kind: 'write-failed' } });
    expect(disk.written.get(NOTE)).toBe(OLD);
  });

  it('has no copy when the run made it or moved it there, or saved a record with it before', async () => {
    expect(await copyAfter('{}', NOTE, async (files) => files.writeText(STATE, JSON.stringify([NOTE])))).toBeUndefined();
    const other = 'kb/Mailbox/other.md';
    const disk = createFilesFake({ texts: { [STATE]: '{}', [other]: OLD } });
    const files = over(disk);
    await files.writeText(NOTE, 'one');
    await files.writeText(NOTE, 'two');
    await files.move(other, 'kb/Mailbox/moved.md');
    await files.writeText('kb/Mailbox/moved.md', 'three');

    expect([...disk.written.keys()].filter((path) => path.includes('/_archive/'))).toStrictEqual([]);
  });

  it.each([
    ['the write', async (files: Files) => files.writeText(NOTE, 'one')],
    ['the move', async (files: Files) => files.move('kb/Mailbox/x.md', NOTE)],
  ])('is not one that this run made when the disk refused %s of it', async (_, refused) => {
    let isFull = true;
    const disk = createFilesFake({ texts: { [STATE]: '{}' } });
    const full = { ok: false, error: { kind: 'write-failed', path: NOTE, message: 'full' } } as const;
    const files = over({ ...disk, writeText: async (path, text) => (isFull ? full : disk.writeText(path, text)), move: async () => full });
    expect(await refused(files)).toEqual(full);
    isFull = false;
    disk.written.set(NOTE, OLD);
    await files.writeText(NOTE, 'two');

    expect(disk.written.get(COPY)).toBe(OLD);
  });

  it('is copied first when the disk does not give the record at that moment', async () => {
    const disk = createFilesFake({ texts: { [STATE]: JSON.stringify([NOTE]), [NOTE]: OLD } });
    const readText: FilesFake['readText'] = async (path) => (path === STATE ? { ok: false, error: { kind: 'read-failed', path, message: 'held open' } } : disk.readText(path));
    await over({ ...disk, readText }).writeText(NOTE, 'new');

    expect(disk.written.get(COPY)).toBe(OLD);
  });

  it('asks the disk for the record of a source one time, and again after another source', async () => {
    const reads: string[] = [];
    const [other, note] = ['kb/Chats/.sync-state.json', 'kb/Chats/a.md'];
    const disk = createFilesFake({ texts: { [STATE]: JSON.stringify([NOTE, 'b.md']), [other]: JSON.stringify([note]) } });
    const readText: FilesFake['readText'] = async (path) => {
      reads.push(path);
      return disk.readText(path);
    };
    const { isUnrecorded } = createUnrecordedNotes({ readText }, 'kb');

    expect([await isUnrecorded('kb/Mailbox/b.md'), await isUnrecorded('kb/Mailbox/threads/c.md'), await isUnrecorded(note), await isUnrecorded('kb/Mailbox/b.md')]).toEqual([
      false,
      true,
      false,
      false,
    ]);
    expect(reads).toEqual([STATE, other, STATE]);
  });

  it('is looked for in the record of its own source, also when the folder of another one begins with the same name', async () => {
    const texts = { 'kb/Planner/Move/.sync-state.json': '["kb/Planner/Move/a.md"]', 'kb/Planner/Move-2/.sync-state.json': '["kb/Planner/Move-2/b.md"]' };
    const { isUnrecorded } = createUnrecordedNotes(createFilesFake({ texts }), 'kb');

    expect([await isUnrecorded('kb/Planner/Move/a.md'), await isUnrecorded('kb/Planner/Move-2/b.md')]).toEqual([false, false]);
  });

  it.each([
    ['a section, and one of that name in a group of sections', 'OneNote/Work', 'Notes/Ideas.md', 'Team/Notes/Ideas.md'],
    ['a library, and a folder of that name in it', 'SharePoint sites/Papers', 'Docs/Plan.pdf.md', 'Docs/Old/Docs/Plan.pdf.md'],
    ['a channel, and a folder of that name in it', 'Teams/Leads', 'General/2026-09-08/Yes.md', 'General/Files/General/2026-09-08/Yes.md'],
  ])('is not taken for another one whose path has the same end: %s', async (_, source, note, deeper) => {
    const unrecorded = async (named: string, root = source): Promise<boolean> => {
      const texts = { [`kb/${source}/.sync-state.json`]: JSON.stringify({ files: [`kb/${root}/${named}`] }) };
      return createUnrecordedNotes(createFilesFake({ texts }), 'kb').isUnrecorded(`kb/${source}/${note}`);
    };

    expect([await unrecorded(deeper), await unrecorded(note), await unrecorded(note, `${source} before`)]).toEqual([true, false, false]);
    expect([await unrecorded(note, 'Planner/Other'), await unrecorded(`${note}.md`)]).toEqual([true, true]);
  });

  it('is not named by a path in a library, or in another folder, that only looks like its place', async () => {
    const texts = { 'kb/SharePoint sites/Papers/.sync-state.json': '{ "path": "Docs/Plan.md", "from": "ab/SharePoint sites/Papers/Docs/Plan.md" }' };

    expect(await createUnrecordedNotes(createFilesFake({ texts }), 'kb').isUnrecorded('kb/SharePoint sites/Papers/Docs/Plan.md')).toBe(true);
  });

  it('is no page that the tool draws, no page beside the sources, and no other file', async () => {
    const { isUnrecorded } = createUnrecordedNotes(createFilesFake(), 'kb');
    const drawn = ['Mailbox/_index.md', 'SharePoint sites/A/_members.md', 'Planner/A/_board.md', 'People/_org-chart.md', 'Mailbox/_sync-report.md'];
    const others = [...drawn, 'README.md', 'Mailbox/_attachments/a.csv'];

    expect(await Promise.all(others.map(async (path) => isUnrecorded(`kb/${path}`)))).toEqual(others.map(() => false));
    expect(await isUnrecorded('kb/Mailbox/my_index.md')).toBe(true);
    expect(await isUnrecorded('kb/Mailbox/_index.md.md')).toBe(true);
  });
});
