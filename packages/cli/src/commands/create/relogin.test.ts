import { describe, expect, it, vi } from "vitest";
import { vol } from "memfs";
import { confirm } from "@inquirer/prompts";

import { createCommand } from "./";
import { fetchBlueprintRepositories, handleEnvFileCreation } from "./actions";
import { createSpace } from "../spaces";
import { getUser } from "../user/actions";
import { performInteractiveLogin } from "../login/helpers";
import { credentialsPath } from "../../credentials-file";
import { seedOAuthSession } from "../../../test/oauth";
import { handleAPIError, setCredentialContext } from "../../utils";
import { FetchError } from "../../utils/fetch";

vi.mock("node:fs");
vi.mock("node:fs/promises");
// test/setup.ts mocks session() to a static PAT state; the re-login needs the real one.
vi.unmock("../../session");

vi.mock("./actions", () => ({
  generateProject: vi.fn(),
  handleEnvFileCreation: vi.fn(),
  generateSpaceUrl: vi.fn(),
  openSpaceInBrowser: vi.fn(),
  fetchBlueprintRepositories: vi.fn(),
}));
vi.mock("../spaces", () => ({ createSpace: vi.fn() }));
vi.mock("../user/actions", () => ({ getUser: vi.fn() }));
vi.mock("../login/helpers", () => ({ performInteractiveLogin: vi.fn() }));
vi.mock("@inquirer/prompts", () => ({ input: vi.fn(), select: vi.fn(), confirm: vi.fn() }));
vi.mock("../../lib/ui", () => {
  const ui = {
    ok: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    title: vi.fn(),
    br: vi.fn(),
    createSpinner: vi.fn(() => ({ succeed: vi.fn(), failed: vi.fn(), elapsedTime: 0 })),
  };
  return { getUI: () => ui, stderrPromptContext: { output: process.stderr } };
});

const preconditions = {
  hasDeadStoredToken(region = "eu") {
    vol.fromJSON({
      [credentialsPath()]: JSON.stringify({
        "api.storyblok.com": { login: "me@example.com", password: "dead-token", region },
      }),
    });
  },
  logsInWithOAuthAtThePrompt() {
    vi.mocked(confirm).mockResolvedValue(true);
    vi.mocked(performInteractiveLogin).mockImplementation(async () => {
      seedOAuthSession({ region: "eu" });
      return { authType: "oauth", region: "eu" };
    });
  },
  rejectsStoredTokenButAcceptsOAuth() {
    vi.mocked(getUser).mockImplementation(async (credential) => {
      if (typeof credential === "string" || "personalAccessToken" in credential) {
        throw new Error("Unauthorized");
      }
      return { id: 1, has_org: false, has_partner: false } as Awaited<ReturnType<typeof getUser>>;
    });
  },
};

describe("create re-login after a rejected stored token", () => {
  it("should use the new OAuth login instead of the rejected stored token", async () => {
    vol.reset();
    preconditions.hasDeadStoredToken();
    preconditions.logsInWithOAuthAtThePrompt();
    preconditions.rejectsStoredTokenButAcceptsOAuth();
    vi.mocked(fetchBlueprintRepositories).mockResolvedValue([
      {
        name: "React",
        value: "react",
        template: "",
        location: "",
        description: "",
        updated_at: "",
      },
    ]);

    await createCommand.parseAsync(["node", "test", "my-project", "--template", "react"]);

    expect(getUser).toHaveBeenLastCalledWith({ oauthToken: expect.any(Function) }, "eu");
    expect(vol.readFileSync(credentialsPath(), "utf8")).not.toContain("dead-token");
  });

  it("should scaffold the project for the new OAuth login's region", async () => {
    vol.reset();
    preconditions.hasDeadStoredToken("us");
    preconditions.logsInWithOAuthAtThePrompt();
    preconditions.rejectsStoredTokenButAcceptsOAuth();
    vi.mocked(fetchBlueprintRepositories).mockResolvedValue([
      {
        name: "React",
        value: "react",
        template: "",
        location: "",
        description: "",
        updated_at: "",
      },
    ]);
    vi.mocked(createSpace).mockResolvedValue({ id: 7, first_token: "space-token" } as Awaited<
      ReturnType<typeof createSpace>
    >);

    await createCommand.parseAsync(["node", "test", "my-project", "--template", "react"]);

    expect(handleEnvFileCreation).toHaveBeenCalledWith(
      expect.any(String),
      "space-token",
      "eu",
      "react",
    );
  });

  it("should not word a token typed at the prompt as the rejected stored login", async () => {
    vol.reset();
    preconditions.hasDeadStoredToken();
    preconditions.rejectsStoredTokenButAcceptsOAuth();
    setCredentialContext({ kind: "pat", region: "eu" });
    vi.mocked(confirm).mockResolvedValue(true);
    let promptError: string | undefined;
    vi.mocked(performInteractiveLogin).mockImplementation(async () => {
      try {
        handleAPIError(
          "get_user",
          new FetchError("Unauthorized", {
            status: 401,
            statusText: "",
            data: { error: "Unauthorized" },
          }),
          "The token provided is invalid.",
        );
      } catch (error) {
        promptError = (error as Error).message;
      }
      return null;
    });

    await createCommand.parseAsync(["node", "test", "my-project", "--template", "react"]);

    expect(promptError).toBe("The token provided is invalid.");
  });
});
