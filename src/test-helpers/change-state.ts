import { withCursorFiles } from '../use-cases/cursor-files.ts';
import type { FilesFake } from './files-fake.ts';

// Changes the state of a source as a run saves it, with the cursor beside it that belongs to it. A state changed by hand no
// longer fits its cursor, and then the next run reads the source from the start.
export const changeState = async (files: FilesFake, path: string, change: (state: string) => string): Promise<void> => {
  const kept = withCursorFiles(files);
  const state = await kept.readText(path);
  if (!state.ok) throw new Error(`no state: ${path}`);
  await kept.writeText(path, change(state.value));
};
