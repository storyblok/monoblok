import { describe, expect, it } from "vitest";
import type { CredentialContext } from "./credential-context";
import { matchCredentialError } from "./credential-hint";

const oauth: CredentialContext = { kind: "oauth" };
const pat: CredentialContext = { kind: "pat" };
const envPat: CredentialContext = { kind: "env_pat" };

const unauthorized = { error: "Unauthorized" };
const missing = (scopes: string) => ({ error: `Insufficient scope: ${scopes} is required` });
const unsupportedTokenType = { error: "This endpoint does not support this token type" };
const spaceRestricted = { error: "This token is restricted to specific spaces" };
const spaceNotAllowed = { error: "This token does not have access to this space" };

describe("matchCredentialError", () => {
  describe("for an OAuth login", () => {
    it("should tell the user to log in again when the API rejects the login", () => {
      expect(matchCredentialError(401, unauthorized, { kind: "oauth", region: "us" })).toBe(
        "Your OAuth login is no longer valid. It may have expired or been revoked. Run `storyblok logout`, then `storyblok login --oauth --region us` to log in again.",
      );
    });

    it("should name the missing permission and the consent page", () => {
      expect(matchCredentialError(403, missing("stories:write"), oauth)).toBe(
        'Your OAuth login is missing the "stories:write" permission. Run `storyblok logout`, then `storyblok login --oauth` and grant it on the consent page.',
      );
    });

    it("should point to a personal access token for a permission the OAuth login can't request", () => {
      expect(
        matchCredentialError(403, missing("strata:read"), { kind: "oauth", region: "us" }),
      ).toBe(
        "The CLI's OAuth login can't grant the \"strata:read\" permission. Run `storyblok logout`, then `storyblok login --token <token> --region us` with a personal access token that has it.",
      );
    });

    // Semantic search nests its error: `{ error: { message, code } }`.
    it("should read a refusal nested in an error object", () => {
      const nested = {
        error: {
          message: "Insufficient scope: strata:read is required",
          code: "insufficient_scope",
        },
      };

      expect(matchCredentialError(403, nested, { kind: "oauth", region: "us" })).toBe(
        "The CLI's OAuth login can't grant the \"strata:read\" permission. Run `storyblok logout`, then `storyblok login --token <token> --region us` with a personal access token that has it.",
      );
    });

    it("should word several permissions the OAuth login can't request in the plural", () => {
      expect(matchCredentialError(403, missing("strata:read or strata:write"), oauth)).toBe(
        'The CLI\'s OAuth login can\'t grant any of the "strata:read" or "strata:write" permissions. Run `storyblok logout`, then `storyblok login --token <token>` with a personal access token that has one of them.',
      );
    });

    it("should name every permission when the API accepts any of several", () => {
      expect(matchCredentialError(403, missing("components:read or assets:read"), oauth)).toBe(
        'Your OAuth login is missing one of the "components:read" or "assets:read" permissions. Run `storyblok logout`, then `storyblok login --oauth` and grant one of them on the consent page.',
      );
    });

    it("should point to a personal access token for an endpoint OAuth can't use", () => {
      expect(matchCredentialError(403, unsupportedTokenType, { kind: "oauth", region: "ca" })).toBe(
        "This command is not available with an OAuth login. Run `storyblok logout`, then `storyblok login --token <token> --region ca` with a personal access token instead.",
      );
    });

    it("should list the authorized spaces when the login is limited to some", () => {
      const context: CredentialContext = { kind: "oauth", spaces: [{ id: 12345 }, { id: 67890 }] };

      expect(matchCredentialError(403, spaceRestricted, context)).toBe(
        "Your OAuth login is limited to specific spaces. Pass `--space` with one of: 12345, 67890.",
      );
    });

    it("should ask for a space when the authorized spaces are unknown", () => {
      expect(matchCredentialError(403, spaceRestricted, oauth)).toBe(
        "Your OAuth login is limited to specific spaces. Pass `--space <id>`.",
      );
    });

    it("should name the space and the authorized ones when the space is outside the login", () => {
      const context: CredentialContext = { kind: "oauth", space: 999, spaces: [{ id: 1 }] };

      expect(matchCredentialError(403, spaceNotAllowed, context)).toBe(
        "Space 999 is not covered by your OAuth login (authorized spaces: 1). Run `storyblok logout`, then `storyblok login --oauth` and select this space on the consent page.",
      );
    });
  });

  describe("for a stored personal access token or email login", () => {
    // An email login stores a token that expires, so the remedy can't assume a token login.
    it("should tell the user to log in again when the API rejects the stored login", () => {
      expect(matchCredentialError(401, unauthorized, { kind: "pat", region: "us" })).toBe(
        "Your stored login was rejected. It may have expired or been revoked. Run `storyblok logout`, then `storyblok login --region us` to log in again.",
      );
    });

    it("should name the missing scope and where to create a token", () => {
      expect(matchCredentialError(403, missing("assets:write"), pat)).toBe(
        'Your personal access token is missing the "assets:write" scope. Create a new token with that scope under My account, Personal access tokens. Run `storyblok logout`, then `storyblok login --token <token>` to use it.',
      );
    });

    it("should point to an email login for an endpoint a token can't use", () => {
      expect(matchCredentialError(403, unsupportedTokenType, { kind: "pat", region: "us" })).toBe(
        "This command is not available with a personal access token. Run `storyblok logout`, then `storyblok login --region us` and log in with your email and password.",
      );
    });

    it("should name the space the token doesn't cover", () => {
      expect(matchCredentialError(403, spaceNotAllowed, { kind: "pat", space: 222 })).toBe(
        "Space 222 is not covered by your personal access token. Create a new token that covers this space under My account, Personal access tokens. Run `storyblok logout`, then `storyblok login --token <token>` to use it.",
      );
    });
  });

  describe("for a personal access token from the environment", () => {
    it("should tell the user to replace STORYBLOK_TOKEN when the API rejects it", () => {
      expect(matchCredentialError(401, unauthorized, envPat)).toBe(
        "Your personal access token from the `STORYBLOK_TOKEN` environment variable was rejected. It may have been revoked; create a new one, and set it as `STORYBLOK_TOKEN`.",
      );
    });

    it("should tell the user to set a token with the missing scope as STORYBLOK_TOKEN", () => {
      expect(matchCredentialError(403, missing("stories:write"), envPat)).toBe(
        'Your personal access token from the `STORYBLOK_TOKEN` environment variable is missing the "stories:write" scope. Create a new token with that scope under My account, Personal access tokens, and set it as `STORYBLOK_TOKEN`.',
      );
    });

    it("should tell the user to unset the variables for an endpoint a token can't use", () => {
      expect(matchCredentialError(403, unsupportedTokenType, envPat)).toBe(
        "This command is not available with a personal access token. Unset the `STORYBLOK_LOGIN`, `STORYBLOK_TOKEN`, and `STORYBLOK_REGION` environment variables, then run `storyblok login` and log in with your email and password.",
      );
    });

    // `storyblok logout` can't clear environment variables.
    it("should never suggest logging out", () => {
      const messages = [
        matchCredentialError(401, unauthorized, envPat),
        matchCredentialError(403, missing("stories:write"), envPat),
        matchCredentialError(403, unsupportedTokenType, envPat),
        matchCredentialError(403, spaceNotAllowed, envPat),
      ];

      for (const message of messages) {
        expect(message).toBeDefined();
        expect(message).not.toContain("storyblok logout");
      }
    });
  });

  it("should tell the user to replace a rejected asset token", () => {
    expect(matchCredentialError(401, undefined, { kind: "asset_token" })).toBe(
      "The asset token passed with `--asset-token` was rejected. Create an asset access token under the space's Settings, Access Tokens, and pass that instead.",
    );
  });

  it("should leave a 401 that names another cause to the server's message", () => {
    const needs2fa = { error: "Unauthorized. Your user must have 2FA activated." };

    expect(matchCredentialError(401, needs2fa, oauth)).toBeUndefined();
    expect(matchCredentialError(401, "Unauthorized", pat)).toBeUndefined();
  });

  it("should ignore a refusal without a session credential", () => {
    expect(matchCredentialError(401, unauthorized, undefined)).toBeUndefined();
    expect(matchCredentialError(403, missing("stories:write"), undefined)).toBeUndefined();
  });

  it("should ignore other responses", () => {
    expect(
      matchCredentialError(403, { error: "Not available on this plan" }, oauth),
    ).toBeUndefined();
    expect(matchCredentialError(403, undefined, oauth)).toBeUndefined();
    expect(matchCredentialError(404, unauthorized, oauth)).toBeUndefined();
  });
});
