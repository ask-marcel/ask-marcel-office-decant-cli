import { describe, expect, it } from 'bun:test';
import { brokenIn, knownWorld } from '../test-helpers/first-copy-rounds.ts';

// A few rounds in each run of the tests. `bash scripts/first-copy-random.sh 5000` runs many.
const ROUNDS = Number(Bun.env['FIRST_COPY_ROUNDS'] ?? '20');
const FIRST = Number(Bun.env['FIRST_COPY_FROM'] ?? '0');
const LONG = 60_000 + ROUNDS * 1000;

describe('nothing that was chosen gets lost', () => {
  it(
    'whatever Microsoft refuses, and at whatever write a run is killed',
    async () => {
      const known = await knownWorld();
      const broken: string[] = [];
      for (let round = FIRST; round < FIRST + ROUNDS; round += 1) {
        const what = await brokenIn(round, known);
        if (what !== undefined) broken.push(what);
      }

      expect(broken).toStrictEqual([]);
    },
    LONG
  );
});
