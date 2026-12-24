import { describe, expect, it } from 'bun:test';
import { err, ok } from '../domain/result.ts';
import type { Result } from '../domain/result.ts';
import type { GraphErrorShape } from './drive-reader-marcel.ts';
import { createTeamReaderFromCall } from './team-reader-marcel.ts';

type Recorded = { readonly name: string; readonly params: Record<string, string> };

const readerFor = (
  answers: Readonly<Partial<Record<string, ReadonlyArray<Result<unknown, GraphErrorShape>>>>>
): { reader: ReturnType<typeof createTeamReaderFromCall>; recorded: Recorded[] } => {
  const recorded: Recorded[] = [];
  const served: Record<string, number> = {};
  const reader = createTeamReaderFromCall(async (name, params) => {
    recorded.push({ name, params });
    const at = served[name] ?? 0;
    served[name] = at + 1;
    const answer = answers[name]?.[at] ?? answers[name]?.[0] ?? ok({});
    return answer.ok ? ok(answer.value) : err({ kind: 'permanent', message: answer.error.message });
  });
  return { reader, recorded };
};

const POST = {
  id: '1757491200000',
  replyToId: null,
  messageType: 'message',
  createdDateTime: '2026-09-10T08:00:00Z',
  lastModifiedDateTime: '2026-09-10T09:30:00Z',
  deletedDateTime: null,
  subject: 'Venue',
  from: { user: { id: 'u', displayName: 'Jane Doe' } },
  body: { contentType: 'html', content: '<p>Three options</p>' },
};

// A post read with its replies, one of them yours and one deleted.
const REPLIED = {
  ...POST,
  replies: [
    { id: 'r2', createdDateTime: '2026-09-10T09:30:00Z', lastModifiedDateTime: '2026-09-10T09:30:00Z', deletedDateTime: '2026-09-10T10:00:00Z', from: { user: { id: 'u' } } },
    { id: 'r1', createdDateTime: '2026-09-10T09:00:00Z', lastModifiedDateTime: '2026-09-10T09:10:00Z', lastEditedDateTime: '2026-09-10T09:10:00Z', from: { user: { id: 'me' } } },
    { id: 'r0' },
    { createdDateTime: '2026-09-10T08:30:00Z' },
  ],
};

describe('reading a Microsoft Team through the ask-marcel library', () => {
  it('a post read with its replies gives the root and each reply oldest first, with its edit, its delete and whether you wrote it', async () => {
    const { reader, recorded } = readerFor({ 'list-team-channel-messages-delta': [ok({ value: [REPLIED, POST] })], 'get-current-user': [ok({ id: 'me' })] });

    const delta = await reader.postsDelta('team-1', 'c', undefined);

    expect(delta.ok && delta.value.posts[0]?.messages).toEqual([
      { id: '1757491200000', modified: '2026-09-10T09:30:00Z', edited: '', deleted: false, writerId: 'u', mine: false },
      { id: 'r0', modified: '', edited: '', deleted: false, writerId: '', mine: false },
      { id: 'r1', modified: '2026-09-10T09:10:00Z', edited: '2026-09-10T09:10:00Z', deleted: false, writerId: 'me', mine: true },
      { id: 'r2', modified: '2026-09-10T09:30:00Z', edited: '', deleted: true, writerId: 'u', mine: false },
    ]);
    expect(delta.ok && delta.value.posts[1]?.messages).toBeUndefined();
    await reader.postsDelta('team-1', 'c', undefined);
    expect(recorded.filter((call) => call.name === 'get-current-user')).toEqual([{ name: 'get-current-user', params: { select: 'id' } }]);
  });

  it('a refusal to say who is signed in is not kept: the next channel asks again', async () => {
    const { reader } = readerFor({
      'list-team-channel-messages-delta': [ok({ value: [REPLIED] })],
      'get-current-user': [err({ type: 'api_error', status: 503, message: 'busy' }), ok({ id: 'me' })],
    });

    const first = await reader.postsDelta('team-1', 'c', undefined);
    const second = await reader.postsDelta('team-1', 'd', undefined);

    expect(first.ok && first.value.posts[0]?.messages?.[2]?.mine).toBeUndefined();
    expect(second.ok && second.value.posts[0]?.messages?.[2]?.mine).toBe(true);
  });

  it('a post read without its replies asks nothing of who is signed in, and a read that cannot learn it leaves whose messages unsaid', async () => {
    const without = readerFor({ 'list-team-channel-messages-delta': [ok({ value: [POST] })] });
    const unknown = readerFor({ 'list-team-channel-messages-delta': [ok({ value: [REPLIED] })], 'get-current-user': [err({ type: 'api_error', status: 503, message: 'busy' })] });

    const plain = await without.reader.postsDelta('team-1', 'c', undefined);
    const unsaid = await unknown.reader.postsDelta('team-1', 'c', undefined);

    expect(plain.ok && plain.value.posts[0]?.messages).toBeUndefined();
    expect(without.recorded.map((call) => call.name)).toEqual(['list-team-channel-messages-delta']);
    expect(unsaid.ok && unsaid.value.posts[0]?.messages?.map((message) => message.mine)).toEqual([undefined, undefined, undefined, undefined]);
  });

  it('the teams Graph answers with become the teams the picker can offer, one named with nothing going under its id', async () => {
    const { reader } = readerFor({
      'list-joined-teams': [ok({ value: [{ id: 'team-1', displayName: 'Northwind Leadership', isArchived: false }, { id: 'team-2' }, { displayName: 'no id' }] })],
    });

    expect(await reader.listTeams()).toEqual({
      ok: true,
      value: [
        { id: 'team-1', name: 'Northwind Leadership' },
        { id: 'team-2', name: 'team-2' },
      ],
    });
  });

  it('the channels of a team are listed by their names', async () => {
    const { reader, recorded } = readerFor({ 'list-team-channels': [ok({ value: [{ id: '19:gen@thread.tacv2', displayName: 'General', membershipType: 'standard' }] })] });

    expect(await reader.listChannels('team-1')).toEqual({ ok: true, value: [{ id: '19:gen@thread.tacv2', name: 'General' }] });
    expect(recorded[0]).toEqual({ name: 'list-team-channels', params: { teamId: 'team-1' } });
  });

  // Graph takes only "changed after" on this delta, so the instant sent is the last one before the day:
  // a post changed at the first instant of the day is then still in.
  it('a first read from a day asks for the posts changed after the last instant before it, and a read from a cursor sends no day', async () => {
    const { reader, recorded } = readerFor({
      'list-team-channel-messages-delta': [ok({ value: [], '@odata.deltaLink': 'https://graph.microsoft.com/v1.0/x?$deltatoken=abc' })],
      'next-page': [ok({ value: [], '@odata.deltaLink': 'https://graph.microsoft.com/v1.0/x?$deltatoken=def' })],
    });

    await reader.postsDelta('team-1', 'c', undefined, '2026-11-12');
    await reader.postsDelta('team-1', 'c', 'https://graph.microsoft.com/v1.0/x?$deltatoken=abc', '2026-11-12');

    expect(recorded[0]).toEqual({
      name: 'list-team-channel-messages-delta',
      params: { teamId: 'team-1', channelId: 'c', top: '50', expand: 'replies', since: '2026-11-11T23:59:59.999Z' },
    });
    expect(recorded[1]).toEqual({ name: 'next-page', params: { url: 'https://graph.microsoft.com/v1.0/x?$deltatoken=abc' } });
  });

  it('a first read asks the channel for everything, fifty posts a page with their replies, and a later one follows the saved cursor instead', async () => {
    const { reader, recorded } = readerFor({
      'list-team-channel-messages-delta': [ok({ value: [POST], '@odata.deltaLink': 'https://graph.microsoft.com/v1.0/teams/t/channels/c/messages/delta?%24deltatoken=abc' })],
      'next-page': [ok({ value: [], '@odata.deltaLink': 'https://graph.microsoft.com/v1.0/x?$deltatoken=def' })],
    });

    const fresh = await reader.postsDelta('team-1', '19:gen@thread.tacv2', undefined);
    const later = await reader.postsDelta('team-1', '19:gen@thread.tacv2', 'https://graph.microsoft.com/v1.0/teams/t/channels/c/messages/delta?$deltatoken=abc');

    expect(fresh).toEqual({
      ok: true,
      value: {
        posts: [expect.objectContaining({ id: '1757491200000', subject: 'Venue' })],
        deltaLink: 'https://graph.microsoft.com/v1.0/teams/t/channels/c/messages/delta?$deltatoken=abc',
      },
    });
    expect(recorded[0]).toEqual({ name: 'list-team-channel-messages-delta', params: { teamId: 'team-1', channelId: '19:gen@thread.tacv2', top: '50', expand: 'replies' } });
    expect(recorded[1]).toEqual({ name: 'next-page', params: { url: 'https://graph.microsoft.com/v1.0/teams/t/channels/c/messages/delta?$deltatoken=abc' } });
    expect(later.ok && later.value.deltaLink).toBe('https://graph.microsoft.com/v1.0/x?$deltatoken=def');
  });

  it('a delta answered a page at a time is followed to its end, and the cursor handed back is the last page`s', async () => {
    const { reader, recorded } = readerFor({
      'list-team-channel-messages-delta': [ok({ value: [POST], '@odata.nextLink': 'https://graph.microsoft.com/v1.0/page2?%24skiptoken=s' })],
      'next-page': [ok({ value: [{ ...POST, id: '2' }], '@odata.deltaLink': 'https://graph.microsoft.com/v1.0/x?$deltatoken=end' })],
    });

    const delta = await reader.postsDelta('team-1', 'c', undefined);

    expect(delta.ok && delta.value.posts.map((post) => post.id)).toEqual(['1757491200000', '2']);
    expect(delta.ok && delta.value.deltaLink).toBe('https://graph.microsoft.com/v1.0/x?$deltatoken=end');
    expect(recorded[1]?.params).toEqual({ url: 'https://graph.microsoft.com/v1.0/page2?$skiptoken=s' });
  });

  it('a cursor pointing back at itself ends the paging rather than looping on it forever', async () => {
    const looping = ok({ value: [POST], '@odata.nextLink': 'https://graph.microsoft.com/v1.0/loop' });
    const { reader, recorded } = readerFor({ 'list-team-channel-messages-delta': [looping], 'next-page': [looping] });

    const delta = await reader.postsDelta('team-1', 'c', undefined);

    expect(delta.ok && delta.value.posts).toHaveLength(2);
    expect(recorded.filter((entry) => entry.name === 'next-page')).toHaveLength(1);
  });

  it('a page that fails part way through fails the read, rather than handing back half a delta with a cursor past the rest', async () => {
    const { reader } = readerFor({
      'list-team-channel-messages-delta': [ok({ value: [POST], '@odata.nextLink': 'https://graph.microsoft.com/v1.0/page2' })],
      'next-page': [err({ type: 'api_error', status: 503, message: 'Graph is busy' })],
    });

    expect(await reader.postsDelta('team-1', 'c', undefined)).toEqual({ ok: false, error: { kind: 'permanent', message: 'Graph is busy' } });
  });

  it('a post renders through the library, and its text is what comes back', async () => {
    const { reader, recorded } = readerFor({
      'convert-team-channel-message-to-markdown': [ok({ contentType: 'text/markdown', size: 40, text: '### 2026-09-10 08:00 · Jane Doe\n\nThree options' })],
    });

    expect(await reader.postMarkdown('team-1', 'c', '1757491200000')).toEqual({ ok: true, value: '### 2026-09-10 08:00 · Jane Doe\n\nThree options' });
    expect(recorded[0]).toEqual({ name: 'convert-team-channel-message-to-markdown', params: { teamId: 'team-1', channelId: 'c', messageId: '1757491200000' } });
  });

  it.each([
    ['2026-09-10T12:00:00Z', '2026-09-10T12:00:00Z'],
    [null, undefined],
  ])('a post that Teams says was deleted at %p answers %p', async (deletedDateTime, moment) => {
    const { reader, recorded } = readerFor({ 'get-team-channel-message': [ok({ id: '1757491200000', deletedDateTime })] });

    expect(await reader.postDeleted('team-1', 'c', '1757491200000')).toEqual({ ok: true, value: moment });
    expect(recorded).toEqual([{ name: 'get-team-channel-message', params: { teamId: 'team-1', channelId: 'c', messageId: '1757491200000', select: 'id,deletedDateTime' } }]);
  });

  it('a question for a post that Teams refuses, or answers with no post, says nothing of it', async () => {
    const refused = readerFor({ 'get-team-channel-message': [err({ type: 'api_error', status: 503, message: 'Graph is busy' })] });
    const empty = readerFor({ 'get-team-channel-message': [ok({})] });

    expect(await refused.reader.postDeleted('team-1', 'c', 'p')).toEqual({ ok: false, error: { kind: 'permanent', message: 'Graph is busy' } });
    expect(await empty.reader.postDeleted('team-1', 'c', 'p')).toEqual({ ok: false, error: { kind: 'permanent', message: 'Graph returned no post for p' } });
  });

  // The library names one of its own options in place of a picture, which ask-marcel-office-sync does not have.
  it('each picture of a post and of its replies, cut short or not, is said to be in Teams, with no option of the library', async () => {
    const hint = '[image: hosted in Teams, pass --inline-images true to embed]';
    const said = '[image: a picture is in this post, open it in Teams]';
    const text = `Two plans ${hint} ${hint}\n\n> the reply ${hint}`;
    const { reader } = readerFor({
      'convert-team-channel-message-to-markdown': [ok({ text }), ok({ text, note: 'replies truncated after 10 pages (500 replies rendered)' })],
    });
    const whole = `Two plans ${said} ${said}\n\n> the reply ${said}`;

    expect(await reader.postMarkdown('team-1', 'c', 'p')).toEqual({ ok: true, value: whole });
    expect(await reader.postMarkdown('team-1', 'c', 'p')).toEqual({ ok: true, value: { text: whole, newestReplies: 500 } });
  });

  // The library answers a post whose replies were refused as a success, and says so in a note only.
  describe('a post whose replies did not come', () => {
    const RENDER = 'convert-team-channel-message-to-markdown';
    const REPLIES = 'list-team-channel-message-replies';
    const alone = ok({ text: '### the post', note: 'replies fetch failed (api_error: Too many requests); the post is rendered without its replies' });

    it('is refused for the reason that the replies are refused for, when they are asked for by themselves', async () => {
      const { reader, recorded } = readerFor({ [RENDER]: [alone], [REPLIES]: [err({ type: 'api_error', status: 403, message: 'Access denied' })] });

      expect(await reader.postMarkdown('team-1', 'c', 'p')).toEqual({ ok: false, error: { kind: 'permanent', message: 'its replies could not be read: Access denied' } });
      expect(recorded).toEqual([
        { name: RENDER, params: { teamId: 'team-1', channelId: 'c', messageId: 'p' } },
        { name: REPLIES, params: { teamId: 'team-1', channelId: 'c', messageId: 'p', top: '1' } },
      ]);
    });

    it('is rendered one more time when the replies can be read again, and is whole then', async () => {
      const { reader, recorded } = readerFor({ [RENDER]: [alone, ok({ text: '### the post\n\n> the reply' })], [REPLIES]: [ok({ value: [] })] });

      expect(await reader.postMarkdown('team-1', 'c', 'p')).toEqual({ ok: true, value: '### the post\n\n> the reply' });
      expect(recorded.map((call) => call.name)).toEqual([RENDER, REPLIES, RENDER]);
    });

    it('is refused when the replies are refused in the second rendering too, or when that rendering fails', async () => {
      const again = readerFor({ [RENDER]: [alone, alone] });
      const lost = readerFor({ [RENDER]: [alone, err({ type: 'api_error', status: 503, message: 'busy' })] });

      expect(await again.reader.postMarkdown('team-1', 'c', 'p')).toEqual({
        ok: false,
        error: { kind: 'transient', message: 'its replies could not be read: replies fetch failed (api_error: Too many requests); the post is rendered without its replies' },
      });
      expect(await lost.reader.postMarkdown('team-1', 'c', 'p')).toEqual({ ok: false, error: { kind: 'permanent', message: 'busy' } });
    });

    it('says how many replies it holds when the library stopped before the oldest ones', async () => {
      const { reader, recorded } = readerFor({ [RENDER]: [ok({ text: '### the post', note: 'replies truncated after 10 pages (500 replies rendered); the thread has more' })] });

      expect(await reader.postMarkdown('team-1', 'c', 'p')).toEqual({ ok: true, value: { text: '### the post', newestReplies: 500 } });
      expect(recorded).toHaveLength(1);
    });

    it('is not taken for one by a note about something else', async () => {
      const { reader } = readerFor({ [RENDER]: [ok({ text: '### the post', note: 'a picture is too large' })] });

      expect(await reader.postMarkdown('team-1', 'c', 'p')).toEqual({ ok: true, value: '### the post' });
    });
  });
});
