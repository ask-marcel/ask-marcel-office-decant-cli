import { describe, expect, it } from 'bun:test';
import { createCalendarReaderFake } from '../test-helpers/calendar-reader-fake.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { SafeText } from '../domain/repair-mark.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import { ok } from '../domain/result.ts';
import { createBringPictures } from './bring-pictures.ts';
import { createMendSources } from './mend-sources.ts';
import { createSyncCalendar } from './sync-calendar.ts';

const QUOTED = '[Quoted reply chain removed — pass --keep-quoted true to include it]';
const CUT = `---\nattachment_of: t\n---\n\n# a\n\nYes.\n\n${QUOTED}\n`;
const LOST = '---\nattachment_of: t\n---\n\n# Prices.csv\n\nCarried by Ana on 2026-09-08. throttled: busy\n';
const DAY = '2026-09-08T09:00:00Z';

const names = (): {
  readonly named: string[];
  readonly safe: SafeText[];
  readonly repairs: {
    readonly name: (paths: ReadonlyArray<string>, reasons?: ReadonlyArray<string>, texts?: ReadonlyArray<SafeText>) => void;
    readonly doubt: () => void;
    readonly isNamed: () => boolean;
    readonly safeText: () => undefined;
  };
} => {
  const named: string[] = [];
  const safe: SafeText[] = [];
  return {
    named,
    safe,
    repairs: {
      name: (paths, _, texts = []) => {
        named.push(...paths);
        safe.push(...texts);
      },
      doubt: () => undefined,
      isNamed: () => false,
      safeText: () => undefined,
    },
  };
};

const stateOf = (files: FilesFake, path: string): Record<string, never> => JSON.parse(files.written.get(path) ?? '');

const mended = async (kind: 'mailbox' | 'group' | 'chats', files: FilesFake, path: string): Promise<ReadonlyArray<string>> => {
  const { named, repairs } = names();
  const reader = { localMarkdown: async () => ok(''), localArchive: async () => ok([]) };
  await createMendSources({ files, reader, repairs, logger: createLoggerFake(), kbRoot: 'kb' })[kind](path);
  return named;
};

const brought = async (kind: 'mailbox' | 'group', files: FilesFake, path: string): Promise<ReadonlyArray<string>> => {
  const { named, repairs } = names();
  const deps = { sizeOf: async () => 1, localImages: async () => ok([]), localMarkdown: async () => ok('') };
  await createBringPictures({ files, repairs, logger: createLoggerFake(), progress: createProgressFake(), kbRoot: 'kb', ...deps })[kind](path);
  return named;
};

const SOURCES = [
  { kind: 'mailbox', root: 'kb/Mailbox', head: { version: 2, source: { kind: 'mailbox', id: 'me', name: 'Mailbox' } } },
  { kind: 'group', root: 'kb/Group inboxes/Leads', head: { version: 1, source: { kind: 'group', id: 'g1', name: 'Leads' } } },
] as const;

describe('the notes that a repair names in a mailbox and in a group inbox', () => {
  for (const { kind, root, head } of SOURCES) {
    const at = `${root}/.sync-state.json`;
    const thread = (name: string, over: object = {}): Record<string, unknown> => ({
      ...{ folder: name, conversationIds: [name], file: `threads/${name}/note.md`, messageIds: [name], lastMessage: DAY, inlineImages: [], form: 1 },
      ...{ attachments: [`${root}/threads/${name}/_attachments/a.md`], files: [`${root}/threads/${name}/_attachments/a.md`] },
      ...over,
    });
    const whole = (name: string): ReadonlyArray<string> => [`${root}/threads/${name}/note.md`, `${root}/threads/${name}/_attachments/a.md`];
    const holding = (threads: Record<string, unknown>, cards: Record<string, string>, more: object = {}): FilesFake =>
      createFilesFake({
        texts: {
          [at]: JSON.stringify({ ...head, threads, attachments: {}, linked: {}, ...more }),
          ...Object.fromEntries(Object.entries(cards).map(([name, card]) => [`${root}/threads/${name}/_attachments/a.md`, card])),
        },
      });

    it(`are all of a thread of an older form, of one with a cut card and of one that still waits: ${kind}`, async () => {
      const retry = { busy: { attempts: 1, reason: 'busy' }, waits: { attempts: 3, reason: 'busy' } };
      const threads = { old: thread('old', { form: undefined }), cut: thread('cut'), waits: thread('waits', { again: true }), good: thread('good'), busy: thread('busy') };
      const files = holding(threads, { cut: CUT, busy: 'Yes.', good: 'Yes.' }, { retry });

      const named = await mended(kind, files, at);

      expect(new Set(named)).toEqual(new Set([...whole('old'), ...whole('cut'), ...whole('waits')]));
    });

    it(`are only the cut cards, with what they carried, of a thread that was written since and that failed: ${kind}`, async () => {
      const inside = `${root}/threads/later/_attachments/a/b.csv.md`;
      const zip = `${root}/threads/later/_attachments/a.zip.md`;
      const threads = { later: thread('later', { files: [zip, inside] }), done: thread('done') };
      const retry = { later: { attempts: 1, reason: 'busy' } };
      const files = holding(threads, { done: CUT }, { retry, cutAsked: true, carriedMended: true });
      files.written.set(zip, CUT);

      expect(await mended(kind, files, at)).toEqual([zip, inside]);
    });

    it(`are all of a thread whose file version 0.3.0 gave up, also after a run that did not write it: ${kind}`, async () => {
      const card = `${root}/threads/lost/_attachments/Prices.csv.md`;
      const files = holding({ lost: thread('lost', { files: [card], attachments: [] }), good: thread('good') }, { good: 'Yes.' });
      files.written.set(card, LOST);

      expect(await brought(kind, files, at)).toEqual([`${root}/threads/lost/note.md`, card]);
      expect(stateOf(files, at)).toMatchObject({ threads: { lost: { again: true } } });
      expect(JSON.stringify(stateOf(files, at)).split('"again"')).toHaveLength(2);
      expect(await mended(kind, files, at)).toEqual([`${root}/threads/lost/note.md`, card]);
    });
  }
});

describe('the notes that a repair names in the chats', () => {
  it('are the files of each day that waits for one, with the note of the day', async () => {
    const [root, at] = ['kb/Chats', 'kb/Chats/.sync-state.json'];
    const card = (name: string): string => `${root}/${name}/2026-09-08/_linked/a.md`;
    const chat = (name: string, hash: string): unknown => ({
      ...{ name, folder: name, kind: 'group', lastMessageAt: DAY },
      days: { '2026-09-08': { file: `${root}/${name}/2026-09-08.md`, hash, messages: 1, held: [card(name)] } },
    });
    const chats = { lost: chat('lost', ''), cut: chat('cut', 'h'), busy: chat('busy', ''), good: chat('good', 'h'), other: chat('other', 'h') };
    const entry = (attempts: number): unknown => ({ attempts, version: DAY, name: 'a', reason: 'busy' });
    const state = {
      version: 1,
      source: { kind: 'chats', id: 'chats', name: 'Chats' },
      follow: 'all',
      zone: 'UTC',
      chats,
      retry: { lost: entry(3), busy: entry(1), other: entry(3) },
    };
    const texts = { [at]: JSON.stringify(state), [card('lost')]: LOST, [card('cut')]: CUT, [card('busy')]: LOST, [card('good')]: 'Yes.', [card('other')]: 'Yes.' };
    const files = createFilesFake({ texts });

    for (let run = 1; run <= 2; run += 1) expect(await mended('chats', files, at)).toEqual([`${root}/lost/2026-09-08.md`, card('lost'), `${root}/cut/2026-09-08.md`, card('cut')]);
    const now = JSON.parse(files.written.get(at) ?? '');
    now.chats.cut.days['2026-09-08'].again = undefined;
    now.chats.lost.days['2026-09-08'].again = undefined;
    files.written.set(at, JSON.stringify(now));

    expect(await mended('chats', files, at)).toEqual([card('cut')]);
  });
});

describe('the notes that a repair names in the calendar', () => {
  const root = 'kb/Calendar/2026-09-12';
  const card = (name: string): string => `${root}/${name}.attachments/a.md`;
  const event = (name: string, over: object = {}): unknown => ({
    file: `${root}/${name}.md`,
    lastModified: DAY,
    subject: name,
    outputs: [`${root}/${name}.md`, card(name)],
    ...over,
  });
  const SAFE = { note: card('waits'), text: 'h1' };
  const entry = (attempts: number, asked?: string): unknown => ({ attempts, version: DAY, name: 'a', reason: 'busy', asked });

  it('are all of an event with a cut card or with a file that 0.3.0 gave up, and the cut cards alone of one written since', async () => {
    const at = 'kb/Calendar/.sync-state.json';
    const events = {
      cut: event('cut'),
      lost: event('lost', { owed: true }),
      waits: event('waits', { owed: true, again: [SAFE] }),
      busy: event('busy', { owed: true }),
      good: event('good'),
      gone: event('gone'),
    };
    const state = { version: 1, source: { kind: 'calendar', id: 'calendar', name: 'Calendar' }, events, retry: { lost: entry(3, '1970-01-01'), waits: entry(1), busy: entry(1) } };
    const texts = { [at]: JSON.stringify(state), ...Object.fromEntries(Object.keys(events).map((name) => [card(name), ['cut', 'gone'].includes(name) ? CUT : 'Yes.'])) };
    const files = createFilesFake({ texts });
    const known: SafeText[] = [];
    const run = async (changes: ReadonlyArray<string>, kept: FilesFake = files): Promise<ReadonlyArray<string>> => {
      const { named, safe, repairs } = names();
      const reader = createCalendarReaderFake({ changes: [...changes.map((id) => ({ id, removed: false })), { id: 'gone', removed: true }] });
      const deps = { reader, files: kept, repairs, clock: createClockFake('2026-09-10T10:00:00Z'), logger: createLoggerFake(), progress: createProgressFake() };
      await createSyncCalendar({ ...deps, kbRoot: 'kb', timezone: 'UTC' })({ dryRun: false, concurrency: 1 });
      known.push(...safe);
      return named;
    };
    const whole = ['cut', 'lost', 'waits'].flatMap((name) => [`${root}/${name}.md`, `${root}/${name}.md`, card(name)]);

    expect(new Set(await run(['cut']))).toEqual(new Set(whole));
    expect(new Set(known)).toEqual(new Set([SAFE]));
    const later = { ...state, wholeLists: true, events: { cut: event('cut', { owed: true }), busy: events.busy }, retry: { cut: entry(1), busy: entry(1) } };
    expect(await run([], createFilesFake({ texts: { ...texts, [at]: JSON.stringify(later) } }))).toEqual([card('cut')]);
  });
});
