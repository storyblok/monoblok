export const OAUTH_CALLBACK_PORT = 4900;
export const OAUTH_CALLBACK_PATH = "/oauth/callback";
export const OAUTH_REDIRECT_URI = `http://localhost:${OAUTH_CALLBACK_PORT}${OAUTH_CALLBACK_PATH}`;
export const OAUTH_CALLBACK_TIMEOUT_MS = 5 * 60_000;

// Credentials of the first-party "Storyblok CLI" app, shipped so that `login --oauth` needs no
// configuration (ADR-0036). The app is registered with the authorization server EU, US, CA and AP
// share, not with China's.
//
// The client secret is public by design: anything in the package is readable by whoever installs
// it. The token endpoint requires a secret from every app, but PKCE (see pkce.ts) and the loopback
// redirect URI are what protect a login. Moving the values to a build-time inject or an env var
// would still ship them. If the app is compromised, rotate its credentials and release the CLI.
export const OAUTH_CLIENT_ID = "2SiP2iS5Bef9iFNuIqnd3Q==";
export const OAUTH_CLIENT_SECRET =
  "ggtmjH1yp0/0F7Nrk7fGS7T86QjwDiXd9LES8ki4rOgOY51bnGVZdcVoLROcb3oma4TiXXWiQ1aOkk6zKFYsfQ==";

// Scopes requested at login. This mirrors the full Management API scope catalog plus
// `offline_access` so one consent covers every command, and it must stay a subset of the
// app's registered allowed_scopes or the authorization request is rejected as invalid_scope.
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
  "tags:read",
  "tags:write",
  "taxonomies:read",
  "taxonomies:write",
  "users:read",
  "users:write",
  "webhooks:read",
  "webhooks:write",
  "workflows:read",
  "workflows:write",
  "offline_access",
];
