import type { ChannelPost } from '../../domain/channel-post.ts';
import type { Result } from '../../domain/result.ts';
import type { DriveReaderError } from './drive-reader.ts';

// A team fails the way the rest does: the same Graph client is underneath.
export type TeamReaderError = DriveReaderError;

export type TeamSummary = { readonly id: string; readonly name: string };

export type ChannelSummary = { readonly id: string; readonly name: string };

// What changed in a channel since the cursor, or the whole channel without one. Followed to its end
// before it is handed back, so the cursor that comes with it stands for all of it.
export type PostsDelta = { readonly posts: ReadonlyArray<ChannelPost>; readonly deltaLink?: string };

// A post with more replies than the library reads: its text holds the newest ones only.
export type CutPost = { readonly text: string; readonly newestReplies: number };

// Finding the teams and their channels, reading what changed in one, and rendering one post with
// its replies. The rendering is the library's, the way a mail message's is: it converts the Teams
// HTML, flattens the mentions, resolves the attachment links and quotes the replies, and a second
// rendering here would only drift from it.
export type TeamReader = {
  readonly listTeams: () => Promise<Result<ReadonlyArray<TeamSummary>, TeamReaderError>>;
  readonly listChannels: (teamId: string) => Promise<Result<ReadonlyArray<ChannelSummary>, TeamReaderError>>;
  // With no cursor and a day, Graph is asked only for the posts last changed on or after it. A cursor
  // already holds where it stands, so the day is not sent with one.
  readonly postsDelta: (teamId: string, channelId: string, cursor: string | undefined, since?: string) => Promise<Result<PostsDelta, TeamReaderError>>;
  // The moment a post was deleted, or nothing for one that is there. Teams keeps a deleted post and says so.
  readonly postDeleted: (teamId: string, channelId: string, postId: string) => Promise<Result<string | undefined, TeamReaderError>>;
  // A post whose replies were refused is a refused post: it is never handed back without them.
  readonly postMarkdown: (teamId: string, channelId: string, postId: string) => Promise<Result<string | CutPost, TeamReaderError>>;
};
