import { Readable } from "node:stream";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { vol } from "memfs";
import { confirm } from "@inquirer/prompts";
import { getStdinTarget } from "../../lib/ui/stream-target";
import { resetLogger } from "../../lib/logger/logger";
import { resetReporter } from "../../lib/reporter/reporter";
import { languagesCommand } from ".";

vi.mock("../../lib/config/helpers", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/config/helpers")>()),
  loadConfigLayers: vi.fn(async () => []),
}));

vi.mock("@inquirer/prompts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@inquirer/prompts")>()),
  confirm: vi.fn(),
}));

vi.mock("../../lib/ui/stream-target", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/ui/stream-target")>()),
  getStdinTarget: vi.fn(() => "terminal"),
}));

const SPACE = "12345";
const OTHER_SPACE = "67890";
const LANGUAGE_CODE = /^[A-Za-z0-9]{1,8}(-[A-Za-z0-9]{1,8})*$/;

interface FakeLanguage {
  code: string;
  /** The API accepts a language without a name, though the Storyblok app requires one. */
  name?: string | null;
  ai_translation_code: string | null;
  fallback_lang?: string | null;
}

interface FakeSpace {
  id: number;
  name: string;
  domain: string;
  default_lang_name: string;
  languages: FakeLanguage[];
}

interface SpaceBody {
  space: Partial<FakeSpace>;
}

/** Spaces behind the Management API. A write replaces each array it sends, as the API does. */
const api = {
  spaces: new Map<string, FakeSpace>(),
  puts: [] as { space: string; body: Partial<FakeSpace> }[],
  /** Runs after each read of a space, for a change made by someone else between two reads. */
  afterRead: undefined as ((space: FakeSpace, reads: number) => void) | undefined,
  reads: 0,
};

const language = (code: string, name: string): FakeLanguage => ({
  code,
  name,
  ai_translation_code: null,
});

/** The API clears a fallback to a language the space no longer has. */
function clearRemovedFallbacks(space: FakeSpace): void {
  const codes = new Set(space.languages.map(({ code }) => code));
  for (const entry of space.languages) {
    if (entry.fallback_lang && !codes.has(entry.fallback_lang)) {
      entry.fallback_lang = null;
    }
  }
}

function spaceOf(id: string): FakeSpace | undefined {
  return api.spaces.get(id);
}

const server = setupServer(
  http.get("https://mapi.storyblok.com/v1/spaces/:id", ({ params }) => {
    const space = spaceOf(String(params.id));
    if (!space) {
      return HttpResponse.json({ error: "Not found" }, { status: 404 });
    }
    const response = HttpResponse.json({ space: structuredClone(space) });
    api.reads += 1;
    api.afterRead?.(space, api.reads);
    return response;
  }),
  http.put<{ id: string }, SpaceBody>(
    "https://mapi.storyblok.com/v1/spaces/:id",
    async ({ params, request }) => {
      const space = spaceOf(params.id);
      if (!space) {
        return HttpResponse.json({ error: "Not found" }, { status: 404 });
      }
      const { space: body } = await request.json();
      api.puts.push({ space: params.id, body });
      if (body.languages) {
        const codes = body.languages.map(({ code }) => code);
        if (new Set(codes).size !== codes.length) {
          return HttpResponse.json({ languages: ["codes must be unique"] }, { status: 422 });
        }
        if (codes.some((code) => !LANGUAGE_CODE.test(code))) {
          return HttpResponse.json({ languages: ["code is invalid"] }, { status: 422 });
        }
      }
      Object.assign(space, body);
      clearRemovedFallbacks(space);
      return HttpResponse.json({ space: structuredClone(space) });
    },
  ),
);

const preconditions = {
  spaceHasLanguages(...languages: FakeLanguage[]) {
    return this.spaceWithIdHasLanguages(SPACE, ...languages);
  },
  spaceWithIdHasLanguages(id: string, ...languages: FakeLanguage[]) {
    const space: FakeSpace = {
      id: Number(id),
      name: `Space ${id}`,
      domain: "https://example.com/",
      default_lang_name: "English",
      languages: structuredClone(languages),
    };
    api.spaces.set(id, space);
    return space;
  },
  /** Someone else adds a language right after the run's first read of the space. */
  someoneAddsALanguageAfterTheFirstRead(added: FakeLanguage) {
    api.afterRead = (space, reads) => {
      if (reads === 1) {
        space.languages.push(added);
      }
    };
  },
  /** Someone else renames a language right after the run's first read of the space. */
  someoneRenamesALanguageAfterTheFirstRead(code: string, name: string) {
    api.afterRead = (space, reads) => {
      const changed = space.languages.find((entry) => entry.code === code);
      if (reads === 1 && changed) {
        changed.name = name;
      }
    };
  },
  /** Someone else changes the space's preview URL right after the run's first read. */
  someoneChangesThePreviewUrlAfterTheFirstRead() {
    api.afterRead = (space, reads) => {
      if (reads === 1) {
        space.domain = "https://changed.example.com/";
      }
    };
  },
  stderrIsATerminal() {
    const original = Object.getOwnPropertyDescriptor(process.stderr, "isTTY");
    Object.defineProperty(process.stderr, "isTTY", { value: true, configurable: true });
    cleanups.push(() => {
      Object.defineProperty(process.stderr, "isTTY", original ?? { value: undefined });
    });
  },
  stdinCarries(text: string) {
    vi.mocked(getStdinTarget).mockReturnValue("pipe");
    const stdin = Readable.from([text]);
    const original = Object.getOwnPropertyDescriptor(process, "stdin");
    Object.defineProperty(process, "stdin", { value: stdin, configurable: true });
    cleanups.push(() => {
      if (original) {
        Object.defineProperty(process, "stdin", original);
      }
    });
  },
};

const cleanups: (() => void)[] = [];
const stdoutWrites: string[] = [];

function stdoutLines(): Record<string, unknown>[] {
  return stdoutWrites
    .join("")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line));
}

function stderrErrors(): Record<string, unknown>[] {
  return vi
    .mocked(console.error)
    .mock.calls.map((args) => args.map(String).join(" "))
    .join("\n")
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line));
}

function run(...args: string[]) {
  return languagesCommand.parseAsync(["node", "test", ...args]);
}

const languagesOf = (id: string) => spaceOf(id)?.languages.map(({ code }) => code);

describe("languages command", () => {
  beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
  beforeEach(() => {
    resetLogger();
    resetReporter();
    api.spaces.clear();
    api.puts = [];
    api.afterRead = undefined;
    api.reads = 0;
    stdoutWrites.length = 0;
    process.exitCode = undefined;
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(process.stdout, "write").mockImplementation((chunk: unknown) => {
      stdoutWrites.push(String(chunk));
      return true;
    });
  });
  afterEach(() => {
    for (const cleanup of cleanups.splice(0).reverse()) {
      cleanup();
    }
    vi.restoreAllMocks();
    vi.mocked(getStdinTarget).mockReturnValue("terminal");
    vol.reset();
    server.resetHandlers();
    process.exitCode = undefined;
  });
  afterAll(() => server.close());

  describe("list", () => {
    it("should print one language per line, without the default language", async () => {
      preconditions.spaceHasLanguages(language("de", "German"), language("fr", "French"));

      await run("list", "--space", SPACE);

      expect(stdoutLines()).toEqual([
        { code: "de", name: "German", ai_translation_code: null },
        { code: "fr", name: "French", ai_translation_code: null },
      ]);
    });
  });

  describe("get", () => {
    it("should print the language a code names", async () => {
      preconditions.spaceHasLanguages(language("de", "German"), language("fr", "French"));

      await run("get", "fr", "--space", SPACE);

      expect(stdoutLines()).toEqual([{ code: "fr", name: "French", ai_translation_code: null }]);
    });

    it("should fail on a code the space doesn't have", async () => {
      preconditions.spaceHasLanguages(language("de", "German"));

      await run("get", "fr", "--space", SPACE);

      expect(process.exitCode).toBe(1);
      expect(stderrErrors()).toEqual([
        expect.objectContaining({ error: "No language matches the given code." }),
      ]);
    });
  });

  describe("create", () => {
    it("should add a language and leave the others as they are", async () => {
      const existing = [
        language("de", "German"),
        { ...language("fr", "French"), fallback_lang: null },
      ];
      preconditions.spaceHasLanguages(...existing);

      await run("create", "--set", "code=it", "--set", "name=Italian", "--space", SPACE);

      expect(spaceOf(SPACE)?.languages).toEqual([...existing, { code: "it", name: "Italian" }]);
      expect(stdoutLines()).toEqual([{ code: "it", action: "create" }]);
      expect(process.exitCode).toBeUndefined();
    });

    it("should write only the space's languages", async () => {
      preconditions.spaceHasLanguages(language("de", "German"));

      await run("create", "--set", "code=it", "--set", "name=Italian", "--space", SPACE);

      expect(api.puts.map(({ body }) => Object.keys(body))).toEqual([["languages"]]);
    });

    it("should skip a code the space has with --if-not-exists, so reruns pass", async () => {
      preconditions.spaceHasLanguages(language("de", "German"));

      await run(
        "create",
        "--set",
        "code=de",
        "--set",
        "name=Deutsch",
        "--if-not-exists",
        "--space",
        SPACE,
      );

      expect(api.puts).toEqual([]);
      expect(spaceOf(SPACE)?.languages).toEqual([language("de", "German")]);
      expect(stdoutLines()).toEqual([
        { code: "de", action: "skip", _skipped: true, _reason: "exists" },
      ]);
      expect(process.exitCode).toBeUndefined();
    });

    it("should fail on a code the space has, without writing", async () => {
      preconditions.spaceHasLanguages(language("de", "German"));

      await run("create", "--set", "code=de", "--set", "name=Deutsch", "--space", SPACE);

      expect(api.puts).toEqual([]);
      expect(process.exitCode).toBe(1);
      expect(stderrErrors()).toEqual([
        expect.objectContaining({ error: "A language with this code exists.", code: "de" }),
      ]);
      expect(stderrErrors()[0]).not.toHaveProperty("name");
    });

    it("should fail without a name before any request", async () => {
      preconditions.spaceHasLanguages();

      await run("create", "--set", "code=de", "--space", SPACE);

      expect(api.reads).toBe(0);
      expect(process.exitCode).toBe(2);
    });

    it("should copy every language piped from another space's list", async () => {
      preconditions.spaceWithIdHasLanguages(OTHER_SPACE, language("de", "German"));
      preconditions.spaceHasLanguages(language("de", "German"), language("fr", "French"));
      await run("list", "--space", SPACE);
      preconditions.stdinCarries(stdoutWrites.splice(0).join(""));

      await run("create", "--if-not-exists", "--space", OTHER_SPACE, "-");

      expect(languagesOf(OTHER_SPACE)).toEqual(["de", "fr"]);
      expect(stdoutLines()).toEqual([
        { code: "de", action: "skip", _skipped: true, _reason: "exists" },
        { code: "fr", action: "create" },
      ]);
    });

    it("should write each piped language on top of the ones written before it", async () => {
      preconditions.spaceHasLanguages(language("de", "German"));
      preconditions.stdinCarries(
        [language("fr", "French"), language("it", "Italian")]
          .map((line) => JSON.stringify(line))
          .join("\n"),
      );

      await run("create", "--space", SPACE, "-");

      expect(languagesOf(SPACE)).toEqual(["de", "fr", "it"]);
      expect(process.exitCode).toBeUndefined();
    });

    it("should show what a dry run would create, without writing", async () => {
      preconditions.spaceHasLanguages(language("de", "German"));

      await run(
        "create",
        "--set",
        "code=it",
        "--set",
        "name=Italian",
        "--dry-run",
        "--space",
        SPACE,
      );

      expect(api.puts).toEqual([]);
      expect(stdoutLines()).toEqual([
        {
          code: "it",
          action: "create",
          _dry_run: true,
          _diff: { code: { from: null, to: "it" }, name: { from: null, to: "Italian" } },
        },
      ]);
    });
  });

  describe("update", () => {
    it("should change one language and leave the others as they are", async () => {
      preconditions.spaceHasLanguages(
        language("de", "German"),
        language("de-at", "Austrian German"),
        language("fr", "French"),
      );

      await run("update", "de-at", "--set", "fallback_lang=de", "--space", SPACE);

      expect(spaceOf(SPACE)?.languages).toEqual([
        language("de", "German"),
        { ...language("de-at", "Austrian German"), fallback_lang: "de" },
        language("fr", "French"),
      ]);
      expect(stdoutLines()).toEqual([{ code: "de-at", action: "update" }]);
    });

    it("should refuse to change a code, before any request", async () => {
      preconditions.spaceHasLanguages(language("de", "German"));

      await run("update", "de", "--set", "code=de-de", "--space", SPACE);

      expect(api.reads).toBe(0);
      expect(process.exitCode).toBe(2);
    });

    it("should refuse to change a code in a dry run too", async () => {
      preconditions.spaceHasLanguages(language("de", "German"));

      await run("update", "de", "--set", "code=de-de", "--dry-run", "--space", SPACE);

      expect(stdoutLines()).toEqual([]);
      expect(process.exitCode).toBe(2);
    });

    it("should update a language piped with its code", async () => {
      preconditions.spaceHasLanguages(language("de", "German"));
      preconditions.stdinCarries(`${JSON.stringify(language("de", "Deutsch"))}\n`);

      await run("update", "-", "--space", SPACE);

      expect(api.spaces.get(SPACE)?.languages).toEqual([language("de", "Deutsch")]);
    });

    it("should name a language without a name that blocks the write", async () => {
      preconditions.spaceHasLanguages(
        { code: "de", ai_translation_code: null },
        language("fr", "French"),
      );

      await run("update", "fr", "--set", "name=Français", "--space", SPACE);

      expect(api.puts).toEqual([]);
      expect(process.exitCode).toBe(1);
      expect(stderrErrors()).toEqual([
        expect.objectContaining({ error: expect.stringContaining('"de"'), code: "fr" }),
      ]);
    });

    it("should give a language without a name its name", async () => {
      preconditions.spaceHasLanguages(
        { code: "de", ai_translation_code: null },
        language("fr", "French"),
      );

      await run("update", "de", "--set", "name=German", "--space", SPACE);

      expect(api.spaces.get(SPACE)?.languages).toEqual([
        language("de", "German"),
        language("fr", "French"),
      ]);
    });

    it("should skip a language the change leaves as it is", async () => {
      preconditions.spaceHasLanguages(language("de", "German"));

      await run("update", "de", "--set", "name=German", "--space", SPACE);

      expect(api.puts).toEqual([]);
      expect(stdoutLines()).toEqual([
        { code: "de", action: "skip", _skipped: true, _reason: "unchanged" },
      ]);
    });
  });

  describe("delete", () => {
    it("should remove one language and leave the others as they are", async () => {
      preconditions.spaceHasLanguages(
        language("de", "German"),
        language("fr", "French"),
        language("it", "Italian"),
      );

      await run("delete", "fr", "--yes", "--space", SPACE);

      expect(spaceOf(SPACE)?.languages).toEqual([
        language("de", "German"),
        language("it", "Italian"),
      ]);
      expect(stdoutLines()).toEqual([{ code: "fr", action: "delete" }]);
    });

    it("should name every language in the prompt before deleting several", async () => {
      preconditions.spaceHasLanguages(
        language("de", "German"),
        language("fr", "French"),
        language("it", "Italian"),
      );
      preconditions.stderrIsATerminal();
      vi.mocked(confirm).mockResolvedValue(true);

      await run("delete", "de", "it", "--space", SPACE);

      expect(vi.mocked(confirm).mock.calls[0][0].message).toBe(
        'Delete 2 languages: language "de", language "it"?',
      );
      expect(languagesOf(SPACE)).toEqual(["fr"]);
      expect(stdoutLines()).toEqual([
        { code: "de", action: "delete" },
        { code: "it", action: "delete" },
      ]);
    });

    it("should skip a code the space doesn't have with --if-exists, so reruns pass", async () => {
      preconditions.spaceHasLanguages(language("de", "German"));

      await run("delete", "fr", "--yes", "--if-exists", "--space", SPACE);

      expect(api.puts).toEqual([]);
      expect(process.exitCode).toBeUndefined();
      expect(stdoutLines()).toEqual([
        { code: "fr", action: "skip", _skipped: true, _reason: "not_found" },
      ]);
    });

    it("should delete every language piped in, including ones that fell back to a deleted one", async () => {
      preconditions.spaceHasLanguages(
        language("de", "German"),
        { ...language("de-at", "Austrian German"), fallback_lang: "de" },
        language("fr", "French"),
      );
      await run("list", "--space", SPACE);
      preconditions.stdinCarries(stdoutWrites.splice(0).join(""));

      await run("delete", "--yes", "--space", SPACE, "-");

      expect(languagesOf(SPACE)).toEqual([]);
      expect(process.exitCode).toBeUndefined();
    });
  });

  describe("a change by someone else during the run", () => {
    it("should keep a change to another language", async () => {
      preconditions.spaceHasLanguages(language("de", "German"));
      preconditions.someoneAddsALanguageAfterTheFirstRead(language("fr", "French"));

      await run("update", "de", "--set", "name=Deutsch", "--space", SPACE);

      expect(spaceOf(SPACE)?.languages).toEqual([
        language("de", "Deutsch"),
        language("fr", "French"),
      ]);
      expect(process.exitCode).toBeUndefined();
    });

    it("should fail the write when the same language changed, without writing", async () => {
      preconditions.spaceHasLanguages(language("de", "German"));
      preconditions.someoneRenamesALanguageAfterTheFirstRead("de", "Deutsch");

      await run("update", "de", "--set", "fallback_lang=en", "--space", SPACE);

      expect(api.puts).toEqual([]);
      expect(spaceOf(SPACE)?.languages).toEqual([language("de", "Deutsch")]);
      expect(process.exitCode).toBe(1);
      expect(stderrErrors()).toEqual([
        expect.objectContaining({
          error:
            "The language changed or was removed since this run last read it. Run the command again.",
        }),
      ]);
    });

    it("should not stop a write when only another setting of the space changed", async () => {
      preconditions.spaceHasLanguages(language("de", "German"));
      preconditions.someoneChangesThePreviewUrlAfterTheFirstRead();

      await run("delete", "de", "--yes", "--space", SPACE);

      expect(languagesOf(SPACE)).toEqual([]);
      expect(process.exitCode).toBeUndefined();
    });
  });
});
