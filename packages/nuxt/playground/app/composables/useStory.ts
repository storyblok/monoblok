/**
 * Fetches a draft story with `useAsyncData` and keeps it in sync with the
 * Visual Editor. Pass the same relations to both, so updates keep them resolved.
 *
 * `useStoryblokState` is called before the `await`: Vue only restores the
 * component instance after a top-level `await` in `<script setup>`, not
 * inside a composable.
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
    if (!data) throw error ?? new Error(`Story not found: ${slug}`);
    return data.story;
  });

  const story = useStoryblokState(asyncData.data, { resolveRelations });
  const { error } = await asyncData;
  return { story, error };
};
