<!-- Badge versions assume the next minor release, 4.32.0. Adjust them before moving the docs. -->

<!-- target: src/content/docs/docs/tooling/cli/account/login.mdx (replace the description and the first paragraph) -->

Authenticates a Storyblok user with OAuth in the browser, a
[personal access token](/docs/concepts/access-tokens#personal-access-token), or email and password
(with two-factor authentication). Accounts that use SSO log in with OAuth or a personal access
token; for CI/CD environments, a personal access token is _recommended_. The CLI stores an OAuth
login in `~/.storyblok/oauth.json` and other credentials in `~/.storyblok/credentials.json`.

<!-- target: src/content/docs/docs/tooling/cli/account/login.mdx#flags (add the `--oauth` row below the `--token` row) -->

| Flag      | Type    | Description                                                                                                                                                                        |
| --------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--oauth` | boolean | _Optional._ Log in through your browser with OAuth instead of a token. Refer to [Log in with OAuth](#log-in-with-oauth). _Introduced in_ <Badge text="4.32.0" variant="success" /> |

<!-- target: src/content/docs/docs/tooling/cli/account/login.mdx#flags (replace the `--region` row) -->

| Flag       | Type   | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ---------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--region` | string | _Optional._ With a token or email login, it must match the region of your account's spaces (`eu`, `us`, `ca`, `ap`, `cn`). With `--oauth`, it picks where you log in; one OAuth login covers spaces in the EU, US, Canada, and Australia, and China isn't available. Without `--region`, `login --oauth` asks for the region in an interactive terminal and uses `eu` otherwise. `storyblok create` creates new spaces in the login's region. _Updated in_ <Badge text="4.32.0" variant="note" /> |

<!-- target: src/content/docs/docs/tooling/cli/account/login.mdx#log-in-with-oauth (new section after Flags; add `Badge` to the `@astrojs/starlight/components` import) -->

## Log in with OAuth

_Introduced in_ <Badge text="4.32.0" variant="success" />

```bash
storyblok login --oauth
```

The CLI opens the Storyblok consent page in your browser and prints its URL. Select the spaces the
CLI may access, and clear any permission you don't want to grant; a command that needs a cleared
permission fails and names it. To change the spaces or permissions later, run `storyblok logout`,
then `storyblok login --oauth` again.

The CLI receives the approval on `http://localhost:4900/oauth/callback`, so port 4900 must be free
while you log in.

One OAuth login covers spaces in the EU, US, Canada, and Australia. OAuth isn't available in China;
for spaces there, run `storyblok logout` first, because `login` refuses while a login is stored,
then log in with a personal access token:

```bash
storyblok login --token <token> --region cn
```

With **Stay connected** selected on the consent page, the CLI renews the login before it expires.
Otherwise the login ends after about 15 minutes.

A personal access token, whether stored or set through environment variables, takes precedence over
an OAuth login.

<!-- target: src/content/docs/docs/tooling/cli/account/logout.mdx (replace the description and the first paragraph) -->

Removes the credential the CLI uses: a stored personal access token or the OAuth login. It also
revokes an OAuth login in Storyblok; if that fails, it still removes the login from the CLI and
warns that the login stays active in Storyblok.

_Updated in_ <Badge text="4.32.0" variant="note" />

If another credential still logs the CLI in, such as an OAuth login next to the removed token or a
token from environment variables, `storyblok logout` says so instead of reporting success. It
doesn't unset environment variables.
