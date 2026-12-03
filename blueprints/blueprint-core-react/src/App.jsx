import { useEffect } from 'react';
import useSWR from 'swr';
import { StoryblokPreview } from '@storyblok/react';
import { useParams } from 'react-router';

import { apiClient, StoryblokBlock } from './storyblok';

async function fetchStory(slug) {
	const result = await apiClient.stories.get(slug, {
		query: { version: 'draft' },
	});
	if (result.error) throw result.error;
	return result.data.story;
}

export default function App() {
	const currentYear = new Date().getFullYear();
	const { '*': slug } = useParams();
	const { data: story, error } = useSWR(slug || 'home', fetchStory);

	useEffect(() => {
		if (error) document.title = 'Failed to load story';
		else if (story) document.title = story.name;
	}, [story, error]);

	if (error) {
		return <div>Failed to load story.</div>;
	}
	if (!story?.content) {
		return <div>Loading...</div>;
	}
	return (
		<>
			<StoryblokPreview
				story={story}
				renderContent={(liveStory) => <StoryblokBlock block={liveStory.content} />}
			/>
			<footer>All rights reserved © {currentYear}</footer>
		</>
	);
}
