#!/usr/bin/env bash
set -euo pipefail

# Seeds a Storyblok QA scenario by:
#   1. Copying scenario data from the skill folder into .storyblok/{resource}/qa-engineer-manual/
#   2. Running CLI push commands against the real space (failures surface and abort)
#   3. Verifying the staged resources actually landed remotely
#   4. Cleaning up the staging directory
#
# Each push is checked for success and the seeded counts are verified against the
# space afterwards, so a push that errors (or silently creates nothing) fails the
# seed loudly rather than reporting phantom success.
#
# Requires STORYBLOK_TOKEN loaded from ${PWD}/.env.qa-engineer-manual
#
# Usage:
#   bash .agents/skills/qa-engineer-manual/scripts/seed-scenario.sh --scenario has-stories
#   bash .agents/skills/qa-engineer-manual/scripts/seed-scenario.sh --scenario has-rich-content --scenario-dir /path/to/scenarios
#   bash .agents/skills/qa-engineer-manual/scripts/seed-scenario.sh --scenario has-relations --publish
#
# Stories land as drafts unless --publish is given: published reads (the CDN without
# version=draft) answer 404 for drafts.

# shellcheck source=_common.sh
source "$(dirname "${BASH_SOURCE[0]}")/_common.sh"
load_env

# ---------------------------------------------------------------------------
# Parse arguments
# ---------------------------------------------------------------------------
scenario=""
space_id=""
space_id_given=false
custom_scenarios_dir=""
skip_components=false
skip_datasources=false
skip_assets=false
skip_stories=false
no_clean=false
publish=false

while [ "$#" -gt 0 ]; do
  case "$1" in
    --scenario)
      scenario="$2"
      shift 2
      ;;
    --space)
      space_id="$2"; space_id_given=true
      shift 2
      ;;
    --scenario-dir)
      custom_scenarios_dir="$2"
      shift 2
      ;;
    --skip-components)
      skip_components=true
      shift 1
      ;;
    --skip-datasources)
      skip_datasources=true
      shift 1
      ;;
    --skip-assets)
      skip_assets=true
      shift 1
      ;;
    --skip-stories)
      skip_stories=true
      shift 1
      ;;
    --no-clean)
      no_clean=true
      shift 1
      ;;
    --publish)
      publish=true
      shift 1
      ;;
    *)
      printf "warning: unknown argument '%s'\n" "$1" >&2
      shift 1
      ;;
  esac
done

if [ -z "${scenario}" ]; then
  printf "Missing --scenario <name>.\n" >&2
  printf "Available: has-stories, has-many-stories, has-many-assets, has-relations\n" >&2
  exit 1
fi

require_space_id

# ---------------------------------------------------------------------------
# Constants
# ---------------------------------------------------------------------------
FAKE_ID="qa-seed"
# Total attempts per CLI push (1 = no retry; 2 = one retry on failure).
PUSH_ATTEMPTS=2
# Total attempts when verifying a resource landed remotely (absorbs read-after-write lag).
VERIFY_ATTEMPTS=3
repo_root="$(git rev-parse --show-toplevel)"
cli_bin="${repo_root}/packages/cli/dist/index.mjs"
skill_dir="${repo_root}/.agents/skills/qa-engineer-manual"
staging_dir="${repo_root}/.storyblok"

# Resolve scenarios directory: custom (--scenario-dir) or built-in
if [ -n "${custom_scenarios_dir}" ]; then
  scenarios_dir="${custom_scenarios_dir}"
else
  scenarios_dir="${skill_dir}/scenarios"
fi

scenario_dir="${scenarios_dir}/${scenario}"
default_components_dir="${skill_dir}/scenarios/has-default-components"

if [ ! -d "${scenario_dir}" ]; then
  printf "Scenario '%s' not found at %s\n" "${scenario}" "${scenario_dir}" >&2
  exit 1
fi

# ---------------------------------------------------------------------------
# Clean up remote space before seeding
# ---------------------------------------------------------------------------
if [ "${no_clean}" = false ]; then
  printf "Cleaning space %s ... " "${space_id}"
  cleanup_output=$(bash "${skill_dir}/scripts/cleanup-remote.sh" --space "${space_id}" 2>&1)
  # Extract the result line (last line of output)
  cleanup_result=$(printf '%s' "${cleanup_output}" | tail -1)
  printf "%s\n" "${cleanup_result}"
else
  printf "Skipping cleanup (--no-clean)\n"
fi

# ---------------------------------------------------------------------------
# Cleanup trap — always remove staging data on exit
# ---------------------------------------------------------------------------
cleanup() {
  for resource in components stories assets datasources; do
    rm -rf "${staging_dir}/${resource}/${FAKE_ID}"
  done
  for resource in components stories assets datasources; do
    rmdir "${staging_dir}/${resource}" 2>/dev/null || true
  done
  rmdir "${staging_dir}" 2>/dev/null || true
}
trap cleanup EXIT

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

# A staged components directory holds more than components: a scenario may ship
# sidecars for component groups and internal tags. The CLI classifies what it
# pushes by data shape rather than by filename — a top-level array is a sidecar,
# a top-level object is a component — so everything here keys on shape too.
# Matching on `groups.json`/`tags.json` instead would break silently the day a
# scenario names its sidecar something else.
is_component_file() {
  node -e "
    const json = JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8'));
    process.exit(json !== null && typeof json === 'object' && !Array.isArray(json) ? 0 : 1);
  " "$1"
}

# Counts staged files for a resource (assets are the non-JSON files; every
# other resource is one *.json per entity).
count_staged() {
  local resource="$1"
  local dir="${staging_dir}/${resource}/${FAKE_ID}"
  if [ ! -d "${dir}" ]; then
    printf "0"
    return
  fi
  if [ "${resource}" = "assets" ]; then
    find "${dir}" -maxdepth 1 -type f ! -name '*.json' ! -name '*.jsonl' | wc -l | tr -d ' '
  elif [ "${resource}" = "components" ]; then
    local count=0
    for file in "${dir}"/*.json; do
      [ -f "${file}" ] || continue
      if is_component_file "${file}"; then count=$((count + 1)); fi
    done
    printf "%s" "${count}"
  else
    find "${dir}" -maxdepth 1 -type f -name '*.json' | wc -l | tr -d ' '
  fi
}

# Runs a CLI push, capturing output and retrying once on failure. Prints "done"
# only on real success; on failure it prints the captured CLI output and exits
# non-zero, so the seed can never report phantom success for a push that
# actually errored (previously output was sent to /dev/null and "done" printed
# unconditionally).
run_push() {
  local label="$1"; shift
  local attempts="${PUSH_ATTEMPTS}" attempt=1 status=0 out=""
  printf "Pushing %s ... " "${label}"
  while [ "${attempt}" -le "${attempts}" ]; do
    out=$("$@" 2>&1) && { printf "done\n"; return 0; }
    status=$?
    attempt=$((attempt + 1))
    if [ "${attempt}" -le "${attempts}" ]; then sleep 2; fi
  done
  printf "FAILED\n"
  printf "%s push failed after %s attempt(s) (exit %s):\n" "${label}" "${attempts}" "${status}" >&2
  printf '%s\n' "${out}" | sed 's/^/  | /' >&2
  exit 1
}

# Asserts a resource actually landed remotely. Catches pushes that exit 0 but
# create nothing (e.g. stories pushed against missing components): the remote
# count must be at least the staged count. Retries briefly to absorb
# read-after-write propagation lag.
verify_seeded() {
  local resource="$1" expected="$2" actual="" attempt=1
  while [ "${attempt}" -le "${VERIFY_ATTEMPTS}" ]; do
    actual=$(bash "${skill_dir}/scripts/list.sh" --resource "${resource}" --space "${space_id}" 2>/dev/null | tail -1 | awk '{print $1}') || actual=""
    if [[ "${actual}" =~ ^[0-9]+$ ]] && [ "${actual}" -ge "${expected}" ]; then
      return 0
    fi
    attempt=$((attempt + 1))
    if [ "${attempt}" -le "${VERIFY_ATTEMPTS}" ]; then sleep 2; fi
  done
  printf "Verification FAILED: staged %s %s but found '%s' remotely after retries — the push reported success but data did not land.\n" "${expected}" "${resource}" "${actual}" >&2
  exit 1
}

# `stories push` exits 0 when single stories fail to save or publish, so with
# --publish a draft left behind would pass the count check above. Only staged
# stories count: with --no-clean the space can hold drafts from earlier seeds.
verify_published() {
  local staged_full_slugs drafts="" attempt=1
  staged_full_slugs=$(node -e '
    const fs = require("fs");
    const dir = process.argv[1];
    for (const file of fs.readdirSync(dir).filter((name) => name.endsWith(".json"))) {
      console.log(JSON.parse(fs.readFileSync(`${dir}/${file}`, "utf8")).full_slug);
    }
  ' "${staging_dir}/stories/${FAKE_ID}")
  while [ "${attempt}" -le "${VERIFY_ATTEMPTS}" ]; do
    drafts=$(bash "${skill_dir}/scripts/list.sh" --resource stories --space "${space_id}" 2>/dev/null \
      | awk -F '\t' 'NR == FNR { staged[$1]; next } $3 == "draft" && ($4 in staged) { print $4 }' <(printf '%s\n' "${staged_full_slugs}") -) || drafts="?"
    if [ -z "${drafts}" ]; then
      return 0
    fi
    attempt=$((attempt + 1))
    if [ "${attempt}" -le "${VERIFY_ATTEMPTS}" ]; then sleep 2; fi
  done
  printf "Verification FAILED: --publish left these stories unpublished:\n%s\n" "${drafts}" >&2
  exit 1
}

# ---------------------------------------------------------------------------
# Stage scenario data
# ---------------------------------------------------------------------------
printf "Staging scenario '%s' ... " "${scenario}"

staged=()

# Staging is additive (`cp` into a shared directory), so a run killed before its
# EXIT trap fired leaves another scenario's files behind and they get pushed as
# if they belonged to this one. Purge first: the staging tree is scratch space
# owned by this script, never a place to accumulate.
for resource in components stories assets datasources; do
  rm -rf "${staging_dir}/${resource}/${FAKE_ID}"
done

# Stage default components first (every scenario gets them unless skipped)
if [ "${skip_components}" = false ] && [ -d "${default_components_dir}/components" ]; then
  mkdir -p "${staging_dir}/components/${FAKE_ID}"
  cp -r "${default_components_dir}/components/"* "${staging_dir}/components/${FAKE_ID}/"
fi

# Stage scenario-specific components (override/extend defaults)
if [ "${skip_components}" = false ] && [ -d "${scenario_dir}/components" ]; then
  mkdir -p "${staging_dir}/components/${FAKE_ID}"
  cp -r "${scenario_dir}/components/"* "${staging_dir}/components/${FAKE_ID}/"
fi

# Every staged component must carry component_group_uuid, or the CLI's
# findComponentSchemas check skips it silently: the push reports success, the
# component never lands, and the stories that use it render nothing.
if [ "${skip_components}" = false ] && [ -d "${staging_dir}/components/${FAKE_ID}" ]; then
  for component_file in "${staging_dir}/components/${FAKE_ID}"/*.json; do
    [ -f "${component_file}" ] || continue
    is_component_file "${component_file}" || continue
    if ! node -e "
      const json = JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8'));
      process.exit('component_group_uuid' in json ? 0 : 1);
    " "${component_file}"; then
      printf "Refusing to seed: %s lacks \"component_group_uuid\": null\n" \
        "$(basename "${component_file}")" >&2
      exit 1
    fi
  done
fi

# Stage scenario-specific data: either run generate.sh or copy static files
if [ -f "${scenario_dir}/generate.sh" ]; then
  bash "${scenario_dir}/generate.sh" "${staging_dir}" "${FAKE_ID}"
else
  for resource in stories assets datasources; do
    if [ -d "${scenario_dir}/${resource}" ]; then
      mkdir -p "${staging_dir}/${resource}/${FAKE_ID}"
      cp -r "${scenario_dir}/${resource}/"* "${staging_dir}/${resource}/${FAKE_ID}/"
    fi
  done
fi

# Build staged summary
for resource in components stories assets datasources; do
  count="$(count_staged "${resource}")"
  if [ "${count}" -gt 0 ]; then
    staged+=("${count} ${resource}")
  fi
done

staged_str=""
for s in "${staged[@]}"; do
  staged_str="${staged_str:+${staged_str}, }${s}"
done
printf "%s\n" "${staged_str}"

# ---------------------------------------------------------------------------
# CLI login
# ---------------------------------------------------------------------------
if ! login_out=$(node "${cli_bin}" login --token "${STORYBLOK_TOKEN}" --region eu 2>&1); then
  printf "CLI login failed:\n" >&2
  printf '%s\n' "${login_out}" | sed 's/^/  | /' >&2
  exit 1
fi

# ---------------------------------------------------------------------------
# Push resources in dependency order
#
# Pushed sequentially (not in parallel): each push is verified to have actually
# succeeded before the next runs, and assets must land before stories — stories
# remap asset IDs from the asset manifest. run_push surfaces failures instead of
# swallowing them.
# ---------------------------------------------------------------------------

# 1. Components
if [ "${skip_components}" = false ] && [ -d "${staging_dir}/components/${FAKE_ID}" ]; then
  run_push "components" node "${cli_bin}" components push --from "${FAKE_ID}" --space "${space_id}" --separate-files
fi

# 2. Datasources
if [ "${skip_datasources}" = false ] && [ -d "${staging_dir}/datasources/${FAKE_ID}" ]; then
  run_push "datasources" node "${cli_bin}" datasources push --from "${FAKE_ID}" --space "${space_id}" --separate-files
fi

# 3. Assets (must precede stories)
if [ "${skip_assets}" = false ] && [ -d "${staging_dir}/assets/${FAKE_ID}" ]; then
  # Seeding is space-scoped: never push to org shared libraries (bulk push
  # otherwise defaults to --target=all and scans accessible libraries).
  run_push "assets" node "${cli_bin}" assets push --from "${FAKE_ID}" --space "${space_id}" --target space
fi

# 4. Stories (reads asset manifest.jsonl for ID remapping automatically)
if [ "${skip_stories}" = false ] && [ -d "${staging_dir}/stories/${FAKE_ID}" ]; then
  stories_push=(node "${cli_bin}" stories push --from "${FAKE_ID}" --space "${space_id}")
  [ "${publish}" = true ] && stories_push+=(--publish)
  run_push "stories" "${stories_push[@]}"
fi

# ---------------------------------------------------------------------------
# Verify what we staged actually landed remotely
# ---------------------------------------------------------------------------
for resource in components stories assets datasources; do
  skip_var="skip_${resource}"
  if [ "${!skip_var}" = true ]; then
    continue
  fi
  expected="$(count_staged "${resource}")"
  if [ "${expected}" -gt 0 ]; then
    verify_seeded "${resource}" "${expected}"
  fi
done

if [ "${publish}" = true ] && [ "${skip_stories}" = false ] && [ "$(count_staged stories)" -gt 0 ]; then
  verify_published
fi

# ---------------------------------------------------------------------------
# Summary
# ---------------------------------------------------------------------------
pushed_summary=""
for resource in components stories assets datasources; do
  skip_var="skip_${resource}"
  if [ "${!skip_var}" = true ]; then
    continue
  fi
  count="$(count_staged "${resource}")"
  if [ "${count}" -gt 0 ]; then
    pushed_summary="${pushed_summary:+${pushed_summary}, }${count} ${resource}"
  fi
done

if [ -n "${pushed_summary}" ]; then
  printf "Seeded: %s into space %s\n" "${pushed_summary}" "${space_id}"
else
  printf "Seeded scenario '%s' into space %s\n" "${scenario}" "${space_id}"
fi
