import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { vol } from "memfs";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";

import "../../index";
import { loginCommand } from "./index";
import { readOAuthSession } from "../../lib/oauth/store";
import { getUI } from "../../lib/ui";
import { select } from "@inquirer/prompts";
import { startCallbackServer } from "../../lib/oauth/server";
import { session } from "../../session";
import { loggedOutSessionState } from "../../../test/setup";

vi.mock("node:fs");
vi.mock("node:fs/promises");
// Avoid opening a real browser and a real socket in tests.
vi.mock("open", () => ({ default: vi.fn(async () => undefined) }));
vi.mock("@inquirer/prompts", () => ({ select: vi.fn() }));
vi.mock("../../lib/oauth/server", () => ({
  startCallbackServer: vi.fn(async () => ({ callback: Promise.resolve({ code: "auth-code" }) })),
}));

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

describe("login --oauth", () => {
  beforeEach(async () => {
    vol.reset();
    // The shared test session mock defaults to a logged-in state; reset it so the login
    // command's "already logged in" guard does not short-circuit the oauth flow.
    vi.mocked(session().initializeSession).mockImplementation(async () => {
      session().state = loggedOutSessionState();
    });
    process.env.STORYBLOK_OAUTH_CLIENT_ID = "cid";
    process.env.STORYBLOK_OAUTH_CLIENT_SECRET = "secret";
  });

  afterEach(() => {
    delete process.env.STORYBLOK_OAUTH_CLIENT_ID;
    delete process.env.STORYBLOK_OAUTH_CLIENT_SECRET;
  });

  it("should complete the oauth flow and persist tokens and spaces", async () => {
    server.use(
      http.post("https://mapi.storyblok.com/oauth/token", () =>
        HttpResponse.json({
          access_token: "sb_oat_x",
          refresh_token: "sb_ort_x",
          token_type: "bearer",
          expires_in: 900,
          scope: "stories:read offline_access",
        }),
      ),
      // The grant introspection payload is nested under a `grant` root key.
      http.get("https://mapi.storyblok.com/v1/oauth/grant", () =>
        HttpResponse.json({
          grant: {
            scopes: ["stories:read", "offline_access"],
            spaces: [{ id: 99, region: "eu" }],
          },
        }),
      ),
    );

    await loginCommand.parseAsync(["node", "test", "--oauth", "--region", "eu"]);

    expect(await readOAuthSession()).toMatchObject({
      region: "eu",
      tokens: { access_token: "sb_oat_x" },
      spaces: [{ id: 99, region: "eu" }],
    });
  });

  it("should report the granted permissions and that a grant without a space list covers all spaces", async () => {
    const output = vi.spyOn(console, "error").mockImplementation(() => {});
    server.use(
      http.post("https://mapi.storyblok.com/oauth/token", () =>
        HttpResponse.json({
          access_token: "sb_oat_x",
          refresh_token: "sb_ort_x",
          token_type: "bearer",
          expires_in: 900,
        }),
      ),
      http.get("https://mapi.storyblok.com/v1/oauth/grant", () =>
        HttpResponse.json({
          grant: {
            scopes: ["stories:read", "offline_access"],
            app: { client_id: "cid", name: "Storyblok CLI" },
            spaces: [],
          },
        }),
      ),
    );

    await loginCommand.parseAsync(["node", "test", "--oauth", "--region", "eu"]);

    const rendered = output.mock.calls.flat().join("\n");
    expect(rendered).toContain("Granted permissions: stories:read, offline_access");
    expect(rendered).toContain("Authorized spaces: all spaces");
    output.mockRestore();
  });

  const grantScopes = (scopes: string[]) => [
    http.post("https://mapi.storyblok.com/oauth/token", () =>
      HttpResponse.json({
        access_token: "sb_oat_x",
        ...(scopes.includes("offline_access") ? { refresh_token: "sb_ort_x" } : {}),
        token_type: "bearer",
        expires_in: 900,
        scope: scopes.join(" "),
      }),
    ),
    http.get("https://mapi.storyblok.com/v1/oauth/grant", () =>
      HttpResponse.json({
        grant: {
          scopes,
          spaces: [],
        },
      }),
    ),
  ];

  it("should warn that the session ends soon when the consent left out offline access", async () => {
    server.use(...grantScopes(["stories:read"]));
    const warn = vi.spyOn(getUI(), "warn").mockImplementation(() => {});

    await loginCommand.parseAsync(["node", "test", "--oauth", "--region", "eu"]);

    const warnings = warn.mock.calls.flat().join("\n");
    expect(warnings).toContain("15 minutes");
    expect(warnings).toContain("storyblok logout");
    warn.mockRestore();
  });

  it("should not warn about the session length when the consent kept offline access", async () => {
    server.use(...grantScopes(["stories:read", "offline_access"]));
    const warn = vi.spyOn(getUI(), "warn").mockImplementation(() => {});

    await loginCommand.parseAsync(["node", "test", "--oauth", "--region", "eu"]);

    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("should print the granted permissions and spaces without terminal control sequences", async () => {
    server.use(
      http.post("https://mapi.storyblok.com/oauth/token", () =>
        HttpResponse.json({
          access_token: "sb_oat_x",
          refresh_token: "sb_ort_x",
          token_type: "bearer",
          expires_in: 900,
        }),
      ),
      http.get("https://mapi.storyblok.com/v1/oauth/grant", () =>
        HttpResponse.json({
          grant: {
            scopes: ["stories:read\u001b[2J", "offline_access"],
            spaces: [{ id: 99, region: "eu\u001b]0;title\u0007" }],
          },
        }),
      ),
    );
    const ok = vi.spyOn(getUI(), "ok").mockImplementation(() => {});

    await loginCommand.parseAsync(["node", "test", "--oauth", "--region", "eu"]);

    const printed = ok.mock.calls.flat().join("\n");
    expect(printed).toContain("stories:read, offline_access");
    expect(printed).toContain("99 (eu)");
    expect(printed).not.toContain("\u001b");
    ok.mockRestore();
  });

  describe("in a CI environment", () => {
    afterEach(() => {
      vi.unstubAllEnvs();
      vi.restoreAllMocks();
    });

    it("should point to a token login and still log in", async () => {
      vi.stubEnv("CI", "true");
      server.use(...grantScopes(["stories:read", "offline_access"]));
      const info = vi.spyOn(getUI(), "info");

      await loginCommand.parseAsync(["node", "test", "--oauth", "--region", "eu"]);

      expect(info.mock.calls.flat().join("\n")).toContain(
        "storyblok login --token <token> --region eu",
      );
      expect(await readOAuthSession()).toMatchObject({
        region: "eu",
        tokens: { access_token: "sb_oat_x" },
      });
    });

    it("should not point to a token login outside CI", async () => {
      vi.stubEnv("CI", "");
      server.use(...grantScopes(["stories:read", "offline_access"]));
      const info = vi.spyOn(getUI(), "info");

      await loginCommand.parseAsync(["node", "test", "--oauth", "--region", "eu"]);

      expect(info.mock.calls.flat().join("\n")).not.toContain("storyblok login --token");
    });
  });

  it("should say how long it waits for the browser and how to cancel", async () => {
    server.use(
      http.post("https://mapi.storyblok.com/oauth/token", () =>
        HttpResponse.json({ error: "invalid_grant" }, { status: 400 }),
      ),
    );
    vi.spyOn(console, "error").mockImplementation(() => {});
    const info = vi.spyOn(getUI(), "info");

    await loginCommand.parseAsync(["node", "test", "--oauth", "--region", "eu"]);

    expect(info.mock.calls.flat().join("\n")).toMatch(/waiting .*5 minutes.*Ctrl\+C/is);
    vi.restoreAllMocks();
  });

  it("should reject --oauth combined with --token instead of silently ignoring one", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});

    await loginCommand.parseAsync(["node", "test", "--oauth", "--token", "pat", "--region", "eu"]);

    expect(errors.mock.calls.flat().join("\n")).toContain("two different login methods");
    // Neither method may have run.
    expect(await readOAuthSession()).toBeUndefined();
    errors.mockRestore();
  });

  describe("without --region", () => {
    const setInteractive = (interactive: boolean): void => {
      Object.defineProperty(process.stdin, "isTTY", { value: interactive, configurable: true });
      Object.defineProperty(process.stderr, "isTTY", { value: interactive, configurable: true });
    };
    const loginSucceedsIn = (host: string) => [
      http.post(`https://${host}/oauth/token`, () =>
        HttpResponse.json({
          access_token: "sb_oat_x",
          refresh_token: "sb_ort_x",
          token_type: "bearer",
          expires_in: 900,
        }),
      ),
      http.get(`https://${host}/v1/oauth/grant`, () =>
        HttpResponse.json({
          grant: {
            scopes: ["stories:read", "offline_access"],
            spaces: [],
          },
        }),
      ),
    ];

    afterEach(() => {
      setInteractive(false);
      vi.mocked(select).mockReset();
      vi.restoreAllMocks();
    });

    it("should ask for the region in an interactive terminal", async () => {
      setInteractive(true);
      vi.mocked(select).mockResolvedValueOnce("us");
      server.use(...loginSucceedsIn("api-us.storyblok.com"));

      await loginCommand.parseAsync(["node", "test", "--oauth"]);

      expect(select).toHaveBeenCalledTimes(1);
      expect(await readOAuthSession()).toMatchObject({
        region: "us",
        tokens: { access_token: "sb_oat_x" },
      });
    });

    it("should say what the region decides and offer only the regions one login covers", async () => {
      setInteractive(true);
      vi.mocked(select).mockResolvedValueOnce("eu");
      server.use(...loginSucceedsIn("mapi.storyblok.com"));

      await loginCommand.parseAsync(["node", "test", "--oauth"]);

      const prompt = vi.mocked(select).mock.calls[0][0];
      expect(prompt.message).toMatch(/new spaces/i);
      expect(prompt.message).toContain("Europe, United States, Canada, and Australia");
      expect(prompt.choices.map((choice) => (choice as { value: string }).value)).toEqual([
        "eu",
        "us",
        "ca",
        "ap",
      ]);
    });

    it("should log in to Europe without asking and say so outside an interactive terminal", async () => {
      setInteractive(false);
      server.use(...loginSucceedsIn("mapi.storyblok.com"));
      const info = vi.spyOn(getUI(), "info");

      await loginCommand.parseAsync(["node", "test", "--oauth"]);

      expect(select).not.toHaveBeenCalled();
      expect(await readOAuthSession()).toMatchObject({
        region: "eu",
        tokens: { access_token: "sb_oat_x" },
      });
      expect(info.mock.calls.flat().join("\n")).toMatch(/Europe \(eu\).*--region/s);
    });
  });

  describe("in China", () => {
    it("should point to a personal access token before opening the browser, even with an OAuth app from the environment", async () => {
      const errors = vi.spyOn(console, "error").mockImplementation(() => {});
      vi.mocked(startCallbackServer).mockClear();

      await loginCommand.parseAsync(["node", "test", "--oauth", "--region", "cn"]);

      expect(startCallbackServer).not.toHaveBeenCalled();
      expect(errors.mock.calls.flat().join("\n")).toContain(
        "storyblok login --token <token> --region cn",
      );
      errors.mockRestore();
    });
  });
});
