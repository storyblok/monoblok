import type { Webhook, WebhookCreate, WebhookUpdate } from "@storyblok/management-api-client";
import { getMapiClient } from "../../api";
import { webhookFields } from "../../generated/mapi/resource-fields.gen";
import type { Payload } from "../../lib/crud/fields";
import { requestBodies } from "../../lib/crud/request";
import type { CrudResource, HelpExample, Noun } from "../../lib/crud/types";

const NOUN: Noun = { singular: "webhook", plural: "webhooks" };

const webhookBodies = requestBodies<WebhookUpdate>()(webhookFields, {}, NOUN);

const toWebhookUpdate = (payload: Payload): WebhookUpdate => webhookBodies.update(payload);

const toWebhookCreate = (payload: Payload): WebhookCreate => webhookBodies.create(payload);

export const WEBHOOKS_DOCS_URL = "https://www.storyblok.com/docs/tooling/cli/webhooks";

const SAVE_LIST_EXAMPLE: HelpExample = {
  description: "Save every webhook as JSONL",
  command: "storyblok webhooks list --space 12345 > webhooks.jsonl",
};

const CREATE_EXAMPLE: HelpExample = {
  description: "Create a webhook",
  command: `storyblok webhooks create --space 12345 \\
  --set name="Deploy preview" \\
  --set endpoint=https://example.com/deploy \\
  --set actions=story.published`,
};

const TURN_OFF_EXAMPLE: HelpExample = {
  description: "Turn a webhook off",
  command: 'storyblok webhooks update "Deploy preview" --set activated=false --space 12345',
};

/** For `storyblok webhooks --help`: one example each for the common verbs. */
export const WEBHOOKS_EXAMPLES = [SAVE_LIST_EXAMPLE, CREATE_EXAMPLE, TURN_OFF_EXAMPLE];

export const webhooksResource: CrudResource<Webhook> = {
  noun: NOUN,
  fields: webhookFields,
  secretFields: ["secret"],
  nameField: "name",
  columns: [
    { header: "ID", value: (webhook) => String(webhook.id) },
    { header: "Name", value: (webhook) => webhook.name },
    { header: "Endpoint", value: (webhook) => webhook.endpoint, flexible: true },
    { header: "Actions", value: (webhook) => webhook.actions.join(", ") },
    { header: "Activated", value: (webhook) => (webhook.activated ? "yes" : "no") },
    { header: "Secret", value: (webhook) => (webhook.has_secret ? "yes" : "no") },
  ],
  help: {
    docsUrl: WEBHOOKS_DOCS_URL,
    examples: {
      list: [
        SAVE_LIST_EXAMPLE,
        {
          description: "Print the names of deactivated webhooks",
          command: `storyblok webhooks list --space 12345 \\
  | jq -r 'select(.activated == false) | .name'`,
        },
      ],
      get: [
        {
          description: "Print a webhook by name",
          command: 'storyblok webhooks get "Deploy preview" --space 12345',
        },
        {
          description: "Print a webhook's endpoint",
          command: "storyblok webhooks get 4521 --space 12345 | jq -r .endpoint",
        },
      ],
      create: [
        CREATE_EXAMPLE,
        {
          description: "Create a webhook from a file unless its name exists, for example in CI",
          command: "storyblok webhooks create --if-not-exists --space 12345 - < webhook.json",
        },
        {
          description: "Copy every webhook to another space, deactivated",
          command: `storyblok webhooks list --space 12345 \\
  | storyblok webhooks create --data '{"activated":false}' --space 67890 -`,
        },
      ],
      update: [
        TURN_OFF_EXAMPLE,
        {
          description:
            "Rotate a signing secret, passed on stdin to keep it out of the process list",
          command: `jq -nc '{id: 4521, secret: env.NEW_SECRET}' \\
  | storyblok webhooks update --space 12345 -`,
        },
        {
          description: "Preview turning off every webhook in a file",
          command: `storyblok webhooks update --dry-run --space 12345 \\
  --set activated=false - < webhooks.jsonl`,
        },
      ],
      delete: [
        {
          description: "Delete a webhook, after a prompt",
          command: 'storyblok webhooks delete "Deploy preview" --space 12345',
        },
        {
          description: "Delete every deactivated webhook",
          command: `storyblok webhooks list --space 12345 \\
  | jq -c 'select(.activated == false)' \\
  | storyblok webhooks delete --yes --space 12345 -`,
        },
        {
          description: "Delete a webhook if it exists, so reruns pass",
          command: 'storyblok webhooks delete "Deploy preview" --yes --if-exists --space 12345',
        },
      ],
    },
  },
  connect: ({ spaceId }) => {
    const client = getMapiClient();
    const path = { space_id: spaceId };
    return {
      // One unpaginated request: the API returns every webhook of the space.
      list: async function* () {
        const { data } = await client.webhooks.list({ path, throwOnError: true });
        yield* data.webhook_endpoints;
      },
      get: async (id) => {
        const { data } = await client.webhooks.get(id, { path, throwOnError: true });
        return data.webhook_endpoint;
      },
      create: async (payload) => {
        const { data } = await client.webhooks.create({
          path,
          body: { webhook_endpoint: toWebhookCreate(payload) },
          throwOnError: true,
        });
        return data.webhook_endpoint;
      },
      update: async (webhook, payload) => {
        const { data } = await client.webhooks.update(webhook.id, {
          path,
          body: { webhook_endpoint: toWebhookUpdate(payload) },
          throwOnError: true,
        });
        return data.webhook_endpoint;
      },
      delete: async (webhook) => {
        await client.webhooks.delete(webhook.id, { path, throwOnError: true });
      },
      allowedValues: {
        actions: async () => {
          const { data } = await client.webhooks.allowedActions({ path, throwOnError: true });
          return data.allowed_actions.map(({ action }) => action);
        },
      },
    };
  },
};
