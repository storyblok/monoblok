import type { ComputedRef } from "vue";

import type { Story } from "@storyblok/live-preview";

import { useStoryblokState } from "./composables/use-storyblok-state";

/**
 * Compile-time checks for `useStoryblokState`. Never called: the composable
 * needs a component instance.
 */
export function typeChecks(): void {
  // A typed story keeps its fields, e.g. `name` for `useHead`.
  type TypedStory = Story & { name: string };
  const typed = useStoryblokState({} as TypedStory);
  const name: string | undefined = typed.value?.name;

  // A story serialized by Nuxt's `useFetch`/`$fetch` loses its nested types
  // but is still accepted.
  type SerializedStory = { id: number; name: string; content: Record<string, unknown> };
  const serialized: ComputedRef<SerializedStory | undefined> = useStoryblokState(
    () => ({}) as SerializedStory | undefined,
  );

  // @ts-expect-error a story needs a numeric id
  useStoryblokState({ name: "missing id" });

  void name;
  void serialized;
}
