import { parsePostsDelta, withOwner } from '../domain/channel-post.ts';
import type { ChannelPost } from '../domain/channel-post.ts';
import type { Result } from '../domain/result.ts';
import { err, ok } from '../domain/result.ts';
import type { CutPost, TeamReader, TeamReaderError } from '../use-cases/ports/team-reader.ts';
import type { MarcelCall } from './drive-reader-marcel.ts';
import { everyPage, everyEntry } from './every-page.ts';
import { readString } from './mail-reader-marcel.ts';
import { remembered } from './remembered.ts';

// A team reads through four commands that arrived together in 2.7.0, all on Graph and the basic
// token. The channel delta is the same shape the drive and mail deltas are, cursors and all, and the
// post rendering answers the envelope `convert-mail-to-markdown` does.

// The most Graph allows on a channel delta; the library refuses more.
const PAGE_SIZE = '50';

// A thing Graph named with nothing is still offered, under its own id, rather than under a blank
// the operator could not tell from another blank.
const named = (raw: unknown): { readonly id: string; readonly name: string } | undefined => {
  const id = readString(raw, 'id');
  return id === undefined ? undefined : { id, name: readString(raw, 'displayName') ?? id };
};

// The one filter this delta takes is "last changed after an instant", where the run keeps a post last
// changed on or after a day. The last instant before the day says the same thing to Graph.
const changedFrom = (since: string | undefined): { readonly since?: string } => (since === undefined ? {} : { since: new Date(Date.parse(since) - 1).toISOString() });

// The library gives a post whose replies were refused, or were too many, as a success, and says so in
// its `note` only. A post filed from the first would stand in the copy without its replies for good.
const REPLIES_REFUSED = /\breplies fetch failed\b/;
const REPLIES_CUT = /\breplies truncated after \d+ pages \((\d+) replies rendered\)/;

// What the library writes in place of a pasted picture names one of its own options, which nobody can
// give to ask-marcel-office-sync.
const PICTURE_HINT = '[image: hosted in Teams, pass --inline-images true to embed]';
const PICTURE_IN_TEAMS = '[image: a picture is in this post, open it in Teams]';

const noteOf = (answer: unknown): string => readString(answer, 'note') ?? '';

const textOf = (answer: unknown): string | CutPost => {
  const text = (readString(answer, 'text') ?? '').replaceAll(PICTURE_HINT, PICTURE_IN_TEAMS);
  const held = REPLIES_CUT.exec(noteOf(answer))?.[1];
  return held === undefined ? text : { text, newestReplies: Number(held) };
};

const withoutReplies = (error: TeamReaderError): Result<never, TeamReaderError> => err({ ...error, message: `its replies could not be read: ${error.message}` });

export const createTeamReaderFromCall = (call: MarcelCall): TeamReader => {
  // Who is signed in, asked of Graph once for the reader, and only when a post carries its replies. A
  // refusal is not kept: the next channel asks again.
  const ownId = remembered(
    async () => {
      const me = await call('get-current-user', { select: 'id' });
      return me.ok ? readString(me.value, 'id') : undefined;
    },
    (own) => own !== undefined
  );

  // A post with replies says which of its messages are yours. A read that cannot say who you are leaves
  // that unsaid.
  const owned = async (posts: ReadonlyArray<ChannelPost>): Promise<ReadonlyArray<ChannelPost>> => {
    if (!posts.some((post) => post.messages !== undefined)) return posts;
    const own = await ownId();
    return own === undefined ? posts : withOwner(posts, own);
  };

  const rendered = async (post: Record<string, string>): Promise<Result<unknown, TeamReaderError>> => call('convert-team-channel-message-to-markdown', post);

  return {
    listTeams: () => everyEntry(call, { name: 'list-joined-teams', params: {} }, named),
    listChannels: (teamId) => everyEntry(call, { name: 'list-team-channels', params: { teamId } }, named),
    // Followed to its end before anything is handed back: a delta cut short would hand over a cursor
    // standing past posts nobody has read.
    postsDelta: async (teamId, channelId, cursor, since) => {
      const pages = await everyPage(
        call,
        cursor === undefined
          ? { name: 'list-team-channel-messages-delta', params: { teamId, channelId, top: PAGE_SIZE, expand: 'replies', ...changedFrom(since) }, innerRefusal: 'entry' }
          : { name: 'next-page', params: { url: cursor }, innerRefusal: 'entry' },
        parsePostsDelta
      );
      if (!pages.ok) return pages;
      const posts = await owned(pages.value.flatMap((page) => page.posts));
      const deltaLink = pages.value.findLast((page) => page.deltaLink !== undefined)?.deltaLink;
      return ok(deltaLink === undefined ? { posts } : { posts, deltaLink });
    },
    postDeleted: async (teamId, channelId, postId) => {
      const raw = await call('get-team-channel-message', { teamId, channelId, messageId: postId, select: 'id,deletedDateTime' });
      if (!raw.ok) return raw;
      return readString(raw.value, 'id') === postId ? ok(readString(raw.value, 'deletedDateTime')) : err({ kind: 'permanent', message: `Graph returned no post for ${postId}` });
    },
    // Refused replies are asked for by themselves, one of them: the call waits out a busy Graph, and its
    // error tells a refusal that can pass from one that cannot, which the note of the library does not.
    postMarkdown: async (teamId, channelId, postId) => {
      const post = { teamId, channelId, messageId: postId };
      const first = await rendered(post);
      if (!first.ok || !REPLIES_REFUSED.test(noteOf(first.value))) return first.ok ? ok(textOf(first.value)) : first;
      const replies = await call('list-team-channel-message-replies', { ...post, top: '1' });
      if (!replies.ok) return withoutReplies(replies.error);
      const second = await rendered(post);
      if (!second.ok) return second;
      const note = noteOf(second.value);
      return REPLIES_REFUSED.test(note) ? withoutReplies({ kind: 'transient', message: note }) : ok(textOf(second.value));
    },
  };
};
