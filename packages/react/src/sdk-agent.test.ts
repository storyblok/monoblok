import { afterEach, expect, it } from "vitest";
import { version } from "../package.json";
import { defineStoryblokBlocks } from "./define-storyblok-blocks";

const SDK_AGENT = Symbol.for("@storyblok/sdk");

afterEach(() => {
  Reflect.deleteProperty(globalThis, SDK_AGENT);
});

it("should register the SDK when the app defines its blocks, before anything renders", () => {
  defineStoryblokBlocks(() => ({}));
  expect(Reflect.get(globalThis, SDK_AGENT)).toEqual({ name: "SB-REACT", version });
});

it("should keep the name of an SDK that registered first", () => {
  const outer = { name: "SB-OUTER", version: "1.0.0" };
  Reflect.set(globalThis, SDK_AGENT, outer);
  defineStoryblokBlocks(() => ({}));
  expect(Reflect.get(globalThis, SDK_AGENT)).toBe(outer);
});
