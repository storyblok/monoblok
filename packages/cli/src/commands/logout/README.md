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

## Notes

- The command shows a warning if you're already logged out
- If something still logs the CLI in, the command names it instead of reporting success: the
  `STORYBLOK_LOGIN`, `STORYBLOK_TOKEN` and `STORYBLOK_REGION` environment variables, or an OAuth
  login stored next to a personal access token. Unset the variables, or run the command again until
  it reports success
- If Storyblok can't revoke the OAuth login, the command removes it from the CLI anyway and warns
  that it stays active in Storyblok
- The command is safe to run multiple times

## Examples

1. Basic logout:

```bash
storyblok logout
```
