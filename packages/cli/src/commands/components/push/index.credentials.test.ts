import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { vol } from "memfs";
import "../index";
import { componentsCommand } from "../command";
import { resolveCommandPath } from "../../../utils/filesystem";
import { directories } from "../../../constants";

const SPACE = "12345";
const MAPI = `https://mapi.storyblok.com/v1/spaces/${SPACE}`;

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const makeLocalComponent = (name: string, id: number) => ({
  name,
  display_name: name,
  id,
  schema: {},
  is_root: false,
  is_nestable: true,
  all_presets: [],
  real_name: name,
  internal_tags_list: [],
  internal_tag_ids: [],
});

const preconditions = {
  hasLocalComponents(names: string[]) {
    vol.fromJSON({
      [`${resolveCommandPath(directories.components, SPACE)}/components.json`]: JSON.stringify(
        names.map((name, index) => makeLocalComponent(name, index + 1)),
      ),
    });
  },
  hasEmptyTargetSpace() {
    server.use(
      http.get(`${MAPI}/components`, () => HttpResponse.json({ components: [] })),
      http.get(`${MAPI}/component_groups`, () => HttpResponse.json({ component_groups: [] })),
      http.get(`${MAPI}/presets`, () => HttpResponse.json({ presets: [] })),
      http.get(`${MAPI}/internal_tags`, () => HttpResponse.json({ internal_tags: [] })),
    );
  },
  lacksComponentsWriteScope() {
    server.use(
      http.post(`${MAPI}/components`, () =>
        HttpResponse.json(
          { error: "Insufficient scope: components:write is required" },
          { status: 403 },
        ),
      ),
    );
  },
};

describe("components push credential failures", () => {
  it("should show the remedy and fail the run when the credential cannot write components", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    preconditions.hasLocalComponents(["hero", "teaser", "grid"]);
    preconditions.hasEmptyTargetSpace();
    preconditions.lacksComponentsWriteScope();

    await componentsCommand.parseAsync(["node", "test", "push", "--space", SPACE]);

    const rendered = vi
      .mocked(console.error)
      .mock.calls.map((call) => call.join(" "))
      .join("\n");
    expect(rendered).toContain('Your personal access token is missing the "components:write"');
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining("Stopped after a credential failure"),
    );
    expect(process.exitCode).toBe(1);
  });
});
