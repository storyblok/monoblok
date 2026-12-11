<script setup>
import { editableField } from '@storyblok/vue';

defineProps({ blok: Object });
</script>

<template>
  <div class="teaser" v-editable="blok">
    <h2 v-bind="editableField('headline')">{{ blok.headline }}</h2>
  </div>
</template>
