// The text that a note had after a write of this version, by its hash. It stands for a promise: this tool wrote or read
// exactly this text, and each word of a person in it is in a copy too. So only a note with this text is written over with
// no look at it.
export type SafeText = { readonly note: string; readonly text: string };

// The mark of a note, with its files, that a one-time repair writes again and that still waits for one of them. It lists
// the texts that are safe; `true` knows none. A record that is lost or damaged costs a look, never the words.
export type Mark = true | ReadonlyArray<SafeText>;

export type Again = { readonly again?: Mark };

const safeTextOf = (raw: unknown): ReadonlyArray<SafeText> => {
  if (typeof raw !== 'object' || raw === null || !('note' in raw) || !('text' in raw)) return [];
  return typeof raw.note === 'string' && typeof raw.text === 'string' ? [{ note: raw.note, text: raw.text }] : [];
};

const markOf = (texts: ReadonlyArray<SafeText>): Mark => (texts.length === 0 ? true : texts);

export const againOf = ({ again }: Record<string, unknown>): Again => {
  if (again === undefined || again === null || again === false) return {};
  return { again: markOf(Array.isArray(again) ? again.flatMap(safeTextOf) : []) };
};

type Looked = { readonly isNamed: (path: string) => boolean; readonly safeText: (path: string) => string | undefined };

// The mark after a write of a note with its files that waits for one of them, when a repair names one.
export const markAfter = (paths: ReadonlyArray<string>, repairs: Looked | undefined): Again => {
  if (repairs === undefined || !paths.some(repairs.isNamed)) return {};
  const safe = [...new Set(paths)].flatMap((note) => {
    const text = repairs.safeText(note);
    return text === undefined ? [] : [{ note, text }];
  });
  return { again: markOf(safe) };
};

export const safeTextsIn = (marked: ReadonlyArray<Again>): ReadonlyArray<SafeText> => marked.flatMap(({ again }) => (again === undefined || again === true ? [] : again));
