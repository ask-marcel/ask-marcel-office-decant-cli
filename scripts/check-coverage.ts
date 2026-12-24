#!/usr/bin/env bun
/*
 * Per-tier coverage gate for atelier Clean Architecture.
 *
 * Runs `bun test --coverage`, parses the text report, and enforces a
 * different threshold for each source tier (domain, use-cases, infra,
 * composition, presenter). Exits non-zero on any violation.
 *
 * Exit codes:
 *   0  every non-skipped file meets its tier's threshold
 *   1  at least one file is below gate, or `bun test` failed
 *
 * Tune per-project by editing COVERAGE_RULES and SKIPPED below.
 *
 * IMPORTANT: bunfig.toml MUST NOT set a global `coverageThreshold` when
 * this script owns enforcement. The global threshold would make
 * `bun test --coverage` exit non-zero before the script can parse,
 * and the per-file violation breakdown never prints. See
 * skills/atelier/references/workflow.md.
 */

type Tier = {
  readonly name: string;
  readonly prefix: string;
  readonly threshold: number;
};

type SkipRule = {
  readonly name: string;
  readonly match: (path: string) => boolean;
};

const COVERAGE_RULES: ReadonlyArray<Tier> = [
  { name: 'domain', prefix: 'src/domain/', threshold: 100 },
  { name: 'use-cases', prefix: 'src/use-cases/', threshold: 100 },
  { name: 'infra', prefix: 'src/infra/', threshold: 80 },
  { name: 'composition', prefix: 'src/composition/', threshold: 80 },
  { name: 'presenter', prefix: 'src/presenter/', threshold: 80 },
];

const SKIPPED: ReadonlyArray<SkipRule> = [
  { name: 'test-helpers', match: (p) => p.startsWith('src/test-helpers/') },
  { name: 'entry point', match: (p) => p === 'src/main.ts' },
];
// Resist adding composition/wiring files here: any composition root is
// 100%-testable once its state-sources (paths, env, clock) are parameters
// and its sinks (logger, sender) injected — see references/architecture.md
// (Composition root testability). SKIPPED is for genuine non-code entries.

type FileRow = {
  readonly path: string;
  readonly funcs: number;
  readonly lines: number;
};

type Violation = {
  readonly file: FileRow;
  readonly tier: string;
  readonly threshold: number;
  readonly metric: 'funcs' | 'lines';
  readonly actual: number;
};

const isSkipped = (path: string): boolean => SKIPPED.some((s) => s.match(path));

const findTier = (path: string): Tier | undefined => COVERAGE_RULES.find((t) => path.startsWith(t.prefix));

type Layout = { readonly path: number; readonly funcs: number; readonly lines: number };

const LAYOUTS: ReadonlyArray<Layout> = [
  { path: 0, funcs: 1, lines: 2 },
  { path: 1, funcs: 2, lines: 3 },
];

// A cell naming a source file, rather than the header, the total or a separator.
const isFileCell = (path: string): boolean => path !== 'File' && path !== 'All files' && !path.startsWith('-') && (path.endsWith('.ts') || path.endsWith('.tsx'));

const rowAt = (parts: ReadonlyArray<string>, layout: Layout): FileRow | undefined => {
  const path = parts[layout.path];
  if (!path || !isFileCell(path)) return undefined;
  const funcs = Number.parseFloat(parts[layout.funcs] ?? '');
  const lines = Number.parseFloat(parts[layout.lines] ?? '');
  if (Number.isNaN(funcs) || Number.isNaN(lines)) return undefined;
  return { path: path.startsWith('./') ? path.slice(2) : path, funcs, lines };
};

const parseRow = (line: string): FileRow | undefined => {
  const parts = line.split('|').map((c) => c.trim());
  if (parts.length < 3) return undefined;
  for (const layout of LAYOUTS) {
    const row = rowAt(parts, layout);
    if (row !== undefined) return row;
  }
  return undefined;
};

// We pass `--preload ./scripts/coverage-preload.ts` HERE rather than wiring
// the preload via `bunfig.toml`'s `[test] preload = [...]`. The preload
// side-effect-imports every infra/composition/presenter file (so they show
// up in the coverage table at 0% if untested) but it pulls in heavy
// third-party SDKs (whatever the infra adapters wrap) that add 1–2s to
// every plain `bun test` run. Loading the preload only when computing
// coverage keeps the inner-loop tests fast without losing the gate.
const runTestsWithCoverage = async (): Promise<{ readonly status: number; readonly output: string }> => {
  const proc = Bun.spawn(['bun', 'test', '--coverage', '--preload', './scripts/coverage-preload.ts'], { stdout: 'pipe', stderr: 'pipe' });
  const [stdoutText, stderrText] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  // Each one to its end: a pipe takes a long text in parts, and what waits in this process at its exit is lost.
  // An empty text would empty a file that takes the output.
  if (stdoutText !== '') await Bun.write(Bun.stdout, stdoutText);
  if (stderrText !== '') await Bun.write(Bun.stderr, stderrText);
  const status = await proc.exited;
  return { status, output: `${stdoutText}\n${stderrText}` };
};

// What Bun prints for a failed test: its reason, its `(fail)` line, and for a time limit one more line. A result, the name of
// a file or such a line ends what belongs to the test before.
const TIME_LIMIT = /^\s+\^ this test timed out/;
const isEnd = (line: string): boolean => /^(?:\(\w+\) |\S+\.test\.tsx?:$)/.test(line) || TIME_LIMIT.test(line);
// An error outside of a test stands between two lines of dashes.
const OUTSIDE = '# Unhandled error between tests';
const isDashes = (line: string): boolean => /^-{10,}$/.test(line);

const failuresIn = (output: string): ReadonlyArray<string> => {
  const all = output.split('\n').filter((line) => !line.startsWith('::error'));
  // After a long run, Bun names each failed test once more, with no reason.
  const again = all.findLastIndex((line) => /^\d+ tests? failed:$/.test(line));
  const lines = again === -1 ? all : all.slice(0, again);
  return lines.flatMap((line, at) => {
    if (line === OUTSIDE) return [lines.slice(at, lines.findIndex((one, index) => index > at + 1 && isDashes(one)) + 1).join('\n')];
    if (!line.startsWith('(fail)')) return [];
    const start = lines.slice(0, at).findLastIndex((one) => isEnd(one)) + 1;
    return [lines.slice(start, TIME_LIMIT.test(lines[at + 1] ?? '') ? at + 2 : at + 1).join('\n')];
  });
};

// The log of a red run has thousands of lines, so what failed stands at its end. A run can also fail with no failed test,
// as when a file cannot be loaded: then the end of the output says why.
const LAST_LINES = 40;
const printFailures = (output: string): void => {
  const failures = failuresIn(output);
  if (failures.length === 0) console.error(`\ncoverage: no test failed. The last lines of the output:\n${output.trimEnd().split('\n').slice(-LAST_LINES).join('\n')}`);
  else console.error(`\ncoverage: ${failures.length} failed:\n${failures.join('\n')}`);
};

const worstBy = (rows: ReadonlyArray<FileRow>, metric: 'funcs' | 'lines'): FileRow | undefined => {
  const [first, ...rest] = rows;
  if (!first) return undefined;
  return rest.reduce((w, r) => (r[metric] < w[metric] ? r : w), first);
};

const printTierSummary = (rows: ReadonlyArray<FileRow>): void => {
  console.log('\ncoverage: tier summary (worst funcs / worst lines):');
  for (const tier of COVERAGE_RULES) {
    const inTier = rows.filter((r) => !isSkipped(r.path) && r.path.startsWith(tier.prefix));
    if (inTier.length === 0) {
      console.log(`  ${tier.name.padEnd(12)} (>= ${tier.threshold}%)  no files`);
      continue;
    }
    const worstFuncs = worstBy(inTier, 'funcs');
    const worstLines = worstBy(inTier, 'lines');
    if (!worstFuncs || !worstLines) continue;
    console.log(
      `  ${tier.name.padEnd(12)} (>= ${tier.threshold}%)  funcs: ${worstFuncs.funcs.toFixed(1)}% (${worstFuncs.path})  lines: ${worstLines.lines.toFixed(1)}% (${worstLines.path})`
    );
  }
};

const collectViolations = (rows: ReadonlyArray<FileRow>): ReadonlyArray<Violation> => {
  const violations: Violation[] = [];
  for (const row of rows) {
    if (isSkipped(row.path)) continue;
    const tier = findTier(row.path);
    if (!tier) continue;
    if (row.funcs < tier.threshold) {
      violations.push({ file: row, tier: tier.name, threshold: tier.threshold, metric: 'funcs', actual: row.funcs });
    }
    if (row.lines < tier.threshold) {
      violations.push({ file: row, tier: tier.name, threshold: tier.threshold, metric: 'lines', actual: row.lines });
    }
  }
  return violations;
};

const printViolations = (violations: ReadonlyArray<Violation>): void => {
  console.error('\ncoverage: per-file gate violations:');
  for (const v of violations) {
    console.error(`  ${v.file.path}  [${v.tier}]  ${v.metric}=${v.actual.toFixed(1)}%  required=${v.threshold}%`);
  }
  const word = violations.length === 1 ? 'violation' : 'violations';
  console.error(`\ncoverage: ${violations.length} ${word}. Add tests, or restructure to remove unreachable branches — never lower the threshold.`);
};

const main = async (): Promise<number> => {
  const { status, output } = await runTestsWithCoverage();
  if (status !== 0) {
    printFailures(output);
    console.error('\ncoverage: `bun test --coverage` exited non-zero; fix test failures first.');
    return status;
  }
  const rows = output
    .split('\n')
    .map(parseRow)
    .filter((r): r is FileRow => r !== undefined);
  if (rows.length === 0) {
    console.error('\ncoverage: no file rows parsed from the coverage report. Check that `bun test --coverage` is producing a text table.');
    return 1;
  }
  printTierSummary(rows);
  const violations = collectViolations(rows);
  if (violations.length === 0) {
    console.log('\ncoverage: all files meet their tier gate.');
    return 0;
  }
  printViolations(violations);
  return 1;
};

// No `process.exit`: it does not wait for a pipe.
process.exitCode = await main();
