import { describe, expect, it } from 'bun:test';
import { readMime } from '../domain/mime.ts';
import { err, ok } from '../domain/result.ts';
import { holdsRawHtml, namedPictures } from '../domain/saved-mail.ts';
import { createHtmlToMarkdown } from '../infra/html-to-markdown.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createDriveReaderFake } from '../test-helpers/drive-reader-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createMailReaderFake } from '../test-helpers/mail-reader-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import { createConvertAttachment } from './convert-attachment.ts';
import { createConvertFile } from './convert-file.ts';
import { savedMailText } from './saved-mail-text.ts';
import type { HtmlToMarkdown } from './saved-mail-text.ts';

const LINK = 'https://eur01.safelinks.protection.outlook.com/?url=https%3A%2F%2Fexample.com%2Fagenda&data=05';
const HTML = '<p>Hi <b>there</b></p><img src="cid:logo@x">';
const RICH = ['Subject: Offsite', 'From: Ana <ana@example.com>', 'Content-Type: multipart/related; boundary="B"', '', '--B', 'Content-Type: text/html', '', HTML].join('\r\n');
const LOGO = ['', '--B', 'Content-Type: image/png; name="logo.png"', 'Content-ID: <logo@x>', 'Content-Transfer-Encoding: base64', '', 'QUJD', '--B--'].join('\r\n');
const MAIL = `${RICH}${LOGO}`;
const HEAD = '**Subject:** Offsite\n**From:** Ana <ana@example.com>';
const READ: HtmlToMarkdown = async (html) => ok(html === HTML ? `Hi **there** [agenda](${LINK})\n\n![Logo](cid:logo@x)\n` : `not the body: ${html}`);

const bytes = new TextEncoder().encode(MAIL);

const fromLibrary = async (htmlToMarkdown?: HtmlToMarkdown): Promise<string> => {
  const files = createFilesFake();
  const reader = createDriveReaderFake({ bytes: { i1: bytes } });
  const convert = createConvertFile({ reader, files, clock: createClockFake(), logger: createLoggerFake(), progress: createProgressFake(), htmlToMarkdown });
  const item = { id: 'i1', name: 'Offsite.eml', kind: 'file' as const, size: 10, path: 'Offsite.eml', lastModified: '', cTag: 'c1', webUrl: 'https://example.com/o' };
  await convert({ item, driveId: 'd1', site: 'Leads', library: 'Documents', maxBytes: 1000, libraryRoot: 'kb/Docs' });
  return files.written.get('kb/Docs/Offsite.eml/Offsite.eml.md') ?? '';
};

const fromMail = async (htmlToMarkdown?: HtmlToMarkdown): Promise<string> => {
  const files = createFilesFake();
  const drive = createDriveReaderFake();
  const convert = createConvertAttachment({
    reader: createMailReaderFake({ attachmentRaw: { a1: MAIL } }),
    files,
    logger: createLoggerFake(),
    unpackArchive: drive.localArchive,
    convertLocal: drive.localMarkdown,
    htmlToMarkdown,
  });
  const stamp = { source: 'x', site: 'Mailbox', library: 'Inbox', path: 'Offsite', lastModified: '', syncedAt: '' };
  const attachment = { id: 'a1', name: 'Offsite.eml', contentType: 'message/rfc822', size: 10, isInline: false, contentId: '', kind: 'file' as const };
  await convert({ messageId: 'm1', attachment, folder: 'kb/Mail', stamp, maxBytes: 1000 });
  return files.written.get('kb/Mail/Offsite/Offsite.eml.md') ?? '';
};

describe('a saved mail written in HTML alone', () => {
  it('is read as the body of a mail is, in a library, with its head and no wrapper on its links', async () => {
    expect(await fromLibrary(READ)).toEndWith(`---\n\n${HEAD}\n\nHi **there** [agenda](https://example.com/agenda)\n\n![logo.png](logo.png)\n`);
  });

  it('is read the same way when a mail carried it, with its picture in its place', async () => {
    expect(await fromMail(READ)).toEndWith(`---\n\n${HEAD}\n\nHi **there** [agenda](https://example.com/agenda)\n\n![logo.png](logo.png)\n`);
  });

  it('keeps its HTML when that is not read, gives nothing, or has no reader', async () => {
    for (const reader of [async () => err('stopped'), async () => ok(' \n'), undefined]) {
      expect(await fromLibrary(reader)).toContain(HTML);
      expect(await fromMail(reader)).toContain(HTML);
    }
  });

  it('is told from one that has a plain text, whose text is taken as it is', () => {
    expect(readMime(MAIL).rich).toEqual({ head: HEAD, html: HTML });
    expect(readMime('Subject: a\n\nplain <b>').rich).toBeUndefined();
    expect(readMime(['Subject: a', 'Content-Type: TEXT/HTML; charset=utf-8', '', '<p>x</p>'].join('\n')).rich?.html).toBe('<p>x</p>');
  });

  it('is read with no line above it when it has no head, and a mail with a plain text never goes to the reader', async () => {
    expect(await savedMailText({ text: HTML, parts: [], rich: { head: '', html: HTML } }, async () => ok('Hi'))).toBe('Hi');
    expect(await savedMailText({ text: 'plain', parts: [] }, async () => ok('of the reader'))).toBe('plain');
  });

  it('goes to the converter as a file with the name of an HTML page', async () => {
    const seen: unknown[] = [];
    const read = createHtmlToMarkdown(async (content, name, params) => {
      seen.push([new TextDecoder().decode(content), name, params]);
      return ok({ text: 'Hi **there**' });
    });

    expect(await read(HTML)).toEqual(ok('Hi **there**'));
    expect(seen).toEqual([[HTML, 'mail.html', {}]]);
  });
});

describe('the pictures and the notes of such mails', () => {
  it('a picture gets the name of its part, and keeps its id when the mail does not hold it', () => {
    const parts = [{ name: 'a.pdf' }, { name: 'logo.png', contentId: 'logo@x' }];

    expect(namedPictures('a ![Logo](cid:logo@x) b ![](cid:other) ![c](./c.png)', parts)).toBe('a [cid:logo.png] b [cid:other] ![c](./c.png)');
  });

  it('a note with raw HTML is known by how its body begins', () => {
    const raw = [
      '<html><body>',
      `${HEAD}\n\n<div class="x">`,
      `${HEAD}\n\n<!DOCTYPE html>`,
      '\n<p>x</p>',
      '<!-- a -->',
      '<h1>x</h1>',
      '<BR/>',
      '<a href="x">',
      '<?xml version="1.0"?>',
    ];
    const whole = [`${HEAD}\n\nHi <b>there</b>`, `${HEAD}\n\n<https://example.com>`, 'text\n<p>', `${HEAD}\n\n<pre-order>`, '<b@example.com>', ''];

    expect([raw.map(holdsRawHtml), whole.map(holdsRawHtml)]).toEqual([raw.map(() => true), whole.map(() => false)]);
  });
});
