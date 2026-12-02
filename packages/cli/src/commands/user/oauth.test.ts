import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";

import { inSeconds, seedOAuthSession } from "../../../test/oauth";
import { userCommand } from "./index";

vi.mock("node:fs");
vi.mock("node:fs/promises");
// The shared test setup mocks `session()` to a PAT session; these runs need the real OAuth
// session, its token provider, and the real Management API client.
vi.unmock("../../session");

const server = setupServer();

const preconditions = {
  refreshIsRejected() {
    server.use(
      http.post("https://mapi.storyblok.com/oauth/token", () =>
        HttpResponse.json({ error: "invalid_grant" }, { status: 400 }),
      ),
    );
  },
  tokenEndpointIsUnavailable() {
    server.use(
      http.post(
        "https://mapi.storyblok.com/oauth/token",
        () => new HttpResponse("Bad Gateway", { status: 502 }),
      ),
    );
  },
};

const terminalOutput = (): string =>
  [...vi.mocked(console.error).mock.calls, ...vi.mocked(console.warn).mock.calls].flat().join("\n");

const occurrences = (text: string, part: string): number => text.split(part).length - 1;

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterAll(() => server.close());

describe("user with an oauth session that cannot be renewed", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    process.env.STORYBLOK_OAUTH_CLIENT_ID = "cid";
    process.env.STORYBLOK_OAUTH_CLIENT_SECRET = "secret";
    seedOAuthSession({ tokens: { expires_at: inSeconds(-1) } });
  });
  afterEach(() => {
    server.resetHandlers();
    vi.restoreAllMocks();
    delete process.env.STORYBLOK_OAUTH_CLIENT_ID;
    delete process.env.STORYBLOK_OAUTH_CLIENT_SECRET;
  });

  it("should tell the user to log in again exactly once", async () => {
    preconditions.refreshIsRejected();

    await userCommand.parseAsync(["node", "test"]);

    expect(occurrences(terminalOutput(), "Your OAuth login has ended")).toBe(1);
    expect(process.exitCode).toBe(1);
  });

  it("should name a temporary token endpoint failure instead of a generic api error", async () => {
    preconditions.tokenEndpointIsUnavailable();

    await userCommand.parseAsync(["node", "test"]);

    const output = terminalOutput();
    expect(occurrences(output, "Storyblok could not renew the OAuth login (HTTP 502)")).toBe(1);
    expect(output).not.toContain("Error fetching data from the API");
    expect(process.exitCode).toBe(1);
  });
});
