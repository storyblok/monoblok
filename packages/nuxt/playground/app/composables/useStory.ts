/**
 * Fetches a draft story with `useAsyncData` and keeps it in sync with the
 * Visual Editor. Pass the same relations to both, so updates keep them resolved.
 *
 * `useStoryblokState` is called before the `await`: Vue only restores the
 * component instance after a top-level `await` in `<script setup>`, not
 * inside a composable.
 *
 * A failed request is thrown as a Nuxt error with the API's status, so an
 * unknown slug is a 404. A plain `ClientError` keeps its status in
 * `response.status`, which Nuxt doesn't read, so it would become a 500.
 */
export const useStory = async (slug: string, resolveRelations: string[] = []) => {
  const client = useStoryblokClient();
  const asyncData = useAsyncData(`story:${slug}`, async () => {
    const { data, error } = await client.stories.get(slug, {
      query: {
        version: "draft",
        ...(resolveRelations.length ? { resolve_relations: resolveRelations.join(",") } : {}),
      },
    });
    if (!data) {
      throw createError({
        status: error?.response.status || 502,
        statusText: error?.message,
      });
    }
    return data.story;
  });

  const story = useStoryblokState(asyncData.data, { resolveRelations });
  const { error } = await asyncData;
  return { story, error };
};
