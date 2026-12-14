// Operations for entries of an array on a parent record, such as a space's
// languages. The entries have no `id` and no endpoints of their own: every
// write reads the parent, changes one entry, and writes the whole array back.
// The API has no conditional write, so a write first compares the array with
// the run's copy and refuses when someone else changed it since.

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
  toEntry,
  read,
  write,
}: EmbeddedCollection<T, E>): CrudOperations<T> {
  /** The array as this run last read or wrote it. */
  let known: readonly T[] | undefined;

  async function readUnchanged(): Promise<T[]> {
    const current = await read();
    if (known && !isDeepStrictEqual(current, known)) {
      throw new CrudError(
        `The ${parent}'s ${noun.plural} changed during this run, so writing them back would undo that change. Nothing was written for this ${noun.singular}; run the command again.`,
      );
    }
    known = current;
    return [...current];
  }

  async function writeAll(entries: Payload[]): Promise<T[]> {
    const written = await write(entries.map((entry) => toEntry(writableFields(fields, entry))));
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

  /** The entry's position, found by value: the array may hold entries that share a key. */
  function positionOf(entries: readonly T[], record: T): number {
    const index = entries.findIndex((entry) => isDeepStrictEqual(entry, record));
    if (index === -1) {
      throw new CrudError(`The ${noun.singular} is no longer in the ${parent}.`);
    }
    return index;
  }

  function writtenEntry(entries: readonly T[], key: unknown): T {
    const entry = entries.find((candidate) => candidate[keyField] === key);
    if (!entry) {
      throw new CrudError(`The ${parent} doesn't list the ${noun.singular} it was sent.`, {
        unexpected: true,
      });
    }
    return entry;
  }

  return {
    listAll: async () => {
      known = await read();
      return [...known];
    },
    create: async (payload) => {
      const entries = await readUnchanged();
      assertKeyFree(entries, payload[keyField]);
      return writtenEntry(await writeAll([...entries, payload]), payload[keyField]);
    },
    update: async (record, payload) => {
      const entries = await readUnchanged();
      const index = positionOf(entries, record);
      const key = payload[keyField] ?? record[keyField];
      if (key !== record[keyField]) {
        assertKeyFree(entries, key);
      }
      const next: Payload[] = [...entries];
      next[index] = { ...record, ...payload };
      const written = await writeAll(next);
      return written[index] ?? writtenEntry(written, key);
    },
    delete: async (record) => {
      const entries = await readUnchanged();
      const index = positionOf(entries, record);
      await writeAll(entries.filter((_, position) => position !== index));
    },
  };
}
