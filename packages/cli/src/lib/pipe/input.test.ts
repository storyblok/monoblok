import { PassThrough, Readable } from "node:stream";
import { describe, expect, it } from "vitest";
import { MalformedInputError, readRecords, streamRecords } from "./input";

const stdin = (...chunks: string[]) => Readable.from(chunks);

describe("readRecords", () => {
  it("should read one record per JSONL line", async () => {
    const records = await readRecords(stdin('{"id":1}\n{"id":2}\n'));

    expect(records.map(({ value }) => value)).toEqual([{ id: 1 }, { id: 2 }]);
  });

  it("should read a single pretty-printed object", async () => {
    const records = await readRecords(stdin('{\n  "id": 1,\n  "name": "a}"\n}\n'));

    expect(records.map(({ value }) => value)).toEqual([{ id: 1, name: "a}" }]);
  });

  it("should read objects written back to back", async () => {
    const records = await readRecords(stdin('{"id":1}{"id":2} {\n"id":3}'));

    expect(records.map(({ value }) => value)).toEqual([{ id: 1 }, { id: 2 }, { id: 3 }]);
  });

  it("should read a record split across chunks", async () => {
    const records = await readRecords(stdin('{"id":1,"na', 'me":"x"}\n'));

    expect(records.map(({ value }) => value)).toEqual([{ id: 1, name: "x" }]);
  });

  it("should give each record the line it starts on, counting blank lines", async () => {
    const records = await readRecords(stdin('{"id":1}\n\n{\n"id":2\n}\n{"id":3}'));

    expect(records.map(({ line }) => line)).toEqual([1, 3, 6]);
  });

  it("should suggest splitting a JSON array into records", async () => {
    await expect(readRecords(stdin('[{"id":1}]'))).rejects.toThrow("jq -c '.[]'");
  });

  it("should read nothing from empty input", async () => {
    expect(await readRecords(stdin("", "\n  \n"))).toEqual([]);
  });

  it("should name the malformed record without echoing its content", async () => {
    const reading = readRecords(stdin('{"id":1}\n{"secret":"s3cret",}\n'));

    await expect(reading).rejects.toThrow(MalformedInputError);
    await expect(reading).rejects.toThrow(/record 2 \(line 2\)/);
    await expect(reading).rejects.not.toThrow(/s3cret/);
  });

  it("should reject a value that is not an object", async () => {
    await expect(readRecords(stdin('{"id":1}\n[1,2]\n'))).rejects.toThrow(/record 2/);
  });

  it("should reject an unterminated object", async () => {
    await expect(readRecords(stdin('{"id":1'))).rejects.toThrow(/record 1/);
  });
});

describe("streamRecords", () => {
  const collect = async (...chunks: string[]) => {
    const items = [];
    for await (const item of streamRecords(stdin(...chunks))) {
      items.push("error" in item ? { line: item.line, error: item.error.message } : item);
    }
    return items;
  };

  it("should yield a malformed record and go on at the next line", async () => {
    expect(await collect('{"id":1}\nnope {"id":9}\n{"id":2,}\n{"id":3}\n')).toEqual([
      { line: 1, value: { id: 1 } },
      { line: 2, error: "Malformed input: record 2 (line 2) is not a JSON object." },
      { line: 3, error: "Malformed input: record 3 (line 3) is not valid JSON." },
      { line: 4, value: { id: 3 } },
    ]);
  });

  it("should suggest splitting a JSON array given as the first record, and go on", async () => {
    expect(await collect('[{"id":1}]\n{"id":2}\n')).toEqual([
      {
        line: 1,
        error:
          "Malformed input: record 1 (line 1) is a JSON array, not one object per record: pipe it through `jq -c '.[]'`.",
      },
      { line: 2, value: { id: 2 } },
    ]);
  });

  it("should go on at the next line after a string that never ends", async () => {
    expect(await collect('{"id":1}\n{"a":"x}\n{"id":2}\n')).toEqual([
      { line: 1, value: { id: 1 } },
      { line: 2, error: "Malformed input: record 2 (line 2) has a string that never ends." },
      { line: 3, value: { id: 2 } },
    ]);
  });

  it("should read an escaped quote split across chunks", async () => {
    expect(await collect('{"name":"a\\', '"}"}')).toEqual([{ line: 1, value: { name: 'a"}' } }]);
  });

  it("should yield a record before the input ends", async () => {
    const input = new PassThrough();
    const records = streamRecords(input);
    input.write('{"id":1}\n');

    expect(await records.next()).toEqual({ done: false, value: { line: 1, value: { id: 1 } } });
    input.end();
    expect(await records.next()).toEqual({ done: true, value: undefined });
  });
});
