// Operations for entries of an array on a parent record, such as a space's
// languages. The entries have no `id` and no endpoints of their own: every
// write reads the parent, changes one entry, and writes the whole array back.
// The API has no conditional write: a write starts from a fresh read and fails
// when its own entry changed since the run last read it. Changes to other entries
// are kept, but a change between the read and the write is lost.

import { isDeepStrictEqual } from "node:util";
import { CrudError } from "./errors";
import type { Payload, ResourceFields } from "./fields";
import type { CrudOperations, Noun, ResourceRecord } from "./types";

type EmbeddedCollection<T extends ResourceRecord, E> = {
  noun: Noun;
  /** The parent record, as error messages name it: `space`. */
  parent: string;
  fields: ResourceFields;
  keyField: keyof T & string;
  /**
   * The API lets entries share a key, so a write finds its entry only by the
   * value the run read, never by key.
   */
  sharedKeys?: boolean;
  /** Checks an entry's writable fields and types them as the write request takes them. */
  toEntry: (payload: Payload) => E;
  read: () => Promise<readonly T[]>;
  /** Replaces the array and returns it as the API stored it. */
  write: (entries: E[]) => Promise<readonly T[]>;
};

function writableFields(fields: ResourceFields, record: Payload): Payload {
  return Object.fromEntries(
    Object.entries(record).filter(([field]) => Object.hasOwn(fields.writable, field)),
  );
}

export function embeddedCollection<T extends ResourceRecord, E>({
  noun,
  parent,
  fields,
  keyField,
  sharedKeys = false,
  toEntry,
  read,
  write,
}: EmbeddedCollection<T, E>): CrudOperations<T> {
  /** The array as this run last read or wrote it. */
  let known: readonly T[] | undefined;

  async function readEntries(): Promise<T[]> {
    known = await read();
    return [...known];
  }

  /**
   * The run's latest copy of `record`. A write can change entries besides its
   * own, such as clearing a fallback to a deleted language.
   */
  function latest(record: T): T {
    if (sharedKeys) {
      return record;
    }
    return known?.find((entry) => entry[keyField] === record[keyField]) ?? record;
  }

  /**
   * Every entry goes through `toEntry`, kept ones too: the request type wants
   * the fields the spec requires, though the API stores entries without them.
   */
  function toCheckedEntry(entry: Payload, changed: Payload | undefined): E {
    try {
      return toEntry(writableFields(fields, entry));
    } catch (error) {
      if (entry === changed || !(error instanceof CrudError)) {
        throw error;
      }
      const key = entry[keyField];
      const label =
        typeof key === "string"
          ? `The ${noun.singular} "${key}"`
          : `A ${noun.singular} without a ${keyField}`;
      throw new CrudError(
        `${label} in the ${parent} is incomplete, so no ${noun.singular} can be written: ${error.message} Fix it with \`update\` or in the Storyblok app.`,
      );
    }
  }

  /** `changed` is the entry this write adds or changes, if any. */
  async function writeAll(entries: Payload[], changed?: Payload): Promise<T[]> {
    const written = await write(entries.map((entry) => toCheckedEntry(entry, changed)));
    known = written;
    return [...written];
  }

  function assertKeyFree(entries: readonly Payload[], key: unknown): void {
    if (entries.some((entry) => entry[keyField] === key)) {
      throw new CrudError(`A ${noun.singular} with this ${keyField} exists.`, {
        details: { [keyField]: ["has already been taken"] },
      });
    }
  }

  /**
   * The entry's position, found by value: the array may hold entries that share
   * a key, and a changed entry means someone else wrote it since this run last read it.
   */
  function positionOf(entries: readonly T[], record: T): number {
    const index = entries.findIndex((entry) => isDeepStrictEqual(entry, record));
    if (index === -1) {
      throw new CrudError(
        `The ${noun.singular} changed or was removed since this run last read it. Run the command again.`,
      );
    }
    return index;
  }

  function writtenEntry(entries: readonly T[], key: unknown): T {
    const entry = entries.find((candidate) => candidate[keyField] === key);
    if (!entry) {
      throw new CrudError(
        `The ${noun.singular} was written, but the ${parent}'s response doesn't include it.`,
        {
          unexpected: true,
        },
      );
    }
    return entry;
  }

  return {
    listAll: async () => {
      known = await read();
      return [...known];
    },
    create: async (payload) => {
      const entries = await readEntries();
      assertKeyFree(entries, payload[keyField]);
      return writtenEntry(await writeAll([...entries, payload], payload), payload[keyField]);
    },
    update: async (record, payload) => {
      const expected = latest(record);
      const entries = await readEntries();
      const index = positionOf(entries, expected);
      const key = payload[keyField] ?? expected[keyField];
      if (key !== expected[keyField]) {
        assertKeyFree(entries, key);
      }
      const next: Payload[] = [...entries];
      const changed = { ...expected, ...payload };
      next[index] = changed;
      const written = await writeAll(next, changed);
      return written[index] ?? writtenEntry(written, key);
    },
    delete: async (record) => {
      const expected = latest(record);
      const entries = await readEntries();
      const index = positionOf(entries, expected);
      await writeAll(entries.filter((_, position) => position !== index));
    },
  };
}
