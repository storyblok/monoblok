# Login Command

The `login` command allows you to authenticate with your Storyblok account. It supports multiple
login methods and regions.

## Basic Usage

```bash
storyblok login
```

This will start an interactive login process where you can choose between:

- Email and password login
- Token login (Personal Access Token, recommended for CI)
- OAuth login (opens your browser for consent, also for SSO accounts; no configuration needed)

### Get your personal access token

Go to [https://app.storyblok.com/#/me/account?tab=token] and click on **Generate new token**.

## Options

| Option                  | Description                                              | Default |
| ----------------------- | -------------------------------------------------------- | ------- |
| `-t, --token <token>`   | Login directly with a token (useful for CI environments) | -       |
| `--oauth`               | Login with OAuth (opens your browser for consent)        | -       |
| `-r, --region <region>` | The region to log in to (see below)                      | `eu`    |

## Examples

1. Login with email and password:

```bash
storyblok login
```

2. Login with a token:

```bash
storyblok login --token PERSONAL_ACCESS_TOKEN
```

3. Login with a token in a specific region:

```bash
storyblok login --token PERSONAL_ACCESS_TOKEN --region us
```

4. Login with OAuth:

```bash
storyblok login --oauth
```

One OAuth login covers the authorized spaces in Europe, United States, Canada, and Australia: the
CLI sends each request to the region the space belongs to. OAuth login is not available in China;
run `storyblok logout` first, then log in there with `storyblok login --token <token> --region cn`.
Without `--region`, `login --oauth` asks for the region in an interactive terminal and logs in to
`eu` otherwise. `storyblok create` creates new spaces in the region you logged in to.

Keep **Stay connected** selected on the consent page. Without it, the login ends when its access
token expires, after about 15 minutes. A personal access token, stored or set through
`STORYBLOK_LOGIN`, `STORYBLOK_TOKEN` and `STORYBLOK_REGION`, takes precedence over an OAuth login;
the CLI warns about it.

The CLI ships with its own OAuth app, so there is nothing to configure. The app's client secret is
visible in the published package by design: PKCE protects the login, not the secret.

## Notes

- OAuth login needs port 4900 free while you authorize, because the OAuth app registers
  `http://localhost:4900/oauth/callback` as its only redirect URI
- Credentials are stored readable only by you: personal access tokens in
  `~/.storyblok/credentials.json`, OAuth logins in `~/.storyblok/oauth.json`
- The region setting will be used for all subsequent CLI commands
- If you're already logged in, you'll need to logout first to switch accounts
- For CI environments, it's recommended to use the `--token` option
- The CLI supports two-factor authentication (2FA) when using email login
- If a command reports a missing permission, the message names it and the fix. For an OAuth login,
  run `storyblok logout`, then `storyblok login --oauth`, and grant the permission on the consent
  page. For a personal access token, create a new token with that scope. A permission the CLI's
  OAuth login can't request, such as `strata:read` for `stories find --mode semantic`, needs a
  personal access token instead.

> If you sign in with SSO (e.g., Google, GitHub, Azure AD), log in with `storyblok login --oauth`,
> which signs you in through your browser. A Personal Access Token works as well, e.g. for CI.

## Available Regions

- `eu` - Europe
- `us` - United States
- `ca` - Canada
- `ap` - Australia
- `cn` - China
