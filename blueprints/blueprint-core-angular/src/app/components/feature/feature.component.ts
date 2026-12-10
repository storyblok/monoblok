import { Component, ChangeDetectionStrategy, input } from '@angular/core';
import { editableField, type SbBlokData } from '@storyblok/angular';

export interface FeatureBlok extends SbBlokData {
  name?: string;
  description?: string;
}

@Component({
  selector: 'app-feature',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="feature">
      <h3 [attr.data-blok-f]="nameField['data-blok-f']">{{ blok().name }}</h3>
      <p [attr.data-blok-f]="descriptionField['data-blok-f']">{{ blok().description }}</p>
    </div>
  `,
})
export class FeatureComponent {
  readonly blok = input.required<FeatureBlok>();
  protected readonly nameField = editableField('name');
  protected readonly descriptionField = editableField('description');
}
