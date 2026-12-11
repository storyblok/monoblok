import { editableField } from '@storyblok/react';

const Feature = ({ block, editable }) => {
	return (
		<div className="feature" {...editable}>
			<span {...editableField('name')}>{block.name}</span>
		</div>
	);
};

export default Feature;
