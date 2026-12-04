A Nuxt app with server rendering that renders Storyblok stories with `@storyblok/nuxt`
(https://www.storyblok.com/docs/packages/storyblok-nuxt). `app/pages/[...slug].vue` fetches the story for the path, `home` for `/`, with the API client from `app/composables/useStoryblokClient.js`. Blocks in `app/storyblok/` are registered automatically by `@storyblok/nuxt`.

- Nuxt: https://nuxt.com/llms.txt

`npm run dev` serves https://localhost:3000. The Visual Editor needs HTTPS.
