// Type tests, checked by `test:types` (vue-tsc). Vitest does not run this file.
import { defineAsyncComponent, h } from "vue";
import type { FunctionalComponent } from "vue";

import { createStoryblok } from "../plugin";
import { provideStoryblokBlocks } from "../registry";
import type { StoryblokBlockComponentProps } from "../types";
import Fallback from "./blocks/Fallback.vue";
import JsBlockProp from "./blocks/JsBlockProp.vue";
import Branch from "./blocks/nested/Branch.vue";
import NoBlockProp from "./blocks/NoBlockProp.vue";
import RequiredExtraProp from "./blocks/RequiredExtraProp.vue";
import Teaser from "./blocks/Teaser.vue";

// Components that accept `block`, with typed fields or other props.
createStoryblok({
  components: {
    teaser: Teaser,
    branch: Branch,
    requiredExtraProp: RequiredExtraProp,
    jsBlockProp: JsBlockProp,
    asyncTeaser: defineAsyncComponent(() => import("./blocks/Teaser.vue")),
  },
  fallback: Fallback,
});

const Functional: FunctionalComponent<StoryblokBlockComponentProps & { locale?: string }> = () =>
  h("div");
provideStoryblokBlocks({ components: { functional: Functional } });

// Components that don't accept `block`.
// @ts-expect-error A component without a `block` prop can't render a block.
createStoryblok({ components: { teaser: NoBlockProp } });

// @ts-expect-error The fallback receives `block` too.
createStoryblok({ fallback: NoBlockProp });

provideStoryblokBlocks({
  // @ts-expect-error An async component is checked by what it loads.
  components: { teaser: defineAsyncComponent(() => import("./blocks/NoBlockProp.vue")) },
});

const NoBlockFunctional: FunctionalComponent<{ headline: string }> = () => h("div");
// @ts-expect-error A functional component without `block`.
provideStoryblokBlocks({ components: { teaser: NoBlockFunctional } });
