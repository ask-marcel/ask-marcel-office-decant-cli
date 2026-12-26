import { RUNS_FOLDER } from '../domain/change-row.ts';
import { cardsWithoutFile, cutList, givenUpRows, lostOnCard } from '../domain/lost-files.ts';
import type { LostFile } from '../domain/lost-files.ts';
import type { ThreadRecord } from '../domain/mail-state.ts';
import { PROBLEM_FILE } from '../domain/problem-row.ts';
import { peekAt } from './peek-at.ts';
import type { Files } from './ports/files.ts';

export type FindLostFilesDeps = { readonly files: Pick<Files, 'readText' | 'listDirectoryNames'>; readonly kbRoot: string };

// The first file that each note lost, as the problem files on the disk name it.
const inProblemFiles = async (deps: FindLostFilesDeps): Promise<ReadonlyMap<string, LostFile>> => {
  const root = `${deps.kbRoot}/${RUNS_FOLDER}`;
  const runs = await deps.files.listDirectoryNames(root);
  const found = new Map<string, LostFile>();
  for (const run of runs.ok ? runs.value : []) {
    const text = await deps.files.readText(`${root}/${run}/${PROBLEM_FILE}`);
    for (const { place, name, reason } of text.ok ? givenUpRows(text.value) : []) if (!found.has(place)) found.set(place, { name, reason });
  }
  return found;
};

const onCards = async (deps: FindLostFilesDeps, thread: ThreadRecord): Promise<LostFile | undefined> => {
  for (const path of cardsWithoutFile(thread)) {
    const card = await peekAt(deps.files, path);
    const lost = card.ok ? lostOnCard(card.value) : undefined;
    if (lost !== undefined) return lost;
  }
  return undefined;
};

// The note is read only when the thread shows a picture and has too few files without it.
const inCutList = async (deps: FindLostFilesDeps, root: string, thread: ThreadRecord): Promise<LostFile | undefined> => {
  const cut = cutList(thread);
  if (cut !== undefined || thread.inlineImages.length === 0) return cut;
  const note = await peekAt(deps.files, `${root}/${thread.file}`);
  return note.ok ? cutList(thread, note.value) : undefined;
};

// The threads of a mailbox or a group that version 0.3.0 left without a file, or can have, each with
// the first one. `root` is the folder of the source. It reads the disk and makes no call.
export const findLostFiles = async (deps: FindLostFilesDeps, root: string, threads: Readonly<Record<string, ThreadRecord>>): Promise<ReadonlyMap<string, LostFile>> => {
  const named = await inProblemFiles(deps);
  const lost = new Map<string, LostFile>();
  for (const [threadId, thread] of Object.entries(threads)) {
    const file = (await onCards(deps, thread)) ?? named.get(thread.file) ?? (await inCutList(deps, root, thread));
    if (file !== undefined) lost.set(threadId, file);
  }
  return lost;
};
