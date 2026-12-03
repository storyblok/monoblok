<script setup>
	const currentYear = new Date().getFullYear();
</script>
<template>
  <main>
    <Suspense>
      <template #default>
        <RouterView :key="$route.path" />
      </template>
    </Suspense>
  </main>
  <footer>All rights reserved © {{ currentYear }}</footer>
</template>
