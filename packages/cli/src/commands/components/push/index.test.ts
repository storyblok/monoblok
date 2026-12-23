import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { session } from "../../../session";
import { CommandError } from "../../../utils";
import { vol } from "memfs";
import type { Component } from "../constants";
// Import the main module first to ensure proper initialization
import "../index";
import { componentsCommand } from "../command";
import { loggedOutSessionState } from "../../../../test/setup";
import {
  fetchComponentGroups,
  fetchComponentInternalTags,
  fetchComponentPresets,
  fetchComponents,
} from "../actions";
import {
  deleteComponentPreset,
  updateComponent,
  upsertComponent,
  upsertComponentGroup,
  upsertComponentPreset,
} from "./actions";
import { getUI } from "../../../lib/ui";

vi.mock("./actions", async () => {
  const actual = await vi.importActual("./actions");
  return {
    ...actual,
    pushComponent: vi.fn(),
    updateComponent: vi.fn(),
    upsertComponent: vi.fn(),
    pushComponentGroup: vi.fn(),
    updateComponentGroup: vi.fn(),
    upsertComponentGroup: vi.fn(),
    pushComponentPreset: vi.fn(),
    updateComponentPreset: vi.fn(),
    upsertComponentPreset: vi.fn(),
    deleteComponentPreset: vi.fn(),
    pushComponentInternalTag: vi.fn(),
    updateComponentInternalTag: vi.fn(),
    upsertComponentInternalTag: vi.fn(),
  };
});

vi.mock("../actions", () => ({
  fetchComponents: vi.fn().mockResolvedValue([]),
  fetchComponentGroups: vi.fn().mockResolvedValue([]),
  fetchComponentPresets: vi.fn().mockResolvedValue([]),
  fetchComponentInternalTags: vi.fn().mockResolvedValue([]),
}));

const mockComponent: Component = {
  name: "test-component",
  display_name: "Test Component",
  created_at: "2021-08-09T12:00:00Z",
  updated_at: "2021-08-09T12:00:00Z",
  id: 1,
  schema: {},
  is_root: false,
  is_nestable: true,
  all_presets: [],
  real_name: "test-component",
  internal_tags_list: [],
  internal_tag_ids: [],
};

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const preconditions = {
  loggedOut() {
    vi.mocked(session().initializeSession).mockImplementation(async () => {
      session().state = loggedOutSessionState();
    });
  },
};

describe("push", () => {
  let ui: ReturnType<typeof getUI>;

  beforeEach(() => {
    vi.resetAllMocks();
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vol.reset();
    ui = getUI();
    vi.spyOn(ui, "info");
    vi.spyOn(ui, "warn");
    vi.spyOn(ui, "br");
    vi.spyOn(ui, "title");
    // Reset the option values
    (componentsCommand as any)._optionValues = {};
    (componentsCommand as any)._optionValueSources = {};
    for (const command of componentsCommand.commands) {
      (command as any)._optionValueSources = {};
      (command as any)._optionValues = {};
    }
  });

  afterEach(() => {
    vol.reset();
  });

  describe("default mode", () => {
    it("should use target space as from space when --from option is not provided", async () => {
      // Create mock filesystem with components for the target space
      vol.fromJSON({
        ".storyblok/components/12345/components.json": JSON.stringify([mockComponent]),
      });

      await componentsCommand.parseAsync(["node", "test", "push", "--space", "12345"]);

      // The readComponentsFiles should have been called and should read from space 12345
      // Since we're reading from the same space as we're pushing to
      expect(ui.info).toHaveBeenCalledWith(
        expect.stringContaining("from") && expect.stringContaining("12345"),
      );
    });

    it("should use the --from option when provided", async () => {
      // Create mock filesystem with components for the source space
      vol.fromJSON({
        ".storyblok/components/source-space/components.json": JSON.stringify([mockComponent]),
      });

      await componentsCommand.parseAsync([
        "node",
        "test",
        "push",
        "--space",
        "target-space",
        "--from",
        "source-space",
      ]);

      // The command should indicate pushing from source-space to target-space
      expect(ui.info).toHaveBeenCalledWith(expect.stringContaining("source-space"));
      expect(ui.info).toHaveBeenCalledWith(expect.stringContaining("target-space"));
    });

    it("should throw an error if the user is not logged in", async () => {
      preconditions.loggedOut();

      await componentsCommand.parseAsync(["node", "test", "push", "--space", "12345"]);

      expect(console.error).toHaveBeenCalledWith(
        expect.stringContaining("You are currently not logged in"),
      );
    });

    it("should throw an error if the space is not provided", async () => {
      const mockError = new CommandError(
        `Please provide the target space as argument --space TARGET_SPACE_ID.`,
      );

      await componentsCommand.parseAsync(["node", "test", "push"]);

      expect(console.error).toHaveBeenCalledWith(expect.stringContaining(mockError.message));
    });
  });

  describe("--separate-files option", () => {
    it("should read from separate files when specified", async () => {
      // Create mock filesystem with separate files
      vol.fromJSON({
        ".storyblok/components/12345/test-component.json": JSON.stringify([mockComponent]),
      });

      await componentsCommand.parseAsync([
        "node",
        "test",
        "push",
        "--space",
        "12345",
        "--separate-files",
      ]);

      // Should proceed without errors if files are found
      expect(ui.info).toHaveBeenCalled();
    });
  });

  describe("preset reconciliation", () => {
    it("should delete stale presets from target when local component has no presets", async () => {
      // Local: component with no presets
      vol.fromJSON({
        ".storyblok/components/source-space/components.json": JSON.stringify([mockComponent]),
      });

      // Target: component exists with a preset that should be deleted
      const targetComponent = { ...mockComponent, id: 100 };
      vi.mocked(fetchComponents).mockResolvedValue([targetComponent]);
      vi.mocked(fetchComponentGroups).mockResolvedValue([]);
      vi.mocked(fetchComponentPresets).mockResolvedValue([
        {
          id: 500,
          name: "stale-preset",
          component_id: 100,
          preset: {},
          created_at: "2021-08-09T12:00:00Z",
          updated_at: "2021-08-09T12:00:00Z",
          space_id: 12345,
        },
      ]);
      vi.mocked(fetchComponentInternalTags).mockResolvedValue([]);
      vi.mocked(upsertComponent).mockResolvedValue(targetComponent);

      await componentsCommand.parseAsync([
        "node",
        "test",
        "push",
        "--space",
        "target-space",
        "--from",
        "source-space",
      ]);

      expect(vi.mocked(deleteComponentPreset)).toHaveBeenCalledWith("target-space", 500);
    });

    it("should not delete presets that exist in both local and target", async () => {
      // Local: component with a preset
      const localPreset = {
        id: 10,
        name: "kept-preset",
        component_id: 1,
        preset: {},
        created_at: "2021-08-09T12:00:00Z",
        updated_at: "2021-08-09T12:00:00Z",
        space_id: 12345,
      };
      vol.fromJSON({
        ".storyblok/components/source-space/components.json": JSON.stringify([mockComponent]),
        ".storyblok/components/source-space/presets.json": JSON.stringify([localPreset]),
      });

      // Target: same preset exists
      const targetComponent = { ...mockComponent, id: 100 };
      vi.mocked(fetchComponents).mockResolvedValue([targetComponent]);
      vi.mocked(fetchComponentGroups).mockResolvedValue([]);
      vi.mocked(fetchComponentPresets).mockResolvedValue([
        {
          id: 500,
          name: "kept-preset",
          component_id: 100,
          preset: {},
          created_at: "2021-08-09T12:00:00Z",
          updated_at: "2021-08-09T12:00:00Z",
          space_id: 12345,
        },
      ]);
      vi.mocked(fetchComponentInternalTags).mockResolvedValue([]);
      vi.mocked(upsertComponent).mockResolvedValue(targetComponent);

      await componentsCommand.parseAsync([
        "node",
        "test",
        "push",
        "--space",
        "target-space",
        "--from",
        "source-space",
      ]);

      expect(vi.mocked(deleteComponentPreset)).not.toHaveBeenCalled();
    });

    it("should only delete presets for components being pushed", async () => {
      // Local: only pushing mockComponent (id: 1), not "other-component"
      vol.fromJSON({
        ".storyblok/components/source-space/components.json": JSON.stringify([mockComponent]),
      });

      const targetComponent = { ...mockComponent, id: 100 };
      const otherComponent: Component = {
        ...mockComponent,
        id: 200,
        name: "other-component",
        display_name: "Other Component",
      };
      vi.mocked(fetchComponents).mockResolvedValue([targetComponent, otherComponent]);
      vi.mocked(fetchComponentGroups).mockResolvedValue([]);
      vi.mocked(fetchComponentPresets).mockResolvedValue([
        // Preset for other-component - should NOT be deleted
        {
          id: 600,
          name: "other-preset",
          component_id: 200,
          preset: {},
          created_at: "2021-08-09T12:00:00Z",
          updated_at: "2021-08-09T12:00:00Z",
          space_id: 12345,
        },
      ]);
      vi.mocked(fetchComponentInternalTags).mockResolvedValue([]);
      vi.mocked(upsertComponent).mockResolvedValue(targetComponent);

      await componentsCommand.parseAsync([
        "node",
        "test",
        "push",
        "--space",
        "target-space",
        "--from",
        "source-space",
      ]);

      // Should not delete presets for components not being pushed
      expect(vi.mocked(deleteComponentPreset)).not.toHaveBeenCalled();
    });
  });

  describe("default preset", () => {
    const localPreset = {
      id: 10,
      name: "default",
      component_id: 1,
      preset: {},
      created_at: "2021-08-09T12:00:00Z",
      updated_at: "2021-08-09T12:00:00Z",
      space_id: 12345,
    };
    const createdPreset = { ...localPreset, id: 900, component_id: 100 };
    const targetComponent = { ...mockComponent, id: 100 };

    const preconditions = {
      hasLocalComponentWithDefaultPreset(presetId: number, presets = [localPreset]) {
        vol.fromJSON({
          ".storyblok/components/source-space/components.json": JSON.stringify([
            { ...mockComponent, preset_id: presetId },
          ]),
          ".storyblok/components/source-space/presets.json": JSON.stringify(presets),
        });
      },
      hasTargetComponentWithDefaultPreset() {
        vi.mocked(fetchComponents).mockResolvedValue([targetComponent]);
        vi.mocked(fetchComponentPresets).mockResolvedValue([
          { ...localPreset, id: 800, component_id: 100 },
        ]);
      },
      hasTargetComponentWithStalePreset() {
        vi.mocked(fetchComponents).mockResolvedValue([targetComponent]);
        vi.mocked(fetchComponentPresets).mockResolvedValue([
          { ...localPreset, id: 500, name: "stale-preset", component_id: 100 },
        ]);
      },
      canUpsertComponent() {
        vi.mocked(upsertComponent).mockResolvedValue(targetComponent);
      },
      failsToUpsertComponent() {
        vi.mocked(upsertComponent).mockRejectedValue(new Error("Upsert failed"));
      },
      canUpsertPreset() {
        vi.mocked(upsertComponentPreset).mockResolvedValue(createdPreset);
      },
      failsToUpsertPreset() {
        vi.mocked(upsertComponentPreset).mockRejectedValue(new Error("Upsert failed"));
      },
      canSetDefaultPreset() {
        vi.mocked(updateComponent).mockResolvedValue({ ...targetComponent, preset_id: 900 });
      },
      failsToSetDefaultPreset() {
        vi.mocked(updateComponent).mockRejectedValue(new Error("Update failed"));
      },
    };

    const push = () =>
      componentsCommand.parseAsync([
        "node",
        "test",
        "push",
        "--space",
        "target-space",
        "--from",
        "source-space",
      ]);

    it("should set the default preset once it exists in a new target space", async () => {
      preconditions.hasLocalComponentWithDefaultPreset(10);
      preconditions.canUpsertComponent();
      preconditions.canUpsertPreset();
      preconditions.canSetDefaultPreset();

      await push();

      expect(vi.mocked(upsertComponent)).toHaveBeenCalledWith(
        "target-space",
        expect.objectContaining({ preset_id: undefined }),
        undefined,
      );
      expect(vi.mocked(updateComponent)).toHaveBeenCalledWith(
        "target-space",
        100,
        { name: "test-component", preset_id: 900 },
        "Failed to set the default preset of component test-component",
      );
    });

    it("should keep the target's default preset when the local one is not among the component's presets", async () => {
      const otherComponentPreset = { ...localPreset, id: 20, component_id: 2 };
      preconditions.hasLocalComponentWithDefaultPreset(20, [localPreset, otherComponentPreset]);
      preconditions.canUpsertComponent();
      preconditions.canUpsertPreset();

      await push();

      expect(vi.mocked(upsertComponent)).toHaveBeenCalledWith(
        "target-space",
        expect.objectContaining({ preset_id: undefined }),
        undefined,
      );
      expect(vi.mocked(updateComponent)).not.toHaveBeenCalled();
      expect(ui.warn).toHaveBeenCalledWith(
        "Default preset ID 20 of component test-component is not one of its presets in local data. Keeping the target's default preset.",
      );
    });

    it("should set a default preset that already exists in the target space when pushing the component", async () => {
      preconditions.hasLocalComponentWithDefaultPreset(10);
      preconditions.hasTargetComponentWithDefaultPreset();
      preconditions.canUpsertComponent();
      preconditions.canUpsertPreset();

      await push();

      expect(vi.mocked(upsertComponent)).toHaveBeenCalledWith(
        "target-space",
        expect.objectContaining({ preset_id: 800 }),
        100,
      );
      expect(vi.mocked(updateComponent)).not.toHaveBeenCalled();
    });

    it("should warn and leave the default preset unset when it fails to push", async () => {
      preconditions.hasLocalComponentWithDefaultPreset(10);
      preconditions.canUpsertComponent();
      preconditions.failsToUpsertPreset();

      await push();

      expect(vi.mocked(updateComponent)).not.toHaveBeenCalled();
      expect(ui.warn).toHaveBeenCalledWith(
        'Default preset "default" of component test-component failed to push. The default preset was not set.',
      );
    });

    it("should not set the default preset of a component that failed to push", async () => {
      preconditions.hasLocalComponentWithDefaultPreset(10);
      preconditions.hasTargetComponentWithStalePreset();
      preconditions.failsToUpsertComponent();
      preconditions.canUpsertPreset();

      await push();

      expect(vi.mocked(updateComponent)).not.toHaveBeenCalled();
    });

    it("should keep the target's presets of a component whose default preset failed to set", async () => {
      preconditions.hasLocalComponentWithDefaultPreset(10);
      preconditions.hasTargetComponentWithStalePreset();
      preconditions.canUpsertComponent();
      preconditions.canUpsertPreset();
      preconditions.failsToSetDefaultPreset();

      await push();

      expect(vi.mocked(deleteComponentPreset)).not.toHaveBeenCalled();
    });
  });

  describe("--group option", () => {
    const checkoutForm: Component = {
      ...mockComponent,
      name: "checkout-form",
      display_name: "Checkout Form",
      id: 1,
      created_at: "",
      updated_at: "",
      component_group_uuid: "checkout",
    };
    const hero: Component = {
      ...mockComponent,
      name: "hero",
      display_name: "Hero",
      id: 2,
      created_at: "",
      updated_at: "",
      component_group_uuid: "marketing",
    };
    const checkoutGroup = {
      id: 1,
      uuid: "checkout",
      name: "Checkout",
      parent_id: null,
      parent_uuid: null,
    };
    const marketingGroup = {
      id: 2,
      uuid: "marketing",
      name: "Marketing",
      parent_id: null,
      parent_uuid: null,
    };

    beforeEach(() => {
      vol.fromJSON({
        ".storyblok/components/source-space/components.json": JSON.stringify([checkoutForm, hero]),
        ".storyblok/components/source-space/groups.json": JSON.stringify([
          checkoutGroup,
          marketingGroup,
        ]),
      });
      vi.mocked(fetchComponents).mockResolvedValue([]);
      vi.mocked(fetchComponentGroups).mockResolvedValue([]);
      vi.mocked(fetchComponentPresets).mockResolvedValue([]);
      vi.mocked(fetchComponentInternalTags).mockResolvedValue([]);
      vi.mocked(upsertComponent).mockResolvedValue(checkoutForm);
      vi.mocked(upsertComponentGroup).mockResolvedValue(checkoutGroup);
    });

    it("pushes only components in the named group", async () => {
      await componentsCommand.parseAsync([
        "node",
        "test",
        "push",
        "--space",
        "target-space",
        "--from",
        "source-space",
        "--group",
        "Checkout",
      ]);

      const pushedNames = vi.mocked(upsertComponent).mock.calls.map((c) => c[1]?.name);
      expect(pushedNames).toContain("checkout-form");
      expect(pushedNames).not.toContain("hero");
    });

    it("errors on an unknown group name", async () => {
      await componentsCommand.parseAsync([
        "node",
        "test",
        "push",
        "--space",
        "target-space",
        "--from",
        "source-space",
        "--group",
        "Ghost",
      ]);

      expect(console.error).toHaveBeenCalledWith(
        expect.stringContaining('No component group found named "Ghost"'),
      );
      expect(vi.mocked(upsertComponent)).not.toHaveBeenCalled();
    });
  });

  describe("--tag option", () => {
    const taggedComponent: Component = {
      ...mockComponent,
      name: "tagged",
      display_name: "Tagged",
      id: 1,
      created_at: "",
      updated_at: "",
      internal_tag_ids: ["10"],
    };
    const untaggedComponent: Component = {
      ...mockComponent,
      name: "untagged",
      display_name: "Untagged",
      id: 2,
      created_at: "",
      updated_at: "",
    };
    const betaTag = { id: 10, name: "beta", object_type: "component" };

    beforeEach(() => {
      vol.fromJSON({
        ".storyblok/components/source-space/components.json": JSON.stringify([
          taggedComponent,
          untaggedComponent,
        ]),
        ".storyblok/components/source-space/tags.json": JSON.stringify([betaTag]),
      });
      vi.mocked(fetchComponents).mockResolvedValue([]);
      vi.mocked(fetchComponentGroups).mockResolvedValue([]);
      vi.mocked(fetchComponentPresets).mockResolvedValue([]);
      vi.mocked(fetchComponentInternalTags).mockResolvedValue([]);
      vi.mocked(upsertComponent).mockResolvedValue(taggedComponent);
    });

    it("pushes only components carrying the named tag", async () => {
      await componentsCommand.parseAsync([
        "node",
        "test",
        "push",
        "--space",
        "target-space",
        "--from",
        "source-space",
        "--tag",
        "beta",
      ]);

      const names = vi.mocked(upsertComponent).mock.calls.map((c) => c[1]?.name);
      expect(names).toContain("tagged");
      expect(names).not.toContain("untagged");
    });
  });

  describe("--filter option", () => {
    const checkoutFormFilter: Component = {
      ...mockComponent,
      name: "checkout-form",
      display_name: "Checkout Form",
      id: 1,
      created_at: "",
      updated_at: "",
    };
    const heroFilter: Component = {
      ...mockComponent,
      name: "hero",
      display_name: "Hero",
      id: 2,
      created_at: "",
      updated_at: "",
    };

    beforeEach(() => {
      vol.fromJSON({
        ".storyblok/components/source-space/components.json": JSON.stringify([
          checkoutFormFilter,
          heroFilter,
        ]),
      });
      vi.mocked(fetchComponents).mockResolvedValue([]);
      vi.mocked(fetchComponentGroups).mockResolvedValue([]);
      vi.mocked(fetchComponentPresets).mockResolvedValue([]);
      vi.mocked(fetchComponentInternalTags).mockResolvedValue([]);
      vi.mocked(upsertComponent).mockResolvedValue(checkoutFormFilter);
    });

    it("pushes only components matching the glob filter", async () => {
      await componentsCommand.parseAsync([
        "node",
        "test",
        "push",
        "--space",
        "target-space",
        "--from",
        "source-space",
        "--filter",
        "checkout-*",
      ]);

      const names = vi.mocked(upsertComponent).mock.calls.map((c) => c[1]?.name);
      expect(names).toContain("checkout-form");
      expect(names).not.toContain("hero");
    });
  });

  describe("preset story references", () => {
    const SOURCE = "111";
    const TARGET = "222";
    const SOURCE_UUID = "source-contact-uuid";
    const TARGET_UUID = "target-contact-uuid";
    const ctaComponent: Component = {
      ...mockComponent,
      id: 1,
      name: "cta",
      schema: {
        link: { type: "multilink" },
        related: { type: "options", source: "internal_stories" },
        color: { type: "option", source: "self" },
        items: { type: "bloks" },
      },
    };
    // Not pushed with `cta`, but presets can nest its bloks.
    const linkItemComponent: Component = {
      ...mockComponent,
      id: 2,
      name: "link_item",
      schema: { link: { type: "multilink" } },
    };
    const storyLink = (id: string) => ({
      id,
      url: "",
      linktype: "story",
      fieldtype: "multilink",
      cached_url: "contact",
    });
    const ctaPreset = {
      id: 10,
      name: "Contact CTA",
      component_id: 1,
      preset: {
        component: "cta",
        link: storyLink(SOURCE_UUID),
        related: [SOURCE_UUID],
        color: SOURCE_UUID,
        items: [{ component: "link_item", _uid: "nested", link: storyLink(SOURCE_UUID) }],
      },
      created_at: "2021-08-09T12:00:00Z",
      updated_at: "2021-08-09T12:00:00Z",
      space_id: 111,
    };
    const expectedPreset = (id: string) => ({
      ...ctaPreset.preset,
      link: storyLink(id),
      related: [id],
      items: [{ component: "link_item", _uid: "nested", link: storyLink(id) }],
    });

    const pushCta = () =>
      componentsCommand.parseAsync([
        "node",
        "test",
        "push",
        "cta",
        "--space",
        TARGET,
        "--from",
        SOURCE,
      ]);

    type StubStory = { id: number; uuid: string; full_slug: string; is_folder: boolean };
    const contactStory = (uuid: string, id = 1): StubStory => ({
      id,
      uuid,
      full_slug: "contact",
      is_folder: false,
    });
    const storiesManifest = (newId: string) =>
      `${JSON.stringify({ old_id: SOURCE_UUID, new_id: newId })}\n`;

    const preconditions = {
      hasLocalCtaWithPreset(extraFiles: Record<string, string> = {}, from = SOURCE) {
        vol.fromJSON({
          [`.storyblok/components/${from}/components.json`]: JSON.stringify([
            ctaComponent,
            linkItemComponent,
          ]),
          [`.storyblok/components/${from}/presets.json`]: JSON.stringify([ctaPreset]),
          ...extraFiles,
        });
        vi.mocked(upsertComponent).mockResolvedValue({ ...ctaComponent, id: 100 });
      },
      /** Answers `by_uuids`, `by_ids`, and `by_slugs` queries like the API does, from the given stories. */
      hasStories({ source, target }: { source: StubStory[]; target: StubStory[] }) {
        server.use(
          http.get(
            "https://mapi.storyblok.com/v1/spaces/:spaceId/stories",
            ({ params, request }) => {
              const query = new URL(request.url).searchParams;
              const uuids = query.get("by_uuids")?.split(",") ?? [];
              const ids = query.get("by_ids")?.split(",").map(Number) ?? [];
              // `by_slugs` matches `full_slug` exactly, trailing slash included.
              const slugs = query.get("by_slugs")?.split(",") ?? [];
              const stories = (params.spaceId === SOURCE ? source : target).filter(
                (story) =>
                  uuids.includes(story.uuid) ||
                  ids.includes(story.id) ||
                  slugs.includes(story.full_slug),
              );
              return HttpResponse.json({ stories });
            },
          ),
        );
      },
      failsToReadTargetStories() {
        server.use(
          http.get(
            `https://mapi.storyblok.com/v1/spaces/${TARGET}/stories`,
            () => new HttpResponse(null, { status: 500 }),
          ),
        );
      },
    };
    const presetsFile = (preset: object) => ({
      [`.storyblok/components/${SOURCE}/presets.json`]: JSON.stringify([{ ...ctaPreset, preset }]),
    });

    const expectPushedPreset = (preset: object | null) =>
      expect(vi.mocked(upsertComponentPreset)).toHaveBeenCalledWith(
        TARGET,
        expect.objectContaining({ preset }),
        undefined,
      );

    it("should replace story references with the target story matching the full slug", async () => {
      preconditions.hasLocalCtaWithPreset();
      preconditions.hasStories({
        source: [contactStory(SOURCE_UUID)],
        target: [contactStory(TARGET_UUID, 2)],
      });

      await pushCta();

      expectPushedPreset(expectedPreset(TARGET_UUID));
      expect(ui.warn).not.toHaveBeenCalled();
    });

    it("should warn and keep the references of a preset without a top-level component", async () => {
      const { component: _, ...presetWithoutComponent } = ctaPreset.preset;
      preconditions.hasLocalCtaWithPreset(presetsFile(presetWithoutComponent));
      preconditions.hasStories({
        source: [contactStory(SOURCE_UUID)],
        target: [contactStory(TARGET_UUID, 2)],
      });

      await pushCta();

      expectPushedPreset(presetWithoutComponent);
      expect(ui.warn).toHaveBeenCalledWith(
        expect.stringContaining('Preset "cta:Contact CTA" has no "component"'),
      );
    });

    it("should push a preset without content unchanged and without a warning", async () => {
      preconditions.hasLocalCtaWithPreset({
        [`.storyblok/components/${SOURCE}/presets.json`]: JSON.stringify([
          { ...ctaPreset, preset: null },
        ]),
      });

      await pushCta();

      expectPushedPreset(null);
      expect(ui.warn).not.toHaveBeenCalled();
    });

    it("should match a start page, not the folder that shares its slug", async () => {
      preconditions.hasLocalCtaWithPreset();
      preconditions.hasStories({
        source: [{ ...contactStory(SOURCE_UUID), full_slug: "contact/" }],
        target: [
          { ...contactStory("target-folder-uuid", 3), is_folder: true },
          { ...contactStory(TARGET_UUID, 2), full_slug: "contact/" },
        ],
      });

      await pushCta();

      expectPushedPreset(expectedPreset(TARGET_UUID));
    });

    it("should replace story references from the stories manifest", async () => {
      preconditions.hasLocalCtaWithPreset({
        [`.storyblok/stories/${SOURCE}/manifest.jsonl`]: storiesManifest(TARGET_UUID),
      });
      // The source space has no stories, so only the manifest can resolve the reference.
      preconditions.hasStories({ source: [], target: [contactStory(TARGET_UUID, 2)] });

      await pushCta();

      expectPushedPreset(expectedPreset(TARGET_UUID));
      expect(ui.warn).not.toHaveBeenCalled();
    });

    it("should match by full slug when the manifest points to a story missing in the target space", async () => {
      preconditions.hasLocalCtaWithPreset({
        [`.storyblok/stories/${SOURCE}/manifest.jsonl`]: storiesManifest("other-space-uuid"),
      });
      preconditions.hasStories({
        source: [contactStory(SOURCE_UUID)],
        target: [contactStory(TARGET_UUID, 2)],
      });

      await pushCta();

      expectPushedPreset(expectedPreset(TARGET_UUID));
      expect(ui.warn).not.toHaveBeenCalled();
    });

    it.each([
      ["is cut off", '{"old_id": "half-written'],
      ["holds a null entry", "null\n"],
    ])("should warn and match by full slug when the manifest %s", async (_, manifest) => {
      preconditions.hasLocalCtaWithPreset({
        [`.storyblok/stories/${SOURCE}/manifest.jsonl`]: manifest,
      });
      preconditions.hasStories({
        source: [contactStory(SOURCE_UUID)],
        target: [contactStory(TARGET_UUID, 2)],
      });

      await pushCta();

      expectPushedPreset(expectedPreset(TARGET_UUID));
      expect(ui.warn).toHaveBeenCalledWith(expect.stringContaining("Couldn't read"));
    });

    it("should match by full slug when the manifest maps the story to a folder", async () => {
      preconditions.hasLocalCtaWithPreset({
        [`.storyblok/stories/${SOURCE}/manifest.jsonl`]: storiesManifest("target-folder-uuid"),
      });
      preconditions.hasStories({
        source: [{ ...contactStory(SOURCE_UUID), full_slug: "contact/" }],
        target: [
          { ...contactStory("target-folder-uuid", 3), is_folder: true },
          { ...contactStory(TARGET_UUID, 2), full_slug: "contact/" },
        ],
      });

      await pushCta();

      expectPushedPreset(expectedPreset(TARGET_UUID));
      expect(ui.warn).not.toHaveBeenCalled();
    });

    it("should replace a numeric story id from the stories manifest", async () => {
      preconditions.hasLocalCtaWithPreset({
        ...presetsFile({ component: "cta", related: [7] }),
        [`.storyblok/stories/${SOURCE}/manifest.jsonl`]: `${JSON.stringify({ old_id: 7, new_id: 70 })}\n`,
      });
      preconditions.hasStories({ source: [], target: [contactStory(TARGET_UUID, 70)] });

      await pushCta();

      expectPushedPreset({ component: "cta", related: [70] });
      expect(ui.warn).not.toHaveBeenCalled();
    });

    it("should warn and keep a numeric story id when the manifest points to a story missing in the target space", async () => {
      preconditions.hasLocalCtaWithPreset({
        ...presetsFile({ component: "cta", related: [7] }),
        [`.storyblok/stories/${SOURCE}/manifest.jsonl`]: `${JSON.stringify({ old_id: 7, new_id: 70 })}\n`,
      });
      preconditions.hasStories({ source: [], target: [] });

      await pushCta();

      expectPushedPreset({ component: "cta", related: [7] });
      expect(ui.warn).toHaveBeenCalledWith(expect.stringContaining("references stories 7"));
    });

    it("should warn and not use the manifest when the target space can't be read", async () => {
      preconditions.hasLocalCtaWithPreset({
        [`.storyblok/stories/${SOURCE}/manifest.jsonl`]: storiesManifest("other-space-uuid"),
      });
      preconditions.hasStories({ source: [contactStory(SOURCE_UUID)], target: [] });
      preconditions.failsToReadTargetStories();

      await pushCta();

      expectPushedPreset(expectedPreset(SOURCE_UUID));
      expect(ui.warn).toHaveBeenCalledWith(
        expect.stringContaining("Couldn't check the stories manifest"),
      );
    });

    it("should warn about nested components that aren't in the local files", async () => {
      preconditions.hasLocalCtaWithPreset({
        [`.storyblok/components/${SOURCE}/components.json`]: JSON.stringify([ctaComponent]),
      });
      preconditions.hasStories({
        source: [contactStory(SOURCE_UUID)],
        target: [contactStory(TARGET_UUID, 2)],
      });

      await pushCta();

      expect(ui.warn).toHaveBeenCalledWith(
        expect.stringContaining('Preset "cta:Contact CTA" nests the components link_item'),
      );
    });

    it("should warn about custom plugin values", async () => {
      preconditions.hasLocalCtaWithPreset({
        [`.storyblok/components/${SOURCE}/components.json`]: JSON.stringify([
          { ...ctaComponent, schema: { picker: { type: "custom", field_type: "story-picker" } } },
        ]),
        ...presetsFile({ component: "cta", picker: { story: SOURCE_UUID } }),
      });

      await pushCta();

      expect(ui.warn).toHaveBeenCalledWith(
        expect.stringContaining('Preset "cta:Contact CTA" uses the field plugin "story-picker"'),
      );
    });

    describe("asset references", () => {
      const SOURCE_FILENAME = "https://a.storyblok.com/f/111/old.png";
      const TARGET_FILENAME = "https://a.storyblok.com/f/222/new.png";
      const imagePreset = (id: number, filename: string) => ({
        component: "cta",
        image: { id, filename, fieldtype: "asset" },
      });

      const assetPreconditions = {
        hasLocalImagePresetWithAssetsManifest() {
          vol.fromJSON({
            [`.storyblok/components/${SOURCE}/components.json`]: JSON.stringify([
              { ...ctaComponent, schema: { image: { type: "asset" } } },
            ]),
            [`.storyblok/components/${SOURCE}/presets.json`]: JSON.stringify([
              { ...ctaPreset, preset: imagePreset(5, SOURCE_FILENAME) },
            ]),
            [`.storyblok/assets/${SOURCE}/manifest.jsonl`]: `${JSON.stringify({
              old_id: 5,
              new_id: 50,
              old_filename: SOURCE_FILENAME,
              new_filename: TARGET_FILENAME,
            })}\n`,
          });
          vi.mocked(upsertComponent).mockResolvedValue({ ...ctaComponent, id: 100 });
        },
        targetHasAsset() {
          server.use(
            http.get(`https://mapi.storyblok.com/v1/spaces/${TARGET}/assets/50`, () =>
              HttpResponse.json({ id: 50 }),
            ),
          );
        },
        targetLacksAsset(status = 404) {
          server.use(
            http.get(
              `https://mapi.storyblok.com/v1/spaces/${TARGET}/assets/50`,
              () => new HttpResponse(null, { status }),
            ),
          );
        },
        sharedLibraryAnswers(status: number) {
          server.use(
            http.get(
              `https://mapi.storyblok.com/v1/spaces/${TARGET}/shared_assets/:id`,
              () => new HttpResponse(null, { status }),
            ),
          );
        },
        sharedLibraryHasAsset(id: number) {
          server.use(
            http.get(
              `https://mapi.storyblok.com/v1/spaces/${TARGET}/shared_assets/:id`,
              ({ params }) =>
                Number(params.id) === id
                  ? HttpResponse.json({ id })
                  : new HttpResponse(null, { status: 404 }),
            ),
          );
        },
      };

      it("should replace asset references from the assets manifest", async () => {
        assetPreconditions.hasLocalImagePresetWithAssetsManifest();
        assetPreconditions.targetHasAsset();

        await pushCta();

        expectPushedPreset(imagePreset(50, TARGET_FILENAME));
        expect(ui.warn).not.toHaveBeenCalled();
      });

      it("should warn and keep the reference when the manifest points to an asset missing in the target space", async () => {
        assetPreconditions.hasLocalImagePresetWithAssetsManifest();
        assetPreconditions.targetLacksAsset();
        assetPreconditions.sharedLibraryHasAsset(-1);

        await pushCta();

        expectPushedPreset(imagePreset(5, SOURCE_FILENAME));
        expect(ui.warn).toHaveBeenCalledWith(expect.stringContaining("references assets 5"));
      });

      it("should warn about the asset mappings only and keep the reference when an asset can't be checked", async () => {
        assetPreconditions.hasLocalImagePresetWithAssetsManifest();
        assetPreconditions.targetLacksAsset(500);
        assetPreconditions.sharedLibraryHasAsset(-1);

        await pushCta();

        expectPushedPreset(imagePreset(5, SOURCE_FILENAME));
        expect(ui.warn).toHaveBeenCalledWith(
          expect.stringContaining("Couldn't check some asset mappings"),
        );
        expect(ui.warn).not.toHaveBeenCalledWith(expect.stringContaining("stories manifest"));
      });

      it("should treat assets from a library the target space can't access as unmatched", async () => {
        assetPreconditions.hasLocalImagePresetWithAssetsManifest();
        assetPreconditions.targetLacksAsset();
        assetPreconditions.sharedLibraryAnswers(403);

        await pushCta();

        expectPushedPreset(imagePreset(5, SOURCE_FILENAME));
        expect(ui.warn).toHaveBeenCalledTimes(1);
        expect(ui.warn).toHaveBeenCalledWith(expect.stringContaining("references assets 5"));
      });

      it("should warn when the shared asset libraries can't be checked", async () => {
        assetPreconditions.hasLocalImagePresetWithAssetsManifest();
        assetPreconditions.targetLacksAsset();
        assetPreconditions.sharedLibraryAnswers(500);

        await pushCta();

        expectPushedPreset(imagePreset(5, SOURCE_FILENAME));
        expect(ui.warn).toHaveBeenCalledWith(
          expect.stringContaining("Couldn't check the shared asset libraries"),
        );
      });

      it("should keep shared asset library references without a warning", async () => {
        assetPreconditions.hasLocalImagePresetWithAssetsManifest();
        vol.writeFileSync(
          `.storyblok/components/${SOURCE}/presets.json`,
          JSON.stringify([{ ...ctaPreset, preset: imagePreset(7, SOURCE_FILENAME) }]),
        );
        assetPreconditions.sharedLibraryHasAsset(7);

        await pushCta();

        expectPushedPreset(imagePreset(7, SOURCE_FILENAME));
        expect(ui.warn).not.toHaveBeenCalled();
      });
    });

    it("should warn and keep the reference when the target space has no matching story", async () => {
      preconditions.hasLocalCtaWithPreset();
      preconditions.hasStories({ source: [contactStory(SOURCE_UUID)], target: [] });

      await pushCta();

      expectPushedPreset(expectedPreset(SOURCE_UUID));
      expect(ui.warn).toHaveBeenCalledWith(
        expect.stringContaining(
          `Preset "cta:Contact CTA" references stories ${SOURCE_UUID} from space ${SOURCE}, which have no match in space ${TARGET}`,
        ),
      );
    });

    it("should not look up stories when --from names a local folder", async () => {
      preconditions.hasLocalCtaWithPreset({}, "dev");

      await componentsCommand.parseAsync([
        "node",
        "test",
        "push",
        "cta",
        "--space",
        TARGET,
        "--from",
        "dev",
      ]);

      expectPushedPreset(expectedPreset(SOURCE_UUID));
      // An unexpected request would fail and surface as a "Couldn't …" warning.
      expect(ui.warn).toHaveBeenCalledTimes(1);
      expect(ui.warn).toHaveBeenCalledWith(
        expect.stringContaining(
          `references stories ${SOURCE_UUID} from "dev", which have no match`,
        ),
      );
    });

    it("should leave presets untouched when pushing within the same space", async () => {
      vol.fromJSON({
        [`.storyblok/components/${TARGET}/components.json`]: JSON.stringify([
          ctaComponent,
          linkItemComponent,
        ]),
        [`.storyblok/components/${TARGET}/presets.json`]: JSON.stringify([ctaPreset]),
      });
      vi.mocked(upsertComponent).mockResolvedValue({ ...ctaComponent, id: 100 });

      await componentsCommand.parseAsync(["node", "test", "push", "cta", "--space", TARGET]);

      expectPushedPreset(ctaPreset.preset);
      expect(ui.warn).not.toHaveBeenCalled();
    });
  });
});
