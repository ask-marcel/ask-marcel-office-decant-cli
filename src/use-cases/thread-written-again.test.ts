import { describe, expect, it } from 'bun:test';
import type { DriveReaderSeed } from '../test-helpers/drive-reader-fake.ts';
import type { MailReaderSeed } from '../test-helpers/mail-reader-fake.ts';
import { ATTACHMENTS_STORE, CONV, message, run, THREAD_FILE, THREAD_FOLDER, THREAD_RELATIVE } from '../test-helpers/thread-harness.ts';

type Written = Awaited<ReturnType<typeof run>>;

const file = (name: string, over: { isInline?: boolean; contentId?: string; contentType?: string } = {}): NonNullable<MailReaderSeed['attachments']>[string][number] => ({
  id: 'att1',
  name,
  contentType: '',
  size: 10,
  isInline: false,
  ...over,
});

const carrying = (name: string, text?: string): MailReaderSeed => ({
  conversations: { [CONV]: [message({ hasAttachments: true })] },
  attachments: { m1: [file(name)] },
  ...(text === undefined ? {} : { attachmentTexts: { att1: text } }),
});

// Written again the way the sync does it, as an answer in the conversation makes it.
const again = async (before: Written, reader: MailReaderSeed, change = (text: string): string => text, drive: DriveReaderSeed = {}): Promise<Written> => {
  const thread = before.outcome?.kind === 'rendered' ? before.outcome.thread : undefined;
  return run({
    reader,
    drive,
    folder: THREAD_FOLDER,
    file: THREAD_RELATIVE,
    attachments: thread?.attachments,
    names: thread?.record.names,
    held: thread?.record.files,
    files: { texts: Object.fromEntries([...before.files.written].map(([path, text]) => [path, change(text)])) },
  });
};

const cardOf = (done: Written, name: string): string => done.files.written.get(`${ATTACHMENTS_STORE}/${name}.md`) ?? '';

const headOf = (name: string, carried = 'Carried by Jane Doe on 2026-05-12.'): string => `# ${name}\n\n${carried} The file is [${name}](${name}).\n\n`;

describe('the note of an attachment, when its conversation is written again', () => {
  for (const name of ['Plan.docx', 'Contract.pdf', 'Budget.xlsx', 'Deck.pptx', 'Pages.zip', 'Fwd.eml']) {
    it(`${name}: stays as the first write left it, however often that is`, async () => {
      const once = await run({ reader: carrying(name) });
      const thrice = await again(await again(once, carrying(name)), carrying(name));

      expect(cardOf(once, name)).toContain('Carried by Jane Doe on 2026-05-12.');
      expect(cardOf(thrice, name)).toBe(cardOf(once, name));
    });
  }

  // Version 0.3.0 put one more heading above the text at each write, with the file line or without it,
  // and with the sender and the day of the message that carried the file then.
  it('is right again at the next write when it has grown already', async () => {
    const grown = `${headOf('Contract.pdf')}${headOf('Contract.pdf', 'Carried on 2026-05-11.')}# Contract.pdf\n\nCarried by Joe on 2026-05-10.\n\n`;
    const once = await run({ reader: carrying('Contract.pdf') });
    const twice = await again(once, carrying('Contract.pdf'), (text) => text.replace(headOf('Contract.pdf'), grown));

    expect(cardOf(twice, 'Contract.pdf')).toBe(cardOf(once, 'Contract.pdf'));
  });

  for (const own of [
    '# Contract.pdf\n\nBetween Contoso and Fabrikam.',
    '# Contract.pdf\n\nCarried by the parties on the date below.\n\nSigned.',
    '# Other.pdf\n\nCarried by Joe on 2026-05-10.\n\nSigned.',
    'Signed.\n\n# Contract.pdf\n\nCarried by Joe on 2026-05-10.\n\nSigned.',
  ]) {
    it(`keeps a heading that the text has of its own: ${JSON.stringify(own.slice(0, 40))}`, async () => {
      const once = await run({ reader: carrying('Contract.pdf', own) });
      const thrice = await again(await again(once, carrying('Contract.pdf', own)), carrying('Contract.pdf', own));

      expect(cardOf(once, 'Contract.pdf')).toContain(`${headOf('Contract.pdf')}${own}`);
      expect(cardOf(thrice, 'Contract.pdf')).toBe(cardOf(once, 'Contract.pdf'));
    });
  }
});

// What a zip or a saved mail unpacks into keeps the stamp of its conversion, for no card stands over it.
describe('the note of a file inside an attached zip', () => {
  const FIRST = message({ hasAttachments: true });
  const ANSWER = message({ id: 'm2', hasAttachments: true, received: '2026-06-20T08:00:00Z', from: { name: 'Joe Bloggs', address: 'joe@example.com' } });
  const ZIP: MailReaderSeed = { conversations: { [CONV]: [FIRST, ANSWER] }, attachments: { m1: [file('Pages.zip')], m2: [{ ...file('Later.zip'), id: 'att2' }] } };
  const stampsOf = (done: Written): Record<string, ReadonlyArray<string>> =>
    Object.fromEntries(
      ['Pages', 'Later'].map((zip) => [
        zip,
        (done.files.written.get(`${ATTACHMENTS_STORE}/${zip}/a.txt.md`) ?? '').split('\n').filter((line) => /^(?:last_modified|modified_by):/.test(line)),
      ])
    );
  const STAMPS = {
    Pages: ['last_modified: "2026-05-12T09:31:00Z"', 'modified_by: Jane Doe'],
    Later: ['last_modified: "2026-06-20T08:00:00Z"', 'modified_by: Joe Bloggs'],
  };
  const DRIVE: DriveReaderSeed = { archiveEntries: [{ path: 'a.txt', text: 'Terms.' }] };

  it('has the time and the sender of the mail that carried the zip, and not of the last mail of the conversation', async () => {
    const done = await run({ reader: ZIP, drive: DRIVE });

    expect(stampsOf(done)).toEqual(STAMPS);
  });

  it('has the same ones when the conversation grew by an update', async () => {
    const once = await run({ reader: { ...ZIP, conversations: { [CONV]: [FIRST] } }, drive: DRIVE });
    const twice = await again(once, ZIP, undefined, DRIVE);

    expect(stampsOf(twice)).toEqual(STAMPS);
  });
});

describe('a picture pasted into a mail', () => {
  // The library reads the name from the list of attachments. When Microsoft refuses it that list, the
  // text says the alternative text or the content id, both without the end of the name.
  for (const label of ['pic', 'ii_1', 'pic.png']) {
    it(`is shown by its whole name when the text calls it ${label}`, async () => {
      const inline = file('pic.png', { isInline: true, contentId: 'ii_1@example.com', contentType: 'image/png' });
      const { files } = await run({
        reader: { conversations: { [CONV]: [message()] }, bodies: { m1: `Look:\n\n\\[inline image: ${label}\\]\n\nRegards,` }, attachments: { m1: [inline] } },
      });

      expect(files.written.get(THREAD_FILE)).toContain('Look:\n\n![pic.png](');
    });
  }
});
