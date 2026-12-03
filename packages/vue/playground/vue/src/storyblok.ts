import { createApiClient } from "@storyblok/api-client";

export const client = createApiClient({
  accessToken: "OurklwV5XsDJTIE1NJaD2wtt",
});

export const version = import.meta.env.MODE === "production" ? "published" : "draft";
