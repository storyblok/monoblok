<script lang="ts">
import { computed, defineComponent } from "vue";
import { createRichTextRenderer, storyblokRichTextProps } from "../rich-text-renderer";

export default defineComponent({
  name: "StoryblokRichText",
  props: storyblokRichTextProps,

  setup(props) {
    const render = computed(() =>
      createRichTextRenderer({
        optimizeImage: props.optimizeImage,
        components: props.components,
        data: props.data,
      }),
    );
    return () => render.value(props.document);
  },
});
</script>
