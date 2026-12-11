// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { createSSRApp, defineAsyncComponent, defineComponent, h } from "vue";
import { renderToString } from "vue/server-renderer";

import { StoryblokBlock, StoryblokVue } from "../index";

const LegacyTeaser = defineComponent({
  props: { blok: { type: Object, required: true } },
  setup: (props) => () => h("article", String(props.blok.component)),
});

describe("StoryblokBlock during server-side rendering", () => {
  it("should pass `blok` to an async component, like a Nuxt global component, that declares only `blok`", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const app = createSSRApp(() =>
      h(StoryblokBlock, { block: { _uid: "1", component: "teaser" } }),
    );
    app.use(StoryblokVue);
    app.component(
      "Teaser",
      defineAsyncComponent(async () => LegacyTeaser),
    );

    const html = await renderToString(app);

    expect(html).toBe("<article>teaser</article>");
    expect(warn).not.toHaveBeenCalledWith(
      expect.stringContaining("Missing required prop"),
      expect.anything(),
    );
    warn.mockRestore();
  });
});
