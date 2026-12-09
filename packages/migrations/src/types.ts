import type { RichTextFieldValue } from "@storyblok/management-api-client";

export type {
  Asset,
  AssetFieldValue,
  BlokContent,
  Component,
  Datasource,
  MultilinkFieldValue,
  RichTextFieldValue,
  Story,
  TableFieldValue,
} from "@storyblok/management-api-client";

/**
 * @deprecated Use {@link RichTextFieldValue} instead.
 * @todo(next-major): Remove this alias.
 */
export type RichtextFieldValue = RichTextFieldValue;
