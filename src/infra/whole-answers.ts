import type { Result } from '../domain/result.ts';
import { err } from '../domain/result.ts';
import type { GraphErrorShape } from './drive-reader-marcel.ts';

// Microsoft answers 200 with 0 bytes now and then, for a file, a notebook page or a picture that is
// not empty, and the library hands that on as the content. Every byte of the readers comes in through
// the graph wrapped here, so such an answer is a read that failed for all of them: it is a network
// error, tried again in the call and then by the same rules as a refusal that can pass.

export type GraphAnswer = Result<unknown, GraphErrorShape>;

type Ask = (address: string, ...rest: ReadonlyArray<unknown>) => Promise<GraphAnswer>;

export type GraphOfBytes = { readonly get: Ask; readonly getBinary: Ask; readonly fetchUrl: Ask; readonly teamsChatMedia?: Ask };

// The content of a file of a drive, and what follows the `?` when Microsoft renders it to another format.
const DRIVE_CONTENT = /^(\/(?:drives\/[^/]+|me\/drive)\/items\/[^/?]+)\/content(\?.+)?$/;
const NOTEBOOK_PAGE = /\/onenote\/pages\/[^/]+\/content$/;

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> => typeof value === 'object' && value !== null;

const isGraphOfBytes = (graph: unknown): graph is GraphOfBytes =>
  isRecord(graph) && typeof graph['get'] === 'function' && typeof graph['getBinary'] === 'function' && typeof graph['fetchUrl'] === 'function';

const sizeOf = (answer: GraphAnswer): number | undefined => {
  const size = answer.ok && isRecord(answer.value) ? answer.value['size'] : undefined;
  return typeof size === 'number' ? size : undefined;
};

// The library decodes a text and counts the bytes of the words, so a byte order mark is missing from
// the count. A text can be 1 or 2 bytes short too, when a byte that is no UTF-8 counts as 3. With no
// words at all, only a file of the mark's own size can be whole.
const BYTE_ORDER_MARK = 3;

const lacksOnlyMark = (answer: GraphAnswer, length: number, size: number): boolean =>
  answer.ok && isRecord(answer.value) && typeof answer.value['text'] === 'string' && (length === 0 ? size === BYTE_ORDER_MARK : size - length <= BYTE_ORDER_MARK);

const redirectOf = (answer: GraphAnswer): string | undefined => {
  const address = answer.ok && isRecord(answer.value) ? answer.value['@microsoft.graph.downloadUrl'] : undefined;
  return typeof address === 'string' ? address : undefined;
};

const failedRead = (message: string): GraphAnswer => err({ type: 'network_error', message });

const nothingFor = (what: string): GraphAnswer => failedRead(`Microsoft answered with 0 bytes for ${what}`);

const fileOf = (size: number | undefined): string => (size === undefined ? 'a file' : `a file of ${size} bytes`);

const refuseEmpty = (answer: GraphAnswer, what: string): GraphAnswer => (sizeOf(answer) === 0 ? nothingFor(what) : answer);

// A short file is no proof of a cut one: SharePoint writes properties into an Office file and lists
// another size than it sends. A cut falls at another place each time, so the file is asked for once
// more, and the same length two times is the length it has.
const settleShort = async (first: number, size: number, again: () => Promise<GraphAnswer>): Promise<GraphAnswer> => {
  const second = await again();
  const length = sizeOf(second);
  return length === undefined || length === first || length >= size ? second : failedRead(`Microsoft answered with ${first} and then ${length} bytes for ${fileOf(size)}`);
};

// The graph for one call of a command. The library reads the metadata of a file just before its
// content, so the size kept here is the one of now, not the one of the listing. An empty answer asks
// for it once more: a file emptied between the two reads is really empty.
export const withWholeAnswers = (graph: unknown): unknown => {
  if (!isGraphOfBytes(graph)) return graph;
  const sizes = new Map<string, number>();
  const redirects = new Map<string, string>();

  const get: Ask = async (path, ...rest) => {
    const answer = await graph.get(path, ...rest);
    const size = sizeOf(answer);
    if (size !== undefined) sizes.set(path, size);
    return answer;
  };

  // Only a file of a drive can really be empty, and its size says so. Even an empty notebook page
  // comes as the HTML around it, and a picture or an attached email of 0 bytes is none.
  const emptyFile = async (item: string, rendered: boolean, answer: GraphAnswer): Promise<GraphAnswer> => {
    const asked = await get(item);
    if (!asked.ok) return asked;
    const size = sizes.get(item);
    const holdsNoWords = size === 0 || (size !== undefined && !rendered && lacksOnlyMark(answer, 0, size));
    return holdsNoWords ? answer : nothingFor(fileOf(size));
  };

  const wholeFile = async (item: string, rendered: boolean, answer: GraphAnswer, again: () => Promise<GraphAnswer>): Promise<GraphAnswer> => {
    const length = sizeOf(answer);
    if (length === 0) return emptyFile(item, rendered, answer);
    const size = sizes.get(item);
    if (length === undefined || size === undefined || rendered || length >= size) return answer;
    return lacksOnlyMark(answer, length, size) ? answer : settleShort(length, size, again);
  };

  const whole = (path: string, answer: GraphAnswer, again: () => Promise<GraphAnswer>): GraphAnswer | Promise<GraphAnswer> => {
    const file = DRIVE_CONTENT.exec(path);
    if (file?.[1] !== undefined) return wholeFile(file[1], file[2] !== undefined, answer, again);
    return refuseEmpty(answer, NOTEBOOK_PAGE.test(path) ? 'a page of a notebook' : 'an item');
  };

  const getBinary: Ask = async (path, ...rest) => {
    const answer = await graph.getBinary(path, ...rest);
    const redirect = redirectOf(answer);
    if (redirect !== undefined) redirects.set(redirect, path);
    return whole(path, answer, () => graph.getBinary(path, ...rest));
  };

  const fetchUrl: Ask = async (url, ...rest) => {
    const answer = await graph.fetchUrl(url, ...rest);
    const path = redirects.get(url);
    return path === undefined ? answer : whole(path, answer, () => graph.fetchUrl(url, ...rest));
  };

  const media = graph.teamsChatMedia;
  return {
    ...graph,
    get,
    getBinary,
    fetchUrl,
    ...(media === undefined ? {} : { teamsChatMedia: async (url: string) => refuseEmpty(await media(url), 'a picture') }),
  };
};
