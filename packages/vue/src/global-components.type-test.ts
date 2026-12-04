import type { GlobalComponents } from "vue";

import type StoryblokBlock from "./components/StoryblokBlock";

/**
 * Compile-time check: `createStoryblok` registers `StoryblokBlock` globally,
 * so it must be declared in Vue's `GlobalComponents` for vue-tsc and IDEs to
 * type-check it in templates that don't import it.
 */
export type StoryblokBlockIsGloballyDeclared =
  GlobalComponents["StoryblokBlock"] extends typeof StoryblokBlock ? true : never;
const assertDeclared: StoryblokBlockIsGloballyDeclared = true;
export { assertDeclared };
