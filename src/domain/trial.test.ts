import { expect, it } from 'bun:test';
import { trial } from './trial.ts';

it('gives a number for each side', () => {
  expect(typeof trial(2, 1)).toBe('number');
  expect(typeof trial(1, 2)).toBe('number');
});
