import { describe, expect, it } from 'bun:test';
import { SCANNED_PDF_NOTE } from './kb-document.ts';
import { holdsWholeText, renderThreadCard, uniqueName } from './thread-card.ts';

const text = (value: string): string => value;

const card = {
  threadId: 'd9f4e0a3c1',
  messageId: '<CAF9x2b71@vendor.cn>',
  filename: 'Contrat.docx',
  sender: 'Jane Doe',
  received: '2026-05-12T09:31:00Z',
  zone: 'UTC',
  bytes: 412887,
  body: '## 1. Scope\n\nPOS terminals, back office switch…',
  original: '../../../_attachments/Contrat-a1b2c3d4.docx',
};

describe('standing for a file a thread carried', () => {
  // Pinned whole rather than by fragments: this renderer produces a document, and where its blank
  // lines fall is most of what makes it readable.
  it('a card says what arrived, who sent it and when, and where the file itself is kept', () => {
    expect(renderThreadCard(card)).toBe(
      [
        '---',
        'attachment_of: d9f4e0a3c1',
        'message_id: "<CAF9x2b71@vendor.cn>"',
        'filename: Contrat.docx',
        'sender: Jane Doe',
        'received: "2026-05-12T09:31:00Z"',
        'bytes: 412887',
        'original: ../../../_attachments/Contrat-a1b2c3d4.docx',
        '---',
        '',
        '# Contrat.docx',
        '',
        'Carried by Jane Doe on 2026-05-12. The file is [Contrat.docx](../../../_attachments/Contrat-a1b2c3d4.docx).',
        '',
        '## 1. Scope',
        '',
        'POS terminals, back office switch…',
        '',
      ].join('\n')
    );
  });

  it('a file nobody could read says why, rather than pointing at nothing', () => {
    const written = renderThreadCard({ ...card, body: undefined, original: undefined, note: 'larger than the 50 MB cap' });

    expect(written).toContain('larger than the 50 MB cap');
    expect(written).not.toContain('## 1. Scope');
  });

  it('a file that was kept whole but never read points only at what was kept', () => {
    const written = renderThreadCard({ ...card, body: undefined });

    expect(written).toContain('original: ../../../_attachments/Contrat-a1b2c3d4.docx');
    expect(written).toContain('Nothing was read out of it.');
  });

  it('a file from nobody in particular still says when it arrived', () => {
    const written = renderThreadCard({ ...card, sender: undefined });

    expect(written).toContain('received: "2026-05-12T09:31:00Z"');
    expect(written).toContain('Carried on 2026-05-12.');
    expect(written).not.toContain('sender:');
  });

  it('a file nothing was read from and nothing explains still says so plainly', () => {
    expect(renderThreadCard({ ...card, body: undefined, original: undefined })).toContain('Nothing was read out of it.');
  });

  // Told where the knowledge base counts its days, as the thread's folder is: a file that arrived at
  // 17:31 UTC arrived on the 13th in Shanghai.
  it('the day a file arrived is the day in the zone of the knowledge base', () => {
    expect(renderThreadCard({ ...card, received: '2026-05-12T17:31:00Z', zone: 'Asia/Shanghai' })).toContain('Carried by Jane Doe on 2026-05-13.');
  });
});

// One name for the file and its card both: the card is this plus `.md`, so a folder listing reads
// as an inventory and the two cannot drift apart.
describe('a card that holds the whole text of its file', () => {
  const card = (over: object): string => renderThreadCard({ threadId: 't1', messageId: 'm1', filename: 'Plan.docx', received: '2026-05-12T09:31:00Z', zone: 'UTC', ...over });

  it.each([
    ['with a text', card({ body: 'Terms.' })],
    ['with a sender and a file beside it', card({ body: 'Terms.', sender: 'Jane Doe', original: 'Plan.docx' })],
    ['with the pages of a scan', card({ body: `${SCANNED_PDF_NOTE}\n\n## Images\n\n![image-01.png](./image-01.png)` })],
  ])('is one %s', (_name, document) => {
    expect(holdsWholeText(document)).toBe(true);
  });

  it.each([
    ['of a file that did not come', card({ note: 'throttled: slow down' })],
    ['that says a part is missing', card({ body: 'Terms.', note: 'the pictures could not be read' })],
    ['that says a PDF has no text layer', card({ body: SCANNED_PDF_NOTE })],
    ['with the stamp of the converter', card({ body: 'Terms.' }).replace('attachment_of: ', 'source: ')],
  ])('is not one %s', (_name, document) => {
    expect(holdsWholeText(document)).toBe(false);
  });
});

describe('naming a file inside the thread folder it landed in', () => {
  it('a file keeps the name it was sent under, which is what a reader is looking for', () => {
    expect(text(uniqueName('Contrat.docx', []))).toBe('Contrat.docx');
  });

  // Two attachments of one name in a single thread is ordinary: a form resent after correction
  // keeps its name. Both are kept, told apart by a number.
  it('a second file of the same name in one thread is numbered rather than overwriting the first', () => {
    expect(text(uniqueName('Contrat.docx', ['Contrat.docx']))).toBe('Contrat-2.docx');
    expect(text(uniqueName('Contrat.docx', ['Contrat.docx', 'Contrat-2.docx']))).toBe('Contrat-3.docx');
  });

  it('a file with no extension is numbered without inventing one', () => {
    expect(text(uniqueName('README', ['README']))).toBe('README-2');
  });

  // A leading dot names a hidden file rather than opening an extension, so the number goes on the
  // end of the whole name instead of in front of what looks like one.
  it('a name taken in other letter case is numbered too, since the disk takes them for one file', () => {
    expect(text(uniqueName('report.pdf', ['Report.pdf']))).toBe('report-2.pdf');
  });

  it('a hidden file is numbered whole, since its leading dot opens no extension', () => {
    expect(text(uniqueName('.editorconfig', ['.editorconfig']))).toBe('.editorconfig-2');
  });

  it('a name the filesystem could not hold is made safe before it becomes a path', () => {
    expect(text(uniqueName('Q1/Q2 budget.xlsx', []))).toBe('Q1_Q2 budget.xlsx');
  });
});
