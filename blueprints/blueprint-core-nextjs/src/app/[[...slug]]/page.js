import { cache } from 'react';
import { notFound } from 'next/navigation';
import { StoryblokPreview } from '@storyblok/react/rsc';
import { apiClient } from '@/lib/storyblok';
import { renderContent } from '@/lib/actions';

// generateMetadata and Page both need the story: cache() fetches it once per request.
const getStory = cache(async (fullSlug) => {
	const result = await apiClient.stories.get(fullSlug, {
		query: { version: 'draft' },
	});

	// A missing story comes back as a 404 error, so check for it before
	// rethrowing every other failure.
	if (result.error?.response.status === 404) {
		notFound();
	}

	if (result.error) {
		throw result.error;
	}

	return result.data.story;
});

function toFullSlug(slug) {
	return slug ? slug.join('/') : 'home';
}

export async function generateMetadata({ params }) {
	const { slug } = await params;
	const story = await getStory(toFullSlug(slug));
	return { title: story.name };
}

export default async function Page({ params }) {
	const { slug } = await params;
	const story = await getStory(toFullSlug(slug));
	return <StoryblokPreview story={story} renderContent={renderContent} />;
}
