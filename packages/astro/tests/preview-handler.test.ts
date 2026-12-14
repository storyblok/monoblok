// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { createPreviewHandler } from "../src/live-preview/preview-handler";

describe("createPreviewHandler", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    document.body.innerHTML = "";
  });

  it("should preserve client-added DOM state (open/aria-expanded/class) across an input update", async () => {
    vi.useFakeTimers();

    document.body.innerHTML = `
      <main data-blok-uid="main">
        <details data-blok-uid="accordion">
          <summary>Toggle</summary>
          <p>Content</p>
        </details>
      </main>
    `;
    // Created before the user interacts, while the page matches the server render.
    const handler = createPreviewHandler({ debounceMs: 0 });

    const details = document.querySelector("details") as HTMLDetailsElement;
    details.open = true;
    details.setAttribute("aria-expanded", "true");
    details.classList.add("client-added");

    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          `
            <main data-blok-uid="main">
              <details data-blok-uid="accordion">
                <summary>Toggle</summary>
                <p>Updated content</p>
              </details>
            </main>
          `,
          { status: 200 },
        ),
      ),
    );

    await handler.handle({
      action: "input",
      story: { id: 1, content: { component: "page", _uid: "1" } },
    });
    await vi.advanceTimersByTimeAsync(0);
    // Flush the microtasks the fetch/morph chain schedules after the timer fires.
    await Promise.resolve();
    await Promise.resolve();

    const after = document.querySelector("details") as HTMLDetailsElement;
    expect(after.open).toBe(true);
    expect(after.getAttribute("aria-expanded")).toBe("true");
    expect(after.classList.contains("client-added")).toBe(true);
    expect(after.querySelector("p")?.textContent).toBe("Updated content");
  });

  it("keeps attributes page scripts set before the handler existed, using the inline snapshot", async () => {
    vi.useFakeTimers();
    document.body.innerHTML = `<main data-blok-uid="main"><section data-blok-uid="carousel" class="swiper"><h2>Old</h2></section></main>`;
    // What `<StoryblokPreview liveUpdate />`'s inline script records at parse time.
    const snapshot = new WeakMap<Element, Map<string, string>>();
    for (const element of Array.from(document.body.querySelectorAll("*"))) {
      snapshot.set(element, new Map(Array.from(element.attributes, (a) => [a.name, a.value])));
    }
    vi.stubGlobal("__storyblokServerAttributes", snapshot);
    // A carousel script initializes before the handler is created.
    const section = document.querySelector("section")!;
    section.classList.add("swiper-initialized");
    section.setAttribute("aria-roledescription", "carousel");
    const handler = createPreviewHandler({ debounceMs: 0 });
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          new Response(
            `<main data-blok-uid="main"><section data-blok-uid="carousel" class="swiper"><h2>New</h2></section></main>`,
          ),
        ),
    );

    await handler.handle({
      action: "input",
      story: { id: 1, content: { component: "page", _uid: "1" } },
    });
    await vi.advanceTimersByTimeAsync(0);

    const after = document.querySelector("section")!;
    expect(after.querySelector("h2")!.textContent).toBe("New");
    expect(after.getAttribute("class")).toBe("swiper swiper-initialized");
    expect(after.getAttribute("aria-roledescription")).toBe("carousel");
  });

  it("stops the inline script's recording before reading its snapshot", async () => {
    vi.useFakeTimers();
    document.body.innerHTML = `<main data-blok-uid="main"><section data-blok-uid="carousel" class="swiper"><h2>Old</h2></section></main>`;
    const section = document.querySelector("section")!;
    const snapshot = new WeakMap<Element, Map<string, string>>();
    vi.stubGlobal("__storyblokServerAttributes", snapshot);
    // The observer's pending records land in the snapshot when it stops.
    const stopRecording = vi.fn(() => {
      snapshot.set(
        section,
        new Map([
          ["data-blok-uid", "carousel"],
          ["class", "swiper"],
        ]),
      );
    });
    vi.stubGlobal("__storyblokStopRecordingServerAttributes", stopRecording);
    section.classList.add("swiper-initialized");
    const handler = createPreviewHandler({ debounceMs: 0 });
    expect(stopRecording).toHaveBeenCalledOnce();
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          new Response(
            `<main data-blok-uid="main"><section data-blok-uid="carousel" class="swiper"><h2>New</h2></section></main>`,
          ),
        ),
    );

    await handler.handle({
      action: "input",
      story: { id: 1, content: { component: "page", _uid: "1" } },
    });
    await vi.advanceTimersByTimeAsync(0);

    expect(document.querySelector("section")!.getAttribute("class")).toBe(
      "swiper swiper-initialized",
    );
  });

  it("hands new props to a hydrated island on every update, not only the first", async () => {
    vi.useFakeTimers();
    const island = (props: string, ssr = "") =>
      `<main data-blok-uid="main"><astro-island uid="u" component-url="/Counter.jsx" component-export="default" renderer-url="/react.js" client="load" props='${props}' ${ssr}><pre>2</pre></astro-island></main>`;
    // Hydrated: the renderer removed `ssr`.
    document.body.innerHTML = island('{"h":"0"}');
    const handler = createPreviewHandler({ debounceMs: 0 });
    const live = document.querySelector("astro-island")!;

    for (const headline of ["1", "2", "3"]) {
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue(new Response(island(`{"h":"${headline}"}`, "ssr"))),
      );
      await handler.handle({
        action: "input",
        story: { id: 1, content: { component: "page", _uid: "1" } },
      });
      await vi.advanceTimersByTimeAsync(0);

      expect(document.querySelector("astro-island")).toBe(live);
      expect(live.getAttribute("props")).toBe(`{"h":"${headline}"}`);
      expect(live.querySelector("pre")!.textContent).toBe("2");
      // The renderer re-renders the island and removes `ssr` again.
      live.removeAttribute("ssr");
    }
  });

  it.each([
    ["has no entry in the inline snapshot", true],
    ["has no inline snapshot (blocked by a CSP)", false],
  ])(
    "keeps a hydrated island when a <details> in its slot that %s opens after live preview starts",
    async (_, hasSnapshot) => {
      vi.useFakeTimers();
      const island = (props: string, ssr = "") =>
        `<main data-blok-uid="main"><astro-island uid="u" component-url="/Counter.jsx" component-export="default" renderer-url="/react.js" client="load" props='${props}' ${ssr}><div><astro-slot><details><summary>Q</summary></details></astro-slot></div></astro-island></main>`;
      document.body.innerHTML = island('{"h":"0"}');
      if (hasSnapshot) {
        // `<StoryblokPreview />` came before the content: the inline script
        // records later elements only once one of their attributes changes.
        vi.stubGlobal("__storyblokServerAttributes", new WeakMap());
      }
      const handler = createPreviewHandler({ debounceMs: 0 });
      const live = document.querySelector("astro-island")!;
      const details = live.querySelector("details")!;
      details.setAttribute("open", "");
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(island('{"h":"1"}', "ssr"))));

      await handler.handle({
        action: "input",
        story: { id: 1, content: { component: "page", _uid: "1" } },
      });
      await vi.advanceTimersByTimeAsync(0);

      expect(document.querySelector("astro-island")).toBe(live);
      expect(live.getAttribute("props")).toBe('{"h":"1"}');
      expect(details.hasAttribute("open")).toBe(true);
    },
  );

  it("unmounts the framework of an island the update removed", async () => {
    vi.useFakeTimers();
    document.body.innerHTML = `<main data-blok-uid="main"><astro-island component-url="/Counter.jsx"></astro-island></main>`;
    const handler = createPreviewHandler({ debounceMs: 0 });
    const unmounted = vi.fn();
    document.querySelector("astro-island")!.addEventListener("astro:unmount", unmounted);
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(`<main data-blok-uid="main"></main>`)),
    );

    await handler.handle({
      action: "input",
      story: { id: 1, content: { component: "page", _uid: "1" } },
    });
    await vi.advanceTimersByTimeAsync(0);

    expect(document.querySelector("astro-island")).toBeNull();
    expect(unmounted).toHaveBeenCalledOnce();
  });
});
