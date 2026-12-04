import type { GlobalDirectives } from "vue";

import type { vEditable } from "./storyblok-editable";

/**
 * Compile-time regression test for https://github.com/storyblok/monoblok/issues/620
 * `v-editable` must be declared in Vue's `GlobalDirectives` so that
 * vue-tsc/Volar recognize it in templates under `strictTemplates`.
 */
export type VEditableIsGloballyDeclared = GlobalDirectives["vEditable"] extends typeof vEditable
  ? true
  : never;
const assertDeclared: VEditableIsGloballyDeclared = true;
export { assertDeclared };
