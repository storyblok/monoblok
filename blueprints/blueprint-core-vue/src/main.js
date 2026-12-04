import { createApp } from 'vue';
import { createStoryblok } from '@storyblok/vue';
import { createWebHistory, createRouter } from 'vue-router';
import App from './App.vue';
import Page from './components/Page.vue';
import Teaser from './components/Teaser.vue';
import Grid from './components/Grid.vue';
import Feature from './components/Feature.vue';
import PageView from './PageView.vue';

const routes = [{ path: '/:slug*', component: PageView }];

const router = createRouter({
	history: createWebHistory(),
	routes,
});

createApp(App)
	.use(
		createStoryblok({
			/** Register every block component here, keyed by its technical name in Storyblok. */
			components: {
				page: Page,
				teaser: Teaser,
				grid: Grid,
				feature: Feature,
			},
		}),
	)
	.use(router)
	.mount('#app');
