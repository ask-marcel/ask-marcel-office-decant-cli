import { describe, expect, it } from 'bun:test';
import type { ReportEntry } from '../domain/report.ts';
import { compareText } from '../domain/utilities/compare-text.ts';
import { BUSY, EXPIRED, SAID, copyOf, many, message, run, sync } from '../test-helpers/lost-mail-mailbox.ts';
import type { MailReaderError } from './ports/mail-reader.ts';

describe('a search that Microsoft stops', () => {
  const inbox = many(250, (at) => ({ conversationId: `conv-${String(at % 25)}` }));
  const stoppedIn = (folder: string): ReportEntry => ({
    path: `the search for mail that is missing, folder ${folder}`,
    reason: 'it stopped, and the next run goes on from there: TooManyRequests',
  });

  it('is named as failed, does not stop the run, and goes on from the page it stopped at', async () => {
    const files = copyOf(['archive', 'inbox']);
    const mailbox = { archive: [message('old')], inbox };
    const news = [message('today', { received: '2026-09-10T09:00:00Z' })];

    const first = await run(files, { mailbox, news, refuse: { 'inbox|100|': BUSY } });
    const second = await run(files, { mailbox });

    expect(first.rendered).toEqual(['conv-today']);
    expect(first.run.notes.failed).toEqual([stoppedIn('inbox')]);
    expect(first.run.summary.failed).toBe(1);
    expect(first.run.remark).toBeUndefined();
    expect(second.pages).toEqual(['inbox|100|', 'inbox|200|']);
    expect(second.rendered).toHaveLength(26);
    expect(second.run.remark).toBe(`${SAID} 26 conversations were missing, and the copy has them now.`);
  });

  it('starts the folder again, one time in a run, when Outlook no longer takes the page link', async () => {
    const files = copyOf(['inbox']);
    await run(files, { mailbox: { inbox }, refuse: { 'inbox|100|': BUSY } });

    const lasting = await run(files, { mailbox: { inbox }, refuse: { 'inbox|100|': EXPIRED } });
    const last = await run(files, { mailbox: { inbox } });

    expect(lasting.pages).toEqual(['inbox|100|', 'inbox|0|', 'inbox|100|']);
    expect(lasting.run.notes.failed).toHaveLength(1);
    expect(lasting.rendered).toHaveLength(25);
    expect(last.rendered).toStrictEqual([]);
    expect(last.run.summary.failed).toBe(0);
  });

  it('reads that folder to its end when it is read again, also past a page link that it saw before', async () => {
    const files = copyOf(['inbox']);
    let refusals = 1;
    const refuse = {
      get 'inbox|200|'(): MailReaderError | undefined {
        refusals -= 1;
        return refusals === 0 ? EXPIRED : undefined;
      },
    };
    const lost = many(250, (at) => ({ conversationId: at > 200 ? 'conv-lost' : 'conv-held' }));

    const ran = await run(files, { mailbox: { inbox: lost }, refuse });

    expect(ran.pages).toEqual(['inbox|0|', 'inbox|100|', 'inbox|200|', 'inbox|0|', 'inbox|100|', 'inbox|200|']);
    expect(ran.rendered.toSorted(compareText)).toEqual(['conv-held', 'conv-lost']);
  });

  it('files a lost conversation one time when a new message brought it in between', async () => {
    const files = copyOf(['inbox']);
    await run(files, { mailbox: { inbox }, refuse: { 'inbox|100|': BUSY } });
    const reply = message('reply', { conversationId: 'conv-0', received: '2026-09-10T09:00:00Z' });
    const between = await run(files, { mailbox: { inbox }, news: [reply], refuse: { 'inbox|100|': BUSY } });

    const last = await run(files, { mailbox: { inbox } });

    expect(between.rendered).toEqual(['conv-0']);
    expect(last.rendered).toHaveLength(24);
    expect(last.run.remark).toContain('24 conversations were missing');
  });

  it('is saved every 50 pages, so a run that is killed goes on from there', async () => {
    const files = copyOf(['inbox']);
    const mailbox = { inbox: many(5300, (at) => ({ conversationId: `conv-${String(at % 20)}` })) };
    const killed = await sync(files, { mailbox, stopAt: 'inbox|5200|' }).catch((cause: unknown) => String(cause));

    const next = await run(files, { mailbox });

    expect(killed).toContain('killed');
    expect(next.pages[0]).toBe('inbox|5000|');
    expect(next.pages).toHaveLength(3);
    expect(next.rendered).toHaveLength(20);
  });

  it('leaves the folders after a busy one to the next run, which reads them first', async () => {
    const files = copyOf(['inbox', 'sent']);
    const mailbox = { inbox, sent: [message('sent')] };

    const first = await run(files, { mailbox, refuse: { 'inbox|100|': BUSY } });
    const second = await run(files, { mailbox, refuse: { 'inbox|100|': BUSY } });

    expect(first.pages).toEqual(['inbox|0|', 'inbox|100|']);
    expect(second.pages).toEqual(['sent|0|', 'inbox|100|']);
  });
});

describe('a search from a later day, in a run that stops before its end', () => {
  const old = message('old', { received: '2026-08-10T09:00:00Z' });

  it('does not hide what was lost before that day from a run that reaches further back', async () => {
    const files = copyOf(['inbox']);
    const mailbox = { inbox: [old] };

    const stopped = await sync(files, { mailbox, since: '2026-09-01', sweepRefused: BUSY });
    const next = await run(files, { mailbox });

    expect(stopped.ok).toBe(false);
    expect(next.rendered).toEqual(['conv-old']);
  });

  it('does not hide it either when the search itself stopped part way', async () => {
    const files = copyOf(['inbox']);
    const mailbox = { inbox: [...many(150), old] };

    const stopped = await sync(files, { mailbox, since: '2026-09-01', refuse: { 'inbox|100|2026-09-01': BUSY }, sweepRefused: BUSY });
    const next = await run(files, { mailbox });

    expect(stopped.ok).toBe(false);
    expect(next.rendered).toContain('conv-old');
    expect(next.rendered).toHaveLength(151);
  });
});

describe('a folder that Microsoft refuses for good', () => {
  const REFUSED: MailReaderError = { kind: 'permanent', status: 403, message: 'ErrorAccessDenied' };
  const mailbox = { inbox: [message('a')], shut: [message('b')], sent: [message('c')] };

  it('holds no other folder: what the others lost is filed at once, and only this one is read again', async () => {
    const files = copyOf(['shut', 'inbox', 'sent']);

    const first = await run(files, { mailbox, refuse: { 'shut|0|': REFUSED } });
    const second = await run(files, { mailbox, refuse: { 'shut|0|': REFUSED } });
    const third = await run(files, { mailbox });
    const fourth = await run(files, { mailbox });

    expect(first.rendered.toSorted(compareText)).toEqual(['conv-a', 'conv-c']);
    expect(first.run.remark).toBe(`${SAID} In the folders that it read: 2 conversations were missing, and the copy has them now.`);
    expect(first.run.summary.failed).toBe(1);
    expect([second.pages, second.run.summary.failed, second.run.remark]).toEqual([['shut|0|'], 1, undefined]);
    expect([third.pages, third.rendered, third.run.summary.failed]).toEqual([['shut|0|'], ['conv-b'], 0]);
    expect(fourth.pages).toStrictEqual([]);
  });

  it('keeps the search silent when it is the only folder, until it is read', async () => {
    const files = copyOf(['shut'], [message('b')]);
    const one = { shut: mailbox.shut };

    const first = await run(files, { mailbox: one, refuse: { 'shut|0|': REFUSED } });
    const last = await run(files, { mailbox: one });

    expect(first.run.remark).toBeUndefined();
    expect(first.run.summary.failed).toBe(1);
    expect(last.run.remark).toBe(`${SAID} Nothing was missing.`);
  });

  it('is left out of what the search says when the others lost nothing', async () => {
    const files = copyOf(['shut', 'inbox'], [message('a')]);

    const first = await run(files, { mailbox: { inbox: mailbox.inbox, shut: mailbox.shut }, refuse: { 'shut|0|': REFUSED } });

    expect(first.run.remark).toBe(`${SAID} In the folders that it read: Nothing was missing.`);
  });

  it('is said to have lost nothing only when nothing was told before', async () => {
    const files = copyOf(['shut', 'inbox'], [message('b')]);
    const two = { inbox: mailbox.inbox, shut: mailbox.shut };
    await run(files, { mailbox: two, refuse: { 'shut|0|': REFUSED } });

    const last = await run(files, { mailbox: two });

    expect(last.pages).toEqual(['shut|0|']);
    expect(last.run.remark).toBeUndefined();
  });
});

describe('a copy that reaches back to a day', () => {
  it('is searched from that day', async () => {
    const mailbox = { inbox: [message('before'), message('after', { received: '2026-09-09T09:00:00Z' })] };

    const ran = await run(copyOf(['inbox'], [], { since: '2026-09-09' }), { mailbox, since: '2026-09-09' });

    expect(ran.pages).toEqual(['inbox|0|2026-09-09']);
    expect(ran.rendered).toEqual(['conv-after']);
  });

  it('has a folder read whole when the read from the day returns more than Microsoft says it can', async () => {
    const mailbox = { inbox: many(4000, (at) => ({ conversationId: `conv-${String(at % 10)}` })) };

    const ran = await run(copyOf(['inbox'], [], { since: '2026-09-08' }), { mailbox, since: '2026-09-08' });

    expect(ran.pages.filter((name) => name.endsWith('|2026-09-08'))).toHaveLength(40);
    expect(ran.pages.filter((name) => name.endsWith('|'))).toHaveLength(40);
    expect(ran.rendered).toHaveLength(10);
  });
});
