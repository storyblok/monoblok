import { NODE_RENDER_MAP } from "../generated/render-map.generated";
import { escapeChars } from "./escape";
import { isValidStyleValue, stringToStyle } from "./style";
import type { StoryblokRichTextElement } from "./types";

type StyleMap = Partial<{
  [K in StoryblokRichTextElement]: Record<string, string>;
}>;
export type AttrMap = Record<string, string>;

/**
 * Maps Tiptap attribute names to CSS property names for specific element types.
 */
const STYLE_MAP: StyleMap = {
  highlight: {
    color: "backgroundColor",
  },
  textStyle: {
    color: "color",
  },
  paragraph: {
    textAlign: "textAlign",
  },
  heading: {
    textAlign: "textAlign",
  },
  tableCell: {
    backgroundColor: "backgroundColor",
    colwidth: "width",
  },
  tableHeader: {
    colwidth: "width",
  },
};

/**
 * Maps Tiptap attribute names to HTML attribute names.
 */
export const DEFAULT_ATTR_MAP: AttrMap = {
  body: "data-body",
  colspan: "colSpan",
  rowspan: "rowSpan",
  name: "data-name",
  emoji: "data-emoji",
  order: "start",
};

/**
 * Attributes that should be excluded from the output.
 */
export const EXCLUDED_ATTRS = new Set([
  "level",
  "linktype",
  "uuid",
  "anchor",
  "meta_data",
  "copyright",
  "source",
  "fallbackImage",
]);

/**
 * Attributes that should be excluded when they have their default value of 1.
 * These are HTML defaults and including them adds unnecessary markup.
 */
const DEFAULT_VALUE_ONE_ATTRS = new Set(["colspan", "rowspan", "order"]);

const EMPTY_STYLE_MAP: Record<string, string> = {};

// ============================================================================
// Helper Functions
// ============================================================================

/**
 * Resolves the href for Storyblok link types (story, email).
 * @returns The resolved href, or undefined if no special handling is needed.
 */
function resolveStoryblokLinkHref(attrs: Record<string, unknown>): string | undefined {
  const { linktype, href, anchor } = attrs;

  if (linktype === "story") {
    const base = typeof href === "string" ? href : "";
    const hash = typeof anchor === "string" && anchor ? `#${anchor}` : "";
    return `${base}${hash}`;
  }

  if (linktype === "email" && typeof href === "string") {
    const email = href.replace(/^mailto:/, "");
    return `mailto:${email}`;
  }

  return undefined;
}

type StaticAttrs = {
  staticAttrs: Record<string, unknown> | undefined;
  staticStyle: Record<string, unknown> | undefined;
};

const NO_STATIC_ATTRS: StaticAttrs = { staticAttrs: undefined, staticStyle: undefined };
const staticAttrsCache = new Map<string, StaticAttrs>();

/**
 * Extracts static attributes and styles from the render map for a given element type.
 * The render map is constant, so the result is computed once per type. Callers copy
 * the returned objects before changing them.
 */
function getStaticAttrsFromRenderMap(type: StoryblokRichTextElement): StaticAttrs {
  // Only known types are cached, so unknown types in content can't grow the cache.
  if (!(type in NODE_RENDER_MAP)) {
    return NO_STATIC_ATTRS;
  }
  let cached = staticAttrsCache.get(type);
  if (cached) {
    return cached;
  }
  cached = NO_STATIC_ATTRS;
  const renderMap = NODE_RENDER_MAP[type as keyof typeof NODE_RENDER_MAP];
  if (renderMap && "attrs" in renderMap) {
    const renderAttrs = renderMap.attrs || {};
    const rawStyle =
      "style" in renderAttrs && typeof renderAttrs.style === "string" ? renderAttrs.style : "";
    const { style: _style, ...rest } = renderAttrs as Record<string, unknown>;
    cached = {
      staticAttrs: rest,
      staticStyle: rawStyle ? stringToStyle(rawStyle) : undefined,
    };
  }

  staticAttrsCache.set(type, cached);
  return cached;
}

/**
 * Converts an attribute value to a CSS value based on the style map.
 * Handles arrays (e.g., colwidth) and primitive values.
 */
function convertToStyleValue(value: unknown): unknown | undefined {
  if (Array.isArray(value)) {
    return value[0] != null ? `${value[0]}px` : undefined;
  }

  if (typeof value === "number" || typeof value === "string") {
    return value;
  }

  return String(value);
}

/**
 * Processes a single attribute and adds it to either the style or rest object.
 */
function processAttribute(
  key: string,
  value: unknown,
  type: StoryblokRichTextElement,
  styleMap: Record<string, string>,
  attrMap: AttrMap,
  style: Record<string, unknown>,
  rest: Record<string, unknown>,
): void {
  if (!isValidStyleValue(value) || EXCLUDED_ATTRS.has(key)) {
    return;
  }

  // Skip attributes that have their default HTML value of 1
  if (DEFAULT_VALUE_ONE_ATTRS.has(key) && value === 1) {
    return;
  }

  // Handle style-mapped attributes
  if (key in styleMap) {
    const cssProp = styleMap[key]!;
    const cssValue = convertToStyleValue(value);
    if (cssValue !== undefined && isValidStyleValue(cssValue)) {
      style[cssProp] = cssValue;
    }
    return;
  }

  const attrName = attrMap[key] ?? key;

  // Handle custom attributes for links (spread them as individual attributes)
  if (attrName === "custom" && type === "link" && typeof value === "object" && value !== null) {
    for (const [customKey, customValue] of Object.entries(value)) {
      rest[customKey] = String(customValue);
    }
    return;
  }

  // Handle other object values (stringify them)
  if (typeof value === "object" && value !== null) {
    rest[attrName] = JSON.stringify(value);
    return;
  }

  // Default: pass through as-is
  rest[attrName] = value;
}

// ============================================================================
// Main Export
// ============================================================================

/**
 * Process Tiptap attributes into HTML attributes and inline styles.
 * Applies internal style mappings and allows extending or overriding
 * default attribute mappings via `extendAttrMap`.
 *
 * @param type - {@link StoryblokRichTextElement}
 * @param attrs - Attributes from the node/mark
 * @param extendAttrMap - {@link AttrMap} Additional attribute mappings (overrides defaults)
 * @returns Processed attributes with optional `style` object
 */
export function processAttrs(
  type: StoryblokRichTextElement,
  attrs: Record<string, unknown> = {},
  extendAttrMap: AttrMap = {},
): Record<string, unknown> {
  const attrMap =
    extendAttrMap && Object.keys(extendAttrMap).length > 0
      ? { ...DEFAULT_ATTR_MAP, ...extendAttrMap }
      : DEFAULT_ATTR_MAP;
  return processAttrsWithMap(type, attrs, attrMap);
}

/**
 * {@link processAttrs} with an already merged attribute map, so hot callers
 * can build the map once instead of on every call.
 * @internal
 */
export function processAttrsWithMap(
  type: StoryblokRichTextElement,
  attrs: Record<string, unknown>,
  attrMap: AttrMap,
): Record<string, unknown> {
  const { staticAttrs, staticStyle } = getStaticAttrsFromRenderMap(type);
  const style: Record<string, unknown> = staticStyle ? { ...staticStyle } : {};
  const rest: Record<string, unknown> = {};

  const styleMap = STYLE_MAP[type] || EMPTY_STYLE_MAP;
  const mergedAttrs = staticAttrs ? { ...staticAttrs, ...attrs } : (attrs ?? {});

  for (const key of Object.keys(mergedAttrs)) {
    processAttribute(key, mergedAttrs[key], type, styleMap, attrMap, style, rest);
  }

  // Special handling for Storyblok links
  if (type === "link") {
    const linkHref = resolveStoryblokLinkHref(attrs);
    if (linkHref !== undefined) {
      rest.href = linkHref;
    }
  }

  if (Object.keys(style).length > 0) {
    rest.style = style;
  }
  return rest;
}

/**
 * Escapes special HTML characters in attribute values.
 */
const ATTR_ENTITIES: Readonly<Record<string, string>> = {
  "&": "&amp;",
  '"': "&quot;",
  "'": "&#39;",
  "<": "&lt;",
  ">": "&gt;",
};

export const escapeAttr = (value: unknown): string => escapeChars(String(value), ATTR_ENTITIES);
