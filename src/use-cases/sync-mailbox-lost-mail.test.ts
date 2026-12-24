import { describe, expect, it } from 'bun:test';
import { ok } from '../domain/result.ts';
import { compareText } from '../domain/utilities/compare-text.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { BUSY, GONE, SAID, copyOf, many, message, run, stateOf } from '../test-helpers/lost-mail-mailbox.ts';
import { createPruneDiskFake } from '../test-helpers/prune-disk-fake.ts';
import { withLostMailOwed } from './lost-mail-owed.ts';
import { createPrune } from './prune.ts';

describe('the first run of a copy that version 0.3.0 kept', () => {
  it('files the conversation that was lost, writes nothing else again, and says so one time', async () => {
    const [kept, lost] = [message('kept'), message('lost')];
    const files = copyOf(['inbox', 'sent'], [kept]);

    const first = await run(files, { mailbox: { inbox: [kept, lost], sent: [] } });
    const second = await run(files, { mailbox: { inbox: [kept, lost], sent: [] } });

    expect(first.asked).toEqual(['lost']);
    expect(first.rendered).toEqual(['conv-lost']);
    expect(first.run.summary).toMatchObject({ converted: 1, failed: 0 });
    expect(first.run.remark).toBe(`${SAID} 1 conversation was missing, and the copy has it now.`);
    expect(first.pages).toEqual(['inbox|0|', 'sent|0|']);
    expect(second.pages).toStrictEqual([]);
    expect(second.rendered).toStrictEqual([]);
    expect(second.run.remark).toBeUndefined();
  });

  it('keeps the cursor of each folder, so what was removed since the last run is still told', async () => {
    const files = copyOf(['inbox']);

    await run(files, { mailbox: { inbox: [message('lost')] } });

    expect((await stateOf(files)).folders).toEqual({ inbox: { name: 'inbox', deltaLink: 'kept-inbox' } });
  });

  it('says that nothing was missing when nothing was', async () => {
    const kept = message('kept');

    const first = await run(copyOf(['inbox'], [kept]), { mailbox: { inbox: [kept] } });

    expect(first.run.remark).toBe(`${SAID} Nothing was missing.`);
    expect(first.asked).toStrictEqual([]);
  });

  it('asks for a conversation by its oldest message, from whichever folder and page that comes', async () => {
    const [reply, first] = [message('b', { conversationId: 'conv-x', received: '2026-09-09T09:00:00Z' }), message('a', { conversationId: 'conv-x' })];

    const ran = await run(copyOf(['inbox', 'sent']), { mailbox: { inbox: [reply], sent: [first] } });

    expect(ran.asked).toEqual(['a']);
    expect(ran.rendered).toEqual(['conv-x']);
  });

  it('keeps what Microsoft refuses in the search, names it, and files it in the next run', async () => {
    const files = copyOf(['inbox']);
    const mailbox = { inbox: [message('a'), message('b', { received: '2026-09-09T09:00:00Z' })] };

    const first = await run(files, { mailbox, headers: { a: BUSY } });
    const second = await run(files, { mailbox });

    expect(first.rendered).toEqual(['conv-b']);
    expect(first.run.summary.failed).toBe(1);
    expect(first.run.remark).toBe(`${SAID} 2 conversations were missing, and the copy has 1 of them now. The next runs ask for the others again.`);
    expect(second.pages).toStrictEqual([]);
    expect(second.rendered).toEqual(['conv-a']);
  });

  it('finds the lost mail of a conversation that is kept for a newer one, which is gone when it is asked for', async () => {
    const lost = message('m4', { conversationId: 'conv-c', flag: 'flagged' });
    const entry = { messageIds: ['m14'], last: '2026-09-09T09:00:00Z', subject: 'Budget', live: false, reason: 'busy' };
    const files = copyOf(['inbox'], [], { unresolved: { 'conv-c': entry } });
    const removed = message('m14', { conversationId: '', isDeleted: true });

    const refused = await run(files, { mailbox: { inbox: [lost] }, news: [removed], headers: { m4: BUSY } });
    const kept = (await stateOf(files)).unresolved?.['conv-c'];
    const next = await run(files, { mailbox: { inbox: [lost] } });

    expect(refused.run.summary.failed).toBe(1);
    expect(kept).toMatchObject({ messageIds: ['m4'], last: '2026-09-09T09:00:00Z', live: true });
    expect(next.rendered).toEqual(['conv-c']);
  });

  it('says that it asks again only for what the next runs ask for', async () => {
    const mailbox = { inbox: [message('a'), message('b'), message('c')] };
    // A run before did not find `a`: when this one does not either, it is gone.
    const unresolved = { 'conv-a': { messageIds: ['a'], last: '2026-09-08T09:00:00Z', subject: 'Budget', live: false, reason: 'x', notFound: ['a'] } };

    const gone = await run(copyOf(['inbox'], [], { unresolved }), { mailbox, headers: { a: GONE } });
    const both = await run(copyOf(['inbox'], [], { unresolved }), { mailbox, headers: { a: GONE, b: BUSY } });
    const first = await run(copyOf(['inbox']), { mailbox, headers: { a: GONE } });

    expect(gone.run.remark).toBe(`${SAID} 3 conversations were missing, and the copy has 2 of them now.`);
    expect(both.run.remark).toBe(`${SAID} 3 conversations were missing, and the copy has 1 of them now. The next runs ask for 1 of them again.`);
    expect(first.run.remark).toBe(`${SAID} 3 conversations were missing, and the copy has 2 of them now. The next runs ask for the others again.`);
  });

  it('brings back no conversation that a prune let go, but one with an open flag', async () => {
    const files = copyOf(['inbox'], [], { prunedBefore: '2026-09-09' });
    const mailbox = { inbox: [message('old'), message('flagged', { flag: 'flagged' }), message('new', { received: '2026-09-09T09:00:00Z' })] };

    expect((await run(files, { mailbox })).rendered.toSorted(compareText)).toEqual(['conv-flagged', 'conv-new']);
  });

  it('leaves the search to the first run that writes, when it is a dry run', async () => {
    const files = copyOf(['inbox']);
    const mailbox = { inbox: [message('lost')] };

    const dry = await run(files, { mailbox, dryRun: true });

    expect(dry.pages).toStrictEqual([]);
    expect((await run(files, { mailbox })).rendered).toEqual(['conv-lost']);
  });
});

describe('a prune before the first run after the update', () => {
  it('leaves the search to that run, which brings back nothing the prune let go', async () => {
    const files = copyOf(['inbox'], [message('pruned')]);
    const owed = withLostMailOwed(files);
    const prune = createPrune({
      files: owed,
      disk: createPruneDiskFake(files),
      logger: createLoggerFake(),
      kbRoot: 'kb',
      timezone: 'UTC',
      today: () => '2026-09-16',
      sources: async () => ok([]),
      owesDelete: async () => undefined,
    });
    await prune({ days: 7, dryRun: false, skip: [], keepFolders: [], keepList: new Set() });

    const ran = await run(files, { mailbox: { inbox: [message('pruned'), message('lost', { received: '2026-09-10T09:00:00Z' })] } });

    expect((await stateOf(files)).prunedBefore).toBe('2026-09-09');
    expect(ran.rendered).toEqual(['conv-lost']);
  });
});

describe('a copy with nothing to look for', () => {
  it('is a new one, in its first run and after it', async () => {
    const files = createFilesFake();
    const mailbox = { inbox: [message('a')] };

    const first = await run(files, { mailbox });
    const second = await run(files, { mailbox });

    expect(first.pages).toEqual(['inbox|0|']);
    expect(first.run.remark).toBeUndefined();
    expect(second.pages).toStrictEqual([]);
    expect(second.run.remark).toBeUndefined();
  });

  it('reads a folder without a cursor one time, not two', async () => {
    const ran = await run(copyOf(['inbox']), { mailbox: { inbox: [], fresh: [message('a')] } });

    expect(ran.pages).toEqual(['inbox|0|', 'fresh|0|']);
  });

  it('reads each folder one time when the run reaches further back', async () => {
    const files = copyOf(['inbox'], [], { since: '2026-09-09' });

    const ran = await run(files, { mailbox: { inbox: [message('a')] }, since: '2026-09-01' });

    expect(ran.pages).toEqual(['inbox|0|2026-09-01']);
    expect(ran.rendered).toEqual(['conv-a']);
    // The sweep brought it, not the search: whether it was missing is not known.
    expect(ran.run.remark).toBeUndefined();
  });
});

describe('a mailbox of 2,000 messages with a complete copy', () => {
  it('costs one call for 100 messages, and one for each conversation that is missing', async () => {
    // 400 conversations of five messages in four folders, with one conversation in 200 missing.
    const all = many(2000, (at) => ({ conversationId: `conv-${String(at % 400)}` }));
    const folders = ['inbox', 'sent', 'archive', 'projects'];
    const mailbox = Object.fromEntries(folders.map((folder, at) => [folder, all.filter((_one, index) => index % folders.length === at)]));
    const files = copyOf(
      folders,
      all.slice(0, 400).filter((_one, at) => at % 200 !== 0)
    );

    const ran = await run(files, { mailbox });

    expect(ran.pages).toHaveLength(20);
    expect(ran.asked).toHaveLength(2);
    expect(ran.rendered).toHaveLength(2);
  });
});
