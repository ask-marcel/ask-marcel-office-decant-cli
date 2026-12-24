import type { DriveState } from './site-state.ts';

// The files an older version copied without a part of their text, and that have it now, told one time.
export const mendedRemark = (count: number, source: string): string | undefined => {
  if (count === 0) return undefined;
  return count === 1
    ? `1 file of ${source}, copied before, lacked a part of its text or could not be read well. It was read again.`
    : `${count} files of ${source}, copied before, lacked a part of their text or could not be read well. They were read again.`;
};

// What the documents that lacked a part wrote between two states of a library, one list for each that is done.
export const rewrittenBetween = (before: DriveState | undefined, after: DriveState | undefined): ReadonlyArray<ReadonlyArray<string>> => {
  const left = new Set(after?.lacking);
  return (before?.lacking ?? []).filter((id) => !left.has(id)).map((id) => after?.items[id]?.outputs ?? []);
};

// True when the mails that a zip or a saved mail of a source carried were looked through one time. Absent from a
// state of an older version. Additive, so the version of a state stays.
export type CarriedMark = { readonly carriedMended?: boolean };

export const CARRIED_MENDED: CarriedMark = { carriedMended: true };

export const carriedMarkOf = (raw: Readonly<Record<string, unknown>>): CarriedMark => (raw['carriedMended'] === true ? CARRIED_MENDED : {});
