import { defineComponent, h } from "vue";
import type { PropType } from "vue";

import type { StoryblokRichTextMark, StoryblokRichTextNode } from "@storyblok/richtext";

import type {
  StoryblokVueRichTextProps,
  StoryblokVueRichTextRenderContext,
} from "../rich-text-renderer";
import StoryblokBlock from "./StoryblokBlock";

/** Renders a rich text `blok` node's embedded blocks with `StoryblokBlock`. */
export default defineComponent({
  name: "StoryblokBlokRenderer",
  props: {
    type: {
      type: String as PropType<"blok">,
      required: true,
    },
    attrs: {
      type: Object as PropType<StoryblokVueRichTextProps["blok"]["attrs"]>,
      required: true,
    },
    content: {
      type: Array as PropType<StoryblokRichTextNode[]>,
      required: false,
    },
    marks: {
      type: Array as PropType<StoryblokRichTextMark[]>,
      required: false,
    },
    _key: {
      type: String,
      required: false,
    },
    context: {
      type: Object as PropType<StoryblokVueRichTextRenderContext>,
      required: false,
    },
  },
  setup(props) {
    // Not an array, or with empty entries, when content is malformed, e.g. after a migration.
    return () =>
      Array.isArray(props.attrs.body)
        ? props.attrs.body.map((block, index) =>
            h(StoryblokBlock, { block, key: block?._uid ?? index }),
          )
        : [];
  },
});
