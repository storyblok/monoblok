const ISLAND = "astro-island";
const COMPONENT_ATTRIBUTES = ["component-url", "component-export", "renderer-url", "client"];
const RENDERED_SLOTS = "astro-slot, astro-static-slot";
const TEMPLATE_SLOTS = "template[data-astro-template]";
const ALL_SLOTS = `${RENDERED_SLOTS}, ${TEMPLATE_SLOTS}`;
/** Attributes hydration changes on an island: they say nothing about its server render. */
const HYDRATION_ATTRIBUTES = ["ssr", "client-render-time", "server-render-time"];

/** Slot HTML of each island as the server last rendered it. */
const serverSlots = new WeakMap<Element, string>();
/** Attributes of each island in a new render, before the morph merges client attributes into it. */
const renderedAttributes = new WeakMap<Element, [string, string][]>();

/**
 * Records the attributes of every island in a new render, so a replacement
 * island is the server render, not the island merged with client attributes.
 * Call it before the morph.
 */
export function recordRenderedIslands(root: Element): void {
  for (const island of Array.from(root.querySelectorAll(ISLAND))) {
    renderedAttributes.set(
      island,
      Array.from(island.attributes, (attribute) => [attribute.name, attribute.value]),
    );
  }
}

/**
 * Morph policy for `<astro-island>`. A hydrated island's DOM belongs to its
 * framework, so it's never morphed: new props are handed over the way Astro's
 * `<ClientRouter />` does for a persisted island, keeping component state. A
 * changed component or slot replaces the island instead.
 */
export function updateIsland(fromEl: Element, toEl: Element): boolean {
  if (fromEl.localName !== ISLAND || toEl.localName !== ISLAND || fromEl.hasAttribute("ssr")) {
    return true;
  }
  const nextSlots = readSlots(toEl, ALL_SLOTS);
  const previousSlots = serverSlots.get(fromEl);
  // Without a record, compare rendered slots only (hydration removes the templates),
  // and skip nested islands, whose DOM their framework owns.
  const isSameSlots =
    previousSlots === undefined
      ? readSlots(fromEl, RENDERED_SLOTS, true) === readSlots(toEl, RENDERED_SLOTS, true)
      : previousSlots === nextSlots;
  const isSameComponent = COMPONENT_ATTRIBUTES.every(
    (name) => fromEl.getAttribute(name) === toEl.getAttribute(name),
  );

  if (!isSameSlots || !isSameComponent) {
    const island = fromEl.ownerDocument.importNode(toEl, true);
    const attributes = renderedAttributes.get(toEl);
    if (attributes) {
      for (const name of island.getAttributeNames()) {
        island.removeAttribute(name);
      }
      for (const [name, value] of attributes) {
        island.setAttribute(name, value);
      }
    }
    // The renderer only mounts an island marked `ssr`. Without a record, the
    // attribute merge dropped it, as hydration removed it from the live island.
    island.setAttribute("ssr", "");
    serverSlots.set(island, nextSlots);
    fromEl.replaceWith(island);
    return false;
  }

  serverSlots.set(fromEl, nextSlots);
  const props = toEl.getAttribute("props");
  const templates = ownSlots(toEl, TEMPLATE_SLOTS);
  // Without a record, an unrendered slot's content can't be compared, so render again.
  const isUnverified = previousSlots === undefined && templates.length > 0;
  if (props !== null && (props !== fromEl.getAttribute("props") || isUnverified)) {
    // Hydration reads, then removes, the templates of slots the component didn't render.
    for (const template of templates) {
      fromEl.append(fromEl.ownerDocument.importNode(template, true));
    }
    // The renderer only re-renders an island marked `ssr`, and removes the mark once done.
    fromEl.setAttribute("ssr", "");
    fromEl.setAttribute("props", props);
  }
  return false;
}

/** Lets the framework of each island an update removed unmount, as `<ClientRouter />` does. */
export function unmountDetachedIslands(islands: Element[]): void {
  for (const island of islands) {
    if (!island.isConnected) {
      island.dispatchEvent(new CustomEvent("astro:unmount"));
    }
  }
}

function ownSlots(island: Element, selector: string): Element[] {
  return Array.from(island.querySelectorAll(selector)).filter(
    (slot) => slot.closest(ISLAND) === island,
  );
}

function readSlots(island: Element, selector: string, skipNestedIslands = false): string {
  return ownSlots(island, selector)
    .map((slot) => {
      const name = slot.getAttribute("name") ?? slot.getAttribute("data-astro-template") ?? "";
      let html = slot.innerHTML;
      if (skipNestedIslands && slot.querySelector(ISLAND)) {
        const copy = slot.ownerDocument.importNode(slot, true);
        for (const nested of Array.from(copy.querySelectorAll(ISLAND))) {
          HYDRATION_ATTRIBUTES.forEach((attribute) => nested.removeAttribute(attribute));
          nested.replaceChildren();
        }
        html = copy.innerHTML;
      }
      return `${slot.localName}:${name}:${html}`;
    })
    .join("\n");
}
