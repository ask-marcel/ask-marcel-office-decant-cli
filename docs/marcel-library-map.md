# Using `@ask-marcel/office-read` as a library

`@ask-marcel/office-read` 1.2.0 is the library of `ask-marcel-office-cli` 3.2. The tarball in
`vendor/` is the build of 26 December 2026, from pull request 142 of that repo, the first change after the tag `v3.2.0`: the
same calls and results, with far less memory for a large file. The call shape below is for 1.2.0. The notes under it
were verified against the v2.3.0 sources, and the Graph calls of 1.2.0 that this tool uses are the same, except that the owners of a site are read on every page. This is what
the `MarcelPort` adapter in `src/infra/` must handle; the CLI binary is not used anywhere in this
repo.

## Call shape

```ts
import { commands, createReadClient } from '@ask-marcel/office-read';

// The token comes from the `ASKMARCEL_TOKEN_<TIER>` variables, else from the token helper of
// the program `ask-marcel-office-auth` of `ask-marcel-office-cli` (`ask-marcel-office-auth login`).
const graph = createReadClient();
const command = commands['get-drive-delta'];
const result = await command.execute(graph, { driveId, itemId, top: '1000' });
```

Four things bite here:

**Params are `Record<string, string>`, flat.** Booleans are the strings `'true'` / `'false'`,
numbers are numeric strings. The keys are the canonical camelCase option keys, never the CLI's
kebab flags: `get-drive-delta` takes `itemId`, not `folderId`. As of v2.3.0 the flag-alias system
is gone (77 aliases, 4 deprecated command names removed) and every command refuses a key it does
not declare, returning a `validation_error` with code `unknown_parameter` that names the supported
flags; earlier versions silently stripped unknown keys on the library surface and returned data
that looked like it had obeyed. So a param typo now fails the call, which the adapter maps to a
permanent (non-retried) error. This is why the call sites use one canonical spelling each.

**Every ok-value is typed `unknown`.** The registry erases per-command types. Narrowing from
`unknown` to a typed record is our job, and it belongs in `src/domain/` where it is pure and
fully covered, not in the adapter.

**Pagination cursors come back raw.** `execute` returns Graph's body, so the cursors are
`value['@odata.nextLink']` and `value['@odata.deltaLink']`; the hoisting to a top-level
`nextLink` / `deltaLink` is done by the CLI's presenter, which the library does not export.
Feeding a cursor back to `next-page` needs the same canonicalization the presenter applies:
replace `%24` with `$`, and leave every other percent-escape alone.

**Writing bytes to disk is composition-only.** `--output-path` lives in a module the package does
not export, so a download hands back `base64` (or `text`) in the result and we write it ourselves.
The 1M-character inline guard is part of that same unexported module, so it does not apply to us.

## A command can throw as well as fail

`execute` is typed as returning a `Result`, but it can still raise: the package decodes base64 with
`atob`, which throws `InvalidCharacterError: The string contains invalid characters` on a malformed
payload. Seen live on a mail attachment, where it ended an entire mailbox run. The adapter therefore
wraps every call in a `try`/`catch` and reports a throw as a permanent error for that one item.

## Errors

```ts
type GraphError =
  | { type: 'api_error'; status: number; message: string; code?: string; retryAfterSeconds?: number }
  | { type: 'auth_failed'; message: string; code?: string }
  | { type: 'network_error'; message: string; code?: string }
  | { type: 'validation_error'; message: string; code?: string };
```

Only `api_error` carries `status`. Retry policy for this repo: retry `network_error` and
`api_error` with status 429 or >= 500, honouring `retryAfterSeconds` when present (it can be `0`,
so test for `undefined` rather than falsiness). Never retry `validation_error` or a 4xx, and treat
`auth_failed` as a run-ending condition after one login attempt.

Some `api_error`s are synthesized client-side with an invented status (400 when a folder is passed
where a file was expected, 404 for a missing local file, 500 for an unexpected envelope), so
`status` is not always an HTTP status.

## A success that is not whole

Since 1.2.0, an answer that lacks a part names it in `missing`: `{ part, reason, name?, count?, read?, error? }`.
When nothing is missing, the field is not there. This repo reads it for the pictures of a notebook page and for the
owners and members of a site. For the other gaps it reads what 1.0.0 already gave: the `note` of a channel post and
of a web page over 1 MB (flattened to plain text), the `error` of a link, `truncated` and `partialErrors`.

A Word, PowerPoint or Excel file with a password fails with a message that says `password`, which `translate` turns
into `protected`. `src/infra/library-words.test.ts` runs the real commands and holds these words and fields, so a new
version of the library that changes one fails there.

## Mail delta and page size (truncation fixed in v2.3.0)

History, verified against a live 67-message Inbox on 2026-07-23 under v2.2.0: calling
`list-mail-folder-messages-delta` with `top: 2` returned **2 messages and a `deltaLink`** (not a
`nextLink`), and following that cursor returned zero. The other 65 messages were unreachable, with
the sync believing itself complete. Under v2.2.0 the same call without `top` paged correctly, ten
messages at a time, with a `nextLink` until the last page.

**v2.3.0 fixed the truncation**: `top` on a mail delta is now sent as a `Prefer: odata.maxpagesize`
header, which pages normally instead of reading a satisfied `$top` as "sync complete". So the sweep
now sends `top: 100` (drive delta uses `top: 1000`), cutting round trips on a large folder while
keeping each response small; paging continues through `nextLink` if Graph caps the page lower. The
pre-2.3.0 history stays here because it was a silent data-loss trap worth remembering. Note `skip`
and `orderby` are no longer accepted on the mail delta, and `filter`/`orderby` are gone from the two
drive deltas.

The cost of this is real: ten messages per request means a mailbox with a 6000-message archive
needs some 600 sequential requests on its first run. Later runs read only what changed.

## Timeouts: already handled

The Graph client sets its own `AbortSignal.timeout` on every request: 60s for JSON calls, 5min for
binary transfers. There is no knob and no way to pass a signal in. This satisfies rule 29 through
the dependency, so the adapter adds no deadline of its own; it only adds the retry policy above.

## Authentication

`createReadClient()` does no IO. On the first Graph call, it gets the token from the
`ASKMARCEL_TOKEN_<TIER>` variables, else from the token helper of the program
`ask-marcel-office-auth`, which the package `ask-marcel-office-cli` installs. The
library finds the helper through `ASKMARCEL_TOKEN_COMMAND`, then `~/.ask-marcel/token-helper.json`,
then `ask-marcel-office-auth` on `PATH`. Thus `ask-marcel-office-sync` needs no dependency on the auth package.

`createReadClient({ interactive })` and `createWriteClient({ interactive })` say if a person is at
the computer. When the option is not given, the library uses `process.stdin.isTTY`. ask-marcel-office-sync gives
`interactive: true` only for a sync that can ask questions (`asksAPerson` in
`src/composition/options.ts`): `update`, `get` and a run with `--yes` give `false`. An interactive helper can open a browser to
sign in. With `interactive: false`, the helper opens no browser and stops after 90 seconds at most,
and a lapsed sign-in fails with `auth_failed` and a `code` (`not_authenticated` when there is no
sign-in). For the codes `not_authenticated` and `secondary_token_unavailable`, `translate` in
`src/infra/drive-reader-marcel.ts` adds "Run `ask-marcel-office-auth login` to sign in." The
library fills the bin names in its own messages.

## The PDF renders of office-write

`convert-mail-attachment-to-pdf` and `convert-group-post-attachment-to-pdf` are in
`@ask-marcel/office-write` since 3.0. `src/composition/pdf-renders.ts` adds these two commands to the
registry, bound to `createWriteClient()`. Their effect is `transient-upload`, and the write gate
always lets such a command run, so ask-marcel-office-sync needs no write switch.

## Teams chats

The chats come from the Teams substrate, not from Graph. The three chat commands use the
`chatsvcagg` and `ic3` tokens that `ask-marcel-office-auth login` gets with the Graph token. When
one of these tokens is not available, the library gives `auth_failed` with the code
`secondary_token_unavailable`. `translate` adds the sign-in hint, and
`src/infra/chat-reader-marcel.ts` changes the error to `permanent`, so that only the chats fail.

## Command reference (the surface this repo uses)

Params are listed with their canonical keys; `?` marks optional.

| Command | Params | Ok-value |
|---|---|---|
| `search-all-accessible-sites` | `query?`, `countFiles?` | `{ value: site[], count, truncated?, ...counters }` |
| `search-all-files` | `query`, `top?` (1 to 5000, default 100) | `{ value: driveItem[], count, truncated?: true, note? }`. ask-marcel-office-sync gives `top: '5000'` to the `filetype:pod` search (Loop workspaces) and to the search by name. When the index has more files than the answer, `truncated` is `true`: ask-marcel-office-sync uses the files found and writes a warn line (`workspaces.truncated` or `files.truncated`, with the count found) |
| `get-sharepoint-site-by-path` | `hostname`, `path` | one `site` |
| `list-sharepoint-site-drives` | `siteId`, OData minus `skip` | `{ value: drive[] }` |
| `get-drive-root-item` | `driveId`, `select?`, `expand?` | one `driveItem` |
| `get-drive-delta` | `driveId`, `itemId`, `top?`, `select?`, `expand?` (no `filter`, `orderby`, `skip`) | `{ value: driveItem[], '@odata.nextLink'?, '@odata.deltaLink'? }` |
| `list-folder-files` | `driveId`, `itemId`, `tenantId?`, OData minus `skip` | `{ value: driveItem[] }` |
| `next-page` | `url` (absolute, `https://graph.microsoft.com/v1.0/...`) | the originating shape |
| `download-drive-item-content` | `driveId`, `itemId`, `tenantId?` | `{ contentType, size, text }` when the bytes are valid UTF-8, else `{ contentType, size, base64 }` |
| `download-drive-item-as-pdf` | `driveId`, `itemId`, `tenantId?` | `{ contentType: 'application/pdf', size, base64 }`; a plain-text source short-circuits to `{ ..., text, passthrough: true, note }` |
| `download-drive-item-as-markdown` | `driveId`, `itemId`, `tenantId?`, `includeMetadata?`, `inlineImages?`, `keepQuoted?`, `maxCells?` | `{ contentType: 'text/markdown' \| 'text/plain', size, text }` |
| `convert-local-file-to-markdown` | `path`, `includeMetadata?`, `inlineImages?`, `keepQuoted?`, `includeImages?`, `maxCells?` | single file: `{ contentType, size, text }`; zip: `{ count, files: [{ path, contentType, size, text } \| { path, note }] }` |
| `get-current-user` | `select?`, `expand?`, strict schema | one `user`. ask-marcel-office-sync asks for `mail` and `userPrincipalName`, the addresses that the mailbox sends from. |
| `list-mail-folders` | OData only, strict schema | `{ value: mailFolder[] }`; **no `wellKnownName` in v1.0**, so Junk/Deleted/Drafts/Outbox can only be matched by localised `displayName` |
| `list-mail-child-folders` | `mailFolderId`, OData | `{ value: mailFolder[] }` |
| `list-mail-folder-messages-delta` | `mailFolderId`, `top?`, `select?`, `filter?`, `expand?` (no `skip`, `orderby`) | `{ value: message[], '@odata.nextLink'?, '@odata.deltaLink'? }` |
| `list-conversation-messages` | `conversationId`, `top?`, `skip?`, `select?`, `expand?` (no `filter`, no `orderby`) | `{ value: message[] }`, unordered |
| `convert-mail-to-markdown` | `messageId`, `inlineImages?`, `keepQuoted?` | `{ contentType: 'text/markdown', size, text, note? }` |
| `list-mail-attachments` | `messageId`, OData | `{ value: attachment[] }`; omitting `select` injects `id,name,contentType,size,isInline` |
| `get-mail-attachment` | `messageId`, `attachmentId`, `select?`, `expand?` | the Graph attachment, plus a `base64` mirror of `contentBytes` for file attachments (both fields carry the same bytes) |
| `convert-mail-attachment-to-markdown` | `messageId`, `attachmentId`, `includeMetadata?`, `keepQuoted?` | `{ contentType, size, text }` |
| `convert-mail-attachment-to-pdf` | `messageId`, `attachmentId` | `{ contentType, size, base64 }`, with a `passthrough: true` + `note` branch that still uses `base64` |
| `extract-sharepoint-links-in-mail` | `messageId` | `{ messageId, subject?, links: [{ url, driveId, itemId, name, webUrl } \| { url, error }], truncated, skippedCount }`, capped at 25 URLs |

`convert-local-file-to-markdown` is the one command called as
`command.executeLocal(reader, params)`; its `execute` is a deliberate 400 stub. The reader is
`createLocalFileReader()` of the library: it can only read the bytes of a file.

`size` on every converted result is a UTF-8 byte count, not a character count.

## Ports we reuse, and one we cannot

`FileSystem` (`createBunFileSystem()`) is reused for writes: `writeText` and `writeBytes` create
parent directories on their own. It has no directory listing and no rename, so this repo keeps its
own `Files` port for those.

`ProcessRunner` (`createBunProcessRunner()`) is **not** usable here. Its only method is
`runInherit`, whose stdio is always inherited by the parent process, so there is no way to capture
a subprocess's stdout, so this repo needs its own process port when it must capture output.
