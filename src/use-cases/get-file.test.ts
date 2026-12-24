import { describe, expect, it } from 'bun:test';
import type { DriveItem } from '../domain/drive-item.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createDriveReaderFake } from '../test-helpers/drive-reader-fake.ts';
import type { DriveReaderSeed } from '../test-helpers/drive-reader-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import type { FilesFake, FilesFakeSeed } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import { createConvertFile } from './convert-file.ts';
import { createGetFile } from './get-file.ts';
import type { Got } from './get-file.ts';
import type { Result } from '../domain/result.ts';
import type { StepError } from './ports/step-error.ts';

const LINK = 'https://contoso.sharepoint.com/sites/Pepco/Shared%20Documents/Operations/QBR.docx';
const FILE = { driveId: 'b!one', itemId: '01QBR' };

const item = (over: Partial<DriveItem> = {}): DriveItem => ({
  id: '01QBR',
  name: 'QBR.docx',
  kind: 'file',
  size: 4096,
  path: 'Operations/QBR.docx',
  lastModified: '2026-11-12T09:31:00Z',
  cTag: 'c1',
  webUrl: 'https://contoso.sharepoint.com/sites/Pepco/_layouts/15/Doc.aspx?sourcedoc=%7B1%7D&file=QBR.docx',
  ...over,
});

// The root of the library, whose address names the site and the library.
const LIBRARY = item({ id: 'root', name: 'root', kind: 'folder', path: '', webUrl: 'https://contoso.sharepoint.com/sites/Pepco/Shared%20Documents' });

// The room a path keeps free past the name, for the rest of what a conversion writes there.
const ROOM_TO_WRITE = 28;
// A budget that holds this name in this folder, and not one character more.
const justFits = (folder: string, name: string): number => folder.length + 1 + name.length + ROOM_TO_WRITE;

const get = async (
  seed: DriveReaderSeed = {},
  maxBytes = 50 * 1024 * 1024,
  pathBudget?: number,
  filesSeed: FilesFakeSeed = {}
): Promise<{ got: Result<Got, StepError>; files: FilesFake; reader: ReturnType<typeof createDriveReaderFake> }> => {
  const files = createFilesFake(filesSeed);
  const reader = createDriveReaderFake({ links: { [LINK]: FILE }, items: { '01QBR': item(), root: LIBRARY }, markdown: { '01QBR': '# Quarterly review' }, ...seed });
  const convertFile = createConvertFile({ reader, files, clock: createClockFake(), logger: createLoggerFake(), progress: createProgressFake(), pathBudget });
  const getFile = createGetFile({ drive: reader, convertFile, kbRoot: 'kb', pathBudget });
  return { got: await getFile({ url: LINK, maxBytes }), files, reader };
};

describe('getting one file by its address', () => {
  it('the file is found from its address alone, converted under the site and library it sits in, and its note is named', async () => {
    const { got, files, reader } = await get();

    expect(got).toEqual({ ok: true, value: { path: 'kb/Picked/Files/Pepco/Shared Documents/Operations/QBR.docx.md' } });
    expect(files.written.get('kb/Picked/Files/Pepco/Shared Documents/Operations/QBR.docx.md')).toContain('# Quarterly review');
    expect(reader.calls.slice(0, 2)).toEqual([`fromLink:${LINK}`, 'item:01QBR']);
  });

  it('a file of a library whose address cannot be read goes under a folder named from the drive, so it still lands', async () => {
    const { got } = await get({ items: { '01QBR': item() } });

    expect(got.ok && got.value.path).toMatch(/^kb\/Picked\/Files\/drive-[0-9a-f]{10}\/Operations\/QBR\.docx\.md$/);
  });

  it('getting a file leaves no record a later update would read as a synced source', async () => {
    const { files } = await get();

    expect([...files.written.keys()].filter((path) => path.endsWith('.sync-state.json') || path.endsWith('.sync-cursor.json'))).toHaveLength(0);
  });

  it('an address that points at a folder is refused, with what to give', async () => {
    const { got, files } = await get({ items: { '01QBR': item({ kind: 'folder', name: 'Operations' }), root: LIBRARY } });

    expect(got).toEqual({ ok: false, error: { step: 'readFile', cause: 'not-a-file', message: 'this address is a folder: give the address of one file' } });
    expect(files.written.size).toBe(0);
  });

  it('an address Graph cannot resolve fails naming the step and what Graph said', async () => {
    const { got } = await get({ links: {} });

    expect(got).toEqual({
      ok: false,
      error: {
        step: 'resolveAddress',
        cause: 'permanent',
        message: `no file is at this address, or you cannot open it: check the address, or ask its owner for access (Graph: no file at ${LINK})`,
      },
    });
  });

  // Graph says the same thing for a file that is not there and for one the user may not open, and it
  // says it in its own words. The words stay, after a sentence a user can act on.
  it('an address that leads to no file, or to a file the user cannot open, says so and keeps what Graph said', async () => {
    const graph = 'sharesAccessDenied: The system cannot find the file specified. (Exception from HRESULT: 0x80070002)';
    const { got } = await get({ failWith: { kind: 'permanent', status: 403, message: graph } });

    expect(got).toEqual({
      ok: false,
      error: {
        step: 'resolveAddress',
        cause: 'permanent',
        message: `no file is at this address, or you cannot open it: check the address, or ask its owner for access (Graph: ${graph})`,
      },
    });
  });

  it('an address that fails for a moment keeps what Graph said, since a new try can work', async () => {
    const { got } = await get({ failWith: { kind: 'transient', message: 'Graph is busy' } });

    expect(got).toEqual({ ok: false, error: { step: 'resolveAddress', cause: 'transient', message: 'Graph is busy' } });
  });

  it('a file that cannot be read once found fails naming the step', async () => {
    const { got } = await get({ failItemReads: { '01QBR': { kind: 'permanent', message: 'access denied' } } });

    expect(got).toEqual({ ok: false, error: { step: 'readFile', cause: 'permanent', message: 'access denied' } });
  });

  it('a file larger than the limit is not converted, and the answer says why', async () => {
    const { got, files } = await get({}, 1024);

    expect(got.ok).toBe(false);
    expect(got.ok === false && got.error).toMatchObject({ step: 'convert', cause: 'too-large' });
    expect(files.written.size).toBe(0);
  });

  it('a file whose conversion fails says what failed', async () => {
    const { got } = await get({ failItems: { '01QBR': { kind: 'permanent', message: 'locked' } } });

    expect(got.ok === false && got.error).toMatchObject({ step: 'convert', cause: 'failed' });
  });

  // A sync report drops the kind of a Graph error. A get says the same words.
  it('a file whose conversion is stopped says why in the words of a sync report, with no kind of error in front', async () => {
    const { got } = await get({ failItems: { '01QBR': { kind: 'permanent', message: 'the conversion took longer than 1 s and was stopped' } } });

    expect(got).toEqual({ ok: false, error: { step: 'convert', cause: 'failed', message: 'the conversion took longer than 1 s and was stopped' } });
  });

  // Windows answers a path too long with ENOENT, and the write adds the path and its length. A get
  // in a long export folder is not refused at the start: this message is what it gets instead.
  it('a file whose note is too long for Windows fails at convert, with the path and the length the write gave', async () => {
    const tooLong = "ENOENT: no such file or directory, open 'kb/Picked/Files/Pepco/QBR.docx.md.~1a2b3c' (the path has 268 characters, and Windows accepts at most 259)";
    const { got } = await get({}, undefined, undefined, { failWriteWith: { kind: 'write-failed', path: 'kb/Picked/Files/Pepco/QBR.docx.md', message: tooLong } });

    expect(got).toEqual({ ok: false, error: { step: 'convert', cause: 'failed', message: `write-failed: ${tooLong}` } });
  });

  it('a spreadsheet is answered with its note, not the copy of the workbook kept beside it', async () => {
    const book = item({ name: 'Budget.xlsx', path: 'Operations/Budget.xlsx' });
    const { got } = await get({ items: { '01QBR': book, root: LIBRARY } });

    expect(got).toEqual({ ok: true, value: { path: 'kb/Picked/Files/Pepco/Shared Documents/Operations/Budget.xlsx.md' } });
  });

  it('the note of a picked file names Picked as its site', async () => {
    const { files } = await get();

    expect(files.written.get('kb/Picked/Files/Pepco/Shared Documents/Operations/QBR.docx.md')).toContain('\nsite: Picked\n');
  });
});

// A picked file sits under every folder it has in its library. In a folder deep enough that its name
// would be cut, the folders give way to the name, since the name is what a reader looks for.
describe('getting one file from deep in its library', () => {
  const LIBRARY_FOLDER = 'kb/Picked/Files/Pepco/Shared Documents';
  const DEEP = `${'d'.repeat(100)}/${'e'.repeat(60)}`;
  const REVIEW = 'Quarterly business review for the board of directors.docx';
  const deepIn = async (over: Partial<DriveItem>, seed: DriveReaderSeed = {}): Promise<Result<Got, StepError>> =>
    (await get({ items: { '01QBR': item(over), root: LIBRARY }, ...seed }, 50 * 1024 * 1024, 259)).got;

  it('a file deep in its library lands directly under the library folder, its name whole and marked with a hash of its folders', async () => {
    const got = await deepIn({ name: REVIEW, path: `${DEEP}/${REVIEW}` });

    expect(got.ok && got.value.path.slice(LIBRARY_FOLDER.length)).toMatch(/^\/Quarterly business review for the board of directors-[0-9a-f]{8}\.docx\.md$/);
  });

  it('two files of one name in two deep folders land on two paths', async () => {
    const one = await deepIn({ name: REVIEW, path: `${DEEP}/${REVIEW}` });
    const other = await deepIn({ name: REVIEW, path: `${DEEP}x/${REVIEW}` });

    expect(one.ok && other.ok && one.value.path !== other.value.path).toBe(true);
  });

  it('a file whose path fits keeps its folders when a budget is given', async () => {
    const { got } = await get({}, 50 * 1024 * 1024, 259);

    expect(got).toEqual({ ok: true, value: { path: `${LIBRARY_FOLDER}/Operations/QBR.docx.md` } });
  });

  it('a saved email deep in its library lands under the library folder as well, its note in the folder named for it', async () => {
    const name = 'Fwd Quarterly business review.eml';
    const got = await deepIn({ name, path: `${DEEP}/${name}` }, { bytes: { '01QBR': new TextEncoder().encode('Subject: Fwd\r\n\r\nthe body') } });

    expect(got.ok && got.value.path.slice(LIBRARY_FOLDER.length)).toMatch(/^\/(Fwd Quarterly business review-[0-9a-f]{8})\/\1\.eml\.md$/);
  });

  // The check read `…/second-brain-wiki.zip/scripts/wiki.mjs.md` back for a zip: the note of one member.
  it('an archive is answered with the folder it unpacked into, not the note of one member', async () => {
    const zip = item({ name: 'Livraison.zip', path: 'Operations/Livraison.zip' });
    const { got } = await get({ items: { '01QBR': zip, root: LIBRARY }, archiveEntries: [{ path: 'scripts/wiki.mjs', text: 'x' }] });

    expect(got).toEqual({ ok: true, value: { path: `${LIBRARY_FOLDER}/Operations/Livraison.zip` } });
  });

  it('a file whose path only just fits keeps its place, at the top of its library and in a folder', async () => {
    const top = await get({ items: { '01QBR': item({ path: 'QBR.docx' }), root: LIBRARY } }, 50 * 1024 * 1024, justFits(LIBRARY_FOLDER, 'QBR.docx'));
    const inFolder = await get({}, 50 * 1024 * 1024, justFits(`${LIBRARY_FOLDER}/Operations`, 'QBR.docx'));

    expect(top.got).toEqual({ ok: true, value: { path: `${LIBRARY_FOLDER}/QBR.docx.md` } });
    expect(inFolder.got).toEqual({ ok: true, value: { path: `${LIBRARY_FOLDER}/Operations/QBR.docx.md` } });
  });

  it('a saved email whose name fits its folder one time but not the two times it is written lands under the library folder', async () => {
    const folder = 'Operations/Quarterly business reviews 2026';
    const name = 'Fwd QBR.eml';
    const seed = { items: { '01QBR': item({ name, path: `${folder}/${name}` }), root: LIBRARY }, bytes: { '01QBR': new TextEncoder().encode('Subject: Fwd\r\n\r\nthe body') } };
    const { got } = await get(seed, 50 * 1024 * 1024, justFits(`${LIBRARY_FOLDER}/${folder}`, name));

    expect(got.ok && got.value.path.slice(LIBRARY_FOLDER.length)).toMatch(/^\/(Fwd QBR-[0-9a-f]{8})\/\1\.eml\.md$/);
  });

  it('two files of one name in deep folders whose names join to the same text land on two paths', async () => {
    const one = await deepIn({ name: REVIEW, path: `${'d'.repeat(100)}/${'e'.repeat(60)}/${REVIEW}` });
    const other = await deepIn({ name: REVIEW, path: `${'d'.repeat(100)}${'e'.repeat(60)}/${REVIEW}` });

    expect(one.ok && other.ok && one.value.path !== other.value.path).toBe(true);
  });
});

// The address Office gives a document names it by an id, and Graph does not resolve that address.
// The file is then looked for by its name, and the one whose own address holds the same id is it.
describe('getting one file by the address Office gives it', () => {
  const OFFICE = 'https://contoso.sharepoint.com/sites/Pepco/_layouts/15/Doc.aspx?sourcedoc=%7BAAAA1111-2222-3333-4444-555566667777%7D&file=QBR.docx&action=default';
  const other = item({
    id: '01OTHER',
    path: 'Archive/QBR.docx',
    webUrl: 'https://contoso.sharepoint.com/sites/Pepco/_layouts/15/Doc.aspx?sourcedoc=%7BBBBB1111-2222-3333-4444-555566667777%7D&file=QBR.docx',
  });
  const wanted = item({
    webUrl: 'https://contoso.sharepoint.com/sites/Pepco/_layouts/15/Doc.aspx?sourcedoc=%7Baaaa1111-2222-3333-4444-555566667777%7D&file=QBR.docx&action=default',
  });
  const named = { 'QBR.docx': [{ driveId: 'b!one', itemId: '01OTHER' }, FILE] };

  const getOffice = async (seed: DriveReaderSeed = {}): Promise<{ got: Result<Got, StepError>; reader: ReturnType<typeof createDriveReaderFake> }> => {
    const files = createFilesFake();
    const reader = createDriveReaderFake({ links: {}, named, items: { '01QBR': wanted, '01OTHER': other, root: LIBRARY }, markdown: { '01QBR': '# Quarterly review' }, ...seed });
    const convertFile = createConvertFile({ reader, files, clock: createClockFake(), logger: createLoggerFake(), progress: createProgressFake() });
    return { got: await createGetFile({ drive: reader, convertFile, kbRoot: 'kb' })({ url: OFFICE, maxBytes: 50 * 1024 * 1024 }), reader };
  };

  it('the file is found by its name, and of two files of that name the one with the same document id is taken', async () => {
    const { got, reader } = await getOffice();

    expect(got).toEqual({ ok: true, value: { path: 'kb/Picked/Files/Pepco/Shared Documents/Operations/QBR.docx.md' } });
    expect(reader.calls.slice(0, 4)).toEqual([`fromLink:${OFFICE}`, 'filesNamed:QBR.docx', 'item:01OTHER', 'item:01QBR']);
  });

  it('no file of that name with the same document id fails, saying which address to give in its place', async () => {
    const { got } = await getOffice({ named: { 'QBR.docx': [{ driveId: 'b!one', itemId: '01OTHER' }] } });

    expect(got).toEqual({
      ok: false,
      error: { step: 'resolveAddress', cause: 'not-found', message: 'no file was found for this Office address: give the address from Copy link in SharePoint or OneDrive' },
    });
  });

  it('a file of that name that cannot be read is passed over, and the search that fails ends the get', async () => {
    const passed = await getOffice({ failItemReads: { '01OTHER': { kind: 'permanent', message: 'access denied' } } });
    const unsearched = await getOffice({ failNamed: { kind: 'transient', message: 'Graph is busy' } });

    expect(passed.got.ok).toBe(true);
    expect(unsearched.got).toEqual({ ok: false, error: { step: 'resolveAddress', cause: 'transient', message: 'Graph is busy' } });
  });

  it('only the first 25 files of that name are read, so a file further down the list is not found', async () => {
    const crowd = [...Array.from({ length: 25 }, () => ({ driveId: 'b!one', itemId: '01OTHER' })), FILE];
    const { got } = await getOffice({ named: { 'QBR.docx': crowd } });

    expect(got.ok === false && got.error.cause).toBe('not-found');
  });

  it('a file of that name whose own address carries no document id is passed over', async () => {
    const plain = item({ id: '01PLAIN', path: 'Archive/QBR.docx', webUrl: 'https://contoso.sharepoint.com/sites/Pepco/Shared%20Documents/Archive/QBR.docx' });
    const seed = { named: { 'QBR.docx': [{ driveId: 'b!one', itemId: '01PLAIN' }, FILE] }, items: { '01QBR': wanted, '01PLAIN': plain, root: LIBRARY } };
    const { got } = await getOffice(seed);

    expect(got).toEqual({ ok: true, value: { path: 'kb/Picked/Files/Pepco/Shared Documents/Operations/QBR.docx.md' } });
  });
});

describe('getting one file that the source gives only in part', () => {
  const BUSY = { kind: 'throttled', message: 'slow down' } as const;
  const workbook = { '01QBR': item({ name: 'Budget.xlsx', path: 'Operations/Budget.xlsx' }), root: LIBRARY };

  it('names the note and says which part was refused', async () => {
    const { got } = await get({ items: workbook, failImages: BUSY });

    expect(got).toEqual({
      ok: true,
      value: { path: 'kb/Picked/Files/Pepco/Shared Documents/Operations/Budget.xlsx.md', lost: 'the pictures could not be read: throttled: slow down' },
    });
  });

  it('says nothing for a file that came whole, or for slides that Microsoft 365 does not render', async () => {
    const whole = await get({ items: workbook });
    const deck = await get({ items: { '01QBR': item({ name: 'QBR.pptx', path: 'Operations/QBR.pptx' }), root: LIBRARY }, failPdf: { kind: 'unrenderable', message: 'HTTP 406' } });

    expect(whole.got.ok && 'lost' in whole.got.value).toBe(false);
    expect(deck.got.ok && 'lost' in deck.got.value).toBe(false);
  });
});
