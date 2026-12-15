// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { morphStoryblokDom } from "@storyblok/live-preview";
import {
  recordRenderedIslands,
  unmountDetachedIslands,
  updateIsland,
} from "../src/live-preview/islands";

const island = (props: string, inner: string, extra = "") =>
  `<astro-island uid="u" component-url="/Counter.jsx" component-export="default" renderer-url="/react.js" props='${props}' client="load" ${extra}>${inner}</astro-island>`;

const morph = (html: string) => {
  const nextBody = document.implementation.createHTMLDocument().body;
  nextBody.innerHTML = html;
  recordRenderedIslands(nextBody);
  morphStoryblokDom(document.body, nextBody, {
    mergeClientAttributes: true,
    onBeforeElUpdated: updateIsland,
  });
};

const counter = (count: string, headline: string) =>
  `<div><pre>${count}</pre><p>${headline}</p></div>`;

describe("updateIsland", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("hands new props to a hydrated island without touching its DOM", () => {
    // Hydrated (no `ssr`), and the user clicked "+" twice.
    document.body.innerHTML = `<main>${island('{"h":"Old"}', counter("2", "Old"))}</main>`;
    const live = document.querySelector("astro-island")!;
    const mutations: string[] = [];
    new MutationObserver((records) => {
      mutations.push(...records.map((record) => record.attributeName ?? record.type));
    }).observe(live, { attributes: true, childList: true, subtree: true, characterData: true });

    morph(`<main>${island('{"h":"New"}', counter("0", "New"), "ssr")}</main>`);

    expect(document.querySelector("astro-island")).toBe(live);
    expect(live.getAttribute("props")).toBe('{"h":"New"}');
    expect(live.querySelector("pre")!.textContent).toBe("2");
    return Promise.resolve().then(() => {
      // `ssr` first: the renderer re-renders only an island marked `ssr`.
      expect(mutations).toEqual(["ssr", "props"]);
    });
  });

  it("leaves a hydrated island alone when its props didn't change", () => {
    document.body.innerHTML = `<main>${island('{"h":"A"}', counter("2", "A"))}</main>`;

    morph(`<main>${island('{"h":"A"}', counter("0", "A"), "ssr")}<p>New sibling</p></main>`);

    const live = document.querySelector("astro-island")!;
    expect(live.hasAttribute("ssr")).toBe(false);
    expect(live.querySelector("pre")!.textContent).toBe("2");
    expect(document.querySelector("main > p")!.textContent).toBe("New sibling");
  });

  it("morphs an island that hasn't hydrated yet like any other element", () => {
    document.body.innerHTML = `<main>${island('{"h":"Old"}', counter("0", "Old"), "ssr")}</main>`;

    morph(`<main>${island('{"h":"New"}', counter("0", "New"), "ssr")}</main>`);

    expect(document.querySelector("astro-island p")!.textContent).toBe("New");
  });

  it("replaces a hydrated island when its slot content changes", () => {
    document.body.innerHTML = `<main>${island("{}", "<div><astro-slot>Old</astro-slot></div>")}</main>`;
    const live = document.querySelector("astro-island")!;

    morph(`<main>${island("{}", "<div><astro-slot>New</astro-slot></div>", "ssr")}</main>`);

    const replaced = document.querySelector("astro-island")!;
    expect(replaced).not.toBe(live);
    expect(replaced.hasAttribute("ssr")).toBe(true);
    expect(replaced.querySelector("astro-slot")!.textContent).toBe("New");
  });

  it("keeps a hydrated island when only client state in a slot changed before the first update", () => {
    const slot = (open: string) =>
      `<div><astro-slot><details${open}><summary>Q</summary></details></astro-slot></div>`;
    document.body.innerHTML = `<main>${island('{"h":"Old"}', slot(""))}</main>`;
    const live = document.querySelector("astro-island")!;
    const details = live.querySelector("details")!;
    // What the inline script recorded before the user opened the disclosure.
    const serverAttributes = new WeakMap<Element, Map<string, string>>([[details, new Map()]]);
    details.setAttribute("open", "");
    const nextBody = document.implementation.createHTMLDocument().body;
    nextBody.innerHTML = `<main>${island('{"h":"New"}', slot(""), "ssr")}</main>`;
    recordRenderedIslands(nextBody);

    morphStoryblokDom(document.body, nextBody, {
      mergeClientAttributes: true,
      onBeforeElUpdated: (fromEl, toEl) => updateIsland(fromEl, toEl, serverAttributes),
    });

    expect(document.querySelector("astro-island")).toBe(live);
    expect(live.getAttribute("props")).toBe('{"h":"New"}');
    expect(details.hasAttribute("open")).toBe(true);
  });

  it("keeps an island an update added when only client state in its slot changed", () => {
    const slot = `<div><astro-slot><details><summary>Q</summary></details></astro-slot></div>`;
    document.body.innerHTML = `<main></main>`;
    morph(`<main>${island('{"h":"Old"}', slot, "ssr")}</main>`);
    // The island hydrated, then the user opened the disclosure.
    const live = document.querySelector("astro-island")!;
    live.removeAttribute("ssr");
    const details = live.querySelector("details")!;
    details.setAttribute("open", "");

    morph(`<main>${island('{"h":"New"}', slot, "ssr")}</main>`);

    expect(document.querySelector("astro-island")).toBe(live);
    expect(live.getAttribute("props")).toBe('{"h":"New"}');
    expect(details.hasAttribute("open")).toBe(true);
  });

  it("compares recorded slot attributes regardless of their order", () => {
    const slot = `<div><astro-slot><div hidden class="x">Q</div></astro-slot></div>`;
    document.body.innerHTML = `<main>${island('{"h":"Old"}', slot)}</main>`;
    const live = document.querySelector("astro-island")!;
    const div = live.querySelector("astro-slot > div")!;
    // A script removed `hidden` before recording started, so the record lists it last.
    const serverAttributes = new WeakMap<Element, Map<string, string>>([
      [
        div,
        new Map([
          ["class", "x"],
          ["hidden", ""],
        ]),
      ],
    ]);
    div.removeAttribute("hidden");
    const nextBody = document.implementation.createHTMLDocument().body;
    nextBody.innerHTML = `<main>${island('{"h":"New"}', slot, "ssr")}</main>`;
    recordRenderedIslands(nextBody);

    morphStoryblokDom(document.body, nextBody, {
      mergeClientAttributes: true,
      onBeforeElUpdated: (fromEl, toEl) => updateIsland(fromEl, toEl, serverAttributes),
    });

    expect(document.querySelector("astro-island")).toBe(live);
    expect(live.getAttribute("props")).toBe('{"h":"New"}');
  });

  it("compares slot attributes that setAttribute rejects", () => {
    const slot = `<div><astro-slot><button @click="open = true">Q</button></astro-slot></div>`;
    document.body.innerHTML = `<main>${island('{"h":"Old"}', slot)}</main>`;
    const live = document.querySelector("astro-island")!;
    const button = live.querySelector("button")!;
    const serverAttributes = new WeakMap<Element, Map<string, string>>([
      [button, new Map(Array.from(button.attributes, (a) => [a.name, a.value]))],
    ]);
    const nextBody = document.implementation.createHTMLDocument().body;
    nextBody.innerHTML = `<main>${island('{"h":"New"}', slot, "ssr")}</main>`;
    recordRenderedIslands(nextBody);

    morphStoryblokDom(document.body, nextBody, {
      mergeClientAttributes: true,
      onBeforeElUpdated: (fromEl, toEl) => updateIsland(fromEl, toEl, serverAttributes),
    });

    expect(document.querySelector("astro-island")).toBe(live);
    expect(live.getAttribute("props")).toBe('{"h":"New"}');
  });

  it("replaces a hydrated island when it renders a different component", () => {
    document.body.innerHTML = `<main>${island("{}", counter("2", "A"))}</main>`;
    const live = document.querySelector("astro-island")!;

    morph(
      `<main>${island("{}", counter("0", "A"), "ssr").replace("/Counter.jsx", "/Other.jsx")}</main>`,
    );

    expect(document.querySelector("astro-island")).not.toBe(live);
    expect(document.querySelector("astro-island")!.getAttribute("component-url")).toBe(
      "/Other.jsx",
    );
  });

  it("marks a replacement island ssr, so its renderer mounts it", () => {
    document.body.innerHTML = `<main>${island('{"h":"A"}', counter("2", "A"))}</main>`;
    // The first update records the server render, `ssr` included; hydration then removes it.
    morph(`<main>${island('{"h":"B"}', counter("0", "B"), "ssr")}</main>`);
    document.querySelector("astro-island")!.removeAttribute("ssr");

    morph(
      `<main>${island('{"h":"B"}', counter("0", "B"), "ssr").replace("/Counter.jsx", "/Other.jsx")}</main>`,
    );

    const replaced = document.querySelector("astro-island")!;
    expect(replaced.getAttribute("component-url")).toBe("/Other.jsx");
    expect(replaced.hasAttribute("ssr")).toBe(true);
  });

  it("builds a replacement island from the server render, not the merged attributes", () => {
    document.body.innerHTML = `<main>${island('{"h":"A"}', counter("2", "A"), 'client-render-time="5"')}</main>`;
    // A props-only update records `uid="u"`; the live island keeps it.
    morph(`<main>${island('{"h":"B"}', counter("0", "B"), "ssr")}</main>`);
    document.querySelector("astro-island")!.removeAttribute("ssr");

    morph(
      `<main>${island('{"h":"B"}', counter("0", "B"), "ssr")
        .replace('uid="u"', 'uid="u2"')
        .replace("/Counter.jsx", "/Other.jsx")}</main>`,
    );

    const replaced = document.querySelector("astro-island")!;
    expect(replaced.getAttribute("uid")).toBe("u2");
    expect(replaced.hasAttribute("client-render-time")).toBe(false);
    expect(replaced.hasAttribute("ssr")).toBe(true);
  });

  it("hands unrendered slots back to the island before new props", () => {
    // Hydration removed the template of the slot the component didn't render.
    document.body.innerHTML = `<main>${island('{"h":"A"}', counter("2", "A"))}</main>`;
    const live = document.querySelector("astro-island")!;
    const template = `<template data-astro-template="">Hidden</template>`;

    morph(`<main>${island('{"h":"B"}', counter("0", "B") + template, "ssr")}</main>`);

    expect(document.querySelector("astro-island")).toBe(live);
    expect(live.getAttribute("props")).toBe('{"h":"B"}');
    expect(live.querySelector("template[data-astro-template]")!.innerHTML).toBe("Hidden");
  });

  it("renders again when an unrendered slot can't be compared yet", () => {
    document.body.innerHTML = `<main>${island('{"h":"A"}', counter("2", "A"))}</main>`;
    const live = document.querySelector("astro-island")!;
    const template = `<template data-astro-template="">Changed</template>`;

    morph(`<main>${island('{"h":"A"}', counter("0", "A") + template, "ssr")}</main>`);

    expect(document.querySelector("astro-island")).toBe(live);
    expect(live.hasAttribute("ssr")).toBe(true);
    expect(live.querySelector("template[data-astro-template]")!.innerHTML).toBe("Changed");
    expect(live.querySelector("pre")!.textContent).toBe("2");
  });

  it("compares slots against the last server render, not the hydrated DOM", () => {
    const nested = (extra: string, count: string) =>
      `<astro-island component-url="/Nested.jsx" props="{}" ${extra}><b>${count}</b></astro-island>`;
    const outer = (props: string, extra: string, count: string) =>
      island(props, `<div><astro-slot>${nested(extra, count)}</astro-slot></div>`, extra);
    // Both islands hydrated, and the nested one changed its own DOM.
    document.body.innerHTML = `<main>${outer('{"h":"A"}', "", "5")}</main>`;
    const live = document.querySelector("astro-island")!;

    // First update: no server record yet, so the live slots are compared,
    // without the nested island's hydration changes.
    morph(`<main>${outer('{"h":"B"}', "ssr", "0")}</main>`);
    expect(document.querySelector("astro-island")).toBe(live);
    expect(live.querySelector("b")!.textContent).toBe("5");
    live.removeAttribute("ssr");

    morph(`<main>${outer('{"h":"C"}', "ssr", "0")}</main>`);

    expect(document.querySelector("astro-island")).toBe(live);
    expect(live.querySelector("b")!.textContent).toBe("5");
  });
});

describe("unmountDetachedIslands", () => {
  it("dispatches astro:unmount on islands no longer in the page", () => {
    document.body.innerHTML = `<main><astro-island id="kept"></astro-island><astro-island id="removed"></astro-island></main>`;
    const islands = Array.from(document.querySelectorAll("astro-island"));
    const unmounted = vi.fn();
    for (const element of islands) {
      element.addEventListener("astro:unmount", () => unmounted(element.id));
    }

    document.querySelector("#removed")!.remove();
    unmountDetachedIslands(islands);

    expect(unmounted).toHaveBeenCalledExactlyOnceWith("removed");
  });
});
