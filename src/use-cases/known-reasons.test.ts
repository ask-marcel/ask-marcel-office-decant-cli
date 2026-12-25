import { describe, expect, it } from 'bun:test';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import { knownReasons } from './known-reasons.ts';

const CARD = '---\nattachment_of: t\n---\n\n# a.csv\n\nCarried by Jane Doe on 2026-09-08. throttled: busy\n';
const REPORT = '- a.csv: throttled: busy\n';

describe('why version 0.3.0 left files out', () => {
  it('is read from the cards and the report of the source', async () => {
    const files = createFilesFake({ texts: { 'kb/Mailbox/a.csv.md': CARD, 'kb/Mailbox/_sync-report.md': REPORT } });
    expect(await knownReasons(files, 'kb/Mailbox', ['kb/Mailbox/a.csv', 'kb/Mailbox/gone.md', 'kb/Mailbox/a.csv.md'])).toEqual(['throttled: busy']);
  });

  it('is read from the note of a mail too, whose card a run that was killed wrote again', async () => {
    const note = '---\nthread_id: t\n---\n\n- [a.csv](_attachments/a.csv.md) (10 B), throttled: busy\n';
    expect(await knownReasons(createFilesFake({ texts: { 'kb/a.md': note, 'kb/_sync-report.md': REPORT } }), 'kb', ['kb/a.md'])).toEqual(['throttled: busy']);
  });

  it('is not known without a report, nor from a file that is no note, nor from one that gives none', async () => {
    const texts = { 'kb/a.csv.md': CARD, 'kb/b/a.csv': CARD, 'kb/b/note.md': CARD.replace(' throttled: busy', ''), 'kb/b/_sync-report.md': REPORT };
    expect(await knownReasons(createFilesFake({ texts }), 'kb', ['kb/a.csv.md'])).toStrictEqual([]);
    expect(await knownReasons(createFilesFake({ texts }), 'kb/b', ['kb/b/a.csv', 'kb/b/note.md'])).toStrictEqual([]);
  });
});
