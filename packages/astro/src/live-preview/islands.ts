import type { ServerAttributeSnapshot } from "@storyblok/live-preview";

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
const renderedAttributes = new WeakMap<Element, Map<string, string>>();

/**
 * Records the attributes of every island in a new render, so a replacement
 * island is the server render, not the island merged with client attributes.
 * Also records its slots: the morph inserts an island the update adds as is,
 * so the record travels with it. Call it before the morph.
 */
export function recordRenderedIslands(root: Element): void {
  for (const island of Array.from(root.querySelectorAll(ISLAND))) {
    renderedAttributes.set(island, readAttributes(island));
    serverSlots.set(island, readSlots(island, ALL_SLOTS));
  }
}

/**
 * Morph policy for `<astro-island>`. A hydrated island's DOM belongs to its
 * framework, so it's never morphed: new props are handed over the way Astro's
 * `<ClientRouter />` does for a persisted island, keeping component state. A
 * changed component or slot replaces the island instead.
 *
 * `serverAttributes` holds attributes recorded before client scripts changed
 * them. Until an island has a slot record, its live slots are compared with
 * those attributes, so client state inside a slot (an opened `<details>`)
 * doesn't count as changed slot content.
 */
export function updateIsland(
  fromEl: Element,
  toEl: Element,
  serverAttributes?: ServerAttributeSnapshot,
): boolean {
  if (fromEl.localName !== ISLAND || toEl.localName !== ISLAND || fromEl.hasAttribute("ssr")) {
    return true;
  }
  const nextSlots = readSlots(toEl, ALL_SLOTS);
  const previousSlots = serverSlots.get(fromEl);
  // Without a record, compare rendered slots only (hydration removes the templates).
  // Nested islands compare without their hydration attributes and children,
  // since their framework owns that DOM.
  const isSameSlots =
    previousSlots === undefined
      ? readSlots(fromEl, RENDERED_SLOTS, { serverAttributes }) ===
        readSlots(toEl, RENDERED_SLOTS, { serverAttributes: undefined })
      : previousSlots === nextSlots;
  const isSameComponent = COMPONENT_ATTRIBUTES.every(
    (name) => fromEl.getAttribute(name) === readRenderedAttribute(toEl, name),
  );

  if (!isSameSlots || !isSameComponent) {
    const island = fromEl.ownerDocument.importNode(toEl, true);
    const attributes = renderedAttributes.get(toEl);
    if (attributes) {
      for (const name of island.getAttributeNames()) {
        island.removeAttribute(name);
      }
      attributes.forEach((value, name) => island.setAttribute(name, value));
    }
    // The renderer mounts only an island marked `ssr`, and hydration removed
    // that mark from the live island.
    island.setAttribute("ssr", "");
    serverSlots.set(island, nextSlots);
    fromEl.replaceWith(island);
    return false;
  }

  serverSlots.set(fromEl, nextSlots);
  // Read from the render: the morph doesn't move a skipped element's attribute
  // record, so from the second update on, the merge keeps the live props.
  const props = readRenderedAttribute(toEl, "props");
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

/** An island attribute as the server rendered it, before the morph merged client attributes into it. */
function readRenderedAttribute(toEl: Element, name: string): string | null {
  const attributes = renderedAttributes.get(toEl);
  return attributes ? (attributes.get(name) ?? null) : toEl.getAttribute(name);
}

type ReadSlotsOptions = {
  /** Compare without client state: also strips nested islands' hydration attributes and children. */
  serverAttributes: ServerAttributeSnapshot | undefined;
};

function readSlots(island: Element, selector: string, options?: ReadSlotsOptions): string {
  return ownSlots(island, selector)
    .map((slot) => {
      const name = slot.getAttribute("name") ?? slot.getAttribute("data-astro-template") ?? "";
      const html = options ? readServerHtml(slot, options.serverAttributes) : slot.innerHTML;
      return `${slot.localName}:${name}:${html}`;
    })
    .join("\n");
}

/**
 * The slot's HTML with recorded server attributes, without nested islands'
 * hydrated DOM. Attributes are sorted, so an attribute a script removed and
 * the record restores compares equal wherever it was.
 */
function readServerHtml(node: Node, serverAttributes: ServerAttributeSnapshot | undefined): string {
  const children = node instanceof HTMLTemplateElement ? node.content : node;
  return Array.from(children.childNodes, (child) => {
    if (child instanceof Element) {
      const isIsland = child.localName === ISLAND;
      const attributes = Array.from(serverAttributes?.get(child) ?? readAttributes(child))
        .filter(([name]) => !(isIsland && HYDRATION_ATTRIBUTES.includes(name)))
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([name, value]) => ` ${name}=${JSON.stringify(value)}`)
        .join("");
      const html = isIsland ? "" : readServerHtml(child, serverAttributes);
      return `<${child.localName}${attributes}>${html}</${child.localName}>`;
    }
    if (child instanceof Text) {
      return child.data.replaceAll("&", "&amp;").replaceAll("<", "&lt;");
    }
    return child instanceof Comment ? `<!--${child.data}-->` : "";
  }).join("");
}

function readAttributes(element: Element): Map<string, string> {
  return new Map(Array.from(element.attributes, (attribute) => [attribute.name, attribute.value]));
}
