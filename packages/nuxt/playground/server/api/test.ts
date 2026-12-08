import { serverStoryblokClient } from "#storyblok/server";

export default defineEventHandler(async (event) => {
  // Get the Storyblok client with the event context
  const client = serverStoryblokClient(event);

  // Fetch a story from Storyblok
  const { data, error } = await client.stories.get("vue", {
    query: { version: "draft" },
  });

  if (error) {
    return { success: false, error: error.message };
  }

  return { success: true, story: data.story };
});
