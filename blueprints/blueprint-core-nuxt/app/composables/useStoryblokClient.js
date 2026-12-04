import { createApiClient } from '@storyblok/api-client';

let apiClient;

/** One Storyblok API client for the app, created from the public runtime config. */
export const useStoryblokClient = () => {
	const { storyblokAccessToken, storyblokRegion, storyblokApiBaseUrl } =
		useRuntimeConfig().public;
	apiClient ??= createApiClient({
		accessToken: storyblokAccessToken,
		region: storyblokRegion,
		baseUrl: storyblokApiBaseUrl
			? new URL(storyblokApiBaseUrl).origin
			: undefined,
	});
	return apiClient;
};
