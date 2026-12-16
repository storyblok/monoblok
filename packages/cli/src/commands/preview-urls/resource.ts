import type { SpaceDetail, SpaceUpdate } from "@storyblok/management-api-client";
import { getMapiClient } from "../../api";
import { previewUrlFields } from "../../generated/mapi/resource-fields.gen";
import { embeddedCollection } from "../../lib/crud";
import { requestBodies } from "../../lib/crud/request";
import type { CrudResource, HelpExample, Noun } from "../../lib/crud/types";

type PreviewUrl = NonNullable<SpaceDetail["environments"]>[number];
type PreviewUrlEntry = NonNullable<SpaceUpdate["environments"]>[number];

const NOUN: Noun = { singular: "preview URL", plural: "preview URLs" };

const previewUrlBodies = requestBodies<PreviewUrlEntry>()(previewUrlFields, {}, NOUN);

export const PREVIEW_URLS_DOCS_URL = "https://www.storyblok.com/docs/tooling/cli/preview-urls";

const SAVE_LIST_EXAMPLE: HelpExample = {
  description: "Save every preview URL as JSONL",
  command: "storyblok preview-urls list --space 12345 > preview-urls.jsonl",
};

const CREATE_EXAMPLE: HelpExample = {
  description: "Create a preview URL for a pull request, so reruns pass",
  command: `storyblok preview-urls create --if-not-exists --space 12345 \\
  --set name=PR-482 --set location=https://pr-482.preview.example.com/`,
};

const UPDATE_EXAMPLE: HelpExample = {
  description: "Point a preview URL to a new address",
  command: `storyblok preview-urls update Staging --space 12345 \\
  --set location=https://staging.example.com/`,
};

const DEFAULT_PREVIEW_URL_NOTE = `The space's default preview URL isn't in the list: it's the space's domain,
set as Location (default environment) in the space's settings.`;

const PARALLEL_WRITES_NOTE = `Parallel runs against one space, such as CI pipelines of several pull requests,
can overwrite each other's changes, and each still reports success. Run them one
after another.`;

/** For `storyblok preview-urls --help`. */
export const PREVIEW_URLS_HELP = {
  docsUrl: PREVIEW_URLS_DOCS_URL,
  examples: [SAVE_LIST_EXAMPLE, CREATE_EXAMPLE, UPDATE_EXAMPLE],
  notes: [DEFAULT_PREVIEW_URL_NOTE],
};

export const previewUrlsResource: CrudResource<PreviewUrl> = {
  noun: NOUN,
  fields: previewUrlFields,
  secretFields: [],
  keyField: "name",
  connect: ({ spaceId }) => {
    const client = getMapiClient();
    const path = { space_id: spaceId };
    return embeddedCollection<PreviewUrl, PreviewUrlEntry>({
      noun: NOUN,
      parent: "space",
      fields: previewUrlFields,
      keyField: "name",
      sharedKeys: true,
      toEntry: (payload) => previewUrlBodies.create(payload),
      read: async () => {
        const { data } = await client.spaces.get({ path, throwOnError: true });
        return data.space.environments ?? [];
      },
      write: async (environments) => {
        const { data } = await client.spaces.update({
          path,
          body: { space: { environments } },
          throwOnError: true,
        });
        return data.space.environments ?? [];
      },
    });
  },
  columns: [
    { header: "Name", value: (previewUrl) => previewUrl.name ?? "" },
    { header: "Location", value: (previewUrl) => previewUrl.location ?? "", flexible: true },
  ],
  help: {
    docsUrl: PREVIEW_URLS_DOCS_URL,
    notes: { list: [DEFAULT_PREVIEW_URL_NOTE], create: [PARALLEL_WRITES_NOTE] },
    examples: {
      list: [
        SAVE_LIST_EXAMPLE,
        {
          description: "Print the address of every preview URL",
          command: "storyblok preview-urls list --space 12345 | jq -r .location",
        },
      ],
      get: [
        {
          description: "Print a preview URL",
          command: "storyblok preview-urls get Staging --space 12345",
        },
        {
          description: "Print a preview URL's address",
          command: "storyblok preview-urls get Staging --space 12345 | jq -r .location",
        },
      ],
      create: [
        {
          description: "Create a preview URL",
          command: `storyblok preview-urls create --space 12345 \\
  --set name=Staging --set location=https://staging.example.com/`,
        },
        CREATE_EXAMPLE,
        {
          description: "Copy every preview URL to another space",
          command: `storyblok preview-urls list --space 12345 \\
  | storyblok preview-urls create --if-not-exists --space 67890 -`,
        },
      ],
      update: [
        UPDATE_EXAMPLE,
        {
          description: "Rename a preview URL",
          command: "storyblok preview-urls update Staging --set name=QA --space 12345",
        },
        {
          description: "Preview the changes a file of preview URLs would make",
          command: "storyblok preview-urls update --dry-run --space 12345 - < preview-urls.jsonl",
        },
      ],
      delete: [
        {
          description: "Delete a preview URL, after a prompt",
          command: "storyblok preview-urls delete Staging --space 12345",
        },
        {
          description: "Delete a pull request's preview URL if it exists, so reruns pass",
          command: "storyblok preview-urls delete PR-482 --yes --if-exists --space 12345",
        },
        {
          description: "Delete every preview URL in a file",
          command: "storyblok preview-urls delete --yes --space 12345 - < preview-urls.jsonl",
        },
      ],
    },
  },
};
