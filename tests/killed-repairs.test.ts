import { describe, expect, it } from 'bun:test';
import { NO_ACCESS_REASON } from '../src/domain/report.ts';
import { mergeCursor } from '../src/domain/state-cursor.ts';
import { compareText } from '../src/domain/utilities/compare-text.ts';
import { runCutCopy } from '../src/test-helpers/cut-copy-world.ts';
import { createFilesFake } from '../src/test-helpers/files-fake.ts';
import type { FilesFake } from '../src/test-helpers/files-fake.ts';
import { copyOf, killedAfter } from '../src/test-helpers/killed-files.ts';
import type { Files } from '../src/use-cases/ports/files.ts';
import type { RunSyncInput } from '../src/use-cases/run-sync.ts';

const DIRECTORIES = {
  kb: ['Mailbox', 'Group inboxes', 'Chats', 'SharePoint sites', 'Teams', 'Calendar'],
  'kb/Group inboxes': ['Leads'],
  'kb/SharePoint sites': ['Papers'],
  'kb/Teams': ['Crew'],
};
const FIRST_COPY = ['2026-09-09T10:00:00Z', '2026-09-09T11:00:00Z', '2026-09-09T12:00:00Z'];
const UPDATE = '2026-09-10T10:00:00Z';
const NEXT_DAY = '2026-09-11T10:00:00Z';

const STATE = '.sync-state.json';
const CURSOR = '.sync-cursor.json';

// The marks that this version keeps and version 0.3.0 did not.
const NEW_MARKS = new Set([
  'cutAsked',
  'carriedMended',
  'picturesBrought',
  'picturesOwed',
  'wholeLists',
  'unlisted',
  'lacking',
  'form',
  'marks',
  'lostMail',
  'lostMailSearched',
  'place',
  'searched',
  'searchRefused',
  'asked',
]);

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> => typeof value === 'object' && value !== null && !Array.isArray(value);

// The text file that a saved mail carried: version 0.3.0 lost it without a word.
const isLostText = (path: unknown): boolean => typeof path === 'string' && /\/Plan\.txt(?:\.md)?$/.test(path);

// The state as version 0.3.0 kept it, the cursor in it. It left a PDF without a note and forgot it, forgot each
// attachment it did not get, and counted a chat or a post out after three runs.
const as030Kept = (text: string, cursor: string, isMail: boolean): string => {
  const state: unknown = JSON.parse(text, (key, value: unknown) => {
    if (NEW_MARKS.has(key)) return undefined;
    if (key === 'retry' && isMail) return {};
    if (key === 'attempts') return 3;
    if (Array.isArray(value)) return value.filter((entry) => !isLostText(entry));
    return isRecord(value) && value['path'] === 'Scan.pdf' ? { ...value, outputs: [] } : value;
  });
  const saved: unknown = JSON.parse(cursor);
  return JSON.stringify(mergeCursor(state, isRecord(saved) ? saved['cursor'] : undefined));
};

// The files that version 0.3.0 did not write, or lost.
const NOT_BY_030 = /(?:\/\.sync-cursor\.json|\/\.refused-links\.json|\/Documents\/Scan\.pdf\.md|\/Plan\.txt(?:\.md)?)$/;

const leftBy030 = async (ask: Partial<RunSyncInput>): Promise<FilesFake> => {
  const made = createFilesFake({ directories: DIRECTORIES });
  for (const [at, now] of FIRST_COPY.entries()) await runCutCopy({ files: made, now, by030: true, ask: at === 0 ? { ...ask, command: 'sync' } : {} });
  const files = copyOf(made, { directories: DIRECTORIES });
  for (const [path, text] of made.written) {
    const cursor = made.written.get(`${path.slice(0, -STATE.length)}${CURSOR}`) ?? '{}';
    if (path.endsWith(STATE)) files.written.set(path, as030Kept(text, cursor, /Mailbox|Group inboxes/.test(path)));
    if (path.endsWith('_linked/Shut.docx.md')) files.written.set(path, text.replace('permanent: accessDenied', NO_ACCESS_REASON));
    if (NOT_BY_030.test(path)) files.written.delete(path);
  }
  for (const path of made.binary.keys()) if (NOT_BY_030.test(path)) files.binary.delete(path);
  return files;
};

// A disk that takes long to save a state: the saves after the first one are held back, and a kill loses them.
const slowToSave = (files: Files): Files => ({
  ...files,
  writeText: async (path, text) => {
    if (path.endsWith(STATE)) Bun.sleepSync(6);
    return files.writeText(path, text);
  },
});

// The run after the kill is on the next day. A report tells of one run only, and a cursor that a kill lost is read
// anew by the run after the next. A run that is killed before it saved the record of its texts leaves a copy more of each note
// that it wrote then, so the archive is looked at by itself.
const isCompared = (path: string): boolean => !/\/_runs\/|\/_archive\/|_sync-report\.md$|\/\.sync-cursor\.json$|\/\.note-texts\.json$/.test(path);
const onOneDay = (text: string): string => text.replaceAll('2026-09-11', '2026-09-10');

const sorted = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(sorted);
  if (!isRecord(value)) return value;
  return Object.fromEntries(
    Object.entries(value)
      .toSorted(([one], [other]) => compareText(one, other))
      .map(([key, inner]) => [key, sorted(inner)])
  );
};

const holds = (files: FilesFake): Readonly<Record<string, unknown>> =>
  Object.fromEntries([
    ...[...files.written].filter(([path]) => isCompared(path)).map(([path, text]) => [onOneDay(path), path.endsWith(STATE) ? sorted(JSON.parse(onOneDay(text))) : onOneDay(text)]),
    ...[...files.binary].map(([path, held]) => [onOneDay(path), [...held]]),
  ]);

const ARCHIVE = /^kb\/_archive\/[^/]+\//;

type Copy = { readonly place: string; readonly text: string };

const copiesIn = (files: FilesFake): ReadonlyArray<Copy> =>
  [...files.written].filter(([path]) => path.includes('/_archive/')).map(([path, text]) => ({ place: path.replace(ARCHIVE, 'kb/'), text: onOneDay(text) }));

const hasCopy = (copies: ReadonlyArray<Copy>, { place, text }: Copy): boolean => copies.some((copy) => copy.place === place && copy.text === text);

// Each copy of the run that was not killed is there. Of a note there is at most one copy more, with a text that this same note had.
const wrongCopies = (files: FilesFake, whole: FilesFake, had: ReadonlyArray<readonly [string, string]>): ReadonlyArray<string> => {
  const [copies, right] = [copiesIn(files), copiesIn(whole)];
  const texts = had.map(([place, text]): Copy => ({ place, text: onOneDay(text) }));
  const isOften = (place: string): boolean => copies.filter((copy) => copy.place === place).length > right.filter((copy) => copy.place === place).length + 1;
  return [
    ...right.filter((copy) => !hasCopy(copies, copy)).map(({ place }) => `no copy of ${place}`),
    ...copies.filter((copy) => !hasCopy(right, copy) && !(copy.place.endsWith('.md') && hasCopy(texts, copy))).map(({ place }) => `a copy that ${place} never was`),
    ...[...new Set(copies.map(({ place }) => place))].filter((place) => isOften(place)).map((place) => `too many copies of ${place}`),
  ];
};

const differing = (files: FilesFake, whole: FilesFake): ReadonlyArray<string> => {
  const [one, other] = [holds(files), holds(whole)];
  return [...new Set([...Object.keys(one), ...Object.keys(other)])].filter((path) => !Bun.deepEquals(one[path], other[path]));
};

// What the first update brings that the copy did not hold, by the end of its path.
const FILES = ['Seats.csv', 'Plan.txt', 'Scan.pdf.media/image-01.png', 'Lost.docx'];
const SOURCES: ReadonlyArray<readonly [string, Partial<RunSyncInput>, ReadonlyArray<string>]> = [
  ['a library', { siteId: 's1', driveIds: ['d1'] }, [...FILES, 'Scan.pdf.md']],
  ['the mailbox', { mailbox: true }, [...FILES, 'Shut.docx', 'offsite-m2.md']],
  ['a group', { groupId: 'g1' }, [...FILES, 'Shut.docx']],
  ['the chats', { chats: true }, [...FILES, 'Shut.docx', 'Chat h2/2026-09-08.md']],
  ['a team', { teamId: 't1' }, ['Post p2.md']],
  ['the calendar', { calendar: true }, ['Meeting e1.attachments/Seats.csv', 'Meeting e2.attachments/Plan.docx.md']],
];
const DISKS: ReadonlyArray<readonly [string, (files: Files) => Files]> = [
  ['a quick disk', (files) => files],
  ['a disk that is slow to save a state', slowToSave],
];

const update = async (files: Files, now: string): Promise<void> => runCutCopy({ files, now, by030: false, ask: {} });

describe.each(SOURCES)('the first update of %s that version 0.3.0 copied', (_, ask, brings) => {
  it.each(DISKS)(
    'leaves the copy as a run that was not killed, when a kill after any write to %s is followed by one run',
    async (_disk, on) => {
      const start = await leftBy030(ask);
      const whole = copyOf(start, { directories: DIRECTORIES });
      const counting = killedAfter(whole, Infinity);
      await update(on(counting.files), UPDATE);
      const first = copyOf(whole);
      await update(whole, NEXT_DAY);
      const held = new Set(Object.keys(holds(start)));
      const came = Object.keys(holds(whole)).filter((path) => !held.has(path));
      expect(brings.filter((end) => !came.some((path) => path.endsWith(`/${end}`)))).toStrictEqual([]);
      expect(differing(first, whole)).toStrictEqual([]);
      expect(copiesIn(first)).toEqual(copiesIn(whole));

      const left: string[] = [];
      for (let last = 1; last < counting.writes(); last += 1) {
        const files = copyOf(start, { directories: DIRECTORIES });
        await update(on(killedAfter(files, last).files), UPDATE).catch(() => undefined);
        const atKill = [...files.written];
        await update(files, NEXT_DAY);
        const had = [...start.written, ...first.written, ...atKill];
        left.push(...[...differing(files, whole), ...wrongCopies(files, whole, had)].map((one) => `killed after write ${last}: ${one}`));
      }
      expect(left).toStrictEqual([]);
    },
    60_000
  );
});
