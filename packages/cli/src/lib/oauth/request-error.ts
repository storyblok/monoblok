import { stripVTControlCharacters } from "node:util";
import { CommandError } from "../../utils";

export const LOG_IN_AGAIN = "Run `storyblok login --oauth` again.";

export interface FailedOAuthRequest {
  // Completes "could not …" and "refused to …", e.g. "complete the login".
  action: string;
  // 0 when no response arrived.
  status: number;
  cause?: string;
  // Storyblok's reason for a refusal.
  reason?: string;
  // What to do about a refusal. Retrying is the remedy for everything else.
  remedy?: string;
}

const NO_RESPONSE = 0;
const FIRST_CLIENT_ERROR = 400;
const FIRST_SERVER_ERROR = 500;

// Network failures and server errors usually pass, so only a refusal tells the user to act.
export const oauthRequestError = ({
  action,
  status,
  cause,
  reason,
  remedy,
}: FailedOAuthRequest): CommandError => {
  if (status === NO_RESPONSE) {
    const detail = cause ? ` (${stripVTControlCharacters(cause)})` : "";
    return new CommandError(
      `Could not reach Storyblok to ${action}${detail}. Check your network connection and try again.`,
    );
  }
  if (status >= FIRST_SERVER_ERROR) {
    return new CommandError(
      `Storyblok could not ${action} (HTTP ${status}). This is usually temporary, so try again in a moment.`,
    );
  }
  if (status >= FIRST_CLIENT_ERROR) {
    const detail = reason ? stripVTControlCharacters(reason) : `HTTP ${status}`;
    return new CommandError(
      `Storyblok refused to ${action} (${detail}).${remedy ? ` ${remedy}` : ""}`,
    );
  }
  return new CommandError(
    `Storyblok sent an unexpected response when asked to ${action} (HTTP ${status}).`,
  );
};
