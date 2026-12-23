import { describe, expect, it } from 'bun:test';
import { commands } from '@ask-marcel/office-read';
import { err, ok } from '../domain/result.ts';
import { createChatReaderFromCall } from '../infra/chat-reader-marcel.ts';
import type { MarcelApi, MarcelCommand } from '../infra/drive-reader-marcel.ts';
import { createDriveReaderFromApi, createMarcelCall } from '../infra/drive-reader-marcel.ts';
import { createNotebookReaderFromCall } from '../infra/notebook-reader-marcel.ts';
import type { GraphAnswer } from '../infra/whole-answers.ts';
import { createClockFake } from '../test-helpers/clock-fake.ts';
import type { FilesFake } from '../test-helpers/files-fake.ts';
import { createFilesFake } from '../test-helpers/files-fake.ts';
import { createLoggerFake } from '../test-helpers/logger-fake.ts';
import { createPromptFake } from '../test-helpers/prompt-fake.ts';
import type { SourceRun } from '../use-cases/sync-site.ts';
import { buildDeps } from './build-deps.ts';
import { readConfig } from './config.ts';
import { withPdfRenders } from './pdf-renders.ts';

// The real commands of the library on a graph of this file, so what is proved is the way of the bytes
// from an answer of Microsoft to the knowledge base, and no request leaves this computer.
const LIBRARY = commands as Readonly<Partial<Record<string, MarcelCommand>>>;

const answerOf = (contentType: string, content: string): GraphAnswer => {
  const size = Buffer.byteLength(content);
  return ok(contentType.startsWith('text/') ? { contentType, size, text: content } : { contentType, size, base64: Buffer.from(content).toString('base64') });
};

type Bytes = Readonly<Record<string, GraphAnswer>>;

const notFound = (address: string): GraphAnswer => err({ type: 'api_error', status: 404, message: `nothing at ${address}` });

// Every file of the drive says 20 bytes, apart from the one that is really empty.
const graphOf = (bytes: Bytes, asked: string[] = []): object => ({
  get: async (path: string): Promise<GraphAnswer> =>
    ok({
      id: path.slice(path.lastIndexOf('/') + 1),
      name: `${path.slice(path.lastIndexOf('/') + 1)}`,
      size: path.includes('Zero') ? 0 : 20,
    }),
  getBinary: async (path: string): Promise<GraphAnswer> => {
    asked.push(path);
    return bytes[path] ?? notFound(path);
  },
  fetchUrl: async (url: string): Promise<GraphAnswer> => notFound(url),
  teamsChatIc3: async (): Promise<GraphAnswer> =>
    ok({
      content: '<p>Look</p><img itemtype="http://schema.skype.com/AMSImage" src="https://eu-api.asm.skype.com/v1/objects/0-weu-1/views/imgo">',
    }),
  teamsChatMedia: async (url: string): Promise<GraphAnswer> => bytes[url] ?? notFound(url),
});

const apiOf = (bytes: Bytes, asked: string[] = []): MarcelApi => ({
  graph: graphOf(bytes, asked),
  fs: {},
  commands: LIBRARY,
  sleep: async () => undefined,
});

const contentOf = (item: string): string => `/drives/b!1/items/${item}/content`;

const transient = (message: string): object => ({
  ok: false,
  error: { kind: 'transient', message },
});

// The first run loads the converters of the library, which takes seconds on a busy computer.
describe('one run in which Microsoft answers 200 with no bytes', () => {
  const CHANGED = ['Brief.md', 'Plan.pdf', 'Budget.xlsx', 'Zero.txt'];

  const itemAt = (name: string, version: string): object => ({
    id: name,
    name,
    size: name === 'Zero.txt' ? 0 : 20,
    file: {},
    cTag: version,
    lastModifiedDateTime: '2026-12-22T09:00:00Z',
    webUrl: `https://tenant.sharepoint.com/${name}`,
    parentReference: { path: '/drives/b!1/root:' },
  });

  // One run over the library: what the listing names as changed, and the bytes of each file.
  const run = async (files: FilesFake, changed: ReadonlyArray<object>, bytes: Bytes): Promise<ReadonlyArray<SourceRun>> => {
    const listing = (value: unknown): MarcelCommand => ({
      execute: async () => ok(value),
    });
    const deps = buildDeps(
      readConfig({
        env: {},
        interactive: false,
        timezone: 'UTC',
        machineTimezone: 'UTC',
      }),
      {
        files,
        logger: createLoggerFake(),
        prompt: createPromptFake([]),
        clock: createClockFake(),
        api: {
          ...apiOf(bytes),
          commands: {
            ...LIBRARY,
            'get-sharepoint-site': listing({
              id: 's-1',
              displayName: 'Contoso',
              webUrl: 'https://tenant.sharepoint.com/sites/contoso',
            }),
            'get-sharepoint-site-by-path': listing({
              id: 's-1',
              displayName: 'Contoso',
              webUrl: 'https://tenant.sharepoint.com/sites/contoso',
            }),
            'list-sharepoint-site-members': listing({ value: [] }),
            'list-sharepoint-site-drives': listing({
              value: [{ id: 'b!1', name: 'Documents' }],
            }),
            'get-drive-root-item': listing({ id: 'root' }),
            'get-drive-delta': listing({
              value: changed,
              '@odata.deltaLink': 'https://graph.microsoft.com/v1.0/delta?token=1',
            }),
            'next-page': listing({
              value: changed,
              '@odata.deltaLink': 'https://graph.microsoft.com/v1.0/delta?token=2',
            }),
            'extract-drive-item-images': listing({ count: 0, media: [] }),
          },
          convertBytes: async (content) => ok({ text: new TextDecoder().decode(content) }),
        },
      }
    );
    const ran = await deps.runSync({
      command: 'sync',
      siteUrl: 'https://tenant.sharepoint.com/sites/contoso',
      driveIds: ['b!1'],
      maxBytes: 1000,
      concurrency: 1,
      dryRun: false,
    });
    if (!ran.ok) throw new Error(JSON.stringify(ran.error));
    return ran.value;
  };

  const all = (content: string): Bytes => Object.fromEntries(CHANGED.map((name) => [contentOf(name), answerOf('application/octet-stream', name === 'Zero.txt' ? '' : content)]));

  const holding = (files: FilesFake, words: string): ReadonlyArray<string> =>
    [...files.written].filter(([path, text]) => path.endsWith('.md') && text.includes(words)).map(([path]) => path);

  it('keeps every note and file, names each as failed, and the next run brings the new words', async () => {
    const files = createFilesFake({ directories: { kb: [] } });
    await run(
      files,
      CHANGED.map((name) => itemAt(name, 'v1')),
      all('the first words here')
    );
    const noted = holding(files, 'the first words here');
    const kept = [...files.binary].map(([path, bytes]) => [path, bytes.byteLength]);

    const failing = await run(
      files,
      CHANGED.map((name) => itemAt(name, 'v2')),
      all('')
    );

    expect(noted).toHaveLength(3);
    expect(holding(files, 'the first words here')).toEqual(noted);
    expect([...files.binary].map(([path, bytes]) => [path, bytes.byteLength])).toEqual(kept);
    expect(failing[0]?.summary.failed).toBe(3);
    expect(failing[0]?.notes.failed.map((one) => one.reason)).toEqual(Array.from({ length: 3 }, () => 'transient: Microsoft answered with 0 bytes for a file of 20 bytes'));

    const after = await run(files, [], all('the other words here'));

    expect(after[0]?.summary.failed).toBe(0);
    expect(holding(files, 'the other words here')).toEqual(noted);
  }, 30_000);
});

describe('the readers on the commands of the library', () => {
  it('a file, its text, its PDF, its pictures and a Loop page of 0 bytes are reads to try again', async () => {
    const asked: string[] = [];
    const none = answerOf('text/html', '');
    const reader = createDriveReaderFromApi(
      apiOf(
        {
          [contentOf('Plan.pdf')]: none,
          [contentOf('Deck.pptx')]: none,
          [`${contentOf('Deck.pptx')}?format=pdf`]: none,
          [`${contentOf('Notes.loop')}?format=html`]: none,
        },
        asked
      )
    );
    const failed = transient('Microsoft answered with 0 bytes for a file of 20 bytes');
    const at = (itemId: string): { driveId: string; itemId: string } => ({
      driveId: 'b!1',
      itemId,
    });

    expect(await reader.bytes(at('Plan.pdf'))).toEqual(failed as never);
    expect(asked).toHaveLength(4);
    expect(await reader.markdown(at('Plan.pdf'))).toEqual(failed as never);
    expect(await reader.pdf(at('Deck.pptx'))).toEqual(failed as never);
    expect(await reader.images(at('Deck.pptx'))).toEqual(failed as never);
    expect(await reader.markdown(at('Notes.loop'))).toEqual(failed as never);
  });

  it('a file that is really empty comes as the 0 bytes it has', async () => {
    const reader = createDriveReaderFromApi(apiOf({ [contentOf('Zero.txt')]: answerOf('text/plain', '') }));

    expect(await reader.bytes({ driveId: 'b!1', itemId: 'Zero.txt' })).toEqual(ok(new Uint8Array()));
  });

  it('a notebook page of 0 bytes is a read to try again, and one with nothing on it is an empty page', async () => {
    const site = {
      id: 'n-1',
      name: 'Notes',
      site: { id: 's-1', name: 'Contoso' },
    } as never;
    const own = { id: 'n-2', name: 'Mine' } as never;
    const page = '<html><head><title></title></head><body></body></html>';
    const of = (content: string): ReturnType<typeof createNotebookReaderFromCall> =>
      createNotebookReaderFromCall(
        createMarcelCall(
          apiOf({
            '/sites/s-1/onenote/pages/p-1/content': answerOf('text/html', content),
            '/me/onenote/pages/p-1/content': answerOf('text/html', content),
          })
        )
      );
    const failed = transient('Microsoft answered with 0 bytes for a page of a notebook');

    expect(await of('').pageMarkdown(site, 'p-1')).toEqual(failed as never);
    expect(await of('').pageMarkdown(own, 'p-1')).toEqual(failed as never);
    expect(await of(page).pageMarkdown(site, 'p-1')).toEqual(ok(''));
    expect(await of(page).pageMarkdown(own, 'p-1')).toEqual(ok(''));
  });

  it('a picture of a chat of 0 bytes is a read to try again, and a whole one comes with its kind', async () => {
    const PICTURE = 'https://eu-api.asm.skype.com/v1/objects/0-weu-1/views/imgo';
    const of = (content: string): ReturnType<typeof createChatReaderFromCall> => createChatReaderFromCall(createMarcelCall(apiOf({ [PICTURE]: answerOf('image/png', content) })));

    expect(await of('').pictures('c-1', 'm-1')).toMatchObject(transient('Microsoft answered with 0 bytes for a picture'));
    expect(await of('PNG').pictures('c-1', 'm-1')).toMatchObject({
      ok: true,
      value: [{ path: 'image-1.png' }],
    });
  });

  it('a deck of a mail that the write package renders to 0 bytes is a read to try again', async () => {
    const render: MarcelCommand = {
      execute: async (graph) => (graph as { getBinary: (path: string) => Promise<GraphAnswer> }).getBinary(`${contentOf('Deck.pptx')}?format=pdf`),
    };
    const registry = withPdfRenders(
      {},
      { 'convert-mail-attachment-to-pdf': render },
      graphOf({
        [`${contentOf('Deck.pptx')}?format=pdf`]: answerOf('application/pdf', ''),
      })
    );

    expect(await registry['convert-mail-attachment-to-pdf']?.execute({}, {})).toMatchObject({ ok: false, error: { type: 'network_error' } });
  });
});
