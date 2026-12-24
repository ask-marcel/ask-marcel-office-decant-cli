import { ASKED_SOURCES } from './ask-again-sources.ts';
import { createFilesFake } from './files-fake.ts';
import type { FilesFake } from './files-fake.ts';

// The state as a source that changed since would find it: each version is another one, no cursor is set.
const withOlderVersions = (state: string): string =>
  state
    .replaceAll(/"(cTag|modified|lastModified|lastMessageAt|hash)": "[^"]*"/g, '"$1": "2026-09-01T00:00:00Z"')
    .replaceAll(/"ids": \{[^}]*\}/g, '"ids": {}')
    .replaceAll('"deltaLink": "cursor"', '"deltaLink": ""');

export type Stopped = { readonly files: FilesFake; readonly path: string; readonly copy: string };

// The note of a source landed on 10 September. Now its place is empty and a copy is under the archive on
// `day`: a run that was stopped after the last save moved it on a later day, or else a person deleted the
// note, and the copy is an old version of it or another document of that name.
export const stoppedOn = async (source: string, note: string, day: string): Promise<Stopped> => {
  const first = createFilesFake();
  await ASKED_SOURCES.find(({ name }) => name === source)?.run({ files: first, now: '2026-09-10T06:00:00Z', refused: false, first: true });
  const path = [...first.written.keys()].find((held) => held.endsWith(`/${note}`)) ?? '';
  const copy = path.replace('kb/', `kb/_archive/${day}/`);
  const texts = Object.fromEntries(
    [...first.written].filter(([held]) => held !== path).map(([held, text]) => [held, held.endsWith('.sync-state.json') ? withOlderVersions(text) : text])
  );
  return { files: createFilesFake({ texts: { ...texts, [copy]: 'the version before' }, directories: { 'kb/_archive': [day] } }), path, copy };
};
