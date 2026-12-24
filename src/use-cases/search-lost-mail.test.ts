import { describe, expect, it } from 'bun:test';
import type { FoundMail, LostMailSearch } from '../domain/lost-mail.ts';
import type { MailDeltaPage, MailMessage } from '../domain/mail-message.ts';
import { emptyMailboxState, withConversation, withFolderCursor } from '../domain/mail-state.ts';
import type { MailboxState } from '../domain/mail-state.ts';
import { err, ok } from '../domain/result.ts';
import type { Result } from '../domain/result.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import type { LoggerFake } from '../test-helpers/logger-fake.ts';
import { BUSY, message } from '../test-helpers/lost-mail-mailbox.ts';
import { createMailReaderFake } from '../test-helpers/mail-reader-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import type { ProgressFake } from '../test-helpers/progress-fake.ts';
import { FILTERED_CEILING } from './filtered-ceiling.ts';
import type { MailReaderError } from './ports/mail-reader.ts';
import type { StepError } from './ports/step-error.ts';
import { searchLostMail } from './search-lost-mail.ts';
import type { Searched } from './search-lost-mail.ts';

const NEW_SEARCH: LostMailSearch = { done: [], at: [], found: [] };
const FULL_DISK: StepError = { step: 'saveState', cause: 'write-failed', message: 'disk full' };
const DENIED: MailReaderError = { kind: 'permanent', status: 403, message: 'no access' };

const stateWith = (folders: ReadonlyArray<string>, over: Partial<MailboxState> = {}): MailboxState => ({
  ...folders.reduce((state, id) => withFolderCursor(state, id, id, `kept-${id}`), emptyMailboxState()),
  lostMail: NEW_SEARCH,
  ...over,
});

const page = (messages: ReadonlyArray<MailMessage>, nextLink?: string): Result<MailDeltaPage, MailReaderError> =>
  ok({ messages, skipped: 0, ...(nextLink === undefined ? {} : { nextLink }) });

// `pages` answers by the link of a page, or by the id of a folder for its first page.
type Turn = {
  readonly state: MailboxState;
  readonly pages: Readonly<Record<string, Result<MailDeltaPage, MailReaderError>>>;
  readonly since?: string;
  readonly full?: boolean;
};

type Ran = {
  readonly done: Result<Searched, StepError>;
  readonly asked: ReadonlyArray<string>;
  readonly saves: ReadonlyArray<MailboxState>;
  readonly progress: ProgressFake;
  readonly logger: LoggerFake;
};

const search = async ({ state, pages, since, full = false }: Turn): Promise<Ran> => {
  const asked: string[] = [];
  const saves: MailboxState[] = [];
  const progress = createProgressFake();
  const logger = createLoggerFake();
  const answer = async (name: string, day?: string): Promise<Result<MailDeltaPage, MailReaderError>> => {
    asked.push(day === undefined ? name : `${name} from ${day}`);
    if (asked.length > 200) throw new Error('the search does not end');
    return pages[name] ?? page([]);
  };
  const reader = { ...createMailReaderFake(), folderDelta: answer, deltaFrom: async (link: string) => answer(link) };
  const folders = Object.keys(state.folders).map((id) => ({ id, name: `Folder ${id}`, childCount: 0, itemCount: 1 }));
  const done = await searchLostMail(
    { reader, logger, progress },
    {
      folders,
      since,
      save: async (kept) => {
        saves.push(kept);
        return full ? err(FULL_DISK) : ok(undefined);
      },
    },
    state
  );
  return { done, asked, saves, progress, logger };
};

const foundMail = (id: string): FoundMail => ({ id, conversationId: `conv-${id}`, received: '2026-09-08T09:00:00Z', subject: `RE: Budget ${id}`, live: false });

describe('the search for lost mail', () => {
  it('ends with the state saved, and shows and logs what it does', async () => {
    const { done, saves, progress, logger } = await search({ state: stateWith(['inbox']), pages: { inbox: page([message('a')], 'p2'), p2: page([]) } });

    expect(done.ok && done.value.state).toMatchObject({ lostMailSearched: true, unresolved: { 'conv-a': { messageIds: ['a'] } } });
    expect(done.ok && done.value.state.lostMail).toBeUndefined();
    expect(saves).toHaveLength(1);
    expect(done.ok && done.value.state).toEqual(saves[0] ?? false);
    expect(progress.started).toEqual([{ total: 1, what: 'Mailbox, looking one time for mail that is missing' }]);
    expect([progress.begins, progress.steps, progress.dones.length]).toEqual([['Folder inbox'], ['Folder inbox'], 1]);
    expect(progress.details.map(({ what }) => what)).toEqual(['1 pages read', '2 pages read']);
    expect(logger.calls).toContainEqual({ level: 'info', event: 'mail.searched', meta: { owed: 1, refused: 0, messages: 1 } });
  });

  it('is marked as over, with no call, in a state that is not owed it', async () => {
    const { done, asked, progress } = await search({ state: stateWith(['inbox'], { lostMail: undefined }), pages: {} });

    expect(done.ok && done.value.state.lostMailSearched).toBe(true);
    expect([asked, progress.started]).toEqual([[], []]);
  });

  it('leaves out a held conversation, a mail before the day, and one that a prune let go', async () => {
    const held = withConversation(stateWith(['inbox', 'busy']), 'conv-held', { threadId: 't', root: '<r>' });
    const messages = [message('held'), message('early', { received: '2026-08-31T09:00:00Z' }), message('pruned', { received: '2026-09-02T09:00:00Z' }), message('lost')];

    const { done } = await search({ state: { ...held, prunedBefore: '2026-09-05' }, since: '2026-09-01', pages: { inbox: page(messages), busy: err(BUSY) } });

    expect(done.ok && done.value.state.lostMail?.found).toEqual([foundMail('lost')]);
  });

  it('takes the reach of the run and the prune each by itself', async () => {
    const old = message('old', { received: '2026-08-31T09:00:00Z' });

    const narrow = await search({ state: stateWith(['inbox']), since: '2026-09-01', pages: { inbox: page([old]) } });
    const pruned = await search({ state: stateWith(['inbox'], { prunedBefore: '2026-09-05' }), pages: { inbox: page([old]) } });

    expect([narrow, pruned].map(({ done }) => done.ok && done.value.found)).toEqual([[], []]);
  });

  it('ends in a folder whose last page links back to one it read', async () => {
    const { done, asked } = await search({ state: stateWith(['inbox']), pages: { inbox: page([], 'p2'), p2: page([], 'p3'), p3: page([message('a')], 'p2') } });

    expect(asked).toEqual(['inbox', 'p2', 'p3']);
    expect(done.ok && done.value.whole).toBe(true);
  });

  it('keeps one place for each folder that it stopped in, with the count of a read from a day', async () => {
    const at = [
      { id: 'inbox', next: 'p2', read: 100 },
      { id: 'other', next: 'o2' },
    ];
    const state = stateWith(['inbox', 'other'], { lostMail: { ...NEW_SEARCH, at } });

    const { done } = await search({ state, since: '2026-09-01', pages: { p2: page([message('a')], 'p3'), p3: err(BUSY) } });

    expect(done.ok && done.value.state.lostMail?.at).toStrictEqual([
      { id: 'other', next: 'o2' },
      { id: 'inbox', next: 'p3', read: 101 },
    ]);
  });

  it('counts nothing in a read that reaches everything', async () => {
    const { done } = await search({ state: stateWith(['inbox']), pages: { inbox: page([], 'p2'), p2: err(BUSY) } });

    expect(done.ok && done.value.state.lostMail?.at).toStrictEqual([{ id: 'inbox', next: 'p2' }]);
  });

  it('reads the folder whole when a read from a day gives too much, from a place kept before too', async () => {
    const state = stateWith(['inbox'], { lostMail: { ...NEW_SEARCH, at: [{ id: 'inbox', next: 'p2', read: FILTERED_CEILING - 1 }] } });

    const { asked } = await search({ state, since: '2026-09-01', pages: { p2: page([message('a')], 'p3') } });

    expect(asked).toEqual(['p2', 'inbox']);
  });

  it('does not read a folder again when its first page is refused as a link that is too old', async () => {
    const { asked, done } = await search({ state: stateWith(['inbox']), pages: { inbox: err({ kind: 'permanent', status: 410, message: 'SyncStateNotFound' }) } });

    expect(asked).toEqual(['inbox']);
    expect(done.ok && done.value.refused).toHaveLength(1);
  });

  it('asks for what it found and says so one time, while a folder is still refused', async () => {
    const pages = { inbox: page([message('a')]), shut: err(DENIED) };

    const first = await search({ state: stateWith(['inbox', 'shut']), pages });
    const again = await search({ state: first.done.ok ? first.done.value.state : stateWith([]), pages });
    const last = await search({ state: first.done.ok ? first.done.value.state : stateWith([]), pages: { shut: page([message('b')]) } });

    expect(first.done.ok && first.done.value.state.lostMail).toStrictEqual({ done: ['inbox'], at: [{ id: 'shut' }], found: [], told: true });
    expect(first.done.ok && first.done.value.found).toEqual(['conv-a']);
    expect(again.done.ok && again.done.value.found).toBeUndefined();
    expect(last.done.ok && last.done.value.found).toEqual(['conv-b']);
  });

  it('writes nothing of a tale it did not tell, when each folder was refused', async () => {
    const { done } = await search({ state: stateWith(['shut']), pages: { shut: err(DENIED) } });

    expect(done.ok && done.value.state.lostMail).toStrictEqual({ done: [], at: [{ id: 'shut' }], found: [] });
  });

  it('stops the run when the state cannot be saved, at its end and after 50 pages', async () => {
    const long = Object.fromEntries(Array.from({ length: 60 }, (_unused, at) => [at === 0 ? 'inbox' : `p${String(at)}`, page([], `p${String(at + 1)}`)]));

    const short = await search({ state: stateWith(['inbox']), pages: {}, full: true });
    const stopped = await search({ state: stateWith(['inbox']), pages: long, full: true });

    expect([short.done, stopped.done]).toEqual([err(FULL_DISK), err(FULL_DISK)]);
    expect([short.saves.length, stopped.saves.length, stopped.asked.length]).toEqual([1, 1, 50]);
  });
});
