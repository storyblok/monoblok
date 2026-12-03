import { Component, ChangeDetectionStrategy, inject, computed, effect, OnInit, linkedSignal, input, } from '@angular/core';
import { Title } from '@angular/platform-browser';
import { type Story, type SbBlokData, StoryblokComponent, LivePreviewService } from '@storyblok/angular';

@Component({
  selector: 'app-catch-all',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [StoryblokComponent],
  template: `
    <div class="container">
      <sb-component [sbBlok]="storyContent()" />
    @if (!storyContent()) {
      <div class="not-found">
        <h2>Page not found</h2>
        <p>The requested page could not be found.</p>
      </div>
    }
  </div>
  `,
})
export class CatchAllComponent implements OnInit {
  private readonly livePreview = inject(LivePreviewService);
  private readonly title = inject(Title);

  // Story data from route resolver
  readonly storyInput = input<Story | null>(null, { alias: 'story' });

  // Writable signal that can be updated by live preview
  readonly story = linkedSignal(() => this.storyInput());

  readonly storyContent = computed(() => this.story()?.content as SbBlokData | undefined);

  constructor() {
    effect(() => this.title.setTitle(this.story()?.name ?? 'Page not found'));
  }

  ngOnInit(): void {
    // Enable live preview updates
    this.livePreview.listen((updatedStory) => {
      this.story.set(updatedStory);
    });
  }
}
