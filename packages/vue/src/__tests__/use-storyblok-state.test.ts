import { afterEach, describe, expect, it, vi } from "vitest";
import { mount } from "@vue/test-utils";
import { createSSRApp, defineComponent, h, nextTick, ref, shallowRef } from "vue";
import type { MaybeRefOrGetter } from "vue";
import { renderToString } from "vue/server-renderer";

import type { LivePreviewStory } from "@storyblok/live-preview";

import { useStoryblokState } from "../composables/use-storyblok-state";

const { onStoryblokEditorEvent } = vi.hoisted(() => ({ onStoryblokEditorEvent: vi.fn() }));

vi.mock("@storyblok/live-preview", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@storyblok/live-preview")>()),
  onStoryblokEditorEvent,
}));

type Emit = (story: LivePreviewStory) => void;
type TestStory = LivePreviewStory & { name?: string };

/** Captures the subscribed callback; `emit` calls it once the component has mounted. */
const captureEmit = (): { emit: Emit } => {
  let subscribed: Emit = () => {};
  onStoryblokEditorEvent.mockImplementationOnce((callback: Emit) => {
    subscribed = callback;
    return () => {};
  });
  return { emit: (story) => subscribed(story) };
};

const mountWith = (source: MaybeRefOrGetter<TestStory | undefined>) => {
  let story: ReturnType<typeof useStoryblokState<TestStory>> | undefined;
  mount(
    defineComponent({
      setup() {
        story = useStoryblokState(source, { resolveRelations: ["a.b"] });
        return () => null;
      },
    }),
  );
  if (!story) throw new Error("composable did not run");
  return story;
};

describe("useStoryblokState", () => {
  afterEach(() => {
    onStoryblokEditorEvent.mockReset();
  });

  it("should start with the source story", () => {
    captureEmit();

    const story = mountWith({ id: 1, content: { component: "page" } });

    expect(story.value?.id).toBe(1);
  });

  it("should merge editor updates for the same story over the fetched one", () => {
    const { emit } = captureEmit();
    const story = mountWith({ id: 1, name: "Home" });

    emit({ id: 1, content: { component: "page", title: "Updated" } });

    expect(story.value).toEqual({
      id: 1,
      name: "Home",
      content: { component: "page", title: "Updated" },
    });
  });

  it("should ignore editor updates for other stories", () => {
    const { emit } = captureEmit();
    const story = mountWith({ id: 1 });

    emit({ id: 2, content: { component: "page" } });

    expect(story.value?.id).toBe(1);
  });

  it("should ignore editor updates without content", () => {
    const { emit } = captureEmit();
    const story = mountWith({ id: 1, content: { component: "page", title: "Current" } });

    emit({ id: 1 });

    expect(story.value?.content).toEqual({ component: "page", title: "Current" });
  });

  it("should follow the source when it changes", async () => {
    captureEmit();
    const source = shallowRef<TestStory>({ id: 1 });
    const story = mountWith(source);

    source.value = { id: 2 };
    await nextTick();

    expect(story.value?.id).toBe(2);
  });

  it("should keep an editor update until the source changes", async () => {
    const { emit } = captureEmit();
    const source = shallowRef<TestStory>({ id: 1, name: "Old" });
    const story = mountWith(source);

    emit({ id: 1, content: { component: "page" }, name: "Edited" });
    expect(story.value?.name).toBe("Edited");

    source.value = { id: 1, name: "Refetched" };
    await nextTick();

    expect(story.value?.name).toBe("Refetched");
  });

  it("should drop an editor update when the source story ID changes in place", () => {
    const { emit } = captureEmit();
    const source = ref<TestStory>({ id: 1, name: "One" });
    const story = mountWith(source);

    emit({ id: 1, content: { component: "page" }, name: "Edited" });
    source.value.id = 2;
    source.value.name = "Two";

    expect(story.value).toMatchObject({ id: 2, name: "Two" });
    emit({ id: 2, content: { component: "page" }, name: "Edited two" });
    expect(story.value?.name).toBe("Edited two");
  });

  it("should keep an editor update when the source changes to an equal story", () => {
    const { emit } = captureEmit();
    const source = shallowRef<TestStory>({ id: 1, name: "Home" });
    const story = mountWith(source);

    emit({ id: 1, content: { component: "page" }, name: "Edited" });
    source.value = { name: "Home", id: 1 };

    expect(story.value?.name).toBe("Edited");
  });

  it("should keep editor updates when the source getter builds a new object per call", () => {
    const { emit } = captureEmit();
    const data = shallowRef<TestStory>({ id: 1, name: "Home" });
    const story = mountWith(() => ({ ...data.value }));

    emit({ id: 1, content: { component: "page" }, name: "Edited" });

    expect(story.value?.name).toBe("Edited");
  });

  it("should take the first editor update after the source is filled", () => {
    const { emit } = captureEmit();
    const source = shallowRef<TestStory>();
    const story = mountWith(source);

    source.value = { id: 1, name: "Home" };
    emit({ id: 1, content: { component: "page" }, name: "Edited" });

    expect(story.value?.name).toBe("Edited");
  });

  it("should render a source that is filled after the call during SSR", async () => {
    const app = createSSRApp(
      defineComponent({
        setup() {
          const source = shallowRef<TestStory>();
          const story = useStoryblokState(source);
          source.value = { id: 1, name: "Home" };
          return () => h("p", story.value?.name);
        },
      }),
    );

    expect(await renderToString(app)).toBe("<p>Home</p>");
  });

  it("should pass live preview options through", () => {
    captureEmit();

    mountWith({ id: 1 });

    expect(onStoryblokEditorEvent).toHaveBeenCalledWith(expect.any(Function), {
      resolveRelations: ["a.b"],
    });
  });
});
