import { editableField } from '@storyblok/react';

export default function Teaser({ block, editable }) {
	return (
		<div {...editable} className="teaser">
			<h2 {...editableField('headline')}>{block.headline}</h2>
		</div>
	);
}
