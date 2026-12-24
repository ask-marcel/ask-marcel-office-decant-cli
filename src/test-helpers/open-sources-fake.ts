import type { Result } from '../domain/result.ts';
import { err, ok } from '../domain/result.ts';
import type { OpenItem, OpenPlan, OpenSite, OpenSourcesError, OpenSourcesReader } from '../use-cases/ports/open-sources-reader.ts';

export type OpenSourcesSeed = {
  readonly teams?: ReadonlyArray<OpenItem>;
  readonly groups?: ReadonlyArray<OpenItem>;
  readonly channels?: Readonly<Record<string, ReadonlyArray<OpenItem>>>;
  // By the id of the group; the plans shared with the person are under `own`, as the notebooks of the person are.
  readonly plans?: Readonly<Record<string, ReadonlyArray<OpenPlan>>>;
  readonly libraries?: Readonly<Record<string, ReadonlyArray<OpenItem>>>;
  readonly notebooks?: Readonly<Record<string, ReadonlyArray<OpenItem>>>;
  // The sites of the search index, and the address of the site of each group by the id of the group.
  readonly sites?: ReadonlyArray<OpenSite>;
  readonly siteUrls?: Readonly<Record<string, string>>;
  // The calls that fail, that Graph refuses, and that never end, as `calls` names them.
  readonly failing?: ReadonlyArray<string>;
  readonly refused?: ReadonlyArray<string>;
  readonly hanging?: ReadonlyArray<string>;
};

export type OpenSourcesFake = OpenSourcesReader & { readonly calls: Array<string> };

export const createOpenSourcesFake = (seed: OpenSourcesSeed = {}): OpenSourcesFake => {
  const calls: string[] = [];
  const answer = async <T>(call: string, value: T): Promise<Result<T, OpenSourcesError>> => {
    calls.push(call);
    if (seed.hanging?.includes(call) === true) return new Promise(() => undefined);
    if (seed.refused?.includes(call) === true) return err({ kind: 'permanent', status: 403, message: `${call} is refused` });
    return seed.failing?.includes(call) === true ? err({ kind: 'transient', message: `${call} did not answer` }) : ok(value);
  };
  return {
    calls,
    teams: async () => answer('teams', seed.teams ?? []),
    groups: async () => answer('groups', seed.groups ?? []),
    channels: async (teamId) => answer(`channels:${teamId}`, seed.channels?.[teamId] ?? []),
    plans: async (groupId = 'own') => answer(`plans:${groupId}`, seed.plans?.[groupId] ?? []),
    libraries: async (siteId) => answer(`libraries:${siteId}`, seed.libraries?.[siteId] ?? []),
    notebooks: async (siteId = 'own') => answer(`notebooks:${siteId}`, seed.notebooks?.[siteId] ?? []),
    sites: async () => answer('sites', seed.sites ?? []),
    siteUrlOf: async (groupId) => answer(`address:${groupId}`, seed.siteUrls?.[groupId]),
  };
};
