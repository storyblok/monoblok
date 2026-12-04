import { computed, shallowRef, toValue, watch } from "vue";
import type { ComputedRef, MaybeRefOrGetter } from "vue";

import type { LivePreviewOptions } from "@storyblok/live-preview";

import { isDeepEqual } from "../utils/is-deep-equal";
import { useEditorEvent } from "./use-storyblok-editor-event";

/** Options for {@link useStoryblokState}. */
export type UseStoryblokStateOptions = LivePreviewOptions;

/**
 * The shape `useStoryblokState` needs from a story. Structural, so a story
 * typed by `@storyblok/api-client` and one serialized by Nuxt's `useFetch` or
 * `$fetch` (which rewrites nested types) are both accepted.
 */
export type StoryblokStateSource = { id: number };

/**
 * Returns a computed ref that follows `source` (the story you fetched) and
 * takes Visual Editor updates for that story in between. Updates are merged
 * over the current story, so the ref keeps the type of `source`. Only updates
 * for the same story ID are applied. A new `source` value with a different ID
 * or different content replaces any editor update; one with the same ID and
 * equal content (e.g. a refetch that returns the same story) keeps it.
 *
 * When `source` is never empty, neither is the ref. When it can be empty, e.g.
 * `useAsyncData` data before you await it, the ref is `undefined` while it is.
 *
 * Call it synchronously in `setup`, before any `await` inside your own
 * composables. `useAsyncData` returns its refs before you await it, so pass
 * them in first and await afterwards.
 *
 * Pass the same `resolveRelations` and `resolveLinks` values you use to fetch
 * the story, so updated content keeps its resolved relations.
 *
 * @example
 * ```vue
 * <script setup lang="ts">
 * import { StoryblokBlock, useStoryblokState } from "@storyblok/vue";
 *
 * const { data, error } = await client.stories.get("home");
 * if (!data) throw error;
 *
 * const story = useStoryblokState(data.story);
 * </script>
 *
 * <template>
 *   <StoryblokBlock :block="story.content" />
 * </template>
 * ```
 */
export function useStoryblokState<TStory extends StoryblokStateSource>(
  source: MaybeRefOrGetter<TStory>,
  options?: UseStoryblokStateOptions,
): ComputedRef<TStory>;
/**
 * Returns a computed ref that follows `source` (the story you fetched) and
 * takes Visual Editor updates for that story in between. `source` can be
 * empty, e.g. `useAsyncData` data before you await it; the ref is `undefined`
 * while it is.
 *
 * Call it synchronously in `setup`, before any `await` inside your own
 * composables. Pass the same `resolveRelations` and `resolveLinks` values you
 * use to fetch the story, so updated content keeps its resolved relations.
 */
export function useStoryblokState<TStory extends StoryblokStateSource>(
  source: MaybeRefOrGetter<TStory | null | undefined>,
  options?: UseStoryblokStateOptions,
): ComputedRef<TStory | undefined>;
export function useStoryblokState<TStory extends StoryblokStateSource>(
  source: MaybeRefOrGetter<TStory | null | undefined>,
  options: UseStoryblokStateOptions = {},
): ComputedRef<TStory | undefined> {
  // The latest editor update. A real source change (a refetch with new data
  // or a navigation) clears it. Comparing by value, not identity, keeps an
  // edit in progress when the source hands back an equal story: a getter that
  // builds a new object per call, or a refetch that returns the same data.
  const edit = shallowRef<TStory>();
  watch(
    () => toValue(source),
    (next, previous) => {
      if (next && previous && isSameStory(next, previous)) return;
      edit.value = undefined;
    },
    { flush: "sync" },
  );
  // The watcher above misses an ID changed in place (`source.value.id = 2`).
  watch(
    () => toValue(source)?.id,
    () => {
      edit.value = undefined;
    },
    { flush: "sync" },
  );

  const story = computed(() => edit.value ?? toValue(source) ?? undefined);

  useEditorEvent(
    (updated) => {
      const current = story.value;
      if (!current || current.id !== updated.id) return;
      edit.value = { ...current, ...updated };
    },
    { ...options, storyId: () => story.value?.id, skipWithoutContent: true },
  );

  return story;
}

/** Same reference, or same ID and deep-equal content. */
function isSameStory(a: StoryblokStateSource, b: StoryblokStateSource): boolean {
  return a === b || (a.id === b.id && isDeepEqual(a, b));
}
