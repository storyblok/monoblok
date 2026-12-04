import { getCurrentInstance, onMounted, onUnmounted, toValue } from "vue";
import type { MaybeRefOrGetter } from "vue";

import { onStoryblokEditorEvent } from "@storyblok/live-preview";
import type { LivePreviewOptions, LivePreviewStory, Story } from "@storyblok/live-preview";

/** Options for {@link useStoryblokEditorEvent}. */
export type UseStoryblokEditorEventOptions = LivePreviewOptions & {
  /**
   * Only deliver updates for the story with this ID. Accepts a value, a ref,
   * or a getter, read on every event. Without it, the callback receives every
   * story the Visual Editor sends.
   */
  storyId?: MaybeRefOrGetter<number | undefined>;
};

/** Internal options, used by `useStoryblokState`. Not exported from the package. */
export type EditorEventOptions = UseStoryblokEditorEventOptions & {
  /**
   * Drop stories without `content`, which the Preview Bridge sends while the
   * editor shows a previous version (visual history).
   */
  skipWithoutContent?: boolean;
};

/**
 * Subscribes to Visual Editor changes for the lifetime of the calling
 * component. Loads the Storyblok Bridge once mounted and unsubscribes when the
 * component unmounts. Does nothing during SSR or outside the Visual Editor.
 *
 * Call it synchronously in `setup`, before any `await` inside your own
 * composables: Vue only restores the component instance after a top-level
 * `await` in `<script setup>`.
 *
 * Pass the same `resolveRelations` and `resolveLinks` values you use to fetch
 * the story, so updated content keeps its resolved relations. Pass `onChange`
 * to refetch instead of reloading the page when the story is saved or
 * published, e.g. `onChange: () => refreshNuxtData()`.
 *
 * @example
 * ```vue
 * <script setup lang="ts">
 * import { ref } from "vue";
 * import { useStoryblokEditorEvent } from "@storyblok/vue";
 *
 * const story = ref(await fetchStory("home"));
 *
 * useStoryblokEditorEvent((newStory) => (story.value = newStory), {
 *   storyId: () => story.value.id,
 *   resolveRelations: ["featured-articles.posts"],
 * });
 * </script>
 * ```
 */
export function useStoryblokEditorEvent<TStory extends Story = Story>(
  callback: (story: LivePreviewStory<TStory>) => void,
  options: UseStoryblokEditorEventOptions = {},
): void {
  useEditorEvent(callback, options);
}

/**
 * Implementation of {@link useStoryblokEditorEvent}, plus the internal
 * `skipWithoutContent` filter used by `useStoryblokState`.
 */
export function useEditorEvent<TStory extends Story = Story>(
  callback: (story: LivePreviewStory<TStory>) => void,
  options: EditorEventOptions = {},
): void {
  if (!getCurrentInstance()) {
    console.warn(
      "[storyblok] useStoryblokEditorEvent and useStoryblokState must be called synchronously " +
        "in a component's setup, before any `await` in your own composables. " +
        "Visual Editor updates are disabled for this call.",
    );
    return;
  }

  const { storyId, skipWithoutContent = false, ...livePreviewOptions } = options;
  let mounted = false;
  let unsubscribe: (() => void) | undefined;

  onMounted(() => {
    mounted = true;
    // Synchronous, and never throws: Preview Bridge load failures go to
    // `onError` (`console.error` by default).
    unsubscribe = onStoryblokEditorEvent<TStory>((story) => {
      if (!mounted) return;
      const id = toValue(storyId);
      if (id !== undefined && story.id !== id) return;
      if (skipWithoutContent && story.content == null) return;
      callback(story);
    }, livePreviewOptions);
  });

  onUnmounted(() => {
    mounted = false;
    unsubscribe?.();
    unsubscribe = undefined;
  });
}
