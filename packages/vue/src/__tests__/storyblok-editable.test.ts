import { describe, expect, it } from "vitest";
import { mount } from "@vue/test-utils";
import { createSSRApp, defineComponent, h, nextTick, ref, withDirectives } from "vue";
import { renderToString } from "vue/server-renderer";

import { storyblokEditable, vEditable } from "../storyblok-editable";

const EDITABLE = `<!--#storyblok#{"name":"teaser","space":"1","uid":"abc","id":"42"}-->`;
const OTHER_EDITABLE = `<!--#storyblok#{"name":"teaser","space":"1","uid":"def","id":"42"}-->`;

const withEditable = (block: () => { _editable?: string } | undefined) =>
  defineComponent(() => () => withDirectives(h("section"), [[vEditable, block()]]));

describe("storyblokEditable", () => {
  it("should return editable attributes for a block with _editable", () => {
    expect(storyblokEditable({ _editable: EDITABLE })).toEqual({
      "data-blok-c": JSON.stringify({ name: "teaser", space: "1", uid: "abc", id: "42" }),
      "data-blok-uid": "42-abc",
    });
  });

  it("should return no attributes without _editable", () => {
    expect(storyblokEditable({})).toEqual({});
    expect(storyblokEditable(undefined)).toEqual({});
    expect(storyblokEditable(null)).toEqual({});
  });
});

describe("vEditable", () => {
  it("should set editable attributes on mount", () => {
    const wrapper = mount(withEditable(() => ({ _editable: EDITABLE })));

    expect(wrapper.find("section").attributes("data-blok-uid")).toBe("42-abc");
  });

  it("should update the attributes when the block changes", async () => {
    const block = ref<{ _editable?: string }>({ _editable: EDITABLE });
    const wrapper = mount(withEditable(() => block.value));

    block.value = { _editable: OTHER_EDITABLE };
    await nextTick();
    expect(wrapper.find("section").attributes("data-blok-uid")).toBe("42-def");

    block.value = {};
    await nextTick();
    expect(wrapper.find("section").attributes("data-blok-uid")).toBeUndefined();
    expect(wrapper.find("section").attributes("data-blok-c")).toBeUndefined();
  });

  it("should render the attributes on the server", async () => {
    const html = await renderToString(createSSRApp(withEditable(() => ({ _editable: EDITABLE }))));

    expect(html).toContain('data-blok-uid="42-abc"');
  });
});
