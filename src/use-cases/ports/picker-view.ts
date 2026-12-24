import type { PickerRow, StandingRows } from '../../domain/picker.ts';
import type { RunSummary } from '../../domain/run-summary.ts';
import type { SitesLeftOut } from '../../domain/site-list-part.ts';
import type { SourceKind } from '../../domain/sync-state.ts';
import type { PeopleNotTaken } from '../../domain/update-scope.ts';

// The words a run shows the operator. The run decides what to show and when; how it reads is the
// presenter's, handed in through this port so the run never reaches for the presenter itself.
export type PickerView = {
  readonly sitePicker: (rows: ReadonlyArray<PickerRow>, standing: StandingRows) => string;
  readonly libraryPicker: (rows: ReadonlyArray<PickerRow>) => string;
  readonly channelPicker: (rows: ReadonlyArray<PickerRow>) => string;
  readonly summary: (name: string, summary: RunSummary, dryRun: boolean) => string;
  // How long one source took, for a caller to read by its start. No name for a source that failed.
  readonly sourceSeconds: (seconds: number, kind: SourceKind, name: string | undefined) => string;
  // Said until everything that was chosen is in the copy, with the names of what is missing.
  readonly notComplete: (names: ReadonlyArray<string>) => string;
  // Said under the picker when Microsoft refused one of its lists.
  readonly listsRefused: (kinds: ReadonlyArray<SourceKind>) => string;
  // Said when the search of Microsoft 365 named sites that it then did not find.
  readonly sitesNotFound: (count: number) => string;
  // Said with a new list of the sites: what it does not have, and no later run asks for.
  readonly sitesLeftOut: (left: SitesLeftOut) => string;
  readonly sourceFailed: (name: string, step: string, message: string) => string;
  // Said one time by an update that leaves out the people directory the knowledge base holds.
  readonly peopleByOrder: () => string;
  // Said by an update that names the people directory and cannot take it.
  readonly peopleNotTaken: (why: PeopleNotTaken) => string;
  readonly reportPointer: (left: { readonly skipped: number; readonly failed: number }, path: string) => string;
  readonly sinceQuestion: () => string;
  readonly sinceRefused: (answer: string) => string;
  readonly stillFresh: (minutesAgo: number, maxAgeMinutes: number) => string;
  // The line a caller reads to find the change file of the run.
  readonly changeFile: (path: string) => string;
  // The line a caller reads to find the problem file of the run.
  readonly problemFile: (path: string) => string;
};
