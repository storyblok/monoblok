export default defineEventHandler(async (event) => {
  const { data, error } = await useServerStoryblokClient(event).stories.get("vue", {
    query: { version: "draft" },
  });
  if (!data) {
    throw createError({ status: 502, statusText: error?.message ?? "Story not found" });
  }
  return { story: data.story };
});
