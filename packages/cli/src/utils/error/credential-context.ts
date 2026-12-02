import type { RegionCode } from "../../constants";

/**
 * The credential a failed request was made with. `env_pat` is a personal access token from
 * the `STORYBLOK_*` environment variables, `asset_token` one passed with `--asset-token`.
 */
export type CredentialContext = {
  kind: "oauth" | "pat" | "env_pat" | "asset_token";
  region?: RegionCode;
  /** The spaces an OAuth grant is restricted to. Empty or absent means unrestricted. */
  spaces?: { id: number }[];
  /** The space the command targets. */
  space?: string | number;
};

// Set by `program.ts`'s preAction hook. Unset while no session's credential makes the
// requests, e.g. during `storyblok login`, so those failures keep the server's message.
let sessionContext: CredentialContext | undefined;

export function setCredentialContext(context: CredentialContext | undefined): void {
  sessionContext = context;
}

export function getCredentialContext(): CredentialContext | undefined {
  return sessionContext;
}
