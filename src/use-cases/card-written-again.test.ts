import { describe, expect, it } from 'bun:test';
import { renderThreadCard, textOfStored } from '../domain/thread-card.ts';
import type { MailReaderSeed } from '../test-helpers/mail-reader-fake.ts';
import { ATTACHMENTS_STORE, CONV, message, run, THREAD_FOLDER, THREAD_RELATIVE } from '../test-helpers/thread-harness.ts';

type Written = Awaited<ReturnType<typeof run>>;

const NAME = 'Budget.xlsx';
const CARD = `${ATTACHMENTS_STORE}/${NAME}.md`;
const READER: MailReaderSeed = {
  conversations: { [CONV]: [message({ hasAttachments: true })] },
  attachments: { m1: [{ id: 'a1', name: NAME, contentType: '', size: 10, isInline: false }] },
};

const again = async (before: Written, card: string): Promise<Written> => {
  if (before.outcome?.kind !== 'rendered') throw new Error('the thread was not written');
  const { record, attachments } = before.outcome.thread;
  const texts = { ...Object.fromEntries(before.files.written), [CARD]: card };
  return run({ reader: READER, folder: THREAD_FOLDER, file: THREAD_RELATIVE, attachments, names: record.names, held: record.files, files: { texts } });
};

const cardOf = (done: Written): string => done.files.written.get(CARD) ?? '';

describe('the card of an attachment whose conversation is written again', () => {
  it('stays the same card, with one head', async () => {
    const first = await run({ reader: READER });
    const second = await again(first, cardOf(first));

    expect(cardOf(first).split('Carried by')).toHaveLength(2);
    expect(cardOf(second)).toBe(cardOf(first));
  });

  it('loses the heads that the writes of version 0.3.0 put one above the other', async () => {
    const first = await run({ reader: READER });
    const [stamp = '', head = '', text = ''] = cardOf(first).split(/(?<=---\n\n)|(?=converted)/);
    const grown = `${stamp}${head}${head}${head}${text}\n\n`;

    expect(cardOf(await again(first, grown))).toBe(cardOf(first));
  });
});

describe('the text of a card', () => {
  const card = (body: string, note?: string): string =>
    renderThreadCard({ threadId: 't1', messageId: 'm1', filename: 'A.txt', received: '2026-05-12T09:31:00Z', zone: 'UTC', body, note });

  it('is what stands under the head and under the line that a part is missing', () => {
    expect(textOfStored(card('# A title\n\nCarried away.', 'the pictures'))).toBe('# A title\n\nCarried away.');
  });

  it('is the whole of a document that the converter wrote', () => {
    expect(textOfStored('---\nname: A\n---\n\n# A.txt\n\nCarried on 2026-05-12.\n\ntext\n')).toBe('# A.txt\n\nCarried on 2026-05-12.\n\ntext');
  });
});
