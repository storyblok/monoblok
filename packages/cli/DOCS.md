<!-- target: src/content/docs/docs/tooling/cli/components/push.mdx (imports) -->

```mdx
import { Aside, Badge } from "@astrojs/starlight/components";
```

<!-- target: src/content/docs/docs/tooling/cli/components/push.mdx#prerequisites (append to the list) -->

- For component presets that reference stories or assets, first push the stories and assets to the
  target space using `stories push` and `assets push`. Refer to
  [Story and asset references in presets](#story-and-asset-references-in-presets).

<!-- target: src/content/docs/docs/tooling/cli/components/push.mdx#story-and-asset-references-in-presets (new section after "Selective push") -->

## Story and asset references in presets

<Badge text="4.28.1" variant="note" /> _Updated in_

A component preset can reference stories and assets, for example in a link field. Stories and assets
have different IDs in each space, so when `--from` names another space, `components push` replaces
each reference with the matching story or asset in the target space. The command looks for a match
in this order:

1. The manifests that `stories push` and `assets push` write, if the mapped story or asset exists in
   the target space.
2. A story with the same full slug in the target space. This step reads the referenced stories from
   the source space, so it only runs when `--from` is a space ID.

When a reference has no match, the command keeps the reference unchanged and shows a warning. To fix
the reference, push the missing stories and assets to the target space, then run `components push`
again.
