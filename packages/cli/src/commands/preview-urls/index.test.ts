import { Readable } from "node:stream";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { vol } from "memfs";
import { getStdinTarget } from "../../lib/ui/stream-target";
import { resetLogger } from "../../lib/logger/logger";
import { resetReporter } from "../../lib/reporter/reporter";
import { previewUrlsCommand } from ".";

vi.mock("../../lib/config/helpers", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/config/helpers")>()),
  loadConfigLayers: vi.fn(async () => []),
}));

vi.mock("../../lib/ui/stream-target", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/ui/stream-target")>()),
  getStdinTarget: vi.fn(() => "terminal"),
}));

const SPACE = "12345";
const HTTP_URL = /^https?:\/\/\S+$/;

interface FakePreviewUrl {
  name: string;
  location: string;
}

interface FakeSpace {
  id: number;
  domain: string;
  environments: FakePreviewUrl[];
}

interface SpaceBody {
  space: Partial<FakeSpace>;
}

/** A space behind the Management API. A write replaces each array it sends, as the API does. */
const api = {
  space: undefined as FakeSpace | undefined,
  puts: [] as Partial<FakeSpace>[],
  afterRead: undefined as ((space: FakeSpace, reads: number) => void) | undefined,
  reads: 0,
};

const previewUrl = (name: string, location: string): FakePreviewUrl => ({ name, location });

const server = setupServer(
  http.get(`https://mapi.storyblok.com/v1/spaces/${SPACE}`, () => {
    if (!api.space) {
      return HttpResponse.json({ error: "Not found" }, { status: 404 });
    }
    const response = HttpResponse.json({ space: structuredClone(api.space) });
    api.reads += 1;
    api.afterRead?.(api.space, api.reads);
    return response;
  }),
  http.put<never, SpaceBody>(
    `https://mapi.storyblok.com/v1/spaces/${SPACE}`,
    async ({ request }) => {
      if (!api.space) {
        return HttpResponse.json({ error: "Not found" }, { status: 404 });
      }
      const { space: body } = await request.json();
      api.puts.push(body);
      if (body.environments?.some(({ location }) => !HTTP_URL.test(location))) {
        return HttpResponse.json(
          { environments: ["location is not a valid domain"] },
          { status: 422 },
        );
      }
      Object.assign(api.space, body);
      return HttpResponse.json({ space: structuredClone(api.space) });
    },
  ),
);

const preconditions = {
  spaceHasPreviewUrls(...previewUrls: FakePreviewUrl[]) {
    api.space = {
      id: Number(SPACE),
      domain: "https://www.example.com/",
      environments: structuredClone(previewUrls),
    };
  },
  someoneAddsAPreviewUrlAfterTheFirstRead(added: FakePreviewUrl) {
    api.afterRead = (space, reads) => {
      if (reads === 1) {
        space.environments.push(added);
      }
    };
  },
  someoneRenamesAPreviewUrlAfterTheFirstRead(name: string, renamed: FakePreviewUrl) {
    api.afterRead = (space, reads) => {
      if (reads === 1) {
        const index = space.environments.findIndex((entry) => entry.name === name);
        space.environments[index] = renamed;
      }
    };
  },
  someoneRenamesAPreviewUrlAndRemovesAnotherAfterTheFirstRead(
    name: string,
    renamed: FakePreviewUrl,
    removed: FakePreviewUrl,
  ) {
    api.afterRead = (space, reads) => {
      if (reads === 1) {
        space.environments = space.environments
          .filter((entry) => entry.location !== removed.location)
          .map((entry) => (entry.name === name ? renamed : entry));
      }
    };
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
  return previewUrlsCommand.parseAsync(["node", "test", ...args]);
}

const previewUrlsOfTheSpace = () => api.space?.environments;

describe("preview-urls command", () => {
  beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
  beforeEach(() => {
    resetLogger();
    resetReporter();
    api.space = undefined;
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

  it("should list the preview URLs, without the space's default preview URL", async () => {
    preconditions.spaceHasPreviewUrls(previewUrl("Staging", "https://staging.example.com/"));

    await run("list", "--space", SPACE);

    expect(stdoutLines()).toEqual([{ name: "Staging", location: "https://staging.example.com/" }]);
  });

  describe("create", () => {
    it("should add a preview URL and leave the others as they are", async () => {
      const staging = previewUrl("Staging", "https://staging.example.com/");
      preconditions.spaceHasPreviewUrls(staging);

      await run(
        "create",
        "-s",
        SPACE,
        "--set",
        "name=PR",
        "--set",
        "location=https://pr-482.preview.example.com/",
        "--if-not-exists",
      );

      expect(previewUrlsOfTheSpace()).toEqual([
        staging,
        previewUrl("PR", "https://pr-482.preview.example.com/"),
      ]);
      expect(stdoutLines()).toEqual([{ name: "PR", action: "create" }]);
    });

    it("should skip a name the space has with --if-not-exists, so reruns pass", async () => {
      const pr = previewUrl("PR", "https://pr-482.preview.example.com/");
      preconditions.spaceHasPreviewUrls(pr);

      await run(
        "create",
        "-s",
        SPACE,
        "--set",
        "name=PR",
        "--set",
        "location=https://pr-483.preview.example.com/",
        "--if-not-exists",
      );

      expect(api.puts).toEqual([]);
      expect(previewUrlsOfTheSpace()).toEqual([pr]);
      expect(process.exitCode).toBeUndefined();
    });

    it("should fail on a name the space has, without writing", async () => {
      preconditions.spaceHasPreviewUrls(previewUrl("PR", "https://pr-482.preview.example.com/"));

      await run(
        "create",
        "-s",
        SPACE,
        "--set",
        "name=PR",
        "--set",
        "location=https://pr-483.preview.example.com/",
      );

      expect(api.puts).toEqual([]);
      expect(process.exitCode).toBe(1);
      expect(stderrErrors()).toEqual([
        expect.objectContaining({ error: "A preview URL with this name exists.", name: "PR" }),
      ]);
    });

    it("should report the Management API's error for a location it rejects", async () => {
      preconditions.spaceHasPreviewUrls();

      await run("create", "-s", SPACE, "--set", "name=PR", "--set", "location=pr-482");

      expect(previewUrlsOfTheSpace()).toEqual([]);
      expect(process.exitCode).toBe(1);
      expect(stderrErrors()).toEqual([
        expect.objectContaining({
          status: 422,
          details: { environments: ["location is not a valid domain"] },
        }),
      ]);
    });

    it("should copy preview URLs piped in, each on top of the ones before it", async () => {
      preconditions.spaceHasPreviewUrls();
      preconditions.stdinCarries(
        [
          previewUrl("Staging", "https://staging.example.com/"),
          previewUrl("QA", "https://qa.example.com/"),
        ]
          .map((line) => JSON.stringify(line))
          .join("\n"),
      );

      await run("create", "-s", SPACE, "-");

      expect(previewUrlsOfTheSpace()?.map(({ name }) => name)).toEqual(["Staging", "QA"]);
    });
  });

  describe("update", () => {
    it("should point one preview URL to a new address and leave the others as they are", async () => {
      preconditions.spaceHasPreviewUrls(
        previewUrl("Staging", "https://staging.example.com/"),
        previewUrl("QA", "https://qa.example.com/"),
      );

      await run("update", "Staging", "-s", SPACE, "--set", "location=https://new.example.com/");

      expect(previewUrlsOfTheSpace()).toEqual([
        previewUrl("Staging", "https://new.example.com/"),
        previewUrl("QA", "https://qa.example.com/"),
      ]);
      expect(stdoutLines()).toEqual([{ name: "Staging", action: "update" }]);
    });

    it("should rename a preview URL", async () => {
      preconditions.spaceHasPreviewUrls(previewUrl("Staging", "https://staging.example.com/"));

      await run("update", "Staging", "-s", SPACE, "--set", "name=QA");

      expect(previewUrlsOfTheSpace()).toEqual([previewUrl("QA", "https://staging.example.com/")]);
      expect(stdoutLines()).toEqual([{ name: "QA", action: "update" }]);
    });
  });

  describe("delete", () => {
    it("should remove one preview URL and leave the others as they are", async () => {
      preconditions.spaceHasPreviewUrls(
        previewUrl("Staging", "https://staging.example.com/"),
        previewUrl("PR", "https://pr-482.preview.example.com/"),
      );

      await run("delete", "PR", "--yes", "-s", SPACE);

      expect(previewUrlsOfTheSpace()).toEqual([
        previewUrl("Staging", "https://staging.example.com/"),
      ]);
    });

    it("should skip a name the space doesn't have with --if-exists, so reruns pass", async () => {
      preconditions.spaceHasPreviewUrls();

      await run("delete", "PR", "--yes", "--if-exists", "-s", SPACE);

      expect(api.puts).toEqual([]);
      expect(process.exitCode).toBeUndefined();
      expect(stdoutLines()).toEqual([
        { name: "PR", action: "skip", _skipped: true, _reason: "not_found" },
      ]);
    });
  });

  describe("preview URLs that share a name", () => {
    it("should refuse to pick one, listing them", async () => {
      preconditions.spaceHasPreviewUrls(
        previewUrl("PR", "https://pr-1.example.com/"),
        previewUrl("PR", "https://pr-2.example.com/"),
      );

      await run("delete", "PR", "--yes", "-s", SPACE);

      expect(api.puts).toEqual([]);
      expect(process.exitCode).toBe(1);
      const [error] = stderrErrors();
      expect(error.error).toContain("2 preview URLs share the name.");
      expect(error.error).toContain("https://pr-1.example.com/");
      expect(error.error).toContain("https://pr-2.example.com/");
    });

    it("should still write the other preview URLs, keeping both duplicates", async () => {
      const duplicates = [
        previewUrl("PR", "https://pr-1.example.com/"),
        previewUrl("PR", "https://pr-2.example.com/"),
      ];
      preconditions.spaceHasPreviewUrls(...duplicates, previewUrl("QA", "https://qa.example.com/"));

      await run("delete", "QA", "--yes", "-s", SPACE);

      expect(previewUrlsOfTheSpace()).toEqual(duplicates);
    });
  });

  it("should keep a preview URL someone else adds during the run", async () => {
    preconditions.spaceHasPreviewUrls(previewUrl("Staging", "https://staging.example.com/"));
    preconditions.someoneAddsAPreviewUrlAfterTheFirstRead(
      previewUrl("QA", "https://qa.example.com/"),
    );

    await run("delete", "Staging", "--yes", "-s", SPACE);

    expect(previewUrlsOfTheSpace()).toEqual([previewUrl("QA", "https://qa.example.com/")]);
    expect(process.exitCode).toBeUndefined();
  });

  it("should fail a piped preview URL that was removed, not change one someone else gave its name", async () => {
    const staging = previewUrl("Staging", "https://staging.example.com/");
    const pr = previewUrl("PR", "https://pr-1.preview.example.com/");
    const othersPr = previewUrl("PR", "https://pr-2.preview.example.com/");
    preconditions.spaceHasPreviewUrls(previewUrl("QA", "https://qa.example.com/"), staging, pr);
    preconditions.someoneRenamesAPreviewUrlAndRemovesAnotherAfterTheFirstRead("QA", othersPr, pr);
    preconditions.stdinCarries(`${JSON.stringify(staging)}\n${JSON.stringify(pr)}\n`);

    await run("delete", "-", "--yes", "-s", SPACE);

    expect(previewUrlsOfTheSpace()).toEqual([othersPr]);
    expect(process.exitCode).toBe(1);
  });

  it("should delete the piped preview URL, not one someone else gives its name during the run", async () => {
    const staging = previewUrl("Staging", "https://staging.example.com/");
    const pr = previewUrl("PR", "https://pr-1.preview.example.com/");
    const othersPr = previewUrl("PR", "https://pr-2.preview.example.com/");
    preconditions.spaceHasPreviewUrls(previewUrl("QA", "https://qa.example.com/"), staging, pr);
    preconditions.someoneRenamesAPreviewUrlAfterTheFirstRead("QA", othersPr);
    preconditions.stdinCarries(`${JSON.stringify(staging)}\n${JSON.stringify(pr)}\n`);

    await run("delete", "-", "--yes", "-s", SPACE);

    expect(previewUrlsOfTheSpace()).toEqual([othersPr]);
  });
});
