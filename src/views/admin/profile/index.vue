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
  apiMySessions,
  apiLogoutSession,
  type MyProfile,
  type LoginSession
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
/** 行内编辑：一次只允许改一项，避免多行同时挂输入框把行高撑乱 */
const editing = ref<'' | 'nickName' | 'email' | 'phonenumber'>('');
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

/* ---------------- 右栏「我的权限」 ----------------
 * 右栏此前只有一张「账号安全」（约 240px），而左栏有只读身份 + 4 个表单，
 * 结果右栏下半屏是一大片空卡片 —— 不是布局 bug，是内容不够撑。
 * 这里补一块真实数据：把 /getInfo 下发的权限码按模块聚合成「在哪块有操作权」，
 * 既填满右栏，也让管理员一眼看清自己这个账号能做什么。
 * 权限码形如 `admin:courses:add`，取第二段作为模块；无法映射的原样显示。 */
const PERM_DOMAIN: Record<string, string> = {
  courses: '课程',
  offerings: '教学班',
  certifications: '认证',
  syllabus: '教学大纲',
  progress: '学习进度',
  questions: '题库',
  schedules: '排课',
  periods: '节次',
  capabilities: '授课资格',
  users: '账号',
  profiles: '师生资料',
  basicdata: '基础数据',
  grades: '成绩',
  patrol: '课堂巡查',
  sessions: '课堂',
  analytics: '学情',
  config: '系统配置',
  sensitive: '敏感词',
  roles: '角色',
  permissions: '权限',
  logs: '操作日志',
  monitor: '系统监控'
};
/** 超管 / 权限未下发：都按「全部功能」呈现，避免显示成一片空白 */
const isSuperAdmin = computed(() => {
  const ps = userStore.permissions ?? [];
  return ps.length === 0 || ps.includes('*:*:*');
});
const permDomains = computed(() => {
  const m = new Map<string, number>();
  for (const p of userStore.permissions ?? []) {
    if (!p || p === '*:*:*') continue;
    const seg = p.split(':');
    const mod = seg.length > 1 ? seg[1] : seg[0];
    const label = PERM_DOMAIN[mod] ?? mod;
    m.set(label, (m.get(label) ?? 0) + 1);
  }
  return [...m.entries()]
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count);
});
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

onMounted(() => {
  void load();
  void loadSessions();
});

/* ---------------- 登录设备 ----------------
 * 数据来自 /api/v1/admin/self/sessions（管理端 12-09 新增）。
 * ★ 原注释写「后端没有对应接口所以不画」，新增接口后该结论失效；
 *   别按旧注释继续留白，否则业主会问「学生端有设备管理，管理端为什么没有」。 */
const sessions = ref<LoginSession[]>([]);
const sessionsLoading = ref(false);
const showAllDevices = ref(false);
/** 默认只露 2 台（当前 + 最可能的那台），够用又不把右栏撑太长 */
const visibleSessions = computed(() =>
  showAllDevices.value ? sessions.value : sessions.value.slice(0, 2)
);

async function loadSessions() {
  sessionsLoading.value = true;
  try {
    const list = await apiMySessions();
    sessions.value = Array.isArray(list) ? list : [];
  } catch {
    // request 层已经弹过提示；这里不再重复，保持设备区为空态
    sessions.value = [];
  } finally {
    sessionsLoading.value = false;
  }
}

async function logoutDevice(s: LoginSession) {
  if (s.current) {
    ElMessage.warning('当前设备请用右上角「退出登录」下线');
    return;
  }
  try {
    await apiLogoutSession(s.tokenId);
    ElMessage.success('该设备已下线');
    await loadSessions();
  } catch (e) {
    ElMessage.error((e as Error).message || '下线失败');
  }
}

/** 毫秒时间戳 → yyyy-MM-dd HH:mm（设备列表到分钟就够） */
function fmtTime(ms?: number | null) {
  if (!ms) return '—';
  const d = new Date(Number(ms));
  if (Number.isNaN(d.getTime())) return '—';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** 设备行标题：后端只给浏览器名（Chrome/Edge），补「浏览器」后缀更好读 */
function deviceTitle(s: LoginSession) {
  const b = (s.browser || '').trim();
  // 若依 UA 解析对认不出的 UA 回 "Hacker"/"Unknown"，别把这两个词摆到页面上
  if (!b || b === 'Unknown' || b === 'Hacker') return '未知浏览器';
  return b.endsWith('浏览器') ? b : `${b} 浏览器`;
}

/** 系统名同理：UA 认不出时后端会给 Hacker，直接显示会像被入侵 */
function osText(s: LoginSession) {
  const o = (s.os || '').trim();
  if (!o || o === 'Unknown' || o === 'Hacker') return '未知系统';
  return o;
}

function refreshAll() {
  void load();
  void loadSessions();
}
</script>

<template>
  <div class="profile-page">
    <div class="page-head">
      <div>
        <h1>个人资料</h1>
        <p class="page-sub">资料编辑 / 身份信息 / 账号安全 / 登录设备</p>
      </div>
      <el-button :loading="loading || sessionsLoading" @click="refreshAll">
        <ZkIcon name="refresh-cw" :size="14" style="margin-right: 4px" />刷新
      </el-button>
    </div>

    <el-skeleton v-if="loading && !profile" :rows="8" animated />

    <div v-else class="layout">
      <!-- 左：个人资料 + 身份信息 -->
      <div class="main-col">
        <section class="card">
          <div class="card-head">
            <div>
              <div class="card-title">个人资料</div>
              <div class="card-sub">资料编辑 / 身份信息 / 账号安全 / 登录设备</div>
            </div>
          </div>

          <div class="id-row">
            <div
              class="id-avatar"
              :class="{ uploading }"
              title="点击更换头像"
              role="button"
              tabindex="0"
              @click="pickFile"
              @keyup.enter="pickFile"
            >
              <img v-if="avatarUrl" :src="avatarUrl" alt="头像" />
              <span v-else class="id-initial">{{ initial }}</span>
              <span class="id-mask">
                <ZkIcon name="upload" :size="13" />{{ uploading ? '上传中' : '更换' }}
              </span>
              <input
                ref="fileInput"
                type="file"
                accept="image/png,image/jpeg,image/webp"
                hidden
                @change="onFileChange"
              />
            </div>
            <div class="id-main">
              <div class="id-name">{{ profile?.nickName || '—' }}</div>
              <div class="id-sub">
                <span class="badge badge-brand">{{ roleText }}</span>
                <span>{{ deptName }}</span>
                <template v-if="postText !== '—'">
                  <span class="dot">·</span><span>{{ postText }}</span>
                </template>
              </div>
            </div>
            <el-button type="primary" :disabled="!dirty" :loading="saving" @click="save">保存</el-button>
          </div>

          <el-form ref="formRef" :model="form" :rules="rules" class="kv-list" @submit.prevent>
            <div class="kv-row">
              <span class="k">账号标识</span>
              <span class="v mono">{{ userName }}</span>
            </div>
            <div class="kv-row">
              <span class="k">昵称</span>
              <span class="v">
                <el-input
                  v-if="editing === 'nickName'"
                  v-model="form.nickName"
                  size="small"
                  maxlength="30"
                  placeholder="请输入昵称"
                  @keyup.enter="editing = ''"
                />
                <template v-else>
                  <span class="val">{{ form.nickName || '—' }}</span>
                  <el-button link type="primary" @click="editing = 'nickName'">修改</el-button>
                </template>
              </span>
            </div>
            <div class="kv-row">
              <span class="k">邮箱</span>
              <span class="v">
                <el-input
                  v-if="editing === 'email'"
                  v-model="form.email"
                  size="small"
                  placeholder="未绑定"
                  @keyup.enter="editing = ''"
                />
                <template v-else>
                  <span class="val">{{ form.email || '未绑定' }}</span>
                  <el-button link type="primary" @click="editing = 'email'">
                    {{ form.email ? '修改' : '绑定' }}
                  </el-button>
                </template>
              </span>
            </div>
            <div class="kv-row">
              <span class="k">手机号</span>
              <span class="v">
                <el-input
                  v-if="editing === 'phonenumber'"
                  v-model="form.phonenumber"
                  size="small"
                  maxlength="11"
                  placeholder="未绑定"
                  @keyup.enter="editing = ''"
                />
                <template v-else>
                  <span class="val">{{ form.phonenumber || '未绑定' }}</span>
                  <el-button link type="primary" @click="editing = 'phonenumber'">
                    {{ form.phonenumber ? '换绑' : '绑定' }}
                  </el-button>
                </template>
              </span>
            </div>
            <div class="kv-row">
              <span class="k">性别</span>
              <span class="v">
                <el-radio-group v-model="form.sex" size="small">
                  <el-radio value="0">男</el-radio>
                  <el-radio value="1">女</el-radio>
                  <el-radio value="2">未知</el-radio>
                </el-radio-group>
              </span>
            </div>
            <div class="kv-row">
              <span class="k">账号状态</span>
              <span class="v">
                <span class="badge" :class="isActive ? 'badge-success' : 'badge-neutral'">{{ statusText }}</span>
              </span>
            </div>
          </el-form>

          <div v-if="dirty" class="edit-tip">
            有未保存的修改
            <el-button link type="primary" @click="resetForm">撤销</el-button>
          </div>
        </section>

        <section class="card">
          <div class="card-head">
            <div class="card-title">身份信息</div>
            <span class="badge" :class="isActive ? 'badge-success' : 'badge-neutral'">
              {{ isActive ? '已启用' : '已停用' }}
            </span>
          </div>
          <div class="kv-list">
            <div class="kv-row"><span class="k">姓名</span><span class="v">{{ profile?.nickName || '—' }}</span></div>
            <div class="kv-row"><span class="k">登录账号</span><span class="v mono">{{ userName }}</span></div>
            <div class="kv-row"><span class="k">所属部门</span><span class="v">{{ deptName }}</span></div>
            <div class="kv-row"><span class="k">岗位</span><span class="v">{{ postText }}</span></div>
            <div class="kv-row"><span class="k">角色</span><span class="v">{{ roleText }}</span></div>
            <div class="kv-row"><span class="k">创建时间</span><span class="v">{{ profile?.createTime || '—' }}</span></div>
          </div>
        </section>
      </div>

      <!-- 右：账号安全 + 登录设备 + 我的权限 -->
      <div class="side-col">
        <section class="card">
          <div class="card-head">
            <div class="card-title">账号安全</div>
            <el-button size="small" @click="pwdVisible = true">
              <ZkIcon name="key-round" :size="13" style="margin-right: 4px" />修改密码
            </el-button>
          </div>
          <div class="card-sub">修改密码后需使用新密码重新登录</div>
          <div class="kv-list">
            <div class="kv-row">
              <span class="k">登录密码</span><span class="v">最近更新 {{ pwdUpdateDate }}</span>
            </div>
            <div class="kv-row">
              <span class="k">最近登录 IP</span><span class="v mono">{{ profile?.loginIp || '—' }}</span>
            </div>
            <div class="kv-row">
              <span class="k">最后登录</span><span class="v">{{ profile?.loginDate || '—' }}</span>
            </div>
          </div>
        </section>

        <section class="card">
          <div class="card-head">
            <div class="card-title">登录设备</div>
            <el-button size="small" text :loading="sessionsLoading" @click="loadSessions">刷新</el-button>
          </div>
          <div class="card-sub">发现陌生设备可立即下线，下线后对方需重新登录</div>

          <div v-loading="sessionsLoading" class="dev-list">
            <div v-for="s in visibleSessions" :key="s.tokenId" class="dev-row">
              <span class="dev-ico"><ZkIcon name="monitor" :size="16" /></span>
              <div class="dev-main">
                <div class="dev-name">
                  {{ deviceTitle(s) }}
                  <span v-if="s.current" class="badge badge-success">当前设备</span>
                </div>
                <div class="dev-meta">
                  <span>{{ osText(s) }}</span>
                  <span class="dot">·</span>
                  <span class="mono">{{ s.ipaddr || '—' }}</span>
                  <span class="dot">·</span>
                  <span>{{ fmtTime(s.loginTime) }}</span>
                </div>
              </div>
              <el-button v-if="!s.current" size="small" @click="logoutDevice(s)">下线</el-button>
            </div>
            <div v-if="!sessions.length && !sessionsLoading" class="empty-tip">暂无登录设备记录</div>
          </div>

          <div v-if="sessions.length > 2" class="dev-all" @click="showAllDevices = !showAllDevices">
            {{ showAllDevices ? '收起' : `查看全部 ${sessions.length} 台设备` }}
          </div>
        </section>

        <section class="card">
          <div class="card-head"><div class="card-title">我的权限</div></div>
          <div v-if="isSuperAdmin" class="perm-all">超级管理员 · 拥有系统全部功能权限</div>
          <div v-else class="perm-chips">
            <span v-for="d in permDomains" :key="d.label" class="perm-chip">
              {{ d.label }}<b>{{ d.count }}</b>
            </span>
          </div>
        </section>
      </div>
    </div>

    <ChangePasswordDialog v-model="pwdVisible" />
  </div>
</template>

<style scoped>
/* 个人信息页（管理端） —— 版式对标学生端 /student/profile：
   左主区「个人资料 + 身份信息」，右栏「账号安全 + 登录设备 + 我的权限」。
   行式 key-value（标签左、值右对齐 + 细分隔线），不用 el-descriptions —— 那套默认
   给标签加底色，和截图的白底细线差得远。 */
.profile-page {
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.page-head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 12px;
}
.page-head h1 {
  margin: 0;
  font-size: 20px;
  font-weight: 700;
  color: var(--ink-900, #111827);
}
.page-sub {
  margin: 4px 0 0;
  font-size: 12.5px;
  color: var(--ink-400, #9aa3b2);
}
.layout {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 380px;
  gap: 16px;
  align-items: start;
}
@media (max-width: 1280px) {
  .layout {
    grid-template-columns: 1fr;
  }
}
.main-col,
.side-col {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
}
.card {
  background: #fff;
  border: 1px solid var(--line-100, #eef0f4);
  border-radius: 14px;
  padding: 18px 20px;
  box-shadow: 0 1px 2px rgba(16, 24, 40, 0.04);
}
.card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.card-title {
  font-size: 15.5px;
  font-weight: 700;
  color: var(--ink-900, #111827);
}
.card-sub {
  margin-top: 4px;
  font-size: 12.5px;
  color: var(--ink-400, #9aa3b2);
  line-height: 1.6;
}

/* ---------- 头像 + 姓名条 ---------- */
.id-row {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 16px 0 4px;
}
.id-avatar {
  position: relative;
  width: 56px;
  height: 56px;
  border-radius: 50%;
  overflow: hidden;
  flex: none;
  background: var(--brand-50, #eef2ff);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
}
.id-avatar img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.id-initial {
  font-size: 22px;
  font-weight: 700;
  color: var(--brand-600, #4f46e5);
}
.id-mask {
  position: absolute;
  inset: auto 0 0 0;
  background: rgba(17, 24, 39, 0.62);
  color: #fff;
  font-size: 10.5px;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 3px;
  padding: 3px 0;
  opacity: 0;
  transition: opacity 0.15s;
}
.id-avatar:hover .id-mask {
  opacity: 1;
}
.id-main {
  flex: 1;
  min-width: 0;
}
.id-name {
  font-size: 16px;
  font-weight: 700;
  color: var(--ink-900, #111827);
}
.id-sub {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  margin-top: 5px;
  font-size: 12.5px;
  color: var(--ink-500, #6b7280);
}
.dot {
  color: var(--ink-300, #cbd5e1);
}
.badge-brand {
  background: #eef2ff;
  color: #4f46e5;
}

/* ---------- 行式 key-value ---------- */
.kv-list {
  display: flex;
  flex-direction: column;
  margin-top: 6px;
}
.kv-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  min-height: 46px;
  padding: 6px 0;
  border-top: 1px solid var(--line-100, #f1f3f7);
}
.kv-row:first-child {
  border-top: 0;
}
.kv-row .k {
  flex: none;
  font-size: 13px;
  color: var(--ink-400, #8b93a3);
}
.kv-row .v {
  display: flex;
  align-items: center;
  gap: 8px;
  justify-content: flex-end;
  min-width: 0;
  font-size: 13px;
  color: var(--ink-900, #1f2937);
  text-align: right;
}
.kv-row .v .val {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.kv-row .v :deep(.el-input) {
  width: 210px;
}
.edit-tip {
  display: flex;
  align-items: center;
  gap: 6px;
  justify-content: flex-end;
  margin-top: 8px;
  font-size: 12.5px;
  color: #b45309;
}

/* ---------- 登录设备 ---------- */
.dev-list {
  display: flex;
  flex-direction: column;
  margin-top: 4px;
}
.dev-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 0;
  border-top: 1px solid var(--line-100, #f1f3f7);
}
.dev-row:first-child {
  border-top: 0;
}
.dev-ico {
  width: 28px;
  height: 28px;
  border-radius: 8px;
  background: #f4f6fa;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--ink-500, #6b7280);
  flex: none;
}
.dev-main {
  flex: 1;
  min-width: 0;
}
.dev-name {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  font-weight: 600;
  color: var(--ink-800, #262c3a);
}
.dev-meta {
  display: flex;
  align-items: center;
  gap: 5px;
  margin-top: 3px;
  font-size: 11.5px;
  color: var(--ink-400, #9aa3b2);
  flex-wrap: wrap;
}
.dev-all {
  margin-top: 8px;
  padding: 6px 0;
  text-align: center;
  font-size: 12.5px;
  color: var(--brand-600, #4f46e5);
  cursor: pointer;
}
.dev-all:hover {
  text-decoration: underline;
}
.empty-tip {
  padding: 14px 0;
  font-size: 12.5px;
  color: var(--ink-400, #9aa3b2);
}

/* ---------- 我的权限 ---------- */
.perm-all {
  margin-top: 10px;
  padding: 10px 12px;
  border-radius: 10px;
  background: #eef2ff;
  color: #4f46e5;
  font-size: 12.5px;
}
.perm-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 10px;
}
.perm-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 9px;
  border-radius: 999px;
  background: #f4f6fa;
  font-size: 12px;
  color: var(--ink-600, #4b5563);
}
.perm-chip b {
  color: var(--brand-600, #4f46e5);
  font-weight: 700;
}
</style>
