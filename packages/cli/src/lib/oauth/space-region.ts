import { getRegion } from "@storyblok/region-helper";
import type { RegionCode } from "../../constants";
import { managementApiRegions } from "../../constants";

// The API of each of these regions accepts a grant from any of them (ADR-0037).
const REGIONS_SHARING_GRANTS: ReadonlySet<RegionCode> = new Set(["eu", "us", "ca", "ap"]);
const SPACE_PATH = /^\/v1\/spaces\/(\d+)(?:\/|$)/;

/** Whether the API of `region` accepts an OAuth login made in `loginRegion`. */
export const grantCovers = (loginRegion: RegionCode, region: RegionCode): boolean =>
  region === loginRegion ||
  (REGIONS_SHARING_GRANTS.has(loginRegion) && REGIONS_SHARING_GRANTS.has(region));

/**
 * Builds a request interceptor that sends each request for a space to the API of the region
 * its space ID encodes, which is the only one that serves it. Requests that target no space,
 * such as listing spaces, stay on the login region.
 */
export const routeToSpaceRegion =
  (loginRegion: RegionCode) =>
  async (request: Request): Promise<Request> => {
    const url = new URL(request.url);
    const spaceId = url.pathname.match(SPACE_PATH)?.[1];
    const spaceRegion = spaceId ? getRegion(spaceId) : undefined;
    if (!spaceRegion || spaceRegion === loginRegion || !grantCovers(loginRegion, spaceRegion)) {
      return request;
    }

    url.host = managementApiRegions[spaceRegion];
    return new Request(url, {
      method: request.method,
      headers: request.headers,
      body: request.body ? await request.arrayBuffer() : undefined,
      signal: request.signal,
    });
  };

/**
 * The region that hosts a space, for a credential scoped to that space such as a Content
 * Delivery API token. The login region decides between Europe and China, which share the
 * range of older space IDs.
 */
export const regionOfSpace = (
  spaceId: string | number,
  loginRegion: RegionCode | undefined,
): RegionCode => getRegion(spaceId, loginRegion) ?? loginRegion ?? "eu";
