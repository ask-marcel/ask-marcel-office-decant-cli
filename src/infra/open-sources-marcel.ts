import { parseNotebook } from '../domain/onenote.ts';
import { parsePlan } from '../domain/planner.ts';
import type { Result } from '../domain/result.ts';
import { err, ok } from '../domain/result.ts';
import { siteUrlOfLibrary } from '../domain/shared-site.ts';
import { canonicalCursor } from '../domain/utilities/graph-cursor.ts';
import type { OpenItem, OpenPlan, OpenSourcesError, OpenSourcesReader } from '../use-cases/ports/open-sources-reader.ts';
import { toSite } from './drive-reader-marcel.ts';
import type { MarcelCall } from './drive-reader-marcel.ts';
import { groupsOf } from './group-reader-marcel.ts';
import { listOf, readString } from './mail-reader-marcel.ts';

const named = (raw: unknown, key: string): ReadonlyArray<OpenItem> => {
  const id = readString(raw, 'id');
  return id === undefined ? [] : [{ id, name: readString(raw, key) ?? id }];
};

const planIn = (raw: unknown): ReadonlyArray<OpenPlan> => {
  const plan = parsePlan(raw);
  return plan === undefined ? [] : [{ id: plan.id, name: plan.title, groupId: plan.groupId }];
};

const notebookIn = (raw: unknown): ReadonlyArray<OpenItem> => {
  const notebook = parseNotebook(raw, undefined);
  return notebook === undefined ? [] : [{ id: notebook.id, name: notebook.name }];
};

// The library has no command for the drive of one group alone, only a sweep over every group, team and site. Its command
// for the next page reads each address of Graph, and this one is what the sweep asks for each group.
const driveOf = (groupId: string): Record<string, string> => ({ url: `https://graph.microsoft.com/v1.0/groups/${encodeURIComponent(groupId)}/drive` });

const isTruncated = (raw: unknown): boolean => (raw as { readonly truncated?: unknown } | null)?.truncated === true;

const PART_OF_THE_SITES: OpenSourcesError = { kind: 'permanent', message: 'the site index did not come to its end' };

export const createOpenSourcesFromCall = (call: MarcelCall): OpenSourcesReader => {
  // Graph gives a listing in pages: 100 groups, for one. A source left out here would be new when an earlier page gets
  // shorter. The `seen` set ends a listing whose next link points at a page read before.
  const pagesOf = async <T>(name: string, params: Record<string, string>, itemsOf: (page: unknown) => ReadonlyArray<T>): Promise<Result<ReadonlyArray<T>, OpenSourcesError>> => {
    const found: T[] = [];
    const seen = new Set<string>();
    let next: { readonly name: string; readonly params: Record<string, string> } | undefined = { name, params };
    while (next !== undefined) {
      const page = await call(next.name, next.params);
      if (!page.ok) return page;
      found.push(...itemsOf(page.value));
      const link = canonicalCursor(readString(page.value, '@odata.nextLink'));
      next = link === undefined || seen.has(link) ? undefined : { name: 'next-page', params: { url: link } };
      if (link !== undefined) seen.add(link);
    }
    return ok(found);
  };

  const listed = async <T>(name: string, params: Record<string, string>, itemOf: (raw: unknown) => ReadonlyArray<T>): Promise<Result<ReadonlyArray<T>, OpenSourcesError>> =>
    pagesOf(name, params, (page) => listOf(page).flatMap((raw) => itemOf(raw)));

  return {
    teams: async () => listed('list-joined-teams', {}, (raw) => named(raw, 'displayName')),
    groups: async () => pagesOf('list-my-memberships', {}, (page) => groupsOf(page).map(({ id, name }) => ({ id, name }))),
    channels: async (teamId) => listed('list-team-channels', { teamId }, (raw) => named(raw, 'displayName')),
    plans: async (groupId) => (groupId === undefined ? listed('list-planner-plans', {}, planIn) : listed('list-group-planner-plans', { groupId }, planIn)),
    libraries: async (siteId) => listed('list-sharepoint-site-drives', { siteId }, (raw) => named(raw, 'name')),
    notebooks: async (siteId) =>
      siteId === undefined ? listed('list-onenote-notebooks', {}, notebookIn) : listed('list-sharepoint-site-onenote-notebooks', { siteId }, notebookIn),
    sites: async () => {
      const raw = await call('search-all-accessible-sites', { query: '*' });
      if (!raw.ok) return raw;
      return isTruncated(raw.value) ? err(PART_OF_THE_SITES) : ok(listOf(raw.value).flatMap(toSite));
    },
    // The address of a library is under the one of its site. Graph refuses for good a group with no files, and one whose
    // files the person cannot open.
    siteUrlOf: async (groupId) => {
      const drive = await call('next-page', driveOf(groupId));
      if (drive.ok) return ok(siteUrlOfLibrary(readString(drive.value, 'webUrl') ?? ''));
      return drive.error.kind === 'permanent' ? ok(undefined) : drive;
    },
  };
};
