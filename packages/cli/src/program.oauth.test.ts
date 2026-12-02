// How the shared preAction hook sets up an OAuth login (see program.ts).
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { vol } from "memfs";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { inSeconds, seedOAuthSession } from "../test/oauth";
import { credentialsPath, oauthPath } from "./credentials-file";

vi.mock("node:fs");
vi.mock("node:fs/promises");
// test/setup.ts mocks session() to a static PAT state; these tests load the real one from disk.
vi.unmock("./session");
vi.mock("./api", () => ({ getMapiClient: vi.fn() }));

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const storePat = (): void => {
  vol.fromJSON({
    [credentialsPath()]: JSON.stringify({
      "api.storyblok.com": { login: "me@example.com", password: "pat-token", region: "eu" },
    }),
  });
};

const setEnvPat = (): void => {
  process.env.STORYBLOK_LOGIN = "me@example.com";
  process.env.STORYBLOK_TOKEN = "pat-token";
  process.env.STORYBLOK_REGION = "eu";
};

const runCommand = async (name = "oauth-test"): Promise<{ ran: boolean }> => {
  const { getProgram } = await import("./program");
  const program = getProgram();
  const result = { ran: false };
  program.command(name).action(() => {
    result.ran = true;
  });
  await program.parseAsync(["node", "test", name]);
  return result;
};

const warnings = async () => {
  const { getUI } = await import("./lib/ui");
  return vi.spyOn(getUI(), "warn").mockImplementation(() => {});
};

describe("program preAction with an OAuth login", () => {
  beforeEach(() => {
    vol.reset();
    vi.resetModules();
    vi.clearAllMocks();
    delete process.env.STORYBLOK_LOGIN;
    delete process.env.STORYBLOK_TOKEN;
    delete process.env.STORYBLOK_REGION;
  });

  it("should hand the API client a token provider without renewing the token up front", async () => {
    seedOAuthSession({ region: "us", tokens: { expires_at: inSeconds(-1) } });
    let tokenRequests = 0;
    server.use(
      http.post("https://api-us.storyblok.com/oauth/token", () => {
        tokenRequests++;
        return HttpResponse.json({ error: "invalid_grant" }, { status: 400 });
      }),
    );

    const { ran } = await runCommand();

    const { getMapiClient } = await import("./api");
    expect(getMapiClient).toHaveBeenCalledWith({
      oauthToken: expect.any(Function),
      region: "us",
    });
    expect(ran).toBe(true);
    expect(tokenRequests).toBe(0);
  });

  describe("when a personal access token takes precedence", () => {
    it("should tell the user to log out to use the OAuth login", async () => {
      seedOAuthSession();
      storePat();
      const warn = await warnings();

      await runCommand();

      expect(warn).toHaveBeenCalledOnce();
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining("Run `storyblok logout` to use the OAuth login"),
      );
    });

    it("should tell the user to unset the environment variables to use the OAuth login", async () => {
      seedOAuthSession();
      setEnvPat();
      const warn = await warnings();

      await runCommand();

      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining("Unset those variables to use the OAuth login"),
      );
    });

    it("should not warn without an OAuth login", async () => {
      storePat();
      const warn = await warnings();

      await runCommand();

      expect(warn).not.toHaveBeenCalled();
    });

    it.each([
      ["a stored", storePat],
      ["an environment", setEnvPat],
    ])("should run a command with %s token when oauth.json cannot be read", async (_, setUpPat) => {
      setUpPat();
      vol.fromJSON({ [`${oauthPath()}/entry`]: "" });
      const warn = await warnings();

      const { ran } = await runCommand();

      expect(ran).toBe(true);
      expect(warn).not.toHaveBeenCalled();
    });
  });
});

describe("program preAction OAuth region reconciliation", () => {
  beforeEach(() => {
    vol.reset();
    vi.resetModules();
    vi.clearAllMocks();
    delete process.env.STORYBLOK_LOGIN;
    delete process.env.STORYBLOK_TOKEN;
    delete process.env.STORYBLOK_REGION;
  });
  afterEach(() => vol.reset());

  it("should refuse to run against a region the OAuth login does not cover", async () => {
    seedOAuthSession();

    const { getProgram } = await import("./program");
    const program = getProgram();
    let actionRan = false;
    program.command("oauth-test-region-mismatch").action(() => {
      actionRan = true;
    });

    await expect(
      program.parseAsync(["node", "test", "--region", "cn", "oauth-test-region-mismatch"]),
    ).rejects.toThrow(/but region China \(cn\) was requested/);
    expect(actionRan).toBe(false);
  });

  it("should not reach the API with the wrong region's credential when the region is refused", async () => {
    seedOAuthSession();

    const { getProgram } = await import("./program");
    const program = getProgram();
    program.command("oauth-test-region-no-client").action(() => {});

    await expect(
      program.parseAsync(["node", "test", "--region", "cn", "oauth-test-region-no-client"]),
    ).rejects.toThrow();

    const { getMapiClient } = await import("./api");
    expect(getMapiClient).not.toHaveBeenCalled();
  });

  it("should keep the session for a region its grant also covers", async () => {
    seedOAuthSession();

    const { getProgram } = await import("./program");
    const program = getProgram();
    let actionRan = false;
    program.command("oauth-test-region-shared-grant").action(() => {
      actionRan = true;
    });

    await program.parseAsync(["node", "test", "--region", "us", "oauth-test-region-shared-grant"]);

    expect(actionRan).toBe(true);
  });

  it("should use the login's region when no region is requested", async () => {
    seedOAuthSession();

    const { getProgram } = await import("./program");
    const program = getProgram();
    program.command("oauth-test-region-default").action(() => {});

    await program.parseAsync(["node", "test", "oauth-test-region-default"]);

    const { getMapiClient } = await import("./api");
    expect(getMapiClient).toHaveBeenCalledWith(
      expect.objectContaining({ oauthToken: expect.any(Function), region: "eu" }),
    );
  });

  it("should let create apply a region the OAuth login does not cover to the project", async () => {
    seedOAuthSession();

    const { getProgram } = await import("./program");
    const program = getProgram();
    let actionRan = false;
    program
      .command("create")
      .option("-r, --region <region>")
      .action(() => {
        actionRan = true;
      });

    await program.parseAsync(["node", "test", "create", "--region", "cn"]);

    expect(actionRan).toBe(true);
    const { getMapiClient } = await import("./api");
    expect(getMapiClient).toHaveBeenCalledWith(expect.objectContaining({ region: "eu" }));
  });

  it("should let login pick a region the current session does not cover", async () => {
    seedOAuthSession();

    const { getProgram } = await import("./program");
    const program = getProgram();
    let actionRan = false;
    program.command("login").action(() => {
      actionRan = true;
    });

    await program.parseAsync(["node", "test", "--region", "us", "login"]);

    expect(actionRan).toBe(true);
  });
});
