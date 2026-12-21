/** The fields every block in a story's content has. */
export interface StoryblokComponentType<T extends string> {
  _uid?: string;
  component?: T;
  _editable?: string;
}

interface StoryAlternate {
  id: number;
  name: string;
  slug: string;
  published: boolean;
  full_slug: string;
  is_folder: boolean;
  parent_id: number;
}

interface StoryBreadcrumb {
  id: number;
  name: string;
  slug: string;
  full_slug: string;
  url: string;
  uuid: string;
}

interface StoryLocalizedPath {
  path: string;
  name: string | null;
  lang: string;
  published: boolean;
}

/**
 * A story, as `storyblok-js-client` typed it.
 *
 * Kept because `storyblok types generate` writes
 * `import type { ISbStoryData } from '@storyblok/js'` into users' projects.
 * `storyblok types generate --target schema` writes types for
 * `@storyblok/api-client` that don't need it.
 *
 * @deprecated Use the type that `client.stories.get()` returns. Removed in the
 * next major version.
 * @todo(next-major): Remove once the CLI no longer generates this import.
 */
export interface ISbStoryData<Content = StoryblokComponentType<string> & { [index: string]: any }> {
  alternates: StoryAlternate[];
  breadcrumbs?: StoryBreadcrumb[];
  content: Content;
  created_at: string;
  deleted_at?: string;
  default_full_slug?: string | null;
  default_root?: string;
  disable_fe_editor?: boolean;
  favourite_for_user_ids?: number[] | null;
  first_published_at?: string | null;
  full_slug: string;
  group_id: string;
  id: number;
  imported_at?: string;
  is_folder?: boolean;
  is_startpage?: boolean;
  lang: string;
  last_author?: {
    id: number;
    userid: string;
  };
  last_author_id?: number;
  localized_paths?: StoryLocalizedPath[] | null;
  meta_data: any;
  name: string;
  parent?: ISbStoryData;
  parent_id: number | null;
  path?: string | null;
  pinned?: "1" | boolean;
  position: number;
  preview_token?: { token: string; timestamp: string };
  published?: boolean;
  published_at: string | null;
  release_id?: number | null;
  scheduled_date?: string | null;
  slug: string;
  sort_by_date: string | null;
  tag_list: string[];
  translated_slugs?:
    | {
        path: string;
        name: string | null;
        lang: ISbStoryData["lang"];
        published: boolean | null;
      }[]
    | null;
  unpublished_changes?: boolean;
  updated_at?: string | null;
  uuid: string;
}
