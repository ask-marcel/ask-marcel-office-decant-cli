import type { Chat } from '../../domain/chat.ts';
import type { ChatFile, ChatMessage } from '../../domain/chat-message.ts';
import type { Result } from '../../domain/result.ts';
import type { DriveReaderError, EmbeddedImage } from './drive-reader.ts';
import type { LinkedFile } from './mail-reader.ts';

// A chat fails in the terms the rest does. One difference: the messages come from the Teams substrate,
// on a token of its own, so a sign-in the substrate refuses is not `auth`, which would end the run for
// every source after this one. It is `permanent`, and costs the chats alone.
export type ChatReaderError = DriveReaderError;

// Finding the chats of the signed-in person, reading the messages of one, and fetching what a message
// carried: the pictures pasted in it, and where a file it shared sits at the source.
export type ChatReader = {
  // `cutShort` is told when the source gives a full page, says that there are more chats, and gives no
  // way on to them. A page that is not full is the last one, whatever the source says of more.
  readonly listChats: (cutShort?: () => void) => Promise<Result<ReadonlyArray<Chat>, ChatReaderError>>;
  // With a day, the source is asked only for the messages written on or after it, counted in UTC.
  // Followed to its end before anything is handed back.
  // `once` starts with one call and no wait, for a chat the source refused in the runs before. The rest
  // is asked for only when the source answers that call.
  readonly messages: (chatId: string, since?: string, once?: boolean) => Promise<Result<ReadonlyArray<ChatMessage>, ChatReaderError>>;
  // The pictures pasted in one message, in the order its markers are numbered.
  readonly pictures: (chatId: string, messageId: string) => Promise<Result<ReadonlyArray<EmbeddedImage>, ChatReaderError>>;
  // The drive item a shared file is, so it is pulled the way a file linked from a mail is.
  readonly fileLink: (file: ChatFile) => Promise<Result<LinkedFile, ChatReaderError>>;
};
