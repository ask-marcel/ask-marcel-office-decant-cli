import { describe, expect, it } from 'bun:test';
import { emptyChatsState, serializeChatsState } from '../domain/chat-state.ts';
import type { ChatsState } from '../domain/chat-state.ts';
import { emptyGroupState, serializeGroupState } from '../domain/group-state.ts';
import { emptyMailboxState, serializeMailboxState, THREAD_FORM } from '../domain/mail-state.ts';
import type { ThreadRecord } from '../domain/mail-state.ts';
import { err, ok } from '../domain/result.ts';
import type { Result } from '../domain/result.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake, FilesFakeSeed } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import type { LoggerFake } from '../test-helpers/logger-fake.ts';
import type { Mended } from './mend-carried.ts';
import { createMendSources, createSyncMended } from './mend-sources.ts';
import type { MendSources } from './mend-sources.ts';
import type { BesideItems } from './record-rows.ts';
import type { SourceRun } from './sync-site.ts';

const STATE = 'kb/Source/.sync-state.json';
const MAIL = 'kb/Source/_attachments/Fwd/Offsite.eml';
const FILES = [MAIL, `${MAIL}.md`];
const CUT = '---\noriginal: ./Offsite.eml\n---\n\nYes.\n\n[Quoted reply chain removed — pass --keep-quoted true to include it]\n';

const thread = (files?: ReadonlyArray<string>): ThreadRecord => ({
  folder: 't',
  conversationIds: ['c1'],
  file: 'kb/Source/note.md',
  messageIds: ['m1'],
  lastMessage: '2026-05-12T09:31:00Z',
  attachments: [],
  inlineImages: [],
  ...(files === undefined ? {} : { files }),
});

const chats = (zone?: string): ChatsState => ({
  ...emptyChatsState(),
  ...(zone === undefined ? {} : { zone }),
  chats: {
    c1: {
      name: 'Offsite',
      folder: 'Offsite',
      kind: 'group',
      lastMessageAt: '',
      days: { '2026-12-20': { file: 'kb/a.md', hash: 'h', messages: 1, held: FILES }, '2026-12-21': { file: 'kb/b.md', hash: 'h', messages: 1 } },
    },
  },
});

const holding = (state: string, seed: FilesFakeSeed = {}): FilesFake => createFilesFake({ ...seed, texts: { [STATE]: state, [MAIL]: 'raw', [`${MAIL}.md`]: CUT } });

const passOver = (files: FilesFake): { readonly pass: MendSources; readonly logger: LoggerFake } => {
  const logger = createLoggerFake();
  const reader = { localMarkdown: async () => ok('Yes.\n\n> Shall we meet?'), localArchive: async () => ok([]) };
  return { pass: createMendSources({ files, logger, reader, kbRoot: 'kb' }), logger };
};

const markIn = (files: FilesFake): unknown => JSON.parse(files.written.get(STATE) ?? '').carriedMended;

const MAILBOX = serializeMailboxState({ ...emptyMailboxState(), threads: { t1: thread(FILES) } });
const STORES = {
  attachments: serializeMailboxState({
    ...emptyMailboxState(),
    threads: { t1: thread() },
    attachments: { h1: { name: 'Fwd.eml', paths: FILES, primary: `${MAIL}.md`, media: [] } },
  }),
  linked: serializeMailboxState({ ...emptyMailboxState(), threads: { t1: thread() }, linked: { i1: { paths: FILES } } }),
};

describe('the mails that a saved mail or a zip of a source carried', () => {
  it('are made whole one time in a mailbox, a group inbox and the chats', async () => {
    const cases: ReadonlyArray<readonly [keyof MendSources, string]> = [
      ['mailbox', MAILBOX],
      ['mailbox', STORES.attachments],
      ['mailbox', STORES.linked],
      ['group', serializeGroupState({ ...emptyGroupState('g1', 'Leads'), threads: { t1: thread(FILES) } })],
      ['chats', serializeChatsState(chats('UTC'))],
    ];
    for (const [kind, state] of cases) {
      const files = holding(state);
      const { pass } = passOver(files);
      expect(await pass[kind](STATE)).toEqual({ mended: 1, refused: [] });
      expect(files.written.get(`${MAIL}.md`)).toContain('> Shall we meet?');
      expect(markIn(files)).toBe(true);
      files.written.set(`${MAIL}.md`, CUT);
      expect(await pass[kind](STATE)).toEqual({ mended: 0, refused: [] });
    }
  });

  it('are looked for again by the next run while the disk refuses a note', async () => {
    const files = holding(MAILBOX, { failWritesMatching: MAIL });

    expect((await passOver(files).pass.mailbox(STATE)).refused).toHaveLength(1);
    expect(markIn(files)).toBeUndefined();
  });

  it('are left while a source has no state, one that cannot be read, or chats in a zone that is not known', async () => {
    const none = createFilesFake();
    const broken = holding('{');
    const zone = holding(serializeChatsState(chats('Mars/Base')));

    expect(await passOver(none).pass.mailbox(STATE)).toEqual({ mended: 0, refused: [] });
    expect(await passOver(broken).pass.mailbox(STATE)).toEqual({ mended: 0, refused: [] });
    expect(await passOver(zone).pass.chats(STATE)).toEqual({ mended: 0, refused: [] });
    expect([...none.writeLog, ...broken.writeLog, ...zone.writeLog]).toStrictEqual([]);
  });

  it('are counted when the state could not be saved, and that is logged', async () => {
    const files = holding(MAILBOX, { failWritesMatching: STATE });
    const { pass, logger } = passOver(files);

    expect((await pass.mailbox(STATE)).mended).toBe(1);
    expect(logger.calls).toEqual([{ level: 'warn', event: 'mend.unsaved', meta: { path: STATE, cause: 'write-failed' } }]);
  });
});

describe('a repair whose start the disk refused to save', () => {
  const LEFT = 'the one-time repair of its older files could not be saved, and the next run does what is left of it: write-failed: ';

  it('names the state as failed in a mailbox, a group inbox and the chats, and the next run does it', async () => {
    const cases: ReadonlyArray<readonly [keyof MendSources, string]> = [
      ['mailbox', MAILBOX],
      ['group', serializeGroupState({ ...emptyGroupState('g1', 'Leads'), threads: { t1: thread(FILES) } })],
      ['chats', serializeChatsState(chats('UTC'))],
    ];
    for (const [kind, state] of cases) {
      const refusing = holding(state, { failWritesMatching: STATE });
      const { unsaved } = await passOver(refusing).pass[kind](STATE);

      expect(unsaved?.path).toBe('Source/.sync-state.json');
      expect(unsaved?.reason).toStartWith(LEFT);
      expect(refusing.written.get(STATE)).toBe(state);

      const working = holding(state);
      expect(await passOver(working).pass[kind](STATE)).not.toHaveProperty('unsaved');
      expect(markIn(working)).toBe(true);
    }
  });

  it('is saved at the second try when the disk refused it for a moment, and then nothing is named', async () => {
    const files = holding(MAILBOX);
    const tries: Array<string> = [];
    const writeText: FilesFake['writeText'] = async (path, text) => {
      if (path === STATE) tries.push(text);
      return path === STATE && tries.length === 1 ? err({ kind: 'write-failed', path, message: 'EBUSY: locked' }) : files.writeText(path, text);
    };

    expect(await passOver({ ...files, writeText }).pass.mailbox(STATE)).not.toHaveProperty('unsaved');
    expect(tries).toHaveLength(2);
    expect(markIn(files)).toBe(true);
  });

  it('still names each note that it would ask for, so a sync that writes one for another reason keeps the words in it', async () => {
    const saved = 'kb/Source/_attachments/Offsite.eml';
    const held = [saved, `${saved}.md`];
    const state = serializeMailboxState({ ...emptyMailboxState(), threads: { t1: { ...thread(held), file: 'note.md', form: THREAD_FORM } } });
    const namedWith = async (seed: FilesFakeSeed): Promise<ReadonlyArray<string>> => {
      const named: Array<string> = [];
      const files = createFilesFake({ ...seed, texts: { [STATE]: state, [saved]: 'raw', [`${saved}.md`]: CUT } });
      const reader = { localMarkdown: async () => ok(''), localArchive: async () => ok([]) };
      const repairs = {
        name: (notes: ReadonlyArray<string>): void => {
          named.push(...notes);
        },
        doubt: (): void => undefined,
      };
      await createMendSources({ files, logger: createLoggerFake(), reader, repairs, kbRoot: 'kb' }).mailbox(STATE);
      return named;
    };

    expect(await namedWith({})).toContain('kb/Source/note.md');
    expect(await namedWith({ failWritesMatching: STATE })).toEqual(await namedWith({}));
  });

  it('counts one failure more in the sync that follows, also when that sync stops', async () => {
    const RUN: SourceRun = {
      id: 'me',
      kind: 'mailbox',
      source: 'Mailbox',
      summary: { converted: 0, moved: 0, archived: 0, skipped: 0, failed: 0, queued: 0 },
      notes: { skipped: [], failed: [], givenUp: [], archived: [] },
    };
    const unsaved = { path: 'Mailbox/.sync-state.json', reason: LEFT };
    const stopped: Array<unknown> = [];
    const beforeStop = ({ notes }: BesideItems): void => {
      stopped.push(notes);
    };
    const sync = createSyncMended({ kbRoot: 'kb', mendFirst: async () => ({ mended: 0, refused: [], unsaved }), sync: async () => ok(RUN) });

    expect(await sync({ dryRun: false, beforeStop })).toMatchObject({ value: { summary: { failed: 1 }, notes: { failed: [unsaved] } } });
    expect(stopped).toEqual([{ failed: [unsaved] }]);
  });
});

// A sync that reads the record a moment later would write old notes again that nobody named for the words of a person.
describe('a repair whose start the disk refused to read', () => {
  const REFUSED = { step: 'readState', cause: 'read-failed', message: expect.stringContaining(`${STATE} cannot be read`) };

  it('stops a mailbox, a group inbox and the chats, and writes nothing', async () => {
    const files = holding(MAILBOX, { failReadWith: { kind: 'read-failed', path: STATE, message: 'held open' } });
    const { pass } = passOver(files);

    for (const one of [pass.mailbox, pass.group, pass.chats]) expect(await one(STATE)).toEqual({ mended: 0, refused: [], stopped: REFUSED });
    expect(files.writeLog).toStrictEqual([]);
  });

  it('lets no sync of the source start', async () => {
    let isStarted = false;
    const sync = async (): Promise<Result<SourceRun, string>> => {
      isStarted = true;
      return { ok: false, error: 'started' };
    };

    expect(await createSyncMended({ kbRoot: 'kb', mendFirst: async () => ({ mended: 0, refused: [], stopped: 'held open' }), sync })({ dryRun: false })).toEqual({
      ok: false,
      error: 'held open',
    });
    expect(isStarted).toBe(false);
  });
});

describe('a sync after its carried mails were made whole', () => {
  const RUN: SourceRun = {
    id: 'me',
    kind: 'mailbox',
    source: 'Mailbox',
    summary: { converted: 2, moved: 0, archived: 0, skipped: 0, failed: 1, queued: 0 },
    notes: { skipped: [], failed: [{ path: 'x', reason: 'y' }], givenUp: [], archived: [] },
  };
  const after = async (
    mended: Mended,
    run: Result<SourceRun, string> = ok(RUN),
    dryRun = false
  ): Promise<{ readonly done: Result<SourceRun, string>; readonly looked: number }> => {
    let looked = 0;
    const first = async (): Promise<Mended> => {
      looked += 1;
      return mended;
    };
    return { done: await createSyncMended({ kbRoot: 'kb', mendFirst: first, sync: async () => run })({ dryRun }), looked };
  };

  it('says how many they were under its counts, below the line that it has itself', async () => {
    const three = '3 files of Mailbox, copied before, lacked a part of their text or could not be read well. They were read again.';

    expect((await after({ mended: 3, refused: [] })).done).toEqual(ok({ ...RUN, remark: three }));
    expect((await after({ mended: 3, refused: [] }, ok({ ...RUN, remark: 'Nothing was missing.' }))).done).toMatchObject({ value: { remark: `Nothing was missing.\n${three}` } });
    expect((await after({ mended: 0, refused: [] })).done).toStrictEqual(ok(RUN));
  });

  it('names a note that the disk refused as failed', async () => {
    const { done } = await after({ mended: 0, refused: [{ note: 'kb/Mailbox/a.md', reason: 'write-failed: full' }] });

    expect(done).toMatchObject({
      value: { summary: { failed: 2 }, notes: { failed: [{ path: 'x' }, { path: 'Mailbox/a.md', reason: 'its note could not be repaired: write-failed: full' }] } },
    });
  });

  it('gives a sync that failed as it is, and looks at nothing in a dry run', async () => {
    expect((await after({ mended: 1, refused: [] }, { ok: false, error: 'signed out' })).done).toEqual({ ok: false, error: 'signed out' });
    expect((await after({ mended: 1, refused: [] }, ok(RUN), true)).looked).toBe(0);
  });
});
