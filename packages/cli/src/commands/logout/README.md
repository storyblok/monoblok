# Logout Command

The `logout` command logs the CLI out of the session it currently uses and removes that session's
stored credentials.

## Basic Usage

```bash
storyblok logout
```

This command:

- Removes your personal access token from `~/.storyblok/credentials.json`, or, for an OAuth login,
  revokes the login in Storyblok and removes it from `~/.storyblok/oauth.json`
- Shows a success message once nothing logs the CLI in anymore

## Options

| Option                  | Description                                                      |
| ----------------------- | ---------------------------------------------------------------- |
| `-r, --region <region>` | Log out of the login in this region only; fails if there is none |

## Notes

- The command shows a warning if you're already logged out
- If something still logs the CLI in, the command names it instead of reporting success: the
  `STORYBLOK_LOGIN`/`STORYBLOK_TOKEN` environment variables, a personal access token stored next to
  an OAuth login, or an OAuth login in another region. Unset the variables, or run the command again
  until it reports success
- The command is safe to run multiple times

## Examples

1. Basic logout:

```bash
storyblok logout
```

2. Log out of the OAuth login in the US region and keep the others:

```bash
storyblok logout --region us
```
