import { describe, expect, it } from 'bun:test';
import { labelsHeld, parsePlanNames, peopleHeld, planNames } from './plan-names.ts';

describe('the names that a plan keeps', () => {
  it('are read back as they were written', () => {
    const written = planNames(new Map([['u-sam', 'Sam Lee']]), new Map([['category1', 'Urgent']]));

    const read = parsePlanNames(JSON.parse(JSON.stringify(written)));

    expect(peopleHeld(read)).toEqual(new Map([['u-sam', 'Sam Lee']]));
    expect(labelsHeld(read)).toEqual(new Map([['category1', 'Urgent']]));
  });

  it('are written in the order of the ids, so the same people give the same file', () => {
    const people = new Map([
      ['u-b', 'Bea'],
      ['u-c', 'Cal'],
      ['u-a', 'Ann'],
    ]);

    expect(Object.keys(planNames(people, undefined).people)).toEqual(['u-a', 'u-b', 'u-c']);
  });

  it.each([[null], [undefined], ['Sam Lee'], [7]])('are not known from %p, which is no record', (raw) => {
    expect(parsePlanNames(raw)).toBeUndefined();
  });

  it('leave out a name that is no text, and keep the others', () => {
    const read = parsePlanNames({ people: { 'u-sam': 'Sam Lee', 'u-ann': 7, 'u-bea': null }, labels: { category1: 'Urgent', category2: false } });

    expect(read).toEqual({ people: { 'u-sam': 'Sam Lee' }, labels: { category1: 'Urgent' } });
  });

  it.each([[null], ['Sam'], [undefined]])('have no people when their part of the file is %p', (people) => {
    expect(parsePlanNames({ people })).toEqual({ people: {} });
  });

  it('say that no run could read the labels, which is not the same as a plan with none', () => {
    expect(labelsHeld(parsePlanNames({ people: {} }))).toBeUndefined();
    expect(labelsHeld(parsePlanNames({ people: {}, labels: null }))).toBeUndefined();
    expect(labelsHeld(parsePlanNames({ people: {}, labels: {} }))).toEqual(new Map());
    expect(labelsHeld(undefined)).toBeUndefined();
    expect(peopleHeld(undefined)).toEqual(new Map());
  });
});
