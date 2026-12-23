import type { MailDeltaPage, MailMessage } from '../../domain/mail-message.ts';
import type { MessageHeader } from '../../domain/root-message-id.ts';
import type { MailFolder } from '../../domain/mail-folder.ts';
import type { Result } from '../../domain/result.ts';
import type { WellKnownName } from '../../domain/well-known-folders.ts';
import type { DriveReaderError, EmbeddedImage } from './drive-reader.ts';

// Mail fails the same ways SharePoint does: the same Graph client is underneath, and the run reacts
// to a throttle or a lapsed sign-in identically whichever side it came from.
export type MailReaderError = DriveReaderError;

// What Graph calls the attachment, which decides how it is read rather than its name does. A file
// carries bytes; an item is an email, event or contact embedded in the message and carries none, so
// Graph answers a request for its bytes with the item itself; a reference points at a shared file.
export type AttachmentKind = 'file' | 'item' | 'reference';

export type MailAttachment = {
  readonly kind: AttachmentKind;
  readonly id: string;
  readonly name: string;
  readonly contentType: string;
  readonly size: number;
  readonly isInline: boolean;
  // The `cid:` an inline image is addressed by in the body it belongs to. Empty when Graph reports
  // none, which is every attachment that is not referenced from the message itself.
  readonly contentId: string;
};

export type LinkedFile = {
  readonly url: string;
  readonly driveId: string;
  readonly itemId: string;
  readonly name: string;
};

// A link of a message that did not lead to its file: refused, with the error of the source, or one that
// this tool never opens, with the reason in words.
export type UnopenedLink = { readonly url?: string; readonly name: string } & ({ readonly error: MailReaderError } | { readonly reason: string });

// What reading one thread needs, whatever inbox holds it. A personal mailbox and a Microsoft 365
// group inbox differ in how their threads are FOUND and not at all in how one is READ: both answer
// with the messages, a rendering of each, and whatever they carried. Named for the job rather than
// for the mailbox, so a group reader can satisfy it and the vault keeps one rendering path instead
// of growing a second copy of cards, attachments and images per source.
export type ThreadReader = {
  readonly conversation: (conversationId: string) => Promise<Result<ReadonlyArray<MailMessage>, MailReaderError>>;
  readonly messageMarkdown: (messageId: string) => Promise<Result<string, MailReaderError>>;
  readonly attachments: (messageId: string) => Promise<Result<ReadonlyArray<MailAttachment>, MailReaderError>>;
  readonly attachmentMarkdown: (messageId: string, attachmentId: string) => Promise<Result<string, MailReaderError>>;
  readonly attachmentPdf: (messageId: string, attachmentId: string) => Promise<Result<Uint8Array, MailReaderError>>;
  readonly attachmentBytes: (messageId: string, attachmentId: string) => Promise<Result<Uint8Array, MailReaderError>>;
  // The pictures a document attached to a mail holds. Same answer as the drive side gives for a file
  // found by sweeping a library, since a diagram inside a Word file survives nowhere else either.
  readonly attachmentImages: (messageId: string, attachmentId: string) => Promise<Result<ReadonlyArray<EmbeddedImage>, MailReaderError>>;
  readonly sharepointLinks: (messageId: string) => Promise<Result<ReadonlyArray<LinkedFile | UnopenedLink>, MailReaderError>>;
};

// Finding the threads, which is where the two inboxes part company. A mailbox walks a folder tree,
// tracks each folder by delta, and reads RFC headers to work out which conversations are one thread.
// A group inbox needs none of it: Graph hands out a thread id that is stable on its own.
export type MailSweep = {
  readonly listFolders: () => Promise<Result<ReadonlyArray<MailFolder>, MailReaderError>>;
  readonly listChildFolders: (folderId: string) => Promise<Result<ReadonlyArray<MailFolder>, MailReaderError>>;
  // No page size is asked for: Outlook's message delta truncates when given one, answering with a
  // "you are up to date" cursor and dropping the rest of the folder.
  // With a day, Graph is asked only for the messages received on or after it. The cursor that closes
  // such a sweep keeps the day, and Graph answers it with 5,000 messages at most.
  readonly folderDelta: (folderId: string, since?: string) => Promise<Result<MailDeltaPage, MailReaderError>>;
  readonly deltaFrom: (cursor: string) => Promise<Result<MailDeltaPage, MailReaderError>>;
  // The RFC headers Graph leaves out of every default projection, which is where `References` lives
  // and so where a thread's root is. Asked for one message per conversation, not one per message.
  readonly messageHeaders: (messageId: string) => Promise<Result<ReadonlyArray<MessageHeader>, MailReaderError>>;
  // The addresses this mailbox sends from, in lower case: what tells a message it sent from one it
  // received, whatever folder either was filed in.
  readonly ownAddresses: () => Promise<Result<ReadonlyArray<string>, MailReaderError>>;
  // The id of the trash or of the junk folder, by its well-known name, which Graph takes in each
  // language. None when the folder holds no message.
  readonly wellKnownFolderId: (name: WellKnownName) => Promise<Result<string | undefined, MailReaderError>>;
};

// Finding one conversation from what a person holds of it: the address of a mail in Outlook on the
// web, the id of one of its messages, or the RFC Message-ID of one.
export type MailLookup = {
  readonly messageOfLink: (url: string) => Promise<Result<string, MailReaderError>>;
  readonly conversationOf: (messageId: string) => Promise<Result<string, MailReaderError>>;
  // The conversation of each copy of the mail that carries this Message-ID, in the order Graph gives
  // them: a mail sent to its own sender has one copy in Sent Items and one in Inbox. None when no mail
  // of the mailbox carries it.
  readonly conversationsOfInternetMessageId: (internetMessageId: string) => Promise<Result<ReadonlyArray<string>, MailReaderError>>;
};

export type MailReader = ThreadReader & MailSweep & MailLookup;
