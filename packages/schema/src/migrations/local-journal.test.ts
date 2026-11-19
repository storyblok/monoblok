import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { type Journal, type MigrationRun, runId, type StoryInverse } from "./journal";
import { localJournal } from "./local-journal";

/** Content marking the next write to interrupt halfway, as a crash would. */
const interrupt = vi.hoisted(() => ({ writeContaining: undefined as string | undefined }));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const writeFile: typeof actual.writeFile = async (file, data, options) => {
    const marker = interrupt.writeContaining;
    if (marker !== undefined && typeof data === "string" && data.includes(marker)) {
      interrupt.writeContaining = undefined;
      await actual.writeFile(file, data.slice(0, data.length / 2), options);
      throw new Error("interrupted");
    }
    return actual.writeFile(file, data, options);
  };
  return { ...actual, writeFile };
});

function run(overrides: Partial<MigrationRun> = {}): MigrationRun {
  return {
    id: "2026-01-01T00-00-00-000Z-0002-rename-meta-author",
    space: "12345",
    migration: "0002-rename-meta-author",
    title: "Rename meta.author",
    appliedAt: "2026-01-01T00:00:00.000Z",
    stories: 1,
    blocks: 1,
    ...overrides,
  };
}

const inverse: StoryInverse[] = [
  {
    story: 777,
    patches: [
      {
        uid: "meta-1",
        component: "meta",
        ops: [
          { kind: "unset", key: "written_by", expect: "Ada" },
          { kind: "set", key: "author", value: "Ada", expect: undefined },
        ],
      },
    ],
    before: { published: true, unpublishedChanges: false },
    publishedByRun: true,
  },
];

describe("localJournal", () => {
  let journal: Journal;

  beforeEach(async () => {
    journal = localJournal(await mkdtemp(path.join(tmpdir(), "schema-journal-")));
  });

  it("should return a recorded run in a listing for its space", async () => {
    await journal.record(run(), inverse);
    expect(await journal.list("12345")).toEqual([run()]);
  });

  it("should not return a run recorded against a different space", async () => {
    await journal.record(run({ space: "99999" }), inverse);
    expect(await journal.list("12345")).toEqual([]);
  });

  it("should replace a run recorded again under the same id", async () => {
    await journal.record(run(), inverse);
    await journal.record(run({ stories: 0, undoneAt: "2026-01-02T00:00:00.000Z" }), []);

    expect(await journal.list("12345")).toEqual([
      run({ stories: 0, undoneAt: "2026-01-02T00:00:00.000Z" }),
    ]);
    expect(await journal.readInverse(run().id)).toEqual([]);
  });

  it("should forget a removed run", async () => {
    await journal.record(run(), inverse);
    await journal.remove(run().id);

    expect(await journal.list("12345")).toEqual([]);
    expect(await journal.read(run().id)).toBeUndefined();
  });

  it("should read back the inverse patches a run recorded", async () => {
    await journal.record(run(), inverse);
    expect(await journal.readInverse(run().id)).toEqual(inverse);
  });

  it("should report an unknown run as absent rather than throwing", async () => {
    expect(await journal.read("never-happened")).toBeUndefined();
    expect(await journal.readInverse("never-happened")).toEqual([]);
  });

  it("should list runs oldest first, so the latest is the one to undo", async () => {
    await journal.record(run({ id: "2026-01-01-a", appliedAt: "2026-01-01T00:00:00.000Z" }), []);
    await journal.record(run({ id: "2026-02-01-b", appliedAt: "2026-02-01T00:00:00.000Z" }), []);
    const ids = (await journal.list("12345")).map((entry) => entry.id);
    expect(ids).toEqual(["2026-01-01-a", "2026-02-01-b"]);
  });

  it("should keep the same migration recorded twice as two distinct runs", async () => {
    await journal.record(run({ id: "run-a" }), inverse);
    await journal.record(run({ id: "run-b" }), inverse);
    expect((await journal.list("12345")).map((entry) => entry.migration)).toEqual([
      "0002-rename-meta-author",
      "0002-rename-meta-author",
    ]);
  });
});

describe("localJournal on disk", () => {
  it("should keep the patches out of the file a listing reads", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "schema-journal-"));
    await localJournal(root).record(run(), inverse);

    const entry = await readFile(path.join(root, "12345", "rollbacks", `${run().id}.json`), "utf8");
    expect(JSON.parse(entry)).toEqual(run());
    expect(entry).not.toContain("written_by");
  });

  it("should write one entry file and one patch file per run", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "schema-journal-"));
    await localJournal(root).record(run(), inverse);
    const files = (await readdir(path.join(root, "12345", "rollbacks"))).filter(
      (file) => file !== ".gitignore",
    );
    expect(files.sort()).toEqual([`${run().id}.json`, `${run().id}.patches.json`]);
  });

  it("should keep recorded runs out of version control, and nothing else", async () => {
    const project = await mkdtemp(path.join(tmpdir(), "schema-journal-"));
    execFileSync("git", ["init", "--quiet"], { cwd: project });
    const migrations = path.join(project, ".storyblok", "migrations");
    await localJournal(migrations).record(run(), inverse);
    await mkdir(path.join(migrations, "12345"), { recursive: true });
    await writeFile(path.join(migrations, "12345", "0001-rename.ts"), "");
    await writeFile(path.join(migrations, "12345", "rollbacks", "hero.1767225600000.jsonl"), "");
    await writeFile(path.join(migrations, "12345", "rollbacks", `${run().id}.json.tmp`), "");

    const untracked = execFileSync("git", ["ls-files", "--others", "--exclude-standard"], {
      cwd: project,
      encoding: "utf8",
    });

    expect(untracked.trim().split("\n").sort()).toEqual([
      ".storyblok/migrations/12345/0001-rename.ts",
      ".storyblok/migrations/12345/rollbacks/hero.1767225600000.jsonl",
    ]);
  });

  it("should name the journal file that is not valid JSON", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "schema-journal-"));
    const journal = localJournal(root);
    await journal.record(run(), inverse);
    await writeFile(path.join(root, "12345", "rollbacks", `${run().id}.json`), "{");

    await expect(journal.read(run().id)).rejects.toThrow(`${run().id}.json`);
  });
});

describe("runId", () => {
  it("should sort chronologically, so a listing needs no entry bodies to order runs", () => {
    const earlier = runId("0001-first", new Date("2026-01-01T00:00:00Z"));
    const later = runId("0002-second", new Date("2026-02-01T00:00:00Z"));
    expect([later, earlier].sort()).toEqual([earlier, later]);
  });

  it("should carry the migration id, so a run is identifiable without a lookup", () => {
    expect(runId("0002-rename-meta-author", new Date("2026-01-01T00:00:00Z"))).toContain(
      "0002-rename-meta-author",
    );
  });
});

describe("localJournal safeguards", () => {
  it("should refuse a run id or space that would leave the journal directory", async () => {
    const journal = localJournal(await mkdtemp(path.join(tmpdir(), "schema-journal-")));

    await expect(journal.record(run({ id: "../../escape" }), inverse)).rejects.toThrow(
      /Invalid run id/,
    );
    await expect(journal.record(run({ space: "../evil" }), inverse)).rejects.toThrow(
      /Invalid space/,
    );
    expect(await journal.read("../../escape")).toBeUndefined();
  });

  it("should keep listing a space's runs after recording one was interrupted", async () => {
    const journal = localJournal(await mkdtemp(path.join(tmpdir(), "schema-journal-")));
    await journal.record(run({ id: "run-a" }), inverse);

    interrupt.writeContaining = '"run-b"';
    await expect(journal.record(run({ id: "run-b" }), inverse)).rejects.toThrow("interrupted");

    expect((await journal.list("12345")).map((entry) => entry.id)).toEqual(["run-a"]);
  });

  it("should name the run whose patches file is missing", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "schema-journal-"));
    const journal = localJournal(root);
    await journal.record(run(), inverse);
    await rm(path.join(root, "12345", "rollbacks", `${run().id}.patches.json`));

    await expect(journal.readInverse(run().id)).rejects.toThrow(/has no recorded patches/);
  });
});
