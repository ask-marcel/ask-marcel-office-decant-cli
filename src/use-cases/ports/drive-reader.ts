import type { SiteListPart, SitesLeftOut } from '../../domain/site-list-part.ts';
import type { Result } from '../../domain/result.ts';
import type { DriveDeltaPage, DriveItem } from '../../domain/drive-item.ts';
import type { SiteMembers } from '../../domain/site-members.ts';

// How a call against Microsoft Graph can fail, in the terms this sync reacts to: `throttled` and
// `transient` are worth retrying, `permanent` is not, and `auth` ends the run. `protected` is not a
// failure of the call at all: the file arrived and cannot be read without a password nobody here
// has, so it is left out the way an unsupported type is, rather than asked for again forever.
export type DriveReaderError =
  | { readonly kind: 'auth'; readonly message: string }
  | { readonly kind: 'throttled'; readonly retryAfterSeconds?: number; readonly message: string }
  | { readonly kind: 'transient'; readonly message: string }
  | { readonly kind: 'protected'; readonly message: string }
  // The file is readable, but the source will not hand it over in the format that was asked for.
  | { readonly kind: 'unrenderable'; readonly message: string }
  // `elsewhere`: the file is in another organization, whose files this tool does not read.
  | { readonly kind: 'permanent'; readonly status?: number; readonly message: string; readonly elsewhere?: true };

export type SiteSummary = { readonly id: string; readonly name: string; readonly webUrl: string };

export type DriveSummary = { readonly id: string; readonly name: string };

export type ItemRef = { readonly driveId: string; readonly itemId: string };

// One file found inside an archive. `text` is its conversion; `note` explains an entry that could
// not be converted, so nothing inside a zip disappears silently.
export type ArchiveEntry = { readonly path: string; readonly text?: string; readonly note?: string };

// The members the library read out of an archive. It reads the first 100 of an archive that holds
// more, and `totalEntries` then says how many the archive holds, so a reader can tell a cut archive
// from a whole one.
export type ArchiveEntries = ReadonlyArray<ArchiveEntry> & { readonly totalEntries?: number };

// One picture embedded in a document. `path` is the part it was stored under (`word/media/image1.png`),
// which is what makes two pictures of a document tellable apart when neither carries a name.
export type EmbeddedImage = { readonly path: string; readonly bytes: Uint8Array };

// What a conversion gives beyond the text. `pictures` asks for each picture of a Word document in its
// place in the text, as base64 in a `data:` link, where the library otherwise leaves a placeholder.
// `onBytes` is given the file itself when the reader had to fetch it for the text, so that a caller who
// keeps the file does not ask for it again.
export type MarkdownOptions = { readonly pictures?: boolean; readonly onBytes?: (bytes: Uint8Array) => void };

export type DriveReader = {
  // The list is put together from several answers. One that is refused costs its own sites and not the
  // list, and `refused` is told which part is missing. `notFound` is told how many sites the search named
  // that Microsoft then did not find: their names do not come with the answer. `leftOut` is told what the
  // list does not have and no later run asks for, when there is some; it hands back what it did not tell.
  readonly listSites: (
    refused?: (part: SiteListPart, error: DriveReaderError) => void,
    notFound?: (count: number) => void,
    leftOut?: (left: SitesLeftOut) => SitesLeftOut | undefined
  ) => Promise<Result<ReadonlyArray<SiteSummary>, DriveReaderError>>;
  readonly siteByUrl: (url: string) => Promise<Result<SiteSummary, DriveReaderError>>;
  // Named sites are looked up before syncing: the site's own name is the folder the knowledge base
  // uses, so taking the id for a name would file the same site twice.
  readonly siteById: (siteId: string) => Promise<Result<SiteSummary, DriveReaderError>>;
  // Who can open the site: the owning group's people and the grants on its document library.
  readonly members: (siteId: string) => Promise<Result<SiteMembers, DriveReaderError>>;
  readonly listDrives: (siteId: string) => Promise<Result<ReadonlyArray<DriveSummary>, DriveReaderError>>;
  readonly rootItemId: (driveId: string) => Promise<Result<string, DriveReaderError>>;
  // One item on its own, for a file reached by a link rather than by sweeping a library: the name,
  // size and date decide where it is filed and whether it is converted at all.
  readonly item: (ref: ItemRef) => Promise<Result<DriveItem, DriveReaderError>>;
  // The file an address points at, a sharing link or the address of the file itself: one value names
  // the file, where its drive and its item are two.
  readonly fromLink: (url: string) => Promise<Result<ItemRef, DriveReaderError>>;
  // Every file of this name the user can open, across every drive: where to look for a document that
  // is known by its name and not by its place.
  readonly filesNamed: (name: string) => Promise<Result<ReadonlyArray<ItemRef>, DriveReaderError>>;
  readonly delta: (ref: ItemRef) => Promise<Result<DriveDeltaPage, DriveReaderError>>;
  readonly deltaFrom: (cursor: string) => Promise<Result<DriveDeltaPage, DriveReaderError>>;
  readonly markdown: (ref: ItemRef, options?: MarkdownOptions) => Promise<Result<string, DriveReaderError>>;
  readonly pdf: (ref: ItemRef) => Promise<Result<Uint8Array, DriveReaderError>>;
  readonly bytes: (ref: ItemRef) => Promise<Result<Uint8Array, DriveReaderError>>;
  // The pictures a document embeds, which its markdown drops as a bare placeholder. A document that
  // embeds none answers with an empty list: nothing went wrong, there was simply nothing to take.
  readonly images: (ref: ItemRef) => Promise<Result<ReadonlyArray<EmbeddedImage>, DriveReaderError>>;
  readonly localMarkdown: (path: string) => Promise<Result<string, DriveReaderError>>;
  readonly localArchive: (path: string) => Promise<Result<ArchiveEntries, DriveReaderError>>;
};
