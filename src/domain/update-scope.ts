import type { Result } from './result.ts';
import { err, ok } from './result.ts';
import { SOURCE_KINDS, isSourceKind } from './sync-state.ts';
import type { SourceKind } from './sync-state.ts';

// The part of an update that `--only` and `--skip` leave: a caller that runs often can take the mail
// and the chats each time, and the sources that are read whole less often. A Loop workspace and a
// OneDrive are sites here, since that is how a run records them.
export type UpdateScope = { readonly only?: ReadonlyArray<SourceKind>; readonly skip?: ReadonlyArray<SourceKind> };

export type SourceKindsError = { readonly kind: 'bad-kinds' };

export const SOURCE_KINDS_SHAPE = `kinds from ${SOURCE_KINDS.join(', ')}, with commas`;

// Each name between the commas must be a kind; an empty name is a typing error, not nothing.
export const parseSourceKinds = (text: string): Result<ReadonlyArray<SourceKind>, SourceKindsError> => {
  const names = text.split(',');
  return names.every(isSourceKind) ? ok(names.filter(isSourceKind)) : err({ kind: 'bad-kinds' });
};

export const inScope = ({ only, skip }: UpdateScope, kind: SourceKind): boolean => (only === undefined || only.includes(kind)) && skip?.includes(kind) !== true;

// An update that left a kind out says nothing of that kind, so it is not a full update.
export const isPartial = ({ only, skip }: UpdateScope): boolean => only !== undefined || skip !== undefined;

// The people directory costs one call for each person in each run, and Graph gives no list of what
// changed. So it is taken only when a run names it: no plain update and no `all` takes it.
export const isByOrderOnly = (kind: SourceKind): boolean => kind === 'people';

// Whether an update takes a kind: in its scope, and named when it is one that must be. `ordered` holds
// the kinds that the command line names beside the scope.
export const isTakenByUpdate = (scope: UpdateScope, kind: SourceKind, ordered: ReadonlyArray<SourceKind> = []): boolean =>
  inScope(scope, kind) && (!isByOrderOnly(kind) || [...(scope.only ?? []), ...ordered].includes(kind));

// Why an update that names the people directory does not take it: its scope leaves the directory out, or
// the knowledge base holds none yet.
export type PeopleNotTaken = 'left-out' | 'none-yet';
