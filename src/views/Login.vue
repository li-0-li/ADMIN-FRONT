<template>
  <div class="auth-wrap">
    <div class="auth-card">
      <!-- 左：品牌视觉 -->
      <div class="auth-hero">
        <div class="cap">
          <span class="cap-icons">
            <el-icon><Notebook /></el-icon>
            <el-icon><Reading /></el-icon>
            <el-icon><ChatDotRound /></el-icon>
          </span>
        </div>
        <div class="hero-foot">
          <h3>智能教学，高效协同</h3>
          <p>覆盖教、学、管、评全场景</p>
        </div>
      </div>

      <!-- 右：登录表单 -->
      <div class="auth-form">
        <h2>欢迎回来</h2>
        <p class="sub">{{ current.hint }}</p>

        <div class="role-tabs">
          <div
            v-for="r in roleMeta"
            :key="r.key"
            class="role-tab"
            :class="{ active: role === r.key }"
            @click="pickRole(r.key)"
          >
            <span class="dot"><el-icon><Check /></el-icon></span>
            <span class="ric"><el-icon><component :is="r.icon" /></el-icon></span>
            <span>{{ r.label }}</span>
            <span class="rdesc">{{ r.desc }}</span>
          </div>
        </div>
        <p class="role-note">
          登录时校验账号身份：与所选卡片不一致将被拒绝并提示，请选择与账号匹配的身份。
        </p>

        <el-form ref="formRef" :model="form" :rules="rules" @submit.prevent>
          <div class="field">
            <label>账号</label>
            <el-input
              v-model="form.username"
              placeholder="工号 / 学号 / 手机号 / 邮箱"
              autocomplete="off"
              @keyup.enter="doLogin"
            />
          </div>
          <div class="field">
            <label>密码</label>
            <el-input
              v-model="form.password"
              type="password"
              show-password
              placeholder="请输入密码"
              autocomplete="off"
              @keyup.enter="doLogin"
            />
          </div>
          <div class="between">
            <span class="muted small">账号由教务处统一创建</span>
            <span class="muted small">忘记密码请联系系统管理员</span>
          </div>

          <el-button
            type="primary"
            class="login-btn"
            :loading="loading"
            :disabled="loading"
            @click="doLogin"
          >
            {{ loading ? '登录中…' : '登 录' }}
          </el-button>
        </el-form>

        <el-alert v-if="notice" type="warning" :closable="false" show-icon :title="notice" class="mt12" />
        <el-alert v-if="errMsg" type="error" :closable="false" show-icon :title="errMsg" class="mt12" />
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, onMounted, reactive, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import { Check, ChatDotRound, Notebook, Reading, Tools, User } from '@element-plus/icons-vue'
import { useUserStore } from '@/store/user'

// ===== 本端身份（各端 .env 的 VITE_APP_END）=====
const END = import.meta.env.VITE_APP_END || 'admin'
const HOME = { admin: '/admin/dashboard', teacher: '/course', student: '/student/courses' }[END] || '/'

// ===== 三个身份与三端地址 =====
const ENDS = {
  admin: { label: '管理员', desc: '后台管理', hint: '以管理员身份登录，进入管理后台', icon: Tools },
  teacher: { label: '老师', desc: '教学工作台', hint: '以教师身份登录，进入教学工作台', icon: User },
  student: { label: '学生', desc: '学习中心', hint: '以学生身份登录，进入学习中心', icon: Reading }
}
// 开发环境走 .env.development 的绝对地址（三端各占一个端口），生产走同域网关子路径
const URLS = {
  admin: import.meta.env.VITE_ADMIN_URL || '/admin/',
  teacher: import.meta.env.VITE_TEACHER_URL || '/teacher/',
  student: import.meta.env.VITE_STUDENT_URL || '/student/'
}
// 目标端是否为 hash 路由（教师端、学生端是，管理端是 history）
const TARGET_HASH = { admin: false, teacher: true, student: true }
// 三个登录接口：同一个后端，签发的 token 三端通用
const LOGIN_API = {
  admin: '/login',
  teacher: '/api/v1/teacher/auth/login',
  student: '/api/v1/auth/login'
}

const route = useRoute()
const router = useRouter()
const userStore = useUserStore()

const formRef = ref(null)
const role = ref(END)
const roleMeta = Object.keys(ENDS).map((k) => ({ key: k, ...ENDS[k] }))
const form = reactive({ username: '', password: '' })
const loading = ref(false)
const errMsg = ref('')
const notice = ref('')
const current = computed(() => ENDS[role.value] || ENDS[END])

const rules = {
  username: [{ required: true, message: '请输入账号', trigger: 'blur' }],
  password: [{ required: true, message: '请输入密码', trigger: 'blur' }]
}

function pickRole(key) {
  role.value = key
  errMsg.value = ''
}

function saveToken(token) {
  userStore.setToken(token)
}

// 按所选身份调用对应端的登录接口（返回结构各不相同，统一取 token）
async function loginByRole(roleKey, username, password) {
  const body = { username, password }
  if (roleKey === 'student') body.rememberMe = true
  const res = await fetch(LOGIN_API[roleKey], {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  })
  const json = await res.json().catch(() => ({}))
  const ok = json.code === 200 || json.code === 0
  const token = json.token || (json.data && (json.data.token || json.data.accessToken)) || ''
  if (!ok || !token) {
    throw new Error(json.msg || json.message || '账号或密码错误')
  }
  return token
}

// 校验账号真实角色：若依 /getInfo，任何端签发的 token 都能读
async function fetchRoles(token) {
  const res = await fetch('/getInfo', { headers: { Authorization: 'Bearer ' + token } })
  const json = await res.json().catch(() => ({}))
  return Array.isArray(json.roles) ? json.roles : []
}

function urlOf(roleKey, token) {
  const base = URLS[roleKey]
  const q = 'token=' + encodeURIComponent(token)
  return TARGET_HASH[roleKey] ? base + '#/login?' + q : base + 'login?' + q
}

async function doLogin() {
  errMsg.value = ''
  if (loading.value) return
  if (!form.username.trim()) { errMsg.value = '请输入账号'; return }
  if (!form.password) { errMsg.value = '请输入密码'; return }
  loading.value = true
  try {
    const token = await loginByRole(role.value, form.username.trim(), form.password)
    const roles = await fetchRoles(token)
    if (roles.length && !roles.includes(role.value)) {
      const label = roles.map((r) => (ENDS[r] ? ENDS[r].label : r)).join(' / ')
      throw new Error('该账号是「' + label + '」身份，与所选卡片不一致，请切换后重新登录')
    }
    if (role.value === END) {
      saveToken(token)
      ElMessage.success('登录成功')
      router.replace(typeof route.query.redirect === 'string' ? route.query.redirect : HOME)
      return
    }
    ElMessage.success('登录成功，正在进入' + ENDS[role.value].label + '端')
    window.location.assign(urlOf(role.value, token))
  } catch (err) {
    errMsg.value = (err && err.message) || '登录失败，请检查账号与密码'
  } finally {
    loading.value = false
  }
}

onMounted(() => {
  try {
    const reason = window.sessionStorage.getItem('zk-login-notice')
    if (reason) {
      notice.value = reason
      window.sessionStorage.removeItem('zk-login-notice')
    }
  } catch (e) {
    // 存储不可用时忽略
  }
  // 接收其它端跳转过来的 token（URL 上带 ?token=），存入本端存储后进首页
  const t = route.query.token
  if (typeof t === 'string' && t) {
    saveToken(t)
    ElMessage.success('登录成功')
    const target = typeof route.query.redirect === 'string' ? route.query.redirect : HOME
    router.replace(target)
  }
})
</script>

<style scoped>
/* 登录页自包含配色：不依赖各端全局 CSS 变量，保证三端视觉完全一致 */
.auth-wrap {
  --bg-subtle: #f4f7f6;
  --border: #e3e8e7;
  --border-strong: #d5dcdb;
  --ink-900: #10201d;
  --ink-700: #2f403d;
  --ink-600: #475855;
  --ink-500: #667674;
  --ink-400: #869593;
  --bg-soft: #f0f4f3;
  --brand-100: #d4f1ec;
  --brand-300: #7fd4c9;
  --brand-400: #4cc3b4;
  --brand-600: #0f8f83;
  --brand-700: #0f766e;
  --primary: #0f766e;
  --primary-softer: #eaf7f5;
  --r-md: 8px;
  --r-lg: 12px;
  --r-xl: 18px;
  --sh-1: 0 1px 3px rgba(15, 118, 110, 0.12);
  --sh-3: 0 14px 36px rgba(16, 32, 29, 0.12);
  min-height: 100vh;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 40px 24px;
  background: var(--bg-subtle);
  box-sizing: border-box;
}
.auth-card {
  width: min(880px, 100%);
  background: #fff;
  border: 1px solid var(--border);
  border-radius: var(--r-xl);
  overflow: hidden;
  display: grid;
  grid-template-columns: 1fr 1fr;
  box-shadow: var(--sh-3);
}
.auth-hero {
  position: relative;
  min-height: 480px;
  background:
    linear-gradient(160deg, rgba(13, 148, 136, 0.85), rgba(15, 118, 110, 0.92)),
    radial-gradient(circle at 30% 30%, rgba(124, 234, 221, 0.2), transparent 60%),
    var(--brand-700);
  color: #fff;
  display: flex;
  flex-direction: column;
  justify-content: flex-end;
  padding: 28px;
  box-sizing: border-box;
}
.auth-hero .cap {
  position: absolute;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -60%);
  opacity: 0.95;
  color: #d8fbf4;
}
.cap-icons {
  display: inline-flex;
  gap: 18px;
  align-items: center;
}
.cap-icons .el-icon { font-size: 34px; }
.cap-icons .el-icon:nth-child(2) { font-size: 40px; }
.auth-hero h3 { font-size: 22px; color: #fff; margin: 0; }
.auth-hero p { color: #d8fbf4; margin: 6px 0 0; font-size: 13px; }

.auth-form {
  padding: 36px;
  display: flex;
  flex-direction: column;
  justify-content: center;
  box-sizing: border-box;
}
.auth-form h2 { font-size: 22px; color: var(--ink-900); margin: 0; }
.auth-form .sub { color: var(--ink-500); margin: 6px 0 16px; font-size: 13px; }

/* ===== 身份卡片 ===== */
.role-tabs {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 10px;
  margin: 2px 0 8px;
}
.role-tab {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 7px;
  padding: 13px 6px 11px;
  border: 1.5px solid var(--border);
  border-radius: var(--r-lg);
  background: #fff;
  cursor: pointer;
  transition: all 0.15s ease;
  color: var(--ink-600);
  font-size: 13px;
  font-weight: 600;
  user-select: none;
}
.role-tab .ric {
  width: 38px;
  height: 38px;
  border-radius: var(--r-md);
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--bg-soft);
  color: var(--ink-500);
  transition: all 0.15s ease;
}
.role-tab .ric .el-icon { font-size: 19px; }
.role-tab:hover { border-color: var(--brand-300); color: var(--brand-700); }
.role-tab.active {
  border-color: var(--primary);
  background: var(--primary-softer);
  color: var(--brand-700);
}
.role-tab.active .ric {
  background: var(--primary);
  color: #fff;
  box-shadow: var(--sh-1);
}
.role-tab .rdesc { font-size: 11px; font-weight: 400; color: var(--ink-400); }
.role-tab.active .rdesc { color: var(--brand-600); }
.role-tab .dot {
  position: absolute;
  top: 8px;
  right: 8px;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: var(--primary);
  color: #fff;
  display: none;
  align-items: center;
  justify-content: center;
  font-size: 11px;
}
.role-tab.active .dot { display: flex; }
.role-note {
  margin: 0 0 16px;
  font-size: 11.5px;
  color: var(--ink-400);
  text-align: center;
}

/* ===== 表单 ===== */
.field { margin-bottom: 16px; }
.field label {
  display: block;
  font-size: 13px;
  font-weight: 600;
  color: var(--ink-700);
  margin-bottom: 6px;
}
.auth-form :deep(.el-input__wrapper) {
  border-radius: var(--r-md);
  box-shadow: 0 0 0 1px var(--border-strong) inset;
  min-height: 40px;
}
.auth-form :deep(.el-input__wrapper.is-focus) {
  box-shadow: 0 0 0 1px var(--brand-400) inset, 0 0 0 3px var(--brand-100);
}
.between {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin: -4px 0 16px;
}
.login-btn {
  width: 100%;
  padding: 12px;
  font-size: 14px;
  font-weight: 600;
  letter-spacing: 2px;
  border-radius: var(--r-md);
  --el-button-bg-color: var(--primary);
  --el-button-border-color: var(--primary);
  --el-button-hover-bg-color: var(--brand-600);
  --el-button-hover-border-color: var(--brand-600);
  --el-button-active-bg-color: var(--brand-700);
  --el-button-active-border-color: var(--brand-700);
}

/* ===== 工具类 ===== */
.small { font-size: 12px; }
.muted { color: var(--ink-500); }
.mt12 { margin-top: 12px; }

@media (max-width: 860px) {
  .auth-card { grid-template-columns: 1fr; }
  .auth-hero { min-height: 160px; }
  .auth-hero .cap { display: none; }
}
</style>
