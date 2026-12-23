import { optimizeImage } from "./images-optimization";
import {
  areLinkMarksEqual,
  attrsToHtmlString,
  getStaticChildren,
  getTextNodeLinkMark,
  isSelfClosing,
  isTableHeaderRow,
  normalizeNodes,
  resolveTag,
  styleToString,
} from "./core";
import type {
  StoryblokRichTextElement,
  StoryblokRichTextInput,
  StoryblokRichTextRenderContext,
  StoryblokRichTextRenderSpec,
} from "./core";
import { type AttrMap, DEFAULT_ATTR_MAP, processAttrsWithMap } from "./core/attribute";
import { escapeChars } from "./core/escape";
import type { RichTextMark, RichTextNode } from "./generated/overlay/types.gen";

const HTML_ENTITIES: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#039;",
};

function escapeHtml(unsafeText: string): string {
  // Keep a malformed non-string `text` failing the way it always has.
  if (typeof unsafeText !== "string") {
    return (unsafeText as string).replace(/&/g, "&amp;");
  }
  return escapeChars(unsafeText, HTML_ENTITIES);
}

/**
 * Renders a Storyblok RichText JSON document to an HTML string.
 *
 * @param document - RichText JSON document, array of nodes, or nullish value
 * @param context - Renderer configuration with custom node/mark renderers
 * @returns Rendered HTML string
 *
 * @example
 * ```ts
 * const html = renderRichText({
 *   type: 'doc',
 *   content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Hello' }] }]
 * });
 * // => '<p>Hello</p>'
 * ```
 */
export function renderRichText(
  document: StoryblokRichTextInput,
  context?: StoryblokRichTextRenderContext,
): string {
  const nodes = normalizeNodes(document);
  return nodes?.length ? renderChildren(nodes, context) : "";
}

type NodeRenderer = (
  props: RichTextNode & {
    children: string;
    context?: StoryblokRichTextRenderContext;
  },
) => string;
type MarkRenderer = (
  props: RichTextMark & {
    children: string;
    context?: StoryblokRichTextRenderContext;
  },
) => string;

/** Returns the `attrs` object of a node as a plain record, or undefined when absent. */
function nodeAttrs(node: RichTextNode): Record<string, unknown> | undefined {
  return "attrs" in node ? (node.attrs as Record<string, unknown>) : undefined;
}

/** Renders a single node to HTML. */
function renderNode(node: RichTextNode, context?: StoryblokRichTextRenderContext): string {
  const content =
    node.type !== "text" && "content" in node && node.content
      ? renderChildren(node.content, context)
      : "";

  // Custom renderer takes full control
  const customRenderer = context?.renderers?.[node.type] as NodeRenderer | undefined;
  if (customRenderer) {
    // When passing context to a custom renderer, exclude that renderer type
    // to prevent infinite loops if the custom renderer calls renderRichText internally
    const contextForCustom = context?.renderers?.[node.type]
      ? {
          ...context,
          renderers: { ...context.renderers, [node.type]: undefined },
        }
      : context;
    return customRenderer({
      ...node,
      children: content,
      context: contextForCustom,
    });
  }

  if (node.type === "text") {
    return renderTextNode(node, node.marks, context);
  }

  if (node.type === "blok") {
    console.warn('"blok" nodes require a custom renderer in renderRichText.');
    return "";
  }

  const tag = resolveTag(node);

  // No tag (e.g., nested doc): render children directly
  if (!tag) {
    return content;
  }

  if (node.type === "image" && context?.optimizeImage) {
    return renderOptimizedImage(node, context);
  }

  const attrs = nodeAttrs(node);
  const htmlAttrs = buildHtmlAttrs(node.type, attrs);

  if (isSelfClosing(tag)) {
    return `<${tag}${htmlAttrs}>`;
  }

  if (node.type === "table") {
    return `<${tag}${htmlAttrs}>${renderTableRows(node.content, context)}</${tag}>`;
  }

  const staticChildren = getStaticChildren(node);
  if (staticChildren) {
    const inner = renderStaticStructure(node.type, staticChildren, attrs, content);
    return `<${tag}>${inner}</${tag}>`;
  }

  if (node.type === "emoji") {
    const emoji = ("attrs" in node ? node.attrs?.emoji : undefined) as string | undefined;
    return `<${tag}${htmlAttrs}>${escapeHtml(emoji ?? "")}</${tag}>`;
  }
  return `<${tag}${htmlAttrs}>${content}</${tag}>`;
}

/** Renders an image node with optimization applied. */
function renderOptimizedImage(
  node: Extract<RichTextNode, { type: "image" }>,
  context: StoryblokRichTextRenderContext,
): string {
  const attrs = ("attrs" in node ? node.attrs : undefined) as Record<string, unknown> | undefined;
  const src = attrs?.src as string | undefined;

  let finalAttrs: Record<string, unknown> = { ...attrs };

  if (src) {
    const { src: optimizedSrc, attrs: extraAttrs } = optimizeImage(src, context.optimizeImage);

    finalAttrs = {
      ...finalAttrs,
      src: optimizedSrc,
      ...extraAttrs,
    };
  }

  const htmlAttrs = buildHtmlAttrs("image", finalAttrs);
  return htmlAttrs ? `<img${htmlAttrs}>` : "<img>";
}

/**
 * Renders child nodes, merging adjacent text nodes that share the same link mark.
 * This produces cleaner HTML: `<a href="...">text <b>bold</b> more</a>`
 * instead of: `<a>text</a><a><b>bold</b></a><a>more</a>`
 */
function renderChildren(
  children: RichTextNode[],
  context?: StoryblokRichTextRenderContext,
): string {
  let result = "";
  let i = 0;
  const len = children.length;

  while (i < len) {
    const node = children[i];
    const linkMark = getTextNodeLinkMark(node);

    if (linkMark) {
      // Find end of link group (consecutive text nodes with same link)
      let end = i + 1;
      while (end < len && areLinkMarksEqual(linkMark, getTextNodeLinkMark(children[end]))) {
        end++;
      }
      result += renderLinkGroup(children, i, end, linkMark, context);
      i = end;
    } else {
      result += renderNode(node, context);
      i++;
    }
  }

  return result;
}

/** Renders a text node with its marks. */
function renderTextNode(
  node: Extract<RichTextNode, { type: "text" }>,
  marks: RichTextMark[] | undefined,
  context?: StoryblokRichTextRenderContext,
): string {
  let html = escapeHtml(node.text);

  if (!marks?.length) {
    return html;
  }

  for (const mark of marks) {
    html = wrapWithMark(html, mark, context);
  }

  return html;
}

/** Wraps content with a single mark tag. */
function wrapWithMark(
  content: string,
  mark: RichTextMark,
  context?: StoryblokRichTextRenderContext,
): string {
  // Custom mark renderer
  const customRenderer = context?.renderers?.[mark.type] as MarkRenderer | undefined;
  if (customRenderer) {
    return customRenderer({
      ...(mark as RichTextMark),
      children: content,
      context,
    });
  }

  const tag = resolveTag(mark);
  if (!tag) {
    return content;
  }

  const markAttrs = "attrs" in mark ? (mark.attrs as Record<string, unknown>) : undefined;
  const htmlAttrs = buildHtmlAttrs(mark.type, markAttrs);
  return `<${tag}${htmlAttrs}>${content}</${tag}>`;
}

/** Link Mark Merging */

/** Renders consecutive text nodes (from start to end) under a single link tag. */
function renderLinkGroup(
  children: RichTextNode[],
  start: number,
  end: number,
  linkMark: RichTextMark & { type: "link" },
  context?: StoryblokRichTextRenderContext,
): string {
  let inner = "";
  for (let i = start; i < end; i++) {
    const node = children[i];
    // Link groups are always text nodes; guard ensures TypeScript narrows correctly
    if (node.type !== "text") {
      continue;
    }
    const innerMarks = node.marks?.filter((m) => m.type !== "link");
    inner += renderTextNode(node, innerMarks, context);
  }

  // Custom link renderer
  const customRenderer = context?.renderers?.[linkMark.type] as MarkRenderer | undefined;
  if (customRenderer) {
    return customRenderer({
      ...(linkMark as RichTextMark),
      children: inner,
      context,
    });
  }

  const tag = resolveTag(linkMark);
  if (!tag) {
    return inner;
  }

  const htmlAttrs = buildHtmlAttrs(linkMark.type, linkMark.attrs);
  return `<${tag}${htmlAttrs}>${inner}</${tag}>`;
}

/** Table Rendering */

/** Renders table rows with thead/tbody grouping based on cell types. */
function renderTableRows(
  rows: RichTextNode[] | undefined,
  context?: StoryblokRichTextRenderContext,
): string {
  if (!rows?.length) {
    return "";
  }

  // Find where header rows end (contiguous tableHeader rows at start)
  let headerEnd = 0;
  while (headerEnd < rows.length && isTableHeaderRow(rows[headerEnd])) {
    headerEnd++;
  }

  let result = "";

  if (headerEnd > 0) {
    result += "<thead>";
    for (let i = 0; i < headerEnd; i++) {
      result += renderNode(rows[i], context);
    }
    result += "</thead>";
  }

  if (headerEnd < rows.length) {
    result += "<tbody>";
    for (let i = headerEnd; i < rows.length; i++) {
      result += renderNode(rows[i], context);
    }
    result += "</tbody>";
  }

  return result;
}

// Static Children (e.g., pre > code)

/** Renders nested static structure defined in render map. */
function renderStaticStructure(
  type: StoryblokRichTextElement,
  specs: readonly StoryblokRichTextRenderSpec[],
  parentAttrs: Record<string, unknown> | undefined,
  content: string,
): string {
  let result = "";

  for (const spec of specs) {
    const { tag, children, attrs: specAttrs } = spec;
    const mergedAttrs = { ...specAttrs, ...parentAttrs };
    const htmlAttrs = buildHtmlAttrs(type, mergedAttrs);

    if (isSelfClosing(tag)) {
      result += `<${tag}${htmlAttrs}>`;
    } else {
      const inner = children
        ? renderStaticStructure(type, children, parentAttrs, content)
        : content;
      result += `<${tag}${htmlAttrs}>${inner}</${tag}>`;
    }
  }

  return result;
}

/** Attribute map used for rendering: keeps `colspan`/`rowspan` lowercase in HTML. */
const RENDER_ATTR_MAP: AttrMap = {
  ...DEFAULT_ATTR_MAP,
  colspan: "colspan",
  rowspan: "rowspan",
};

/** Builds HTML attribute string from node/mark type and attrs. */
export function buildHtmlAttrs(
  type: StoryblokRichTextElement,
  attrs: Record<string, unknown> | undefined,
): string {
  // `processAttrsWithMap` returns a fresh object, so it can be changed in place.
  // `undefined` falls back to `{}` exactly like `processAttrs`' default parameter.
  const finalAttrs = processAttrsWithMap(type, attrs === undefined ? {} : attrs, RENDER_ATTR_MAP);

  const styleObj = finalAttrs.style as Record<string, unknown> | undefined;
  if (styleObj) {
    finalAttrs.style = styleToString(styleObj);
  }

  return attrsToHtmlString(finalAttrs);
}
