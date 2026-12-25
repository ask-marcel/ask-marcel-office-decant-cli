import { afterAll, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { commands } from '@ask-marcel/office-read';
import { isDamagedPdf, isUnopenedZip } from '../domain/kb-document.ts';
import { readMime } from '../domain/mime.ts';
import type { LostPicture } from '../domain/notebook-pictures.ts';
import { err, ok } from '../domain/result.ts';
import type { Result } from '../domain/result.ts';
import { LOCKED_DOC, LOCKED_OFFICE_FILE } from '../test-helpers/locked-office-files.ts';
import { savedMailText } from '../use-cases/saved-mail-text.ts';
import { createBunSpawn, createChildConversion } from './convert-in-child.ts';
import { createDriveReaderFromApi, createMarcelCall, textFrom } from './drive-reader-marcel.ts';
import type { GraphErrorShape, MarcelApi, MarcelCommand } from './drive-reader-marcel.ts';
import { createHtmlToMarkdown } from './html-to-markdown.ts';
import { createMailReaderFromCall } from './mail-reader-marcel.ts';
import { createNotebookReaderFromCall } from './notebook-reader-marcel.ts';
import { createTeamReaderFromCall } from './team-reader-marcel.ts';

// The words and the fields that the readers of this folder look for in an answer of the library, taken from
// the real commands on a graph of this file. A new version of the library that says one in another way fails
// here, where a test with a made-up answer still passes. No request leaves this computer.
type Answer = Result<unknown, GraphErrorShape>;
type Answers = Readonly<Record<string, unknown>>;

const V1 = 'https://graph.microsoft.com/v1.0';

const refusal = (status: number, message: string): Answer => err({ type: 'api_error', status, message });

const isRefusal = (value: unknown): value is Answer => typeof value === 'object' && value !== null && 'ok' in value;

// A graph that answers a path by its start, the longest one that fits, and keeps what it was asked.
const apiOf = (answers: Answers, asked: string[] = []): MarcelApi => {
  const answer = async (path: string): Promise<Answer> => {
    asked.push(path);
    const start = Object.keys(answers)
      .filter((one) => path.startsWith(one))
      .toSorted((left, right) => right.length - left.length)[0];
    if (start === undefined) return refusal(404, `nothing at ${path}`);
    const found = answers[start];
    return isRefusal(found) ? found : ok(found);
  };
  return {
    graph: { get: answer, getBinary: answer, fetchUrl: answer, post: answer },
    fs: {},
    commands: commands as Readonly<Partial<Record<string, MarcelCommand>>>,
    sleep: async () => undefined,
  };
};

// A zip of one file, with no compression.
const zipOf = (name: string, text: string): Buffer => {
  const [title, bytes] = [Buffer.from(name), Buffer.from(text)];
  const head = Buffer.alloc(26);
  head.writeUInt16LE(20, 0);
  head.writeUInt32LE(Bun.hash.crc32(bytes), 10);
  head.writeUInt32LE(bytes.length, 14);
  head.writeUInt32LE(bytes.length, 18);
  head.writeUInt16LE(title.length, 22);
  const local = Buffer.concat([Buffer.from('PK\u0003\u0004'), head, title, bytes]);
  const listed = Buffer.concat([Buffer.from('PK\u0001\u0002'), Buffer.from([20, 0]), head, Buffer.alloc(14), title]);
  const end = Buffer.alloc(18);
  end.writeUInt16LE(1, 4);
  end.writeUInt16LE(1, 6);
  end.writeUInt32LE(listed.length, 8);
  end.writeUInt32LE(local.length, 12);
  return Buffer.concat([local, listed, Buffer.from('PK\u0005\u0006'), end]);
};

const scratch = mkdtempSync(join(tmpdir(), 'ask-marcel-office-sync-words-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe('a file as the child process converts it', () => {
  const FILE = '/drives/b!1/items/01A';
  const NO_ZIP = new TextEncoder().encode('no file of Office');

  const read = async (name: string, bytes: Uint8Array): Promise<unknown> => {
    const body = { contentType: 'application/octet-stream', size: bytes.byteLength, base64: Buffer.from(bytes).toString('base64') };
    const child = createChildConversion({ spawn: createBunSpawn(), timeoutMs: 60_000, scratch });
    const api = apiOf({ [FILE]: { id: '01A', name, size: bytes.byteLength }, [`${FILE}/content`]: body });
    return createDriveReaderFromApi({ ...api, convertBytes: child.bytes }).markdown({ driveId: 'b!1', itemId: '01A' });
  };

  it.each([
    ['Contract.docx', LOCKED_OFFICE_FILE],
    ['Deck.pptx', LOCKED_OFFICE_FILE],
    ['Budget.xlsx', LOCKED_OFFICE_FILE],
    ['Letter.doc', LOCKED_DOC],
  ])(
    '%s that a password closes is protected, and neither damaged nor full of noise',
    async (name, bytes) => {
      expect(await read(name, bytes)).toMatchObject({ ok: false, error: { kind: 'protected' } });
    },
    60_000
  );

  it.each([
    ['Contract.docx', 'transient'],
    ['Deck.pptx', 'permanent'],
    ['Letter.doc', 'transient'],
  ])(
    '%s that is damaged says that it arrived',
    async (name, kind) => {
      expect(await read(name, NO_ZIP)).toMatchObject({ ok: false, error: { kind, message: expect.stringMatching(/^the file arrived, but it could not be converted: /) } });
    },
    60_000
  );
});

describe('what the library leaves out of the text of a file', () => {
  const ROWS = Array.from({ length: 10_001 }, (_, row) => `${row},a,b,c,d,e`).join('\n');
  const PAGE = '<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>';
  const SCAN = `%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj${PAGE}endobj\ntrailer<</Size 4/Root 1 0 R>>\n%%EOF`;
  const part = (name: string, base64: string): string =>
    `--B\r\nContent-Type: application/octet-stream; name="${name}"\r\nContent-Disposition: attachment; filename="${name}"\r\nContent-Transfer-Encoding: base64\r\n\r\n${base64}\r\n`;
  const base64Of = (text: string): string => Buffer.from(text).toString('base64');
  const parts = [part('Logo.png', 'iVBORw0KGgo='), part('Deck.ppt', '0M8R4KGxGuE='), part('Scan.pdf', base64Of(SCAN)), part('Seats.csv', base64Of(ROWS))].join('');
  const MAIL = `From: jane@example.com\r\nSubject: Files\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary="B"\r\n\r\n--B\r\nContent-Type: text/plain\r\n\r\nSee files.\r\n${parts}--B--\r\n`;
  const WHERE = 'Open it in the mail or the archive that it came in.';

  it('is said in plain words, with no option and no command of the library', async () => {
    const child = createChildConversion({ spawn: createBunSpawn(), timeoutMs: 60_000, scratch });
    const text = textFrom(await child.bytes(new TextEncoder().encode(MAIL), 'Files.eml', {}));

    expect(text.ok && text.value.split('\n').filter((line) => line.startsWith('_'))).toEqual([
      `_This png file is a picture, so it has no text here. ${WHERE}_`,
      `_The text of an old PowerPoint file (ppt) cannot be read here. ${WHERE}_`,
      `_This PDF has no text layer: its pages are pictures. ${WHERE}_`,
      '_This sheet is too large for this note: about 60,006 cells (10,001 rows, 6 columns). Open the file itself to read it._',
    ]);
    expect(text.ok && text.value).not.toMatch(/--|`/);
  }, 60_000);
});

// A mail that is a file quotes mails that no other note has.
describe('the earlier mails that a mail kept as a file quotes', () => {
  const quoting = (earlier: string): string => `<p>Yes, the barn.</p><div id="divRplyFwdMsg"><b>From:</b> Sam<br><b>Sent:</b> Monday</div><p>${earlier}</p>`;
  const mail = (earlier: string): Uint8Array =>
    new TextEncoder().encode(`From: jane@example.com\r\nSubject: Re: Venue\r\nMIME-Version: 1.0\r\nContent-Type: text/html; charset=utf-8\r\n\r\n${quoting(earlier)}`);
  // Venue.eml, a mail as above, in a zip.
  const ZIP = Buffer.from(
    'UEsDBBQAAAAAAAAAIQDhfTel2wAAANsAAAAJAAAAVmVudWUuZW1sRnJvbTogamFuZUBleGFtcGxlLmNvbQ0KU3ViamVjdDogUmU6IFZlbnVlDQpNSU1FLVZlcnNpb246IDEuMA0KQ29udGVudC1UeXBlOiB0ZXh0L2h0bWw7IGNoYXJzZXQ9dXRmLTgNCg0KPHA+WWVzLCB0aGUgYmFybi48L3A+PGRpdiBpZD0iZGl2UnBseUZ3ZE1zZyI+PGI+RnJvbTo8L2I+IFNhbTxicj48Yj5TZW50OjwvYj4gTW9uZGF5PC9kaXY+PHA+SXMgdGhlIGJhcm4gZnJlZT88L3A+UEsBAhQDFAAAAAAAAAAhAOF9N6XbAAAA2wAAAAkAAAAAAAAAAAAAAIABAAAAAFZlbnVlLmVtbFBLBQYAAAAAAQABADcAAAACAQAAAAA=',
    'base64'
  );
  const FILE = '/me/messages/m1/attachments/a1';

  const child = createChildConversion({ spawn: createBunSpawn(), timeoutMs: 60_000, scratch });

  const attached = async (answers: Answers): Promise<string> => {
    const read = await createMailReaderFromCall(createMarcelCall(apiOf(answers)), child.bytes).attachmentMarkdown('m1', 'a1');
    return read.ok ? read.value : read.error.message;
  };
  const base64Of = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64');

  it('are in the text of a saved mail, however long they are', async () => {
    const saved = mail(`Is the barn free? ${'All of the guests. '.repeat(100_000)}The end.`);
    const text = await attached({ [FILE]: { '@odata.type': '#microsoft.graph.fileAttachment', id: 'a1', name: 'Venue.eml', contentBytes: base64Of(saved) } });

    expect(text).toContain('Yes, the barn.');
    expect(text).toContain('Is the barn free?');
    expect(text).toContain('The end.');
    expect(text).not.toContain('Quoted reply chain');
  }, 60_000);

  it('are in the text of a mail attached to a mail', async () => {
    const attachment = { '@odata.type': '#microsoft.graph.itemAttachment', id: 'a1', name: 'Re: Venue' };
    const source = mail('Is the barn free?');
    const text = await attached({
      [FILE]: attachment,
      [`${FILE}?$expand`]: { ...attachment, item: { '@odata.type': '#microsoft.graph.message', subject: 'Re: Venue' } },
      [`${FILE}/$value`]: { contentType: 'message/rfc822', size: source.byteLength, base64: base64Of(source) },
    });

    expect(text).toContain('Is the barn free?');
    expect(text).not.toContain('Quoted reply chain');
  }, 60_000);

  it('are in the text of a mail in a zip', async () => {
    const path = join(scratch, 'Venue.zip');
    await Bun.write(path, ZIP);
    const api = apiOf({});
    const local = { ...api.commands['convert-local-file-to-markdown'], executeLocal: async (_fs: unknown, params: Record<string, string>): Promise<Answer> => child.path(params) };
    const entries = await createDriveReaderFromApi({ ...api, commands: { 'convert-local-file-to-markdown': local as MarcelCommand } }).localArchive(path);

    expect(entries.ok && entries.value[0]?.text).toContain('Is the barn free?');
  }, 60_000);
});

describe('a web page that is too large to keep its form', () => {
  const LACKS = /^_This page is too large to keep its form in this note: /;
  const pageOf = (rows: number): string => `<html><body><a href="https://example.com/venues">Venues</a><p>${'Venue '.repeat(rows)}</p></body></html>`;
  const LARGE = pageOf(200_000);
  const child = createChildConversion({ spawn: createBunSpawn(), timeoutMs: 60_000, scratch });

  it.each([
    ['says what its note lacks', LARGE, true],
    ['and one under the limit says nothing, for it has its links', pageOf(10), false],
  ])(
    '%s',
    async (_name, page, lacks) => {
      const text = textFrom(await child.bytes(new TextEncoder().encode(page), 'Venues.html', {}));

      expect(text.ok && LACKS.test(text.value)).toBe(lacks);
      expect(text.ok && text.value.includes('https://example.com/venues')).toBe(!lacks);
    },
    60_000
  );

  it('is called a mail when it is the text of one', async () => {
    const text = textFrom(await child.bytes(new TextEncoder().encode(LARGE), 'mail.html', {}), 'mail');

    expect(text.ok && text.value).toMatch(/^_This mail is too large to keep its form in this note: /);
  }, 60_000);

  it('is called a mail in the note of a saved mail, below its head', async () => {
    const mail = readMime(`Subject: Venues\r\nContent-Type: text/html\r\n\r\n${LARGE}`);
    const text = await savedMailText(mail, createHtmlToMarkdown(child.bytes));

    expect(text).toMatch(/^\*\*Subject:\*\* Venues\n\n_This mail is too large to keep its form in this note: /);
    expect(text).toContain('Venue Venue');
    expect(text).not.toContain('<p>');
  }, 60_000);

  it('says it in a zip as well', async () => {
    const path = join(scratch, 'Page.zip');
    await Bun.write(path, zipOf('Venues.html', LARGE));
    const api = apiOf({});
    const local = { ...api.commands['convert-local-file-to-markdown'], executeLocal: async (_fs: unknown, params: Record<string, string>): Promise<Answer> => child.path(params) };
    const entries = await createDriveReaderFromApi({ ...api, commands: { 'convert-local-file-to-markdown': local as MarcelCommand } }).localArchive(path);

    expect(entries.ok && entries.value[0]?.text).toMatch(LACKS);
  }, 60_000);
});

describe('a zip that does not open', () => {
  it('is told by the words of the library, damaged or cut', async () => {
    const whole = zipOf('Plan.txt', 'The plan.');
    const child = createChildConversion({ spawn: createBunSpawn(), timeoutMs: 60_000, scratch });
    const answers: unknown[] = [];
    for (const bytes of [Buffer.from('no zip at all'), whole.subarray(0, whole.length - 30), whole]) {
      const path = join(scratch, 'Papers.zip');
      await Bun.write(path, bytes);
      const read = await child.path({ path });
      answers.push(read.ok ? 'opens' : isUnopenedZip(String(read.error.message)));
    }

    expect(answers).toEqual([true, true, 'opens']);
  }, 60_000);
});

describe('a PDF that is damaged', () => {
  it('is told from a scanned one by the words of the library', async () => {
    const bytes = { contentType: 'application/pdf', size: 8, base64: Buffer.from('%PDF-1.7').toString('base64') };
    const api = apiOf({ '/drives/b!1/items/01A': { id: '01A', name: 'Plan.pdf', size: 8 }, '/drives/b!1/items/01A/content': bytes });

    const read = await createDriveReaderFromApi(api).markdown({ driveId: 'b!1', itemId: '01A' });

    expect(read).toMatchObject({ ok: false, error: { kind: 'unrenderable' } });
    expect(!read.ok && isDamagedPdf(read.error.message)).toBe(true);
  });
});

describe('a post of a channel', () => {
  const POST = '/teams/t/channels/c/messages/p';
  const root = { id: 'p', createdDateTime: '2026-09-10T08:00:00Z', from: { user: { displayName: 'Jane Doe' } }, body: { contentType: 'html', content: '<p>Three options</p>' } };
  const post = async (answers: Answers): Promise<unknown> => createTeamReaderFromCall(createMarcelCall(apiOf({ [POST]: root, ...answers }))).postMarkdown('t', 'c', 'p');

  it('is refused when its replies are refused', async () => {
    expect(await post({ [`${POST}/replies`]: refusal(403, 'Access denied') })).toMatchObject({
      ok: false,
      error: { kind: 'permanent', message: 'its replies could not be read: Access denied' },
    });
  });

  it('says how many replies it holds when it has more than the library reads', async () => {
    const page = { value: [{ ...root, id: 'r' }], '@odata.nextLink': `${V1}${POST}/replies?$skiptoken=more` };

    expect(await post({ [`${POST}/replies`]: page })).toMatchObject({ ok: true, value: { newestReplies: 10 } });
  });

  it('with a pasted picture says that the picture is in Teams, and names no option of the library', async () => {
    const picture = { contentType: 'html', content: `<p>The plan</p><img src="${V1}${POST}/hostedContents/1/$value" alt="plan">` };

    const read = await post({ [POST]: { ...root, body: picture }, [`${POST}/replies`]: { value: [{ ...root, id: 'r', body: picture }] } });

    expect(read).toMatchObject({
      ok: true,
      value: expect.stringMatching(/The plan[^]*\[image: a picture is in this post, open it in Teams\][^]*The plan[^]*\[image: a picture is in this post, open it in Teams\]/),
    });
    expect(read).toMatchObject({ value: expect.not.stringContaining('--') });
  });
});

describe('a page of a notebook', () => {
  it('names each picture that is not in its text, with the answer of Microsoft', async () => {
    const pictureAt = (id: string): string => `/me/onenote/resources/${id}/$value`;
    const text = ['r1', 'r2', 'r3'].map((id) => `<img src="${V1}${pictureAt(id)}" alt="plan">`).join('');
    const api = apiOf({
      '/me/onenote/pages/1-p/content': { contentType: 'text/html', size: text.length, text },
      [pictureAt('r1')]: refusal(403, 'Access denied'),
      [pictureAt('r2')]: { contentType: 'image/png', size: 3_000_000, base64: 'AA==' },
      [pictureAt('r3')]: { contentType: 'application/pdf', size: 1, base64: 'AA==' },
    });
    const lost: LostPicture[] = [];

    await createNotebookReaderFromCall(createMarcelCall(api)).pageMarkdown({ id: 'n', name: 'Notes', webUrl: '', site: undefined }, '1-p', (picture) => lost.push(picture));

    expect(lost).toEqual([{ reason: 'refused', answer: 'permanent: Access denied', status: 403 }, { reason: 'too-large' }, { reason: 'not-a-picture' }]);
  });
});

describe('the links of a mail', () => {
  it('that were refused are asked for by themselves, and those after the last one the library opens are counted', async () => {
    const urls = Array.from({ length: 101 }, (_, at) => `https://tenant.sharepoint.com/sites/a/file${String(at)}.docx`);
    const content = urls.map((url) => `<a href="${url}">file</a>`).join(' ');
    const asked: string[] = [];
    const api = apiOf({ '/me/messages/m': { subject: 'Plan', body: { contentType: 'html', content } }, '/shares/': refusal(403, 'Access denied') }, asked);

    const links = await createMailReaderFromCall(createMarcelCall(api)).sharepointLinks('m');
    if (!links.ok) throw new Error(links.error.message);

    const opened = links.value.length - 1;
    expect(links.value[0]).toMatchObject({ url: urls[0], error: { kind: 'permanent', status: 403 } });
    expect(links.value.at(-1)).toMatchObject({ name: `links after the first ${String(opened)} (${String(101 - opened)})` });
    expect(asked.filter((path) => path.startsWith('/shares/'))).toHaveLength(2 * opened);
  });
});

describe('the list of sites', () => {
  it('comes with the ways that were refused beside it, when others gave their sites', async () => {
    const shared = { id: 'b!1', name: 'Documents', driveType: 'documentLibrary', webUrl: 'https://tenant.sharepoint.com/sites/a/Shared%20Documents' };
    const api = apiOf({
      '/me/': { value: [] },
      '/me/drives': { value: [shared] },
      '/me/joinedTeams': refusal(503, 'Graph is busy'),
      '/search/query': { value: [{ hitsContainers: [{ hits: [], total: 0, moreResultsAvailable: false }] }] },
      '/sites/tenant.sharepoint.com:/sites/a': { id: 's', displayName: 'Contoso', webUrl: 'https://tenant.sharepoint.com/sites/a' },
    });
    const refused: string[] = [];

    const sites = await createDriveReaderFromApi(api).listSites((part, error) => refused.push(`${part.name}: ${error.kind}`));

    expect(sites).toEqual({ ok: true, value: [{ id: 's', name: 'Contoso', webUrl: 'https://tenant.sharepoint.com/sites/a' }] });
    expect(refused).toEqual(['sites of your teams: transient']);
  });
});

describe('the people of a site', () => {
  const people = (name: string): object => ({ id: name, displayName: name, mail: '', userType: 'Member' });
  const GROUP = { '/sites/s/drive': { id: 'd', owner: { group: { id: 'g', displayName: 'Northwind', email: 'team@example.com' } } }, '/drives/d/root/permissions': { value: [] } };
  const GRANTS = { '/sites/s/drive/root/permissions': { value: [] } };

  it('come whole when the group has more than the library reads, and the note no longer says that they are cut', async () => {
    const answers = {
      ...GROUP,
      ...GRANTS,
      '/groups/g/owners': { value: [people('Ann')] },
      '/groups/g/members': { value: [people('Bob')], '@odata.nextLink': `${V1}/groups/g/members-2` },
      '/groups/g/members-2': { value: [people('Dan')] },
    };

    const members = await createDriveReaderFromApi(apiOf(answers)).members('s');

    expect(members.ok && members.value.members.map(({ name }) => name)).toEqual(['Bob', 'Dan']);
    expect(members.ok && members.value.note).not.toContain('are listed.');
  });

  it('are refused when a later page of the owners is, and are never a short list that looks whole', async () => {
    const answers = {
      ...GROUP,
      ...GRANTS,
      '/groups/g/owners': { value: [people('Ann')], '@odata.nextLink': `${V1}/groups/g/owners-2` },
      '/groups/g/owners-2': refusal(403, 'Access denied'),
      '/groups/g/members': { value: [people('Bob')] },
    };

    expect(await createDriveReaderFromApi(apiOf(answers)).members('s')).toMatchObject({ ok: false, error: { kind: 'permanent', status: 403, message: 'Access denied' } });
  });
});
