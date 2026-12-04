import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import {
  createApp,
  createSSRApp,
  defineAsyncComponent,
  defineComponent,
  h,
  nextTick,
  ref,
} from "vue";
import type { Plugin } from "vue";
import { renderToString } from "vue/server-renderer";

import StoryblokBlock from "../components/StoryblokBlock";
import { createStoryblok } from "../plugin";
import { provideStoryblokBlocks, toCanonicalName } from "../registry";
import { vEditable } from "../storyblok-editable";
import type { StoryblokBlockData, StoryblokBlocksOptions } from "../types";
import { resetWarnings } from "../warn";
import Fallback from "./blocks/Fallback.vue";
import Branch from "./blocks/nested/Branch.vue";
import GlobalBranch from "./blocks/nested/GlobalBranch.vue";
import Leaf from "./blocks/nested/Leaf.vue";
import Scoped from "./blocks/Scoped.vue";
import Teaser from "./blocks/Teaser.vue";

const EDITABLE = `<!--#storyblok#{"name":"teaser","space":"1","uid":"abc","id":"42"}-->`;

const teaser = (fields: Partial<StoryblokBlockData> = {}): StoryblokBlockData => ({
  _uid: "abc",
  component: "teaser",
  headline: "Hello",
  ...fields,
});

const mountBlock = (
  options: StoryblokBlocksOptions,
  props: Record<string, unknown>,
  plugins: Plugin[] = [createStoryblok(options)],
) => mount(StoryblokBlock, { props, global: { plugins } });

describe("StoryblokBlock", () => {
  let warn: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    resetWarnings();
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    warn.mockRestore();
  });

  it("should render the registered component with the block", () => {
    const wrapper = mountBlock({ components: { teaser: Teaser } }, { block: teaser() });

    expect(wrapper.find("h2").text()).toBe("Hello");
  });

  it("should make blocks editable through the globally registered v-editable", () => {
    const wrapper = mountBlock(
      { components: { teaser: Teaser } },
      { block: teaser({ _editable: EDITABLE }) },
    );

    expect(wrapper.find("h2").attributes("data-blok-uid")).toBe("42-abc");
  });

  it("should not register v-editable again when it is already registered", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const app = createApp({ render: () => null });
    app.directive("editable", vEditable);

    app.use(createStoryblok());

    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("should pass only the block, so no editable attribute falls through", () => {
    const Bare = defineComponent({
      props: { block: { type: Object, required: true } },
      setup: () => () => h("section"),
    });
    const wrapper = mountBlock(
      { components: { teaser: Bare } },
      { block: teaser({ _editable: EDITABLE }) },
    );

    expect(wrapper.find("section").attributes()).toEqual({});
  });

  it("should forward extra props and slots to the resolved component", () => {
    const wrapper = mount(StoryblokBlock, {
      props: { block: teaser(), locale: "fr" },
      slots: { default: () => "!" },
      global: { plugins: [createStoryblok({ components: { teaser: Teaser } })] },
    });

    expect(wrapper.find("h2").attributes("data-locale")).toBe("fr");
    expect(wrapper.find("h2").text()).toBe("Hello!");
  });

  it("should resolve snake_case and kebab-case block names to PascalCase keys", () => {
    for (const component of ["emoji_randomizer", "emoji-randomizer"]) {
      const wrapper = mountBlock(
        { components: { EmojiRandomizer: Teaser } },
        { block: teaser({ component }) },
      );
      expect(wrapper.find("h2").exists()).toBe(true);
    }
  });

  it("should render async components once loaded", async () => {
    const wrapper = mountBlock(
      { components: { teaser: defineAsyncComponent(async () => Teaser) } },
      { block: teaser() },
    );
    await flushPromises();

    expect(wrapper.find("h2").text()).toBe("Hello");
  });

  it("should render the fallback for unregistered block types", () => {
    const wrapper = mountBlock(
      { components: {}, fallback: Fallback },
      { block: teaser({ component: "unknown" }) },
    );

    expect(wrapper.find(".fallback").text()).toBe("unknown");
  });

  it("should not resolve inherited object keys as block components", () => {
    const wrapper = mountBlock(
      { components: {}, fallback: Fallback },
      { block: teaser({ component: "constructor" }) },
    );

    expect(wrapper.find(".fallback").text()).toBe("constructor");
  });

  it("should render nothing and warn once for unregistered types", () => {
    const plugin = createStoryblok({ components: {} });
    const App = defineComponent(() => () => [
      h(StoryblokBlock, { block: teaser({ component: "unknown" }) }),
      h(StoryblokBlock, { block: teaser({ component: "unknown" }) }),
    ]);

    const wrapper = mount(App, { global: { plugins: [plugin] } });

    expect(wrapper.text()).toBe("");
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('"unknown"');
  });

  it("should render nothing and warn once without an installed registry", () => {
    mountBlock({}, { block: teaser() }, []);
    mountBlock({}, { block: teaser() }, []);

    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("createStoryblok"));
  });

  it("should render nothing and warn when the block is undefined", () => {
    mountBlock({ components: { teaser: Teaser } }, { block: undefined });

    expect(warn).toHaveBeenCalledWith(expect.stringContaining("undefined `block` prop"));
  });

  it("should warn instead of throwing when the block has no component field", () => {
    const story = { id: 1, content: teaser() };
    const wrapper = mountBlock({ components: { teaser: Teaser } }, { block: story });

    expect(wrapper.html()).toBe("");
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("story.content"));
  });

  it("should render the fallback when the block has no component field", () => {
    const wrapper = mountBlock(
      { components: {}, fallback: Fallback },
      { block: { id: 1, content: teaser() } },
    );

    expect(wrapper.find(".fallback").exists()).toBe(true);
  });

  it("should not warn when warnings is false", () => {
    mountBlock({ components: {}, warnings: false }, { block: teaser({ component: "unknown" }) });
    mountBlock({ components: {}, warnings: false }, { block: undefined });
    mountBlock({ components: {}, warnings: false }, { block: { id: 1 } });

    expect(warn).not.toHaveBeenCalled();
  });

  it("should warn in production", () => {
    vi.stubEnv("NODE_ENV", "production");
    try {
      mountBlock({ components: {} }, { block: teaser({ component: "unknown" }) });
    } finally {
      vi.unstubAllEnvs();
    }

    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("should stop warning after 100 distinct warnings", () => {
    const blocks = Array.from({ length: 101 }, (_, i) => teaser({ component: `type-${i}` }));
    const App = defineComponent(() => () => blocks.map((block) => h(StoryblokBlock, { block })));

    mount(App, { global: { plugins: [createStoryblok({ components: {} })] } });

    expect(warn).toHaveBeenCalledTimes(100);
  });

  it("should inherit warnings in provideStoryblokBlocks unless it sets them", () => {
    const Inherits = defineComponent(() => {
      provideStoryblokBlocks({ components: {} });
      return () => h(StoryblokBlock, { block: teaser({ component: "inherited" }) });
    });
    const Enables = defineComponent(() => {
      provideStoryblokBlocks({ components: {}, warnings: true });
      return () => h(StoryblokBlock, { block: teaser({ component: "enabled" }) });
    });

    mount(
      defineComponent(() => () => [h(Inherits), h(Enables)]),
      { global: { plugins: [createStoryblok({ components: {}, warnings: false })] } },
    );

    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('"enabled"');
  });

  it("should register StoryblokBlock globally, so blocks render nested blocks without importing it", () => {
    const wrapper = mountBlock(
      { components: { branch: GlobalBranch, leaf: Leaf } },
      {
        block: {
          _uid: "1",
          component: "branch",
          body: [{ _uid: "2", component: "leaf", text: "Nested" }],
        },
      },
    );

    expect(wrapper.find(".global-branch").text()).toBe("Nested");
    expect(warn).not.toHaveBeenCalled();
  });

  it("should keep a StoryblokBlock component the app registered itself", () => {
    const Own = defineComponent(() => () => h("p", "own"));
    const app = createApp({});
    app.component("StoryblokBlock", Own);
    app.use(createStoryblok());

    expect(app.component("StoryblokBlock")).toBe(Own);
  });

  it("should render nested blocks with the same registry", () => {
    const wrapper = mountBlock(
      { components: { branch: Branch, leaf: Leaf } },
      {
        block: {
          component: "branch",
          body: [
            { _uid: "1", component: "leaf", text: "one" },
            { _uid: "2", component: "leaf", text: "two" },
          ],
        },
      },
    );

    expect(wrapper.findAll(".leaf").map((leaf) => leaf.text())).toEqual(["one", "two"]);
  });

  it("should let provideStoryblokBlocks override components for its subtree", () => {
    const App = defineComponent(() => () => [
      h(StoryblokBlock, { block: teaser() }),
      h(Scoped, { block: teaser() }),
    ]);

    const wrapper = mount(App, {
      global: { plugins: [createStoryblok({ components: { teaser: Teaser } })] },
    });

    expect(wrapper.find("h2").text()).toBe("Hello");
    expect(wrapper.find(".fallback").text()).toBe("teaser");
  });

  it("should let provideStoryblokBlocks override a component registered under another spelling", () => {
    const Override = defineComponent(() => () => h("p", { class: "override" }));
    const Subtree = defineComponent(() => {
      provideStoryblokBlocks({ components: { Teaser: Override } });
      return () => h(StoryblokBlock, { block: teaser() });
    });

    const wrapper = mount(Subtree, {
      global: { plugins: [createStoryblok({ components: { teaser: Teaser } })] },
    });

    expect(wrapper.find(".override").exists()).toBe(true);
    expect(wrapper.find("h2").exists()).toBe(false);
  });

  it("should fall back to inherited components that the subtree does not override", () => {
    const Subtree = defineComponent(() => {
      provideStoryblokBlocks({ components: { other: Fallback } });
      return () => h(StoryblokBlock, { block: teaser() });
    });

    const wrapper = mount(Subtree, {
      global: { plugins: [createStoryblok({ components: { teaser: Teaser } })] },
    });

    expect(wrapper.find("h2").text()).toBe("Hello");
  });

  it("should keep registries of separate apps isolated", () => {
    const a = mountBlock({ components: { teaser: Teaser } }, { block: teaser() });
    const b = mountBlock({ components: {}, fallback: Fallback }, { block: teaser() });

    expect(a.find("h2").exists()).toBe(true);
    expect(b.find(".fallback").exists()).toBe(true);
  });

  it("should re-render when the block is replaced", async () => {
    const block = ref(teaser());
    const App = defineComponent(() => () => h(StoryblokBlock, { block: block.value }));
    const wrapper = mount(App, {
      global: { plugins: [createStoryblok({ components: { teaser: Teaser } })] },
    });

    block.value = teaser({ headline: "Updated" });
    await nextTick();

    expect(wrapper.find("h2").text()).toBe("Updated");
  });

  it("should render on the server with editable attributes", async () => {
    const app = createSSRApp(() => h(StoryblokBlock, { block: teaser({ _editable: EDITABLE }) }));
    app.use(createStoryblok({ components: { teaser: Teaser } }));

    const html = await renderToString(app);

    expect(html).toContain('data-blok-uid="42-abc"');
    expect(html).toContain("Hello");
  });
});

describe("block name matching", () => {
  let warn: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    resetWarnings();
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    warn.mockRestore();
  });

  it.each([
    ["teaser_card", "teaser-card"],
    ["teaser-card", "teaser_card"],
    ["TeaserCard", "teaser_card"],
    ["teaserCard", "TeaserCard"],
    ["emojiRandomizer", "emoji-randomizer"],
    ["Hero2Col", "hero_2_col"],
    ["hero_2_col", "Hero2Col"],
  ])("should render a %s key for a %s block", (key, component) => {
    const wrapper = mountBlock({ components: { [key]: Teaser } }, { block: teaser({ component }) });

    expect(wrapper.find("h2").exists()).toBe(true);
  });

  it("should not match names that differ by more than spelling", () => {
    const wrapper = mountBlock(
      { components: { teaser_card: Teaser }, fallback: Fallback },
      { block: teaser({ component: "teasercard" }) },
    );

    expect(wrapper.find(".fallback").exists()).toBe(true);
  });

  const Other = defineComponent({
    props: { block: { type: Object, required: true } },
    setup: () => () => h("p", { class: "other" }),
  });

  it("should render each of two keys that differ only in spelling for its exact block name", () => {
    const options = { components: { teaser: Teaser, Teaser: Other } };

    expect(mountBlock(options, { block: teaser() }).find("h2").exists()).toBe(true);
    expect(
      mountBlock(options, { block: teaser({ component: "Teaser" }) })
        .find(".other")
        .exists(),
    ).toBe(true);
    expect(warn).not.toHaveBeenCalled();
  });

  it("should prefer an exact key over an earlier one that matches only by spelling", () => {
    const wrapper = mountBlock(
      { components: { EmojiRandomizer: Teaser, emoji_randomizer: Other } },
      { block: teaser({ component: "emoji_randomizer" }) },
    );

    expect(wrapper.find(".other").exists()).toBe(true);
  });

  it("should render the first key and warn when a block matches several keys only by spelling", () => {
    const wrapper = mountBlock(
      { components: { teaser_card: Teaser, TeaserCard: Other } },
      { block: teaser({ component: "teaserCard" }) },
    );

    expect(wrapper.find("h2").exists()).toBe(true);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toContain('"teaser_card", "TeaserCard"');
  });

  it("should warn about ambiguous matches in provideStoryblokBlocks", () => {
    const Subtree = defineComponent(() => {
      provideStoryblokBlocks({ components: { teaser_card: Teaser, TeaserCard: Other } });
      return () => h(StoryblokBlock, { block: teaser({ component: "teaser-card" }) });
    });
    const wrapper = mount(Subtree, { global: { plugins: [createStoryblok()] } });

    expect(wrapper.find("h2").exists()).toBe(true);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("should not warn about ambiguous matches when warnings is false", () => {
    mountBlock(
      { components: { teaser_card: Teaser, TeaserCard: Other }, warnings: false },
      { block: teaser({ component: "teaserCard" }) },
    );

    expect(warn).not.toHaveBeenCalled();
  });

  it("should canonicalize names to kebab-case", () => {
    expect(toCanonicalName("EmojiRandomizer")).toBe("emoji-randomizer");
    expect(toCanonicalName("emoji_randomizer")).toBe("emoji-randomizer");
    expect(toCanonicalName("hero_2_col")).toBe(toCanonicalName("Hero2Col"));
  });
});
