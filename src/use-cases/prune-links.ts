import { rootHeld } from './prune-mailbox.ts';
import { parseChatsState } from '../domain/chat-state.ts';
import { parseGroupState } from '../domain/group-state.ts';
import { relativeTo } from '../domain/index-page.ts';
import { parseMailboxState } from '../domain/mail-state.ts';
import type { ThreadRecord } from '../domain/mail-state.ts';
import { linksOf } from '../domain/prune-library.ts';
import type { LinkHolder, LinkHolders } from '../domain/prune-library.ts';
import type { Result } from '../domain/result.ts';
import { parseJson } from '../domain/utilities/parse-json.ts';
import type { SourcePruneDeps } from './prune-mailbox.ts';
import type { TaskPruneDeps } from './prune-tasks.ts';
import { CHATS_STATE_FILE, chatsRoot } from './sync-chats.ts';
import { GROUP_STATE_FILE } from './sync-group.ts';
import { MAIL_STATE_FILE } from './sync-mailbox.ts';

// A state that keeps links, as a prune reads it: `{}` when the source was never synced, and undefined
// when its file is there and does not read.
const readLinks = async <S>(deps: SourcePruneDeps, path: string, parse: (raw: unknown) => Result<S, unknown>): Promise<{ readonly state?: S } | undefined> => {
  const text = await deps.files.readText(path);
  if (!text.ok) return text.error.kind === 'not-found' ? {} : undefined;
  const raw = parseJson(text.value);
  const state = raw.ok ? parse(raw.value) : raw;
  return state.ok ? { state: state.value } : undefined;
};

const threadHolders = (kbRoot: string, root: string, threads: Readonly<Record<string, ThreadRecord>> = {}): ReadonlyArray<LinkHolder> =>
  Object.values(threads).map((record) => ({ note: relativeTo(kbRoot, `${root}/${record.file}`), links: record.links }));

// The units that link to library files: the threads of the mailbox and of each group inbox, and the
// days of the chats, less those this run deletes (`gone`, their notes). One of their states that does
// not read leaves the links not known.
export const linkHolders = async (deps: TaskPruneDeps, gone: ReadonlySet<string>): Promise<LinkHolders | undefined> => {
  const mailRoot = `${deps.kbRoot}/Mailbox`;
  const mailbox = await readLinks(deps, `${mailRoot}/${MAIL_STATE_FILE}`, parseMailboxState);
  const chats = await readLinks(deps, `${chatsRoot(deps.kbRoot)}/${CHATS_STATE_FILE}`, parseChatsState);
  // A group inbox whose record is refused or damaged is not in the list, and nobody knows what its threads link to.
  let isUnread = false;
  const listed = await deps.sources(({ kind }) => {
    if (kind === 'group') isUnread = true;
  });
  if (!listed.ok || isUnread) return undefined;
  const groups = await Promise.all(
    listed.value
      .filter((source) => source.kind === 'group')
      .map(async (source) => {
        const root = await rootHeld(deps, source, 'group');
        return { root, read: await readLinks(deps, `${root}/${GROUP_STATE_FILE}`, parseGroupState) };
      })
  );
  if (mailbox === undefined || chats === undefined || groups.some((group) => group.read === undefined)) return undefined;
  const days = Object.values(chats.state?.chats ?? {}).flatMap((chat) => Object.values(chat.days).map((day) => ({ note: relativeTo(deps.kbRoot, day.file), links: day.links })));
  const threads = groups.flatMap((group) => threadHolders(deps.kbRoot, group.root, group.read?.state?.threads));
  return linksOf([...threadHolders(deps.kbRoot, mailRoot, mailbox.state?.threads), ...threads, ...days], gone);
};
