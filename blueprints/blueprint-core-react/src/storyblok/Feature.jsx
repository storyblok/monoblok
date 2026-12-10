import { editableField } from '@storyblok/react';

export default function Feature({ block, editable }) {
	return (
		<div {...editable} className="feature">
			<span {...editableField('name')}>{block.name}</span>
		</div>
	);
}
