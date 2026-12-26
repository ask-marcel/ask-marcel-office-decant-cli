import { reasonsIn, reasonsSaid } from '../domain/card-head.ts';
import { peekAt } from './peek-at.ts';
import type { Files } from './ports/files.ts';
import { REPORT_FILE_NAME } from './sync-site.ts';

// Why version 0.3.0 left files out, by the notes that a repair writes again and the report beside the state of the source.
// It reads the disk and makes no call.
export const knownReasons = async (files: Pick<Files, 'readText'>, root: string, paths: ReadonlyArray<string>): Promise<ReadonlyArray<string>> => {
  const said = new Set<string>();
  for (const path of paths.filter((one) => one.endsWith('.md'))) {
    const text = await peekAt(files, path);
    if (text.ok) for (const reason of reasonsSaid(text.value)) said.add(reason);
  }
  if (said.size === 0) return [];
  const report = await files.readText(`${root}/${REPORT_FILE_NAME}`);
  return report.ok ? reasonsIn(said, report.value) : [];
};
