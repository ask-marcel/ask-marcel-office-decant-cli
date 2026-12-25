// The files an older version copied without a part of their text, and that have it now, told one time.
export const mendedRemark = (count: number, source: string): string | undefined => {
  if (count === 0) return undefined;
  return count === 1
    ? `1 file of ${source}, copied before, lacked a part of its text or could not be read well. It was read again.`
    : `${count} files of ${source}, copied before, lacked a part of their text or could not be read well. They were read again.`;
};

// `carriedMended` is true when the mails that a zip or a saved mail of a source carried were looked through one time,
// and `cutAsked` when the files whose card lacks a part were asked for again. Absent from a state of an older version.
// Additive, so the version of a state stays.
export type CarriedMark = { readonly carriedMended?: boolean; readonly cutAsked?: boolean };

export const CARRIED_MENDED: CarriedMark = { carriedMended: true };

export const CUT_ASKED: CarriedMark = { cutAsked: true };

// A source that this version copies from its start has nothing that an older version left.
export const NOTHING_TO_MEND: CarriedMark = { ...CARRIED_MENDED, ...CUT_ASKED };

export const carriedMarkOf = (raw: Readonly<Record<string, unknown>>): CarriedMark => ({
  ...(raw['carriedMended'] === true ? CARRIED_MENDED : {}),
  ...(raw['cutAsked'] === true ? CUT_ASKED : {}),
});

// `copies` are the paths under the archive.
export const putAsideLine = (kbRoot: string, copies: ReadonlyArray<string>): string | undefined => {
  if (copies.length === 0) return undefined;
  const folders = [
    ...new Set(
      copies.map(
        (copy) =>
          `${copy
            .slice(kbRoot.length + 1)
            .split('/')
            .slice(0, 2)
            .join('/')}/`
      )
    ),
  ].join(', ');
  return copies.length === 1
    ? `1 note in which somebody had written was written again. A copy of it, as it was, is in ${folders}.`
    : `${copies.length} notes in which somebody had written were written again. A copy of each, as it was, is in ${folders}.`;
};
