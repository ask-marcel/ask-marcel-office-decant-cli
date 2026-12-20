import { join } from 'node:path';

// Reading the GitHub workflows for the tests that hold their design (land, branches, audit).

const WORKFLOWS = join(import.meta.dir, '..', '.github', 'workflows');

export const workflow = async (name: string): Promise<unknown> => Bun.YAML.parse(await Bun.file(join(WORKFLOWS, name)).text());

// The value at a path of keys in parsed YAML, or undefined when the path is not there.
export const at = (value: unknown, ...keys: ReadonlyArray<string>): unknown =>
  keys.reduce<unknown>((node, key) => (typeof node === 'object' && node !== null && Object.hasOwn(node, key) ? (node as Record<string, unknown>)[key] : undefined), value);

// The steps of a job, or none when it has no list of steps.
export const steps = (job: unknown): ReadonlyArray<unknown> => {
  const list = at(job, 'steps');
  return Array.isArray(list) ? list : [];
};
