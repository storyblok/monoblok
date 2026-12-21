/**
 * Content in a release is stored apart from the story, and deploying the
 * release replaces the story's draft, so a migration that skips it is silently
 * discarded. The caller passes only the releases it doesn't migrate.
 */

/** The fields of a Management API release the check reads. */
export type ReleaseForMigration = {
  id: number;
  name: string;
  released: boolean;
};

export type PendingReleasesCheck<TRelease extends ReleaseForMigration> = {
  proceed: boolean;
  /** Pending releases among those passed in. */
  pending: TRelease[];
};

export function checkPendingReleases<TRelease extends ReleaseForMigration>(
  releases: readonly TRelease[],
  options: { allowPendingReleases?: boolean } = {},
): PendingReleasesCheck<TRelease> {
  const pending = releases.filter((release) => !release.released);
  return { proceed: pending.length === 0 || options.allowPendingReleases === true, pending };
}
