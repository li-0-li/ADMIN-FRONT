<script setup lang="ts">
import { useRoute } from 'vue-router';
import ZkIcon from '@/components/ZkIcon.vue';

const route = useRoute();
</script>

<template>
  <div class="page-head">
    <h1>{{ route.meta.title }}</h1>
  </div>
  <div class="card card-pad">
    <div class="center" style="padding: 30px 0">
      <div class="icon-box lg" style="margin: 0 auto 12px"><ZkIcon name="settings" :size="26" /></div>
      <div class="card-title" style="margin-bottom: 6px">该页尚未实现</div>
      <div class="muted small">该页正在建设中。</div>
    </div>
  </div>
</template>
