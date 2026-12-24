import type { Result } from '../../domain/result.ts';
import type { DriveReaderError } from './drive-reader.ts';

export type OpenSourcesError = DriveReaderError;

export type OpenItem = { readonly id: string; readonly name: string };

export type OpenPlan = OpenItem & { readonly groupId: string };

export type OpenSite = OpenItem & { readonly webUrl: string };

type Listed<T> = Promise<Result<ReadonlyArray<T>, OpenSourcesError>>;

// What the signed-in person can open, as names alone, each listing read to its end. It is apart from the readers of the
// sources: those give a picker what they have when one group or one site refuses, and a look must know which one refused.
export type OpenSourcesReader = {
  readonly teams: () => Listed<OpenItem>;
  // The Microsoft 365 groups the person is a member of. Each team is one of them, under the same id.
  readonly groups: () => Listed<OpenItem>;
  readonly channels: (teamId: string) => Listed<OpenItem>;
  // The plans of one group, or the plans shared with the person.
  readonly plans: (groupId?: string) => Listed<OpenPlan>;
  readonly libraries: (siteId: string) => Listed<OpenItem>;
  // The notebooks of one site, or the person's own.
  readonly notebooks: (siteId?: string) => Listed<OpenItem>;
  // Each site of the search index, as the picker has them. An index that is read in part is an error.
  readonly sites: () => Listed<OpenSite>;
  // The address of the site with the files of one group, or nothing when the person can open none.
  readonly siteUrlOf: (groupId: string) => Promise<Result<string | undefined, OpenSourcesError>>;
};
