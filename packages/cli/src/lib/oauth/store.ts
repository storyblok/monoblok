import { type RegionCode, regionCodes } from "../../constants";
import type { CredentialsFile } from "../../credentials-file";
import { oauthPath, readCredentialsFile, updateCredentialsFile } from "../../credentials-file";

export interface OAuthClientCredentials {
  client_id: string;
  client_secret: string;
}

export interface OAuthTokens {
  auth_type: "oauth";
  access_token: string;
  refresh_token?: string;
  expires_at: string;
}

export interface OAuthGrantSpace {
  id: number;
  region: RegionCode | "unknown";
}

export interface OAuthRegionEntry {
  tokens?: OAuthTokens;
  spaces?: OAuthGrantSpace[];
}

const OAUTH_FILE_VERSION = 1;

type OAuthRegions = Partial<Record<RegionCode, OAuthRegionEntry>>;

// `activeRegion` is the region the user most recently logged into. It decides which session
// loads when several regions are authenticated.
interface OAuthStore {
  version: typeof OAUTH_FILE_VERSION;
  activeRegion?: RegionCode;
  regions: OAuthRegions;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isRegionCode = (value: unknown): value is RegionCode =>
  regionCodes.some((code) => code === value);

const isOptionalString = (value: unknown): boolean =>
  value === undefined || typeof value === "string";

const isTokens = (value: unknown): value is OAuthTokens =>
  isRecord(value) &&
  typeof value.access_token === "string" &&
  typeof value.expires_at === "string" &&
  isOptionalString(value.refresh_token);

const isGrantSpace = (value: unknown): value is OAuthGrantSpace =>
  isRecord(value) && typeof value.id === "number" && typeof value.region === "string";

const isRegionEntry = (value: unknown): value is OAuthRegionEntry =>
  isRecord(value) &&
  (value.tokens === undefined || isTokens(value.tokens)) &&
  (value.spaces === undefined || (Array.isArray(value.spaces) && value.spaces.every(isGrantSpace)));

// An entry in any other shape, e.g. after a hand edit, reads as no session for its region.
const readRegions = (value: Record<string, unknown>): OAuthRegions => {
  const result: OAuthRegions = {};
  for (const [region, entry] of Object.entries(value)) {
    if (isRegionCode(region) && isRegionEntry(entry)) {
      result[region] = entry;
    }
  }
  return result;
};

// A file in any other shape or version holds no session the CLI can use.
const getStore = (file: CredentialsFile): OAuthStore => {
  if (file.version !== OAUTH_FILE_VERSION || !isRecord(file.regions)) {
    return { version: OAUTH_FILE_VERSION, regions: {} };
  }
  return {
    version: OAUTH_FILE_VERSION,
    activeRegion: isRegionCode(file.activeRegion) ? file.activeRegion : undefined,
    regions: readRegions(file.regions),
  };
};

export const readOAuthEntry = (
  credentials: CredentialsFile,
  region: RegionCode,
): OAuthRegionEntry => getStore(credentials).regions[region] ?? {};

/**
 * Applies a patch to one region's OAuth entry. Pure, so callers already holding the
 * credentials lock can compose it with their own read and write.
 */
export const applyOAuthEntry = (
  credentials: CredentialsFile,
  region: RegionCode,
  patch: OAuthRegionEntry & { activeRegion?: boolean },
): CredentialsFile => {
  const { activeRegion, ...entryPatch } = patch;
  const store = getStore(credentials);
  return {
    ...store,
    activeRegion: activeRegion ? region : store.activeRegion,
    regions: { ...store.regions, [region]: { ...store.regions[region], ...entryPatch } },
  };
};

export const getOAuthEntry = async (region: RegionCode): Promise<OAuthRegionEntry> =>
  readOAuthEntry(await readCredentialsFile(oauthPath()), region);

export const getOAuthActiveRegion = async (): Promise<RegionCode | undefined> =>
  getStore(await readCredentialsFile(oauthPath())).activeRegion;

export const getOAuthSessionRegions = async (): Promise<RegionCode[]> => {
  const { regions } = getStore(await readCredentialsFile(oauthPath()));
  return regionCodes.filter((region) => Boolean(regions[region]?.tokens?.access_token));
};

export const hasAnyOAuthSession = async (): Promise<boolean> =>
  (await getOAuthSessionRegions()).length > 0;

export const getOAuthClientFromEnv = (): OAuthClientCredentials | null => {
  const clientId = process.env.STORYBLOK_OAUTH_CLIENT_ID;
  const clientSecret = process.env.STORYBLOK_OAUTH_CLIENT_SECRET;
  if (clientId && clientSecret) {
    return { client_id: clientId, client_secret: clientSecret };
  }
  return null;
};

// `activeRegion: true` also makes `region` the active region, in the same write.
export const updateOAuthEntry = async (
  region: RegionCode,
  patch: OAuthRegionEntry & { activeRegion?: boolean },
): Promise<void> => {
  await updateCredentialsFile(
    (credentials) => applyOAuthEntry(credentials, region, patch),
    oauthPath(),
  );
};

// Clears the session (tokens and granted spaces) for one region.
export const clearOAuthTokens = async (region: RegionCode): Promise<void> => {
  await updateCredentialsFile((credentials) => {
    const store = getStore(credentials);
    const { [region]: _cleared, ...regions } = store.regions;
    // Without the pointer, the next session falls back to whatever region still has tokens.
    const activeRegion = store.activeRegion === region ? undefined : store.activeRegion;
    return { ...store, activeRegion, regions };
  }, oauthPath());
};
