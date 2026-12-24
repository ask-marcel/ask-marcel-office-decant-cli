import type { DriveState } from './site-state.ts';

// The files an older version copied without a part of their text, and that have it now, told one time.
export const mendedRemark = (count: number, source: string): string | undefined => {
  if (count === 0) return undefined;
  return count === 1
    ? `1 file of ${source}, copied before, lacked a part of its text. It was read again.`
    : `${count} files of ${source}, copied before, lacked a part of their text. They were read again.`;
};

// How many of the documents that lacked a part got a new note between two states of a library.
export const mendedBetween = (before: DriveState | undefined, after: DriveState | undefined): number => {
  const left = new Set(after?.lacking);
  return (before?.lacking ?? []).filter((id) => !left.has(id) && (after?.items[id]?.outputs.length ?? 0) > 0).length;
};

// True when the mails that a zip or a saved mail of a source carried were looked through one time. Absent from a
// state of an older version. Additive, so the version of a state stays.
export type CarriedMark = { readonly carriedMended?: boolean };

export const CARRIED_MENDED: CarriedMark = { carriedMended: true };

export const carriedMarkOf = (raw: Readonly<Record<string, unknown>>): CarriedMark => (raw['carriedMended'] === true ? CARRIED_MENDED : {});
