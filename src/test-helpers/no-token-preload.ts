/*
 * No real token in `bun test`.
 *
 * The library gets a token from the token helper of `ask-marcel-office-auth`, a program of its own. On a computer
 * with a sign-in, a test that forgets one fake would start it: the test then reads the mail and the files of a real
 * person, and the helper writes in the sign-in folder. On 2026-12-23 a test run came to that point: a new reader had
 * no fake in the older tests. So no test can get a token here, whatever it forgets.
 *
 * Wired two times: in `bunfig.toml` under `[test] preload`, for each `bun test` here and in CI, and as `--preload` in the
 * command of `stryker.conf.json`, because the sandbox of the mutation tests has no `bunfig.toml`.
 *
 * - The token helper is a program that does not exist, so its start fails. The library looks at this variable first,
 *   and only without it for the helper of the computer, in the sign-in folder and on the PATH.
 * - The variables that hold a token are gone.
 * - HOME names a folder that does not exist. This holds for a program that gets `process.env`. It does not change
 *   `homedir()`: Bun reads the home folder at its start.
 *
 * A program that a test starts without `env` gets the environment from before this file. So hand over `process.env`
 * to each program that could ask for a token.
 */
import { tmpdir } from 'node:os';
import path from 'node:path';

// Not made: a folder that is not there is empty, and a run that is killed leaves nothing.
const home = path.join(tmpdir(), `ask-marcel-no-home-${process.pid}`);

for (const name of Object.keys(process.env)) if (name.startsWith('ASKMARCEL_TOKEN_')) delete process.env[name];
process.env['ASKMARCEL_TOKEN_COMMAND'] = path.join(home, 'no-token-helper');
process.env['HOME'] = home;
process.env['USERPROFILE'] = home;
// Bun writes this cache in HOME when a test starts a program, and HOME must stay a folder that does not exist.
process.env['BUN_RUNTIME_TRANSPILER_CACHE_PATH'] = '0';
