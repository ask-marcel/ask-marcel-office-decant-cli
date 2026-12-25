import { describe, expect, it } from 'bun:test';
import { renderEventAttachment } from '../domain/calendar-document.ts';
import type { CalendarEvent } from '../domain/calendar-event.ts';
import { NO_TEXT_NOTE } from '../domain/kb-document.ts';
import { EMPTY_FILE_NOTE, readOrSaid } from '../domain/nothing-read.ts';
import { ok } from '../domain/result.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import { createDriveReaderFake } from '../test-helpers/drive-reader-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createMailReaderFake } from '../test-helpers/mail-reader-fake.ts';
import { createProgressFake } from '../test-helpers/progress-fake.ts';
import { createConvertAttachment } from './convert-attachment.ts';
import { createConvertFile } from './convert-file.ts';

// What the converter gives for a Word file that holds nothing but a chart.
const METADATA = '\n\n---\n\n## DOCX metadata\n\n### Core properties\n\n_(none)_\n';
const MEMBERS = [
  { path: 'a.txt', text: '' },
  { path: 'b.docx', text: ' ' },
];

const inLibrary = async (name: string, text: string, size = 5): Promise<string> => {
  const files = createFilesFake();
  const reader = createDriveReaderFake({ markdown: { i1: text }, archiveEntries: MEMBERS });
  const convert = createConvertFile({ reader, files, clock: createClockFake(), logger: createLoggerFake(), progress: createProgressFake() });
  const item = { id: 'i1', name, kind: 'file' as const, size, path: name, lastModified: '', cTag: 'c1', webUrl: 'https://example.com/o' };
  await convert({ item, driveId: 'd1', site: 'Leads', library: 'Documents', maxBytes: 1000, libraryRoot: 'kb' });
  return [...files.written.values()].join('\n====\n');
};

const onAMail = async (name: string, text: string, size = 5): Promise<string> => {
  const files = createFilesFake();
  const reader = createMailReaderFake({ attachmentTexts: { a1: text } });
  const convert = createConvertAttachment({ reader, files, logger: createLoggerFake(), unpackArchive: async () => ok(MEMBERS), convertLocal: async () => ok('') });
  const stamp = { source: 'x', site: 'Mailbox', library: 'Inbox', path: 'Fwd', lastModified: '', syncedAt: '' };
  await convert({ messageId: 'm1', attachment: { id: 'a1', name, contentType: '', size, isInline: false, contentId: '', kind: 'file' }, folder: 'kb', stamp, maxBytes: 1000 });
  return [...files.written.values()].join('\n====\n');
};

describe.each([
  ['in a library', inLibrary],
  ['on a mail', onAMail],
] as const)('a file with no text, %s', (_where, noteOf) => {
  it.each(['Empty.txt', 'Empty.CSV'])('says that it is empty: %s', async (name) => {
    expect(await noteOf(name, ' \n')).toEndWith(`---\n\n${EMPTY_FILE_NOTE}\n`);
  });

  it('says so of any kind that has no bytes', async () => {
    expect(await noteOf('Empty.html', '', 0)).toEndWith(`---\n\n${EMPTY_FILE_NOTE}\n`);
    expect(await noteOf('Page.html', '')).toEndWith(`---\n\n${NO_TEXT_NOTE}\n`);
  });

  it('sends its reader to the source when only facts about the file were read', async () => {
    expect(await noteOf('Chart.docx', METADATA)).toEndWith(`---\n\n${NO_TEXT_NOTE}\n${METADATA.slice(1)}`);
    expect(await noteOf('Plan.docx', `The plan.${METADATA}`)).not.toContain(NO_TEXT_NOTE);
  });

  it('has a sentence for each such file of a zip', async () => {
    const notes = await noteOf('Papers.zip', '');

    expect(notes).toContain(`zip_entry: a.txt\n---\n\n${EMPTY_FILE_NOTE}\n`);
    expect(notes).toContain(`zip_entry: b.docx\n---\n\n${NO_TEXT_NOTE}\n`);
  });
});

describe('a file with no text elsewhere', () => {
  it('says so on an event', () => {
    const event = { subject: 'Offsite', webLink: 'https://example.com/e' } as CalendarEvent;

    expect(renderEventAttachment({ event, name: 'Empty.txt', contentType: '', size: 9, text: '', syncedAt: '' })).toEndWith(`---\n\n${EMPTY_FILE_NOTE}\n`);
  });

  it.each(['txt', 'md', 'csv', 'tsv', 'json', 'xml', 'yaml', 'yml', 'log'])('is empty when it is a %s, which is nothing but its text', (kind) => {
    expect(readOrSaid(' \n', { name: `a.${kind}`, size: 2 })).toBe(EMPTY_FILE_NOTE);
  });

  it('names no file beside the note where there is none', () => {
    expect(readOrSaid('', { name: 'a.docx' })).not.toContain('beside');
    expect(readOrSaid('', { name: 'a.docx', where: 'beside' })).toContain('beside this note');
  });
});
