import type {
  StoryblokRichTextProps as StoryblokRichTextCoreProps,
  StoryblokRichTextElement,
  StoryblokRichTextImageOptions,
  StoryblokRichTextInput,
  StoryblokRichTextMark,
  StoryblokRichTextMarkWithKey,
  StoryblokRichTextNodeWithKey,
  StoryblokRichTextRenderSpec,
  StoryblokRichTextTextNode,
} from "@storyblok/richtext";
import {
  buildStoryblokImage,
  getStaticChildren,
  groupLinkNodes,
  isSelfClosing,
  normalizeNodes,
  processAttrs,
  resolveTag,
  splitTableRows,
} from "@storyblok/richtext";
import { createElement, Fragment, type ComponentType, type Key, type ReactNode } from "react";

/**
 * Props for a custom React rich text node or mark component of type `T`.
 * Replaces the core renderer's string `children` with `ReactNode` and adds a React render context.
 *
 * `TData` types `context.data`, the `data` passed to `StoryblokRichText`.
 *
 * @example
 * ```tsx
 * function RichTextBlok({ attrs, context }: StoryblokReactRichTextProps<"blok", { locale: string }>) {
 *   // `context.data.locale` is a `string`, no cast needed.
 * }
 * ```
 */
export type StoryblokReactRichTextProps<T extends StoryblokRichTextElement, TData = unknown> = Omit<
  StoryblokRichTextCoreProps<T>,
  "context" | "children"
> & {
  context: StoryblokReactRichTextRenderContext<TData>;
  children?: ReactNode;
};

/**
 * A React component that renders a single rich text node or mark of type `T`.
 * `TData` types `context.data`.
 */
export type StoryblokReactRichTextComponent<
  T extends StoryblokRichTextElement,
  TData = unknown,
> = ComponentType<StoryblokReactRichTextProps<T, TData>>;

/**
 * Map of rich text element types to their custom React renderer components.
 *
 * `TData` is the type of the `data` passed to `StoryblokRichText`. Each
 * component is checked against the props it receives for its key, so a
 * component declaring `StoryblokReactRichTextProps<"blok", { locale: string }>`
 * only fits a map whose `data` provides `locale`. Components that don't read
 * `data` fit any map.
 */
export type StoryblokReactRichTextComponentMap<TData = unknown> = {
  [K in StoryblokRichTextElement]?: StoryblokReactRichTextComponent<K, TData>;
};

/**
 * Context threaded through the rich text renderer. Passed as the `context` prop
 * to every custom node/mark component.
 *
 * `TData` is the type of `data`, matching the `data` passed to
 * `StoryblokRichText`.
 */
export type StoryblokReactRichTextRenderContext<TData = unknown> = {
  /** `true` for the defaults, or any subset of the options (e.g. `{ width: 800 }`). */
  optimizeImage?: boolean | Partial<StoryblokRichTextImageOptions>;
  /**
   * The custom components of the surrounding `StoryblokRichText`, to pass on
   * when a custom component renders `StoryblokRichText` itself.
   */
  // `any` rather than `TData`: a map typed with `TData` would make `TData`
  // invariant, rejecting components that don't read `data` once it's set.
  components?: StoryblokReactRichTextComponentMap<any>;
  /** The `data` passed to `StoryblokRichText`. */
  data: TData;
  /**
   * Logs a warning when a `blok` node has no `components.blok` renderer. Set
   * to `false` to silence it.
   *
   * @default true
   */
  warnings?: boolean;
};

/**
 * Options of `createRichTextRenderer`, and the props of `StoryblokRichText`
 * besides `document`.
 *
 * `TData` is the type of `data`. It's inferred from `data` and from the
 * `components` that declare it, and `data` becomes required once a component
 * declares it.
 */
export type StoryblokReactRichTextOptions<TData = unknown> = {
  /** `true` for the defaults, or any subset of the options (e.g. `{ width: 800 }`). */
  optimizeImage?: boolean | Partial<StoryblokRichTextImageOptions>;
  /** Overrides the default renderer for specific node/mark types. */
  components?: StoryblokReactRichTextComponentMap<TData>;
  /**
   * Logs a warning when a `blok` node has no `components.blok` renderer. Set
   * to `false` to silence it.
   *
   * @default true
   */
  warnings?: boolean;
} & (unknown extends TData
  ? {
      /** Data forwarded to custom `components` as `context.data`. */
      data?: TData;
    }
  : {
      /** Data forwarded to custom `components` as `context.data`. */
      data: TData;
    });

/**
 * Props for the `<StoryblokRichText>` React component. `TData` is the type of
 * `data`; see `StoryblokReactRichTextOptions`.
 */
export type StoryblokReactRichTextComponentProps<TData = unknown> =
  StoryblokReactRichTextOptions<TData> & {
    document?: StoryblokRichTextInput;
  };

const extendAttrMap = {
  class: "className",
};

// `any`: the node or mark type is only known at runtime, so the props of the
// component looked up for it can't be checked here. The map was checked where
// it was passed to `StoryblokRichText` or `createRichTextRenderer`.
function resolveComponent(
  type: StoryblokRichTextElement,
  components?: StoryblokReactRichTextComponentMap<any>,
): ComponentType<any> | undefined {
  return components?.[type];
}

// Module-level so the warning prints once per environment, not once per
// render. Only set when the warning prints, so a renderer with
// `warnings: false` doesn't silence the others.
let warnedMissingBlok = false;

/**
 * Without a renderer a `blok` node's content silently goes missing, so this
 * warns by default.
 */
function warnMissingBlokOnce(warnings: boolean | undefined): void {
  if (warnings === false || warnedMissingBlok) {
    return;
  }
  warnedMissingBlok = true;
  console.warn(
    '[storyblok] The rich text contains "blok" nodes, but no `components.blok` renderer was ' +
      "passed, so they render nothing. Pass one that renders `attrs.body` with " +
      "`StoryblokBlock`, or set `warnings: false` to silence this.",
  );
}

/**
 * Returns a render function for a Storyblok rich text document.
 * Prefer `<StoryblokRichText>` for typical use; use this when you need a plain function.
 *
 * @example
 * ```tsx
 * const render = createRichTextRenderer({ optimizeImage: true });
 * return <div>{render(story.content.richtext)}</div>;
 * ```
 */
export function createRichTextRenderer<TData = unknown>(
  options: StoryblokReactRichTextOptions<TData>,
): (document: StoryblokRichTextInput) => ReactNode | null {
  // `data` is optional only when no component reads it, so a missing `data`
  // is a valid `context.data` of `undefined`.
  const context: StoryblokReactRichTextRenderContext = { ...options, data: options.data };
  return function render(document: StoryblokRichTextInput): ReactNode | null {
    const nodes = normalizeNodes(document, true);
    return nodes?.length ? renderChildren(nodes, context) : null;
  };
}

/**
 * Renders child nodes, merging adjacent text nodes that share the same link mark.
 * This produces cleaner output: <a href="...">text <strong>bold</strong> more</a>
 * instead of: <a>text</a><a><strong>bold</strong></a><a>more</a>
 */
function renderChildren(
  nodes: StoryblokRichTextNodeWithKey[],
  options: StoryblokReactRichTextRenderContext,
): ReactNode {
  const groups = groupLinkNodes(nodes);
  return groups.map((group, groupIndex) => {
    if (group.linkMark) {
      return renderLinkGroup(group.nodes, group.linkMark, options, group._key || groupIndex);
    } else {
      return renderNode(group.nodes[0], options, group._key || groupIndex);
    }
  });
}

/**
 * Renders consecutive text nodes under a single link tag.
 */
function renderLinkGroup(
  nodes: StoryblokRichTextNodeWithKey[],
  linkMark: StoryblokRichTextMark,
  options: StoryblokReactRichTextRenderContext,
  key: Key,
): ReactNode {
  const inner = nodes.map((node, index) => {
    // `groupLinkNodes` only groups text nodes; anything else renders as usual.
    if (node.type !== "text") {
      return renderNode(node, options, node._key || index);
    }
    // Through `renderNode`, so a custom text component applies inside links too.
    const marks: StoryblokRichTextMarkWithKey[] | undefined = node.marks;
    const innerMarks = marks?.filter((mark) => mark.type !== "link");
    return renderNode({ ...node, marks: innerMarks }, options, node._key || index);
  });
  const Custom = resolveComponent(linkMark.type, options.components);
  if (Custom) {
    // Exclude this mark's own type from the context passed down, mirroring
    // renderNode's guard, so a custom component using StoryblokRichText
    // internally can't recurse into itself without limit.
    const contextForCustom = options.components?.[linkMark.type]
      ? { ...options, components: { ...options.components, [linkMark.type]: undefined } }
      : options;
    return (
      <Custom key={key} {...linkMark} context={contextForCustom}>
        {inner}
      </Custom>
    );
  }

  const tag = resolveTag(linkMark);
  if (!tag) {
    return <Fragment key={key}>{inner}</Fragment>;
  }

  return createElement(
    tag,
    { key, ...processAttrs(linkMark.type, getAttrs(linkMark), extendAttrMap) },
    inner,
  );
}

/** The `attrs` of a node or mark, or an empty object when it has none. */
function getAttrs(
  item: StoryblokRichTextNodeWithKey | StoryblokRichTextMark,
): Record<string, unknown> {
  const attrs: unknown = "attrs" in item ? item.attrs : undefined;
  return isRecord(attrs) ? attrs : {};
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function renderNode(
  node: StoryblokRichTextNodeWithKey,
  options: StoryblokReactRichTextRenderContext,
  key: Key,
): ReactNode {
  // Custom renderer takes full control
  const Custom = resolveComponent(node.type, options.components);

  if (Custom) {
    // Rendered here, not for every node: the branches below render
    // `node.content` themselves, and rendering it twice per node doubles the
    // work at every nesting level.
    const content =
      node.type !== "text" && node.content ? renderChildren(node.content, options) : null;
    // When passing context to a custom component, exclude that component type
    // to prevent infinite loops if the custom component uses StoryblokRichText internally
    const contextForCustom = options.components?.[node.type]
      ? { ...options, components: { ...options.components, [node.type]: undefined } }
      : options;
    return (
      <Custom key={key} {...node} context={contextForCustom}>
        {content}
      </Custom>
    );
  }

  if (node.type === "text") {
    return renderTextNode(node, options, key);
  }
  const tag = resolveTag(node);
  if (!tag) {
    if (node.type === "blok") {
      warnMissingBlokOnce(options.warnings);
    }
    return node.content ? renderChildren(node.content, options) : null;
  }
  if (node.type === "image" && options.optimizeImage) {
    return renderOptimizedImage(node, options, key);
  }

  const nodeAttrs = getAttrs(node);
  const props = processAttrs(node.type, nodeAttrs, extendAttrMap);
  if (isSelfClosing(tag)) {
    return createElement(tag, { key, ...props });
  }

  if (node.type === "table") {
    return renderTable(node, options, key, tag, props);
  }

  const staticChildren = getStaticChildren(node);
  if (staticChildren) {
    const nodeContent = node.content ? renderChildren(node.content, options) : null;
    const inner = renderStaticStructure(node.type, staticChildren, nodeAttrs, nodeContent);
    return createElement(tag, { key }, inner);
  }

  if (node.type === "emoji") {
    // Optional, as in the core renderer: hand-built rich text may omit `attrs`.
    return createElement(tag, { key, ...props }, node.attrs?.emoji ?? "");
  }

  return createElement(
    tag,
    { key, ...props },
    node.content ? renderChildren(node.content, options) : null,
  );
}

/**
 * Renders an image node with optimization applied.
 */
function renderOptimizedImage(
  node: StoryblokRichTextNodeWithKey,
  options: StoryblokReactRichTextRenderContext,
  key: Key,
): ReactNode {
  const attrs = getAttrs(node);
  const src = typeof attrs.src === "string" ? attrs.src : undefined;

  if (!src) {
    return null;
  }

  const { src: optimizedSrc, attrs: extraAttrs } = buildStoryblokImage(src, options.optimizeImage);

  const finalProps = processAttrs(
    "image",
    {
      ...attrs,
      src: optimizedSrc,
      ...extraAttrs,
    },
    extendAttrMap,
  );

  return <img key={key} {...finalProps} />;
}

/**
 * Renders table with thead/tbody grouping based on cell types.
 */
function renderTable(
  node: StoryblokRichTextNodeWithKey,
  options: StoryblokReactRichTextRenderContext,
  key: Key,
  tag: string,
  props: Record<string, unknown>,
): ReactNode {
  const { headerRows, bodyRows } = splitTableRows(node.content);

  const tableContent: ReactNode[] = [];

  if (headerRows.length > 0) {
    tableContent.push(
      <thead key="thead">
        {headerRows.map((row, index) => renderNode(row, options, row._key || index))}
      </thead>,
    );
  }

  if (bodyRows.length > 0) {
    tableContent.push(
      <tbody key="tbody">
        {bodyRows.map((row, index) => renderNode(row, options, row._key || index))}
      </tbody>,
    );
  }

  return createElement(tag, { key, ...props }, tableContent);
}

/**
 * Renders nested static structure defined in render map (e.g., pre > code).
 */
function renderStaticStructure(
  type: StoryblokRichTextElement,
  specs: readonly StoryblokRichTextRenderSpec[],
  parentAttrs: Record<string, unknown> | undefined,
  content: ReactNode,
): ReactNode {
  return specs.map((spec, index) => {
    const { tag, children, attrs: specAttrs } = spec;
    const mergedAttrs = { ...specAttrs, ...parentAttrs };
    const props = processAttrs(type, mergedAttrs, extendAttrMap);

    if (isSelfClosing(tag)) {
      return createElement(tag, { key: index, ...props });
    }

    const inner = children ? renderStaticStructure(type, children, parentAttrs, content) : content;

    return createElement(tag, { key: index, ...props }, inner);
  });
}

function renderTextNode(
  node: StoryblokRichTextTextNode,
  options: StoryblokReactRichTextRenderContext,
  key?: Key,
): ReactNode {
  return renderTextNodeWithMarks(node, node.marks, options, key);
}

function renderTextNodeWithMarks(
  node: StoryblokRichTextTextNode,
  marks: StoryblokRichTextMark[] | undefined,
  options: StoryblokReactRichTextRenderContext,
  key?: Key,
): ReactNode {
  let content: ReactNode = node.text;

  if (marks?.length) {
    for (const mark of marks) {
      content = wrapMark(content, mark, options);
    }
  }

  return <Fragment key={key}>{content}</Fragment>;
}

function wrapMark(
  children: ReactNode,
  mark: StoryblokRichTextMark,
  options: StoryblokReactRichTextRenderContext,
): ReactNode {
  const Custom = resolveComponent(mark.type, options.components);
  if (Custom) {
    // Exclude this mark's own type from the context passed down, mirroring
    // renderNode's guard, so a custom component using StoryblokRichText
    // internally can't recurse into itself without limit.
    const contextForCustom = options.components?.[mark.type]
      ? { ...options, components: { ...options.components, [mark.type]: undefined } }
      : options;
    return (
      <Custom {...mark} context={contextForCustom}>
        {children}
      </Custom>
    );
  }

  const tag = resolveTag(mark);
  if (!tag) {
    return children;
  }

  const props = processAttrs(mark.type, getAttrs(mark), extendAttrMap);
  return createElement(tag, props, children);
}
