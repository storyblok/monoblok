import type { RegionCode } from "../../constants";
import { CommandError } from "../../utils";
import { toPrintable } from "./printable";

export const logInAgain = (region: RegionCode): string =>
  `Run \`storyblok login --oauth --region ${region}\` again.`;

export interface FailedOAuthRequest {
  // Completes "could not …" and "refused to …", e.g. "complete the login".
  action: string;
  // 0 when no response arrived.
  status: number;
  cause?: string;
  // Storyblok's reason when it refused the request. Any other failure is usually temporary.
  refusal?: string;
  // What to do about a refusal.
  remedy?: string;
}

const NO_RESPONSE = 0;
const FIRST_CLIENT_ERROR = 400;

export const oauthRequestError = ({
  action,
  status,
  cause,
  refusal,
  remedy,
}: FailedOAuthRequest): CommandError => {
  if (refusal) {
    return new CommandError(
      `Storyblok refused to ${action} (${toPrintable(refusal)}).${remedy ? ` ${remedy}` : ""}`,
    );
  }
  if (status === NO_RESPONSE) {
    const detail = cause ? ` (${toPrintable(cause)})` : "";
    return new CommandError(
      `Could not reach Storyblok to ${action}${detail}. Check your network connection and try again.`,
    );
  }
  if (status >= FIRST_CLIENT_ERROR) {
    return new CommandError(
      `Storyblok could not ${action} (HTTP ${status}). This is usually temporary, so try again in a moment.`,
    );
  }
  return new CommandError(
    `Storyblok sent an unexpected response when asked to ${action}. Try again in a moment.`,
  );
};
