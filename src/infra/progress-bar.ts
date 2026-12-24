import type { Progress } from '../use-cases/ports/progress.ts';

export type RunProgress = Progress & {
  // Prints a line of its own while a block is on the screen: the block goes, and is drawn again below it.
  readonly aside: (print: () => void) => void;
  // How many of how many things are done, of the kind that is counted now.
  readonly counted: () => { readonly done: number; readonly total: number };
};

// Counts what any progress is told. A block that cannot step aside lets the line be printed as it is.
export const withCount = (progress: Progress & Partial<Pick<RunProgress, 'aside'>>): RunProgress => {
  let [done, total] = [0, 0];
  return {
    ...progress,
    start: (count, what) => {
      [done, total] = [0, count];
      progress.start(count, what);
    },
    step: (label) => {
      done += 1;
      progress.step(label);
    },
    aside: progress.aside ?? ((print) => print()),
    counted: () => ({ done, total }),
  };
};

// Draws a block that rewrites itself where it already stands: a header row carrying the count, then
// one row per item in flight. `\x1b[{n}A` climbs the cursor back over the rows the last draw covered,
// `\x1b[K` clears each row before it is rewritten, and `\x1b[J` wipes whatever the block no longer
// fills, so a window that shrinks leaves no ghost rows behind. The writer is injected: production
// hands it stderr, a test hands it an array. Nothing is written when there is nothing to count, so a
// run that converts everything from cache stays silent.
// A width and a height no terminal is smaller than, for when nothing else says.
const DEFAULT_COLUMNS = 80;
const DEFAULT_ROWS = 24;

// The items in flight less one of this name, the first begun. Which of two alike has finished cannot
// be told from the name, and either leaves the same rows.
const withoutOne = (labels: ReadonlyArray<string>, label: string): ReadonlyArray<string> => {
  const at = labels.indexOf(label);
  return labels.filter((_, index) => index !== at);
};

export const createProgressBar = (write: (text: string) => void, columns?: () => number, rows?: () => number): Progress & Pick<RunProgress, 'aside'> => {
  // The screen to fit inside: whatever a caller names, else the terminal's own size, else a size no
  // terminal is smaller than. Read per write rather than once, since a terminal can be resized.
  const width = (): number => columns?.() ?? process.stderr.columns ?? DEFAULT_COLUMNS;
  const height = (): number => rows?.() ?? process.stderr.rows ?? DEFAULT_ROWS;
  let total = 0;
  let done = 0;
  let what = '';
  // In the order each began, and a list rather than a set: two conversations can share a subject, and
  // each is still a row of its own.
  let running: ReadonlyArray<string> = [];
  // What each running item last reported. Keyed by label so every row draws its own step, rather
  // than one file's step beside another file's name.
  let steps = new Map<string, string>();
  // How many rows the last draw covered, so the next one climbs back over exactly those. A climb of
  // zero is never written: a terminal reads `\x1b[0A` as `\x1b[1A`, which would walk the block up the
  // screen a row at a time.
  let drawn = 0;
  let last = '';
  // A row wider than the screen wraps, and `\x1b[K` clears only the row the cursor sits on, so the
  // wrapped remainder stays behind and the block garbles. The tail is what goes: this cuts the
  // header, where `what` names the source and reads left to right. Cut by code point, so a character
  // is never left half-written.
  const fit = (line: string): string => {
    const shown = [...line];
    // One column short of the row, never the whole row. Filling the last column leaves the cursor in
    // a deferred-wrap state, and the `\r` that follows then returns to the start of the NEXT row, so
    // the block stacks instead of rewriting itself and the run reads as a wall of repeats.
    const room = width() - 1;
    if (shown.length <= room) return line;
    return `${shown.slice(0, Math.max(0, room - 1)).join('')}\u2026`;
  };

  // A path loses its middle rather than its tail: the head is the directory prefix its window-siblings
  // mostly share, while the tail carries the filename, which is the part that says which item this row
  // is. Cut by code point, so a character is never left half-written.
  const middle = (text: string, room: number): string => {
    const shown = [...text];
    if (shown.length <= room) return text;
    const head = Math.max(0, Math.floor((room - 1) / 2));
    const tail = shown.slice(shown.length - Math.max(0, room - 1 - head));
    return `${shown.slice(0, head).join('')}\u2026${tail.join('')}`;
  };

  const itemRow = (label: string): string => {
    const step = steps.get(label);
    const doing = step === undefined ? '' : ` \u00b7 ${step}`;
    // A step is short and belongs at the end, so the path takes the room it leaves, minus the indent.
    // `fit` is the backstop for a step long enough to fill the row on its own.
    return fit(`  ${middle(label, width() - 3 - [...doing].length)}${doing}`);
  };

  // The header, then a row per item in flight, kept to the rows the cursor can climb back over: a
  // block taller than the screen scrolls, and the climb then lands on rows that have moved. Reachable
  // rather than theoretical, since `--concurrency` takes any whole number.
  const block = (label: string): ReadonlyArray<string> => {
    // Falls back to the label just passed in when nothing is tracked as running, which is what a bare
    // `step()` call (no `begin()` first) relied on before this port grew a `begin`.
    const inFlight = running.length > 0 ? running : [label];
    // Only worth counting when more than one is in flight: one running item is not news.
    const count = running.length > 1 ? ` (${running.length} running)` : '';
    const header = fit(`${what} ${done}/${total}${count}`);
    const room = Math.max(1, height() - 1);
    if (inFlight.length <= room) return [header, ...inFlight.map(itemRow)];
    const shown = inFlight.slice(0, room - 1);
    return [header, ...shown.map(itemRow), fit(`  \u2026and ${inFlight.length - shown.length} more`)];
  };

  const render = (label: string): void => {
    if (total === 0) return;
    last = label;
    const lines = block(label);
    const climb = drawn > 1 ? `\x1b[${drawn - 1}A` : '';
    const body = lines.map((line) => `\x1b[K${line}`).join('\n');
    write(`${climb}\r${body}\x1b[J`);
    drawn = lines.length;
  };
  return {
    start: (count, label) => {
      total = count;
      done = 0;
      what = label;
      running = [];
      steps = new Map();
      drawn = 0;
    },
    begin: (label) => {
      running = [...running, label];
      steps.delete(label);
      render(label);
    },
    detail: (label, doing) => {
      steps.set(label, doing);
      render(label);
    },
    step: (label) => {
      running = withoutOne(running, label);
      steps.delete(label);
      done += 1;
      render(label);
    },
    done: () => {
      if (total > 0 && done > 0) write('\n');
      drawn = 0;
    },
    aside: (print) => {
      if (drawn === 0) {
        print();
        return;
      }
      const climb = drawn > 1 ? `\x1b[${drawn - 1}A` : '';
      write(`${climb}\r\x1b[J`);
      drawn = 0;
      print();
      render(last);
    },
  };
};

// Chosen when the run has no terminal to draw on (output piped to a file, a scheduled `update`): the
// counter would only litter the log, so every call does nothing.
export const createNoProgress = (): Progress => ({
  start: () => undefined,
  begin: () => undefined,
  detail: () => undefined,
  step: () => undefined,
  done: () => undefined,
});

// What the real command wires in: a moving counter on stderr when that is a terminal, and silence
// when it is not, so a piped or headless run stays clean. The platform read lives here, in infra,
// rather than in the composition root.
export const createStderrProgress = (): Progress & Partial<Pick<RunProgress, 'aside'>> =>
  process.stderr.isTTY ? createProgressBar((text) => process.stderr.write(text)) : createNoProgress();

// The same one-line rewrite the counter uses, for a wait that has no count to show: finding the
// sites you can read takes three listings and a lookup each for the ones the index did not name,
// which is the better part of a minute against a blank screen. An empty message clears the line so
// whatever prints next starts on a clean row.
export type StatusLine = (what: string) => void;

export const createStatusLine =
  (write: (text: string) => void): StatusLine =>
  (what) =>
    write(`\r\x1b[K${what}`);

// Silent when there is no terminal to draw on, matching the counter: a piped or scheduled run wants
// its output to be the command's own, not a line that rewrote itself forty times.
export const createNoStatus = (): StatusLine => () => undefined;

export const createStderrStatus = (): StatusLine => (process.stderr.isTTY ? createStatusLine((text) => process.stderr.write(text)) : createNoStatus());
