import type { WellKnownFolders } from './well-known-folders.ts';

// What a mail folder is for whoever reads the message index: the trash, the junk, or a folder inside one
// of them. Told by the ids, since the names that Outlook shows change with the language of the mailbox.
export type FolderRole = 'deleted' | 'junk';

export type FolderRoles = Readonly<Record<string, FolderRole>>;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

const isRole = (value: unknown): value is FolderRole => value === 'deleted' || value === 'junk';

// The folders with a role, by id. `parents` gives the folder that each nested folder sits in, a parent
// before its own children, as the walk of the folders finds them.
export const folderRoles = (known: WellKnownFolders | undefined, parents: Readonly<Record<string, string>>): FolderRoles => {
  const roles = new Map<string, FolderRole>();
  if (known?.deletedItems !== undefined) roles.set(known.deletedItems, 'deleted');
  if (known?.junkEmail !== undefined) roles.set(known.junkEmail, 'junk');
  for (const [folder, parent] of Object.entries(parents)) {
    const role = roles.get(parent);
    if (role !== undefined) roles.set(folder, role);
  }
  return Object.fromEntries(roles);
};

// The field of the message index. Empty says that the folder has no role; no field says that nobody
// looked yet.
export const roleOf = (roles: FolderRoles | undefined, folderId: string): { readonly folder_role?: FolderRole | '' } =>
  roles === undefined ? {} : { folder_role: roles[folderId] ?? '' };

// Absent from a state from before the roles were kept.
export const parseFolderRoles = (raw: unknown): { readonly folderRoles?: FolderRoles } =>
  isRecord(raw) ? { folderRoles: Object.fromEntries(Object.entries(raw).filter((entry): entry is [string, FolderRole] => isRole(entry[1]))) } : {};
