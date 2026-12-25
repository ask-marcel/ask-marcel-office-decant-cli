import type { FilesFake } from './files-fake.ts';

// All that a disk holds, in the order in which it lists it.
const contentsOf = ({ written, binary }: FilesFake): string => JSON.stringify([[...written], [...binary].map(([path, bytes]) => [path, Buffer.from(bytes).toString('base64')])]);

// Plays the rest of a story one time for each different disk, and gives the same answer for the same disk. A run knows
// nothing but its disk and what the test says, so two refusals that leave the same disk have the same rest.
export const onceForEachDisk = <T>(rest: (disk: FilesFake) => Promise<T>): ((disk: FilesFake) => Promise<T>) => {
  const answers = new Map<string, Promise<T>>();
  return async (disk) => {
    const contents = contentsOf(disk);
    const answer = answers.get(contents) ?? rest(disk);
    answers.set(contents, answer);
    return answer;
  };
};
