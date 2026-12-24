import { describe, expect, it } from 'bun:test';
import type { ReportEntry } from '../domain/report.ts';
import type { MailReaderError, UnopenedLink } from './ports/mail-reader.ts';
import { CONV, LINK_BODIES, THREAD_FOLDER, THREAD_RELATIVE, message, run } from '../test-helpers/thread-harness.ts';

const URL_OF_LINK = 'https://contoso.sharepoint.com/sites/team/Venue.docx';

type Rendered = Awaited<ReturnType<typeof run>>;

type Left = { readonly skipped: ReadonlyArray<ReportEntry>; readonly failed: ReadonlyArray<ReportEntry>; readonly events: ReadonlyArray<string>; readonly document: boolean };

// A thread whose one message links to a report that arrives, and to `link`.
const rendered = async (link: UnopenedLink): Promise<Rendered> =>
  run({
    reader: {
      conversations: { [CONV]: [message()] },
      bodies: LINK_BODIES,
      unopened: { m1: [link] },
      links: { m1: [{ url: 'https://contoso.sharepoint.com/x', driveId: 'b!one', itemId: '01ABC', name: 'Report.docx' }] },
    },
    drive: {
      items: {
        '01ABC': {
          id: '01ABC',
          name: 'Report.docx',
          kind: 'file',
          size: 1,
          path: 'Report.docx',
          lastModified: '2026-05-11T08:00:00Z',
          modifiedBy: 'Jane Doe',
          cTag: 'c1',
          webUrl: '',
        },
      },
    },
  });

const leftBy = async (link: UnopenedLink): Promise<Left> => {
  const { outcome, files, logger } = await rendered(link);
  const thread = outcome?.kind === 'rendered' ? outcome.thread : undefined;
  return {
    skipped: thread?.filesSkipped ?? [],
    failed: thread?.filesFailed ?? [],
    events: logger.calls.map((call) => call.event),
    document: files.written.has(`kb/Mailbox/threads/${THREAD_FOLDER}/_linked/Report.docx.md`),
  };
};

const refusedWith = (error: MailReaderError): UnopenedLink => ({ url: URL_OF_LINK, name: URL_OF_LINK, error });

const named = (reason: string): ReportEntry => ({
  path: `${THREAD_RELATIVE}: ${URL_OF_LINK}`,
  reason,
  place: THREAD_RELATIVE,
  item: URL_OF_LINK,
  messageId: 'm1',
  url: URL_OF_LINK,
});

describe('a link of a mail that did not lead to its file', () => {
  it('is named as failed when the source may open it later, so the thread is written again, and the other file still comes', async () => {
    for (const error of [
      { kind: 'throttled', message: 'busy' },
      { kind: 'transient', message: 'busy' },
      { kind: 'auth', message: 'busy' },
    ] as const) {
      expect(await leftBy(refusedWith(error))).toEqual({ skipped: [], failed: [named(`${error.kind}: busy`)], events: ['linked.unopened'], document: true });
    }
  });

  it('is left in place, with the reason, when no later run can open it', async () => {
    const reasonFor = async (error: MailReaderError): Promise<Left> => leftBy(refusedWith(error));
    const left = (reason: string): Left => ({ skipped: [named(reason)], failed: [], events: [], document: true });
    const gone = left('the link leads to no file: it was deleted or moved at the source, or the link was withdrawn');

    expect(await reasonFor({ kind: 'permanent', status: 403, message: 'accessDenied' })).toEqual(
      left('no access: you cannot open it at the source, ask its owner to share it with you')
    );
    expect(await reasonFor({ kind: 'permanent', status: 404, message: 'itemNotFound' })).toEqual(gone);
    expect(await reasonFor({ kind: 'permanent', status: 410, message: 'gone' })).toEqual(gone);
    expect(await reasonFor({ kind: 'permanent', status: 400, message: 'invalidRequest' })).toEqual(left('the source does not open this link: invalidRequest'));
  });

  it('is asked for on two later days only when the source refused it for itself', async () => {
    const askedAgain = async (link: UnopenedLink): Promise<unknown> => {
      const { outcome } = await rendered(link);
      return outcome?.kind === 'rendered' ? outcome.thread.refusedLinks : outcome;
    };

    for (const status of [403, 404, 410]) expect(await askedAgain(refusedWith({ kind: 'permanent', status, message: 'refused' }))).toEqual([{ url: URL_OF_LINK }]);
    expect(await askedAgain(refusedWith({ kind: 'permanent', status: 400, message: 'invalidRequest' }))).toBeUndefined();
    expect(await askedAgain(refusedWith({ kind: 'throttled', message: 'busy' }))).toBeUndefined();
    expect(await askedAgain({ name: 'a link', error: { kind: 'permanent', status: 403, message: 'accessDenied' } })).toBeUndefined();
  });

  it('is named by its words alone when it is a count of links with no address', async () => {
    const { skipped } = await leftBy({ name: 'links after the first 25 (3)', reason: 'only the first 25 links of a message are opened' });

    expect(skipped).toEqual([
      {
        path: `${THREAD_RELATIVE}: links after the first 25 (3)`,
        reason: 'only the first 25 links of a message are opened',
        place: THREAD_RELATIVE,
        item: 'links after the first 25 (3)',
        messageId: 'm1',
      },
    ]);
  });
});

describe('a linked file that was copied before, and that the source refuses now', () => {
  const REPORT_CARD = `kb/Mailbox/threads/${THREAD_FOLDER}/_linked/Report.docx.md`;
  const reader = {
    conversations: { [CONV]: [message()] },
    bodies: LINK_BODIES,
    links: { m1: [{ url: 'https://contoso.sharepoint.com/x', driveId: 'b!one', itemId: '01ABC', name: 'Report.docx' }] },
  };
  const refusedLater = async (card: string): Promise<Rendered> =>
    run({
      reader,
      drive: { failWith: { kind: 'permanent', status: 403, message: 'accessDenied' } },
      folder: THREAD_FOLDER,
      file: THREAD_RELATIVE,
      links: { 'b!one:01ABC': 'Report.docx' },
      held: [REPORT_CARD],
      files: { texts: { [REPORT_CARD]: card } },
    });
  const head = '---\nlinked_from: m1\n---\n\n# Report.docx\n\n';

  it('keeps its text when the copy came without its pictures, so that no version of it is known', async () => {
    const card = `${head}Pointed at on 2026-05-13.\n\nThe budget is 40.\n`;
    const { files, outcome } = await refusedLater(card);

    expect(files.written.get(REPORT_CARD)).toBe(card);
    expect(files.moves).toHaveLength(0);
    expect(outcome?.kind === 'rendered' && outcome.thread.refusedLinks).toEqual([{ driveId: 'b!one', itemId: '01ABC' }]);
  });

  it('gets a card that says why when the copy held no text', async () => {
    const { files } = await refusedLater(`${head}> an old reason\n`);

    expect(files.written.get(REPORT_CARD)).toContain('no access');
  });
});
