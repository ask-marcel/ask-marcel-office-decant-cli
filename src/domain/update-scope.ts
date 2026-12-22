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
