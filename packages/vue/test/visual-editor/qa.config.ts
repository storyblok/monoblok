import { defineQaConfig } from "@storyblok/visual-editor-qa";

/**
 * `qa:dev` serves the integration-tests playground on a pinned port: a dev
 * server silently serving the next free port would leave the space previewing
 * a port nothing serves, indistinguishable from a dead bridge.
 */
export const QA_CONFIG = defineQaConfig({
  packageName: "@storyblok/vue",
  devScript: "qa:dev",
  previewBaseUrl: "https://localhost:5275",
  previewPath: "/home",
  seededMarker: "QA teaser headline",
  scenario: "has-playground-content",
  scenarioDir: "packages/vue/test/scenarios",
  accessTokenEnvVar: "STORYBLOK_PREVIEW_TOKEN",
  expectedSlugs: ["home", "articles/first-article", "articles/second-article"],
  relation: {
    storySlug: "home",
    component: "featured-articles",
    field: "posts",
    count: 2,
  },
});
