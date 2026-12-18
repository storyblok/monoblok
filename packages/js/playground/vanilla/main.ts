/* eslint-disable no-console */
import type { StoryblokRichTextDoc, StoryblokRichTextRenderContext } from "@storyblok/js";
import {
  apiPlugin,
  onStoryblokEditorEvent,
  renderRichText,
  storyblokInit,
  useStoryblokBridge,
} from "@storyblok/js";
import richTextFixture from "../../src/fixtures/richTextObject.json";

declare global {
  interface Window {
    initWithBridge: any;
    initWithoutBridge: any;
    subscribeToEditor: any;
    renderRichText: any;
  }
}

window.initWithBridge = async () => {
  const { storyblokApi } = storyblokInit({
    accessToken: "OurklwV5XsDJTIE1NJaD2wtt",
    use: [apiPlugin],
  });

  const { data } = await storyblokApi!.stories.get("js", {
    query: { version: "draft" },
  });

  useStoryblokBridge(data.story.id, (newStory) => {
    console.log("-- PLAYGROUND --");
    console.log(newStory);
  });
  // Lets the e2e tests know the story ID check has run.
  document.body.dataset.bridgeChecked = "";
};

window.initWithoutBridge = () => {
  storyblokInit({
    accessToken: "OurklwV5XsDJTIE1NJaD2wtt",
    bridge: false,
  });

  // Used to test that the bridge doesn't load, even for the story being edited
  useStoryblokBridge(110300312, () => {});
  document.body.dataset.bridgeChecked = "";
};

window.subscribeToEditor = () => {
  onStoryblokEditorEvent((story) => {
    console.log(story);
  });
  document.body.dataset.bridgeChecked = "";
};

window.renderRichText = () => {
  const options: StoryblokRichTextRenderContext = {
    renderers: {
      blok: ({ attrs }) =>
        `<span data-blok="${JSON.stringify(attrs?.body?.[0]).replace(/"/g, "&quot;")}" style="display: none"></span>`,
      link: ({ children, attrs }) => `<button href="${attrs?.href}">${children}</button>`,
    },
  };
  const html = renderRichText(richTextFixture as StoryblokRichTextDoc, options);

  const richTextContainer = document.getElementById("rich-text-container") as HTMLDivElement;

  richTextContainer.innerHTML = html;
};
