<script setup>
const currentYear = new Date().getFullYear();
</script>

<template>
	<main>
		<RouterView v-slot="{ Component, route }">
			<Suspense>
				<!-- The key remounts the page on navigation, so it fetches the new story. -->
				<component :is="Component" :key="route.path" />
			</Suspense>
		</RouterView>
	</main>
	<footer>All rights reserved © {{ currentYear }}</footer>
</template>
