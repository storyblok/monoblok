import { getRegion } from "@storyblok/region-helper";
import type { RegionCode } from "../../constants";
import { managementApiRegions } from "../../constants";

// An OAuth token is accepted by the API of every region except China, which runs its own
// authorization server, but each regional API only serves the spaces it hosts.
export const REGIONS_SHARING_GRANTS: ReadonlySet<RegionCode> = new Set(["eu", "us", "ca", "ap"]);
const SPACE_PATH = /^\/v1\/spaces\/(\d+)(?:\/|$)/;

/**
 * Builds a request interceptor that sends each space-scoped request of an OAuth session to
 * the API of the region the space ID encodes. Requests that target no space stay on the
 * login region, which also keeps listing the spaces of that region only.
 * @param loginRegion - The region the OAuth session was created in.
 */
export const routeToSpaceRegion =
  (loginRegion: RegionCode) =>
  async (request: Request): Promise<Request> => {
    if (!REGIONS_SHARING_GRANTS.has(loginRegion)) {
      return request;
    }
    const url = new URL(request.url);
    const spaceId = url.pathname.match(SPACE_PATH)?.[1];
    const spaceRegion = spaceId ? getRegion(spaceId) : undefined;
    if (!spaceRegion || spaceRegion === loginRegion || !REGIONS_SHARING_GRANTS.has(spaceRegion)) {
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
