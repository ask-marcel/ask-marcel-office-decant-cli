import { describe, expect, it } from 'bun:test';
import { emptyChatsState, serializeChatsState } from '../domain/chat-state.ts';
import type { ChatsState } from '../domain/chat-state.ts';
import { emptyGroupState, serializeGroupState, withGroupThread } from '../domain/group-state.ts';
import { SCANNED_PDF_NOTE } from '../domain/kb-document.ts';
import { emptyMailboxState, serializeMailboxState } from '../domain/mail-state.ts';
import type { ThreadRecord } from '../domain/mail-state.ts';
import { err, ok } from '../domain/result.ts';
import type { Result } from '../domain/result.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake, FilesFakeSeed } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import type { LoggerFake } from '../test-helpers/logger-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import type { ProgressFake } from '../test-helpers/progress-fake.ts';
import { CONV, THREAD_FOLDER } from '../test-helpers/thread-harness.ts';
import { createBringPictures, syncAfter } from './bring-pictures.ts';
import type { BringPictures, BringPicturesDeps, BroughtNotes } from './bring-pictures.ts';
import type { EmbeddedImage } from './ports/drive-reader.ts';
import type { SourceRun } from './sync-site.ts';

const STATE = 'kb/Mailbox/.sync-state.json';
const HERE = `kb/Mailbox/threads/${THREAD_FOLDER}`;
const PICTURE: EmbeddedImage = { path: 'xl/media/image1.png', bytes: new Uint8Array([1, 2]) };
const SECTION = (name: string): string => `\n\n## Images\n\n![image-01.png](./${name}.media/image-01.png)\n`;

type Local = Pick<BringPicturesDeps, 'localImages' | 'localMarkdown' | 'sizeOf'>;

const GIVES: Local = { sizeOf: async () => 1000, localImages: async () => ok([PICTURE]), localMarkdown: async () => err({ kind: 'unrenderable', message: 'no text layer' }) };

// Each file of the disk that was read, beside the pass itself.
const passOver = (
  files: FilesFake,
  local: Partial<Local> = {}
): { readonly pass: BringPictures; readonly read: string[]; readonly progress: ProgressFake; readonly logger: LoggerFake } => {
  const read: string[] = [];
  const progress = createProgressFake();
  const logger = createLoggerFake();
  const { localImages, localMarkdown, sizeOf } = { ...GIVES, ...local };
  const pass = createBringPictures({
    files,
    logger,
    progress,
    kbRoot: 'kb',
    sizeOf,
    localImages: async (path) => {
      read.push(`images:${path}`);
      return localImages(path);
    },
    localMarkdown: async (path) => {
      read.push(`text:${path}`);
      return localMarkdown(path);
    },
  });
  return { pass, read, progress, logger };
};

const recordOf = (files: ReadonlyArray<string>): ThreadRecord => ({
  folder: THREAD_FOLDER,
  conversationIds: [CONV],
  file: `${HERE}/note.md`,
  messageIds: ['m1'],
  lastMessage: '2026-05-12T09:31:00Z',
  attachments: [],
  inlineImages: [],
  files,
});

const mailboxState = (files: ReadonlyArray<string>): string => serializeMailboxState({ ...emptyMailboxState(), threads: { t1: recordOf(files) } });

const BOOK = `${HERE}/_attachments/Costs.xlsx`;
const SCAN = `${HERE}/_linked/Scan.pdf`;
const CARD = '---\nattachment_of: x\n---\n\n# Costs\n\nbody\n';
const SCAN_CARD = `# Scan\n\n${SCANNED_PDF_NOTE}\n`;

const LARGE = {
  path: BOOK.slice('kb/'.length),
  reason:
    'its pictures were left in the file: larger than the 20 MB cap. To get them, copy the file out of the export folder and run ask-marcel-office-sync get with the path of the copy',
};

const holding = (texts: Readonly<Record<string, string>>, seed: FilesFakeSeed = {}): FilesFake =>
  createFilesFake({ ...seed, texts: { [STATE]: mailboxState(Object.keys(texts)), ...texts } });

const stateOf = (files: FilesFake, path = STATE): unknown => JSON.parse(files.written.get(path) ?? '');
// The files that the record of the conversation names.
const namedIn = (files: FilesFake): ReadonlyArray<string> | undefined => JSON.parse(files.written.get(STATE) ?? '').threads.t1.files;

describe('a file beside its card that version 0.3.0 left without its pictures', () => {
  it.each([
    ['a workbook', BOOK, CARD],
    ['a workbook with macros', `${HERE}/_linked/Costs.xlsm`, CARD],
    ['a scanned PDF', SCAN, SCAN_CARD],
  ])('%s gets them from the disk, below its text, and the record names them', async (_, file, card) => {
    const files = holding({ [file]: 'raw', [`${file}.md`]: card });

    await passOver(files).pass.mailbox(STATE);

    expect(files.written.get(`${file}.md`)).toBe(`${card.trimEnd()}${SECTION(file.split('/').at(-1) ?? '')}`);
    expect(files.binary.get(`${file}.media/image-01.png`)).toEqual(PICTURE.bytes);
    expect(stateOf(files)).not.toHaveProperty('picturesToName');
    expect(stateOf(files)).toMatchObject({ picturesBrought: true, threads: { t1: { files: [file, `${file}.md`, `${file}.media/image-01.png`] } } });
  });

  it('is looked at one time only', async () => {
    const files = holding({ [BOOK]: 'raw', [`${BOOK}.md`]: CARD });
    const none = { localImages: async () => ok([]) };
    const first = passOver(files, none);
    const second = passOver(files, none);
    await first.pass.mailbox(STATE);
    await second.pass.mailbox(STATE);

    expect(first.read).toEqual([`images:${BOOK}`]);
    expect(second.read).toStrictEqual([]);
    expect(files.written.get(`${BOOK}.md`)).toBe(CARD);
  });

  it('is left as it is when it cannot be read, and is not tried again', async () => {
    const files = holding({ [BOOK]: 'raw', [`${BOOK}.md`]: CARD });

    const { pass, logger } = passOver(files, { localImages: async () => err({ kind: 'permanent', message: 'broken' }) });
    await pass.mailbox(STATE);

    expect(logger.calls).toEqual([{ level: 'warn', event: 'pictures.unread', meta: { path: BOOK, cause: 'permanent' } }]);
    expect(namedIn(files)).toEqual([BOOK, `${BOOK}.md`]);
    expect(files.written.get(`${BOOK}.md`)).toBe(CARD);
    expect(stateOf(files)).toMatchObject({ picturesBrought: true });
  });

  it.each([
    ['the picture', { failByteWritesMatching: 'Costs.xlsx.media/' }],
    ['the card', { failWritesMatching: 'Costs.xlsx.md' }],
  ])('is tried in three runs alone, named each time, and left then, when the disk refuses %s', async (_, seed) => {
    const files = holding({ [BOOK]: 'raw', [`${BOOK}.md`]: CARD, [SCAN]: 'raw', [`${SCAN}.md`]: SCAN_CARD }, seed);
    const runs = [];
    for (let at = 0; at < 4; at += 1) {
      const { pass, read } = passOver(files);
      const notes = await pass.mailbox(STATE);
      notes.inReport();
      await pass.reported();
      runs.push({ read: read.filter((one) => one.startsWith('images:')), failed: notes.failed.map((one) => one.path), givenUp: notes.givenUp.map((one) => one.path) });
    }

    const named = `${BOOK}.md`.slice('kb/'.length);
    expect(runs).toEqual([
      { read: [`images:${BOOK}`, `images:${SCAN}`], failed: [named], givenUp: [] },
      { read: [`images:${BOOK}`], failed: [named], givenUp: [] },
      { read: [`images:${BOOK}`], failed: [], givenUp: [named] },
      { read: [], failed: [], givenUp: [] },
    ]);
    expect(stateOf(files)).toMatchObject({ picturesBrought: true });
    expect(stateOf(files)).not.toHaveProperty('picturesOwed');
    expect(namedIn(files)).toEqual([BOOK, `${BOOK}.md`, SCAN, `${SCAN}.md`, `${SCAN}.media/image-01.png`]);
  });

  it('is left when it is larger than 20 MB, and its text is still looked for', async () => {
    const files = holding({ [BOOK]: 'raw', [`${BOOK}.md`]: CARD, [SCAN]: 'raw', [`${SCAN}.md`]: SCAN_CARD });
    const { pass, read } = passOver(files, { sizeOf: async (path) => 20 * 1024 * 1024 + (path === BOOK ? 1 : 0) });
    const notes = await pass.mailbox(STATE);

    expect(read).toEqual([`text:${SCAN}`, `images:${SCAN}`]);
    expect(notes).toMatchObject({ skipped: [LARGE], failed: [], givenUp: [] });
    expect(namedIn(files)).toEqual([BOOK, `${BOOK}.md`, SCAN, `${SCAN}.md`, `${SCAN}.media/image-01.png`]);
  });

  it('does not make the files that hold no picture be read again', async () => {
    const plain = `${HERE}/_attachments/Plain.xlsx`;
    const files = holding({ [BOOK]: 'raw', [`${BOOK}.md`]: CARD, [plain]: 'raw', [`${plain}.md`]: CARD }, { failWritesMatching: 'Costs.xlsx.md' });
    const images = { localImages: async (path: string) => ok(path === BOOK ? [PICTURE] : []) };
    await passOver(files, images).pass.mailbox(STATE);
    const next = passOver(files, images);
    await next.pass.mailbox(STATE);

    expect(next.progress.begins).toEqual(['Costs.xlsx']);
  });

  it('gets its pictures in the next run when the disk takes them then', async () => {
    const files = holding({ [BOOK]: 'raw', [`${BOOK}.md`]: CARD }, { failWritesMatching: 'Costs.xlsx.md' });
    const { failed } = await passOver(files).pass.mailbox(STATE);
    const later = createFilesFake({ texts: Object.fromEntries(files.written) });
    await passOver(later).pass.mailbox(STATE);

    expect(failed[0]?.reason).toStartWith('its pictures could not be saved: write-failed: ');
    expect(later.written.get(`${BOOK}.md`)).toContain('## Images');
    expect(stateOf(later)).toMatchObject({ picturesBrought: true });
    expect(stateOf(later)).not.toHaveProperty('picturesOwed');
  });

  it('costs one write of the state when there are two hundred', async () => {
    const books = Array.from({ length: 200 }, (_, at) => `${HERE}/_attachments/B${at}.xlsx`);
    const files = holding(Object.fromEntries(books.flatMap((book) => [[book, 'raw'] as const, [`${book}.md`, CARD] as const])));
    await passOver(files, { localImages: async () => ok([]) }).pass.mailbox(STATE);

    expect(files.writeLog).toEqual([STATE]);
  });

  it('is not looked at again when a run was stopped after two hundred files', async () => {
    const books = Array.from({ length: 201 }, (_, at) => `${HERE}/_attachments/B${at}.xlsx`);
    const files = holding(Object.fromEntries(books.flatMap((book) => [[book, 'raw'] as const, [`${book}.md`, CARD] as const])));
    const stopped = passOver(files, {
      localImages: async (path) => {
        if (path === books.at(-1)) throw new Error('stopped');
        return ok([PICTURE]);
      },
    });
    await expect(stopped.pass.mailbox(STATE)).rejects.toThrow('stopped');
    expect(stateOf(files)).toMatchObject({ picturesOwed: { tries: 0, cards: [`${books.at(-1)}.md`] } });
    const next = passOver(files);
    await next.pass.mailbox(STATE);

    expect(next.read).toEqual([`images:${books.at(-1)}`]);
    expect(stateOf(files)).toMatchObject({ picturesBrought: true });
    expect(files.written.get(`${books[0]}.md`)?.split('## Images')).toHaveLength(2);
  });

  it.each(['Costs.xlsx', 'Q1 costs.xlsx', 'Costs (1).xlsx', 'Costs [v2].xlsx'])('%s gets no second section when a killed run wrote the card and not the state', async (name) => {
    const book = `${HERE}/_attachments/${name}`;
    const files = holding({ [book]: 'raw', [`${book}.md`]: CARD });
    const before = files.written.get(STATE) ?? '';
    await passOver(files).pass.mailbox(STATE);
    await files.writeText(STATE, before);
    await passOver(files).pass.mailbox(STATE);

    expect(files.written.get(`${book}.md`)?.split('## Images')).toHaveLength(2);
    expect(stateOf(files)).toMatchObject({ threads: { t1: { files: [book, `${book}.md`, `${book}.media/image-01.png`] } } });
  });
});

describe('the card of a PDF that says it has no text layer', () => {
  it('gets the text when the PDF on the disk has one', async () => {
    const files = holding({ [SCAN]: 'raw', [`${SCAN}.md`]: SCAN_CARD });
    const { pass, read } = passOver(files, { localMarkdown: async () => ok('The text.\n') });

    await pass.mailbox(STATE);

    expect(files.written.get(`${SCAN}.md`)).toBe('# Scan\n\nThe text.\n');
    expect(read).toEqual([`text:${SCAN}`]);
    expect(namedIn(files)).toEqual([SCAN, `${SCAN}.md`]);
  });

  it.each([
    ['a password closes it', { kind: 'protected', message: 'locked' }, 'protected by a password'],
    ['it is damaged', { kind: 'unrenderable', message: 'pdf text extraction failed: Invalid PDF structure' }, 'seems to be damaged'],
  ] as const)('says that %s when that is so', async (_, refusal, said) => {
    const files = holding({ [SCAN]: 'raw', [`${SCAN}.md`]: SCAN_CARD });

    await passOver(files, { localMarkdown: async () => err(refusal) }).pass.mailbox(STATE);

    expect(files.written.get(`${SCAN}.md`)).toContain(said);
    expect(files.written.get(`${SCAN}.md`)).not.toContain(SCANNED_PDF_NOTE);
    expect(namedIn(files)).toEqual([SCAN, `${SCAN}.md`]);
  });

  it('gets the real address of a link in that text', async () => {
    const files = holding({ [SCAN]: 'raw', [`${SCAN}.md`]: SCAN_CARD });
    const wrapped = 'https://apc01.safelinks.protection.outlook.com/?url=https%3A%2F%2Fcontoso.com%2Fplan&data=05&reserved=0';

    await passOver(files, { localMarkdown: async () => ok(`See ${wrapped}`) }).pass.mailbox(STATE);

    expect(files.written.get(`${SCAN}.md`)).toBe('# Scan\n\nSee https://contoso.com/plan\n');
  });

  it('gets its pages, and its text is not looked for, when the card has more below that sentence', async () => {
    const files = holding({ [SCAN]: 'raw', [`${SCAN}.md`]: `${SCAN_CARD}\nMore.\n` });
    const { pass, read } = passOver(files);

    await pass.mailbox(STATE);

    expect(read).toEqual([`images:${SCAN}`]);
    expect(files.written.get(`${SCAN}.md`)).toBe(`# Scan\n\n${SCANNED_PDF_NOTE}\n\nMore.${SECTION('Scan.pdf')}`);
  });

  it('gets its pages when the PDF on the disk gives an empty text', async () => {
    const files = holding({ [SCAN]: 'raw', [`${SCAN}.md`]: SCAN_CARD });

    await passOver(files, { localMarkdown: async () => ok(' \n') }).pass.mailbox(STATE);

    expect(files.written.get(`${SCAN}.md`)).toBe(`# Scan\n\n${SCANNED_PDF_NOTE}${SECTION('Scan.pdf')}`);
  });
});

describe('a file that is not read again', () => {
  it.each([
    ['has its pictures', { [BOOK]: 'raw', [`${BOOK}.md`]: CARD, [`${BOOK}.media/image-01.png`]: 'x' }],
    ['has no card', { [BOOK]: 'raw' }],
    ['has a card that says what is missing, which its thread asks for', { [BOOK]: 'raw', [`${BOOK}.md`]: `${CARD}\nNot all of it was read: the pictures\n` }],
    ['came out of a zip', { [`${HERE}/_attachments/Pack.zip.files/Costs.xlsx`]: 'raw', [`${HERE}/_attachments/Pack.zip.files/Costs.xlsx.md`]: CARD }],
    ['is a PDF with text', { [SCAN]: 'raw', [`${SCAN}.md`]: CARD }],
    ['is a Word file', { [`${HERE}/_linked/A.docx`]: 'raw', [`${HERE}/_linked/A.docx.md`]: CARD }],
  ])('one that %s', async (_, texts) => {
    const { pass, read } = passOver(holding(texts));

    await pass.mailbox(STATE);

    expect(read).toStrictEqual([]);
  });

  it('one whose card is gone from the disk', async () => {
    const files = holding({ [BOOK]: 'raw', [`${BOOK}.md`]: CARD });
    files.written.delete(`${BOOK}.md`);
    const { pass, read } = passOver(files);
    await pass.mailbox(STATE);

    expect(read).toStrictEqual([]);
    expect(files.writeLog).toEqual([STATE]);
  });

  it('one of a state that is missing or cannot be read, which stays as it is', async () => {
    const broken = createFilesFake({ texts: { [STATE]: '{' } });
    await passOver(broken).pass.mailbox(STATE);
    const none = createFilesFake();
    await passOver(none).pass.mailbox(STATE);

    expect(broken.writeLog).toStrictEqual([]);
    expect(none.writeLog).toStrictEqual([]);
  });

  it('one of a state that is missing, and nothing is written once a report is out', async () => {
    const none = createFilesFake();
    const { pass } = passOver(none);
    (await pass.mailbox(STATE)).inReport();
    await pass.reported();

    expect(none.writeLog).toStrictEqual([]);
  });
});

describe('a file that the pass leaves for good', () => {
  const LARGE_BOOK = { sizeOf: async (path: string): Promise<number> => (path === BOOK ? 41 * 1024 * 1024 : 1000) };
  const large = (seed: FilesFakeSeed = {}): FilesFake => holding({ [BOOK]: 'raw', [`${BOOK}.md`]: CARD }, seed);

  it('is named by each run until a report has it, and by none after that', async () => {
    const files = large();
    const lost = await passOver(files, LARGE_BOOK).pass.mailbox(STATE);
    const { pass, read } = passOver(files, LARGE_BOOK);
    const again = await pass.mailbox(STATE);
    await pass.reported();
    const unreported = await passOver(files, LARGE_BOOK).pass.mailbox(STATE);
    again.inReport();
    await pass.reported();
    const after = await passOver(files, LARGE_BOOK).pass.mailbox(STATE);

    expect([lost, again, unreported, after].map((notes) => notes.skipped)).toEqual([[LARGE], [LARGE], [LARGE], []]);
    expect(read).toStrictEqual([]);
    expect(stateOf(files)).toMatchObject({ picturesBrought: true });
    expect(stateOf(files)).not.toHaveProperty('picturesToName');
  });

  it('is named by the next run when a stop came after its part was saved', async () => {
    const books = Array.from({ length: 200 }, (_, at) => `${HERE}/_attachments/B${at}.xlsx`);
    const files = holding(Object.fromEntries([BOOK, ...books].flatMap((book) => [[book, 'raw'] as const, [`${book}.md`, CARD] as const])));
    const stopped = passOver(files, {
      ...LARGE_BOOK,
      localImages: async (path) => {
        if (path === books.at(-1)) throw new Error('stopped');
        return ok([]);
      },
    });
    await expect(stopped.pass.mailbox(STATE)).rejects.toThrow('stopped');

    expect((await passOver(files, LARGE_BOOK).pass.mailbox(STATE)).skipped).toEqual([LARGE]);
  });

  it('is named in the same way when the disk refused its card three times', async () => {
    const files = large({ failWritesMatching: 'Costs.xlsx.md' });
    const refused: BroughtNotes[] = [];
    for (let at = 0; at < 4; at += 1) refused.push(await passOver(files).pass.mailbox(STATE));
    const { pass } = passOver(files);
    (await pass.mailbox(STATE)).inReport();
    await pass.reported();

    expect(refused.map((notes) => [notes.failed.length, notes.givenUp.length])).toEqual([
      [1, 0],
      [1, 0],
      [0, 1],
      [0, 1],
    ]);
    expect((await passOver(files).pass.mailbox(STATE)).givenUp).toStrictEqual([]);
  });

  it('is kept beside one that the disk refused three times, until a report has the two', async () => {
    const files = holding({ [BOOK]: 'raw', [`${BOOK}.md`]: CARD, [SCAN]: 'raw', [`${SCAN}.md`]: SCAN_CARD }, { failWritesMatching: 'Scan.pdf.md' });
    for (let at = 0; at < 3; at += 1) await passOver(files, LARGE_BOOK).pass.mailbox(STATE);
    const { skipped, givenUp } = await passOver(files, LARGE_BOOK).pass.mailbox(STATE);

    expect(skipped).toEqual([LARGE]);
    expect(givenUp.map((one) => one.path)).toEqual([`${SCAN}.md`.slice('kb/'.length)]);
  });

  it('is taken out one time for a report, and a name that came later waits for the next one', async () => {
    const files = large();
    const { pass } = passOver(files, LARGE_BOOK);
    (await pass.mailbox(STATE)).inReport();
    const named = files.written.get(STATE) ?? '';
    await pass.reported();
    await files.writeText(STATE, named);
    await pass.reported();

    expect(files.written.get(STATE)).toBe(named);
  });

  it('stops nothing when the state is gone or cannot be written since', async () => {
    const gone = large();
    const { pass } = passOver(gone, LARGE_BOOK);
    (await pass.mailbox(STATE)).inReport();
    await gone.writeText(STATE, '{');
    await pass.reported();
    const locked = passOver(large({ failWritesMatching: '.sync-state.json' }), LARGE_BOOK);
    const notes = await locked.pass.mailbox(STATE);

    expect(gone.written.get(STATE)).toBe('{');
    expect(notes.skipped).toEqual([LARGE]);
    expect(locked.logger.calls).toEqual([{ level: 'warn', event: 'pictures.unsaved', meta: { path: STATE, cause: 'write-failed' } }]);
  });

  it('leaves what the sync wrote to the state since', async () => {
    const files = large();
    const { pass } = passOver(files, LARGE_BOOK);
    (await pass.mailbox(STATE)).inReport();
    const state = JSON.parse(files.written.get(STATE) ?? '{}');
    await files.writeText(STATE, JSON.stringify({ ...state, lastRun: '2026-12-24T02:00:00Z' }));
    await pass.reported();

    expect(stateOf(files)).toMatchObject({ lastRun: '2026-12-24T02:00:00Z', picturesBrought: true });
  });

  it('costs no write of the state when there is none to name', async () => {
    const files = large();
    const { pass } = passOver(files);
    (await pass.mailbox(STATE)).inReport();
    const writes = files.writeLog.length;
    await pass.reported();

    expect(files.writeLog).toHaveLength(writes);
  });
});

describe('the counter of the pass', () => {
  it('shows each file, and nothing when there is no file to look at', async () => {
    const some = passOver(holding({ [BOOK]: 'raw', [`${BOOK}.md`]: CARD, [SCAN]: 'raw', [`${SCAN}.md`]: SCAN_CARD }));
    await some.pass.mailbox(STATE);
    const none = passOver(holding({}));
    await none.pass.mailbox(STATE);

    expect(some.progress.started).toEqual([{ total: 2, what: 'Pictures from the files on the disk' }]);
    expect(some.progress.begins).toEqual(['Costs.xlsx', 'Scan.pdf']);
    expect(some.progress.steps).toEqual(['Costs.xlsx', 'Scan.pdf']);
    expect(some.progress.dones).toHaveLength(1);
    expect(none.progress.started).toStrictEqual([]);
    expect(none.progress.dones).toStrictEqual([]);
  });
});

describe('the other sources that hold such files', () => {
  it('a group inbox', async () => {
    const path = 'kb/Group inboxes/Leads/.sync-state.json';
    const file = `kb/Group inboxes/Leads/threads/${THREAD_FOLDER}/_linked/Costs.xlsx`;
    const state = withGroupThread(emptyGroupState('g1', 'Leads'), 't1', recordOf([file, `${file}.md`]));
    const files = createFilesFake({ texts: { [path]: serializeGroupState(state), [file]: 'raw', [`${file}.md`]: CARD } });

    await passOver(files).pass.group(path);

    expect(files.written.get(`${file}.md`)).toContain('## Images');
    expect(stateOf(files, path)).toMatchObject({ picturesBrought: true, threads: { t1: { files: [file, `${file}.md`, `${file}.media/image-01.png`] } } });
  });

  const CHATS = 'kb/Chats/.sync-state.json';
  const FILE = 'kb/Chats/Offsite/2026-12-20/_linked/Costs.xlsx';
  const chatsIn = (zone: string): FilesFake => {
    const day = { file: 'kb/Chats/Offsite/2026-12-20.md', hash: 'h', messages: 1, held: [FILE, `${FILE}.md`] };
    const chat = { name: 'Offsite', folder: 'Offsite', kind: 'group', lastMessageAt: '2026-12-20T18:00:00Z', days: { '2026-12-20': day } } as const;
    const state: ChatsState = { ...emptyChatsState(), zone, chats: { c1: chat } };
    return createFilesFake({ texts: { [CHATS]: serializeChatsState(state), [FILE]: 'raw', [`${FILE}.md`]: CARD } });
  };

  it('a day of a chat', async () => {
    const files = chatsIn('UTC');

    await passOver(files).pass.chats(CHATS);

    expect(files.written.get(`${FILE}.md`)).toContain('## Images');
    expect(stateOf(files, CHATS)).toMatchObject({
      picturesBrought: true,
      chats: { c1: { days: { '2026-12-20': { held: [FILE, `${FILE}.md`, `${FILE}.media/image-01.png`] } } } },
    });
  });

  it('a conversation and a day that recorded no files have nothing to look at', async () => {
    const files = createFilesFake({ texts: { [STATE]: serializeMailboxState({ ...emptyMailboxState(), threads: { t1: { ...recordOf([]), files: undefined } } }) } });
    const mails = passOver(files);
    await mails.pass.mailbox(STATE);
    const chat = { name: 'Offsite', folder: 'Offsite', kind: 'group', lastMessageAt: '2026-12-20T18:00:00Z' } as const;
    const days = { '2026-12-20': { file: 'kb/Chats/Offsite/2026-12-20.md', hash: 'h', messages: 1 } };
    const held = createFilesFake({ texts: { [CHATS]: serializeChatsState({ ...emptyChatsState(), chats: { c1: { ...chat, days } } }) } });
    const chats = passOver(held);
    await chats.pass.chats(CHATS);

    expect([...mails.progress.begins, ...chats.progress.begins]).toStrictEqual([]);
    expect([stateOf(files), stateOf(held, CHATS)]).toMatchObject([{ picturesBrought: true }, { picturesBrought: true }]);
  });

  it('but no chats of a state that is not one, which stays as it is', async () => {
    const files = createFilesFake({ texts: { [CHATS]: '{}' } });

    await passOver(files).pass.chats(CHATS);

    expect(files.writeLog).toStrictEqual([]);
  });

  it('but no chat filed in a zone that this computer does not know', async () => {
    const files = chatsIn('Nowhere/Land');

    await passOver(files).pass.chats(CHATS);

    expect(files.writeLog).toStrictEqual([]);
  });
});

describe('a sync with its pictures brought first', () => {
  const RUN: SourceRun = {
    id: 'me',
    kind: 'mailbox',
    source: 'Mailbox',
    summary: { converted: 1, moved: 0, archived: 0, skipped: 0, failed: 1, queued: 0 },
    notes: { skipped: [], failed: [{ path: 'a', reason: 'x' }], givenUp: [], archived: [] },
  };
  const ONE = { path: 'b', reason: 'y' };
  const order = async (
    dryRun: boolean,
    notes: Omit<BroughtNotes, 'inReport'>,
    result: Result<SourceRun, string> = ok(RUN)
  ): Promise<{ readonly done: ReadonlyArray<string>; readonly result: unknown }> => {
    const done: string[] = [];
    const brought = async (): Promise<BroughtNotes> => {
      done.push('pictures');
      return { ...notes, inReport: () => done.push('named') };
    };
    const sync = async (): Promise<Result<SourceRun, string>> => {
      done.push('sync');
      return result;
    };
    return { result: await syncAfter({ dryRun }, brought, sync), done };
  };

  it('brings them before it, and not in a dry run', async () => {
    expect(await order(false, { skipped: [], failed: [], givenUp: [] })).toEqual({ done: ['pictures', 'sync'], result: ok(RUN) });
    expect(await order(true, { skipped: [], failed: [ONE], givenUp: [] })).toEqual({ done: ['sync'], result: ok(RUN) });
  });

  it('names them after what the sync itself left, and whichever of the three it is', async () => {
    const own = { path: 'c', reason: 'z' };
    const run = { ...RUN, summary: { ...RUN.summary, skipped: 1, failed: 1 }, notes: { skipped: [own], failed: [], givenUp: [own], archived: [own] } };
    const both = await order(false, { skipped: [ONE], failed: [], givenUp: [ONE] }, ok(run));
    const two = await order(false, { skipped: [ONE], failed: [ONE], givenUp: [] });
    const three = await order(false, { skipped: [], failed: [ONE], givenUp: [ONE] });

    expect(both.result).toEqual(ok({ ...run, summary: { ...run.summary, skipped: 2, failed: 2 }, notes: { ...run.notes, skipped: [own, ONE], givenUp: [own, ONE] } }));
    expect([two.done, three.done]).toEqual([
      ['pictures', 'sync', 'named'],
      ['pictures', 'sync', 'named'],
    ]);
  });

  it('names the files that were left with what the sync names, also a large one alone, and leaves a sync that failed as it is', async () => {
    const { result, done } = await order(false, { skipped: [ONE], failed: [ONE], givenUp: [ONE] });
    const stopped = await order(false, { skipped: [ONE], failed: [ONE], givenUp: [] }, err('stopped'));

    expect(result).toMatchObject({
      value: { summary: { converted: 1, skipped: 1, failed: 3 }, notes: { skipped: [ONE], failed: [{ path: 'a', reason: 'x' }, ONE], givenUp: [ONE] } },
    });
    expect((await order(false, { skipped: [ONE], failed: [], givenUp: [] })).result).toMatchObject({ value: { summary: { skipped: 1, failed: 1 }, notes: { skipped: [ONE] } } });
    expect(done).toEqual(['pictures', 'sync', 'named']);
    expect(stopped).toEqual({ done: ['pictures', 'sync'], result: err('stopped') });
  });
});

describe('a record that the disk does not take after the look for pictures', () => {
  const LEADS = 'kb/Group inboxes/Leads/.sync-state.json';
  const RECORDS: ReadonlyArray<readonly [keyof Omit<BringPictures, 'reported'>, string, string]> = [
    ['mailbox', STATE, mailboxState([])],
    ['group', LEADS, serializeGroupState(withGroupThread(emptyGroupState('g1', 'Leads'), 't1', recordOf([])))],
    ['chats', 'kb/Chats/.sync-state.json', serializeChatsState({ ...emptyChatsState(), zone: 'UTC' })],
  ];

  it.each(RECORDS)('is saved at the second try, and nothing is named: %s', async (kind, path, text) => {
    const files = createFilesFake({ texts: { [path]: text } });
    const tries: string[] = [];
    const writeText: FilesFake['writeText'] = async (at, content) => {
      tries.push(at);
      return tries.length === 1 ? err({ kind: 'write-failed', path: at, message: 'EBUSY: locked' }) : files.writeText(at, content);
    };
    const { pass, logger } = passOver({ ...files, writeText });

    expect(await pass[kind](path)).not.toHaveProperty('unsaved');
    expect(tries).toEqual([path, path]);
    expect(logger.calls).toStrictEqual([]);
    expect(stateOf(files, path)).toMatchObject({ picturesBrought: true });
  });

  it.each(RECORDS)('is named as failed when it is refused two times, and stays as it was for the next run: %s', async (kind, path, text) => {
    const files = createFilesFake({ texts: { [path]: text }, failWritesMatching: path });
    const { failed, unsaved } = await passOver(files).pass[kind](path);

    expect(failed.map((one) => one.path)).toEqual([path.slice('kb/'.length)]);
    expect(failed[0]?.reason).toStartWith('what the look for its missing pictures found could not be saved, and the next run looks again: write-failed: ');
    expect(unsaved).toBe(failed[0]?.reason);
    expect(files.written.get(path)).toBe(text);
  });

  it('leaves the good result of the sync, with one failure more and the reason below the lines of the sync', async () => {
    const summary = { converted: 1, moved: 0, archived: 0, skipped: 0, failed: 0, queued: 0 };
    const run: SourceRun = { id: 'me', kind: 'mailbox', source: 'Mailbox', summary, notes: { skipped: [], failed: [], givenUp: [], archived: [] } };
    const refused = { path: 'Mailbox/.sync-state.json', reason: 'EBUSY: locked' };
    const after = async (result: Result<SourceRun, string>): Promise<unknown> =>
      syncAfter(
        { dryRun: false },
        async () => ({ skipped: [], failed: [refused], givenUp: [], unsaved: refused.reason, inReport: () => undefined }),
        async () => result
      );

    expect(await after(ok(run))).toEqual(ok({ ...run, remark: 'Mailbox: EBUSY: locked', summary: { ...summary, failed: 1 }, notes: { ...run.notes, failed: [refused] } }));
    expect(await after(ok({ ...run, remark: 'Looked one time.' }))).toMatchObject({ value: { remark: 'Looked one time.\nMailbox: EBUSY: locked' } });
    expect(await after(err('stopped'))).toEqual(err('stopped'));
  });
});
