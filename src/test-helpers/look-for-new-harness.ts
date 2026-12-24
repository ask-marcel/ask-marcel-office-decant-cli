import type { NewSource, NewSources } from '../domain/new-sources.ts';
import { ok } from '../domain/result.ts';
import type { SourceKind, SyncedSource } from '../domain/sync-state.ts';
import { createClockFake } from './clock-fake.ts';
import { createFilesFake } from './files-fake.ts';
import type { FilesFake, FilesFakeSeed } from './files-fake.ts';
import { createLoggerFake } from './logger-fake.ts';
import type { LoggerFake } from './logger-fake.ts';
import { createOpenSourcesFake } from './open-sources-fake.ts';
import type { OpenSite } from '../use-cases/ports/open-sources-reader.ts';
import type { OpenSourcesSeed } from './open-sources-fake.ts';
import { createLookForNew, readNewSources } from '../use-cases/look-for-new.ts';
import type { LookForNew } from '../use-cases/look-for-new.ts';
import type { Wait } from '../use-cases/ports/wait.ts';

export const FILE = 'kb/.new-sources.json';
export const SITE_URL = 'https://contoso.sharepoint.com/sites/budget';

export const item = (id: string): { id: string; name: string } => ({ id, name: `Name of ${id}` });
export const site = (id: string, webUrl = `https://contoso.sharepoint.com/sites/${id}`): OpenSite => ({ ...item(id), webUrl });
export const plan = (id: string, groupId: string): { id: string; name: string; groupId: string } => ({ ...item(id), groupId });
export const synced = (kind: SourceKind, id: string, webUrl?: string): SyncedSource => ({ kind, id, name: `Name of ${id}`, lastRun: '', fileCount: 1, webUrl });

// What the knowledge base holds: one team with one channel, and one site with one library.
export type StoreSeed = { readonly sources?: ReadonlyArray<SyncedSource>; readonly channels?: ReadonlyArray<string>; readonly drives?: ReadonlyArray<string> };
export const STORE: StoreSeed = { sources: [synced('team', 't1'), synced('site', 's1', site('s1').webUrl)], channels: ['c1'], drives: ['d1'] };

// Everything that the store holds, and one of each kind that was left out at the set-up. The site s9 is the one of t2.
export const FIRST: OpenSourcesSeed = {
  teams: [item('t1'), item('t2')],
  groups: [item('t1'), item('t2'), item('g1')],
  sites: [site('s1'), site('s2'), site('s9')],
  siteUrls: { t2: site('s9').webUrl },
  channels: { t1: [item('c1'), item('c2')] },
  plans: { own: [plan('p0', ''), plan('p1', 'g1')], g1: [plan('p1', 'g1')] },
  libraries: { s1: [item('d1'), item('d2')] },
  notebooks: { own: [item('n0')], s1: [item('n1')] },
};

// A knowledge base that can be read. What it holds comes from the `StoreSeed`.
export const createStoreFiles = (seed: FilesFakeSeed = {}): FilesFake => createFilesFake({ directories: { kb: [] }, ...seed });

export type Looked = { readonly sources: NewSources | undefined; readonly calls: ReadonlyArray<string>; readonly logger: LoggerFake };

// The time limit of a look that has all the time in the world.
const NEVER: Wait = async () => new Promise(() => undefined);

type Built = { readonly look: LookForNew; readonly calls: ReadonlyArray<string>; readonly logger: LoggerFake };

export const lookWith = (files: FilesFake, now: string, open: OpenSourcesSeed, store: StoreSeed = STORE, wait: Wait = NEVER): Built => {
  const [reader, logger] = [createOpenSourcesFake(open), createLoggerFake()];
  const look = createLookForNew({
    reader,
    files,
    clock: createClockFake(now),
    logger,
    wait,
    kbRoot: 'kb',
    listSyncedSources: async () => ok(store.sources ?? []),
    savedChannels: async () => (store.channels ?? []).map(item),
    savedDrives: async () => (store.drives ?? []).map(item),
  });
  return { look, calls: reader.calls, logger };
};

export const lookAt = async (files: FilesFake, now: string, open: OpenSourcesSeed, store?: StoreSeed, wait?: Wait): Promise<Looked> => {
  const { look, calls, logger } = lookWith(files, now, open, store, wait);
  const seen = await look.ask({ concurrency: 2 });
  const kept = seen === undefined ? undefined : await look.keep(seen);
  return { sources: kept ?? (await readNewSources({ files, logger: createLoggerFake(), kbRoot: 'kb' })), calls, logger };
};

export const day = (count: number, time = '08:00:00'): string => `2026-12-${String(count).padStart(2, '0')}T${time}.000Z`;

// The entries of the look on day 2, after a first look on day 1.
export const newOn = async (files: FilesFake, count: number, open: OpenSourcesSeed, store?: StoreSeed): Promise<ReadonlyArray<NewSource>> =>
  (await lookAt(files, day(count), open, store)).sources?.new ?? [];

export const afterFirst = async (open: OpenSourcesSeed = FIRST): Promise<FilesFake> => {
  const files = createStoreFiles();
  await lookAt(files, day(1), open);
  return files;
};

export const openWith = (more: OpenSourcesSeed): OpenSourcesSeed => ({ ...FIRST, ...more });
export const NEW_TEAM = openWith({
  teams: [item('t1'), item('t2'), item('t3')],
  groups: [item('t1'), item('t2'), item('g1'), item('t3')],
  siteUrls: { ...FIRST.siteUrls, t3: SITE_URL },
});
