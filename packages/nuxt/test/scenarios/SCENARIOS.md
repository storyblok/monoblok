# @storyblok/nuxt Scenarios

| Scenario                 | Seeds                                                                                                                                                                                                   |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `has-playground-content` | 8 components and 7 stories mirroring the content tree the `playground/` app expects: the `vue` folder and start page, `vue/test`, `vue/test-richtext`, and the `vue/articles` folder with two articles. |

The playground's slugs are hardcoded (`useStory("vue", ...)`, `` `vue/articles/${slug}` ``,
`"vue/test-richtext"`), so this scenario mirrors them exactly and the playground needs no code
change. Point it at the QA space with both `NUXT_PUBLIC_STORYBLOK_ACCESS_TOKEN` and
`NUXT_STORYBLOK_ACCESS_TOKEN`. They override the playground's committed demo token in
`runtimeConfig.public.storyblokAccessToken`, which the pages use, and in the private
`runtimeConfig.storyblokAccessToken`, which the `server/` routes use.

The `popular-articles` block's `articles` field holds the _local_ story UUIDs. The field is an
`options` field with `source: internal_stories`, so `storyblok stories push` remaps those to the
UUIDs it assigns remotely; no post-seed linking step is needed.
