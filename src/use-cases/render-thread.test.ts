import { describe, expect, it } from 'bun:test';
import { contentHash } from '../domain/content-hash.ts';
import type { AttachmentRecord } from '../domain/mail-state.ts';
import { attachmentOf, threadOf } from '../domain/mail-state.ts';
import {
  ATTACHMENTS_STORE,
  CONV,
  INLINE_STORE,
  LINK_BODIES,
  ROOT,
  THREAD_FILE,
  THREAD_FOLDER,
  THREAD_ID,
  THREAD_RELATIVE,
  bytesOf,
  message,
  run,
  storedName,
} from '../test-helpers/thread-harness.ts';
import type { RenderThreadOutcome } from './render-thread.ts';

// The words the vault uses to say a block was read off a picture rather than typed by a person.
// Pinned here because saying it in words is the point: a `>` block alone reads as quoted mail.

describe('writing one conversation as one file', () => {
  it('the whole thread lands in a single file, filed under the day it began', async () => {
    const conversations = { [CONV]: [message({ id: 'm2', received: '2026-05-13T10:00:00Z' }), message()] };
    const { outcome, files } = await run({ reader: { conversations, bodies: { m1: 'Here is the contract.', m2: 'Agreed.' } } });

    expect(outcome).toMatchObject({ kind: 'rendered' });
    const written = files.written.get(THREAD_FILE) ?? '';
    expect(written).toContain('# Contrat Contoso');
    expect(written).toContain('Here is the contract.');
    expect(written).toContain('Agreed.');
  });

  it('the head of the file states exactly where the conversation came from', async () => {
    const conversations = { [CONV]: [message(), message({ id: 'm2', received: '2026-05-13T10:00:00Z', from: { name: 'Valerie FAIRBANKS', address: 'v@example.com' }, to: [] })] };
    const { files } = await run({ reader: { conversations, bodies: { m1: 'One.', m2: 'Two.' } } });
    const head = (files.written.get(THREAD_FILE) ?? '').split('\n---\n')[0] ?? '';

    expect(`${head}\n---`).toBe(
      [
        '---',
        `thread_id: "${THREAD_ID}"`,
        `root_message_id: "${ROOT}"`,
        'conversation_id:',
        `  - ${CONV}`,
        `source: conversation ${CONV}`,
        'site: Mailbox',
        `path: ${THREAD_RELATIVE}`,
        'subject: Contrat Contoso',
        'participants:',
        '  - Jane Doe <jane@example.com>',
        '  - Valerie FAIRBANKS <v@example.com>',
        '  - Valerie FAIRBANKS <valerie@example.com>',
        'first_message: "2026-05-12T09:31:00Z"',
        'last_message: "2026-05-13T10:00:00Z"',
        'timezone: Europe/Paris',
        'message_count: 2',
        'synced_at: "2026-07-23T14:00:00Z"',
        '---',
      ].join('\n')
    );
  });

  // The sync knows every folder by its id and hands the names over, so the note says where each
  // message sits without the render asking Graph about folders.
  it('each message names the folder it sits in, on the line under its heading', async () => {
    const conversations = { [CONV]: [message({ folderId: 'AAMk-follow', cc: [] })] };
    const { files } = await run({ reader: { conversations, bodies: { m1: 'One.' } }, folders: { 'AAMk-follow': 'To_Follow' } });

    expect(files.written.get(THREAD_FILE)).toContain('\n\nfrom jane@example.com · to valerie@example.com · folder To_Follow\n\nOne.');
  });

  // What the message index lists each message by, kept with the thread: an ordinary run writes a few
  // threads out of thousands, and the index is written whole from the state on every run.
  it('each message is recorded with the files it carried, the documents it linked to and the folder it sits in', async () => {
    const report = { url: 'https://tenant.sharepoint.com/x', driveId: 'b!one', itemId: '01ABC', name: 'Rapport.docx' };
    const conversations = {
      [CONV]: [
        message({ hasAttachments: true, folderId: 'AAMk-follow', cc: [] }),
        message({ id: 'm2', received: '2026-05-13T10:00:00Z', folderId: 'AAMk-sent', flag: 'flagged', categories: ['Blue category'], preview: 'See  the\nreport.' }),
      ],
    };
    const attachments = {
      m1: [
        { id: 'att1', name: 'Contrat.docx', contentType: 'application/vnd', size: 4096, isInline: false },
        { id: 'sig', name: 'image001.png', contentType: 'image/png', size: 100, isInline: true },
      ],
    };
    const { outcome } = await run({
      reader: { conversations, bodies: LINK_BODIES, attachments, links: { m2: [report, report] } },
      folders: { 'AAMk-follow': 'To_Follow', 'AAMk-sent': 'Sent Items' },
    });
    const records = outcome?.kind === 'rendered' ? outcome.thread.record.messages : undefined;

    expect(records?.map((record) => [record.id, record.folder, record.attachments, record.linked])).toEqual([
      ['m1', 'To_Follow', ['Contrat.docx'], []],
      ['m2', 'Sent Items', [], ['Rapport.docx']],
    ]);
    expect(records?.[1]).toMatchObject({
      flag: 'flagged',
      categories: ['Blue category'],
      preview: 'See the report.',
      to: [{ name: 'Valerie FAIRBANKS', address: 'valerie@example.com' }],
    });
  });

  // What the folder holds besides the note, so a later write can tell what it no longer holds: each
  // file an attachment produced, each card, and each linked document with its card, whether or not
  // the file behind a card came. A picture the whole mailbox shares is not the thread's to put aside.
  it('the thread record names every file the thread folder holds besides the note', async () => {
    const report = { url: 'https://tenant.sharepoint.com/x', driveId: 'b!one', itemId: '01ABC', name: 'Rapport.docx' };
    const lost = { url: 'https://tenant.sharepoint.com/y', driveId: 'b!one', itemId: '01GONE', name: 'Budget.xlsx' };
    const attachments = {
      m1: [
        { id: 'att1', name: 'Contrat.docx', contentType: 'application/vnd', size: 4096, isInline: false },
        { id: 'big', name: 'Enorme.docx', contentType: 'application/vnd', size: 60 * 1024 * 1024, isInline: false },
        { id: 'sig', name: 'image001.png', contentType: 'image/png', size: 100, isInline: true },
      ],
    };
    const item = {
      id: '01ABC',
      name: 'Rapport.docx',
      kind: 'file' as const,
      size: 4096,
      path: 'Rapport.docx',
      lastModified: '2026-05-11T08:00:00Z',
      cTag: 'c1',
      webUrl: report.url,
    };
    const { outcome } = await run({
      reader: { conversations: { [CONV]: [message({ hasAttachments: true })] }, bodies: LINK_BODIES, attachments, links: { m1: [report, lost] } },
      drive: { items: { '01ABC': item } },
    });
    const linked = `kb/Mailbox/threads/${THREAD_FOLDER}/_linked`;

    expect(outcome?.kind === 'rendered' && outcome.thread.record.files).toEqual([
      `${ATTACHMENTS_STORE}/Contrat.docx`,
      `${ATTACHMENTS_STORE}/Contrat.docx.md`,
      `${ATTACHMENTS_STORE}/Enorme.docx.md`,
      `${linked}/Budget.xlsx.md`,
      `${linked}/Rapport.docx`,
      `${linked}/Rapport.docx.md`,
    ]);
  });

  // The state is written again only when its text changes, so a thread record read back from it must
  // write the keys in the order the render wrote them, or a run with no change rewrites the file.
  it('a thread record read back from the state writes the same text the render gave it', async () => {
    const swept = message({ cc: [], folderId: 'AAMk-inbox', flag: 'notFlagged', importance: 'normal', categories: ['Blue category'], isDraft: false, preview: 'One.' });
    const { outcome } = await run({ reader: { conversations: { [CONV]: [swept] } }, folders: { 'AAMk-inbox': 'Inbox' } });
    const text = JSON.stringify(outcome?.kind === 'rendered' ? outcome.thread.record : undefined);

    expect(JSON.stringify(threadOf(JSON.parse(text)))).toBe(text);
  });

  // Named once, like its folder: the note of a thread whose first message is gone keeps its path, so a
  // link to it still works and no second note appears beside the first.
  it('a thread written again keeps the name its note was first written under, though its first message is gone', async () => {
    const reply = message({ id: 'm2', subject: 'TR: Planning Northwind', received: '2026-05-13T10:00:00Z' });
    const { outcome, files } = await run({ reader: { conversations: { [CONV]: [reply] } }, folder: THREAD_FOLDER, file: THREAD_RELATIVE });

    expect(files.written.has(THREAD_FILE)).toBe(true);
    expect(outcome?.kind === 'rendered' && outcome.thread.record.file).toBe(THREAD_RELATIVE);
    expect(files.written.get(THREAD_FILE)).toContain(`path: ${THREAD_RELATIVE}`);
  });

  // An older state can hold a record with no note path, which is the same as holding none.
  it('a thread recorded with no note path gets the name the naming rules give', async () => {
    const { files } = await run({ reader: { conversations: { [CONV]: [message()] } }, folder: THREAD_FOLDER, file: '' });

    expect(files.written.has(THREAD_FILE)).toBe(true);
  });

  it('a message in a folder the sync gave no name for is recorded with no folder name', async () => {
    const { outcome } = await run({ reader: { conversations: { [CONV]: [message({ folderId: 'AAMk-gone' })] } } });

    expect(outcome?.kind === 'rendered' && outcome.thread.record.messages?.[0]?.folder).toBe('');
  });

  it('a thread from a group inbox names that group, not the mailbox, so a reader knows where it came from', async () => {
    const conversations = { [CONV]: [message()] };
    const { files } = await run({ reader: { conversations, bodies: { m1: 'One.' } }, sourceName: 'Northwind Leadership Team' });
    const written = files.written.get(THREAD_FILE) ?? '';

    expect(written).toContain('site: Northwind Leadership Team');
    expect(written).not.toContain('site: Mailbox');
  });

  // One document per file, not a card beside an extract saying the same thing. The converter writes
  // the text at this path and the card is written over it, carrying the text forward and replacing
  // a stamp about which library it came from with the facts that matter for mail: who sent it, when,
  // and under which message.
  it('an attachment is one document, stamped with who sent it and under which message', async () => {
    const conversations = { [CONV]: [message({ hasAttachments: true })] };
    const attachments = { m1: [{ id: 'att1', name: 'Contrat.docx', contentType: 'application/vnd', size: 10, isInline: false }] };
    const { files } = await run({ reader: { conversations, attachments } });
    const written = files.written.get(`${ATTACHMENTS_STORE}/${storedName('Contrat.docx')}.md`) ?? '';

    expect(written).toContain(`attachment_of: "${THREAD_ID}"`);
    expect(written).toContain('message_id: m1');
    expect(written).toContain('sender: Jane Doe');
    expect(written).toContain('received: "2026-05-12T09:31:00Z"');
    expect(written).toContain('converted att1');
  });

  // The card tells its day where the knowledge base counts its days, as the folder it sits in does:
  // a file that arrived at 22:31 UTC on the 12th arrived on the 13th in Paris.
  it('a card says the day its file arrived in the zone of the knowledge base', async () => {
    const conversations = { [CONV]: [message({ received: '2026-05-12T22:31:00Z', hasAttachments: true })] };
    const attachments = { m1: [{ id: 'att1', name: 'Contrat.docx', contentType: 'application/vnd', size: 10, isInline: false }] };
    const { files } = await run({ reader: { conversations, attachments } });
    const card = [...files.written].find(([path]) => path.endsWith('/_attachments/Contrat.docx.md'))?.[1] ?? '';

    expect(card).toContain('Carried by Jane Doe on 2026-05-13.');
  });

  // A reply rewrites the thread, and the files it already holds stay as the run before left them:
  // read again for their address, never converted again.
  it('a thread written again for a new message converts only the files it did not hold before', async () => {
    const attachments = { m1: [{ id: 'att1', name: 'Contrat.docx', contentType: 'application/vnd', size: 10, isInline: false }] };
    const first = await run({ reader: { conversations: { [CONV]: [message({ hasAttachments: true })] }, attachments } });
    const held = first.outcome?.kind === 'rendered' ? first.outcome.thread.attachments : {};
    const conversations = { [CONV]: [message({ hasAttachments: true }), message({ id: 'm2', received: '2026-05-13T10:00:00Z' })] };

    const second = await run({ reader: { conversations, attachments }, attachments: held, files: { texts: Object.fromEntries(first.files.written) } });

    expect(second.reader.calls).toContain('attachmentBytes:att1:m1');
    expect(second.reader.calls).not.toContain('attachmentMarkdown:att1:m1');
    expect(second.files.written.get(`${ATTACHMENTS_STORE}/${storedName('Contrat.docx')}.md`)).toContain('converted att1');
  });

  it('a conversation whose body cannot be read is left for the next run rather than written half empty', async () => {
    const conversations = { [CONV]: [message()] };
    const { ok: succeeded, files } = await run({ reader: { conversations, failCalls: { messageMarkdown: { kind: 'transient', message: 'throttled' } } } });

    expect(succeeded).toBe(false);
    expect([...files.written.keys()].filter((path) => path.includes('/threads/') && !path.includes('/_attachments/'))).toHaveLength(0);
  });

  const CARDS = `kb/Mailbox/threads/${THREAD_FOLDER}/_attachments`;
  const attached = { m1: [{ id: 'att1', name: 'Contrat.docx', contentType: 'application/vnd', size: 10, isInline: false }] };

  it('each file a thread carried gets a card beside the thread, saying who sent it and where it is kept', async () => {
    const { files } = await run({ reader: { conversations: { [CONV]: [message({ hasAttachments: true })] }, attachments: attached } });
    const card = files.written.get(`${CARDS}/Contrat.docx.md`) ?? '';

    expect(card).toContain(`attachment_of: "${THREAD_ID}"`);
    expect(card).toContain('filename: Contrat.docx');
    expect(card).toContain('sender: Jane Doe');
    expect(card).toContain('converted att1');
    // A Word document is kept beside its card, and the card names it.
    expect(card).toContain('original: Contrat.docx');
  });

  // The case that decides where cards are written. The conversion is short-circuited for a content
  // the store already holds, so a card written inside it would exist only for whichever thread
  // arrived first, and every other thread would name files in its head that its folder never showed.
  // A file riding on several messages of ONE thread is converted once. Across threads it is written
  // again, which is the trade this layout makes so a folder reads without reaching into another.
  it('a file carried by two messages of a thread is written once, not once per message', async () => {
    const twice = { m1: attached.m1, m2: attached.m1 };
    const messages = [message({ hasAttachments: true }), message({ id: 'm2', received: '2026-05-13T10:00:00Z', hasAttachments: true })];
    const { files } = await run({ reader: { conversations: { [CONV]: messages }, attachments: twice } });

    // Twice, exactly: the converter puts its extract at that path and the card is written over it,
    // which is deliberate. A third write would be a second card for the file's second arrival.
    expect(files.writeLog.filter((path) => path === `${CARDS}/Contrat.docx.md`)).toHaveLength(2);
    expect(files.written.has(`${CARDS}/Contrat-2.docx.md`)).toBe(false);
  });

  // A card is a convenience, not the content. Losing one costs an entry in a folder listing, where
  // failing the thread would cost the conversation itself.
  it('a card that cannot be written is said so and leaves the thread standing', async () => {
    const {
      files,
      logger,
      ok: succeeded,
    } = await run({
      reader: { conversations: { [CONV]: [message({ hasAttachments: true })] }, attachments: attached },
      files: { failWritesMatching: '/_attachments/Contrat.docx.md' },
    });

    expect(succeeded).toBe(true);
    expect(files.written.has(THREAD_FILE)).toBe(true);
    expect(logger.calls.filter((call) => call.event === 'card.failed')).toEqual([
      { level: 'warn', event: 'card.failed', meta: { filename: 'Contrat.docx', cause: 'write-failed' } },
    ]);
  });

  // A thread carrying a dozen attachments takes minutes, and a row that never changes looks like a run
  // that stopped.
  it('each attachment is named on the conversation`s row while it is converted', async () => {
    const picture = { m1: [{ id: 'att1', name: 'rack.jpg', contentType: 'image/jpeg', size: 12, isInline: false }] };

    const { progress } = await run({ reader: { conversations: { [CONV]: [message({ hasAttachments: true })] }, attachments: picture } });

    expect(progress.details).toEqual([{ label: 'Contrat Contoso', what: 'saving rack.jpg' }]);
  });

  // A picture is kept and linked and nothing reads it, so the row does not say it is read.
  it('a picture is named as saved, and a document still as read', async () => {
    const carried = {
      m1: [
        { id: 'att1', name: 'rack.jpg', contentType: 'image/jpeg', size: 12, isInline: false },
        { id: 'att2', name: 'Devis.docx', contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', size: 12, isInline: false },
      ],
    };

    const { progress } = await run({ reader: { conversations: { [CONV]: [message({ hasAttachments: true })] }, attachments: carried } });

    expect(progress.details.map((detail) => detail.what)).toEqual(['saving rack.jpg', 'reading Devis.docx']);
  });

  it('a file kept whole as well as read names both copies in its card', async () => {
    const picture = { m1: [{ id: 'att1', name: 'rack.jpg', contentType: 'image/jpeg', size: 12, isInline: false }] };
    const { files } = await run({ reader: { conversations: { [CONV]: [message({ hasAttachments: true })] }, attachments: picture } });
    const card = files.written.get(`${CARDS}/rack.jpg.md`) ?? '';

    expect(card).toContain(`original: ${storedName('rack.jpg')}`);
  });

  // A picture shown in the body is not something the thread "carried" in the sense a card describes,
  // and no document is written for it at all: what was read off it is in the thread, under the
  // picture, where a reader is already looking. A card and a document would both say it again.
  it('a picture shown in the body is written as itself, with no document of any kind beside it', async () => {
    const pasted = [{ id: 'sig', name: 'logo.png', contentType: 'image/png', size: 64 * 1024, isInline: true, contentId: 'logo.png@01DC1234' }];
    const { files } = await run({
      reader: { conversations: { [CONV]: [message({ hasAttachments: false })] }, bodies: { m1: '\\[inline image: logo.png\\]' }, attachments: { m1: pasted } },
    });
    const written = [...files.written.keys()].filter((path) => path.endsWith('.md'));

    expect(written).toEqual([THREAD_FILE]);
  });

  const SIGNATURE = `${INLINE_STORE}/logo-3d8c205c.png`;
  const storedPicture = (): Record<string, AttachmentRecord> => ({
    [contentHash(bytesOf('sig'))]: { name: 'logo-3d8c205c.png', paths: [SIGNATURE], primary: SIGNATURE, media: [] },
  });
  const pasted = [{ id: 'sig', name: 'logo.png', contentType: 'image/png', size: 64 * 1024, isInline: true, contentId: 'logo.png@01DC1234' }];
  const showing = { conversations: { [CONV]: [message({ hasAttachments: false })] }, bodies: { m1: '\\[inline image: logo.png\\]' }, attachments: { m1: pasted } };

  // The reason the store is shared at all: one signature logo rides on every message its sender
  // ever wrote, so a mailbox of two hundred threads would otherwise hold two hundred copies of it.
  it('a picture an earlier thread already stored is not fetched again, and is shown with nothing under it', async () => {
    const { files } = await run({ reader: showing, attachments: storedPicture() });

    expect(files.binary.size).toBe(0);
    expect(files.written.get(THREAD_FILE)).toContain('![logo.png](../../_inline/logo-3d8c205c.png)');
    expect(files.written.get(THREAD_FILE)).not.toContain('\n> ');
  });

  // An older version kept the words OCR read in the record of a stored picture. The picture counts as
  // stored, so nothing is fetched again, and the words are not shown.
  it('a picture an older version stored with the words it read is not fetched again, and its words are not shown', async () => {
    const old = attachmentOf({ name: 'logo-3d8c205c.png', paths: [SIGNATURE], primary: SIGNATURE, media: [], text: 'Nina Alder' });
    const { files } = await run({ reader: showing, attachments: { [contentHash(bytesOf('sig'))]: old } });

    expect(files.binary.size).toBe(0);
    expect(files.written.get(THREAD_FILE)).not.toContain('Nina Alder');
  });

  // A picture stored once is stored for every thread: taken for new, it was fetched and written again
  // by each thread that showed it, under each name it came by, and a mailbox held one copy of a logo
  // per name.
  const renamed = [{ id: 'sig', name: 'image001.png', contentType: 'image/png', size: 64 * 1024, isInline: true, contentId: 'image001.png@01DC1234' }];
  const showingRenamed = { ...showing, bodies: { m1: '\\[inline image: image001.png\\]' }, attachments: { m1: renamed } };
  const storeOf = (outcome: RenderThreadOutcome | undefined): Record<string, AttachmentRecord> => (outcome?.kind === 'rendered' ? { ...outcome.thread.attachments } : {});

  it('a picture nothing could be read out of is stored as read, so a later thread shows it without fetching it again', async () => {
    const first = await run({ reader: showing });
    const again = await run({ reader: showingRenamed, attachments: storeOf(first.outcome) });

    expect(again.files.binary.size).toBe(0);
    expect(again.files.written.get(THREAD_FILE)).toContain('![image001.png](../../_inline/logo-3d8c205c.png)');
  });

  // A name in a thread's own folder is free only there: the shared folder keeps the content address in
  // each name, so two pictures of one name never meet.
  it('a picture whose bytes another thread holds as a file is stored in the shared folder under a name of its own', async () => {
    const other = 'kb/Mailbox/threads/2026-05-01-other/_attachments';
    const held = { [contentHash(bytesOf('sig'))]: { name: 'logo.png', paths: [`${other}/logo.png`, `${other}/logo.png.md`], primary: `${other}/logo.png.md`, media: [] } };
    const { files } = await run({ reader: showing, attachments: held });

    expect([...files.binary.keys()]).toStrictEqual([SIGNATURE]);
  });

  // No placeholder in the text answered for it, so nothing shows it. It is still a picture, so it
  // gets no card, and it is shown after the text rather than listed as a file to open: a logo the
  // conversion lost the placeholder for still belongs in the message, not in an inventory.
  it('a picture the body never showed is shown after the text, with no card standing in for it', async () => {
    // Graph reports the attachment, and the body shows no placeholder for it: the message is asked
    // what it carried, and what comes back is a picture nothing in the text points at.
    const { files } = await run({ reader: { ...showing, conversations: { [CONV]: [message({ hasAttachments: true })] }, bodies: { m1: 'Regards,' } } });

    // No document of any kind in the thread's own folder: the picture is in the mailbox store, and
    // a card for it would be a card for something that stands for itself.
    expect([...files.written.keys()].filter((path) => path.startsWith(`${ATTACHMENTS_STORE}/`))).toStrictEqual([]);
    expect(files.written.get(THREAD_FILE)).toContain('Regards,\n\n![logo.png](../../_inline/logo-3d8c205c.png)');
    expect(files.written.get(THREAD_FILE)).not.toContain('**Attachments:**');
  });

  // `isInline` alone does not make a picture. A PDF the body points at by `cid:` is a document: it
  // belongs to the thread that received it, is carded like any other, and its text is far too long
  // to quote under an image that would not be shown anyway.
  it('a document the body points at inline is still a document, kept with the thread', async () => {
    const inlineDoc = [{ id: 'att1', name: 'Contrat.pdf', contentType: 'application/pdf', size: 100, isInline: true, contentId: 'c@01DC1234' }];
    const { files } = await run({ reader: { conversations: { [CONV]: [message({ hasAttachments: true })] }, attachments: { m1: inlineDoc } } });

    expect(files.written.get(`${ATTACHMENTS_STORE}/Contrat.pdf.md`) ?? '').toContain('attachment_of:');
    expect([...files.binary.keys()].some((path) => path.startsWith(INLINE_STORE))).toBe(false);
  });

  // Nothing read is shown as nothing. The note a document uses to say it holds no text would be
  // quoted under the picture, once per signature down a long thread, telling a reader to open a
  // file beside a note that is not there any more.
  it('a picture nothing could be read out of is shown alone, with no note quoted under it', async () => {
    const pasted = [{ id: 'sig', name: 'logo.png', contentType: 'image/png', size: 64 * 1024, isInline: true, contentId: 'logo.png@01DC1234' }];
    const { files } = await run({
      reader: { conversations: { [CONV]: [message({ hasAttachments: false })] }, bodies: { m1: '\\[inline image: logo.png\\]' }, attachments: { m1: pasted } },
    });
    const written = files.written.get(THREAD_FILE) ?? '';

    expect(written).toContain('![logo.png](../../_inline/logo-3d8c205c.png)');
    // A quoted line, not the character: the head carries a message id in angle brackets.
    expect(written).not.toContain('\n> ');
  });

  // The card takes its body from what the converter wrote, which never passed through the thread's
  // own cleaning: a saved email's signature sat in a card at six hundred characters a line while
  // the thread beside it was clean.
  it('a link Outlook wrapped inside a carded file is unwrapped, as it is in the thread', async () => {
    const wrapped = 'https://apc01.safelinks.protection.outlook.com/?url=https%3A%2F%2Faka.ms%2FAAb9ysg&reserved=0';
    const { files } = await run({
      reader: { conversations: { [CONV]: [message({ hasAttachments: true })] }, attachments: attached, attachmentTexts: { att1: `See ${wrapped}` } },
    });
    const card = files.written.get(`${CARDS}/Contrat.docx.md`) ?? '';

    expect(card).toContain('See https://aka.ms/AAb9ysg');
    expect(card).not.toContain('safelinks');
  });

  it('a file from nobody in particular is still carded, with no sender named', async () => {
    const { files } = await run({ reader: { conversations: { [CONV]: [message({ hasAttachments: true, from: undefined })] }, attachments: attached } });
    const card = files.written.get(`${CARDS}/Contrat.docx.md`) ?? '';

    expect(card).toContain('filename: Contrat.docx');
    expect(card).not.toContain('sender:');
  });

  it('two files of one name in a thread each get their own card', async () => {
    const two = {
      m1: [
        { id: 'att1', name: 'Contrat.docx', contentType: 'application/vnd', size: 10, isInline: false },
        { id: 'att2', name: 'Contrat.docx', contentType: 'application/vnd', size: 11, isInline: false },
      ],
    };
    const { files } = await run({ reader: { conversations: { [CONV]: [message({ hasAttachments: true })] }, attachments: two } });

    expect(files.written.has(`${CARDS}/Contrat.docx.md`)).toBe(true);
    expect(files.written.has(`${CARDS}/Contrat-2.docx.md`)).toBe(true);
  });

  it('a thread assembled from two conversations holds every message from both, in order', async () => {
    const conversations = {
      [CONV]: [message({ id: 'm1', received: '2026-05-12T09:31:00Z' })],
      'conv-outside': [message({ id: 'm2', conversationId: 'conv-outside', received: '2026-05-13T10:00:00Z' })],
    };
    const bodies = { m1: 'Here is the contract.', m2: 'Replying from outside Exchange.' };
    const { files } = await run({ reader: { conversations, bodies }, conversationIds: [CONV, 'conv-outside'] });
    const written = files.written.get(THREAD_FILE) ?? '';

    expect(written).toContain('Here is the contract.');
    expect(written).toContain('Replying from outside Exchange.');
    expect(written.indexOf('Here is the contract.')).toBeLessThan(written.indexOf('Replying from outside Exchange.'));
    expect([...files.written.keys()].filter((path) => path.includes('/threads/') && !path.includes('/_attachments/'))).toHaveLength(1);
  });

  // Reused verbatim, never recomputed. The slug and timezone rules that produced it are code, and a
  // later change to either would otherwise move a folder already written and already linked to.
  it('a thread keeps the folder it was already filed under, whatever the naming rules would say today', async () => {
    const held = '2024-01-02-deadbeef00-an-older-name-entirely';
    const { files } = await run({ reader: { conversations: { [CONV]: [message()] } }, folder: held });

    expect(files.written.has(`kb/Mailbox/threads/${held}/contrat-contoso.md`)).toBe(true);
    expect([...files.written.keys()].filter((path) => path.includes('/threads/') && !path.includes('/_attachments/'))).toHaveLength(1);
  });

  // The count is what proves it. The previous layout filed a thread under its LATEST message, so a
  // reply wrote a second file and left the first behind with nothing pointing at it and no code that
  // would ever collect it. Asserting the new path exists would not have noticed the old one lingering.
  it('a thread replied to on a later day stays in the folder it began in', async () => {
    const conversations = { [CONV]: [message(), message({ id: 'm2', received: '2026-05-13T10:00:00Z' })] };
    const { files } = await run({ reader: { conversations } });

    expect(files.written.has(THREAD_FILE)).toBe(true);
    expect([...files.written.keys()].filter((path) => path.includes('/threads/') && !path.includes('/_attachments/'))).toHaveLength(1);
  });

  it('the file records who took part, when it started and ended, and how many messages it holds', async () => {
    const conversations = { [CONV]: [message(), message({ id: 'm2', received: '2026-05-13T10:00:00Z' })] };
    const { files } = await run({ reader: { conversations } });
    const written = files.written.get(THREAD_FILE) ?? '';

    expect(written).toContain('participants:');
    expect(written).toContain('  - Jane Doe');
    expect(written).toContain('  - Valerie FAIRBANKS');
    expect(written).toContain('first_message: "2026-05-12T09:31:00Z"');
    expect(written).toContain('last_message: "2026-05-13T10:00:00Z"');
    expect(written).toContain('message_count: 2');
  });

  it('the conversation is recorded with every message it held, so a reply is noticed later', async () => {
    const conversations = { [CONV]: [message(), message({ id: 'm2', received: '2026-05-13T10:00:00Z' })] };
    const { outcome } = await run({ reader: { conversations } });

    expect(outcome?.kind === 'rendered' && outcome.thread.record).toMatchObject({
      file: THREAD_RELATIVE,
      messageIds: ['m1', 'm2'],
      lastMessage: '2026-05-13T10:00:00Z',
    });
  });

  it('the conversation is recorded with its subject, when it began and who wrote last, which the mailbox page lists it by', async () => {
    const reply = message({ id: 'm2', received: '2026-05-13T10:00:00Z', from: { name: 'Valerie FAIRBANKS', address: 'v@example.com' } });
    const { outcome } = await run({ reader: { conversations: { [CONV]: [message(), reply] } } });

    expect(outcome?.kind === 'rendered' && outcome.thread.record).toMatchObject({
      subject: 'Contrat Contoso',
      firstMessage: '2026-05-12T09:31:00Z',
      lastFrom: 'Valerie FAIRBANKS',
    });
  });

  it('a message deleted from the thread is left out, and the rest still reads', async () => {
    const conversations = { [CONV]: [message(), message({ id: 'm2', received: '2026-05-13T10:00:00Z', isDeleted: true })] };
    const { outcome, files } = await run({ reader: { conversations, bodies: { m1: 'Only me left.' } } });

    expect(outcome?.kind === 'rendered' && outcome.thread.record.messageIds).toEqual(['m1']);
    expect(files.written.get(THREAD_FILE)).toContain('Only me left.');
  });

  it('a conversation whose every message is gone writes nothing', async () => {
    const { outcome, files } = await run({ reader: { conversations: { [CONV]: [message({ isDeleted: true })] } } });

    expect(outcome).toEqual({ kind: 'empty' });
    expect(files.written.size).toBe(0);
  });

  it('a conversation Graph no longer knows writes nothing', async () => {
    const { outcome } = await run({ reader: { conversations: {} } });

    expect(outcome).toEqual({ kind: 'empty' });
  });
});

describe('when the mailbox or the disk refuses', () => {
  it('a conversation Graph refuses to hand over ends the render with the reason', async () => {
    const { ok: succeeded } = await run({ reader: { failWith: { kind: 'throttled', message: 'too many requests' } } });

    expect(succeeded).toBe(false);
  });

  it('a body Graph refuses to convert ends the render rather than writing half a thread', async () => {
    const { ok: succeeded, files } = await run({ reader: { conversations: { [CONV]: [message()] }, failMessages: { m1: { kind: 'permanent', message: 'blocked' } } } });

    expect(succeeded).toBe(false);
    expect(files.written.size).toBe(0);
  });

  // Reported with the reason the disk gave, and as permanent: a full disk is not something a retry
  // of this thread fixes, and an error with no kind on it tells a caller nothing it can act on.
  it('a knowledge base that cannot be written to is reported, with what the disk said', async () => {
    const { ok: succeeded, error } = await run({
      reader: { conversations: { [CONV]: [message()] } },
      files: { failWriteWith: { kind: 'write-failed', path: 'kb', message: 'disk full' } },
    });

    expect(succeeded).toBe(false);
    expect(error).toEqual({ kind: 'permanent', message: 'disk full' });
  });
});

// The library reads the first 100 members of a larger archive. A zip a message carried, or one it
// linked to, is named in the report of the run with what stays in it, as a zip in a library is, and
// the manifest of the one it carried says so too.
describe('a zip in a thread that the library read in part', () => {
  const zip = { id: 'att-zip', name: 'Contracts.zip', contentType: 'application/zip', size: 2048, isInline: false };
  const bundle = { url: 'https://tenant.sharepoint.com/sites/team/Bundle.zip', driveId: 'b!one', itemId: '01ZIP', name: 'Bundle.zip' };
  const item = { id: '01ZIP', name: 'Bundle.zip', kind: 'file' as const, size: 4096, path: 'Bundle.zip', lastModified: '2026-05-11T08:00:00Z', cTag: 'c1', webUrl: bundle.url };
  const rendered = async (archiveEntries: ReadonlyArray<{ readonly path: string; readonly text: string }>): ReturnType<typeof run> =>
    run({
      reader: { conversations: { [CONV]: [message({ hasAttachments: true })] }, bodies: { m1: `See ${bundle.url}` }, attachments: { m1: [zip] }, links: { m1: [bundle] } },
      drive: { items: { '01ZIP': item }, archiveEntries },
    });

  // The report lists it under what was left in place with nothing written, so the line names the files
  // that stay in the archive, and not the archive, whose first files were written.
  it('is named for the files that stay in the archive, attached or linked', async () => {
    const { outcome, files } = await rendered(Object.assign([{ path: 'terms.docx', text: '# Terms' }], { totalEntries: 150 }));
    const reason = 'the converter reads the first 1 files of an archive';

    expect(outcome?.kind === 'rendered' && outcome.thread.filesSkipped).toEqual([
      { path: `${THREAD_RELATIVE}: Contracts.zip, files 2 to 150`, reason, place: THREAD_RELATIVE, item: 'Contracts.zip, files 2 to 150' },
      { path: `${THREAD_RELATIVE}: Bundle.zip, files 2 to 150`, reason, place: THREAD_RELATIVE, item: 'Bundle.zip, files 2 to 150' },
    ]);
    expect(files.written.get(`${ATTACHMENTS_STORE}/Contracts.zip.md`)).toContain('149 of its 150 files stay in the archive: the converter read the first 1.');
  });

  // A file named by a machine id that nothing reads is left out of the thread. A zip so named that the
  // library read in part was read, and keeps its card and its line, which says nothing of the cut.
  it('named by a machine id, keeps its card and its line in the thread', async () => {
    const opaque = { ...zip, name: '0b7c1d2e-1111-2222-3333-444455556666.zip' };
    const { outcome, files } = await run({
      reader: { conversations: { [CONV]: [message({ hasAttachments: true })] }, attachments: { m1: [opaque] } },
      drive: { archiveEntries: Object.assign([{ path: 'terms.docx', text: '# Terms' }], { totalEntries: 150 }) },
    });

    expect(files.written.has(`${ATTACHMENTS_STORE}/${opaque.name}.md`)).toBe(true);
    expect(files.written.get(THREAD_FILE)).toContain(opaque.name);
    expect(files.written.get(THREAD_FILE)).not.toContain('the converter');
    expect(outcome?.kind === 'rendered' && outcome.thread.filesSkipped).toEqual([
      {
        path: `${THREAD_RELATIVE}: ${opaque.name}, files 2 to 150`,
        reason: 'the converter reads the first 1 files of an archive',
        place: THREAD_RELATIVE,
        item: `${opaque.name}, files 2 to 150`,
      },
    ]);
  });

  it('says in the manifest of the one it carried that one file kept back stays in it', async () => {
    const { files } = await rendered(Object.assign([{ path: 'terms.docx', text: '# Terms' }], { totalEntries: 2 }));

    expect(files.written.get(`${ATTACHMENTS_STORE}/Contracts.zip.md`)).toContain('1 of its 2 files stays in the archive: the converter read the first 1.');
  });

  it('is not named when the library read it whole, attached or linked', async () => {
    const { outcome } = await rendered([{ path: 'terms.docx', text: '# Terms' }]);

    expect(outcome?.kind === 'rendered' && outcome.thread.filesSkipped).toStrictEqual([]);
  });
});

// The library line where the quoted part of a body starts, and the marker the note gives in its place.
describe('the quoted part of each message, below its own text', () => {
  const LIBRARY_LINE = '<!-- ask-marcel:quoted-part -->';
  const MARKER = '<!-- ask-marcel-office-sync:quoted-part -->';
  const CHAIN = ['**From:** Dana Farrow <dana@example.com>', '**Sent:** 11 May 2026 17:02', '', 'Please find the budget.'].join('\n');
  const FORWARD = ['See below.', '', LIBRARY_LINE, '', CHAIN].join('\n');

  it('a forward of a chain the mailbox never held gives its own lines, the marker line, then the chain', async () => {
    const { files } = await run({ reader: { conversations: { [CONV]: [message()] }, bodies: { m1: FORWARD } } });

    expect(files.written.get(THREAD_FILE)).toContain(`\n\nSee below.\n\n${MARKER}\n\n${CHAIN}\n`);
  });

  it('a forward posted to a group inbox gives the same form', async () => {
    const { files } = await run({ reader: { conversations: { [CONV]: [message()] }, bodies: { m1: FORWARD } }, sourceName: 'Northwind Leadership Team' });

    expect(files.written.get(THREAD_FILE)).toContain(`\n\nSee below.\n\n${MARKER}\n\n${CHAIN}\n`);
  });

  // The library lists the files after the whole body. They are the files of the message, whatever it
  // quoted, so they stay with its own text.
  it('the files a message carried and a picture its text never showed stay with its own text, before the marker line', async () => {
    const carried = [
      { id: 'att1', name: 'Contrat.docx', contentType: 'application/vnd', size: 4096, isInline: false },
      { id: 'sig', name: 'logo.png', contentType: 'image/png', size: 64 * 1024, isInline: true, contentId: 'logo.png@01DC1234' },
    ];
    const body = ['Own.', '', LIBRARY_LINE, '', 'Quoted.', '', '**Attachments:**', '- Contrat.docx (4.0 KB) id att1'].join('\n');
    const { files } = await run({ reader: { conversations: { [CONV]: [message({ hasAttachments: true })] }, bodies: { m1: body }, attachments: { m1: carried } } });
    const note = files.written.get(THREAD_FILE) ?? '';

    expect(note).toContain('Own.\n\n![logo.png](../../_inline/logo-3d8c205c.png)\n\n**Attachments:**\n- [Contrat.docx]');
    expect(note.indexOf('**Attachments:**')).toBeLessThan(note.indexOf(MARKER));
    expect(note.endsWith(`${MARKER}\n\nQuoted.\n`)).toBe(true);
  });

  it('a reply that carries the inline picture of the message it quotes shows it in the quoted part', async () => {
    const pasted = [{ id: 'sig', name: 'logo.png', contentType: 'image/png', size: 64 * 1024, isInline: true, contentId: 'logo.png@01DC1234' }];
    const body = ['Thanks.', '', LIBRARY_LINE, '', '**From:** Dana Farrow <dana@example.com>', '', '\\[inline image: logo.png\\]'].join('\n');
    const { files } = await run({ reader: { conversations: { [CONV]: [message()] }, bodies: { m1: body }, attachments: { m1: pasted } } });

    expect(files.written.get(THREAD_FILE)).toContain(`Thanks.\n\n${MARKER}\n\n**From:** Dana Farrow <dana@example.com>\n\n![logo.png](../../_inline/logo-3d8c205c.png)\n`);
  });

  // What the message index gives, so a program knows which mails quote something without opening a note.
  it('each message is recorded with the count of words of its quoted part, and a message that quotes nothing with none', async () => {
    const conversations = { [CONV]: [message(), message({ id: 'm2', received: '2026-05-13T10:00:00Z' })] };
    const { outcome } = await run({ reader: { conversations, bodies: { m1: FORWARD, m2: 'Agreed.' } } });
    const records = outcome?.kind === 'rendered' ? outcome.thread.record.messages : undefined;

    expect(records?.map((record) => [record.id, record.quotedWords])).toEqual([
      ['m1', 13],
      ['m2', 0],
    ]);
  });

  // The library ends an HTML body with its line when the quoted part converts to nothing: there is
  // nothing to keep, so the section is the own text alone.
  it('a body that ends with the library line gives no marker line and records no quoted words', async () => {
    const { files, outcome } = await run({ reader: { conversations: { [CONV]: [message()] }, bodies: { m1: `Own.\n\n${LIBRARY_LINE}` } } });
    const note = files.written.get(THREAD_FILE) ?? '';

    expect(note.endsWith('\n\nOwn.\n')).toBe(true);
    expect(note).not.toContain(MARKER);
    expect(note).not.toContain(LIBRARY_LINE);
    expect(outcome?.kind === 'rendered' && outcome.thread.record.messages?.[0]?.quotedWords).toBe(0);
  });
});
