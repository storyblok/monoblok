import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { vol } from "memfs";
import "../index";
import { datasourcesCommand } from "../command";
import { resolveCommandPath } from "../../../utils/filesystem";
import { directories } from "../../../constants";

const SPACE = "12345";
const MAPI = `https://mapi.storyblok.com/v1/spaces/${SPACE}`;

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const entryRequests: unknown[] = [];

const preconditions = {
  hasLocalDatasourceWithEntries(names: string[]) {
    vol.fromJSON({
      [`${resolveCommandPath(directories.datasources, SPACE)}/datasources.json`]: JSON.stringify([
        {
          id: 1,
          name: "colors",
          slug: "colors",
          dimensions: [],
          entries: names.map((name, index) => ({ id: index + 1, name, value: name })),
        },
      ]),
    });
  },
  hasEmptyTargetSpace() {
    server.use(
      http.get(`${MAPI}/datasources`, () => HttpResponse.json({ datasources: [] })),
      http.post(`${MAPI}/datasources`, () =>
        HttpResponse.json({ datasource: { id: 7, name: "colors", slug: "colors" } }),
      ),
    );
  },
  lacksDatasourceEntriesWriteScope() {
    server.use(
      http.post(`${MAPI}/datasource_entries`, async ({ request }) => {
        entryRequests.push(await request.json());
        return HttpResponse.json(
          { error: "Insufficient scope: datasource_entries:write is required" },
          { status: 403 },
        );
      }),
    );
  },
};

describe("datasources push credential failures", () => {
  it("should stop at the first entry the credential cannot write", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    preconditions.hasLocalDatasourceWithEntries(["red", "green", "blue"]);
    preconditions.hasEmptyTargetSpace();
    preconditions.lacksDatasourceEntriesWriteScope();

    await datasourcesCommand.parseAsync(["node", "test", "push", "--space", SPACE]);

    expect(entryRequests).toHaveLength(1);
    const rendered = vi
      .mocked(console.error)
      .mock.calls.map((call) => call.join(" "))
      .join("\n");
    expect(rendered).toContain(
      'Your personal access token is missing the "datasource_entries:write"',
    );
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining("Stopped after a credential failure"),
    );
    expect(process.exitCode).toBe(1);
  });
});
