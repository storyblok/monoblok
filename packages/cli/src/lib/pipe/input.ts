// The consuming end of the pipe: records read from stdin when a command is
// passed `-`. Accepts what producers and people send: JSONL from another CLI
// command, one pretty-printed object from `jq .` or a hand-written file, or
// objects written back to back. `streamRecords` yields each record as soon as
// it closes, so a run holds one record at a time; `readRecords` reads all of
// stdin first, so a malformed record fails the run before its first write.

import type { Readable } from "node:stream";
import { isRecord } from "../../utils/object";

export type InputRecord = Record<string, unknown>;

export type InputItem = {
  /** The line the record starts on, counted from 1. */
  line: number;
  value: InputRecord;
};

/**
 * A record that is not a JSON object. The message names the record and the
 * line it starts on, never its content: a record can carry a secret.
 */
export class MalformedInputError extends Error {
  constructor(
    public readonly record: number,
    public readonly line: number,
    reason: string,
  ) {
    super(`Malformed input: record ${record} (line ${line}) ${reason}.`);
    this.name = "MalformedInputError";
  }
}

const OPENING = new Set(["{", "["]);
const CLOSING = new Set(["}", "]"]);

const ARRAY_INPUT = "is a JSON array, not one object per record: pipe it through `jq -c '.[]'`";

/**
 * A record that could not be read. Reading goes on at the next line, so the
 * records after it can still be counted.
 */
export type MalformedItem = { line: number; error: MalformedInputError };

/**
 * Yields the JSON objects `input` holds back to back, each as soon as it
 * closes, and reads on only as fast as the caller asks. A malformed record is
 * yielded as a {@link MalformedItem}, never thrown.
 */
export async function* streamRecords(
  input: Readable = process.stdin,
): AsyncGenerator<InputItem | MalformedItem> {
  input.setEncoding?.("utf8");
  const chunks = input[Symbol.asyncIterator]();
  let text = "";
  let index = 0;
  let line = 1;
  let record = 0;

  /** Reads chunks until `text[index]` exists, or returns false at the end of the input. */
  const readMore = async (): Promise<boolean> => {
    while (index >= text.length) {
      const next = await chunks.next();
      if (next.done) {
        return false;
      }
      text += String(next.value);
    }
    return true;
  };
  const malformed = (startLine: number, reason: string): MalformedItem => ({
    line: startLine,
    error: new MalformedInputError(record, startLine, reason),
  });

  // Each loop checks `text` before it awaits `readMore`: an await per character is slow.
  while (true) {
    // Drop what was read, so the text holds one record at most.
    text = text.slice(index);
    index = 0;
    while ((index < text.length || (await readMore())) && /\s/.test(text[index])) {
      if (text[index] === "\n") {
        line += 1;
      }
      index += 1;
    }
    if (!(index < text.length || (await readMore()))) {
      return;
    }

    record += 1;
    const startLine = line;
    if (text[index] !== "{") {
      const reason = text[index] === "[" && record === 1 ? ARRAY_INPUT : "is not a JSON object";
      // Nothing tells where a value that isn't an object ends: go on at the next line.
      while ((index < text.length || (await readMore())) && text[index] !== "\n") {
        index += 1;
      }
      yield malformed(startLine, reason);
      continue;
    }

    const start = index;
    let depth = 0;
    let inString = false;
    let escaped = false;
    let closed = false;
    while (!closed && (index < text.length || (await readMore()))) {
      const current = text[index];
      index += 1;
      if (current === "\n") {
        line += 1;
      }
      if (inString) {
        if (current === "\n") {
          // JSON strings never hold a raw newline: the string is unterminated, so go on at this line.
          break;
        }
        if (escaped) {
          escaped = false;
        } else if (current === "\\") {
          escaped = true;
        } else if (current === '"') {
          inString = false;
        }
      } else if (current === '"') {
        inString = true;
      } else if (OPENING.has(current)) {
        depth += 1;
      } else if (CLOSING.has(current)) {
        depth -= 1;
        closed = depth === 0;
      }
    }
    if (!closed) {
      yield malformed(
        startLine,
        inString ? "has a string that never ends" : "ends before its object closes",
      );
      if (inString) {
        continue;
      }
      return;
    }

    let value: unknown;
    try {
      value = JSON.parse(text.slice(start, index));
    } catch {
      yield malformed(startLine, "is not valid JSON");
      continue;
    }
    yield isRecord(value)
      ? { line: startLine, value }
      : malformed(startLine, "is not a JSON object");
  }
}

/** Every record of `input`, read in full. Throws on the first malformed record. */
export async function readRecords(input: Readable = process.stdin): Promise<InputItem[]> {
  const records: InputItem[] = [];
  for await (const item of streamRecords(input)) {
    if ("error" in item) {
      throw item.error;
    }
    records.push(item);
  }
  return records;
}
