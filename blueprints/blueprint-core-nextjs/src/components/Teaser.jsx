import { editableField } from '@storyblok/react';

const Teaser = ({ block, editable }) => {
	return (
		<div className="teaser" {...editable}>
			<h1 {...editableField('headline')}>{block.headline}</h1>
		</div>
	);
};

export default Teaser;
