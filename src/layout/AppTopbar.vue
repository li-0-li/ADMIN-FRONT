<script setup lang="ts">
import { computed, ref } from 'vue';
import { useRouter } from 'vue-router';
import { ElMessage } from 'element-plus';
import ZkIcon from '@/components/ZkIcon.vue';
import ChangePasswordDialog from '@/components/ChangePasswordDialog.vue';
import { BRAND_TITLE } from '@/config/menu';
import { useUserStore } from '@/store/user';

const userStore = useUserStore();
const router = useRouter();

const displayName = computed(() => userStore.nickName || userStore.username || '管理员');
const initial = computed(() => displayName.value.slice(0, 1) || '管');
/** 头像有值就显示图片，没上传过仍走首字母（不塞默认图，避免和真实头像混淆） */
const avatarUrl = computed(() => userStore.avatar || '');

/** 消息中心：后端尚未提供对应接口，按缺口提示处理（不做假数据） */
function notImplemented(label: string) {
  ElMessage.info(`${label}：后端暂未提供接口（当前按缺口处理，未接入假数据）`);
}

/* ---------------- 当前登录用户：改密 / 个人信息 ---------------- */

const pwdVisible = ref(false);

function onCommand(cmd: string) {
  if (cmd === 'pwd') {
    pwdVisible.value = true;
    return;
  }
  if (cmd === 'profile') {
    router.push('/admin/profile');
    return;
  }
  notImplemented('该菜单');
}
</script>

<template>
  <header class="topbar">
    <div class="brand">
      <span class="logo"><ZkIcon name="graduation-cap" :size="18" /></span>
      <span>{{ BRAND_TITLE }}</span>
    </div>
    <div class="spacer" />
    <button class="icon-btn" title="消息通知" @click="notImplemented('消息中心')">
      <ZkIcon name="bell" :size="18" />
      <span class="dot" />
    </button>
    <el-dropdown trigger="click" @command="onCommand">
      <div class="user" style="cursor: pointer" title="账号菜单">
        <span class="avatar sm">
          <img v-if="avatarUrl" :src="avatarUrl" alt="头像" />
          <template v-else>{{ initial }}</template>
        </span>
        <span>{{ displayName }}</span>
      </div>
      <template #dropdown>
        <el-dropdown-menu>
          <el-dropdown-item command="profile">
            <ZkIcon name="user" :size="14" style="margin-right: 4px" />个人信息
          </el-dropdown-item>
          <el-dropdown-item command="pwd">
            <ZkIcon name="key-round" :size="14" style="margin-right: 4px" />修改密码
          </el-dropdown-item>
        </el-dropdown-menu>
      </template>
    </el-dropdown>

    <ChangePasswordDialog v-model="pwdVisible" />
  </header>
</template>

<style scoped>
/* 头像图与首字母兜底共用同一个圆形容器：铺满 + 裁圆，避免非正方形的图把胶囊撑变形 */
.avatar img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  border-radius: inherit;
  display: block;
}
</style>
