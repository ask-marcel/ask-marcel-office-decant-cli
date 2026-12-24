import { flattenedPage, inPlainWords, isFlattenedNote, quotedPart } from '../domain/library-hints.ts';
import { driveLeftOut, isNothing, refusedSource, siteListPart } from '../domain/site-list-part.ts';
import type { SiteListPart } from '../domain/site-list-part.ts';
import { parseDriveDelta, parseItem } from '../domain/drive-item.ts';
import type { DriveDeltaPage } from '../domain/drive-item.ts';
import type { Result } from '../domain/result.ts';
import { unlistedPlaces, unlistedSiteUrls } from '../domain/shared-site.ts';
import { OTHER_ORGANIZATION_REASON } from '../domain/report.ts';
import { parseSiteMembers, siteAccessOf } from '../domain/site-members.ts';
import { err, ok } from '../domain/result.ts';
import { NOT_CONVERTED } from '../domain/retry-policy.ts';
import { formatError } from '../domain/utilities/format-error.ts';
import type { ArchiveEntries, DriveReader, DriveReaderError, DriveSummary, EmbeddedImage, ItemRef, MarkdownOptions, SiteSummary } from '../use-cases/ports/drive-reader.ts';
import type { Logger } from '../use-cases/ports/logger.ts';
import { withWholeAnswers } from './whole-answers.ts';
import { everyEntry } from './every-page.ts';
import type { Waits } from './source-waits.ts';
import { isWithoutWaits } from './without-waits.ts';

// The slice of the `@ask-marcel/office-read` surface this adapter drives. Typed against what the
// package really exposes (a command registry whose results are `unknown`), so a test can hand in
// a stand-in registry without the SDK, and the narrowing below stays the only place that guesses.
export type GraphErrorShape = {
  readonly type: 'api_error' | 'auth_failed' | 'network_error' | 'validation_error';
  readonly status?: number;
  readonly message: string;
  // Why the sign-in failed, on an `auth_failed` error: `not_authenticated` when there is none.
  readonly code?: string;
  readonly retryAfterSeconds?: number;
};

export type MarcelCommand = {
  readonly execute: (graph: unknown, params: Record<string, string>) => Promise<Result<unknown, GraphErrorShape>>;
  readonly executeLocal?: (fs: unknown, params: Record<string, string>) => Promise<Result<unknown, GraphErrorShape>>;
};

export type MarcelApi = {
  readonly graph: unknown;
  readonly fs: unknown;
  readonly commands: Readonly<Partial<Record<string, MarcelCommand>>>;
  readonly sleep?: (ms: number) => Promise<void>;
  // Counts the waits and the silences of each source, and ends them. Absent, a wait has no limit.
  readonly waits?: Waits;
  // Says what a long listing is doing while it does it. Optional the way `sleep` is: a test hands in
  // a collector, production hands in a terminal line, and everything else needs neither.
  readonly notify?: (what: string) => void;
  // Says on the log that an answer is short of what the index holds. Optional the way `notify` is.
  readonly warn?: Logger['warn'];
  // Converts a file held in memory in a child process the run stops after a time limit
  // (`convert-in-child.ts`), so one file can neither stall the run nor take it down. Absent, as in a
  // test of the Graph calls alone, the library converts the document inside this process.
  readonly convertBytes?: ConvertBytes;
};

export type ConvertBytes = (bytes: Uint8Array, name: string, params: Record<string, string>) => Promise<Result<unknown, GraphErrorShape>>;

const RETRY_DELAYS_MS = [2_000, 8_000, 30_000];

// A document nobody can open without a password fails inside the library's own parsers, which
// report it the way they report a crash: `api_error` at status 500, which would otherwise read as a
// server having a bad minute and be retried three times, every run, forever. The message is the only
// thing that tells the two apart, and both the spreadsheet and the PDF reader say `password` in it.
const isProtected = (error: GraphErrorShape): boolean => /password/i.test(error.message);

// The library cannot read the answer Graph gave for some files (a `.json` file, for one), and says
// so with a status of 500. The same file fails the same way on each try, so it is not a server
// having a bad minute: no retry in this run. Only this text of the library is matched, so a real
// server error of Graph is still tried again.
const serverError = (error: GraphErrorShape): DriveReaderError => {
  if (error.message.includes('unexpected envelope')) return { kind: 'permanent', status: error.status, message: `the library cannot read this file: ${error.message}` };
  if (PARTS_UNREADABLE.test(error.message)) return { kind: 'permanent', status: error.status, message: `${NOT_CONVERTED}${error.message}` };
  return { kind: 'transient', message: CONVERTER_FAILED.test(error.message) ? `${NOT_CONVERTED}${error.message}` : error.message };
};

// The parser of the library holds the file and cannot take its pictures or pages out: the file is damaged,
// and the same file gives the same answer each time.
const PARTS_UNREADABLE = /^(?:pdf image extraction|ooxml media extraction|ooxml zip parse) failed: /;

// What the converters of the library say of a file they hold and cannot take apart: `xlsx parse failed: …`,
// `pdf image extraction failed: …`. They give it the status of a server error.
const CONVERTER_FAILED = /^[a-z]+(?: [a-z]+)? (?:conversion|extraction|parse) failed: /;

// The two answers of the token helper that a new sign-in cures: no sign-in at all, or a sign-in that
// lapsed. A helper that is not installed, or a token in the environment that is wrong, says its own
// remedy.
const CURED_BY_SIGN_IN = new Set(['not_authenticated', 'secondary_token_unavailable']);

const signInHint = (code: string | undefined): string => (CURED_BY_SIGN_IN.has(code ?? '') ? ' Run `ask-marcel-office-auth login` to sign in.' : '');

const IN_ANOTHER_ORGANIZATION: DriveReaderError = { kind: 'permanent', message: OTHER_ORGANIZATION_REASON, elsewhere: true };

// The library asks another organization only after Graph said that a link leads there. Then it finds out
// which one (502 with this code when it cannot, whatever the cause) and asks for a guest token (an
// `auth_failed` that names it, with the code of a sign-in that lapsed, when the person is no guest there).
// Neither says that Microsoft is busy, and no sign-in cures it. The code is not enough for the token: a
// lapsed sign-in has the same one, and only the message names the token.
const leadsElsewhere = (error: GraphErrorShape): boolean => error.code === 'guest_tenant_unresolved' || (error.type === 'auth_failed' && /\bguest token\b/.test(error.message));

const kindOf = (error: GraphErrorShape): DriveReaderError => {
  if (error.type === 'auth_failed') return { kind: 'auth', message: `${error.message}${signInHint(error.code)}` };
  if (isProtected(error)) return { kind: 'protected', message: error.message };
  if (error.type === 'network_error') return { kind: 'transient', message: error.message };
  if (error.type !== 'api_error') return { kind: 'permanent', message: error.message };
  if (error.status === 429) return { kind: 'throttled', retryAfterSeconds: error.retryAfterSeconds, message: error.message };
  // Graph answers the render endpoint with 406 when it will not convert that file to that format,
  // whatever the reason on its side: the file is readable, the format is simply not on offer. The
  // library answers 415 for the same thing one level down, when the file holds nothing to convert:
  // a scanned PDF carries page images and no text layer, so there is no text to hand over.
  if (error.status === 406 || error.status === 415) return { kind: 'unrenderable', message: error.message };
  return error.status !== undefined && error.status >= 500 ? serverError(error) : { kind: 'permanent', status: error.status, message: error.message };
};

const translate = (error: GraphErrorShape): DriveReaderError => (leadsElsewhere(error) ? IN_ANOTHER_ORGANIZATION : kindOf(error));

const isWorthRetrying = (error: DriveReaderError): boolean => error.kind === 'throttled' || error.kind === 'transient';

// Graph's own client already carries a request deadline (60s, 5min on binaries), so this adds only
// the retry policy: bounded, jittered, and never on an error that will fail the same way again.
const MAX_JITTER_MS = 500;

// Jitter so several runs throttled at once do not come back in step. Taken from the platform's
// random source rather than Math.random, which lint reads as a security smell wherever it appears.
const jitter = (): number => (crypto.getRandomValues(new Uint16Array(1))[0] ?? 0) % MAX_JITTER_MS;

const delayFor = (error: DriveReaderError, attempt: number): number => {
  const base = error.kind === 'throttled' && error.retryAfterSeconds !== undefined ? error.retryAfterSeconds * 1000 : (RETRY_DELAYS_MS[attempt] ?? 30_000);
  return base + jitter();
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

const readString = (value: unknown, key: string): string | undefined => {
  if (!isRecord(value)) return undefined;
  const found = value[key];
  return typeof found === 'string' ? found : undefined;
};

const listOf = (value: unknown): ReadonlyArray<unknown> => (isRecord(value) && Array.isArray(value['value']) ? value['value'] : []);

const missing = (what: string): Result<never, DriveReaderError> => err({ kind: 'permanent', message: `Graph returned no ${what}` });

// Asked with `inlineImages`, the library gives each picture of a Word document in its place in the
// text as base64. It is a no-op on a kind with no pictures of its own in the text.
const picturesOf = (options: MarkdownOptions | undefined): Readonly<Record<string, string>> => (options?.pictures === true ? { inlineImages: 'true' } : {});

// The kinds whose text is not in the file at all but in the Fluid service, which Graph renders on
// request. They are read through Graph whatever else changes about how documents are converted.
const RENDERED_BY_GRAPH = /\.(?:fluid|loop|wbtx|whiteboard)$/i;

// The file an attachment carries, when it carries one: an embedded email or a link to a shared file
// has no bytes here and stays with the Graph command that knows how to read it.
export const fileAttachmentOf = (value: unknown): { readonly bytes: Uint8Array; readonly name: string } | undefined => {
  const base64 = readString(value, 'base64');
  if (readString(value, '@odata.type') !== '#microsoft.graph.fileAttachment' || base64 === undefined) return undefined;
  return { bytes: new Uint8Array(Buffer.from(base64, 'base64')), name: readString(value, 'name') ?? '' };
};

// The text of a converted file, in words for the reader of a note.
export const convertedText = (value: unknown, what: 'page' | 'mail' = 'page'): string => {
  const text = inPlainWords(readString(value, 'text') ?? '');
  return isFlattenedNote(readString(value, 'note') ?? '') ? flattenedPage(text, what) : text;
};

// What a conversion in a child process answered, read the way an answer from Graph is.
export const textFrom = (raw: Result<unknown, GraphErrorShape>, what: 'page' | 'mail' = 'page'): Result<string, DriveReaderError> =>
  raw.ok ? ok(convertedText(raw.value, what)) : err(translate(raw.error));

// A document embedding no pictures answers `{ count: 0, media: [] }`, which is an answer and not a
// failure, so an absent or unreadable entry is dropped rather than ending the conversion.
export const mediaOf = (value: unknown): ReadonlyArray<EmbeddedImage> => {
  const media = isRecord(value) && Array.isArray(value['media']) ? value['media'] : [];
  return media.flatMap((entry) => {
    const path = readString(entry, 'path');
    const base64 = readString(entry, 'base64');
    return path === undefined || base64 === undefined ? [] : [{ path, bytes: new Uint8Array(Buffer.from(base64, 'base64')) }];
  });
};

// The file a sharing link leads to, as the library found it. It names the organization only when that is
// not the one of the person.
export const openLink = async (call: MarcelCall, url: string): Promise<Result<unknown, DriveReaderError>> => {
  const raw = await call('resolve-drive-share-link', { url });
  return raw.ok && readString(raw.value, 'tenantId') !== undefined ? err(IN_ANOTHER_ORGANIZATION) : raw;
};

const toBytes = (value: unknown): Result<Uint8Array, DriveReaderError> => {
  const base64 = readString(value, 'base64');
  if (base64 !== undefined) return ok(new Uint8Array(Buffer.from(base64, 'base64')));
  const text = readString(value, 'text');
  return text === undefined ? missing('bytes') : ok(new TextEncoder().encode(text));
};

// One command call, with the retry policy and the error translation applied. Both the SharePoint
// and the mailbox readers run through this, so a throttle is handled the same way on either side.
// `once` leaves the retries out: one call, and what it answers.
export type MarcelCall = (name: string, params: Record<string, string>, local?: boolean, once?: boolean) => Promise<Result<unknown, DriveReaderError>>;

// A command is expected to answer with a Result, but it can still throw: decoding malformed base64
// raises `InvalidCharacterError` from inside the library, for one. A throw here would end the whole
// run over a single unreadable file, so it is turned into an error for that one call instead.
const attempt = async (command: MarcelCommand, api: MarcelApi, params: Record<string, string>, local: boolean): Promise<Result<unknown, DriveReaderError>> => {
  try {
    const raw = local && command.executeLocal ? await command.executeLocal(api.fs, params) : await command.execute(withWholeAnswers(api.graph), params);
    return raw.ok ? ok(raw.value) : err(translate(raw.error));
  } catch (error) {
    return err({ kind: 'permanent', message: formatError(error) });
  }
};

// Every error but these three shows that Microsoft is there and answers.
const isAnswer = (outcome: Result<unknown, DriveReaderError>): boolean => outcome.ok || (outcome.error.kind !== 'auth' && !isWorthRetrying(outcome.error));

// A call that failed after this long, the download of a file mostly, is not made again in this run: each
// try takes as long, and the next run makes it again.
const TOO_SLOW_MS = 2 * 60_000;

const waitsOf = (api: MarcelApi): Waits => {
  const sleep = api.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  return (
    api.waits ?? {
      now: () => performance.now(),
      asked: async (ask) => ask(),
      here: async (work) => work(),
      pause: async (ms) => {
        await sleep(ms);
        return true;
      },
    }
  );
};

type Tried = { readonly outcome: Result<unknown, DriveReaderError>; readonly slow: boolean };

export const createMarcelCall = (api: MarcelApi): MarcelCall => {
  const waits = waitsOf(api);
  const tryOnce = async (command: MarcelCommand, params: Record<string, string>, local: boolean): Promise<Tried> => {
    const from = waits.now();
    const ask = async (): Promise<Result<unknown, DriveReaderError>> => attempt(command, api, params, local);
    const outcome = await (local ? waits.here(ask) : waits.asked(ask, isAnswer));
    return { outcome, slow: waits.now() - from > TOO_SLOW_MS };
  };
  const withTries = async (tryIt: () => Promise<Tried>, lastTry: number): Promise<Result<unknown, DriveReaderError>> => {
    for (let tries = 0; ; tries += 1) {
      const { outcome, slow } = await tryIt();
      if (outcome.ok || slow || tries === lastTry || !isWorthRetrying(outcome.error)) return outcome;
      if (!(await waits.pause(delayFor(outcome.error, tries)))) return outcome;
    }
  };
  return async (name, params, local = false, once = false) => {
    const command = api.commands[name];
    if (command === undefined) return err({ kind: 'permanent', message: `unknown command: ${name}` });
    return withTries(async () => tryOnce(command, params, local), once || isWithoutWaits() ? 0 : RETRY_DELAYS_MS.length);
  };
};

// A search hit as the drive and the item it names. One that names either not at all is passed over.
const toItemRef = (hit: unknown): ReadonlyArray<ItemRef> => {
  const itemId = readString(hit, 'id');
  const driveId = isRecord(hit) ? readString(hit['parentReference'], 'driveId') : undefined;
  return itemId === undefined || driveId === undefined ? [] : [{ driveId, itemId }];
};

// The file search gives 100 files when it is not told more, and 5000 at most. A search cut at 100
// would drop the Loop workspaces and the namesakes after the first 100.
const SEARCH_TOP = '5000';

type Refused = NonNullable<Parameters<DriveReader['listSites']>[0]>;

const isCut = (answer: unknown): boolean => isRecord(answer) && answer['truncated'] === true;

// The search can still name a site that is gone. The library leaves such a site out and gives the number only.
const countIn = (answer: unknown, field: string): number => {
  const count = isRecord(answer) ? answer[field] : undefined;
  return typeof count === 'number' ? count : 0;
};

const partsOf = (answer: unknown, field: string): ReadonlyArray<unknown> => {
  const parts = isRecord(answer) ? answer[field] : undefined;
  return Array.isArray(parts) ? parts : [];
};

// The library stopped at its own limit, which it does again on each try: as final as a refusal, so it has
// the status of an answer that is too large.
const CUT: DriveReaderError = { kind: 'permanent', status: 413, message: 'the list is longer than the library reads' };

const GRAPH_ERRORS: ReadonlyArray<GraphErrorShape['type']> = ['api_error', 'auth_failed', 'network_error', 'validation_error'];

const asGraphError = (value: unknown): GraphErrorShape => {
  const [message, code] = [readString(value, 'message'), readString(value, 'code')];
  const type = GRAPH_ERRORS.find((one) => one === readString(value, 'type')) ?? 'validation_error';
  const status = isRecord(value) && typeof value['status'] === 'number' ? value['status'] : undefined;
  return { type, message: message ?? 'refused', status, code };
};

// The parts of the lists that the library could not read or that it cut. It gives such a list as a good
// one, with what it lacks beside it. A sign-in that ended is no missing part: it is handed back.
const tellMissing = (answers: ReadonlyArray<unknown>, refused: Refused): DriveReaderError | undefined => {
  answers.forEach((answer, index) => {
    if (isCut(answer)) refused(siteListPart(`cut:${index}`, 'the end of a long list of sites'), CUT);
  });
  const errors = answers.flatMap((answer) => partsOf(answer, 'partialErrors'));
  for (const one of errors) {
    const error = translate(asGraphError(isRecord(one) ? one['error'] : undefined));
    if (error.kind === 'auth') return error;
    const missed = refusedSource(readString(one, 'source') ?? '');
    if (missed !== undefined) refused(missed, error);
  }
  return undefined;
};

// The libraries that Microsoft refused, which the library names beside the list. Those that can still come are
// parts of the list that are missing; the others are handed back by name.
const tellRefusedDrives = (answer: unknown, refused: Refused): ReadonlyArray<SiteListPart> =>
  partsOf(answer, 'missing').flatMap((one) => {
    const [source, name] = [readString(one, 'source'), readString(one, 'name')];
    if (!isRecord(one) || one['part'] !== 'drive' || source === undefined) return [];
    const error = asGraphError(one['error']);
    const left = driveLeftOut({ source, name: name ?? source, foundBy: partsOf(one, 'foundBy'), status: error.status });
    if (left === undefined) return [];
    if ('place' in left) return [left.place];
    refused(left.part, translate(error));
    return [];
  });

type LeftOut = Parameters<DriveReader['listSites']>[2];

const tellLeftOut = (found: { readonly closed: ReadonlyArray<SiteListPart>; readonly archived: number; readonly sites: ReadonlyArray<SiteSummary> }, leftOut: LeftOut): void => {
  const places = unlistedPlaces(
    found.closed,
    found.sites.map((site) => site.webUrl)
  );
  const left = { places, archived: found.archived };
  if (!isNothing(left)) leftOut?.(left);
};

const addressName = (url: string): string => url.split('/').findLast((segment) => segment.length > 0) ?? url;

export const createDriveReaderFromApi = (api: MarcelApi): DriveReader => {
  const call = createMarcelCall(api);
  const say = api.notify ?? ((): void => undefined);
  const warn = api.warn ?? ((): void => undefined);

  // The index can hold more files than the search gives: the answer then has `truncated: true`. The
  // files found are still used, and the log tells how many came back.
  const hitsOf = (event: string, answer: unknown): ReadonlyArray<unknown> => {
    const hits = listOf(answer);
    if (isCut(answer)) warn(event, { found: hits.length });
    return hits;
  };

  const delta = async (params: Record<string, string>): Promise<Result<DriveDeltaPage, DriveReaderError>> => {
    const raw = await call('get-drive-delta', params);
    if (!raw.ok) return raw;
    const page = parseDriveDelta(raw.value);
    return page.ok ? ok(page.value) : err({ kind: 'permanent', message: page.error.message });
  };

  const markdownOf = async (name: string, params: Record<string, string>, local = false): Promise<Result<string, DriveReaderError>> => {
    const raw = await call(name, params, local);
    if (!raw.ok) return raw;
    return ok(convertedText(raw.value));
  };

  const bytesOf = async (name: string, ref: ItemRef): Promise<Result<Uint8Array, DriveReaderError>> => {
    const raw = await call(name, { driveId: ref.driveId, itemId: ref.itemId });
    return raw.ok ? toBytes(raw.value) : raw;
  };

  const siteOf = async (siteId: string): Promise<Result<SiteSummary, DriveReaderError>> => {
    const raw = await call('get-sharepoint-site', { siteId });
    if (!raw.ok) return raw;
    const site = toSite(raw.value)[0];
    return site === undefined ? missing('site') : ok(site);
  };

  const siteAt = async (url: string): Promise<Result<SiteSummary, DriveReaderError>> => {
    const parsed = parseSiteUrl(url);
    if (!parsed.ok) return parsed;
    const raw = await call('get-sharepoint-site-by-path', parsed.value);
    if (!raw.ok) return raw;
    const site = toSite(raw.value)[0];
    return site === undefined ? missing('site') : ok(site);
  };

  // A library shared with you reaches the drive sweep even when its site never reaches the index.
  // Each such site costs one lookup, so the ones already listed are dropped before any call is made.
  const sharedSitesOf = async (
    drives: ReadonlyArray<unknown>,
    known: ReadonlyArray<SiteSummary>,
    refused: Refused
  ): Promise<Result<ReadonlyArray<SiteSummary>, DriveReaderError>> => {
    const libraries = drives
      .filter((drive) => readString(drive, 'driveType') === 'documentLibrary')
      .flatMap((drive) => {
        const webUrl = readString(drive, 'webUrl');
        return webUrl === undefined ? [] : [webUrl];
      });
    const unlisted = unlistedSiteUrls(
      libraries,
      known.map((site) => site.webUrl)
    );
    if (unlisted.length > 0) say(`Looking up ${unlisted.length} site${unlisted.length === 1 ? '' : 's'} the index did not name…`);
    const found: SiteSummary[] = [];
    for (const url of unlisted) {
      const site = await siteAt(url);
      if (!site.ok && site.error.kind === 'auth') return site;
      if (site.ok) found.push(site.value);
      else refused(siteListPart(url, addressName(url)), site.error);
    }
    return ok(found);
  };

  const workspacesOf = async (pods: ReadonlyArray<unknown>, refused: Refused): Promise<Result<ReadonlyArray<SiteSummary>, DriveReaderError>> => {
    const found: SiteSummary[] = [];
    for (const id of pods.flatMap(containerId)) {
      const workspace = await siteOf(id);
      if (!workspace.ok && workspace.error.kind === 'auth') return workspace;
      if (workspace.ok) found.push(workspace.value);
      else refused(siteListPart(id, 'a Loop workspace'), workspace.error);
    }
    return ok(found);
  };

  return {
    // Three listings answer the same question from three directions, and none needs the others, so
    // they are asked together and the wait is the slowest rather than the sum: the drive sweep alone
    // is around forty seconds. Only the lookups that follow depend on what came back. `call` never
    // rejects (it turns a throw into an error), so `Promise.all` cannot either, and reading the
    // three results in a fixed order keeps the reported failure the same one on every run.
    listSites: async (refused = () => undefined, notFound = () => undefined, leftOut) => {
      say('Looking for every site you can read…');
      const [raw, pods, drives] = await Promise.all([
        call('search-all-accessible-sites', { query: '*' }),
        call('search-all-files', { query: `filetype:${POD_EXTENSION}`, top: SEARCH_TOP }),
        call('list-accessible-drives', {}),
      ]);
      if (!raw.ok) return raw;
      if (!pods.ok) return pods;
      if (!drives.ok) return drives;
      const signedOut = tellMissing([raw.value, pods.value, drives.value], refused);
      if (signedOut !== undefined) return err(signedOut);
      const lost = countIn(raw.value, 'notFoundExcluded');
      if (lost > 0) notFound(lost);
      const closed = tellRefusedDrives(drives.value, refused);
      const workspaces = await workspacesOf(hitsOf('workspaces.truncated', pods.value), refused);
      if (!workspaces.ok) return workspaces;
      const listed = [...listOf(raw.value).flatMap(toSite), ...workspaces.value];
      const shared = await sharedSitesOf(listOf(drives.value), listed, refused);
      if (!shared.ok) return shared;
      say('');
      const sites = [...listed, ...shared.value];
      tellLeftOut({ closed, archived: countIn(raw.value, 'archivedExcluded'), sites }, leftOut);
      return ok(sites);
    },
    siteByUrl: siteAt,
    siteById: siteOf,
    members: async (siteId) => {
      const raw = await call('list-sharepoint-site-members', { siteId });
      if (!raw.ok || !isRecord(raw.value)) return raw.ok ? ok(parseSiteMembers(raw.value)) : raw;
      const whole = await wholeMembers(call, siteId, raw.value);
      return whole.ok ? ok(parseSiteMembers(whole.value)) : whole;
    },
    listDrives: (siteId) => everyEntry(call, { name: 'list-sharepoint-site-drives', params: { siteId } }, toDrive),
    rootItemId: async (driveId) => {
      const raw = await call('get-drive-root-item', { driveId, select: 'id' });
      if (!raw.ok) return raw;
      const id = readString(raw.value, 'id');
      return id === undefined ? missing('root item id') : ok(id);
    },
    item: async (ref) => {
      const raw = await call('get-drive-item', { driveId: ref.driveId, itemId: ref.itemId });
      if (!raw.ok) return raw;
      const parsed = parseItem(raw.value);
      return parsed === undefined ? missing('drive item') : ok(parsed);
    },
    fromLink: async (url) => {
      const raw = await openLink(call, url);
      if (!raw.ok) return raw;
      const driveId = readString(raw.value, 'driveId');
      const itemId = readString(raw.value, 'itemId');
      return driveId === undefined || itemId === undefined ? missing('file for this address') : ok({ driveId, itemId });
    },
    // The name in quotes, so the search takes it whole and not word by word.
    filesNamed: async (name) => {
      const raw = await call('search-all-files', { query: `"${name}"`, top: SEARCH_TOP });
      return raw.ok ? ok(hitsOf('files.truncated', raw.value).flatMap(toItemRef)) : raw;
    },
    delta: async (ref) => delta({ driveId: ref.driveId, itemId: ref.itemId, top: '1000' }),
    deltaFrom: async (cursor) => {
      const raw = await call('next-page', { url: cursor });
      if (!raw.ok) return raw;
      const page = parseDriveDelta(raw.value);
      return page.ok ? ok(page.value) : err({ kind: 'permanent', message: page.error.message });
    },
    markdown: async (ref, options) => {
      const asked = { includeMetadata: 'true', ...picturesOf(options) };
      const convert = api.convertBytes;
      if (convert === undefined) return markdownOf('download-drive-item-as-markdown', { driveId: ref.driveId, itemId: ref.itemId, ...asked });
      const item = await call('get-drive-item', { driveId: ref.driveId, itemId: ref.itemId });
      if (!item.ok) return item;
      const name = readString(item.value, 'name') ?? '';
      if (RENDERED_BY_GRAPH.test(name)) return markdownOf('download-drive-item-as-markdown', { driveId: ref.driveId, itemId: ref.itemId, ...asked });
      const raw = await bytesOf('download-drive-item-content', ref);
      if (!raw.ok) return raw;
      options?.onBytes?.(raw.value);
      return textFrom(await convert(raw.value, name, { ...asked, ...quotedPart(name) }));
    },
    pdf: async (ref) => bytesOf('download-drive-item-as-pdf', ref),
    bytes: async (ref) => bytesOf('download-drive-item-content', ref),
    images: async (ref) => {
      const raw = await call('extract-drive-item-images', { driveId: ref.driveId, itemId: ref.itemId });
      if (!raw.ok) return raw;
      return ok(mediaOf(raw.value));
    },
    localMarkdown: async (path) => markdownOf('convert-local-file-to-markdown', { path, includeMetadata: 'true', ...quotedPart(path) }, true),
    localArchive: async (path) => {
      const raw = await call('convert-local-file-to-markdown', { path, includeMetadata: 'true', ...quotedPart(path) }, true);
      if (!raw.ok) return raw;
      return ok(toArchiveEntries(raw.value));
    },
  };
};

// The library reads the first page of the members of a site and each page of its owners. When the members go
// on, or a page of the owners was refused, it says so, and only then are the people read here, each list to
// its last page, and the sentence about the members goes. The grants are read here on each run, so a refused
// page of them is a refused read.
const PEOPLE_FIELDS = { select: 'id,displayName,mail,userType', top: '999' };
const CUT_SENTENCE = / The group has more than \d+ members; the first \d+ are listed\./;

// The library names in `missing` each list it does not hold whole.
const lacksPeople = (found: Record<string, unknown>): boolean => {
  const missing = found['missing'];
  return Array.isArray(missing) && missing.some((entry) => ['owners', 'members'].includes(readString(entry, 'part') ?? ''));
};

const wholeMembers = async (call: MarcelCall, siteId: string, found: Record<string, unknown>): Promise<Result<unknown, DriveReaderError>> => {
  const group = found['group'];
  const groupId = readString(group, 'id');
  if (isRecord(group) && groupId === undefined) return ok(found);
  const grants = await everyEntry(call, { name: 'next-page', params: { url: `${GRAPH_ROOT}/sites/${siteId}/drive/root/permissions` } }, (grant) => grant);
  if (!grants.ok) return grants;
  const access = siteAccessOf(grants.value);
  const note = readString(found, 'note') ?? '';
  if (groupId === undefined || !(CUT_SENTENCE.test(note) || lacksPeople(found))) return ok({ ...found, ...access });
  const owners = await everyEntry(call, { name: 'list-group-owners', params: { groupId, ...PEOPLE_FIELDS } }, (person) => person);
  if (!owners.ok) return owners;
  const members = await everyEntry(call, { name: 'list-group-members', params: { groupId, ...PEOPLE_FIELDS } }, (person) => person);
  if (!members.ok) return members;
  return ok({ ...found, ...access, owners: owners.value, members: members.value, note: note.replace(CUT_SENTENCE, '') });
};

// The library has no command for the grants of a site by its id: `next-page` reads any address of Graph.
const GRAPH_ROOT = 'https://graph.microsoft.com/v1.0';

// A Loop workspace holds its pages in a SharePoint Embedded container, which no site listing
// returns: neither the search over sites nor the drives a site declares knows the container exists.
// What every workspace does keep is one `.pod` manifest beside its pages, and the file index has
// that, so one manifest found is one workspace. Graph addresses the container as a site all the
// same, so the row below goes through the picker, the sweep and the state file unchanged.
const POD_EXTENSION = 'pod';

const WORKSPACE_PREFIX = 'Loop - ';

// A container answers as a site under `/contentstorage/`, carrying the workspace's display name and
// nothing to say the pages are Loop pages. Named by id rather than chosen from the list, it would
// otherwise be filed under a second name, and one workspace would become two folders. The segment
// after that path is a container id in one of two shapes (`CSP_<guid>` for a shared workspace, an
// opaque token for a personal one), so the path itself is the only part worth matching on.
const CONTAINER_PATH = '/contentstorage/';

const siteName = (name: string, webUrl: string): string => (webUrl.includes(CONTAINER_PATH) ? `${WORKSPACE_PREFIX}${name}` : name);

const toSite = (value: unknown): ReadonlyArray<SiteSummary> => {
  const id = readString(value, 'id');
  const name = readString(value, 'displayName') ?? readString(value, 'name');
  const webUrl = readString(value, 'webUrl') ?? '';
  return id === undefined || name === undefined ? [] : [{ id, name: siteName(name, webUrl), webUrl }];
};

// The manifest names its container in Loop's own host form (`loop.cloud.microsoft,<guid>,<guid>`),
// while a site lookup answers with the tenant-host form. Both address the same container, so the id
// found here is resolved before it is used: an id from the index and an id from a lookup would
// otherwise be two sources for one workspace, and the second one would sync it all over again.
const containerId = (value: unknown): ReadonlyArray<string> => {
  const parent = isRecord(value) ? value['parentReference'] : undefined;
  const siteId = readString(parent, 'siteId');
  return siteId === undefined ? [] : [siteId];
};

const toDrive = (value: unknown): DriveSummary | undefined => {
  const id = readString(value, 'id');
  const name = readString(value, 'name');
  return id === undefined || name === undefined ? undefined : { id, name };
};

// The library answers a cut archive with `truncated: true` and the count it held, `totalEntries`.
const totalOf = (value: Record<string, unknown>): Pick<ArchiveEntries, 'totalEntries'> =>
  value['truncated'] === true && typeof value['totalEntries'] === 'number' ? { totalEntries: value['totalEntries'] } : {};

const plainly = (text: string | undefined): string | undefined => (text === undefined ? undefined : inPlainWords(text));

// The library drops its note about a flattened page for a file of an archive, but a page in its form comes
// as markdown and a flattened one as plain text.
const WEB_PAGE = /\.html?$/i;
const memberText = (entry: unknown, path: string): string | undefined => {
  const text = plainly(readString(entry, 'text'));
  return text !== undefined && WEB_PAGE.test(path) && readString(entry, 'contentType') === 'text/plain' ? flattenedPage(text) : text;
};

export const toArchiveEntries = (value: unknown): ArchiveEntries => {
  if (!isRecord(value) || !Array.isArray(value['files'])) return [];
  const entries = value['files'].flatMap((entry) => {
    const path = readString(entry, 'path');
    return path === undefined ? [] : [{ path, text: memberText(entry, path), note: plainly(readString(entry, 'note')) }];
  });
  return Object.assign(entries, totalOf(value));
};

// A site is addressed by hostname plus server-relative path, which is what a copied site URL holds.
const parseSiteUrl = (url: string): Result<{ hostname: string; path: string }, DriveReaderError> => {
  try {
    const parsed = new URL(url);
    return ok({ hostname: parsed.hostname, path: parsed.pathname.replace(/\/$/, '') });
  } catch {
    return err({ kind: 'permanent', message: `not a site address: ${url}` });
  }
};
