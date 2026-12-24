import { extensionOf } from './conversion-plan.ts';
import { NO_TEXT_BESIDE_NOTE, NO_TEXT_NOTE } from './kb-document.ts';

export const EMPTY_FILE_NOTE = '_This file is empty._';

// The kinds that are nothing but their text, so one that gives none has nothing in it.
const ALL_TEXT: ReadonlySet<string | undefined> = new Set(['txt', 'md', 'csv', 'tsv', 'json', 'xml', 'yaml', 'yml', 'log']);

// The block about an Office file that the converter puts below its text. When it stands first, there was no text.
const ONLY_METADATA = /^\s*---\n\n## [A-Z]+ metadata\n/;

export type ReadFile = { readonly name: string; readonly size?: number; readonly isBeside?: boolean };

// The text for a note, or the sentence that is true when there is none: the file is empty, or nothing could be read from
// it, and where to open it.
export const readOrSaid = (text: string, { name, size, isBeside }: ReadFile): string => {
  if (text.trim().length > 0 && !ONLY_METADATA.test(text)) return text;
  const whereItIs = isBeside === true ? NO_TEXT_BESIDE_NOTE : NO_TEXT_NOTE;
  return `${size === 0 || ALL_TEXT.has(extensionOf(name)) ? EMPTY_FILE_NOTE : whereItIs}\n\n${text.trim()}`.trim();
};
