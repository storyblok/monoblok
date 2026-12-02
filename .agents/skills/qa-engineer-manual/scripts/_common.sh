#!/usr/bin/env bash
# Shared helpers for qa-engineer-manual scripts.
# Source this file — do NOT execute it directly.
#
# Provides:
#   load_env             — loads .env.qa-engineer-manual and asserts STORYBLOK_TOKEN
#   require_space_id     — ensures space_id is set (from arg or env), exits if not
#   require_library_id   — ensures library_id is set (from --library), exits if not

# ---------------------------------------------------------------------------
# load_env
# ---------------------------------------------------------------------------
load_env() {
  local env_file="${PWD}/.env.qa-engineer-manual"

  if [ -f "${env_file}" ]; then
    set -a
    # shellcheck source=/dev/null
    source "${env_file}"
    set +a
  fi

  : "${STORYBLOK_TOKEN:?Missing STORYBLOK_TOKEN in ${env_file}}"
}

# ---------------------------------------------------------------------------
# require_space_id
#   Call after parsing args (and after load_env). Without --space, falls back
#   to the STORYBLOK_SPACE_ID env var.
#
#   --space can be a literal space ID *or* an env-var name (e.g.
#   STORYBLOK_SPACE_ID_TARGET), resolved against the env loaded by load_env:
#
#     --space STORYBLOK_SPACE_ID_TARGET
#
#   Parsers set `space_id_given=true` when they see --space. A given --space
#   must resolve to a numeric ID: an empty value or an unset env var exits
#   instead of falling back, since these scripts can wipe the space.
#
#   Sets the global `space_id` variable or exits with an error.
# ---------------------------------------------------------------------------
require_space_id() {
  if [ "${space_id_given:-false}" = true ]; then
    local requested="${space_id:-}"
    if [[ "${requested}" =~ ^[A-Z][A-Z0-9_]+$ ]]; then
      space_id="${!requested:-}"
    fi
    if ! [[ "${space_id:-}" =~ ^[0-9]+$ ]]; then
      printf "Invalid --space '%s': expected a space ID or the name of an env var that holds one.\n" "${requested}" >&2
      exit 1
    fi
    return
  fi

  space_id="${STORYBLOK_SPACE_ID:-}"
  if [ -z "${space_id}" ]; then
    printf "Missing --space <spaceId> and no STORYBLOK_SPACE_ID in env.\n" >&2
    exit 1
  fi
}

# ---------------------------------------------------------------------------
# require_library_id
#   Call after parsing args. Ensures the global `library_id` variable is set
#   (a top-level shared asset folder id). Exits with an error if not.
# ---------------------------------------------------------------------------
require_library_id() {
  if [ -z "${library_id:-}" ]; then
    printf "Missing --library <libraryId> (a top-level shared asset folder id).\n" >&2
    exit 1
  fi
}
