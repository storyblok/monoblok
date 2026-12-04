// Type tests, checked by `test:types` (vue-tsc). Vitest does not run this file.
import { ref, shallowRef } from "vue";
import type { ComputedRef, Ref } from "vue";
import { expectTypeOf } from "vitest";

import { useStoryblokState } from "../composables/use-storyblok-state";

type Story = { id: number; name: string };
declare const story: Story;
declare const maybeStory: Story | undefined;
declare const nullableStory: Story | null;
declare const data: { story: Story } | undefined;
/** `useAsyncData` data in Nuxt 4. */
declare const asyncData: Ref<Story | undefined>;
/** `useAsyncData` data in Nuxt 3. */
declare const nuxt3AsyncData: Ref<Story | null>;

// A source that is never empty gives a ref that is never empty.
expectTypeOf(useStoryblokState(story)).toEqualTypeOf<ComputedRef<Story>>();
// `ref()` types the value as both the read and the write type, which are the same shape here.
expectTypeOf(useStoryblokState(ref(story)).value.name).toEqualTypeOf<string>();
expectTypeOf(useStoryblokState(shallowRef(story))).toEqualTypeOf<ComputedRef<Story>>();
expectTypeOf(useStoryblokState(() => story)).toEqualTypeOf<ComputedRef<Story>>();
expectTypeOf(useStoryblokState(story, { resolveRelations: ["a.b"] })).toEqualTypeOf<
  ComputedRef<Story>
>();

// A source that can be empty gives a ref that can be `undefined`.
expectTypeOf(useStoryblokState(maybeStory)).toEqualTypeOf<ComputedRef<Story | undefined>>();
expectTypeOf(useStoryblokState(nullableStory)).toEqualTypeOf<ComputedRef<Story | undefined>>();
expectTypeOf(useStoryblokState(data?.story)).toEqualTypeOf<ComputedRef<Story | undefined>>();
expectTypeOf(useStoryblokState(() => data?.story)).toEqualTypeOf<ComputedRef<Story | undefined>>();
expectTypeOf(useStoryblokState(asyncData)).toEqualTypeOf<ComputedRef<Story | undefined>>();
expectTypeOf(useStoryblokState(nuxt3AsyncData)).toEqualTypeOf<ComputedRef<Story | undefined>>();
expectTypeOf(useStoryblokState(shallowRef<Story>())).toEqualTypeOf<
  ComputedRef<Story | undefined>
>();
expectTypeOf(useStoryblokState(asyncData, { resolveRelations: ["a.b"] })).toEqualTypeOf<
  ComputedRef<Story | undefined>
>();
