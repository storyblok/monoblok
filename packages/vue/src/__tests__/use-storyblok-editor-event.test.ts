import { afterEach, describe, expect, it, vi } from "vitest";
import { mount } from "@vue/test-utils";
import { defineComponent, ref } from "vue";

import type { LivePreviewStory } from "@storyblok/live-preview";

import { useStoryblokEditorEvent } from "../composables/use-storyblok-editor-event";
import type { UseStoryblokEditorEventOptions } from "../composables/use-storyblok-editor-event";

const { onStoryblokEditorEvent } = vi.hoisted(() => ({ onStoryblokEditorEvent: vi.fn() }));

vi.mock("@storyblok/live-preview", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@storyblok/live-preview")>()),
  onStoryblokEditorEvent,
}));

type Emit = (story: LivePreviewStory) => void;

/** Mocks the synchronous subscription and exposes the registered callback. */
const subscribe = (unsubscribe = vi.fn()) => {
  let emit: Emit = () => {};
  onStoryblokEditorEvent.mockImplementationOnce((callback: Emit) => {
    emit = callback;
    return unsubscribe;
  });
  return { emit: (story: LivePreviewStory) => emit(story), unsubscribe };
};

const mountWith = (callback: Emit, options?: UseStoryblokEditorEventOptions) =>
  mount(
    defineComponent({
      setup() {
        useStoryblokEditorEvent(callback, options);
        return () => null;
      },
    }),
  );

describe("useStoryblokEditorEvent", () => {
  afterEach(() => {
    onStoryblokEditorEvent.mockReset();
    vi.restoreAllMocks();
  });

  it("should subscribe once mounted with the live preview options", () => {
    subscribe();
    const onChange = vi.fn();
    const onError = vi.fn();

    mountWith(vi.fn(), { resolveRelations: ["a.b"], storyId: 1, onChange, onError });

    expect(onStoryblokEditorEvent).toHaveBeenCalledWith(expect.any(Function), {
      resolveRelations: ["a.b"],
      onChange,
      onError,
    });
  });

  it("should deliver stories to the callback", () => {
    const { emit } = subscribe();
    const callback = vi.fn();

    mountWith(callback);
    emit({ id: 1 });

    expect(callback).toHaveBeenCalledWith({ id: 1 });
  });

  it("should only deliver stories matching storyId", () => {
    const { emit } = subscribe();
    const callback = vi.fn();
    const storyId = ref(1);

    mountWith(callback, { storyId });
    emit({ id: 2 });
    storyId.value = 2;
    emit({ id: 2 });

    expect(callback).toHaveBeenCalledTimes(1);
    expect(callback).toHaveBeenCalledWith({ id: 2 });
  });

  it("should unsubscribe on unmount and ignore later events", () => {
    const { emit, unsubscribe } = subscribe();
    const callback = vi.fn();

    const wrapper = mountWith(callback);
    wrapper.unmount();
    emit({ id: 1 });

    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(callback).not.toHaveBeenCalled();
  });

  it("should warn and not subscribe when called outside a component's setup", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    useStoryblokEditorEvent(vi.fn());

    expect(warn).toHaveBeenCalledWith(expect.stringContaining("before any `await`"));
    expect(onStoryblokEditorEvent).not.toHaveBeenCalled();
  });
});

describe("useStoryblokEditorEvent with the real @storyblok/live-preview", () => {
  it("should mount and unmount without throwing outside the Visual Editor", async () => {
    const actual =
      await vi.importActual<typeof import("@storyblok/live-preview")>("@storyblok/live-preview");
    onStoryblokEditorEvent.mockImplementation(actual.onStoryblokEditorEvent);
    const errorHandler = vi.fn();

    const wrapper = mount(
      defineComponent({
        setup() {
          useStoryblokEditorEvent(vi.fn());
          return () => null;
        },
      }),
      { global: { config: { errorHandler } } },
    );
    wrapper.unmount();

    expect(errorHandler).not.toHaveBeenCalled();
    onStoryblokEditorEvent.mockReset();
  });
});
