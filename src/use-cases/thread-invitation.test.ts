import { describe, expect, it } from 'bun:test';
import type { MailAttachmentSeed } from '../test-helpers/mail-reader-fake.ts';
import { ATTACHMENTS_STORE, CONV, message, run } from '../test-helpers/thread-harness.ts';

describe('an invitation that a mail carries', () => {
  it('an invitation that says what its mail says does not say it again, and one of another mail does', async () => {
    const invite = (text: string): string => `BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nSUMMARY:Offsite\r\nDESCRIPTION:${text}\r\nEND:VEVENT\r\nEND:VCALENDAR`;
    const file = (id: string, name: string): MailAttachmentSeed => ({ id, name, contentType: 'text/calendar', size: 300, isInline: false });
    const reader = {
      conversations: { [CONV]: [message({ id: 'm1', hasAttachments: true }), message({ id: 'm2', received: '2026-05-13T10:00:00Z', hasAttachments: true })] },
      bodies: { m1: 'Hello,\n\nBring **boots** and a coat, for it rains there.', m2: 'Thank you.' },
      attachments: { m1: [file('one', 'one.ics')], m2: [file('two', 'two.ics')] },
      attachmentTexts: { one: invite('Bring boots and a coat, for it rains there.'), two: invite('Bring boots and a coat, for it rains there.') },
    };
    const { files } = await run({ reader });

    expect(files.written.get(`${ATTACHMENTS_STORE}/one.ics.md`)).toContain('_The mail or the event that it came with has the same text._');
    expect(files.written.get(`${ATTACHMENTS_STORE}/two.ics.md`)).toContain('Bring boots and a coat');
  });
});
