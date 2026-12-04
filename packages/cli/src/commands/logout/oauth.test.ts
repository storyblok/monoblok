import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { vol } from "memfs";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";

import "../../index";
import { logoutCommand } from "./index";
import { seedOAuthSession } from "../../../test/oauth";
import { credentialsPath, oauthPath } from "../../credentials-file";
import { getUI } from "../../lib/ui";
import { OAUTH_CLIENT_ID, OAUTH_CLIENT_SECRET } from "../../lib/oauth/constants";

vi.mock("node:fs");
vi.mock("node:fs/promises");
// test/setup.ts mocks session() to a static PAT state; logout needs the real one.
vi.unmock("../../session");

const revokeRequests: URLSearchParams[] = [];
const server = setupServer(
  http.post("https://api-us.storyblok.com/oauth/revoke", async ({ request }) => {
    revokeRequests.push(new URLSearchParams(await request.text()));
    return new HttpResponse(null, { status: 200 });
  }),
);
beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterAll(() => server.close());

const captureOutput = () => ({
  ok: vi.spyOn(getUI(), "ok").mockImplementation(() => {}),
  warn: vi.spyOn(getUI(), "warn").mockImplementation(() => {}),
});

const logout = () => logoutCommand.parseAsync(["node", "test"]);

describe("logout with an OAuth login", () => {
  beforeEach(() => {
    vol.reset();
    server.resetHandlers();
    revokeRequests.length = 0;
    seedOAuthSession({ region: "us", tokens: { refresh_token: "sb_ort_x" } });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it("should revoke the login in its region with the CLI's client and delete it", async () => {
    const output = captureOutput();

    await logout();

    expect(revokeRequests.map((body) => Object.fromEntries(body))).toEqual([
      { token: "sb_ort_x", client_id: OAUTH_CLIENT_ID, client_secret: OAUTH_CLIENT_SECRET },
    ]);
    expect(vol.existsSync(oauthPath())).toBe(false);
    expect(output.ok).toHaveBeenCalledWith(expect.stringContaining("logged out"), true);
    expect(output.warn).not.toHaveBeenCalled();
  });

  it("should revoke the login another process renewed while logout waited for it", async () => {
    const lock = `${oauthPath()}.lock`;
    vol.mkdirSync(lock);
    captureOutput();

    const loggingOut = logout();
    await new Promise((resolve) => setTimeout(resolve, 20));
    seedOAuthSession({ region: "us", tokens: { refresh_token: "sb_ort_renewed" } });
    vol.rmdirSync(lock);
    await loggingOut;

    expect(revokeRequests.map((body) => body.get("token"))).toEqual(["sb_ort_renewed"]);
    expect(vol.existsSync(oauthPath())).toBe(false);
  });

  it("should still delete the login when Storyblok cannot revoke it", async () => {
    server.use(
      http.post(
        "https://api-us.storyblok.com/oauth/revoke",
        () => new HttpResponse(null, { status: 500 }),
      ),
    );
    const output = captureOutput();

    await logout();

    expect(vol.existsSync(oauthPath())).toBe(false);
    expect(output.warn).toHaveBeenCalledWith(
      "Removed the OAuth login from the CLI, but could not revoke it in Storyblok: Storyblok answered with HTTP 500. The login stays active in Storyblok.",
    );
    expect(output.ok).not.toHaveBeenCalled();
  });

  it("should name the OAuth login a removed personal access token took precedence over", async () => {
    vol.fromJSON({
      [credentialsPath()]: JSON.stringify({
        "api.storyblok.com": { login: "me@example.com", password: "pat", region: "eu" },
      }),
    });
    const output = captureOutput();

    await logout();

    expect(revokeRequests).toEqual([]);
    expect(output.ok).not.toHaveBeenCalled();
    expect(output.warn).toHaveBeenCalledOnce();
    expect(output.warn).toHaveBeenCalledWith(
      "The CLI is still logged in with an OAuth login. Run `storyblok logout` again to log out completely.",
    );
  });

  it("should tell the user to unset credential environment variables", async () => {
    vi.stubEnv("STORYBLOK_LOGIN", "me@example.com");
    vi.stubEnv("STORYBLOK_TOKEN", "pat");
    vi.stubEnv("STORYBLOK_REGION", "eu");
    const output = captureOutput();

    await logout();

    expect(output.ok).not.toHaveBeenCalled();
    expect(output.warn).toHaveBeenLastCalledWith(
      expect.stringMatching(/`STORYBLOK_REGION` environment variables.*Unset/),
    );
  });
});
