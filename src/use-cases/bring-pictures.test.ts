import { describe, expect, it } from 'bun:test';
import { emptyChatsState, serializeChatsState } from '../domain/chat-state.ts';
import type { ChatsState } from '../domain/chat-state.ts';
import { emptyGroupState, serializeGroupState, withGroupThread } from '../domain/group-state.ts';
import { SCANNED_PDF_NOTE } from '../domain/kb-document.ts';
import { emptyMailboxState, serializeMailboxState } from '../domain/mail-state.ts';
import type { ThreadRecord } from '../domain/mail-state.ts';
import { err, ok } from '../domain/result.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake, FilesFakeSeed } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { CONV, THREAD_FOLDER } from '../test-helpers/thread-harness.ts';
import { createBringPictures, syncAfter } from './bring-pictures.ts';
import type { BringPictures, BringPicturesDeps } from './bring-pictures.ts';
import type { EmbeddedImage } from './ports/drive-reader.ts';

const STATE = 'kb/Mailbox/.sync-state.json';
const HERE = `kb/Mailbox/threads/${THREAD_FOLDER}`;
const PICTURE: EmbeddedImage = { path: 'xl/media/image1.png', bytes: new Uint8Array([1, 2]) };
const SECTION = (name: string): string => `\n\n## Images\n\n![image-01.png](./${name}.media/image-01.png)\n`;

type Local = Pick<BringPicturesDeps, 'localImages' | 'localMarkdown'>;

const GIVES: Local = { localImages: async () => ok([PICTURE]), localMarkdown: async () => err({ kind: 'unrenderable', message: 'no text layer' }) };

// Each file of the disk that was read, beside the pass itself.
const passOver = (files: FilesFake, local: Partial<Local> = {}): { readonly pass: BringPictures; readonly read: string[] } => {
  const read: string[] = [];
  const { localImages, localMarkdown } = { ...GIVES, ...local };
  const pass = createBringPictures({
    files,
    logger: createLoggerFake(),
    localImages: async (path) => {
      read.push(`images:${path}`);
      return localImages(path);
    },
    localMarkdown: async (path) => {
      read.push(`text:${path}`);
      return localMarkdown(path);
    },
  });
  return { pass, read };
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

const holding = (texts: Readonly<Record<string, string>>, seed: FilesFakeSeed = {}): FilesFake =>
  createFilesFake({ ...seed, texts: { [STATE]: mailboxState(Object.keys(texts)), ...texts } });

const stateOf = (files: FilesFake, path = STATE): unknown => JSON.parse(files.written.get(path) ?? '');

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

    await passOver(files, { localImages: async () => err({ kind: 'permanent', message: 'broken' }) }).pass.mailbox(STATE);

    expect(files.written.get(`${BOOK}.md`)).toBe(CARD);
    expect(stateOf(files)).toMatchObject({ picturesBrought: true });
  });

  it.each([
    ['the picture', { failByteWritesMatching: '.media/' }],
    ['the card', { failWritesMatching: 'Costs.xlsx.md' }],
  ])('is tried again by the next run when the disk refused %s', async (_, seed) => {
    const files = holding({ [BOOK]: 'raw', [`${BOOK}.md`]: CARD }, seed);
    await passOver(files).pass.mailbox(STATE);
    const later = createFilesFake({ texts: Object.fromEntries(files.written) });
    await passOver(later).pass.mailbox(STATE);

    expect(stateOf(files)).not.toHaveProperty('picturesBrought');
    expect(later.written.get(`${BOOK}.md`)).toContain('## Images');
    expect(stateOf(later)).toMatchObject({ picturesBrought: true });
  });

  it('gets no second section when a killed run wrote the card and not the state', async () => {
    const files = holding({ [BOOK]: 'raw', [`${BOOK}.md`]: `${CARD.trimEnd()}${SECTION('Costs.xlsx')}` });

    await passOver(files).pass.mailbox(STATE);

    expect(files.written.get(`${BOOK}.md`)?.split('## Images')).toHaveLength(2);
    expect(stateOf(files)).toMatchObject({ threads: { t1: { files: [BOOK, `${BOOK}.md`, `${BOOK}.media/image-01.png`] } } });
  });
});

describe('the card of a PDF that says it has no text layer', () => {
  it('gets the text when the PDF on the disk has one', async () => {
    const files = holding({ [SCAN]: 'raw', [`${SCAN}.md`]: SCAN_CARD });
    const { pass, read } = passOver(files, { localMarkdown: async () => ok('The text.\n') });

    await pass.mailbox(STATE);

    expect(files.written.get(`${SCAN}.md`)).toBe('# Scan\n\nThe text.\n');
    expect(read).toEqual([`text:${SCAN}`]);
  });

  it('says that a password closes it when that is so', async () => {
    const files = holding({ [SCAN]: 'raw', [`${SCAN}.md`]: SCAN_CARD });

    await passOver(files, { localMarkdown: async () => err({ kind: 'protected', message: 'locked' }) }).pass.mailbox(STATE);

    expect(files.written.get(`${SCAN}.md`)).toContain('protected by a password');
    expect(files.written.get(`${SCAN}.md`)).not.toContain(SCANNED_PDF_NOTE);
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

  it('one of a state that is missing or cannot be read, which stays as it is', async () => {
    const broken = createFilesFake({ texts: { [STATE]: '{' } });
    await passOver(broken).pass.mailbox(STATE);
    const none = createFilesFake();
    await passOver(none).pass.mailbox(STATE);

    expect(broken.writeLog).toStrictEqual([]);
    expect(none.writeLog).toStrictEqual([]);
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

  it('but no chat filed in a zone that this computer does not know', async () => {
    const files = chatsIn('Nowhere/Land');

    await passOver(files).pass.chats(CHATS);

    expect(files.writeLog).toStrictEqual([]);
  });
});

describe('a sync with its pictures brought first', () => {
  const order = async (dryRun: boolean): Promise<ReadonlyArray<string>> => {
    const done: string[] = [];
    const brought = async (): Promise<void> => {
      done.push('pictures');
    };
    await syncAfter({ dryRun }, brought, async () => done.push('sync'));
    return done;
  };

  it('brings them before it, and not in a dry run', async () => {
    expect(await order(false)).toEqual(['pictures', 'sync']);
    expect(await order(true)).toEqual(['sync']);
  });
});
