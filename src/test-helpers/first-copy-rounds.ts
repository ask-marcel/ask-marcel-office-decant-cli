import { parseChosen } from '../domain/chosen-sources.ts';
import type { RunSyncInput } from '../use-cases/run-sync.ts';
import type { DriveReaderError } from '../use-cases/ports/drive-reader.ts';
import { BUSY, CHOSEN, DENIED, DOCS, PLANS, SALES, SIGNED_OUT, SITE, liveFiles, run, update, worldOf } from './first-copy-world.ts';
import type { Ran, World } from './first-copy-world.ts';

// The promise of `.chosen-sources.json`, tried at random: nothing that a person chose gets lost. Each round
// chooses sources and updates the copy on several days, while Microsoft refuses at random and some runs are
// killed. After each run, what is not in the copy is in the file, and once Microsoft answers, all is there.

type Command = { readonly input: Partial<RunSyncInput>; readonly answers?: ReadonlyArray<string>; readonly chooses?: false };

const COMMANDS: Readonly<Record<string, Command>> = {
  'every site': { input: { every: ['site'] } },
  'every team': { input: { every: ['team'] } },
  'every group': { input: { every: ['group'] } },
  'every To Do list': { input: { every: ['todo'] } },
  'every notebook': { input: { every: ['notebook'] } },
  'the lists of every site': { input: { every: ['lists'] } },
  'every plan': { input: { every: ['plan'] } },
  mailbox: { input: { mailbox: true } },
  calendar: { input: { calendar: true } },
  chats: { input: { chats: true } },
  'one team': { input: { teamId: SALES.name } },
  'one group': { input: { groupId: 'north@example.com' } },
  'one To Do list': { input: { todoListId: 'Tasks' } },
  'one notebook': { input: { notebookId: 'Diary' } },
  'the lists of one site': { input: { listsSite: SITE.name } },
  'one plan': { input: { planId: 'Budget' } },
  'one library': { input: { siteUrl: SITE.webUrl, driveIds: [DOCS.id] } },
  'another library': { input: { siteUrl: SITE.webUrl, driveIds: [PLANS.id] } },
  'both libraries': { input: { siteUrl: SITE.webUrl, driveIds: [DOCS.id, PLANS.id] } },
  'a library beside a team': { input: { siteUrl: SITE.webUrl, driveIds: [PLANS.id], teamId: SALES.name } },
  'a library by its number': { input: { siteUrl: SITE.webUrl }, answers: ['1'] },
  'a number that is no library': { input: { siteUrl: SITE.webUrl }, answers: ['zz'], chooses: false },
  'a chat that nobody has beside a library': { input: { siteUrl: SITE.webUrl, driveIds: [DOCS.id], chat: 'Nobody' } },
  'a name with a typing error': { input: { teamId: 'Salse' }, chooses: false },
  everything: { input: {}, answers: ['all'] },
};

const LASTING: ReadonlyArray<DriveReaderError> = [BUSY, { kind: 'transient', message: 'HTTP 503' }, DENIED];

// Numbers that look random and are the same for the same seed.
type Dice = { readonly below: (limit: number) => number; readonly one: <T>(items: readonly [T, ...ReadonlyArray<T>]) => T; readonly chance: (percent: number) => boolean };

const diceOf = (seed: number): Dice => {
  let state = seed;
  const below = (limit: number): number => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return Math.floor((state / 2_147_483_648) * limit);
  };
  return { below, one: (items) => items[below(items.length)] ?? items[0], chance: (percent) => below(100) < percent };
};

// What each run writes again, and the people directory, which no later run asks for by itself.
const RUN_FILES = /\/_runs\/|_index\.md$|_sync-|_report|\/People\//;

const copied = (world: World): ReadonlyArray<string> =>
  [...world.files.written.keys()].filter((path) => (path.endsWith('.md') || path.endsWith('.sync-state.json')) && !RUN_FILES.test(path));

type Known = { readonly brings: ReadonlyMap<string, ReadonlyArray<string>>; readonly refusable: ReadonlyArray<string> };

// What each command brings when nothing is refused, and all that Microsoft is asked for on the way.
export const knownWorld = async (): Promise<Known> => {
  const brings = new Map<string, ReadonlyArray<string>>();
  const asked = new Set<string>();
  for (const [name, { input, answers, chooses }] of Object.entries(COMMANDS)) {
    const world = worldOf();
    await run(world, input, answers);
    if (chooses !== false) brings.set(name, copied(world));
    await update(world);
    world.asked.filter((key) => key !== 'sites').forEach((key) => asked.add(key));
  }
  return { brings, refusable: [...asked] };
};

// The world as one run sees it. A run that is killed at one of its writes ends there: that write and all after
// it do not happen, also not the ones that were under way beside it while the next run is at work.
type Life = { readonly world: World; readonly death: Promise<undefined>; readonly keptChoice: () => boolean };

const lifeOf = (world: World, writes: number | undefined): Life => {
  const { files } = world;
  const death = Promise.withResolvers<undefined>();
  let left = writes;
  let kept = false;
  const writeText: typeof files.writeText = async (path, text) => {
    if (left === 0) {
      death.resolve(undefined);
      return Promise.withResolvers<never>().promise;
    }
    if (left !== undefined) left -= 1;
    kept ||= path === CHOSEN;
    return files.writeText(path, text);
  };
  return { world: { ...world, files: { ...files, writeText } }, death: death.promise, keptChoice: () => kept };
};

const refuseAtRandom = (world: World, dice: Dice, refusable: ReadonlyArray<string>): void => {
  const percent = dice.one([10, 40, 80]);
  const signedOut = dice.chance(5);
  world.refused.clear();
  world.short = dice.chance(25) ? dice.one([BUSY, DENIED]) : undefined;
  for (const key of refusable) if (dice.chance(percent)) world.refused.set(key, signedOut ? SIGNED_OUT : (LASTING[dice.below(LASTING.length)] ?? BUSY));
};

const left = (world: World): number => {
  const file = parseChosen(world.files.written.get(CHOSEN) ?? '{"version":1,"sources":[],"asked":[]}');
  return file.ok ? file.value.sources.length + file.value.asked.length : -1;
};

const NAMES = Object.keys(COMMANDS);
const FIRST_DAY = 12;

type Step = { readonly name: string; readonly dry: boolean; readonly work: (world: World) => Promise<Ran> };

const stepOf = (dice: Dice): Step => {
  const dry = dice.chance(5);
  if (dice.chance(33)) {
    const scope = dice.one([undefined, undefined, { only: ['mailbox', 'team'] as const }, { skip: ['site'] as const }]);
    return { name: 'update', dry, work: async (world) => update(world, { dryRun: dry, ...(scope === undefined ? {} : { scope }) }) };
  }
  const name = NAMES[dice.below(NAMES.length)] ?? 'everything';
  const { input, answers } = COMMANDS[name] ?? { input: {} };
  return { name, dry, work: async (world) => run(world, { ...input, dryRun: dry }, answers) };
};

const lacking = (world: World, known: Known, wished: ReadonlySet<string>): ReadonlyArray<string> => {
  const there = new Set(copied(world));
  return [...new Set([...wished].flatMap((name) => known.brings.get(name) ?? []))].filter((path) => !there.has(path));
};

// Microsoft answers again. A question that nobody answered yet is answered, and the next update has nothing
// left to do.
const settle = async (world: World): Promise<Ran> => {
  world.refused.clear();
  world.short = undefined;
  world.day = '2026-10-31';
  await update(world);
  if ((world.files.written.get(CHOSEN) ?? '').includes('"open": true')) await run(world, { siteUrl: SITE.webUrl }, ['all']);
  return update(world);
};

type Tried = { readonly world: World; readonly wished: Set<string>; readonly log: string[] };

const refusesName = (ran: Ran): boolean => ran.message?.startsWith('no ') === true;

// What a run that is going to be killed would have answered, on a copy of the disk. A name that is on no list
// leaves the file just before the run says so.
const wouldRefuseName = async (world: World, work: Step['work']): Promise<boolean> => {
  const files = liveFiles();
  for (const [path, text] of world.files.written) files.written.set(path, text);
  for (const [path, bytes] of world.files.binary) files.binary.set(path, bytes);
  return refusesName(await work({ ...world, files, asked: [] }));
};

type Planned = { readonly writes: number | undefined; readonly nameless: boolean };

const plannedEnd = async (world: World, dice: Dice, work: Step['work']): Promise<Planned> => {
  const writes = dice.chance(15) ? dice.below(25) : undefined;
  return { writes, nameless: writes !== undefined && (await wouldRefuseName(world, work)) };
};

// One run of a round. Answers with what the run broke.
const tryOne = async ({ world, wished, log }: Tried, dice: Dice): Promise<string | undefined> => {
  const { name, dry, work } = stepOf(dice);
  const before = world.files.written.get(CHOSEN);
  const { writes, nameless } = await plannedEnd(world, dice, work);
  const life = lifeOf(world, writes);
  const ran = await Promise.race([work(life.world), life.death]);
  const came = ran === undefined ? 'killed' : `exit ${ran.exit} ${ran.message ?? ''}`;
  log.push(`${world.day} ${name}${dry ? ' (dry run)' : ''}: ${came}`);
  if (dry) return world.files.written.get(CHOSEN) === before ? undefined : 'a dry run changed the file';
  // A choice is one from the moment it is on the disk; a name that is on no list is refused at once.
  const kept = ran === undefined ? life.keptChoice() && !nameless : !refusesName(ran);
  if (kept) wished.add(name);
  return undefined;
};

const brokenAtEnd = async (world: World, known: Known, wished: ReadonlySet<string>): Promise<string | undefined> => {
  const last = await settle(world);
  const lack = lacking(world, known, wished);
  if (lack.length > 0) return `never came: ${lack.join(', ')}`;
  return last.exit === 0 && left(world) === 0 ? undefined : `exit ${last.exit} at the end, ${left(world)} left: ${last.shown.join(' / ')}`;
};

// One round, by its number. Answers with what went wrong, and what was done before.
export const brokenIn = async (round: number, known: Known): Promise<string | undefined> => {
  const dice = diceOf(round * 7919 + 17);
  const tried: Tried = { world: worldOf(liveFiles()), wished: new Set(), log: [] };
  const { world, wished, log } = tried;
  const broken = (what: string | undefined): string | undefined => (what === undefined ? undefined : `round ${round}: ${what}\n  ${log.join('\n  ')}`);
  let day = FIRST_DAY;
  const steps = 3 + dice.below(5);
  for (let step = 0; step < steps; step += 1) {
    refuseAtRandom(world, dice, known.refusable);
    world.day = `2026-10-${day}`;
    const what = await tryOne(tried, dice);
    if (what !== undefined) return broken(what);
    const lack = lacking(world, known, wished);
    if (lack.length > 0 && left(world) === 0) return broken(`lost without a word: ${lack.join(', ')}`);
    day += dice.below(2);
  }
  return broken(await brokenAtEnd(world, known, wished));
};
