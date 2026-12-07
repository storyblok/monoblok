#!/usr/bin/env bash
set -euo pipefail

# Called by seed-scenario.sh with: generate.sh <staging_dir> <fake_id>
# Generates one `related-list` story relating 52 `related-N` stories through an
# `internal_stories` options field (`related_list.related`).
#
# The Content Delivery API resolves up to 50 relations into `rels`; beyond that it lists
# all of them by UUID in `rel_uuids` instead. Read with
# `resolve_relations=related_list.related`, this story makes clients fetch its relations
# in follow-up requests.
#
# Seed with --publish to read it from the CDN without version=draft.

staging_dir="$1"
fake_id="$2"

RELATED_COUNT=52

target_dir="${staging_dir}/stories/${fake_id}"
mkdir -p "${target_dir}"

related_uuids=()
for i in $(seq 1 "${RELATED_COUNT}"); do
  uuid="related-${i}"
  related_uuids+=("\"${uuid}\"")
  cat > "${target_dir}/related-${i}_${i}.json" <<JSON
{
  "id": ${i},
  "uuid": "${uuid}",
  "name": "Related ${i}",
  "slug": "related-${i}",
  "full_slug": "related-${i}",
  "content": {
    "component": "page",
    "headline": "Related ${i}"
  }
}
JSON
done

list_id=$((RELATED_COUNT + 1))
related_json="$(IFS=,; printf '%s' "${related_uuids[*]}")"
cat > "${target_dir}/related-list_${list_id}.json" <<JSON
{
  "id": ${list_id},
  "uuid": "related-list",
  "name": "Related list",
  "slug": "related-list",
  "full_slug": "related-list",
  "content": {
    "component": "related_list",
    "headline": "Related list",
    "related": [${related_json}]
  }
}
JSON
