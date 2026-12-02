<!-- Badge versions assume the next minor release, 4.29.0. Adjust them before moving the docs. -->

<!-- target: src/content/docs/docs/tooling/cli/account/login.mdx (replace the description and the first paragraph) -->

Authenticates a Storyblok user with OAuth in the browser, by email and password (supporting
two-factor authentication), or with a
[personal access token](/docs/concepts/access-tokens#personal-access-token). The CLI stores an OAuth
login in `~/.storyblok/oauth.json` and other credentials in `~/.storyblok/credentials.json`.
Accounts that use SSO log in with OAuth or a personal access token. A personal access token is
_recommended_ for CI/CD environments.

<!-- target: src/content/docs/docs/tooling/cli/account/login.mdx#flags (add the `--oauth` row below the `--token` row) -->

| Flag      | Type    | Description                                                                                                                                                                        |
| --------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--oauth` | boolean | _Optional._ Log in through your browser with OAuth instead of a token. Refer to [Log in with OAuth](#log-in-with-oauth). _Introduced in_ <Badge text="4.29.0" variant="success" /> |

<!-- target: src/content/docs/docs/tooling/cli/account/login.mdx#log-in-with-oauth (new section after Flags; add `Badge` to the `@astrojs/starlight/components` import) -->

## Log in with OAuth

_Introduced in_ <Badge text="4.29.0" variant="success" />

Log in with OAuth to grant the CLI only the permissions and spaces it needs:

```bash
storyblok login --oauth
```

The CLI opens the Storyblok consent page in your browser and prints the page’s URL, so you can also
open it yourself. On the consent page, review the permissions the CLI requests, clear the ones it
doesn’t need, and select the spaces it may access. The CLI requests every permission its commands
use, so a command fails if you clear a permission it needs. After you approve, the CLI lists the
granted permissions and the authorized spaces.

The CLI receives the approval on `http://localhost:4900/oauth/callback`. Keep port 4900 free while
you log in: if another process uses the port, the CLI names that process and stops before it opens
the browser.

One OAuth login covers spaces in the EU, US, Canada, and Asia Pacific regions: the CLI sends each
request to the region the space belongs to. OAuth login isn’t available in China. To work with
spaces in China, run `storyblok logout` first, then log in with a personal access token:

```bash
storyblok login --token <token> --region cn
```

Without `--region`, `storyblok login --oauth` asks for the region in an interactive terminal, and
uses Europe otherwise.

With an OAuth login, a command run with `--region cn` stops before it sends any request, and exits
with code `2`. `storyblok create` creates the new space in the region of the OAuth login.

With **Stay connected** selected on the consent page, the CLI renews the login in the background, so
long-running commands keep working. Without it, the login ends after about 15 minutes.

A personal access token takes precedence over an OAuth login, whether it’s stored by
`storyblok login --token` or set in the `STORYBLOK_TOKEN` environment variable. To use the OAuth
login, run `storyblok logout` or unset the `STORYBLOK_LOGIN`, `STORYBLOK_TOKEN`, and
`STORYBLOK_REGION` environment variables.

<Aside type="caution">
  A command that targets a space outside the OAuth login stops before it sends any request, and lists the authorized spaces. To add a space, run `storyblok logout`, then `storyblok login --oauth`, and select the space on the consent page.
</Aside>

<!-- target: src/content/docs/docs/tooling/cli/account/login.mdx#permission-errors (new section after Log in with OAuth) -->

## Permission errors

_Introduced in_ <Badge text="4.29.0" variant="success" />

When Storyblok refuses a request because of the login, the CLI names the cause and the fix. Commands
that process many items, such as `stories pull`, `stories push`, `components push`, `assets pull`,
`assets transfer`, and `migrations run`, stop at the first such error instead of repeating it for
every item, and exit with code `1`. When the reason is one a new login doesn’t fix, such as a space
that requires two-factor authentication, the CLI shows Storyblok’s message instead.

| Message starts with                                                        | Fix                                                                                                                                          |
| -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Your OAuth login is missing                                                | Run `storyblok logout`, then `storyblok login --oauth`, and grant the permission on the consent page.                                        |
| Your OAuth login is no longer valid                                        | The login expired or was revoked. Run `storyblok logout`, then `storyblok login --oauth`.                                                    |
| Space … is not covered by your OAuth login                                 | Run `storyblok logout`, then `storyblok login --oauth`, and select the space on the consent page.                                            |
| This command is not available with an OAuth login yet                      | Run `storyblok logout`, then `storyblok login --token` with a personal access token.                                                         |
| Your OAuth login is for region …                                           | For China, run `storyblok logout`, then `storyblok login --token <token> --region cn`. Otherwise, drop `--region`.                           |
| Space … may be in China                                                    | If the space is in China, run `storyblok logout`, then `storyblok login --token <token> --region cn`.                                        |
| Your personal access token is missing                                      | Create a token with the scope under **My account** → **Personal access tokens**, then run `storyblok logout` and `storyblok login --token`.  |
| Your personal access token was rejected                                    | Create a new token, then run `storyblok logout` and `storyblok login --token`.                                                               |
| Space … is not covered by your personal access token                       | Create a token that covers the space, then run `storyblok logout` and `storyblok login --token`.                                             |
| This command is not available with a personal access token                 | Run `storyblok logout`, then `storyblok login`, and log in with your email and password.                                                     |
| Your personal access token from the `STORYBLOK_TOKEN` environment variable | Create a new token with the missing scope or space, and set it as `STORYBLOK_TOKEN`. `storyblok logout` doesn’t clear environment variables. |
| The asset token passed with `--asset-token` was rejected                   | Create an asset access token in the space under **Settings** → **Access Tokens**, and pass it with `--asset-token`.                          |

<!-- target: src/content/docs/docs/tooling/cli/account/logout.mdx (replace the description and the first paragraph) -->

Removes the credential the CLI currently uses: a stored personal access token, or the active OAuth
login. For an OAuth login, the command also revokes the login in Storyblok, so the stored tokens
stop working even if a copy exists elsewhere. If the CLI can’t reach Storyblok, or Storyblok doesn’t
revoke the login, the command still removes the login from the CLI and warns that the login stays
active in Storyblok.

_Updated in_ <Badge text="4.29.0" variant="note" />

If something else still logs the CLI in, such as an OAuth login next to a personal access token, or
a token in the `STORYBLOK_LOGIN` and `STORYBLOK_TOKEN` environment variables, the command names it
instead of reporting success. `storyblok logout` doesn’t affect environment variables. Unset them to
stop using a token from the environment.

<!-- target: src/content/docs/docs/tooling/cli/assets/push.mdx#shared-asset-libraries (append after the list) -->

Finding the shared libraries requires the `asset_folders:read` permission. If the login lacks it,
`assets push` warns, names the permission, and pushes the space’s assets only. With an explicit
`--target shared` or `--library`, `assets push` fails instead. `assets pull` always fails without
the permission, because it also needs it to list the space’s own asset folders. To grant it, run
`storyblok logout`, then `storyblok login --oauth`, and keep the `asset_folders:read` permission on
the consent page.
