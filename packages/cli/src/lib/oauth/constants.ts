export const OAUTH_CALLBACK_PORT = 4900;
export const OAUTH_CALLBACK_PATH = "/oauth/callback";
export const OAUTH_REDIRECT_URI = `http://localhost:${OAUTH_CALLBACK_PORT}${OAUTH_CALLBACK_PATH}`;
export const OAUTH_CALLBACK_TIMEOUT_MS = 5 * 60_000;
// A stalled token request would otherwise hold the `oauth.json` lock until the socket times out.
export const OAUTH_REQUEST_TIMEOUT_MS = 30_000;

// Credentials of the first-party "Storyblok CLI" app. The client secret is public by design
// (ADR-0036): PKCE protects a login, not the secret, so do not move it out of the package.
export const OAUTH_CLIENT_ID = "2SiP2iS5Bef9iFNuIqnd3Q==";
export const OAUTH_CLIENT_SECRET =
  "ggtmjH1yp0/0F7Nrk7fGS7T86QjwDiXd9LES8ki4rOgOY51bnGVZdcVoLROcb3oma4TiXXWiQ1aOkk6zKFYsfQ==";

export interface OAuthClient {
  client_id: string;
  client_secret: string;
}

/** The OAuth app the CLI authorizes as: the baked-in one, unless the environment names another. */
export const resolveOAuthClient = (): OAuthClient => {
  const clientId = process.env.STORYBLOK_OAUTH_CLIENT_ID;
  const clientSecret = process.env.STORYBLOK_OAUTH_CLIENT_SECRET;
  return clientId && clientSecret
    ? { client_id: clientId, client_secret: clientSecret }
    : { client_id: OAUTH_CLIENT_ID, client_secret: OAUTH_CLIENT_SECRET };
};

// Scopes requested at login: every scope the CLI's OAuth app allows, plus `offline_access`, so one
// consent covers every command. Storyblok drops a scope the app doesn't allow from the consent page
// without an error, so the gap shows only when a command needs that scope.
export const OAUTH_LOGIN_SCOPES = [
  "asset_folders:read",
  "asset_folders:write",
  "assets:read",
  "assets:write",
  "collaborators:read",
  "collaborators:write",
  "comments:read",
  "comments:write",
  "components:read",
  "components:write",
  "datasource_entries:read",
  "datasource_entries:write",
  "datasources:read",
  "datasources:write",
  "releases:read",
  "releases:write",
  "releases:publish",
  "spaces:read",
  "spaces:write",
  "statistics:read",
  "stories:read",
  "stories:write",
  "stories:publish",
  "strata:read",
  "tags:read",
  "tags:write",
  "users:read",
  "users:write",
  "webhooks:read",
  "webhooks:write",
  "workflows:read",
  "workflows:write",
  "offline_access",
];
