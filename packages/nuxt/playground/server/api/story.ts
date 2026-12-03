export default defineEventHandler(async (event) => {
  const { data, error } = await useServerStoryblokClient(event).stories.get("vue", {
    query: { version: "draft" },
  });
  if (!data) {
    throw createError({ statusCode: 502, statusMessage: error?.message ?? "Story not found" });
  }
  return { story: data.story };
});
