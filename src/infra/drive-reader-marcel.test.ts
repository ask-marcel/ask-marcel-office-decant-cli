import { describe, expect, it } from 'bun:test';
import { flattenedPage } from '../domain/library-hints.ts';
import { err, ok } from '../domain/result.ts';
import type { Result } from '../domain/result.ts';
import type { GraphErrorShape, MarcelCommand } from './drive-reader-marcel.ts';
import { createDriveReaderFromApi, createMarcelCall } from './drive-reader-marcel.ts';

type Recorded = { readonly name: string; readonly params: Record<string, string>; readonly local: boolean };

type Warned = { readonly event: string; readonly meta?: Readonly<Record<string, unknown>> };

const registry = (
  answers: Readonly<Partial<Record<string, ReadonlyArray<Result<unknown, GraphErrorShape>>>>>,
  recorded: Recorded[]
): Readonly<Partial<Record<string, MarcelCommand>>> => {
  const remaining = new Map(Object.entries(answers).map(([name, list]) => [name, [...(list ?? [])]]));
  const answerFor = (name: string): Result<unknown, GraphErrorShape> => remaining.get(name)?.shift() ?? ok({});
  const command = (name: string): MarcelCommand => ({
    execute: async (_graph, params) => {
      recorded.push({ name, params, local: false });
      return answerFor(name);
    },
    executeLocal: async (_fs, params) => {
      recorded.push({ name, params, local: true });
      return answerFor(name);
    },
  });
  const names = [
    'search-all-accessible-sites',
    'search-all-files',
    'get-sharepoint-site-by-path',
    'get-sharepoint-site',
    'list-sharepoint-site-members',
    'list-sharepoint-site-drives',
    'get-drive-root-item',
    'get-drive-delta',
    'next-page',
    'download-drive-item-as-markdown',
    'download-drive-item-as-pdf',
    'download-drive-item-content',
    'convert-local-file-to-markdown',
    'list-accessible-drives',
    'get-drive-item',
    'extract-drive-item-images',
    'resolve-drive-share-link',
  ];
  return Object.fromEntries(names.map((name) => [name, command(name)]));
};

const readerFor = (
  answers: Readonly<Partial<Record<string, ReadonlyArray<Result<unknown, GraphErrorShape>>>>>
): { reader: ReturnType<typeof createDriveReaderFromApi>; recorded: Recorded[]; said: string[]; warned: Warned[] } => {
  const recorded: Recorded[] = [];
  const said: string[] = [];
  const warned: Warned[] = [];
  const reader = createDriveReaderFromApi({
    graph: {},
    fs: {},
    commands: registry(answers, recorded),
    sleep: async () => undefined,
    notify: (what) => said.push(what),
    warn: (event, meta) => warned.push({ event, meta }),
  });
  return { reader, recorded, said, warned };
};

describe('reading SharePoint through the ask-marcel library', () => {
  it('the sites the user can open come back with the name the picker shows', async () => {
    const { reader } = readerFor({
      'search-all-accessible-sites': [ok({ value: [{ id: 'contoso,1,2', displayName: 'Espace Contoso', webUrl: 'https://tenant.sharepoint.com/sites/X' }, { name: 'no id' }] })],
    });

    expect(await reader.listSites()).toEqual({ ok: true, value: [{ id: 'contoso,1,2', name: 'Espace Contoso', webUrl: 'https://tenant.sharepoint.com/sites/X' }] });
  });

  it('tells how many sites the search named and Microsoft did not find, and nothing when it found all', async () => {
    const told = async (answer: Readonly<Record<string, unknown>>): Promise<ReadonlyArray<number>> => {
      const counts: number[] = [];
      await readerFor({ 'search-all-accessible-sites': [ok({ value: [], ...answer })] }).reader.listSites(undefined, (count) => counts.push(count));
      return counts;
    };

    expect(await told({ notFoundExcluded: 3 })).toEqual([3]);
    expect(await told({})).toHaveLength(0);
  });

  it('a Loop workspace is offered beside the sites, under the identity a site lookup gives it', async () => {
    const { reader, recorded } = readerFor({
      'search-all-accessible-sites': [ok({ value: [{ id: 'contoso,1,2', displayName: 'Espace Contoso', webUrl: 'https://tenant.sharepoint.com/sites/X' }] })],
      'search-all-files': [
        ok({ value: [{ name: 'Equipe Contoso.pod', webUrl: 'https://loop.cloud.microsoft/join?podId=abc', parentReference: { siteId: 'loop.cloud.microsoft,3,4' } }] }),
      ],
      'get-sharepoint-site': [ok({ id: 'contoso,3,4', displayName: 'Equipe Contoso', webUrl: 'https://tenant.sharepoint.com/contentstorage/CSP_3' })],
    });

    expect(await reader.listSites()).toEqual({
      ok: true,
      value: [
        { id: 'contoso,1,2', name: 'Espace Contoso', webUrl: 'https://tenant.sharepoint.com/sites/X' },
        { id: 'contoso,3,4', name: 'Loop - Equipe Contoso', webUrl: 'https://tenant.sharepoint.com/contentstorage/CSP_3' },
      ],
    });
    // Matched by name, not position: the three listings are asked for together, so where a call
    // lands in the record is not fixed. What matters is that the pod's container id is what gets
    // looked up, and a call that never happened still fails this, since `find` answers undefined.
    expect(recorded.find((call) => call.name === 'search-all-files')?.params).toEqual({ query: 'filetype:pod', top: '5000' });
    expect(recorded.find((call) => call.name === 'get-sharepoint-site')?.params).toEqual({ siteId: 'loop.cloud.microsoft,3,4' });
  });

  it('the search for Loop workspaces asks the index for up to 5000 manifests, not its default 100', async () => {
    const { reader, recorded } = readerFor({});

    await reader.listSites();

    expect(recorded.find((call) => call.name === 'search-all-files')?.params.top).toBe('5000');
  });

  it('a Loop search the index cuts still offers the workspaces found and warns that some are missing', async () => {
    const { reader, warned } = readerFor({
      'search-all-files': [ok({ value: [{ name: 'Equipe.pod', parentReference: { siteId: 'loop.cloud.microsoft,3,4' } }], truncated: true, note: 'give a larger --top' })],
      'get-sharepoint-site': [ok({ id: 'contoso,3,4', displayName: 'Equipe', webUrl: 'https://tenant.sharepoint.com/contentstorage/CSP_3' })],
    });

    expect(await reader.listSites()).toEqual({ ok: true, value: [{ id: 'contoso,3,4', name: 'Loop - Equipe', webUrl: 'https://tenant.sharepoint.com/contentstorage/CSP_3' }] });
    expect(warned).toEqual([{ event: 'workspaces.truncated', meta: { found: 1 } }]);
  });

  it('a Loop search the index answers in full warns of nothing', async () => {
    const { reader, warned } = readerFor({ 'search-all-files': [ok({ value: [{ name: 'Equipe.pod', parentReference: { siteId: 'loop.cloud.microsoft,3,4' } }] })] });

    await reader.listSites();

    expect(warned).toStrictEqual([]);
  });

  it('a workspace manifest that names no container is left out rather than filed under nothing', async () => {
    const { reader } = readerFor({ 'search-all-files': [ok({ value: [{ name: 'Orphan.pod' }] })] });

    expect(await reader.listSites()).toEqual({ ok: true, value: [] });
  });

  it('a site reachable only through a shared library is offered beside the ones the index lists', async () => {
    const { reader } = readerFor({
      'search-all-accessible-sites': [ok({ value: [{ id: 'contoso,1,2', displayName: 'Espace Contoso', webUrl: 'https://tenant.sharepoint.com/sites/Espace' }] })],
      'list-accessible-drives': [
        ok({
          value: [
            { id: 'b!one', name: 'Documents', driveType: 'documentLibrary', webUrl: 'https://tenant.sharepoint.com/sites/Partage/Shared%20Documents' },
            { id: 'b!me', name: 'OneDrive', driveType: 'personal', webUrl: 'https://tenant-my.sharepoint.com/personal/jane/Documents' },
          ],
        }),
      ],
      'get-sharepoint-site-by-path': [ok({ id: 'contoso,9,9', displayName: 'Partage', webUrl: 'https://tenant.sharepoint.com/sites/Partage' })],
    });

    const found = await reader.listSites();

    expect(found.ok && found.value.map((site) => site.name)).toEqual(['Espace Contoso', 'Partage']);
  });

  it('a list with refused parts gives what it has and names each part, and a refused library of a known site is none', async () => {
    const { reader } = readerFor({
      'search-all-accessible-sites': [ok({ value: [{ id: 'contoso,1,2', displayName: 'Espace Contoso', webUrl: 'https://tenant.sharepoint.com/sites/Espace' }], truncated: true })],
      'list-accessible-drives': [
        ok({
          value: [{ id: 'b!one', name: 'Documents', driveType: 'documentLibrary', webUrl: 'https://tenant.sharepoint.com/sites/Partage/Shared%20Documents' }],
          partialErrors: [
            { source: '/me/drive/sharedWithMe', error: { type: 'api_error', status: 429, message: 'busy' } },
            { source: '/me/insights/trending', error: { type: 'api_error', status: 403, message: 'denied' } },
            { source: '/sites/tenant.sharepoint.com:/sites/Espace:/drives', error: { type: 'api_error', status: 429, message: 'busy' } },
          ],
        }),
      ],
      'get-sharepoint-site-by-path': [err({ type: 'api_error', status: 403, message: 'closed' })],
    });
    const refused: Array<readonly [string, string, number | undefined]> = [];

    const found = await reader.listSites((part, error) => refused.push([part.name, error.kind, 'status' in error ? error.status : undefined]));

    expect(found.ok && found.value.map((site) => site.name)).toEqual(['Espace Contoso']);
    expect(refused).toEqual([
      ['the end of a long list of sites', 'permanent', 413],
      ['sites shared with you', 'throttled', undefined],
      ['sites you used lately', 'permanent', 403],
      ['Partage', 'permanent', 403],
    ]);
  });

  it('a sign-in that ended while a part was read fails the list', async () => {
    const { reader } = readerFor({
      'list-accessible-drives': [ok({ value: [], partialErrors: [{ source: '/me/joinedTeams', error: { type: 'auth_failed', message: 'sign in again' } }] })],
    });

    const found = await reader.listSites();

    expect(found.ok === false && found.error.kind).toBe('auth');
  });

  it('a library of a site the index already lists is never resolved again', async () => {
    const { reader, recorded } = readerFor({
      'search-all-accessible-sites': [ok({ value: [{ id: 'contoso,1,2', displayName: 'Espace Contoso', webUrl: 'https://tenant.sharepoint.com/sites/Espace' }] })],
      'list-accessible-drives': [
        ok({ value: [{ id: 'b!one', name: 'Documents', driveType: 'documentLibrary', webUrl: 'https://tenant.sharepoint.com/sites/Espace/Shared%20Documents' }] }),
      ],
    });

    const found = await reader.listSites();

    expect(found.ok && found.value.map((site) => site.name)).toEqual(['Espace Contoso']);
    expect(recorded.some((call) => call.name === 'get-sharepoint-site-by-path')).toBe(false);
  });

  it('the listing says what it is waiting on, then what it is looking up', async () => {
    const { reader, said } = readerFor({
      'search-all-accessible-sites': [ok({ value: [{ id: 'contoso,1,2', displayName: 'Espace Contoso', webUrl: 'https://tenant.sharepoint.com/sites/Espace' }] })],
      'list-accessible-drives': [
        ok({ value: [{ id: 'b!one', name: 'Documents', driveType: 'documentLibrary', webUrl: 'https://tenant.sharepoint.com/sites/Partage/Shared%20Documents' }] }),
      ],
      'get-sharepoint-site-by-path': [ok({ id: 'contoso,9,9', displayName: 'Partage', webUrl: 'https://tenant.sharepoint.com/sites/Partage' })],
    });

    await reader.listSites();

    expect(said.slice(0, 2)).toEqual(['Looking for every site you can read…', 'Looking up 1 site the index did not name…']);
    expect(said.at(-1)).toBe('');
  });

  it('the three listings are asked for at once, so the slowest sets the wait', async () => {
    const { reader, recorded } = readerFor({
      'search-all-accessible-sites': [ok({ value: [] })],
      'search-all-files': [ok({ value: [{ name: 'Equipe.pod', parentReference: { siteId: 'loop.cloud.microsoft,3,4' } }] })],
      'get-sharepoint-site': [ok({ id: 'contoso,3,4', displayName: 'Equipe', webUrl: 'https://tenant.sharepoint.com/contentstorage/CSP_3' })],
      'list-accessible-drives': [ok({ value: [] })],
    });

    await reader.listSites();

    const names = recorded.map((call) => call.name);
    // Sequentially the drive listing waits behind the workspace lookup; started together it does not.
    expect(names.indexOf('list-accessible-drives')).toBeLessThan(names.indexOf('get-sharepoint-site'));
  });

  it('when more than one listing fails, the failure reported is always the same one', async () => {
    const { reader } = readerFor({
      'search-all-accessible-sites': [err({ type: 'api_error', status: 403, message: 'sites refused' })],
      'search-all-files': [err({ type: 'api_error', status: 403, message: 'pods refused' })],
      'list-accessible-drives': [err({ type: 'api_error', status: 403, message: 'drives refused' })],
    });

    expect(await reader.listSites()).toEqual({ ok: false, error: { kind: 'permanent', status: 403, message: 'sites refused' } });
  });

  it('a site address is looked up by its host and path, the way Graph addresses sites', async () => {
    const { reader, recorded } = readerFor({ 'get-sharepoint-site-by-path': [ok({ id: 'contoso,1,2', displayName: 'Espace Contoso' })] });

    const found = await reader.siteByUrl('https://tenant.sharepoint.com/sites/Espace/');

    expect(found.ok && found.value.id).toBe('contoso,1,2');
    expect(recorded[0]?.params).toEqual({ hostname: 'tenant.sharepoint.com', path: '/sites/Espace' });
  });

  it('something that is not an address is refused rather than sent to Graph', async () => {
    const { reader, recorded } = readerFor({});

    const found = await reader.siteByUrl('not an address');

    expect(found.ok === false && found.error.kind).toBe('permanent');
    expect(recorded).toStrictEqual([]);
  });

  it('a site named by id comes back with the name the knowledge base files it under', async () => {
    const { reader, recorded } = readerFor({ 'get-sharepoint-site': [ok({ id: 'contoso,1,2', displayName: 'Espace Contoso', webUrl: 'https://x' })] });

    expect(await reader.siteById('contoso,1,2')).toEqual({ ok: true, value: { id: 'contoso,1,2', name: 'Espace Contoso', webUrl: 'https://x' } });
    expect(recorded[0]?.params).toEqual({ siteId: 'contoso,1,2' });
  });

  it('a workspace named by its container id is filed under the name the picker offers for it', async () => {
    const { reader } = readerFor({
      'get-sharepoint-site': [ok({ id: 'contoso,3,4', displayName: 'Equipe Contoso', webUrl: 'https://tenant.sharepoint.com/contentstorage/CSP_3' })],
    });

    expect(await reader.siteById('contoso,3,4')).toEqual({
      ok: true,
      value: { id: 'contoso,3,4', name: 'Loop - Equipe Contoso', webUrl: 'https://tenant.sharepoint.com/contentstorage/CSP_3' },
    });
  });

  it('a personal workspace, whose container is named after nothing, is still filed as a workspace', async () => {
    const { reader } = readerFor({ 'get-sharepoint-site': [ok({ id: 'contoso,5,6', displayName: 'My workspace', webUrl: 'https://tenant.sharepoint.com/contentstorage/x8FNO' })] });

    expect(await reader.siteById('contoso,5,6')).toEqual({
      ok: true,
      value: { id: 'contoso,5,6', name: 'Loop - My workspace', webUrl: 'https://tenant.sharepoint.com/contentstorage/x8FNO' },
    });
  });

  it('an id no site answers to is reported rather than guessed at', async () => {
    const { reader } = readerFor({ 'get-sharepoint-site': [ok({ webUrl: 'https://x' })] });

    expect(await reader.siteById('contoso,9,9')).toEqual({ ok: false, error: { kind: 'permanent', message: 'Graph returned no site' } });
  });

  it('the libraries of a site come back with their names', async () => {
    const { reader } = readerFor({ 'list-sharepoint-site-drives': [ok({ value: [{ id: 'b!one', name: 'Documents' }, { id: 'no name' }] })] });

    expect(await reader.listDrives('contoso,1,2')).toEqual({ ok: true, value: [{ id: 'b!one', name: 'Documents' }] });
  });

  it('a sweep of a library asks for the whole tree and hands back the cursor for next time', async () => {
    const { reader, recorded } = readerFor({
      'get-drive-delta': [ok({ value: [{ id: '01A', name: 'a.docx' }], '@odata.deltaLink': 'https://graph.microsoft.com/v1.0/delta?%24deltatoken=abc' })],
    });

    const page = await reader.delta({ driveId: 'b!one', itemId: '01ROOT' });

    expect(page.ok && page.value.deltaLink).toBe('https://graph.microsoft.com/v1.0/delta?$deltatoken=abc');
    expect(recorded[0]?.params).toEqual({ driveId: 'b!one', itemId: '01ROOT', top: '1000' });
  });

  it('the root of a library is asked for by id alone, since that is all a sweep needs', async () => {
    const { reader, recorded } = readerFor({ 'get-drive-root-item': [ok({ id: '01ROOT', name: 'root' })] });

    expect(await reader.rootItemId('b!one')).toEqual({ ok: true, value: '01ROOT' });
    expect(recorded[0]?.params).toEqual({ driveId: 'b!one', select: 'id' });
  });

  it('a library whose root Graph did not name is reported rather than swept from nowhere', async () => {
    const { reader } = readerFor({ 'get-drive-root-item': [ok({ name: 'root' })] });

    expect(await reader.rootItemId('b!one')).toEqual({ ok: false, error: { kind: 'permanent', message: 'Graph returned no root item id' } });
  });

  it('a stored cursor is followed as it was handed to us', async () => {
    const { reader, recorded } = readerFor({ 'next-page': [ok({ value: [{ id: '01A', name: 'a.docx' }] })] });

    const page = await reader.deltaFrom('https://graph.microsoft.com/v1.0/delta?$deltatoken=abc');

    expect(page.ok && page.value.items).toHaveLength(1);
    expect(recorded[0]?.params).toEqual({ url: 'https://graph.microsoft.com/v1.0/delta?$deltatoken=abc' });
  });

  it('a cursor that leads to a shape we do not know is refused clearly', async () => {
    const { reader } = readerFor({ 'next-page': [ok({ unexpected: true })] });

    expect(await reader.deltaFrom('https://graph.microsoft.com/v1.0/delta?$deltatoken=abc')).toEqual({
      ok: false,
      error: { kind: 'permanent', message: 'delta response has no value array' },
    });
  });

  it('a document converted from a file on disk comes back as its text', async () => {
    const { reader, recorded } = readerFor({ 'convert-local-file-to-markdown': [ok({ contentType: 'text/plain', text: 'slide text' })] });

    expect(await reader.localMarkdown('kb/Site/Documents/Vieux.ppt.pdf')).toEqual({ ok: true, value: 'slide text' });
    expect(recorded[0]?.local).toBe(true);
  });

  it('a page of changes that Graph returned in a shape we do not know is refused clearly', async () => {
    const { reader } = readerFor({ 'get-drive-delta': [ok({ unexpected: true })] });

    const page = await reader.delta({ driveId: 'b!one', itemId: '01ROOT' });

    expect(page).toEqual({ ok: false, error: { kind: 'permanent', message: 'delta response has no value array' } });
  });

  it('a converted document comes back as its text', async () => {
    const { reader } = readerFor({ 'download-drive-item-as-markdown': [ok({ contentType: 'text/markdown', size: 9, text: '# Contrat' })] });

    expect(await reader.markdown({ driveId: 'b!one', itemId: '01A' })).toEqual({ ok: true, value: '# Contrat' });
  });

  it('every document conversion asks for the metadata section, so comments and tracked changes are never left behind', async () => {
    const { reader, recorded } = readerFor({ 'download-drive-item-as-markdown': [ok({ text: '# Contrat' })] });

    await reader.markdown({ driveId: 'b!one', itemId: '01A' });

    expect(recorded[0]?.params).toEqual({ driveId: 'b!one', itemId: '01A', includeMetadata: 'true' });
  });

  // Without `inlineImages`, the library writes a placeholder for each picture of a Word document.
  it('a conversion asked for the pictures asks the library to give them in their place in the text', async () => {
    const { reader, recorded } = readerFor({ 'download-drive-item-as-markdown': [ok({ text: '# Contrat' }), ok({ text: '# Contrat' })] });

    await reader.markdown({ driveId: 'b!one', itemId: '01A' }, { pictures: true });
    await reader.markdown({ driveId: 'b!one', itemId: '01A' }, { pictures: false });

    expect(recorded.map((call) => call.params)).toEqual([
      { driveId: 'b!one', itemId: '01A', includeMetadata: 'true', inlineImages: 'true' },
      { driveId: 'b!one', itemId: '01A', includeMetadata: 'true' },
    ]);
  });

  it('a Word document is downloaded as it is and converted in a child process, with its metadata and pictures', async () => {
    const recorded: Recorded[] = [];
    const children: Array<{ readonly text: string; readonly name: string; readonly params: Record<string, string> }> = [];
    const reader = createDriveReaderFromApi({
      graph: {},
      fs: {},
      commands: registry(
        {
          'get-drive-item': [ok({ id: '01A', name: 'Contrat.docx' })],
          'download-drive-item-content': [ok({ contentType: 'application/octet-stream', base64: Buffer.from('PK word').toString('base64') })],
        },
        recorded
      ),
      sleep: async () => undefined,
      convertBytes: async (bytes, name, params) => {
        children.push({ text: new TextDecoder().decode(bytes), name, params });
        return ok({ text: '# Contrat' });
      },
    });

    expect(await reader.markdown({ driveId: 'b!one', itemId: '01A' }, { pictures: true })).toEqual({ ok: true, value: '# Contrat' });
    expect(children).toEqual([{ text: 'PK word', name: 'Contrat.docx', params: { includeMetadata: 'true', inlineImages: 'true' } }]);
    expect(recorded.map((call) => call.name)).toEqual(['get-drive-item', 'download-drive-item-content']);
  });

  it('a Loop page is still rendered by Graph, which holds its text, and not by a child process', async () => {
    const recorded: Recorded[] = [];
    const children: string[] = [];
    const reader = createDriveReaderFromApi({
      graph: {},
      fs: {},
      commands: registry({ 'get-drive-item': [ok({ id: '01L', name: 'Compte rendu.loop' })], 'download-drive-item-as-markdown': [ok({ text: '# Compte rendu' })] }, recorded),
      sleep: async () => undefined,
      convertBytes: async (_bytes, name) => {
        children.push(name);
        return ok({ text: 'never' });
      },
    });

    expect(await reader.markdown({ driveId: 'b!one', itemId: '01L' })).toEqual({ ok: true, value: '# Compte rendu' });
    expect(children).toHaveLength(0);
    expect(recorded.map((call) => call.name)).toEqual(['get-drive-item', 'download-drive-item-as-markdown']);
  });

  it('a rendered PDF comes back as the bytes it was encoded as', async () => {
    const { reader } = readerFor({ 'download-drive-item-as-pdf': [ok({ contentType: 'application/pdf', base64: Buffer.from('%PDF-1.7').toString('base64') })] });

    const rendered = await reader.pdf({ driveId: 'b!one', itemId: '01A' });

    expect(rendered.ok && new TextDecoder().decode(rendered.value)).toBe('%PDF-1.7');
  });

  it('a deck the source will not render is reported as such, not as a server that failed', async () => {
    const { reader, recorded } = readerFor({
      'download-drive-item-as-pdf': [err({ type: 'api_error', status: 406, message: 'HTTP 406 with no error body (path: /transform/pdf)' })],
    });

    const rendered = await reader.pdf({ driveId: 'b!one', itemId: '01A' });

    expect(rendered).toEqual({ ok: false, error: { kind: 'unrenderable', message: 'HTTP 406 with no error body (path: /transform/pdf)' } });
    expect(recorded).toHaveLength(1);
  });

  it('a scanned PDF the source has no text to give is reported as unrenderable, not as a request that failed', async () => {
    const { reader, recorded } = readerFor({
      'download-drive-item-as-markdown': [err({ type: 'api_error', status: 415, message: 'pdf has no extractable text layer' })],
    });

    const converted = await reader.markdown({ driveId: 'b!one', itemId: '01A' });

    expect(converted).toEqual({ ok: false, error: { kind: 'unrenderable', message: 'pdf has no extractable text layer' } });
    expect(recorded).toHaveLength(1);
  });

  it('a download the library handed back as text is still written as bytes', async () => {
    const { reader } = readerFor({ 'download-drive-item-content': [ok({ contentType: 'text/plain', text: 'plain notes' })] });

    const fetched = await reader.bytes({ driveId: 'b!one', itemId: '01A' });

    expect(fetched.ok && new TextDecoder().decode(fetched.value)).toBe('plain notes');
  });

  it('a download that carried no content at all is reported rather than written as nothing', async () => {
    const { reader } = readerFor({ 'download-drive-item-content': [ok({ contentType: 'application/pdf' })] });

    expect(await reader.bytes({ driveId: 'b!one', itemId: '01A' })).toEqual({ ok: false, error: { kind: 'permanent', message: 'Graph returned no bytes' } });
  });

  it('an archive is converted on disk, one entry at a time, without going back to Graph', async () => {
    const { reader, recorded } = readerFor({
      'convert-local-file-to-markdown': [ok({ count: 2, files: [{ path: 'notes.docx', text: '# Notes' }, { path: 'video.mp4', note: 'unsupported' }, { size: 1 }] })],
    });

    const entries = await reader.localArchive('kb/Site/Documents/Livraison/Livraison.zip');

    expect(entries).toEqual({
      ok: true,
      value: [
        { path: 'notes.docx', text: '# Notes', note: undefined },
        { path: 'video.mp4', text: undefined, note: 'unsupported' },
      ],
    });
    expect(recorded[0]?.local).toBe(true);
  });

  // The library converts the first 100 members of an archive and says how many it held.
  it('a mail in a library, or on the disk, is asked for with the mails it quotes', async () => {
    const asked: Array<Record<string, string>> = [];
    const answers: Readonly<Record<string, unknown>> = { 'get-drive-item': { id: '01A', name: 'Venue.msg' }, 'download-drive-item-content': { base64: 'AQI=' } };
    const command = (name: string): MarcelCommand => ({ execute: async () => ok(answers[name]) });
    const commands = {
      'get-drive-item': command('get-drive-item'),
      'download-drive-item-content': command('download-drive-item-content'),
      'convert-local-file-to-markdown': { ...command(''), executeLocal: async (_fs: unknown, params: Record<string, string>) => (asked.push(params), ok({ text: 'Yes.' })) },
    };
    const convertBytes = async (_bytes: Uint8Array, _name: string, params: Record<string, string>): Promise<Result<unknown, never>> => (
      asked.push({ ...params }),
      ok({ text: 'Yes.' })
    );
    const reader = createDriveReaderFromApi({ graph: {}, fs: {}, commands, sleep: async () => undefined, convertBytes });

    await reader.markdown({ driveId: 'b!1', itemId: '01A' });
    await reader.localMarkdown('kb/Venue.msg');

    expect(asked).toEqual([
      { includeMetadata: 'true', keepQuoted: 'true' },
      { path: 'kb/Venue.msg', includeMetadata: 'true', keepQuoted: 'true' },
    ]);
  });

  it('the file itself is handed over with its text, from one download, and not when Microsoft refuses it', async () => {
    const downloads = [ok({ base64: 'AQI=' }), err({ type: 'api_error' as const, status: 403, message: 'denied' })];
    let asked = 0;
    const commands = {
      'get-drive-item': { execute: async () => ok({ id: '01A', name: 'Plan.docx' }) },
      'download-drive-item-content': { execute: async () => downloads[asked++] ?? ok({}) },
    };
    const reader = createDriveReaderFromApi({ graph: {}, fs: {}, commands, sleep: async () => undefined, convertBytes: async () => ok({ text: 'The plan' }) });
    const given: Uint8Array[] = [];
    const options = {
      onBytes: (bytes: Uint8Array): void => {
        given.push(bytes);
      },
    };

    await reader.markdown({ driveId: 'b!1', itemId: '01A' }, options);
    const forOne = asked;
    const refused = await reader.markdown({ driveId: 'b!1', itemId: '01A' }, options);

    expect(forOne).toBe(1);
    expect(refused.ok).toBe(false);
    expect(given).toEqual([Uint8Array.from([1, 2])]);
  });

  it('the files of an archive are asked for with their comments and headers, and with the mails that they quote', async () => {
    const { reader, recorded } = readerFor({ 'convert-local-file-to-markdown': [ok({ count: 0, files: [] })] });

    await reader.localArchive('kb/Files.zip');

    expect(recorded.map((call) => call.params)).toEqual([{ path: 'kb/Files.zip', includeMetadata: 'true', keepQuoted: 'true' }]);
  });

  it('a web page of an archive that came as plain text says what it lacks, and no other file of it does', async () => {
    const files = [
      { path: 'Venues.HTML', contentType: 'text/plain', text: 'Venue' },
      { path: 'Rooms.htm', contentType: 'text/plain', text: 'Room' },
      { path: 'Small.htm', contentType: 'text/markdown', text: '# Small' },
      { path: 'html.txt', contentType: 'text/plain', text: 'Plain' },
      { path: 'Locked.html', contentType: 'text/plain' },
    ];
    const { reader } = readerFor({ 'convert-local-file-to-markdown': [ok({ count: 5, files })] });

    const read = await reader.localArchive('kb/Files.zip');

    expect(read.ok && read.value.map((entry) => entry.text)).toEqual([flattenedPage('Venue'), flattenedPage('Room'), '# Small', 'Plain', undefined]);
  });

  it('a member of an archive that gives no text, or not all of it, says so in plain words', async () => {
    const picture =
      'png is an image — extract it from the archive/message first (for a mail or a forwarded mail, `extract-mail-attachment-images` returns it), then read it with a vision-capable model';
    const files = [
      { path: 'Logo.png', note: picture },
      { path: 'Mail.eml', text: `_${picture}_` },
    ];
    const { reader } = readerFor({ 'convert-local-file-to-markdown': [ok({ count: 2, files })] });
    const said = 'This png file is a picture, so it has no text here. Open it in the mail or the archive that it came in.';

    expect(await reader.localArchive('kb/Files.zip')).toMatchObject({
      ok: true,
      value: [
        { path: 'Logo.png', note: said },
        { path: 'Mail.eml', text: `_${said}_` },
      ],
    });
  });

  it('an archive the library read in part says how many files it holds', async () => {
    const { reader } = readerFor({
      'convert-local-file-to-markdown': [ok({ count: 1, totalEntries: 150, truncated: true, files: [{ path: 'notes.docx', text: '# Notes' }] })],
    });

    const entries = await reader.localArchive('kb/Site/Documents/Livraison/Livraison.zip');

    expect(entries.ok && entries.value.totalEntries).toBe(150);
    expect(entries.ok && [...entries.value]).toEqual([{ path: 'notes.docx', text: '# Notes', note: undefined }]);
  });

  it('a single drive item is read for the name, size and date that decide where it is filed', async () => {
    const { reader, recorded } = readerFor({
      'get-drive-item': [
        ok({
          id: '01ITEM',
          name: 'Process standardization.pptx',
          size: 240000,
          lastModifiedDateTime: '2026-05-27T09:14:00Z',
          webUrl: 'https://tenant.sharepoint.com/sites/team/Shared%20Documents/Decks/Process%20standardization.pptx',
          parentReference: { path: '/drives/b!one/root:/Decks' },
          lastModifiedBy: { user: { displayName: 'Dana Okonkwo' } },
        }),
      ],
    });

    const item = await reader.item({ driveId: 'b!one', itemId: '01ITEM' });

    expect(item.ok && item.value).toEqual({
      id: '01ITEM',
      name: 'Process standardization.pptx',
      kind: 'file',
      size: 240000,
      path: 'Decks/Process standardization.pptx',
      lastModified: '2026-05-27T09:14:00Z',
      cTag: '',
      webUrl: 'https://tenant.sharepoint.com/sites/team/Shared%20Documents/Decks/Process%20standardization.pptx',
      modifiedBy: 'Dana Okonkwo',
    });
    expect(recorded[0]).toMatchObject({ name: 'get-drive-item', params: { driveId: 'b!one', itemId: '01ITEM' } });
  });

  it('the images embedded in a document come back with the bytes and the part they came from', async () => {
    const { reader, recorded } = readerFor({
      'extract-drive-item-images': [
        ok({
          count: 2,
          media: [
            { path: 'word/media/image1.png', contentType: 'image/png', sizeBytes: 3, base64: 'AQID' },
            { path: 'word/media/image2.png', contentType: 'image/png', sizeBytes: 3, base64: 'BAUG' },
          ],
        }),
      ],
    });

    const found = await reader.images({ driveId: 'b!one', itemId: '01ITEM' });

    expect(found.ok && found.value).toEqual([
      { path: 'word/media/image1.png', bytes: new Uint8Array([1, 2, 3]) },
      { path: 'word/media/image2.png', bytes: new Uint8Array([4, 5, 6]) },
    ]);
    expect(recorded[0]).toMatchObject({ name: 'extract-drive-item-images', params: { driveId: 'b!one', itemId: '01ITEM' } });
  });

  it('a document that embeds no images answers with none rather than failing', async () => {
    const { reader } = readerFor({ 'extract-drive-item-images': [ok({ count: 0, media: [] })] });

    expect(await reader.images({ driveId: 'b!one', itemId: '01ITEM' })).toEqual({ ok: true, value: [] });
  });

  it('an item Graph answered for in a shape we do not know is refused rather than filed from nothing', async () => {
    const { reader } = readerFor({ 'get-drive-item': [ok({ id: '01ITEM' })] });

    expect(await reader.item({ driveId: 'b!one', itemId: '01ITEM' })).toEqual({ ok: false, error: { kind: 'permanent', message: 'Graph returned no drive item' } });
  });
});

describe('finding the file an address points at', () => {
  it('the address of a file comes back as its drive and its item, so one value names the file', async () => {
    const { reader, recorded } = readerFor({ 'resolve-drive-share-link': [ok({ driveId: 'b!one', itemId: '01ITEM', name: 'QBR.pptx' })] });

    const found = await reader.fromLink('https://contoso.sharepoint.com/sites/Pepco/Shared%20Documents/QBR.pptx');

    expect(found).toEqual({ ok: true, value: { driveId: 'b!one', itemId: '01ITEM' } });
    expect(recorded[0]).toMatchObject({ name: 'resolve-drive-share-link', params: { url: 'https://contoso.sharepoint.com/sites/Pepco/Shared%20Documents/QBR.pptx' } });
  });

  it('an answer that names no drive or no item is refused clearly', async () => {
    const { reader } = readerFor({ 'resolve-drive-share-link': [ok({ driveId: 'b!one' })] });

    expect(await reader.fromLink('https://contoso.sharepoint.com/x')).toEqual({ ok: false, error: { kind: 'permanent', message: 'Graph returned no file for this address' } });
  });

  it('the files of one name come back as their drive and their item, to look among', async () => {
    const hits = [
      { id: '01A', name: 'QBR.docx', parentReference: { driveId: 'b!one' } },
      { id: '01B', name: 'QBR.docx', parentReference: { driveId: 'b!two' } },
      { name: 'no id' },
      { id: '01C' },
    ];
    const { reader, recorded } = readerFor({ 'search-all-files': [ok({ value: hits })] });

    expect(await reader.filesNamed('QBR.docx')).toEqual({
      ok: true,
      value: [
        { driveId: 'b!one', itemId: '01A' },
        { driveId: 'b!two', itemId: '01B' },
      ],
    });
    expect(recorded[0]).toMatchObject({ name: 'search-all-files', params: { query: '"QBR.docx"' } });
  });

  it('the search by name asks the index for up to 5000 files, not its default 100', async () => {
    const { reader, recorded } = readerFor({});

    await reader.filesNamed('QBR.docx');

    expect(recorded[0]?.params).toEqual({ query: '"QBR.docx"', top: '5000' });
  });

  it('a name search the index cuts still gives the files found and warns that some are missing', async () => {
    const hits = [{ id: '01A', name: 'QBR.docx', parentReference: { driveId: 'b!one' } }];
    const { reader, warned } = readerFor({ 'search-all-files': [ok({ value: hits, truncated: true, note: 'give a larger --top' })] });

    expect(await reader.filesNamed('QBR.docx')).toEqual({ ok: true, value: [{ driveId: 'b!one', itemId: '01A' }] });
    expect(warned).toEqual([{ event: 'files.truncated', meta: { found: 1 } }]);
  });

  it('a name search the index answers in full warns of nothing', async () => {
    const { reader, warned } = readerFor({ 'search-all-files': [ok({ value: [{ id: '01A', name: 'QBR.docx', parentReference: { driveId: 'b!one' } }] })] });

    await reader.filesNamed('QBR.docx');

    expect(warned).toStrictEqual([]);
  });

  it('an address Graph cannot resolve fails with what Graph said', async () => {
    const { reader } = readerFor({ 'resolve-drive-share-link': [err({ type: 'api_error', status: 404, message: 'The sharing link no longer exists' })] });

    expect(await reader.fromLink('https://contoso.sharepoint.com/x')).toMatchObject({ ok: false, error: { kind: 'permanent', message: 'The sharing link no longer exists' } });
  });
});

describe('reading who can open a site', () => {
  it('asks for the members of the site by its id and reads the answer', async () => {
    const { reader, recorded } = readerFor({
      'list-sharepoint-site-members': [ok({ group: { displayName: 'Contoso Team' }, owners: [{ displayName: 'Jane Doe', userType: 'Member' }] })],
    });
    expect(await reader.members('contoso,1,2')).toStrictEqual({
      ok: true,
      value: {
        group: { name: 'Contoso Team', mail: '' },
        owners: [{ id: '', name: 'Jane Doe', mail: '', guest: false }],
        members: [],
        sharePointGroups: [],
        sharingLinks: [],
        note: '',
      },
    });
    expect(recorded).toStrictEqual([{ name: 'list-sharepoint-site-members', params: { siteId: 'contoso,1,2' }, local: false }]);
  });

  it('a refused read comes back as the error', async () => {
    const { reader } = readerFor({ 'list-sharepoint-site-members': [err({ type: 'api_error', status: 403, message: 'Access denied' })] });
    expect(await reader.members('contoso,1,2')).toStrictEqual({ ok: false, error: { kind: 'permanent', status: 403, message: 'Access denied' } });
  });
});

describe('reacting to the ways Graph fails', () => {
  it('a throttled call is tried again and succeeds without the caller noticing', async () => {
    const { reader, recorded } = readerFor({
      'download-drive-item-as-markdown': [err({ type: 'api_error', status: 429, retryAfterSeconds: 1, message: 'too many requests' }), ok({ text: '# Contrat' })],
    });

    expect(await reader.markdown({ driveId: 'b!one', itemId: '01A' })).toEqual({ ok: true, value: '# Contrat' });
    expect(recorded).toHaveLength(2);
  });

  it('a call that keeps being throttled gives up after a bounded number of tries', async () => {
    const throttled = err<GraphErrorShape>({ type: 'api_error', status: 429, message: 'too many requests' });
    const { reader, recorded } = readerFor({ 'download-drive-item-as-markdown': [throttled, throttled, throttled, throttled, throttled] });

    const converted = await reader.markdown({ driveId: 'b!one', itemId: '01A' });

    expect(converted.ok === false && converted.error.kind).toBe('throttled');
    expect(recorded).toHaveLength(4);
  });

  it('a server that failed momentarily is tried again', async () => {
    const { reader, recorded } = readerFor({ 'download-drive-item-as-markdown': [err({ type: 'api_error', status: 503, message: 'unavailable' }), ok({ text: '# Contrat' })] });

    expect((await reader.markdown({ driveId: 'b!one', itemId: '01A' })).ok).toBe(true);
    expect(recorded).toHaveLength(2);
  });

  it('a network that dropped is tried again', async () => {
    const { reader, recorded } = readerFor({
      'download-drive-item-as-markdown': [err({ type: 'network_error', message: 'request timed out after 60s' }), ok({ text: '# Contrat' })],
    });

    expect((await reader.markdown({ driveId: 'b!one', itemId: '01A' })).ok).toBe(true);
    expect(recorded).toHaveLength(2);
  });

  it('a document that is locked is reported at once, since trying again would fail the same way', async () => {
    const { reader, recorded } = readerFor({ 'download-drive-item-as-markdown': [err({ type: 'api_error', status: 423, message: 'locked' })] });

    const converted = await reader.markdown({ driveId: 'b!one', itemId: '01A' });

    expect(converted).toEqual({ ok: false, error: { kind: 'permanent', status: 423, message: 'locked' } });
    expect(recorded).toHaveLength(1);
  });

  it('a damaged file whose pictures the library cannot take out is reported at once', async () => {
    for (const message of ['pdf image extraction failed: Invalid PDF structure', 'ooxml media extraction failed: x', 'ooxml zip parse failed: x']) {
      const { reader, recorded } = readerFor({ 'extract-drive-item-images': [err({ type: 'api_error', status: 500, message })] });
      const found = await reader.images({ driveId: 'b!one', itemId: '01A' });

      expect(found).toEqual({ ok: false, error: { kind: 'permanent', status: 500, message: `the file arrived, but it could not be converted: ${message}` } });
      expect(recorded).toHaveLength(1);
    }
  });

  it('a document locked with a password is reported as such, not as a server that failed', async () => {
    const { reader, recorded } = readerFor({
      'download-drive-item-as-markdown': [err({ type: 'api_error', status: 500, message: 'xlsx parse failed: File is password-protected' })],
    });

    const converted = await reader.markdown({ driveId: 'b!one', itemId: '01A' });

    expect(converted).toEqual({ ok: false, error: { kind: 'protected', message: 'xlsx parse failed: File is password-protected' } });
    expect(recorded).toHaveLength(1);
  });

  it('a damaged file says that it arrived, which a server that failed does not', async () => {
    const saidOf = async (message: string): Promise<unknown> => {
      const { reader } = readerFor({ 'download-drive-item-as-markdown': Array.from({ length: 4 }, () => err({ type: 'api_error', status: 500, message })) });
      return reader.markdown({ driveId: 'b!one', itemId: '01A' });
    };

    for (const message of ['docx conversion failed: no zip', 'xlsx parse failed: bad cell', 'doc text extraction failed: x'])
      expect(await saidOf(message)).toEqual({ ok: false, error: { kind: 'transient', message: `the file arrived, but it could not be converted: ${message}` } });
    for (const message of ['ooxml zip parse failed: x', 'pdf image extraction failed: x', 'ooxml media extraction failed: x'])
      expect(await saidOf(message)).toEqual({ ok: false, error: { kind: 'permanent', status: 500, message: `the file arrived, but it could not be converted: ${message}` } });
    for (const message of ['generalException', 'the request: docx conversion failed: x', 'conversion failed: x'])
      expect(await saidOf(message)).toEqual({ ok: false, error: { kind: 'transient', message } });
  });

  it('a lapsed sign-in is reported as such, so the run can stop and say so', async () => {
    const { reader } = readerFor({ 'download-drive-item-as-markdown': [err({ type: 'auth_failed', message: 'not authenticated' })] });

    const converted = await reader.markdown({ driveId: 'b!one', itemId: '01A' });

    expect(converted).toEqual({ ok: false, error: { kind: 'auth', message: 'not authenticated' } });
  });

  it('a lapsed sign-in names the command that signs in again', async () => {
    const lapsed =
      'The token helper gave no basic token: exit code 1, errorCode not_authenticated, 0 bytes on stdout. Run it by hand (`ask-marcel-office-auth token --tier basic`) to read its message and remedy.';
    const { reader } = readerFor({ 'download-drive-item-as-markdown': [err({ type: 'auth_failed', code: 'not_authenticated', message: lapsed })] });

    const converted = await reader.markdown({ driveId: 'b!one', itemId: '01A' });

    expect(converted).toEqual({ ok: false, error: { kind: 'auth', message: `${lapsed} Run \`ask-marcel-office-auth login\` to sign in.` } });
  });

  it('a token helper that is not installed keeps its own remedy, since signing in again would not help', async () => {
    const missing = 'No token helper was found. To fix it, install ask-marcel-office-cli, or set ASKMARCEL_TOKEN_BASIC to a token.';
    const { reader } = readerFor({ 'download-drive-item-as-markdown': [err({ type: 'auth_failed', code: 'token_helper_unavailable', message: missing })] });

    const converted = await reader.markdown({ driveId: 'b!one', itemId: '01A' });

    expect(converted).toEqual({ ok: false, error: { kind: 'auth', message: missing } });
  });

  it('a call the library rejected as malformed is reported at once', async () => {
    const { reader, recorded } = readerFor({ 'download-drive-item-as-markdown': [err({ type: 'validation_error', message: 'itemId: expected string' })] });

    expect((await reader.markdown({ driveId: 'b!one', itemId: '01A' })).ok).toBe(false);
    expect(recorded).toHaveLength(1);
  });

  // The library answers a `.json` file with a status of 500, and fails the same way on each try. Read
  // as a server error, it cost 50 seconds of retries on each file and on each run.
  const ENVELOPE = err<GraphErrorShape>({
    type: 'api_error',
    status: 500,
    message: 'unexpected envelope: response had no @microsoft.graph.downloadUrl, no base64 bytes, and no text body',
  });
  const UNREAD = {
    kind: 'permanent',
    status: 500,
    message: 'the library cannot read this file: unexpected envelope: response had no @microsoft.graph.downloadUrl, no base64 bytes, and no text body',
  } as const;

  it('the text of a file the library cannot read fails at once, saying so, and is not asked for again', async () => {
    const recorded: Recorded[] = [];
    const reader = createDriveReaderFromApi({
      graph: {},
      fs: {},
      commands: registry({ 'get-drive-item': [ok({ id: '01J', name: 'settings.json' })], 'download-drive-item-content': [ENVELOPE, ok({ base64: '' })] }, recorded),
      sleep: async () => undefined,
      convertBytes: async () => ok({ text: 'never' }),
    });

    expect(await reader.markdown({ driveId: 'b!one', itemId: '01J' })).toEqual({ ok: false, error: UNREAD });
    expect(recorded.map((call) => call.name)).toEqual(['get-drive-item', 'download-drive-item-content']);
  });

  it('the bytes of a file the library cannot read fail at once, saying so, and are not asked for again', async () => {
    const { reader, recorded } = readerFor({ 'download-drive-item-content': [ENVELOPE, ok({ base64: '' })] });

    expect(await reader.bytes({ driveId: 'b!one', itemId: '01J' })).toEqual({ ok: false, error: UNREAD });
    expect(recorded).toHaveLength(1);
  });

  // Every reader runs its commands through this call, the mailbox and the group inboxes among them.
  it('an attachment the library cannot read fails at once in the call every reader shares', async () => {
    const answers = [ENVELOPE, ok({})];
    const attachment: MarcelCommand = { execute: async () => answers.shift() ?? ok({}) };
    const call = createMarcelCall({ graph: {}, fs: {}, commands: { 'get-mail-attachment': attachment }, sleep: async () => undefined });

    expect(await call('get-mail-attachment', { messageId: 'AAMk1', attachmentId: 'AAMkA' })).toEqual({ ok: false, error: UNREAD });
    expect(answers).toHaveLength(1);
  });

  it('a call asked once answers what the first try gave, with no wait and no second try', async () => {
    const answers = [err<GraphErrorShape>({ type: 'api_error', status: 429, message: 'TooManyRequests' }), ok({ late: true })];
    const waits: number[] = [];
    const history: MarcelCommand = { execute: async () => answers.shift() ?? ok({}) };
    const sleep = async (ms: number): Promise<void> => {
      waits.push(ms);
    };
    const call = createMarcelCall({ graph: {}, fs: {}, commands: { 'list-teams-chat-history': history }, sleep });

    expect(await call('list-teams-chat-history', {}, false, true)).toMatchObject({ ok: false, error: { kind: 'throttled' } });
    expect(waits).toStrictEqual([]);
    expect(await call('list-teams-chat-history', {})).toEqual({ ok: true, value: { late: true } });
  });

  it('a command that throws instead of answering fails that one call, not the whole run', async () => {
    const thrower: MarcelCommand = {
      execute: async () => {
        throw new Error('The string contains invalid characters.');
      },
    };
    const reader = createDriveReaderFromApi({ graph: {}, fs: {}, commands: { 'download-drive-item-content': thrower }, sleep: async () => undefined });

    expect(await reader.bytes({ driveId: 'b!one', itemId: '01A' })).toEqual({
      ok: false,
      error: { kind: 'permanent', message: 'The string contains invalid characters.' },
    });
  });

  it('a command that throws something that is not an error is still reported readably', async () => {
    const thrower: MarcelCommand = {
      execute: async () => {
        throw 'malformed base64';
      },
    };
    const reader = createDriveReaderFromApi({ graph: {}, fs: {}, commands: { 'download-drive-item-content': thrower }, sleep: async () => undefined });
    const fetched = await reader.bytes({ driveId: 'b!one', itemId: '01A' });

    expect(fetched.ok).toBe(false);
    expect(fetched.ok === false && fetched.error.message.length).toBeGreaterThan(0);
  });

  it('asking for a command this version of the library does not have is reported clearly', async () => {
    const reader = createDriveReaderFromApi({ graph: {}, fs: {}, commands: {}, sleep: async () => undefined });

    expect(await reader.listSites()).toEqual({ ok: false, error: { kind: 'permanent', message: 'unknown command: search-all-accessible-sites' } });
  });
});
