import { describe, expect, it } from 'bun:test';
import { err, ok } from '../domain/result.ts';
import type { Result } from '../domain/result.ts';
import type { GraphErrorShape } from './drive-reader-marcel.ts';
import { createMailReaderFromCall } from './mail-reader-marcel.ts';

type Recorded = { readonly name: string; readonly params: Record<string, string> };

const readerFor = (answers: Readonly<Partial<Record<string, Result<unknown, GraphErrorShape>>>>): { reader: ReturnType<typeof createMailReaderFromCall>; recorded: Recorded[] } => {
  const recorded: Recorded[] = [];
  const reader = createMailReaderFromCall(async (name, params) => {
    recorded.push({ name, params });
    const answer = answers[name] ?? ok({});
    return answer.ok ? ok(answer.value) : err({ kind: 'permanent', message: answer.error.message });
  });
  return { reader, recorded };
};

describe('reading a mailbox through the ask-marcel library', () => {
  it('the folders of the mailbox come back with their names', async () => {
    const { reader } = readerFor({ 'list-mail-folders': ok({ value: [{ id: 'AAMk1', displayName: 'Inbox', totalItemCount: 67 }] }) });

    expect(await reader.listFolders()).toEqual({ ok: true, value: [{ id: 'AAMk1', name: 'Inbox', childCount: 0, itemCount: 67 }] });
  });

  it('the folders nested in one are asked for by its id', async () => {
    const { reader, recorded } = readerFor({ 'list-mail-child-folders': ok({ value: [] }) });

    await reader.listChildFolders('AAMk1');

    expect(recorded[0]?.params).toMatchObject({ mailFolderId: 'AAMk1' });
  });

  // Graph hides folders flagged hidden from a listing by default, and an Outlook client can hide
  // any folder, so mail in one was invisible to the sweep: not skipped, not reported, simply never
  // seen. 2.4.0 exposes the parameter on both listing calls, and a sync means all of the mail.
  it('the top-level listing asks for hidden folders too, since their mail is mail', async () => {
    const { reader, recorded } = readerFor({ 'list-mail-folders': ok({ value: [] }) });

    await reader.listFolders();

    expect(recorded[0]?.params).toMatchObject({ includeHiddenFolders: 'true' });
  });

  it('the nested listing asks for hidden folders too, a hidden folder having children of its own', async () => {
    const { reader, recorded } = readerFor({ 'list-mail-child-folders': ok({ value: [] }) });

    await reader.listChildFolders('AAMk1');

    expect(recorded[0]?.params).toMatchObject({ includeHiddenFolders: 'true' });
  });

  it('a folder sweep asks for a page size, which 2.3.0 pages through instead of truncating', async () => {
    const { reader, recorded } = readerFor({ 'list-mail-folder-messages-delta': ok({ value: [] }) });

    await reader.folderDelta('AAMk1');

    expect(recorded[0]?.params['top']).toBe('100');
    expect(recorded[0]?.params).toMatchObject({ mailFolderId: 'AAMk1' });
  });

  it('a sweep from a day asks Graph only for the messages received from that day on, and a sweep with no day sends no filter', async () => {
    const { reader, recorded } = readerFor({ 'list-mail-folder-messages-delta': ok({ value: [] }) });

    await reader.folderDelta('AAMk1', '2026-11-12');
    await reader.folderDelta('AAMk1');

    expect(recorded[0]?.params['filter']).toBe('receivedDateTime ge 2026-11-12T00:00:00Z');
    expect('filter' in (recorded[1]?.params ?? {})).toBe(false);
  });

  // Whether a mail was read and when Graph last changed it are what tells a read mail and an edited
  // draft apart from a mail left as it was.
  it('a sweep asks only for the fields the run needs', async () => {
    const { reader, recorded } = readerFor({ 'list-mail-folder-messages-delta': ok({ value: [] }) });

    await reader.folderDelta('AAMk1');

    expect(recorded[0]?.params['select']).toBe(
      'id,conversationId,subject,receivedDateTime,hasAttachments,from,toRecipients,parentFolderId,flag,categories,importance,isRead,lastModifiedDateTime'
    );
  });

  it('the cursor closing a sweep comes back ready for the next run', async () => {
    const { reader } = readerFor({
      'list-mail-folder-messages-delta': ok({ value: [{ id: 'm1' }], '@odata.deltaLink': 'https://graph.microsoft.com/v1.0/x?%24deltatoken=abc' }),
    });

    const page = await reader.folderDelta('AAMk1');

    expect(page.ok && page.value.deltaLink).toBe('https://graph.microsoft.com/v1.0/x?$deltatoken=abc');
  });

  it('a stored cursor is followed as it was handed to us', async () => {
    const { reader, recorded } = readerFor({ 'next-page': ok({ value: [] }) });

    await reader.deltaFrom('https://graph.microsoft.com/v1.0/x?$deltatoken=abc');

    expect(recorded[0]).toEqual({ name: 'next-page', params: { url: 'https://graph.microsoft.com/v1.0/x?$deltatoken=abc', top: '100' } });
  });

  it('a sweep whose shape we do not know is refused clearly', async () => {
    const { reader } = readerFor({ 'list-mail-folder-messages-delta': ok({ unexpected: true }) });

    expect(await reader.folderDelta('AAMk1')).toEqual({ ok: false, error: { kind: 'permanent', message: 'mail response has no value array' } });
  });

  it('a whole conversation comes back as its messages', async () => {
    const { reader, recorded } = readerFor({ 'list-conversation-messages': ok({ value: [{ id: 'm1', conversationId: 'conv-1' }, { subject: 'no id' }] }) });

    const messages = await reader.conversation('conv-1');

    expect(messages.ok && messages.value).toHaveLength(1);
    expect(recorded[0]?.params).toMatchObject({ conversationId: 'conv-1' });
  });

  // A thread is read for its note and for the message index, which show more than a sweep needs: who
  // was copied, the id a message keeps wherever it moves, whether it was sent, and its opening words.
  it('a conversation asks for the fields its note and the message index show', async () => {
    const { reader, recorded } = readerFor({ 'list-conversation-messages': ok({ value: [] }) });

    await reader.conversation('conv-1');

    expect(recorded[0]?.params['select']).toBe(
      'id,conversationId,subject,receivedDateTime,hasAttachments,from,toRecipients,parentFolderId,flag,categories,importance,isRead,lastModifiedDateTime,ccRecipients,internetMessageId,isDraft,bodyPreview,webLink'
    );
  });

  // Graph pages `/me/messages` rather than answering a whole thread at once, so a conversation past
  // the page size arrives in pieces. Its own answers differ per call, which the shared harness cannot
  // express: that one returns the same payload however many times a command is asked.
  it('a conversation longer than one page comes back whole', async () => {
    const pages: Array<Record<string, unknown>> = [
      { value: [{ id: 'm1', conversationId: 'conv-1' }], '@odata.nextLink': 'https://graph/next?%24skip=10' },
      { value: [{ id: 'm2', conversationId: 'conv-1' }] },
    ];
    const recorded: Recorded[] = [];
    const reader = createMailReaderFromCall(async (name, params) => {
      recorded.push({ name, params });
      return ok(pages.shift() ?? { value: [] });
    });

    const messages = await reader.conversation('conv-1');

    expect(messages.ok && messages.value.map((message) => message.id)).toEqual(['m1', 'm2']);
    expect(recorded.map((call) => call.name)).toEqual(['list-conversation-messages', 'next-page']);
    expect(recorded[1]?.params['url']).toBe('https://graph/next?$skip=10');
  });

  // `internetMessageHeaders` is left out of every default projection and is reachable through no
  // other command, so this select is the only way to the `References` a thread is identified by.
  it('the headers Graph leaves out are asked for by name', async () => {
    const { reader, recorded } = readerFor({
      'get-mail-message': ok({ internetMessageHeaders: [{ name: 'References', value: '<root@x>' }, { name: 'Junk' }, { value: 'nameless' }] }),
    });

    const headers = await reader.messageHeaders('m1');

    expect(headers.ok && headers.value).toEqual([{ name: 'References', value: '<root@x>' }]);
    expect(recorded[0]).toEqual({ name: 'get-mail-message', params: { messageId: 'm1', select: 'internetMessageHeaders' } });
  });

  it('a message whose headers cannot be read reports the refusal rather than an empty list', async () => {
    const { reader } = readerFor({ 'get-mail-message': err({ type: 'api_error', status: 404, message: 'gone' }) });

    expect(await reader.messageHeaders('m1')).toEqual({ ok: false, error: { kind: 'permanent', message: 'gone' } });
  });

  it('a message body comes back as its text', async () => {
    const { reader } = readerFor({ 'convert-mail-to-markdown': ok({ contentType: 'text/markdown', text: '**Subject:** Contrat' }) });

    expect(await reader.messageMarkdown('m1')).toEqual({ ok: true, value: '**Subject:** Contrat' });
  });

  // The thread keeps the quoted part of each mail below a marker, so the library gives the full body
  // and the line where the quoted part starts.
  it('a message body is asked for whole, with the line where its quoted part starts', async () => {
    const { reader, recorded } = readerFor({ 'convert-mail-to-markdown': ok({ text: 'Own text.' }) });

    await reader.messageMarkdown('m1');

    expect(recorded).toEqual([{ name: 'convert-mail-to-markdown', params: { messageId: 'm1', keepQuoted: 'true', markQuoted: 'true' } }]);
  });

  it('what a message carried comes back with its name, size and whether it is inline', async () => {
    const { reader } = readerFor({
      'list-mail-attachments': ok({ value: [{ id: 'att1', name: 'Contrat.docx', contentType: 'application/vnd', size: 4096, isInline: false }, { name: 'no id' }] }),
    });

    expect(await reader.attachments('m1')).toEqual({
      ok: true,
      value: [{ kind: 'file', id: 'att1', name: 'Contrat.docx', contentType: 'application/vnd', size: 4096, isInline: false, contentId: '' }],
    });
  });

  it('the content id an inline image is addressed by comes back with it', async () => {
    const { reader, recorded } = readerFor({
      'list-mail-attachments': ok({
        value: [{ id: 'att1', name: 'image931066.png', contentType: 'image/png', size: 64760, isInline: true, contentId: 'image931066.png@1B0A3865' }],
      }),
    });
    const listed = await reader.attachments('m1');

    expect(listed.ok && listed.value[0]?.contentId).toBe('image931066.png@1B0A3865');
    expect(recorded[0]?.params['select']).toContain('microsoft.graph.fileAttachment/contentId');
  });

  it('an email attached to an email is told apart from a file by what Graph calls it', async () => {
    const { reader } = readerFor({
      'list-mail-attachments': ok({
        value: [
          { '@odata.type': '#microsoft.graph.itemAttachment', id: 'att1', name: 'Customs documents MSDU1691268', size: 2764134 },
          { '@odata.type': '#microsoft.graph.referenceAttachment', id: 'att2', name: 'PROJECT UPDATES', size: 0 },
          { '@odata.type': '#microsoft.graph.fileAttachment', id: 'att3', name: 'Contrat.docx', size: 10 },
        ],
      }),
    });
    const listed = await reader.attachments('m1');

    expect(listed.ok && listed.value.map((entry) => entry.kind)).toEqual(['item', 'reference', 'file']);
  });

  it('an attachment with nothing recorded but a name still reads', async () => {
    const { reader } = readerFor({ 'list-mail-attachments': ok({ value: [{ id: 'att1', name: 'x.docx' }] }) });

    expect(await reader.attachments('m1')).toEqual({ ok: true, value: [{ kind: 'file', id: 'att1', name: 'x.docx', contentType: '', size: 0, isInline: false, contentId: '' }] });
  });

  it('the pictures a document attached to a mail holds come back as bytes', async () => {
    const { reader, recorded } = readerFor({
      'extract-mail-attachment-images': ok({ count: 1, media: [{ path: 'word/media/image1.png', base64: 'AQID' }, { path: 'no bytes' }] }),
    });
    const found = await reader.attachmentImages('m1', 'att1');

    expect(found.ok && found.value).toEqual([{ path: 'word/media/image1.png', bytes: new Uint8Array([1, 2, 3]) }]);
    expect(recorded[0]?.params).toEqual({ messageId: 'm1', attachmentId: 'att1' });
  });

  it('an attachment converts to markdown by message and attachment together', async () => {
    const { reader, recorded } = readerFor({ 'convert-mail-attachment-to-markdown': ok({ text: '# Contrat' }) });

    expect(await reader.attachmentMarkdown('m1', 'att1')).toEqual({ ok: true, value: '# Contrat' });
    expect(recorded[0]?.params).toEqual({ messageId: 'm1', attachmentId: 'att1', includeMetadata: 'true' });
  });

  it('a file inside an attached mail that gives no text says so in plain words', async () => {
    const text =
      '_ppt (legacy PowerPoint, OLE binary) has no markdown path — extract it, convert it to PDF first (e.g. upload to OneDrive and use `download-drive-item-as-pdf`), then read it with a vision model_';
    const said = ok('_The text of an old PowerPoint file (ppt) cannot be read here. Open it in the mail or the archive that it came in._');
    const answer = async (): Promise<Result<unknown, never>> => ok({ text });

    // With the child process for files, as a run has it, and without.
    expect(await createMailReaderFromCall(answer, answer).attachmentMarkdown('m1', 'att1')).toEqual(said);
    expect(await createMailReaderFromCall(answer).attachmentMarkdown('m1', 'att1')).toEqual(said);
  });

  it('a file attachment is converted in a child process with its metadata, and an embedded email still by Graph', async () => {
    const recorded: Recorded[] = [];
    const children: Array<{ readonly text: string; readonly name: string; readonly params: Record<string, string> }> = [];
    const attachments: Readonly<Record<string, unknown>> = {
      'att-file': { '@odata.type': '#microsoft.graph.fileAttachment', name: 'Budget.xlsx', base64: Buffer.from('PK sheet').toString('base64') },
      'att-item': { '@odata.type': '#microsoft.graph.itemAttachment', name: 'Re: Budget' },
    };
    const reader = createMailReaderFromCall(
      async (name, params) => {
        recorded.push({ name, params });
        return ok(name === 'get-mail-attachment' ? attachments[params['attachmentId'] ?? ''] : { text: '# Re: Budget' });
      },
      async (bytes, name, params) => {
        children.push({ text: new TextDecoder().decode(bytes), name, params });
        return ok({ text: '| Poste | Montant |' });
      }
    );

    expect(await reader.attachmentMarkdown('m1', 'att-file')).toEqual({ ok: true, value: '| Poste | Montant |' });
    expect(await reader.attachmentMarkdown('m1', 'att-item')).toEqual({ ok: true, value: '# Re: Budget' });
    expect(children).toEqual([{ text: 'PK sheet', name: 'Budget.xlsx', params: { includeMetadata: 'true' } }]);
    expect(recorded.map((call) => call.name)).toEqual(['get-mail-attachment', 'get-mail-attachment', 'convert-mail-attachment-to-markdown']);
  });

  it('an attachment rendered to PDF comes back as bytes', async () => {
    const { reader } = readerFor({ 'convert-mail-attachment-to-pdf': ok({ base64: Buffer.from('%PDF-1.7').toString('base64') }) });

    const rendered = await reader.attachmentPdf('m1', 'att1');

    expect(rendered.ok && new TextDecoder().decode(rendered.value)).toBe('%PDF-1.7');
  });

  it('an attachment fetched whole comes back as bytes', async () => {
    const { reader } = readerFor({ 'get-mail-attachment': ok({ base64: Buffer.from('raw').toString('base64') }) });

    const fetched = await reader.attachmentBytes('m1', 'att1');

    expect(fetched.ok && new TextDecoder().decode(fetched.value)).toBe('raw');
  });

  it('an attachment handed back as text is still usable as bytes', async () => {
    const { reader } = readerFor({ 'get-mail-attachment': ok({ text: 'plain note' }) });

    const fetched = await reader.attachmentBytes('m1', 'att1');

    expect(fetched.ok && new TextDecoder().decode(fetched.value)).toBe('plain note');
  });

  it('an attachment that carried no content at all is reported', async () => {
    const { reader } = readerFor({ 'get-mail-attachment': ok({ contentType: 'application/pdf' }) });

    expect(await reader.attachmentBytes('m1', 'att1')).toEqual({ ok: false, error: { kind: 'permanent', message: 'Graph returned no bytes' } });
  });

  it('the SharePoint files a mail points at come back resolved', async () => {
    const links = {
      links: [
        { url: 'https://x', driveId: 'b!one', itemId: '01ABC', name: 'Rapport.docx' },
        { url: 'https://y', error: 'not found' },
      ],
    };
    const { reader } = readerFor({ 'extract-sharepoint-links-in-mail': ok(links) });

    expect(await reader.sharepointLinks('m1')).toEqual({ ok: true, value: [{ url: 'https://x', driveId: 'b!one', itemId: '01ABC', name: 'Rapport.docx' }] });
  });

  it('a mail pointing at nothing yields nothing', async () => {
    const { reader } = readerFor({ 'extract-sharepoint-links-in-mail': ok({ messageId: 'm1' }) });

    expect(await reader.sharepointLinks('m1')).toEqual({ ok: true, value: [] });
  });

  it('a refusal from Graph is passed straight back to the run', async () => {
    const { reader } = readerFor({ 'list-mail-folders': err({ type: 'auth_failed', message: 'not authenticated' }) });

    expect((await reader.listFolders()).ok).toBe(false);
  });
});

describe('finding one conversation from what a person holds of it', () => {
  it('the address of a mail in Outlook on the web gives the id of the message', async () => {
    const { reader, recorded } = readerFor({ 'resolve-mail-link': ok({ messageId: 'AAMkAGI=' }) });

    expect(await reader.messageOfLink('https://outlook.office365.com/owa/?ItemID=AAMkAGI%3D')).toEqual({ ok: true, value: 'AAMkAGI=' });
    expect(recorded[0]).toEqual({ name: 'resolve-mail-link', params: { url: 'https://outlook.office365.com/owa/?ItemID=AAMkAGI%3D' } });
  });

  // The address holds the id in the form Exchange gives it, and Graph reads `/` in an id as the end of
  // a segment of the request path.
  it('the webLink of a message gives its id in the form Graph reads, with - for / and _ for +', async () => {
    const { reader } = readerFor({ 'resolve-mail-link': ok({ messageId: 'AAMk/ab+cd=' }) });

    expect(await reader.messageOfLink('https://outlook.office365.com/owa/?ItemID=AAMk%2Fab%2Bcd%3D')).toEqual({ ok: true, value: 'AAMk-ab_cd=' });
  });

  it('an id that is already in the Graph form comes back the same', async () => {
    const { reader } = readerFor({ 'resolve-mail-link': ok({ messageId: 'AAMk-ab_cd=' }) });

    expect(await reader.messageOfLink('https://outlook.office.com/mail/inbox/id/AAMk-ab_cd%3D')).toEqual({ ok: true, value: 'AAMk-ab_cd=' });
  });

  it('an address on outlook.cloud.microsoft is read as the same address on outlook.office.com', async () => {
    const { reader, recorded } = readerFor({ 'resolve-mail-link': ok({ messageId: 'AAMk-ab_cd=' }) });

    await reader.messageOfLink('https://outlook.cloud.microsoft/mail/id/AAMk-ab_cd%3D');

    expect(recorded[0]).toEqual({ name: 'resolve-mail-link', params: { url: 'https://outlook.office.com/mail/id/AAMk-ab_cd%3D' } });
  });

  it('the id of a message gives the conversation it belongs to, asked for alone', async () => {
    const { reader, recorded } = readerFor({ 'get-mail-message': ok({ id: 'AAMkAGI=', conversationId: 'AAQkAD-conv' }) });

    expect(await reader.conversationOf('AAMkAGI=')).toEqual({ ok: true, value: 'AAQkAD-conv' });
    expect(recorded[0]).toEqual({ name: 'get-mail-message', params: { messageId: 'AAMkAGI=', select: 'conversationId' } });
  });

  it('a Message-ID gives the conversation of each copy of the mail, found with a filter on internetMessageId', async () => {
    const copies = {
      value: [
        { id: 'AAMk-inbox', conversationId: 'AAQk-conv' },
        { id: 'AAMk-sent', conversationId: 'AAQk-conv' },
      ],
    };
    const { reader, recorded } = readerFor({ 'list-mail-messages': ok(copies) });

    expect(await reader.conversationsOfInternetMessageId('<abc@example.com>')).toEqual({ ok: true, value: ['AAQk-conv', 'AAQk-conv'] });
    expect(recorded[0]).toEqual({ name: 'list-mail-messages', params: { filter: "internetMessageId eq '<abc@example.com>'", select: 'conversationId' } });
  });

  // A Message-ID can hold a quote, and in an OData text a quote is written two times.
  it('a quote in a Message-ID is doubled, so the filter reads it as part of the text', async () => {
    const { reader, recorded } = readerFor({ 'list-mail-messages': ok({ value: [] }) });

    await reader.conversationsOfInternetMessageId("<o'neil@example.com>");

    expect(recorded[0]?.params['filter']).toBe("internetMessageId eq '<o''neil@example.com>'");
  });

  it('a refusal of the search is passed back, not read as a mail that is not there', async () => {
    const { reader } = readerFor({ 'list-mail-messages': err({ type: 'api_error', message: 'Graph is busy' }) });

    expect(await reader.conversationsOfInternetMessageId('<abc@example.com>')).toEqual({ ok: false, error: { kind: 'permanent', message: 'Graph is busy' } });
  });

  it('an answer that names no message or no conversation is refused clearly', async () => {
    const { reader } = readerFor({ 'resolve-mail-link': ok({}), 'get-mail-message': ok({ id: 'AAMkAGI=' }) });

    expect(await reader.messageOfLink('https://outlook.office.com/mail/x')).toEqual({ ok: false, error: { kind: 'permanent', message: 'the address names no message' } });
    expect(await reader.conversationOf('AAMkAGI=')).toEqual({ ok: false, error: { kind: 'permanent', message: 'the message names no conversation' } });
  });
});

// What tells a message the mailbox sent from one it received: the address it went out from.
describe('reading the addresses the mailbox sends from', () => {
  it('the mail address and the sign-in name come back in lower case, each one once', async () => {
    const { reader, recorded } = readerFor({ 'get-current-user': ok({ mail: 'Jane.Doe@Contoso.com', userPrincipalName: 'jane.doe@contoso.com' }) });

    expect(await reader.ownAddresses()).toEqual({ ok: true, value: ['jane.doe@contoso.com'] });
    expect(recorded[0]).toEqual({ name: 'get-current-user', params: { select: 'mail,userPrincipalName' } });
  });

  it('two different addresses come back sorted', async () => {
    const { reader } = readerFor({ 'get-current-user': ok({ mail: 'valerie@northwind.example', userPrincipalName: 'jane.doe@contoso.com' }) });

    expect(await reader.ownAddresses()).toEqual({ ok: true, value: ['jane.doe@contoso.com', 'valerie@northwind.example'] });
  });

  // An account with no mailbox licence has no `mail`, and a sign-in name need not be an address.
  it('a value that is missing or is not an address is left out', async () => {
    const { reader } = readerFor({ 'get-current-user': ok({ mail: null, userPrincipalName: 'jane.doe@contoso.com' }) });
    const { reader: nameless } = readerFor({ 'get-current-user': ok({ mail: 'jane.doe@contoso.com', userPrincipalName: 'jdoe' }) });

    expect(await reader.ownAddresses()).toEqual({ ok: true, value: ['jane.doe@contoso.com'] });
    expect(await nameless.ownAddresses()).toEqual({ ok: true, value: ['jane.doe@contoso.com'] });
  });

  it('a refusal is passed back rather than read as a mailbox with no address', async () => {
    const { reader } = readerFor({ 'get-current-user': err({ type: 'api_error', status: 403, message: 'forbidden' }) });

    expect(await reader.ownAddresses()).toEqual({ ok: false, error: { kind: 'permanent', message: 'forbidden' } });
  });
});

describe('the id of a well-known folder, in each language of the mailbox', () => {
  it('is the parent folder of one message, asked for by the well-known name', async () => {
    const { reader, recorded } = readerFor({ 'list-mail-folder-messages': ok({ value: [{ parentFolderId: 'AAMk-bin' }] }) });

    expect(await reader.wellKnownFolderId('deleteditems')).toEqual({ ok: true, value: 'AAMk-bin' });
    expect(recorded).toEqual([{ name: 'list-mail-folder-messages', params: { mailFolderId: 'deleteditems', top: '1', select: 'parentFolderId' } }]);
  });

  it('an empty folder gives no id', async () => {
    const { reader } = readerFor({ 'list-mail-folder-messages': ok({ value: [] }) });

    expect(await reader.wellKnownFolderId('junkemail')).toEqual({ ok: true, value: undefined });
  });

  it('a refusal of Graph is passed back', async () => {
    const { reader } = readerFor({ 'list-mail-folder-messages': err({ type: 'api_error', status: 403, message: 'forbidden' }) });

    expect(await reader.wellKnownFolderId('deleteditems')).toEqual({ ok: false, error: { kind: 'permanent', message: 'forbidden' } });
  });
});
