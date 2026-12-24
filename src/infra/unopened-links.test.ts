import { describe, expect, it } from 'bun:test';
import { postRef } from '../domain/group-thread.ts';
import { ok } from '../domain/result.ts';
import type { Result } from '../domain/result.ts';
import type { GraphErrorShape, MarcelCommand } from './drive-reader-marcel.ts';
import { createMarcelCall } from './drive-reader-marcel.ts';
import { createGroupReaderFromCall } from './group-reader-marcel.ts';
import { createMailReaderFromCall } from './mail-reader-marcel.ts';

const SHARED = 'https://contoso.sharepoint.com/:w:/s/team/EaB1?e=x';
const FILE = { driveId: 'b!one', itemId: '01ABC', name: 'Venue.docx' };

// The links of one message as the library gives them, and what the source answers for a link asked by itself.
const linksIn = async (
  scan: Record<string, unknown>,
  answers: ReadonlyArray<Result<unknown, GraphErrorShape>>
): Promise<{ readonly mail: unknown; readonly group: unknown; readonly opened: ReadonlyArray<string>; readonly pauses: number }> => {
  const opened: string[] = [];
  let pauses = 0;
  const scanned: MarcelCommand = { execute: async () => ok(scan) };
  let at = 0;
  const resolve: MarcelCommand = {
    execute: async (_graph, params) => {
      opened.push(params['url'] ?? '');
      at += 1;
      return answers[(at - 1) % Math.max(answers.length, 1)] ?? ok({});
    },
  };
  const call = createMarcelCall({
    graph: {},
    fs: {},
    commands: { 'extract-sharepoint-links-in-mail': scanned, 'extract-sharepoint-links-in-group-post': scanned, 'resolve-drive-share-link': resolve },
    sleep: async () => {
      pauses += 1;
    },
  });
  const mail = await createMailReaderFromCall(call).sharepointLinks('m1');
  const group = await createGroupReaderFromCall(call).sharepointLinks(postRef('g', 't', 'p'));
  return { mail, group, opened, pauses };
};

const refused = { links: [{ url: SHARED, error: 'TooManyRequests' }] };
const busy: Result<never, GraphErrorShape> = { ok: false, error: { type: 'api_error', status: 429, message: 'TooManyRequests' } };

describe('a link that the library could not open for a message', () => {
  it('is opened by itself, and its file is there when the source gives it now', async () => {
    const { mail, group, opened, pauses } = await linksIn(refused, [busy, ok(FILE)]);

    expect(mail).toEqual({ ok: true, value: [{ url: SHARED, ...FILE }] });
    expect(group).toEqual(mail);
    expect(opened).toEqual([SHARED, SHARED, SHARED, SHARED]);
    expect(pauses).toBe(2);
  });

  it('is handed back with the kind of its error when it stays refused, its address without what a sharing link carries', async () => {
    const named = { url: SHARED, name: 'https://contoso.sharepoint.com/:w:/s/team/EaB1' };

    expect((await linksIn(refused, [busy])).mail).toEqual({ ok: true, value: [{ ...named, error: { kind: 'throttled', message: 'TooManyRequests' } }] });
    expect((await linksIn(refused, [{ ok: false, error: { type: 'api_error', status: 403, message: 'accessDenied' } }])).group).toEqual({
      ok: true,
      value: [{ ...named, error: { kind: 'permanent', status: 403, message: 'accessDenied' } }],
    });
  });

  it('says so when its file is in another organization', async () => {
    const { mail } = await linksIn(refused, [ok({ ...FILE, tenantId: 'other' })]);

    expect(mail).toEqual({
      ok: true,
      value: [{ url: SHARED, name: 'https://contoso.sharepoint.com/:w:/s/team/EaB1', reason: 'it is in another organization, whose files this tool does not read' }],
    });
  });

  it('is in another organization too when that one gives no token or cannot be found, and waits for nobody', async () => {
    const elsewhere = 'it is in another organization, whose files this tool does not read';
    const answers: ReadonlyArray<GraphErrorShape> = [
      {
        type: 'auth_failed',
        code: 'secondary_token_unavailable',
        message: 'The token helper gave no guest token: exit code 2, errorCode secondary_token_unavailable, 211 bytes on stdout.',
      },
      { type: 'auth_failed', code: 'secondary_token_unavailable', message: 'tenant 0000 refused a guest token (AADSTS50020): you may not be a guest in that tenant' },
      { type: 'api_error', status: 502, code: 'guest_tenant_unresolved', message: '--url points at a tenant you are only a guest in, and that tenant could not be identified' },
    ];
    for (const error of answers) {
      const { mail, group, pauses } = await linksIn(refused, [{ ok: false, error }]);

      expect(mail).toEqual({ ok: true, value: [{ url: SHARED, name: 'https://contoso.sharepoint.com/:w:/s/team/EaB1', reason: elsewhere }] });
      expect(group).toEqual(mail);
      expect(pauses).toBe(0);
    }
  });

  it('is not in another organization when the sign-in lapsed or the service is down', async () => {
    const lapsed: GraphErrorShape = { type: 'auth_failed', code: 'secondary_token_unavailable', message: 'The token helper gave no basic token: exit code 1' };
    const down: GraphErrorShape = { type: 'api_error', status: 502, message: 'Bad gateway' };

    expect((await linksIn(refused, [{ ok: false, error: lapsed }])).mail).toMatchObject({ value: [{ error: { kind: 'auth' } }] });
    const words: GraphErrorShape = { type: 'api_error', status: 400, message: 'bad guest token in the address' };
    expect((await linksIn(refused, [{ ok: false, error: words }])).mail).toMatchObject({ value: [{ error: { kind: 'permanent', status: 400 } }] });
    expect((await linksIn(refused, [{ ok: false, error: down }])).mail).toMatchObject({ value: [{ error: { kind: 'transient' } }] });
  });

  it('is counted when the message holds more links than the library opens, and an opened link is not asked for again', async () => {
    const { mail, opened } = await linksIn({ links: [{ url: SHARED, ...FILE }], truncated: true, skippedCount: 3 }, []);

    expect(mail).toEqual({
      ok: true,
      value: [
        { url: SHARED, ...FILE },
        { name: 'links after the first 1 (3)', reason: 'only the first 1 links of a message are opened' },
      ],
    });
    expect(opened).toHaveLength(0);
    expect((await linksIn({ links: [{ url: SHARED, ...FILE }], truncated: false, skippedCount: 0 }, [])).mail).toEqual({ ok: true, value: [{ url: SHARED, ...FILE }] });
  });
});
