const ISLAND = "astro-island";
const COMPONENT_ATTRIBUTES = ["component-url", "component-export", "renderer-url", "client"];
const RENDERED_SLOTS = "astro-slot, astro-static-slot";
const ALL_SLOTS = `${RENDERED_SLOTS}, template[data-astro-template]`;

/** Slot HTML of each island as the server last rendered it. */
const serverSlots = new WeakMap<Element, string>();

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
  // Without a record, compare rendered slots only: hydration removes the templates.
  const isSameSlots =
    previousSlots === undefined
      ? readSlots(fromEl, RENDERED_SLOTS) === readSlots(toEl, RENDERED_SLOTS)
      : previousSlots === nextSlots;
  const isSameComponent = COMPONENT_ATTRIBUTES.every(
    (name) => fromEl.getAttribute(name) === toEl.getAttribute(name),
  );

  if (!isSameSlots || !isSameComponent) {
    const island = fromEl.ownerDocument.importNode(toEl, true);
    serverSlots.set(island, nextSlots);
    fromEl.replaceWith(island);
    return false;
  }

  serverSlots.set(fromEl, nextSlots);
  const props = toEl.getAttribute("props");
  if (props !== null && props !== fromEl.getAttribute("props")) {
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

function readSlots(island: Element, selector: string): string {
  return Array.from(island.querySelectorAll(selector))
    .filter((slot) => slot.closest(ISLAND) === island)
    .map((slot) => {
      const name = slot.getAttribute("name") ?? slot.getAttribute("data-astro-template") ?? "";
      return `${slot.localName}:${name}:${slot.innerHTML}`;
    })
    .join("\n");
}
