import { describe, expect, it } from 'bun:test';
import { CONV, LINK_BODIES, message, run } from '../test-helpers/thread-harness.ts';
import { ok } from '../domain/result.ts';
import type { MailReaderError } from './ports/mail-reader.ts';
import { busyThread } from './render-thread.ts';

const CASES: ReadonlyArray<{ readonly error: MailReaderError; readonly busy: boolean }> = [
  { error: { kind: 'transient', message: 'timeout' }, busy: true },
  { error: { kind: 'throttled', message: 'too many requests' }, busy: true },
  { error: { kind: 'permanent', message: 'no access' }, busy: false },
];

describe('a thread that landed without the list of the files of a message', () => {
  for (const { error, busy } of CASES) {
    it(`says that Microsoft is busy only when it is: ${error.kind}`, async () => {
      const attached = await run({ reader: { conversations: { [CONV]: [message({ hasAttachments: true })] }, failAttachmentList: error } });
      const linked = await run({ reader: { conversations: { [CONV]: [message()] }, bodies: LINK_BODIES, failCalls: { sharepointLinks: error } } });

      for (const { outcome } of [attached, linked]) {
        expect(outcome?.kind === 'rendered' && outcome.thread.filesFailed).toHaveLength(1);
        expect(outcome === undefined ? undefined : busyThread(ok(outcome))).toBe(busy);
      }
    });
  }

  it('says nothing of it when nothing was refused', async () => {
    const { outcome } = await run({ reader: { conversations: { [CONV]: [message()] } } });

    expect(outcome?.kind === 'rendered' && 'listBusy' in outcome.thread).toBe(false);
  });
});
