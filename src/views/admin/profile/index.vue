<script setup lang="ts">
/**
 * 个人信息（管理端本人资料）
 * -----------------------------------------------------------------------------
 * 对标学生端 `/student/#/student/profile` 与教师端 `/teacher/#/profile`：
 * 两端都是「头像 + 身份信息 + 账号安全」，但**内容不同源**——
 *   学生端：个人资料 / 学籍认证 / 账号安全 / 登录设备 / 通知偏好 / 账号操作
 *   教师端：个人资料（登录账号、工号、院系、职称、邮箱、手机）+ 账号安全（改密）
 * 本页取两端交集，且**只做后端真有的口**（这是关键取舍）：
 *   ✅ `GET  /system/user/profile`          读本人档案（SysProfileController）
 *   ✅ `PUT  /system/user/profile`          改 nickName / email / phonenumber / sex
 *   ✅ `POST /system/user/profile/avatar`   传头像（字段名 avatarfile）
 *   ✅ `PUT  /system/user/profile/updatePwd` 改密码
 *   ❌ 学生端的「登录设备 / 通知偏好 / 注销账户」：管理端后端没有对应接口。
 *      照抄会得到三个点了没反应的按钮——正是 12-04 缺陷单 #23「假成功」的同类问题，
 *      所以这里不画，改为在本页右侧把缺口写清楚。
 *
 * ★ 为什么必须用 rawRequest 读档案：`roleGroup` / `postGroup` 与 `data` 平级，
 *   走 `request()` 解包会把它们丢掉，页面就只能显示裸角色 key。
 */
import { computed, onMounted, reactive, ref } from 'vue';
import { ElMessage, type FormInstance, type FormRules } from 'element-plus';
import ZkIcon from '@/components/ZkIcon.vue';
import ChangePasswordDialog from '@/components/ChangePasswordDialog.vue';
import {
  apiMyProfile,
  apiUpdateMyProfile,
  apiUploadAvatar,
  type MyProfile
} from '@/api/auth';
import { useUserStore } from '@/store/user';

const userStore = useUserStore();

const loading = ref(false);
const saving = ref(false);
const uploading = ref(false);
const pwdVisible = ref(false);
const profile = ref<MyProfile | null>(null);
/** roleGroup / postGroup 是若依平级字段，单独存，别塞进 profile */
const roleGroup = ref('');
const postGroup = ref('');

const formRef = ref<FormInstance>();
const fileInput = ref<HTMLInputElement>();
const form = reactive({ nickName: '', sex: '', email: '', phonenumber: '' });

const userName = computed(() => String(profile.value?.userName ?? '—'));
const userId = computed(() => profile.value?.userId ?? '—');
const deptName = computed(() => profile.value?.dept?.deptName || '未归属部门');
const roleText = computed(() => roleGroup.value || profile.value?.roles?.[0]?.roleName || '—');
const postText = computed(() => postGroup.value || '—');
const statusText = computed(() => {
  const s = profile.value?.status;
  if (s === undefined || s === null || s === '') return '—';
  return String(s) === '0' ? '正常' : '停用';
});
const isActive = computed(() => String(profile.value?.status ?? '0') === '0');
const avatarUrl = computed(() => profile.value?.avatar || userStore.avatar || '');
const initial = computed(() => (profile.value?.nickName || userStore.nickName || '管').slice(0, 1));
const pwdUpdateDate = computed(() => profile.value?.pwdUpdateDate || '—');

/** 有没有改动：没改就禁用保存，避免「点保存转一圈回来说保存成功其实什么都没变」 */
const dirty = computed(() => {
  const p = profile.value;
  if (!p) return false;
  return (
    form.nickName !== (p.nickName ?? '') ||
    form.sex !== (p.sex ?? '') ||
    form.email !== (p.email ?? '') ||
    form.phonenumber !== (p.phonenumber ?? '')
  );
});

const rules: FormRules = {
  nickName: [
    { required: true, message: '请输入昵称', trigger: 'blur' },
    { max: 30, message: '昵称不超过 30 个字符', trigger: 'blur' }
  ],
  email: [{ type: 'email', message: '邮箱格式不正确', trigger: 'blur' }],
  phonenumber: [{ pattern: /^1[3-9]\d{9}$/, message: '请输入 11 位手机号', trigger: 'blur' }]
};

function resetForm() {
  const p = profile.value;
  form.nickName = p?.nickName ?? '';
  form.sex = p?.sex ?? '';
  form.email = p?.email ?? '';
  form.phonenumber = p?.phonenumber ?? '';
  formRef.value?.clearValidate();
}

async function load() {
  loading.value = true;
  try {
    const res = await apiMyProfile();
    if (res.code !== 200 || !res.data) {
      throw new Error(String(res.msg ?? '加载个人信息失败'));
    }
    profile.value = res.data;
    roleGroup.value = String(res.roleGroup ?? '');
    postGroup.value = String(res.postGroup ?? '');
    resetForm();
  } catch (e) {
    ElMessage.error((e as Error).message || '加载个人信息失败');
  } finally {
    loading.value = false;
  }
}

async function save() {
  const instance = formRef.value;
  if (!instance) return;
  const ok = await instance.validate().catch(() => false);
  if (!ok) return;
  saving.value = true;
  try {
    // 后端只认这 4 个字段，多传无效；手机号/邮箱重复会被后端拒（code 500 + 具体文案）
    const res = await apiUpdateMyProfile({
      nickName: form.nickName,
      email: form.email,
      phonenumber: form.phonenumber,
      sex: form.sex
    });
    if (res.code !== 200) throw new Error(String(res.msg ?? '保存失败'));
    ElMessage.success('个人信息已保存');
    await load();
    // 顶部栏昵称/头像取自 store，不同步会「页面改了名字、右上角还是旧名」
    await userStore.fetchUserInfo().catch(() => undefined);
  } catch (e) {
    ElMessage.error((e as Error).message || '保存失败');
  } finally {
    saving.value = false;
  }
}

/* ---------------- 头像 ---------------- */
function pickFile() {
  fileInput.value?.click();
}

async function onFileChange(event: Event) {
  const el = event.target as HTMLInputElement;
  const file = el.files?.[0];
  el.value = ''; // 允许重复选同一个文件（否则第二次选它不触发 change）
  if (!file) return;
  if (!/^image\/(png|jpeg|webp)$/.test(file.type)) {
    ElMessage.warning('只支持 JPG / PNG / WEBP 格式');
    return;
  }
  if (file.size > 10 * 1024 * 1024) {
    ElMessage.warning('图片不能超过 10MB');
    return;
  }
  uploading.value = true;
  try {
    const res = await apiUploadAvatar(file);
    const imgUrl = String((res as Record<string, unknown>).imgUrl ?? '');
    if (res.code !== 200 || !imgUrl) throw new Error(String(res.msg ?? '头像上传失败'));
    if (profile.value) profile.value.avatar = imgUrl;
    userStore.setAvatar(imgUrl);
    ElMessage.success('头像已更新');
  } catch (e) {
    ElMessage.error((e as Error).message || '头像上传失败');
  } finally {
    uploading.value = false;
  }
}

onMounted(load);
</script>

<template>
  <div class="profile-page">
    <div class="page-head">
      <h1>个人信息</h1>
      <div class="actions">
        <el-button :loading="loading" @click="load">
          <ZkIcon name="refresh-cw" :size="14" style="margin-right: 4px" />刷新
        </el-button>
      </div>
    </div>

    <el-skeleton v-if="loading && !profile" :rows="8" animated />

    <template v-else>
      <!-- ① 身份条：与学生端/教师端的 hero 对齐，一屏内先看出「我是谁、什么角色、哪个部门」 -->
      <section class="hero">
        <div
          class="hero-avatar"
          :class="{ uploading }"
          title="点击更换头像"
          role="button"
          tabindex="0"
          @click="pickFile"
          @keyup.enter="pickFile"
        >
          <img v-if="avatarUrl" :src="avatarUrl" alt="头像" />
          <span v-else class="hero-initial">{{ initial }}</span>
          <span class="hero-mask">
            <ZkIcon name="upload" :size="14" />
            {{ uploading ? '上传中' : '更换' }}
          </span>
          <input
            ref="fileInput"
            type="file"
            accept="image/png,image/jpeg,image/webp"
            hidden
            @change="onFileChange"
          />
        </div>

        <div class="hero-main">
          <div class="hero-name">
            {{ profile?.nickName || '—' }}
            <span class="hero-badge">{{ roleText }}</span>
            <span class="badge" :class="isActive ? 'badge-success' : 'badge-neutral'">{{ statusText }}</span>
          </div>
          <div class="hero-sub">{{ deptName }}<template v-if="postText !== '—'"> · {{ postText }}</template></div>
          <div class="hero-tip">JPG / PNG / WEBP · ≤10MB · 建议使用正方形图片</div>
        </div>

        <div class="hero-side">
          <div class="hero-side-item">
            <span class="k">登录账号</span>
            <span class="v mono">{{ userName }}</span>
          </div>
          <div class="hero-side-item">
            <span class="k">最后登录</span>
            <span class="v">{{ profile?.loginDate || '—' }}</span>
          </div>
        </div>
      </section>

      <div class="grid-two">
        <!-- ② 左：个人资料（只读身份 + 可编辑四项） -->
        <section class="card card-pad">
          <div class="card-title">个人资料</div>
          <div class="small muted" style="margin-top: -6px; margin-bottom: 14px">
            账号与身份信息由学校统一维护；昵称、性别、邮箱、手机号为本人可改项。
          </div>

          <div class="kv-grid">
            <div class="kv"><span class="k">登录账号</span><span class="v mono">{{ userName }}</span></div>
            <div class="kv"><span class="k">用户编号</span><span class="v">{{ userId }}</span></div>
            <div class="kv"><span class="k">所属部门</span><span class="v">{{ deptName }}</span></div>
            <div class="kv"><span class="k">角色</span><span class="v">{{ roleText }}</span></div>
            <div class="kv"><span class="k">岗位</span><span class="v">{{ postText }}</span></div>
            <div class="kv"><span class="k">创建时间</span><span class="v">{{ profile?.createTime || '—' }}</span></div>
          </div>

          <el-divider style="margin: 18px 0 14px" />

          <div class="sec-head">
            <span class="sec-title">可编辑信息</span>
            <span class="small muted">邮箱与手机号同时用于登录验证，修改后立即生效</span>
          </div>

          <el-form ref="formRef" :model="form" :rules="rules" label-width="84px" @submit.prevent>
            <el-form-item label="昵称" prop="nickName">
              <el-input v-model="form.nickName" maxlength="30" show-word-limit placeholder="请输入昵称" />
            </el-form-item>
            <el-form-item label="性别" prop="sex">
              <el-radio-group v-model="form.sex">
                <el-radio value="0">男</el-radio>
                <el-radio value="1">女</el-radio>
                <el-radio value="2">未知</el-radio>
              </el-radio-group>
            </el-form-item>
            <el-form-item label="邮箱" prop="email">
              <el-input v-model="form.email" placeholder="未绑定" />
            </el-form-item>
            <el-form-item label="手机号" prop="phonenumber">
              <el-input v-model="form.phonenumber" maxlength="11" placeholder="未绑定" />
            </el-form-item>
          </el-form>

          <div class="form-actions">
            <el-button :disabled="!dirty || saving" @click="resetForm">撤销更改</el-button>
            <el-button type="primary" :disabled="!dirty" :loading="saving" @click="save">保存</el-button>
          </div>
        </section>

        <!-- ③ 右：账号安全 + 本页口径说明 -->
        <div class="side-col">
          <section class="card card-pad">
            <div class="card-title">账号安全</div>
            <div class="safe-row">
              <div>
                <div class="safe-title">登录密码</div>
                <div class="small muted">最近更新：{{ pwdUpdateDate }}</div>
              </div>
              <el-button @click="pwdVisible = true">
                <ZkIcon name="key-round" :size="14" style="margin-right: 4px" />修改密码
              </el-button>
            </div>
            <div class="safe-row">
              <div>
                <div class="safe-title">账号状态</div>
                <div class="small muted">停用后该账号无法登录管理端，需管理员恢复</div>
              </div>
              <span class="badge" :class="isActive ? 'badge-success' : 'badge-neutral'">{{ statusText }}</span>
            </div>
            <div class="safe-row">
              <div>
                <div class="safe-title">最近登录 IP</div>
                <div class="small muted">异常登录请联系系统管理员核查</div>
              </div>
              <span class="mono small">{{ profile?.loginIp || '—' }}</span>
            </div>
          </section>

          <section class="card card-pad">
            <div class="card-title">关于本页</div>
            <ul class="note-list">
              <li>本页只展示<strong>当前登录人自己</strong>的资料，不涉及对其他账号的操作。</li>
              <li>
                学生端的「登录设备、通知偏好、注销账户」依赖学生端专属接口，管理端后端未提供，
                因此本页不设这三块入口——避免出现点了没有反应的假按钮。
              </li>
              <li>需要改角色、部门、岗位或重置他人密码，请到「账号管理」由管理员操作。</li>
            </ul>
          </section>
        </div>
      </div>
    </template>

    <ChangePasswordDialog v-model="pwdVisible" />
  </div>
</template>

<style scoped>
.profile-page {
  max-width: 1280px;
}

/* ---------- 身份条 ---------- */
.hero {
  display: flex;
  align-items: center;
  gap: 18px;
  padding: 20px 24px;
  border-radius: var(--r-xl, 16px);
  background: linear-gradient(120deg, var(--brand-700, #0f766e), var(--brand-500, #14b8a6) 62%, var(--brand-400, #46d6ca));
  color: #fff;
  box-shadow: var(--sh-2, 0 8px 24px -8px rgba(15, 23, 42, 0.18));
  margin-bottom: 18px;
}
.hero-avatar {
  position: relative;
  width: 64px;
  height: 64px;
  border-radius: 50%;
  border: 2px solid rgba(255, 255, 255, 0.7);
  background: rgba(255, 255, 255, 0.18);
  overflow: hidden;
  flex: none;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
}
.hero-avatar img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.hero-initial {
  font-size: 24px;
  font-weight: 700;
}
.hero-mask {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  font-size: 11px;
  background: rgba(15, 23, 42, 0.55);
  opacity: 0;
  transition: opacity 0.15s;
}
.hero-avatar:hover .hero-mask,
.hero-avatar:focus-visible .hero-mask,
.hero-avatar.uploading .hero-mask {
  opacity: 1;
}
.hero-main {
  min-width: 0;
  flex: 1;
}
.hero-name {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 20px;
  font-weight: 800;
  letter-spacing: 0.5px;
}
.hero-badge {
  font-size: 12px;
  font-weight: 600;
  padding: 2px 9px;
  border-radius: var(--r-full, 999px);
  background: rgba(255, 255, 255, 0.2);
}
.hero-sub {
  margin-top: 6px;
  font-size: 13px;
  opacity: 0.92;
}
.hero-tip {
  margin-top: 6px;
  font-size: 12px;
  opacity: 0.75;
}
.hero-side {
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 12px;
  text-align: right;
  min-width: 180px;
}
.hero-side-item {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
.hero-side-item .k {
  opacity: 0.8;
}
.hero-side-item .v {
  font-weight: 600;
}

/* ---------- 双栏 ---------- */
.grid-two {
  display: grid;
  grid-template-columns: minmax(0, 1.5fr) minmax(0, 1fr);
  gap: 18px;
  align-items: start;
}
@media (max-width: 1100px) {
  .grid-two {
    grid-template-columns: minmax(0, 1fr);
  }
}
.side-col {
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.sec-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 12px;
}
.sec-title {
  font-size: 14px;
  font-weight: 700;
  color: var(--ink-900);
}

/* 与 ProfileDetail 的 kv 网格同一套视觉，别再长成第二种「标签+值」 */
.kv-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(168px, 1fr));
  gap: 8px 20px;
}
.kv {
  display: flex;
  gap: 10px;
  font-size: 13px;
}
.kv .k {
  width: 62px;
  flex: none;
  color: var(--ink-400);
}
.kv .v {
  color: var(--ink-900);
  min-width: 0;
  word-break: break-all;
}

.form-actions {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
  padding-top: 4px;
}

/* ---------- 账号安全 ---------- */
.safe-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 0;
  border-bottom: 1px dashed var(--border);
}
.safe-row:last-child {
  border-bottom: none;
  padding-bottom: 0;
}
.safe-row:first-of-type {
  padding-top: 0;
}
.safe-title {
  font-size: 13px;
  font-weight: 700;
  color: var(--ink-900);
}

/* ---------- 说明 ---------- */
.note-list {
  margin: 0;
  padding-left: 18px;
  font-size: 13px;
  line-height: 1.8;
  color: var(--ink-600);
}
.note-list li + li {
  margin-top: 6px;
}
</style>
