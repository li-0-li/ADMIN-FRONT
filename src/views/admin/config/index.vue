<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref, watch } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { onBeforeRouteLeave } from 'vue-router';
import ZkIcon from '@/components/ZkIcon.vue';
import {
  listConfigs,
  listWords,
  saveWord,
  updateConfigs,
  type ConfigItem,
  type SensitiveWordVo
} from '@/api/admin/config';
import { useUserStore } from '@/store/user';

/**
 * 按钮级权限（与后端注解一一对应，2026-11-13 逐条从 controller 抄过来）：
 *   AdminSystemConfigController → admin:configs:edit / admin:sensitive:add
 * 后端 `@ss.hasPermi` 已 113 端点全覆盖，所以这里只解决「看得见点不动」的 UX：
 * 没有权限就不渲染按钮，而不是点下去弹 403。超管（*:*:*）恒为 true，行为零变化。
 */
const userStore = useUserStore();
const canEditConfigs = computed(() => userStore.hasPermi('admin:configs:edit'));
const canEditWords = computed(() => userStore.hasPermi('admin:sensitive:add'));

/**
 * 系统配置页（/admin/config）：
 * ① 业务配置（biz_config，valueType 驱动控件形态）——批量保存只发 dirty 键；
 * ② 敏感词库 CRUD（POST 三合一：新增/更新/删除 delete:true）。
 *
 * ★ 2026-12-11 业主口径：
 *   · 「教学周设置」整块迁到「基础数据 → 学期 → 编辑」；
 *   · 「AI 能力配置」「调用配额」两组从本页删掉（`ai` / `quota`）；
 *   · 「三重认证参数」不要（`cert` 组整组隐藏）；
 *   · 复核后端消费链路后**缩页**：只保留 2 个真正被后端读取的键
 *     （security.password.min_length / security.login.max_fail），
 *     其余「后端未接入」的键隐藏（见 HIDDEN_KEYS），等后端接上再放出来。
 *   敏感词库照旧保留——它是聊天/作业过滤词表唯一的维护入口。
 *
 * 2026-12-11 缩页后改为单列布局：去掉左侧分组导航与双列网格，配置项按自适应磁贴排布
 * （页面只剩 1 组业务配置 + 敏感词库，导航已无意义）。
 *
 * 11-03 参考业界设置页惯例（搜索/未保存守卫）增强：
 * - 配置搜索（跨 configKey/remark 过滤）
 * - json 键即时校验徽标（旧版只在保存时报错，编辑时不知道错没错）
 * - editable=0 的键显示「锁定」标（不可操作项必须说明原因，不能只灰掉）
 * - 未保存更改离开守卫（路由离开 ElMessageBox 确认 + beforeunload）
 * - 敏感词关键词搜索接后端（后端 query 本来就收 keyword，旧页只有前端分类过滤）
 */

/* ---------------- 配置加载与编辑 ---------------- */
const loading = ref(false);
const loadError = ref('');
const items = ref<ConfigItem[]>([]);

/** 编辑副本：configKey → 当前输入值（初始=后端值） */
const drafts = reactive<Record<string, string>>({});
const dirtyKeys = computed(() =>
  Object.keys(drafts).filter(k =>
    items.value.some(i => i.configKey === k && String(drafts[k] ?? '').trim() !== String(i.configValue ?? '').trim())
  )
);
const dirtyCount = computed(() => dirtyKeys.value.length);
const saving = ref(false);

const GROUP_TITLES: Record<string, string> = {
  cert: '认证参数（三重认证）',
  class: '课堂参数',
  security: '安全策略',
  system: '系统杂项',
  /** ★ 2026-11-13 巡检发现：后端 `biz_config` 里有 `teaching` 组（2 项），前端没登记
   *  ⇒ 侧栏与卡片标题直接显示英文 `teaching`。登记上标题做兜底，即使被下面的
   *  `HIDDEN_GROUPS` 隐藏，搜索命中等路径也不会再露出英文键名。 */
  teaching: '教学周设置'
};

/**
 * 不在下方键值列表里渲染的组。
 *
 * `teaching`（`teaching.week.from` / `teaching.week.count`）：**2026-12-11 起**这套教学周
 * 由「基础数据 → 学期 → 编辑」里的「教学周设置」统一维护（走 `PUT /admin/config/teaching-week`
 * 这条带语义校验的接口）。本页下方是**原始键值编辑**，直接改这两个键会绕过那道校验 ——
 * 同一份数据两个入口、其中一个还能绕过校验，所以这里继续隐藏，避免重复与脏写。
 *
 * `ai` / `quota`：2026-12-11 业主口径「AI 能力配置和调用配额删掉」——两组整块从本页移除。
 * 键本身仍在 biz_config（教师端 AiQuotaService 读取 ai.enabled / ai.daily_quota_per_user /
 * ai.course_daily_quota），这里只是不再提供管理入口；要真正清掉数据需另行派单后端处理。
 *
 * `cert`：2026-12-11 业主口径「三重认证参数不要」——整组从本页移除（含 cert.elements 与
 * 视频/文档阈值）。键仍在 biz_config（教师端认证要素抽取仍读 cert.elements），只是不再提供入口。
 */
const HIDDEN_GROUPS = new Set(['teaching', 'ai', 'quota', 'cert']);

/**
 * 页面上不渲染的配置键。
 *
 * 判据（2026-12-11 按最新 12-11 后端包复核）：这些键在部署包全部 class/xml/yml 中 0 引用，
 * 改了不影响任何行为；留在页面上只会让管理员误以为能调。真正被后端消费、因此保留的只有：
 *   security.password.min_length  学生端密码最小长度（student-mp UserServiceImpl）
 *   security.login.max_fail       学生端登录失败锁定阈值（student-mp StuLoginService）
 * 后端把入口窗口/模板锁定等改成读 biz_config 后，从本集合删掉对应键即可让页面重新出现。
 */
const HIDDEN_KEYS = new Set([
  // 课堂时间窗口 / 迟到缺勤：SessionWindow、LessonTemplateServiceImpl 仍硬编码 30/10
  'class.template_lock_before_min',
  'class.entry_window_open_min',
  'class.entry_window_close_min',
  'class.late_tolerance_min',
  'class.late_absent_min',
  // 安全策略：登录锁定时长源码硬编码 30；有效期 / 绑定模式未读取
  'security.login.lock_minutes',
  'security.password.expire_days',
  'security.school_bind_mode',
  // 查重 / 系统杂项：Java 包内未读取（TLS 可能属部署层）
  'plagiarism.enabled',
  'plagiarism.threshold',
  'system.default_school_id',
  'system.tls.enabled'
]);

const groupOrder = ['cert', 'class', 'security', 'system'];
const groups = computed(() => {
  const map = new Map<string, ConfigItem[]>();
  items.value.forEach(i => {
    const g = i.configGroup || 'other';
    /* 已隐藏的组不再进键值列表（见 HIDDEN_GROUPS 注释） */
    if (HIDDEN_GROUPS.has(g)) return;
    /* 后端未接入的键不再进键值列表（见 HIDDEN_KEYS 注释） */
    if (HIDDEN_KEYS.has(i.configKey)) return;
    if (!map.has(g)) map.set(g, []);
    map.get(g)!.push(i);
  });
  return [...map.entries()]
    .sort((a, b) => {
      const ia = groupOrder.indexOf(a[0]), ib = groupOrder.indexOf(b[0]);
      return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
    });
});

/* ---------------- 配置搜索（跨 configKey / remark） ---------------- */
const configSearch = ref('');
const filteredGroups = computed(() => {
  const q = configSearch.value.trim().toLowerCase();
  if (!q) return groups.value;
  return groups.value
    .map(([g, list]) => [g, list.filter(i => (i.configKey ?? '').toLowerCase().includes(q) || (i.remark ?? '').toLowerCase().includes(q))] as [string, ConfigItem[]])
    .filter(([, list]) => list.length > 0);
});

/* ---------------- json 键即时校验（编辑时就该知道对不对，而不是保存才报） ---------------- */
function jsonInvalid(item: ConfigItem): boolean {
  if (item.valueType !== 'json') return false;
  const v = String(drafts[item.configKey] ?? '').trim();
  if (!v) return false;
  try {
    JSON.parse(v);
    return false;
  } catch {
    return true;
  }
}

async function fetchConfigs() {
  loading.value = true;
  loadError.value = '';
  try {
    const r = await listConfigs();
    items.value = r?.items ?? [];
    Object.keys(drafts).forEach(k => delete drafts[k]);
    items.value.forEach(i => { drafts[i.configKey] = i.configValue; });
  } catch {
    loadError.value = '配置读取失败，请刷新重试';
  } finally {
    loading.value = false;
  }
}

/** json 键保存前做可解析校验：坏 JSON 写进去会让读端解析炸 */
function validateValue(item: ConfigItem, v: string): string | null {
  if (item.valueType === 'json' && v.trim()) {
    try {
      JSON.parse(v);
    } catch {
      return `${item.configKey} 不是合法 JSON，请修正后再保存`;
    }
  }
  return null;
}

async function saveAll() {
  if (!dirtyCount.value) return;
  const patch: Record<string, string> = {};
  for (const k of dirtyKeys.value) {
    const item = items.value.find(i => i.configKey === k)!;
    const err = validateValue(item, drafts[k]);
    if (err) {
      ElMessage.warning(err);
      return;
    }
    patch[k] = drafts[k];
  }
  saving.value = true;
  try {
    await updateConfigs(patch);
    ElMessage.success(`已保存 ${Object.keys(patch).length} 项配置（写入操作日志）`);
    fetchConfigs();
  } finally {
    saving.value = false;
  }
}

function discardAll() {
  items.value.forEach(i => { drafts[i.configKey] = i.configValue; });
  ElMessage.info('已放弃未保存的修改');
}

/* ---------------- 敏感词库 ---------------- */
const wordsLoading = ref(false);
/**
 * 全量词表 + 客户端过滤/分页。
 * 原实现是服务端分页（10 条/页）+ 分类只在当前页过滤 ⇒ 筛「涉政」只看到当前页里的命中，
 * 其余页的涉政词被静默漏掉（分类筛选越用越错的陷阱）。词库量级小（当前 4 条，增长也是百级），
 * 一次拉全（pageSize=500）在客户端做分类过滤 + 分页，口径永远全库正确。
 */
const allWords = ref<SensitiveWordVo[]>([]);
const wordPage = ref(1);
const wordPageSize = ref(10);
const wordKeyword = ref('');
/** 后端查询只收 keyword/status；category 是前端过滤 */
const categoryFilter = ref('');
const CATEGORY_TEXT: Record<string, string> = { politics: '涉政', abuse: '辱骂', ad: '广告', custom: '自定义' };
const LEVEL_TEXT: Record<string, string> = { high: '高', mid: '中', low: '低' };
const HANDLE_TEXT: Record<string, string> = { block: '拦截', replace: '替换', audit: '人工审核' };

const filteredWords = computed(() => (categoryFilter.value ? allWords.value.filter(w => w.category === categoryFilter.value) : allWords.value));
const wordTotal = computed(() => filteredWords.value.length);
const pagedWords = computed(() => filteredWords.value.slice((wordPage.value - 1) * wordPageSize.value, wordPage.value * wordPageSize.value));

async function fetchWords() {
  wordsLoading.value = true;
  try {
    const r = await listWords({ page: 1, pageSize: 500, keyword: wordKeyword.value });
    allWords.value = r?.list ?? [];
    // 防患：词库真长到超单页上限时明说，不静默截断
    if ((r?.total ?? 0) > 500) ElMessage.warning('敏感词超过 500 条，列表仅显示前 500 条，请联系后端调整');
    // 当前页越界（删除/过滤后变短）时收敛到最后一页
    const maxPage = Math.max(1, Math.ceil(wordTotal.value / wordPageSize.value));
    if (wordPage.value > maxPage) wordPage.value = maxPage;
  } finally {
    wordsLoading.value = false;
  }
}

const wordFormVisible = ref(false);
const wordFormMode = ref<'create' | 'edit'>('create');
const wordSaving = ref(false);
const wordForm = reactive({ wordId: '', word: '', category: 'custom', wordLevel: 'mid', handleAction: 'replace', replaceWord: '***', status: 1 });

function openWordCreate() {
  wordFormMode.value = 'create';
  Object.assign(wordForm, { wordId: '', word: '', category: 'custom', wordLevel: 'mid', handleAction: 'replace', replaceWord: '***', status: 1 });
  wordFormVisible.value = true;
}
function openWordEdit(row: SensitiveWordVo) {
  wordFormMode.value = 'edit';
  Object.assign(wordForm, {
    wordId: row.wordId,
    word: row.word,
    category: row.category,
    wordLevel: row.wordLevel,
    handleAction: row.handleAction,
    replaceWord: row.replaceWord || '***',
    status: row.status
  });
  wordFormVisible.value = true;
}

async function submitWord() {
  if (!wordForm.word.trim()) {
    ElMessage.warning('命中词不能为空');
    return;
  }
  if (wordForm.handleAction === 'replace' && !wordForm.replaceWord.trim()) {
    ElMessage.warning('处置为「替换」时替换文本不能为空');
    return;
  }
  wordSaving.value = true;
  try {
    await saveWord({
      wordId: wordFormMode.value === 'edit' ? wordForm.wordId : undefined,
      word: wordForm.word.trim(),
      category: wordForm.category,
      wordLevel: wordForm.wordLevel,
      handleAction: wordForm.handleAction,
      replaceWord: wordForm.replaceWord,
      status: wordForm.status
    });
    ElMessage.success(wordFormMode.value === 'create' ? '已新增敏感词' : '已保存');
    wordFormVisible.value = false;
    fetchWords();
  } finally {
    wordSaving.value = false;
  }
}

async function toggleWordStatus(row: SensitiveWordVo) {
  const next = row.status === 1 ? 0 : 1;
  await saveWord({ ...row, status: next });
  ElMessage.success(next === 1 ? '已启用' : '已停用');
  fetchWords();
}

async function removeWord(row: SensitiveWordVo) {
  await ElMessageBox.confirm(`确定要删除敏感词「${row.word}」吗？删除后立即生效。`, '删除', { type: 'warning', confirmButtonText: '删除' });
  await saveWord({ wordId: row.wordId, word: row.word, category: row.category, wordLevel: row.wordLevel, handleAction: row.handleAction, delete: true });
  ElMessage.success('已删除');
  fetchWords();
}

/* ---------------- 敏感词关键词搜索（后端 query 本就收 keyword，350ms 防抖） ---------------- */
const wordSearchInput = ref('');
let wordSearchTimer: number | undefined;
watch(wordSearchInput, v => {
  if (wordSearchTimer !== undefined) window.clearTimeout(wordSearchTimer);
  wordSearchTimer = window.setTimeout(() => {
    wordKeyword.value = v.trim();
    wordPage.value = 1;
    fetchWords();
  }, 350);
});

/* ---------------- 未保存更改离开守卫 ----------------
 * 业界设置页标配（FormDirtyIndicator / NavigationGuard 模式）：
 * 路由离开用 ElMessageBox 确认（可取消），浏览器刷新/关页用 beforeunload 原生拦截。 */
onBeforeRouteLeave(async () => {
  if (!dirtyCount.value) return true;
  try {
    await ElMessageBox.confirm(
      `有 ${dirtyCount.value} 项配置改动未保存，离开将丢失这些改动。`,
      '未保存的更改',
      { type: 'warning', confirmButtonText: '放弃更改并离开', cancelButtonText: '留在本页' }
    );
    return true;
  } catch {
    return false;
  }
});
function onBeforeUnload(e: BeforeUnloadEvent) {
  if (dirtyCount.value) {
    e.preventDefault();
    e.returnValue = '';
  }
}

onMounted(() => {
  fetchConfigs();
  fetchWords();
  window.addEventListener('beforeunload', onBeforeUnload);
});
onUnmounted(() => {
  window.removeEventListener('beforeunload', onBeforeUnload);
  if (wordSearchTimer !== undefined) window.clearTimeout(wordSearchTimer);
});
</script>

<template>
  <div class="page-head">
    <h1>系统配置</h1>
    <div class="actions">
      <el-button v-if="canEditConfigs" :disabled="!dirtyCount" @click="discardAll">放弃更改</el-button>
      <el-button v-if="canEditConfigs" type="primary" :loading="saving" :disabled="!dirtyCount" @click="saveAll">
        <ZkIcon name="save" :size="15" style="margin-right: 4px" />保存全部配置{{ dirtyCount ? `（${dirtyCount} 项改动）` : '' }}
      </el-button>
    </div>
  </div>

  <div v-if="loadError" class="ids-warn">{{ loadError }}</div>

  <!-- 工具条：配置搜索（页面只剩 1 组配置，搜索降为辅助入口） -->
  <div class="cfg-toolbar">
    <el-input v-model="configSearch" clearable placeholder="搜索配置键或说明" style="width: 260px" />
  </div>

  <div v-loading="loading" class="cfg-main">
    <!-- 业务配置（只渲染后端实际生效的组/键） -->
    <div v-for="[g, list] in filteredGroups" :key="g" class="card card-pad cfg-section">
      <div class="card-title">
        {{ GROUP_TITLES[g] ?? g }}
        <span class="small muted cfg-count">{{ list.length }} 项</span>
      </div>
      <div class="cfg-rows">
        <div v-for="i in list" :key="i.configKey" class="cfg-row">
          <div class="cfg-info">
            <div class="cfg-key">
              {{ i.remark || i.configKey }}
              <!-- 锁定项必须说明原因，不能只灰掉：title + 徽标双重提示 -->
              <span v-if="i.editable === 0" class="badge badge-neutral" title="系统锁定项：由部署配置统一管理，页面只读">锁定</span>
              <!-- json 即时校验：编辑时就显示合法/非法，不用等保存报错 -->
              <span v-if="jsonInvalid(i)" class="badge badge-error" title="当前内容不是合法 JSON">非法 JSON</span>
            </div>
            <div class="small muted cfg-meta">{{ i.configKey }}<span v-if="i.updateTime"> · 更新于 {{ i.updateTime }}</span></div>
          </div>
          <div class="cfg-value">
            <el-switch
              v-if="i.valueType === 'boolean'"
              v-model="drafts[i.configKey]"
              active-value="true"
              inactive-value="false"
              :disabled="i.editable === 0 || !canEditConfigs"
            />
            <el-input-number
              v-else-if="i.valueType === 'number'"
              :model-value="(drafts[i.configKey] as unknown as number)"
              :controls="false"
              style="width: 120px"
              :disabled="i.editable === 0 || !canEditConfigs"
              @update:model-value="(v: number | null) => (drafts[i.configKey] = v === null || v === undefined ? '' : String(v))"
            />
            <el-input
              v-else-if="i.valueType === 'json'"
              v-model="drafts[i.configKey]"
              type="textarea"
              :rows="3"
              style="width: 300px"
              :disabled="i.editable === 0 || !canEditConfigs"
            />
            <el-input v-else v-model="drafts[i.configKey]" style="width: 200px" :disabled="i.editable === 0 || !canEditConfigs" />
          </div>
        </div>
      </div>
    </div>

    <!-- 敏感词库（C-9/C-10） -->
    <div class="card card-pad cfg-words">
      <div class="between">
        <div class="card-title">敏感词库<span class="small muted" style="margin-left: 8px; font-weight: 400">作用于聊天 / 作业文本</span></div>
        <div class="toolbar-right">
          <el-input v-model="wordSearchInput" clearable placeholder="搜索命中词…" style="width: 150px" size="small" />
          <el-select v-model="categoryFilter" style="width: 120px" @change="wordPage = 1">
            <el-option label="全部分类" value="" />
            <el-option v-for="(t, k) in CATEGORY_TEXT" :key="k" :label="t" :value="k" />
          </el-select>
          <el-button v-if="canEditWords" type="primary" plain size="small" @click="openWordCreate">
            <ZkIcon name="plus" :size="14" style="margin-right: 4px" />新增敏感词
          </el-button>
        </div>
      </div>
      <el-table v-loading="wordsLoading" :data="pagedWords" style="width: 100%">
        <el-table-column type="index" label="#" width="52" align="center" />
        <el-table-column prop="word" label="命中词" min-width="120" />
        <el-table-column label="分类" width="90">
          <template #default="{ row }"><span class="badge badge-info">{{ CATEGORY_TEXT[row.category] ?? row.category }}</span></template>
        </el-table-column>
        <el-table-column label="级别" width="80">
          <template #default="{ row }">
            <span class="badge" :class="row.wordLevel === 'high' ? 'badge-error' : row.wordLevel === 'mid' ? 'badge-warning' : 'badge-neutral'">{{ LEVEL_TEXT[row.wordLevel] ?? row.wordLevel }}</span>
          </template>
        </el-table-column>
        <el-table-column label="处置" width="90">
          <template #default="{ row }">{{ HANDLE_TEXT[row.handleAction] ?? row.handleAction }}</template>
        </el-table-column>
        <el-table-column prop="replaceWord" label="替换文本" width="100" />
        <el-table-column label="状态" width="90">
          <template #default="{ row }">
            <span class="badge" :class="row.status === 1 ? 'badge-success' : 'badge-neutral'">{{ row.status === 1 ? '启用' : '停用' }}</span>
          </template>
        </el-table-column>
        <el-table-column v-if="canEditWords" label="操作" width="200" align="right" fixed="right">
          <template #default="{ row }">
            <el-button text size="small" @click="openWordEdit(row)">编辑</el-button>
            <el-button text size="small" @click="toggleWordStatus(row)">{{ row.status === 1 ? '停用' : '启用' }}</el-button>
            <el-button text size="small" style="color: var(--error)" @click="removeWord(row)">删除</el-button>
          </template>
        </el-table-column>
        <template #empty><div class="muted small" style="padding: 18px 0">暂无敏感词</div></template>
      </el-table>
      <div class="between" style="padding: 12px 0 0">
        <span class="small muted">共 {{ wordTotal }} 条<template v-if="categoryFilter"> · 按分类全库过滤</template></span>
        <el-pagination
          v-model:current-page="wordPage"
          v-model:page-size="wordPageSize"
          :total="wordTotal"
          :page-sizes="[10, 20, 50]"
          layout="prev, pager, next, sizes"
          @size-change="wordPage = 1"
        />
      </div>
    </div>
  </div>

  <el-dialog draggable v-model="wordFormVisible" :title="wordFormMode === 'create' ? '新增敏感词' : '编辑敏感词'" width="460px">
    <el-form label-width="88px" label-position="left">
      <el-form-item label="命中词" required>
        <el-input v-model="wordForm.word" placeholder="将被检测的文本片段" />
      </el-form-item>
      <el-form-item label="分类">
        <el-select v-model="wordForm.category" style="width: 100%">
          <el-option v-for="(t, k) in CATEGORY_TEXT" :key="k" :label="t" :value="k" />
        </el-select>
      </el-form-item>
      <el-form-item label="级别">
        <el-select v-model="wordForm.wordLevel" style="width: 100%">
          <el-option v-for="(t, k) in LEVEL_TEXT" :key="k" :label="t" :value="k" />
        </el-select>
      </el-form-item>
      <el-form-item label="处置">
        <el-select v-model="wordForm.handleAction" style="width: 100%">
          <el-option v-for="(t, k) in HANDLE_TEXT" :key="k" :label="t" :value="k" />
        </el-select>
      </el-form-item>
      <el-form-item v-if="wordForm.handleAction === 'replace'" label="替换文本" required>
        <el-input v-model="wordForm.replaceWord" />
      </el-form-item>
      <el-form-item label="状态">
        <el-switch v-model="wordForm.status" :active-value="1" :inactive-value="0" active-text="启用" inactive-text="停用" />
      </el-form-item>
    </el-form>
    <template #footer>
      <el-button @click="wordFormVisible = false">取消</el-button>
      <el-button type="primary" :loading="wordSaving" @click="submitWord">保存</el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
/* 编号 68 同款：EP 分页器「当前页」两层规则叠加 = brand-600 字压 brand-600 底（1.0 隐形）。
   本页同样覆盖为 --brand-700 底 + 白字（5.48:1 AA）。全局修属共享样式批次，另行派单。 */
:deep(.el-pagination .el-pager li.is-active) {
  background-color: var(--brand-700);
  color: #fff;
}

/* 旧包/读取失败警示条（与基础数据页同款视觉） */
.ids-warn {
  border: 1px solid var(--warning);
  background: var(--warning-soft);
  color: var(--warning-strong);
  border-radius: var(--r-lg);
  padding: 10px 16px;
  font-size: 13px;
  margin-bottom: 16px;
}

/* ---------------- 配置区（单列布局） ----------------
   2026-12-11 缩页后只剩 1 组业务配置 + 敏感词库，左侧分组导航与双列网格已无意义，
   改为单列堆叠；配置项用自适应磁贴，宽屏两列、窄屏一列。 */
.cfg-main {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
}
.cfg-rows {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(300px, 1fr));
  gap: 12px;
}
.cfg-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  padding: 12px 14px;
  border: 1px solid var(--border);
  border-radius: var(--r-lg);
  background: var(--bg-surface, #fff);
  flex-wrap: wrap;
}
/* 控件写死宽度（120 / 200 / 300px）时收在磁贴内，窄屏不撑破卡片 */
.cfg-value :deep(.el-input),
.cfg-value :deep(.el-input-number),
.cfg-value :deep(.el-textarea),
.cfg-value :deep(.el-switch) {
  max-width: 100%;
}
.cfg-info {
  min-width: 0;
}
.cfg-key {
  font-size: 13px;
  font-weight: 600;
  color: var(--ink-900);
  display: flex;
  align-items: center;
  gap: 6px;
}
.cfg-meta {
  margin-top: 2px;
  font-size: 12px;
}
.cfg-value {
  flex: none;
  text-align: right;
}
.cfg-count {
  margin-left: 8px;
  font-weight: 400;
}

/* 敏感词库：表格 min-content（列宽合计 ~822px）在 1024 视口会撑宽页面 ⇒
   overflow hidden 后由 el-table 自身滚动条接管 */
.cfg-words {
  min-width: 0;
  overflow: hidden;
}
.cfg-words .between {
  flex-wrap: wrap;
  gap: 10px;
}
.toolbar-right {
  display: flex;
  align-items: center;
  gap: 10px;
}

/* 工具条：配置搜索 */
.cfg-toolbar {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 16px;
  flex-wrap: wrap;
}
</style>
