import { SETTINGS_FILE, parseKeptZone, parseSettings, serializeSettings, unknownKeptZone } from '../domain/sync-window.ts';
import { withPruneKeysOf } from '../domain/prune-settings.ts';
import { isSameZone } from '../domain/zone-names.ts';
import { renderUnknownZone } from '../presenter/render-zone.ts';
import type { Result } from '../domain/result.ts';
import { err, ok } from '../domain/result.ts';
import { rememberChatsZone } from '../use-cases/chats-zone.ts';
import type { Files } from '../use-cases/ports/files.ts';
import type { Logger } from '../use-cases/ports/logger.ts';
import type { StepError } from '../use-cases/ports/step-error.ts';
import type { Config, ConfigInput } from './config.ts';
import { readConfig } from './config.ts';
import { readSettings } from './old-names.ts';

// Read before the run is built, since every source is built counting its days in one zone. The
// folder comes first: the file sits in whichever knowledge base this run writes to.
export const readKeptConfig = async (input: ConfigInput, files: Files): Promise<Config> => {
  const kept = await readSettings(files, readConfig(input).kbRoot);
  const config = readConfig({ ...input, storedTimezone: kept.ok ? parseKeptZone(kept.value.text) : undefined });
  // A zone named for the run takes the place of the one in the settings, so there is nothing to warn of.
  const unknown = kept.ok && input.timezone === '' ? unknownKeptZone(kept.value.text) : undefined;
  if (!kept.ok || unknown === undefined) return config;
  const file = kept.value.path.slice(kept.value.path.lastIndexOf('/') + 1);
  return { ...config, zoneWarning: renderUnknownZone(file, unknown, config.timezone) };
};

// A knowledge base that keeps a reach keeps its zone beside it: written when none is kept yet, as in
// one made before the zone was kept, or when the run named another. One with no reach yet gets both
// at once, when its first run is told how far back to reach. A failure stops the run before it writes:
// settings that cannot be read hide the zone the notes are counted in, and so does a zone the chats could
// not keep.
export const keepZone = async (files: Files, logger: Logger, kbRoot: string, zone: string): Promise<Result<undefined, StepError>> => {
  const path = `${kbRoot}/${SETTINGS_FILE}`;
  const text = await files.readText(path);
  if (!text.ok) return text.error.kind === 'not-found' ? ok(undefined) : err({ step: 'readSince', cause: text.error.kind, message: text.error.message });
  const kept = parseKeptZone(text.value);
  if (kept !== undefined && isSameZone(kept, zone)) return ok(undefined);
  const remembered = kept === undefined ? ok(undefined) : await rememberChatsZone(files, kbRoot, kept);
  if (!remembered.ok) return remembered;
  const since = parseSettings(text.value);
  if (!since.ok) return ok(undefined);
  const written = await files.writeText(path, withPruneKeysOf(text.value, serializeSettings(since.value, zone)));
  if (!written.ok) logger.warn('zone.unkept', { cause: written.error.kind });
  return ok(undefined);
};
