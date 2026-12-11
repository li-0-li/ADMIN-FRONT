<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import ZkIcon from '@/components/ZkIcon.vue';
import {
  createClazz,
  createClassroom,
  createDept,
  createMajor,
  createSchool,
  createTerm,
  deleteClazz,
  deleteClassroom,
  deleteDept,
  deleteMajor,
  deleteSchool,
  deleteTerm,
  listClasses,
  listClassrooms,
  listMajors,
  listSchools,
  listTerms,
  updateClazz,
  updateClassroom,
  updateDept,
  updateMajor,
  updateSchool,
  updateTerm
} from '@/api/admin/basicdata';
import { listDeptTree, listUsers, type DeptNodeVo } from '@/api/admin/users';
import {
  getTeachingWeek,
  probeTeachingWeek,
  saveTeachingWeek,
  type TeachingWeekProbe
} from '@/api/admin/config';
import { DEFAULT_DEPT_ID, pickCollegeDepts, schoolRootId } from '@/api/admin/deptScope';
import type { BasicDataQuery } from '@/types/admin';
import { useUserStore } from '@/store/user';

/* ---------------- tab 定义（与原型 admin-basicdata.html 的 8 个 pill 一致） ---------------- */
type TabKey = 'school' | 'dept' | 'major' | 'teacher' | 'clazz' | 'student' | 'term' | 'room';

const TABS: { key: TabKey; label: string }[] = [
  { key: 'school', label: '学校' },
  { key: 'dept', label: '院系' },
  { key: 'major', label: '专业' },
  { key: 'teacher', label: '教师' },
  { key: 'clazz', label: '班级' },
  { key: 'student', label: '学生' },
  { key: 'term', label: '学期' },
  { key: 'room', label: '教室' }
];

/**
 * 只读 tab 提示位（B1 已落地：后端 10-30 补授 system:dept:*（103/1016~1019 → role 100），
 * 院系 tab 已切到写路径。此结构留给未来可能出现的缺口 tab 复用。
 */
const READ_ONLY_TABS: Partial<Record<TabKey, string>> = {};

const active = ref<TabKey>('school');

/* ---------------- 通用列表状态 ---------------- */
const loading = ref(false);
const rows = ref<Record<string, unknown>[]>([]);

/**
 * 各 tab 的数据源是不同接口（学校/专业/班级/学期/账号），返回的具体类型各异且**不带索引签名**，
 * 无法直接赋给表格用的 Record<string, unknown>[]（表格按 c.prop 动态取值，只能走索引）。
 * 这里统一收口，避免每处报警告。
 */
const asRows = (list: unknown) => (list ?? []) as Record<string, unknown>[];
const total = ref(0);
const query = reactive<BasicDataQuery>({ page: 1, pageSize: 10, keyword: '' });

const STATUS_TEXT: Record<string, string> = { active: '启用', inactive: '停用', '0': '启用', '1': '停用' };
const STATUS_CLS: Record<string, string> = { active: 'badge-success', inactive: 'badge-neutral', '0': 'badge-success', '1': 'badge-neutral' };
const statusLabel = (v: unknown) => STATUS_TEXT[String(v)] ?? String(v ?? '—');
const statusCls = (v: unknown) => STATUS_CLS[String(v)] ?? 'badge-neutral';
const STATUS_OPTIONS = [
  { value: 'active', label: '启用' },
  { value: 'inactive', label: '停用' }
];
/** 院系走若依原生口径：'0' 正常 / '1' 停用（statusLabel/statusCls 已兼容这两个值） */
const DEPT_STATUS_OPTIONS = [
  { value: '0', label: '正常' },
  { value: '1', label: '停用' }
];

/* ---------------- 筛选（用户 11-02 拍板：前端全量本地过滤 + 下拉 + chips） ----------------
 * 后端 BasicDataQueryBo 只认 keyword，状态/关联筛选要等 B2 ⇒ 各域量级实测个位数~几十条，
 * 进 tab 拉一次全量（pageSize=1000）在本地过滤，分页也本地切。数据涨到千级再切服务端。
 * school 保持服务端分页（用户明确不加筛选）；teacher/student 账号量级小（实测 12 条）也并入本地。 */
const FILTER_TABS: TabKey[] = ['dept', 'major', 'clazz', 'term', 'room', 'teacher', 'student'];

type FilterDef = { prop: string; label: string; optionsKey?: 'majors' | 'schools' | 'depts' | 'collegeDepts' | 'clazzes'; options?: { value: string; label: string }[] };
const FILTER_FIELDS: Partial<Record<TabKey, FilterDef[]>> = {
  dept: [
    { prop: 'schoolId', label: '学校', optionsKey: 'schools' },
    { prop: 'status', label: '状态', options: DEPT_STATUS_OPTIONS }
  ],
  major: [
    // 专业表无 school_id，归属经「专业→院系→学校」链推导（fetchTab major 分支挂行）
    { prop: 'schoolId', label: '学校', optionsKey: 'schools' },
    { prop: 'deptId', label: '所属院系', optionsKey: 'collegeDepts' },
    { prop: 'status', label: '状态', options: STATUS_OPTIONS }
  ],
  clazz: [
    { prop: 'schoolId', label: '学校', optionsKey: 'schools' },
    // clazz 表有 dept_id 且列表出参透出（实测 "103"）⇒ 院系筛选直接可用
    { prop: 'deptId', label: '所属院系', optionsKey: 'collegeDepts' },
    { prop: 'majorId', label: '所属专业', optionsKey: 'majors' },
    { prop: 'gradeYear', label: '年级' /* options 由全量数据派生（fetchList 里填 gradeOptions） */ },
    { prop: 'status', label: '状态', options: STATUS_OPTIONS }
  ],
  term: [
    { prop: 'schoolId', label: '学校', optionsKey: 'schools' },
    { prop: 'isCurrent', label: '当前学期', options: [{ value: '1', label: '是' }, { value: '0', label: '否' }] },
    { prop: 'status', label: '状态', options: STATUS_OPTIONS }
  ],
  room: [
    { prop: 'schoolId', label: '学校', optionsKey: 'schools' },
    { prop: 'status', label: '状态', options: STATUS_OPTIONS }
  ],
  // 教师/学生：所属院系 + 状态（账号状态是若依口径 0/1）。
  // 不放「学校」筛选：AdminUserVo 虽有 schoolId 字段但现库全为 null（账号建档未挂学校），
  // 加了必现「一选就空」，等账号创建链路带学校后放开。
  // 师生的 schoolId 由后端沿 dept 树推导（挂不上学校='0'）⇒ 筛学校当下多半 0 行，
  // 是数据未挂的真实反映；把账号 deptId 挪到学校节点（如 201 计算机学院）下即生效。
  teacher: [
    { prop: 'schoolId', label: '学校', optionsKey: 'schools' },
    { prop: 'deptId', label: '所属院系', optionsKey: 'collegeDepts' },
    { prop: 'status', label: '状态', options: DEPT_STATUS_OPTIONS }
  ],
  student: [
    { prop: 'schoolId', label: '学校', optionsKey: 'schools' },
    { prop: 'deptId', label: '所属院系', optionsKey: 'collegeDepts' },
    { prop: 'status', label: '状态', options: DEPT_STATUS_OPTIONS }
  ]
};

const gradeOptions = ref<{ value: string; label: string }[]>([]);
/** 学生归属字段（D2 biz_user_ext：majorId/clazzId/className）是否已由运行包透出——
 *  旧包无这些字段，筛选项/班级列按探测决定，避免「下拉在但一筛就空」 */
const extFieldsReady = ref(false);
/** 每个 tab 独立记忆筛选（切 tab 不清，回来还在；会话级，不落 localStorage） */
const filters = reactive<Partial<Record<TabKey, Record<string, string>>>>({});

function setFilter(prop: string, v: string) {
  const cur = filters[active.value] ?? (filters[active.value] = {});
  if (v) cur[prop] = v;
  else delete cur[prop];
  query.page = 1;
  fetchList();
}
function clearFilters() {
  filters[active.value] = {};
  query.page = 1;
  fetchList();
}

/** 学生归属扩展筛选（D2 biz_user_ext 透出后启用）；独立常量避免数组字面量类型加宽 */
const STUDENT_EXT_FILTERS: FilterDef[] = [
  { prop: 'majorId', label: '所属专业', optionsKey: 'majors' },
  { prop: 'clazzId', label: '所属班级', optionsKey: 'clazzes' }
];

const activeFilterDefs = computed<FilterDef[]>(() => {
  const base = FILTER_FIELDS[active.value] ?? [];
  // 学生的专业/班级筛选依赖 D2 归属字段透出（能力探测），旧包不显示
  if (active.value === 'student' && extFieldsReady.value) return [...base, ...STUDENT_EXT_FILTERS];
  return base;
});
const filterOptions = (d: FilterDef) => d.options ?? (d.optionsKey ? dynamicOptions(d.optionsKey) : []);
const activeChips = computed(() =>
  activeFilterDefs.value
    .map(d => {
      const v = filters[active.value]?.[d.prop] ?? '';
      if (!v) return null;
      const opt = filterOptions(d).find(o => o.value === v);
      return { prop: d.prop, label: d.label, text: opt?.label ?? v };
    })
    .filter((x): x is { prop: string; label: string; text: string } => x !== null)
);
const hasActiveFilters = computed(() => activeChips.value.length > 0);

/** 筛选下拉的关联数据（depts/majors/schools）进 tab 就备好，不等首次点开 */
function ensureFilterOptions() {
  (FILTER_FIELDS[active.value] ?? []).forEach(d => {
    if (d.optionsKey) OPTION_LOADERS[d.optionsKey]();
  });
}

/** 各 tab 拉全量（导出用 pageSize=1000；院系走树接口，本地按关键词过滤） */
/**
 * 构建「dept 顶级节点 → 学校」归属推导器（院系/专业共用）。
 * 权威口径（D1，be-admin 8e3f933）：school.dept_root_id 关联 dept 树根，出参带 deptRootId 时按 id 匹配；
 * 旧包无该字段则按「顶级节点名称 = school 名称」回退（改名不同步会断链，仅过渡）。
 * 入参是「顶级节点 id + 顶级节点名称」，由调用方从 ancestors 链解析。
 */
async function buildSchoolDeriver() {
  await OPTION_LOADERS.schools();
  const schoolRows = asRows((await listSchools({ page: 1, pageSize: 500 }))?.list);
  const schoolIdByRoot = new Map<string, { id: string; name: string }>();
  const schoolIdByName = new Map<string, { id: string; name: string }>();
  for (const sc of schoolRows) {
    const entry = { id: String(sc.schoolId), name: String(sc.name ?? '') };
    if (sc.deptRootId !== undefined && sc.deptRootId !== null) schoolIdByRoot.set(String(sc.deptRootId), entry);
    schoolIdByName.set(entry.name, entry);
  }
  return (topId: string, topName: string | undefined) => {
    const byRoot = schoolIdByRoot.get(topId);
    if (byRoot) return { schoolId: byRoot.id, schoolName: byRoot.name };
    const byName = topName ? schoolIdByName.get(topName) : undefined;
    return byName ? { schoolId: byName.id, schoolName: byName.name } : { schoolId: '0', schoolName: '' };
  };
}

async function fetchTab(tab: TabKey, q: BasicDataQuery): Promise<{ list: Record<string, unknown>[]; total: number }> {
  if (tab === 'school') {
    const r = await listSchools(q);
    return { list: asRows(r?.list), total: r?.total ?? 0 };
  }
  if (tab === 'major' || tab === 'clazz' || tab === 'term' || tab === 'room') {
    // 全量拉取（筛选/关键词/分页全在本地，见 applyLocalFilters；fetchList 传 page=1&pageSize=1000）
    const loaders = { major: listMajors, clazz: listClasses, term: listTerms, room: listClassrooms } as const;
    const r = await loaders[tab]({ page: 1, pageSize: 1000 });
    const list = asRows(r?.list);
    if (tab !== 'major') return { list, total: list.length };
    // 专业的学校归属 = 所属院系（节点或其顶级）的归属：major 表无 school_id，
    // 走「专业→dept→顶级→school.dept_root_id/名称」链推导；deptId 挂空/挂不存在节点 ⇒ '0'
    const dres = await listDeptTree();
    const deptAll = dres.ok ? dres.list.filter(d => d.delFlag !== '2') : [];
    const deptById = new Map(deptAll.map(d => [String(d.deptId), d]));
    const deptNameById = new Map(deptAll.map(d => [String(d.deptId), d.deptName]));
    const deriver = await buildSchoolDeriver();
    const enriched = list.map(m => {
      const dept = deptById.get(String(m.deptId ?? ''));
      let school = { schoolId: '0', schoolName: '' };
      if (dept) {
        const topId = (dept.ancestors ?? '').split(',').filter(x => x !== '0')[0] ?? String(dept.deptId);
        const topName = topId === String(dept.deptId) ? dept.deptName : deptNameById.get(topId);
        school = deriver(topId, topName);
      }
      return { ...m, schoolId: school.schoolId, schoolName: school.schoolName };
    });
    return { list: enriched, total: enriched.length };
  }
  if (tab === 'teacher' || tab === 'student') {
    // 教师 / 学生复用账号接口按角色过滤。账号量级小（实测 12 条）⇒ 与五域同口径拉全量，
    // 筛选/关键词/分页全本地（UserQueryBo 新包已加 schoolId/majorId/clazzId 参数，
    // 但本地过滤口径已统一，数据涨到千级再切服务端）。出参带 clazzId ⇒ D2 归属字段就绪。
    const r = await listUsers({ page: 1, pageSize: 1000, roleKey: tab });
    const list = asRows(r?.list);
    extFieldsReady.value = list.some(u => 'clazzId' in u);
    if (extFieldsReady.value) {
      OPTION_LOADERS.majors();
      OPTION_LOADERS.clazzes();
    }
    return { list, total: list.length };
  }
  // dept：若依原生院系树。行里**保留原生全字段**（parentId/orderNum/leader/phone/email），
  // 编辑回显与保存都要用；parentName 只是展示用的派生列。
  // 这里只出平铺全量：关键词/状态过滤与树形组装统一在 fetchList 做（导出与列表共用同一过滤口径）。
  const res = await listDeptTree();
  if (!res.ok) return { list: [], total: 0 };
  /** 库里的活节点全集（含学校根）。下面两处口径不同，别混用：
   *  · alive —— 取名用（子节点「上级院系」要显示「贵州大学」，根被隐藏了也得取到名字）
   *  · all   —— 进列表用 */
  const alive = res.list.filter(d => d.delFlag !== '2');
  // 2026-12-02 业主口径：院系 tab 只列「学院/系」。学校根节点（parentId=0）不进列表——
  // 学校在「学校」tab 已有，混进院系列表会让人误以为学校是一级院系。
  const all = alive.filter(d => String(d.parentId ?? '0') !== '0');
  const nameById = new Map(alive.map(d => [String(d.deptId), d.deptName]));
  const deriver = await buildSchoolDeriver();
  const flat = all.map(d => {
    const topId = (d.ancestors ?? '').split(',').filter(x => x !== '0')[0] ?? String(d.deptId);
    const topName = topId === String(d.deptId) ? d.deptName : nameById.get(topId);
    return {
      ...d,
      deptId: String(d.deptId),
      parentName: nameById.get(String(d.parentId ?? '')) ?? '—',
      ...deriver(topId, topName),
      children: [] as Record<string, unknown>[]
    };
  });
  return { list: flat, total: flat.length };
}

/** 本地过滤（FILTER_TABS 共用口径：列表分页与 CSV 导出同一份结果）。
 *  关键词匹配业务名/编码；筛选项 String 归一比较（isCurrent 1/0、状态 active 与 '0' 口径不同，各自匹配） */
function applyFilters(list: Record<string, unknown>[], keyword: string, f: Record<string, string>): Record<string, unknown>[] {
  const kw = keyword.trim();
  return list.filter(row => {
    if (kw) {
      const hay = [row.name, row.username, row.nickName, row.userNo, row.deptName, row.clazzName, row.code, row.clazzCode, row.majorCode].filter(Boolean).join(' ');
      if (!hay.includes(kw)) return false;
    }
    for (const [k, v] of Object.entries(f)) {
      if (!v) continue;
      if (String(row[k] ?? '') !== String(v)) return false;
    }
    return true;
  });
}

function applyLocalFilters(list: Record<string, unknown>[]): Record<string, unknown>[] {
  return applyFilters(list, query.keyword ?? '', filters[active.value] ?? {});
}

async function fetchList() {
  loading.value = true;
  try {
    const tab = active.value;
    const serverPaginated = !FILTER_TABS.includes(tab);
    const r = await fetchTab(tab, { ...query, ...(serverPaginated ? {} : { page: 1, pageSize: 1000, keyword: '' }) });
    if (serverPaginated) {
      rows.value = r.list;
      total.value = r.total;
      return;
    }
    if (tab === 'clazz') {
      // 年级筛选项从全量数据派生（年级取值随录入变化，不写死）
      gradeOptions.value = [...new Set(r.list.map(x => x.gradeYear).filter(v => v !== undefined && v !== null && v !== ''))]
        .map(v => ({ value: String(v), label: `${v} 级` }))
        .sort((a, b) => Number(a.value) - Number(b.value));
    }
    const filtered = applyLocalFilters(r.list);
    total.value = filtered.length;
    if (tab === 'dept') {
      const treeMode = !(query.keyword ?? '').trim() && !Object.values(filters[tab] ?? {}).some(Boolean);
      if (treeMode) {
        // 树形：只把根交给表格，子级挂 children（total 用平铺计数，上方已设）
        const byId = new Map(filtered.map(d => [String(d.deptId), d]));
        const roots: Record<string, unknown>[] = [];
        filtered.forEach(d => {
          const parent = byId.get(String(d.parentId ?? ''));
          if (parent && parent !== d) (parent.children as unknown[]).push(d);
          else roots.push(d);
        });
        rows.value = roots;
      } else {
        // 过滤态平铺：命中行的父级未必命中，树形会断链；剥掉空 children 防无意义展开箭头
        rows.value = filtered.map(({ children: _c, ...rest }) => rest);
      }
      return;
    }
    const start = ((query.page ?? 1) - 1) * (query.pageSize ?? 10);
    rows.value = filtered.slice(start, start + (query.pageSize ?? 10));
  } finally {
    loading.value = false;
  }
}

function switchTab(key: TabKey) {
  active.value = key;
  query.page = 1;
  query.keyword = '';
  ensureFilterOptions();
  // 学期页签的表单里带「教学周设置」，进页签先读一次全局值（幂等）
  if (key === 'term') void loadTeachingWeek();
  fetchList();
}

function onSearch() {
  query.page = 1;
  fetchList();
}

/** 重置 = 清关键词 + 回第一页（保留当前 tab，与课程总览页的「重置」口径一致） */
function resetQuery() {
  query.keyword = '';
  query.page = 1;
  fetchList();
}

onMounted(() => {
  ensureFilterOptions();
  fetchList();
});

/* ---------------- 增删改（只对有接口的 tab 开放；院系只读） ---------------- */
const CRUD_TABS: TabKey[] = ['school', 'dept', 'major', 'clazz', 'term', 'room'];
/** 各 tab 对应的后端权限前缀（逐个从 AdminBasicDataController / sys_dept 的 @ss.hasPermi 抄来） */
const TAB_PERM: Partial<Record<TabKey, string>> = {
  school: 'admin:schools',
  dept: 'system:dept',
  major: 'admin:majors',
  clazz: 'admin:classes',
  term: 'admin:terms',
  room: 'admin:classrooms'
};

/**
 * canCrud 表达的是「这个 tab 在业务上是否支持增删改」（能力维度，与权限无关）。
 * 2026-11-13 补：此前它同时被当成权限用 ⇒ 任何角色进页面都能看到「新增/编辑/删除」，
 * 点下去才被后端 403 挡回（后端 113 端点已 100% 带 @ss.hasPermi）。
 * 现在拆成三个权限位，按钮无权限即不渲染；超管 *:*:* 恒 true，行为零变化。
 */
const canCrud = computed(() => CRUD_TABS.includes(active.value));
const userStore = useUserStore();
const activePerm = computed(() => TAB_PERM[active.value] ?? '');
const canAdd = computed(() => canCrud.value && userStore.hasPermi(`${activePerm.value}:add`));
const canEdit = computed(() => canCrud.value && userStore.hasPermi(`${activePerm.value}:edit`));
const canRemove = computed(() => canCrud.value && userStore.hasPermi(`${activePerm.value}:remove`));

/** 各 CRUD tab 的主键字段名（删除/编辑都要用，收口一处避免五处各写一份） */
const CRUD_ID_KEYS: Record<string, string> = { school: 'schoolId', dept: 'deptId', major: 'majorId', clazz: 'clazzId', term: 'termId', room: 'classroomId' };

/**
 * 旧包探测（能力检测，判据用 typeof 而不是值比较）：
 * 10-28 eb3400b 后端才把基础数据主键 @JsonFormat(STRING) 字符串化；更早的运行包
 * 返回的是**裸 19 位数字**，JSON.parse 阶段就已经截断（> Number.MAX_SAFE_INTEGER）。
 * 表现特征：id 字段是 number 且 !Number.isSafeInteger —— 旧包+小自增 id（安全整数）不误报，
 * 新包（string）也不误报。命中时编辑/删除会定位到错误 id，必须停用并提示换包。
 */
const idsCorrupted = computed(() =>
  rows.value.some(r => {
    const v = r[CRUD_ID_KEYS[active.value]];
    return typeof v === 'number' && !Number.isSafeInteger(v);
  })
);

/* ---------------- 表单（动态关联下拉：专业/学校，数据现成接口拉一次缓存） ---------------- */
const formVisible = ref(false);
const formMode = ref<'create' | 'edit'>('create');
const saving = ref(false);
const form = reactive<Record<string, unknown>>({});

const majorOptions = ref<{ value: string; label: string }[]>([]);
const schoolOptions = ref<{ value: string; label: string }[]>([]);
const deptOptions = ref<{ value: string; label: string }[]>([]);
/** 学院级候选（ZH-0018）：剔学校根与教研室，口径与账号管理页统一（见 api/admin/deptScope.ts）。
 *  「上级部门」字段仍走 depts 全量 —— 新建学院要挂到学校根下，剔了根就没得选。 */
const collegeDeptOptions = ref<{ value: string; label: string }[]>([]);
const clazzOptions = ref<{ value: string; label: string }[]>([]);
const OPTION_LOADERS: Record<string, () => Promise<void>> = {
  depts: async () => {
    if (deptOptions.value.length) return;
    const res = await listDeptTree();
    if (res.ok) deptOptions.value = res.list.map(d => ({ value: String(d.deptId), label: d.deptName }));
  },
  collegeDepts: async () => {
    if (collegeDeptOptions.value.length) return;
    const res = await listDeptTree();
    if (res.ok) {
      collegeDeptOptions.value = pickCollegeDepts(res.list)
        .map(d => ({ value: String(d.deptId), label: d.deptName }))
        .sort((a, b) => a.label.localeCompare(b.label, 'zh'));
    }
  },
  majors: async () => {
    if (majorOptions.value.length) return;
    const r = await listMajors({ page: 1, pageSize: 500 });
    majorOptions.value = asRows(r?.list).map(m => ({ value: String(m.majorId), label: String(m.name ?? m.majorId) }));
  },
  schools: async () => {
    if (schoolOptions.value.length) return;
    const r = await listSchools({ page: 1, pageSize: 500 });
    schoolOptions.value = asRows(r?.list).map(s => ({ value: String(s.schoolId), label: String(s.name ?? s.schoolId) }));
  },
  clazzes: async () => {
    if (clazzOptions.value.length) return;
    const r = await listClasses({ page: 1, pageSize: 500 });
    clazzOptions.value = asRows(r?.list).map(c => ({ value: String(c.clazzId), label: String(c.clazzName ?? c.clazzId) }));
  }
};

/** 学期总周数 = ⌈(结束 − 开始 + 1天) ÷ 7⌉，由起止日期派生、不落库
 *  （term 表没有周数列；后端起止日期实返 "2026-08-24 00:00:00"，先截到 YYYY-MM-DD）。
 *  注意口径：这是「学期一共有多少周」；排课实际能排几周由学期弹窗里的
 *  「教学周设置」另管（biz_config teaching.week.count），两者不是一回事。 */
function weeksBetween(start?: unknown, end?: unknown): number | null {
  const s = String(start ?? '').slice(0, 10);
  const e = String(end ?? '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || !/^\d{4}-\d{2}-\d{2}$/.test(e)) return null;
  const days = Math.round((Date.parse(e) - Date.parse(s)) / 86400000) + 1;
  return days > 0 ? Math.ceil(days / 7) : null;
}

type FormField = {
  prop: string;
  label: string;
  type?: 'select' | 'date' | 'number';
  options?: { value: string; label: string }[];
  /** 动态下拉：渲染时从 OPTION_LOADERS 缓存取，避免 FORM_FIELDS 里写死数据 */
  optionsKey?: 'majors' | 'schools' | 'depts' | 'collegeDepts' | 'clazzes';
  /** 必填（表单渲染星号 + submitForm 拦截）。目前只有「所属院系」用得到 */
  required?: boolean;
};

const FORM_FIELDS: Record<string, FormField[]> = {
  school: [
    { prop: 'name', label: '学校名称' },
    { prop: 'code', label: '学校编码' },
    { prop: 'domain', label: '域名' },
    { prop: 'bindMode', label: '绑定方式', type: 'select', options: [{ value: 'auto', label: '自动' }, { value: 'manual', label: '人工' }] },
    { prop: 'status', label: '状态', type: 'select', options: STATUS_OPTIONS }
  ],
  dept: [
    { prop: 'deptName', label: '院系名称' },
    { prop: 'parentId', label: '上级部门', type: 'select', optionsKey: 'depts' },
    { prop: 'orderNum', label: '显示顺序', type: 'number' },
    { prop: 'leader', label: '负责人' },
    { prop: 'phone', label: '联系电话' },
    { prop: 'email', label: '邮箱' },
    { prop: 'status', label: '状态', type: 'select', options: DEPT_STATUS_OPTIONS }
  ],
  major: [
    { prop: 'name', label: '专业名称' },
    { prop: 'majorCode', label: '专业编码' },
    // 后端 createMajor 硬校验 deptId 必填（「所属院系不能为空」）——2026-11-02 探针实测发现，
    // 上轮补班级关联字段时漏了专业这个必填项
    // ★ 2026-12-09（ZH-0018）：候选剔学校根与教研室，前端也标必填（原来靠后端报错才发现）
    { prop: 'deptId', label: '所属院系', type: 'select', optionsKey: 'collegeDepts', required: true },
    { prop: 'sortNo', label: '排序号', type: 'number' },
    { prop: 'status', label: '状态', type: 'select', options: STATUS_OPTIONS }
  ],
  clazz: [
    { prop: 'clazzName', label: '班级名称' },
    { prop: 'clazzCode', label: '班级编码' },
    { prop: 'schoolId', label: '所属学校', type: 'select', optionsKey: 'schools' },
    // ★ 2026-12-09（ZH-0018）：原来走全量 depts，下拉第一项就是学校根「贵州大学」，
    //   而 openCreate 又把第一个选项当默认值 ⇒ 只选学校保存后 clazz.dept_id=200（学校根），
    //   班级归属错桶。现在候选剔根+剔教研室，且不预填、标必填，必须主动选到学院。
    { prop: 'deptId', label: '所属院系', type: 'select', optionsKey: 'collegeDepts', required: true },
    { prop: 'majorId', label: '所属专业', type: 'select', optionsKey: 'majors' },
    { prop: 'gradeYear', label: '年级', type: 'number' },
    { prop: 'status', label: '状态', type: 'select', options: STATUS_OPTIONS }
  ],
  term: [
    { prop: 'name', label: '学期名称' },
    { prop: 'code', label: '学期编码' },
    { prop: 'schoolId', label: '所属学校', type: 'select', optionsKey: 'schools' },
    { prop: 'startDate', label: '开始日期', type: 'date' },
    { prop: 'endDate', label: '结束日期', type: 'date' },
    { prop: 'status', label: '状态', type: 'select', options: STATUS_OPTIONS }
  ],
  room: [
    { prop: 'name', label: '教室名称' },
    { prop: 'code', label: '教室编码' },
    { prop: 'schoolId', label: '所属学校', type: 'select', optionsKey: 'schools' },
    { prop: 'roomType', label: '类型', type: 'select', options: [{ value: 'physical', label: '物理教室' }, { value: 'virtual', label: '虚拟教室' }] },
    { prop: 'capacity', label: '容纳人数', type: 'number' },
    { prop: 'location', label: '位置' },
    { prop: 'status', label: '状态', type: 'select', options: STATUS_OPTIONS }
  ]
};

const currentFields = computed(() =>
  (FORM_FIELDS[active.value] ?? []).map(f => {
    if (!f.optionsKey) return f;
    let options = f.options ?? dynamicOptions(f.optionsKey);
    // 上级部门下拉排除自己：把自己选成自己的父级会造出环，若依后端不一定拦
    if (f.prop === 'parentId' && form.deptId !== undefined && form.deptId !== null && form.deptId !== '') {
      options = options.filter(o => o.value !== String(form.deptId));
    }
    return { ...f, options };
  })
);
const dynamicOptions = (key: 'majors' | 'schools' | 'depts' | 'collegeDepts' | 'clazzes') =>
  key === 'majors' ? majorOptions.value
  : key === 'schools' ? schoolOptions.value
  : key === 'depts' ? deptOptions.value
  : key === 'collegeDepts' ? collegeDeptOptions.value
  : clazzOptions.value;

/** 编辑/新增学期时实时显示总周数（改起止日期跟着变；派生值只读，不随表单提交） */
const termWeeksText = computed(() => {
  if (active.value !== 'term') return '';
  const w = weeksBetween(form.startDate, form.endDate);
  return w == null ? '填好起止日期后自动推算' : `${w} 周`;
});

/* ------------------------------------------------------------------ *
 * 学期弹窗里的「教学周设置」（2026-12-11 业主口径：从「系统配置」迁到
 * 「基础数据 → 学期 → 编辑」，与学期起止日期放在同一处维护）
 *
 * 口径不变，仍是**全局默认**：写 biz_config 的 teaching.week.from / teaching.week.count，
 * 所有学期共用 —— 排课、建课按它带出周数上限；单门课仍可在开课记录里单独覆盖。
 * 接口：GET/PUT /api/v1/admin/config/teaching-week（三态探测，缺端点/缺权限只提示不报错）。
 * ------------------------------------------------------------------ */
const twProbe = ref<TeachingWeekProbe | 'probing'>('probing');
const twLoadError = ref('');
const twLoading = ref(false);
const twLoaded = ref(false);
const twInFlight = ref(false);
const twForm = reactive({ weekFrom: 1, weekCount: 16 });
/** 已落库值（用来判「有没有改动」，有改动才在保存学期时一并提交） */
const twSaved = reactive({ weekFrom: 1, weekCount: 16 });
const twIsDefault = ref(false);
const twDirty = computed(() => twForm.weekFrom !== twSaved.weekFrom || twForm.weekCount !== twSaved.weekCount);
const canEditTeachingWeek = computed(() => userStore.hasPermi('admin:config:teachingWeekEdit'));

/** 丢弃上一次弹窗里未保存的教学周改动（取消/关闭弹窗后，下次打开不应带着脏值） */
function resetTeachingWeekDraft() {
  twForm.weekFrom = twSaved.weekFrom;
  twForm.weekCount = twSaved.weekCount;
}

/** 读全局教学周（幂等：首次进「学期」页签或打开学期弹窗时调用；失败只降级提示，不阻塞学期编辑） */
async function loadTeachingWeek(force = false) {
  if (twInFlight.value || (twLoaded.value && !force)) return;
  twInFlight.value = true;
  twLoadError.value = '';
  try {
    twProbe.value = await probeTeachingWeek();
    if (twProbe.value !== 'ready') {
      // 端点未上线 / 账号缺查询权限：学期编辑照常，只是不渲染这块设置
      twLoaded.value = true;
      return;
    }
    twLoading.value = true;
    const d = await getTeachingWeek();
    const from = Number(d?.weekFrom ?? 1);
    const count = Number(d?.weekCount ?? 16);
    twForm.weekFrom = from;
    twForm.weekCount = count;
    twSaved.weekFrom = from;
    twSaved.weekCount = count;
    twIsDefault.value = d?.isDefault === true;
    twLoaded.value = true;
  } catch (e) {
    // 探测通过但读失败（多为权限点变化 / 网络抖动）⇒ 就地降级成只读提示，不弹红条打断学期编辑
    twProbe.value = 'forbidden';
    twLoadError.value = String((e as Error)?.message ?? '教学周设置读取失败');
  } finally {
    twLoading.value = false;
    twInFlight.value = false;
  }
}

async function openCreate() {
  // 关联下拉数据先备齐再开弹窗，避免弹窗里下拉是空的
  const keys = (FORM_FIELDS[active.value] ?? []).map(f => f.optionsKey).filter(Boolean) as ('majors' | 'schools' | 'depts' | 'collegeDepts' | 'clazzes')[];
  await Promise.all([...new Set(keys)].map(k => OPTION_LOADERS[k]()));
  // 学期弹窗里含全局教学周设置：先丢弃上次未保存的改动，再触发读取（幂等）
  if (active.value === 'term') {
    resetTeachingWeekDraft();
    void loadTeachingWeek();
  }
  /** 院系「上级部门」默认值（2026-12-02）：列表只列学院/系，学校根节点已隐藏 ⇒ 上级留空建出来的
   *  节点会落成 parentId=0 的第二个根，既不显示、也没有任何入口能把它挂回去。所以新增时默认挂到
   *  现有根节点（学校）下。表单里的下拉不带 clearable，用户点不回空值。 */
  let deptRootId = '';
  if (active.value === 'dept') {
    const tree = await listDeptTree();
    const root = tree.ok ? tree.list.find(d => String(d.parentId ?? '0') === '0' && d.delFlag !== '2') : undefined;
    if (root) deptRootId = String(root.deptId);
  }
  formMode.value = 'create';
  const init: Record<string, unknown> = {};
  currentFields.value.forEach(f => {
    // ★ 必填的 select 不预填（2026-12-09 / ZH-0018）：把「第一个选项」当默认值等于替用户做决定，
    //   班级归属错桶就是这么来的 —— depts 全量排序后第一项恰好是学校根「贵州大学」。
    if (f.type === 'select') init[f.prop] = f.required ? '' : (f.options?.[0]?.value ?? '');
    else init[f.prop] = f.type === 'number' ? 0 : '';
  });
  if (deptRootId) init.parentId = deptRootId;
  if (active.value === 'school') init.schoolId = undefined;
  Object.keys(form).forEach(k => delete form[k]);
  Object.assign(form, init);
  formVisible.value = true;
}

async function openEdit(row: Record<string, unknown>) {
  const keys = (FORM_FIELDS[active.value] ?? []).map(f => f.optionsKey).filter(Boolean) as ('majors' | 'schools' | 'depts' | 'collegeDepts' | 'clazzes')[];
  await Promise.all([...new Set(keys)].map(k => OPTION_LOADERS[k]()));
  // 学期弹窗里含全局教学周设置：先丢弃上次未保存的改动，再触发读取（幂等）
  if (active.value === 'term') {
    resetTeachingWeekDraft();
    void loadTeachingWeek();
  }
  formMode.value = 'edit';
  Object.keys(form).forEach(k => delete form[k]);
  Object.assign(form, JSON.parse(JSON.stringify(row)));
  // 日期字段归一化到 YYYY-MM-DD：后端实返 "2026-08-24 00:00:00"，与 el-date-picker 的
  // value-format 不一致，不截的话回显解析不稳、原样保存还会把时分秒带回后端
  currentFields.value.forEach(f => {
    if (f.type === 'date' && typeof form[f.prop] === 'string') form[f.prop] = (form[f.prop] as string).slice(0, 10);
  });
  formVisible.value = true;
}

async function submitForm() {
  /* ★ 2026-12-09（ZH-0018）：必填项在前端拦一道。
   *   后端 createClazz 只校验班级名称/代码，deptId 空着也能落库 ⇒ 建出「无院系」的班级，
   *   之后按院系统计/排课筛全落空，问题要到很后面才暴露。 */
  const missing = currentFields.value.filter(f => f.required && !String(form[f.prop] ?? '').trim());
  if (missing.length) {
    ElMessage.warning(`请填写：${missing.map(f => f.label).join('、')}`);
    return;
  }
  /* 所属院系必须落在学院级候选里：绕过下拉（编辑历史数据）传进来的 200（学校根）
   * 或教研室 id 一律拒掉，否则等于把 ZH-0018 换个入口重现。 */
  if (active.value === 'clazz' || active.value === 'major') {
    const v = String(form.deptId ?? '');
    if (v && !collegeDeptOptions.value.some(o => o.value === v)) {
      ElMessage.warning('所属院系要选具体学院，不能选学校本身或教研室');
      return;
    }
  }
  saving.value = true;
  let twSavedNow = false;
  try {
    if (active.value === 'school') {
      formMode.value === 'create' ? await createSchool({ ...form }) : await updateSchool({ ...form });
    } else if (active.value === 'major') {
      formMode.value === 'create' ? await createMajor({ ...form }) : await updateMajor({ ...form });
    } else if (active.value === 'dept') {
      formMode.value === 'create' ? await createDept({ ...form }) : await updateDept({ ...form });
    } else if (active.value === 'clazz') {
      formMode.value === 'create' ? await createClazz({ ...form }) : await updateClazz({ ...form });
    } else if (active.value === 'term') {
      const body: Record<string, unknown> = { ...form };
      /* ★ 全局 Jackson 日期格式是 `yyyy-MM-dd HH:mm:ss`（application.yml spring.jackson.date-format），
       *   而表单/回显口径是纯日期 `2026-08-24` ⇒ 直接发会被 HttpMessageNotReadableException
       *   拦下，用户看到「请求体格式不正确，请检查 JSON 结构」（2026-11-23 探针逐字段定位：
       *   只要带 startDate/endDate 就炸，其余字段全好）。提交前补 00:00:00 归一到全局口径。 */
      for (const k of ['startDate', 'endDate']) {
        const v = body[k];
        if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) body[k] = v + ' 00:00:00';
      }
      /* 全局教学周设置与学期一起提交（2026-12-11 从系统配置迁入）：
       * 先写教学周、再写学期 —— 教学周写失败就整单中止，学期不会半途写入；
       * 学期写失败时教学周已按用户改动落库，弹窗保持打开，改完学期重试即可（此时教学周不再是脏值，不会重复写）。 */
      if (twProbe.value === 'ready' && canEditTeachingWeek.value && twDirty.value) {
        await saveTeachingWeek({ weekFrom: twForm.weekFrom, weekCount: twForm.weekCount });
        twSaved.weekFrom = twForm.weekFrom;
        twSaved.weekCount = twForm.weekCount;
        twIsDefault.value = false;
        twSavedNow = true;
      }
      formMode.value === 'create' ? await createTerm(body as never) : await updateTerm(body as never);
    } else if (active.value === 'room') {
      formMode.value === 'create' ? await createClassroom({ ...form }) : await updateClassroom({ ...form });
    }
    ElMessage.success(
      formMode.value === 'create'
        ? (twSavedNow ? '新增成功，教学周设置已同步（全局生效）' : '新增成功')
        : (twSavedNow ? '保存成功，教学周设置已同步（全局生效）' : '保存成功')
    );
    formVisible.value = false;
    fetchList();
  } finally {
    saving.value = false;
  }
}

/* ---------------- 批量删除（前端循环版：B3 端点未落地前的替代，量级小够用） ---------------- */
const tableRef = ref<{ clearSelection: () => void } | null>(null);
const selectionRows = ref<Record<string, unknown>[]>([]);
function onSelectionChange(rows: Record<string, unknown>[]) {
  // dept 树形域无 selection 列（级联风险，见模板注释）；这里兜底防串台
  selectionRows.value = active.value === 'dept' ? [] : rows;
}

/** 逐条循环删除：串行而不是并行——单条失败要能继续走完并给完整清单 */
async function doBatchDelete() {
  const n = selectionRows.value.length;
  if (!n) return;
  await ElMessageBox.confirm(
    `确定要删除所选的 ${n} 条记录吗？基础数据删除为软删；个别记录可能因存在引用（如院系下仍有用户）而失败，失败项会跳过并在结果里说明。`,
    '批量删除',
    { type: 'warning', confirmButtonText: '全部删除' }
  );
  let ok = 0;
  const fails: string[] = [];
  for (const row of selectionRows.value) {
    const rawId = row[CRUD_ID_KEYS[active.value]];
    const id =
      typeof rawId === 'string' && rawId ? rawId
      : typeof rawId === 'number' && Number.isSafeInteger(rawId) ? String(rawId)
      : null;
    if (!id) {
      fails.push(`${String(row.name ?? row.deptName ?? row.clazzName ?? '未知')}: 主键缺失（${idsCorrupted.value ? '运行包过旧' : '数据异常'}）`);
      continue;
    }
    const name = String(row.name ?? row.deptName ?? row.clazzName ?? row.code ?? id);
    try {
      if (active.value === 'school') await deleteSchool(id);
      else if (active.value === 'dept') await deleteDept(id);
      else if (active.value === 'major') await deleteMajor(id);
      else if (active.value === 'clazz') await deleteClazz(id);
      else if (active.value === 'term') await deleteTerm(id);
      else if (active.value === 'room') await deleteClassroom(id);
      ok++;
    } catch (e) {
      fails.push(`${name}: ${(e as Error)?.message?.slice(0, 60) ?? '删除失败'}`);
    }
  }
  if (fails.length) {
    ElMessageBox.alert(
      `成功 ${ok} 条，失败 ${fails.length} 条：\n${fails.join('\n')}`.replace(/\n/g, '<br>'),
      '批量删除结果',
      { dangerouslyUseHTMLString: true, type: 'warning', confirmButtonText: '知道了' }
    ).catch(() => {});
  } else {
    ElMessage.success(`已删除 ${ok} 条`);
  }
  tableRef.value?.clearSelection();
  fetchList();
}

async function doDelete(row: Record<string, unknown>) {
  // 主键保持后端原样（string）：历史版本在这里 Number(row.id) 强转，
  // 19 位雪花 id 截断后拼进 URL，删除打到不存在的记录上——这是编号 68 之外本页真正的 P1。
  // 旧包返回的小自增 id（安全整数）仍放行，只有真被截断的才拦下。
  const rawId = row[CRUD_ID_KEYS[active.value]];
  const id =
    typeof rawId === 'string' && rawId ? rawId
    : typeof rawId === 'number' && Number.isSafeInteger(rawId) ? String(rawId)
    : null;
  if (!id) {
    ElMessage.warning('该行缺少有效主键，无法删除' + (idsCorrupted.value ? '（运行包过旧，需换包）' : ''));
    return;
  }
  const name = String(row.name ?? row.deptName ?? row.clazzName ?? row.code ?? id);
  // 学校是课程、开课记录、院系、班级、课次的归属根：软删后列表看不到，且唯一键与查重都不含 deleted，
  // 同名同码再也建不回来（2026-11-23 远端就是被这么删掉的，导致整站无法建课）。确认文案必须说清后果。
  const confirmText =
    active.value === 'school'
      ? `确定要删除学校「${name}」吗？学校是课程、院系、班级与课次的归属根，删除后建课将失去归属对象；若这是唯一启用中的学校，系统将无法再创建课程（后端会拦下）。`
      : `确定要删除「${name}」吗？`;
  await ElMessageBox.confirm(confirmText, '删除', { type: 'warning', confirmButtonText: '删除' });
  if (active.value === 'school') await deleteSchool(id);
  else if (active.value === 'dept') await deleteDept(id);
  else if (active.value === 'major') await deleteMajor(id);
  else if (active.value === 'clazz') await deleteClazz(id);
  else if (active.value === 'term') await deleteTerm(id);
  else if (active.value === 'room') await deleteClassroom(id);
  ElMessage.success('已删除');
  fetchList();
}

/* ---------------- 列定义 ---------------- */
type Col = {
  prop: string;
  label: string;
  render?: (row: Record<string, unknown>) => string;
  badge?: (row: Record<string, unknown>) => string;
  /** 名称列：可点开只读详情抽屉（A2），渲染为主链接样式并冻结首列 */
  link?: boolean;
  align?: 'right' | 'center';
};

const columns = computed<Col[]>(() => {
  switch (active.value) {
    case 'school':
      return [
        { prop: 'name', label: '学校名称', link: true },
        { prop: 'code', label: '编码' },
        { prop: 'domain', label: '域名' },
        { prop: 'bindMode', label: '绑定方式', badge: r => (String(r.bindMode) === 'auto' ? 'badge-brand' : 'badge-neutral'), render: r => (String(r.bindMode) === 'auto' ? '自动' : '人工') },
        { prop: 'status', label: '状态', badge: r => statusCls(r.status), render: r => statusLabel(r.status) }
      ];
    case 'dept':
      return [
        { prop: 'deptName', label: '院系名称', link: true },
        { prop: 'deptId', label: '编号', align: 'center' },
        { prop: 'parentName', label: '上级部门' },
        // 2026-12-02 去掉「所属学校」列：列里每行都是同一个学校名（和已隐藏的根节点重复），
        // 学校归属仍在行数据 schoolId 上（保留给上面的「学校」筛选），只是不再占一列。
        { prop: 'status', label: '状态', badge: r => statusCls(r.status), render: r => statusLabel(r.status) }
      ];
    case 'major':
      return [
        { prop: 'name', label: '专业名称', link: true },
        { prop: 'majorCode', label: '专业编码' },
        // 经院系链推导的归属（deptId 挂空或不存在节点显示 —）
        { prop: 'schoolName', label: '所属学校', render: r => (r.schoolName ? String(r.schoolName) : '—') },
        { prop: 'sortNo', label: '排序号', align: 'right' },
        { prop: 'status', label: '状态', badge: r => statusCls(r.status), render: r => statusLabel(r.status) }
      ];
    case 'clazz':
      return [
        { prop: 'clazzName', label: '班级名称', link: true },
        { prop: 'clazzCode', label: '班级编码' },
        { prop: 'majorName', label: '所属专业' },
        { prop: 'gradeYear', label: '年级', align: 'right' },
        { prop: 'studentCount', label: '学生数', align: 'right' },
        { prop: 'status', label: '状态', badge: r => statusCls(r.status), render: r => statusLabel(r.status) }
      ];
    case 'term':
      return [
        { prop: 'name', label: '学期名称', link: true },
        { prop: 'code', label: '学期编码' },
        { prop: 'startDate', label: '开始日期' },
        { prop: 'endDate', label: '结束日期' },
        { prop: 'totalWeeks', label: '总周数', align: 'right', render: r => { const w = weeksBetween(r.startDate, r.endDate); return w == null ? '—' : String(w); } },
        { prop: 'isCurrent', label: '当前学期', align: 'center', render: r => (Number(r.isCurrent) === 1 ? '是' : '否') },
        { prop: 'status', label: '状态', badge: r => statusCls(r.status), render: r => statusLabel(r.status) }
      ];
    case 'room':
      return [
        { prop: 'name', label: '教室名称', link: true },
        { prop: 'code', label: '教室编码' },
        { prop: 'roomType', label: '类型', render: r => (String(r.roomType) === 'virtual' ? '虚拟教室' : '物理教室') },
        { prop: 'capacity', label: '容纳人数', align: 'right' },
        { prop: 'location', label: '位置' },
        { prop: 'status', label: '状态', badge: r => statusCls(r.status), render: r => statusLabel(r.status) }
      ];
    case 'teacher':
      return [
        { prop: 'username', label: '登录账号' },
        { prop: 'nickName', label: '姓名', link: true },
        { prop: 'email', label: '邮箱' },
        { prop: 'deptName', label: '所属院系' },
        // 后端沿 dept 树推导的归属（schoolId='0' ⇒ 未挂学校，显示 —）
        { prop: 'schoolName', label: '所属学校', render: r => (r.schoolName ? String(r.schoolName) : '—') },
        { prop: 'createTime', label: '创建时间' }
      ];
    case 'student':
      return [
        { prop: 'username', label: '登录账号' },
        { prop: 'nickName', label: '姓名', link: true },
        { prop: 'email', label: '邮箱' },
        { prop: 'deptName', label: '所属院系' },
        // D2 归属：className 由 biz_user_ext 透出（新包），旧包无字段显示 —
        { prop: 'className', label: '所属班级', render: r => (r.className ? String(r.className) : '—') },
        { prop: 'schoolName', label: '所属学校', render: r => (r.schoolName ? String(r.schoolName) : '—') },
        { prop: 'createTime', label: '创建时间' }
      ];
    default:
      return [];
  }
});

/* ---------------- A4 列设置（显隐记忆，名称列锁定显示） ---------------- */
const COLS_STORE_KEY = 'zk_basicdata_columns';
const hiddenCols = ref<Record<string, string[]>>(readColsStore());

function readColsStore(): Record<string, string[]> {
  try {
    const raw = JSON.parse(localStorage.getItem(COLS_STORE_KEY) ?? '{}');
    return typeof raw === 'object' && raw ? raw : {};
  } catch {
    return {};
  }
}
function persistCols() {
  localStorage.setItem(COLS_STORE_KEY, JSON.stringify(hiddenCols.value));
}
const visibleColumns = computed(() => {
  const hidden = hiddenCols.value[active.value] ?? [];
  return columns.value.filter(c => c.link || !hidden.includes(c.prop));
});
function toggleCol(prop: string, show: boolean) {
  const cur = hiddenCols.value[active.value] ?? [];
  const next = show ? cur.filter(p => p !== prop) : [...cur, prop];
  hiddenCols.value = { ...hiddenCols.value, [active.value]: next };
  persistCols();
}
function resetCols() {
  hiddenCols.value = { ...hiddenCols.value, [active.value]: [] };
  persistCols();
}

/* ---------------- A2 详情抽屉（只读，复用列定义取值） ---------------- */
const detailVisible = ref(false);
const detailRow = ref<Record<string, unknown> | null>(null);
const detailTitle = ref('');
function openDetail(row: Record<string, unknown>) {
  detailRow.value = row;
  const nameCol = columns.value.find(c => c.link);
  detailTitle.value = nameCol ? String(nameCol.render?.(row) ?? row[nameCol.prop] ?? '') : '详情';
  detailVisible.value = true;
}

/* ---------------- A3 本地 CSV 导出（先筛后导，最多 1000 行） ---------------- */
const exporting = ref(false);
const exportVisible = ref(false);
const exportKeyword = ref('');
const exportFilters = reactive<Record<string, string>>({});
const exportCount = ref(0);
const exportRows = ref<Record<string, unknown>[]>([]);
const exportCounting = ref(false);
let exportCountTimer: number | undefined;

function csvCell(v: unknown): string {
  const s = String(v ?? '');
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

async function loadExportList() {
  const local = FILTER_TABS.includes(active.value);
  const r = await fetchTab(active.value, {
    page: 1,
    pageSize: 1000,
    keyword: local ? '' : exportKeyword.value.trim()
  });
  return local ? applyFilters(r.list, exportKeyword.value, exportFilters) : r.list;
}

function scheduleExportCount(delay = 250) {
  if (exportCountTimer) window.clearTimeout(exportCountTimer);
  exportCountTimer = window.setTimeout(countExport, delay);
}

async function countExport() {
  exportCounting.value = true;
  try {
    const list = await loadExportList();
    exportCount.value = list.length;
    exportRows.value = list.slice(0, 8);
  } catch {
    exportCount.value = 0;
    exportRows.value = [];
  } finally {
    exportCounting.value = false;
  }
}

function openExport() {
  exportKeyword.value = query.keyword ?? '';
  Object.keys(exportFilters).forEach(k => delete exportFilters[k]);
  exportVisible.value = true;
  scheduleExportCount(0);
}

watch(exportKeyword, () => scheduleExportCount());
watch(exportFilters, () => scheduleExportCount(), { deep: true });

async function exportCsv() {
  exporting.value = true;
  try {
    const list = await loadExportList();
    const cols = columns.value;
    const head = cols.map(c => csvCell(c.label)).join(',');
    const body = list.map(row => cols.map(c => csvCell(c.render ? c.render(row) : (row[c.prop] ?? ''))).join(','));
    const csv = '\uFEFF' + [head, ...body].join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    const tabLabel = TABS.find(t => t.key === active.value)?.label ?? active.value;
    a.download = `基础数据-${tabLabel}-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
    ElMessage.success(`已导出 ${list.length} 条`);
    exportVisible.value = false;
  } finally {
    exporting.value = false;
  }
}
</script>

<template>
  <div class="page-head">
    <h1>基础数据</h1>
    <div class="actions">
      <el-button type="primary" plain :loading="exporting" @click="openExport">
        <ZkIcon name="download" :size="15" style="margin-right: 4px" />导出 CSV
      </el-button>
      <!-- ⚠️ 院系不提供批量删除：el-table 树形勾选父行会级联勾选全部子孙（探针实测：点 1 行 → 选中整棵树
           → 5 个叶子部门被连带软删）。树形域语义复杂且后端对「有下级/有用户」本就拒绝，批量无收益纯风险。 -->
      <el-button v-if="canRemove && active !== 'dept' && selectionRows.length" style="color: var(--error)" @click="doBatchDelete">
        <ZkIcon name="trash-2" :size="15" style="margin-right: 4px" />删除所选（{{ selectionRows.length }}）
      </el-button>
      <el-button v-if="canAdd" type="primary" @click="openCreate">
        <ZkIcon name="plus" :size="15" style="margin-right: 4px" />新增
      </el-button>
    </div>
  </div>

  <div class="toolbar">
    <span class="pilltabs">
      <span
        v-for="t in TABS"
        :key="t.key"
        class="pill"
        :class="{ active: active === t.key }"
        @click="switchTab(t.key)"
        >{{ t.label }}</span
      >
    </span>
    <div class="right">
      <el-input v-model="query.keyword" placeholder="关键词" clearable style="width: 180px" @keyup.enter="onSearch" @clear="onSearch" />
      <el-button text @click="onSearch">查询</el-button>
      <el-button text @click="resetQuery">重置</el-button>
      <!-- A4 列设置：名称列锁定显示，其余列显隐记忆到 localStorage -->
      <el-popover placement="bottom-end" :width="200" trigger="click">
        <template #reference>
          <el-button text circle title="列设置"><ZkIcon name="settings" :size="16" /></el-button>
        </template>
        <div class="col-set">
          <div class="small muted" style="margin-bottom: 6px">显示列（名称列固定显示）</div>
          <el-checkbox
            v-for="c in columns"
            :key="c.prop"
            :model-value="c.link || !(hiddenCols[active] ?? []).includes(c.prop)"
            :disabled="c.link"
            @change="(v: any) => toggleCol(c.prop, Boolean(v))"
            >{{ c.label }}</el-checkbox
          >
          <div style="margin-top: 8px; text-align: right">
            <el-button text size="small" @click="resetCols">恢复默认</el-button>
          </div>
        </div>
      </el-popover>
    </div>
  </div>

  <!-- 筛选条（FILTER_TABS 前端本地过滤；仅 school 不开放。改任意下拉即查询并回第一页） -->
  <div v-if="activeFilterDefs.length" class="filter-bar">
    <span class="small muted">筛选</span>
    <el-select
      v-for="d in activeFilterDefs"
      :key="d.prop"
      :model-value="filters[active]?.[d.prop] ?? ''"
      :placeholder="'全部' + d.label"
      clearable
      style="width: 132px"
      @change="(v: unknown) => setFilter(d.prop, String(v ?? ''))"
    >
      <el-option :label="'全部' + d.label" value="" />
      <el-option v-for="o in filterOptions(d)" :key="o.value" :label="o.label" :value="o.value" />
    </el-select>
  </div>

  <!-- 已生效的筛选条件 chips（课程总览页同款交互）：可逐个移除，「清空全部」一键重置 -->
  <div v-if="activeChips.length" class="filter-chips">
    <span class="chips-label">已筛选</span>
    <span v-for="c in activeChips" :key="c.prop" class="chip">
      {{ c.label }}：{{ c.text }}
      <a class="chip-x" href="javascript:void(0)" title="移除该条件" @click="setFilter(c.prop, '')">×</a>
    </span>
    <a class="chips-clear" href="javascript:void(0)" @click="clearFilters">清空全部</a>
  </div>

  <!-- 旧运行包警示：主键被 JSON.parse 截断，写路径不可用（能力检测，换包后自动消失） -->
  <div v-if="idsCorrupted" class="ids-warn">
    <strong>编辑 / 删除暂不可用：</strong>当前运行包版本过低，请升级后端后使用；列表查看不受影响。
  </div>

  <div class="card">
    <el-table
      ref="tableRef"
      v-loading="loading"
      :data="rows"
      style="width: 100%"
      max-height="calc(100vh - 360px)"
      :row-key="active === 'dept' ? 'deptId' : undefined"
      :tree-props="active === 'dept' ? { children: 'children' } : undefined"
      default-expand-all
      @selection-change="onSelectionChange"
    >
      <!-- 批量删除选择列（A1 序号列 + A5 首列冻结） -->
      <el-table-column v-if="canRemove && active !== 'dept'" type="selection" width="42" align="center" fixed="left" />
      <el-table-column type="index" label="#" width="56" align="center" fixed="left" />
      <el-table-column v-for="c in visibleColumns" :key="c.prop" :label="c.label" :prop="c.prop" min-width="130" :align="c.align" :fixed="c.link ? 'left' : undefined">
        <template #default="{ row }">
          <span v-if="c.badge" class="badge" :class="c.badge(row)">{{ c.render ? c.render(row) : row[c.prop] }}</span>
          <a v-else-if="c.link" class="name-link" href="javascript:void(0)" @click="openDetail(row)">{{ c.render ? c.render(row) : (row[c.prop] ?? '—') }}</a>
          <span v-else>{{ c.render ? c.render(row) : (row[c.prop] ?? '—') }}</span>
        </template>
      </el-table-column>
      <el-table-column v-if="canEdit || canRemove" label="操作" width="150" align="right" fixed="right">
        <template #default="{ row }">
          <el-button v-if="canEdit" text size="small" :disabled="idsCorrupted" @click="openEdit(row)">编辑</el-button>
          <el-button v-if="canRemove" text size="small" style="color: var(--error)" :disabled="idsCorrupted" @click="doDelete(row)">删除</el-button>
        </template>
      </el-table-column>
      <template #empty>
        <div class="muted small" style="padding: 18px 0">
          <!-- 空态优先级：有筛选/关键词时先说「没匹配」（0 行是筛出来的，说「暂无数据」会误导），
               无条件 0 行才落到各 tab 的数据源说明 -->
          <template v-if="query.keyword || hasActiveFilters">没有匹配当前{{ query.keyword ? '关键词' : '筛选条件' }}的记录</template>
          <template v-else-if="active === 'teacher' || active === 'student'">暂无数据</template>
          <!-- 学校为空是最危险的空态：建课会直接 422，且没有学校就没有归属根 -->
          <template v-else-if="active === 'school'">
            还没有学校，先新增一所；创建后不建议删除，下线请改用停用。
            <el-button v-if="canAdd" text type="primary" size="small" @click="openCreate">去新增</el-button>
          </template>
          <template v-else>
            暂无数据
            <el-button v-if="canAdd" text type="primary" size="small" @click="openCreate">去新增</el-button>
          </template>
        </div>
      </template>
    </el-table>

    <div class="between" style="padding: 12px 16px">
      <span class="small muted">
        共 {{ total }} 条记录<template v-if="hasActiveFilters || query.keyword">（已按当前条件过滤）</template>
      </span>
      <el-pagination
        v-if="active !== 'dept'"
        v-model:current-page="query.page"
        v-model:page-size="query.pageSize"
        :total="total"
        :page-sizes="[10, 20, 50]"
        layout="prev, pager, next"
        @current-change="fetchList"
      />
    </div>
  </div>

  <!-- 导出 CSV：先筛后导 -->
  <el-dialog draggable v-model="exportVisible" title="导出 CSV" width="760px">
    <el-form label-width="88px" label-position="left">
      <el-form-item label="关键词">
        <el-input v-model="exportKeyword" placeholder="名称 / 编码 / 账号" clearable />
      </el-form-item>
      <el-form-item v-for="d in activeFilterDefs" :key="d.prop" :label="d.label">
        <el-select
          v-model="exportFilters[d.prop]"
          clearable
          filterable
          style="width: 100%"
          :placeholder="'全部' + d.label"
        >
          <el-option :label="'全部' + d.label" value="" />
          <el-option v-for="o in filterOptions(d)" :key="o.value" :label="o.label" :value="o.value" />
        </el-select>
      </el-form-item>
    </el-form>
    <el-table v-if="exportRows.length" :data="exportRows" size="small" max-height="260" style="width: 100%; margin-top: 4px">
      <el-table-column v-for="c in columns" :key="c.prop" :label="c.label" :prop="c.prop" min-width="120" show-overflow-tooltip>
        <template #default="{ row }">{{ c.render ? c.render(row) : (row[c.prop] ?? '—') }}</template>
      </el-table-column>
    </el-table>
    <div class="row between" style="margin-top: 8px">
      <span class="small muted">{{ exportCounting ? '统计中…' : `共 ${exportCount} 条` }}</span>
    </div>
    <template #footer>
      <el-button @click="exportVisible = false">取消</el-button>
      <el-button type="primary" :loading="exporting" :disabled="!exportCount || exportCounting" @click="exportCsv">
        导出
      </el-button>
    </template>
  </el-dialog>

  <!-- A2 只读详情抽屉：字段取自当前 tab 的列定义（render 后的业务语言） -->
  <el-drawer v-model="detailVisible" :title="detailTitle" size="420px">
    <div v-if="detailRow" class="detail-list">
      <div v-for="c in columns" :key="c.prop" class="detail-item">
        <span class="detail-label">{{ c.label }}</span>
        <span v-if="c.badge" class="badge" :class="c.badge(detailRow)">{{ c.render ? c.render(detailRow) : detailRow[c.prop] }}</span>
        <span v-else>{{ c.render ? c.render(detailRow) : (detailRow[c.prop] ?? '—') }}</span>
      </div>
      <div v-if="detailRow.remark" class="detail-item">
        <span class="detail-label">备注</span><span>{{ detailRow.remark }}</span>
      </div>
      <div v-if="detailRow.createTime" class="detail-item">
        <span class="detail-label">创建时间</span><span>{{ detailRow.createTime }}</span>
      </div>
    </div>
  </el-drawer>

  <el-dialog draggable v-model="formVisible" :title="formMode === 'create' ? '新增' : '编辑'" width="440px">
    <el-form label-width="88px" label-position="left">
      <el-form-item v-for="f in currentFields" :key="f.prop" :label="f.label" :required="f.required">
        <el-select v-if="f.type === 'select'" v-model="form[f.prop]" style="width: 100%">
          <el-option v-for="o in f.options" :key="o.value" :label="o.label" :value="o.value" />
        </el-select>
        <el-date-picker
          v-else-if="f.type === 'date'"
          v-model="form[f.prop]"
          type="date"
          value-format="YYYY-MM-DD"
          style="width: 100%"
        />
        <el-input-number v-else-if="f.type === 'number'" v-model="form[f.prop]" style="width: 100%" />
        <el-input v-else v-model="form[f.prop]" />
      </el-form-item>
      <!-- 学期周数：起止日期派生（只读）。term 表没有周数列，要改只能改起止日期 -->
      <el-form-item v-if="active === 'term'" label="学期周数">
        <div class="term-weeks">
          <span class="tw-val">{{ termWeeksText }}</span>
          <span class="tw-tip">自动推算，只读</span>
        </div>
      </el-form-item>

      <!-- 教学周设置（2026-12-11 从「系统配置」迁入）：全局默认，所有学期共用，
           与上面按日期推算的学期周数不是一回事——排课/建课按它带出周数上限 -->
      <template v-if="active === 'term'">
        <el-divider content-position="left">教学周设置（全局）</el-divider>
        <div v-if="twProbe === 'probing'" class="small muted twk-state">正在读取教学周设置…</div>
        <div v-else-if="twProbe === 'absent'" class="twk-state twk-state-warn">
          当前后端暂不支持教学周设置。
        </div>
        <div v-else-if="twProbe === 'forbidden'" class="twk-state twk-state-warn">
          {{ twLoadError || '当前账号无教学周设置查看权限，请联系管理员授权。' }}
        </div>
        <div v-else v-loading="twLoading">
          <el-form-item label="起始教学周">
            <div class="twk-inline">
              <el-input-number v-model="twForm.weekFrom" :min="1" :max="25" :step="1" step-strictly style="width: 130px" :disabled="!canEditTeachingWeek" />
              <span class="small muted">从第几周开始算作第 1 个教学周</span>
            </div>
          </el-form-item>
          <el-form-item label="教学总周数">
            <div class="twk-inline">
              <el-input-number v-model="twForm.weekCount" :min="1" :max="30" :step="1" step-strictly style="width: 130px" :disabled="!canEditTeachingWeek" />
              <span class="small muted">学期共几周（1~30）</span>
            </div>
          </el-form-item>
          <el-form-item label="当前口径">
            <span class="twk-inline">
              第 {{ twForm.weekFrom }} ~ {{ twForm.weekFrom + twForm.weekCount - 1 }} 周
              <span
                class="badge badge-neutral"
                :title="twIsDefault ? 'biz_config 里还没有这两个键，显示的是后端缺省值' : '已写入 biz_config 的 teaching.week.from / teaching.week.count'"
                >{{ twIsDefault ? '系统缺省' : '已自定义' }}</span
              >
            </span>
          </el-form-item>
          <div class="twk-note">
            全局默认<span v-if="!canEditTeachingWeek">（当前账号只读）</span>。
          </div>
        </div>
      </template>
    </el-form>
    <template #footer>
      <el-button @click="formVisible = false">取消</el-button>
      <el-button type="primary" :loading="saving" @click="submitForm">保存</el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
/* 学期弹窗「总周数」派生行：主值大一号，说明小字换行 */
.term-weeks {
  display: flex;
  flex-direction: column;
  gap: 2px;
  line-height: 1.5;
}
.term-weeks .tw-val {
  font-size: 15px;
  font-weight: 600;
  color: var(--ink-900, #1f2937);
}
.term-weeks .tw-tip {
  font-size: 12px;
  color: var(--ink-400, #9aa3b2);
}

/* 学期弹窗内的「教学周设置」块（2026-12-11 从系统配置迁入）：
   弹窗只有 440px，数字框 + 说明文字一律允许换行，避免撑破 */
.twk-state {
  padding: 2px 0 6px;
  line-height: 1.6;
}
.twk-state-warn {
  font-size: 12px;
  color: var(--warning-strong, #8a5a00);
}
.twk-inline {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  line-height: 1.6;
}
/* 与 el-form 的 label-width（88px）对齐，说明文字不压到字段标签下面 */
.twk-note {
  padding-left: 88px;
  font-size: 12px;
  color: var(--ink-400, #9aa3b2);
  line-height: 1.6;
}

/* 编号 68：EP 分页器「当前页」实测是两层规则叠加——
   ① background-color: var(--el-color-primary)（桥接 = --brand-600 #0d9488）
   ② color: var(--el-pagination-hover-color)（默认又指回 --el-color-primary）
   ⇒ brand-600 字压 brand-600 底，纯函数对比 1.0（台账里记的 3.74 是按白底口径算的另一处）。
   确定性覆盖：--brand-700 底 + 白字 = 5.48:1（编号 42 对同一组色复算过 5.47），过 AA。
   只覆盖本页；analytics / courses / logs 同根因，全局修属共享样式批次，另行派单。 */
:deep(.el-pagination .el-pager li.is-active) {
  background-color: var(--brand-700);
  color: #fff;
}

/* 「查询/重置」两个文字按钮：EP 默认 .el-button+.el-button{margin-left:12px} 叠加 .right 的 gap:10px
   会变成 22px（课程总览页修过的同一处坑），归零交给 gap 管 */
.toolbar .right :deep(.el-button + .el-button) {
  margin-left: 0;
}

/* 8 个 tab pill + 搜索框一行放不下（1024/1080 视口实测溢出），允许换行；
   pill 胶囊组自身也可换行，避免在窄视口被压出容器 */
.toolbar {
  flex-wrap: wrap;
}
.toolbar .pilltabs {
  flex-wrap: wrap;
}

/* 旧包警示条 / 院系只读提示：用 warning 文字专用深阶保证 AA */
.ids-warn {
  border: 1px solid var(--warning);
  background: var(--warning-soft);
  color: var(--warning-strong);
  border-radius: var(--r-lg);
  padding: 10px 16px;
  font-size: 13px;
  margin-bottom: 16px;
}

/* A2 名称链接：主色加深一档保证白底对比度，hover 出下划线 */
.name-link {
  color: var(--brand-700);
  font-weight: 600;
  text-decoration: none;
  cursor: pointer;
}
.name-link:hover {
  text-decoration: underline;
}

/* 详情抽屉键值对 */
.detail-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.detail-item {
  display: flex;
  gap: 12px;
  font-size: 13px;
  line-height: 1.6;
}
.detail-label {
  flex: 0 0 76px;
  color: var(--ink-500);
}
.detail-item > span:last-child {
  color: var(--ink-900);
  word-break: break-all;
}

/* 筛选条（FILTER_TABS 前端本地过滤） */
.filter-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 12px;
}

/* 已生效筛选 chips（与课程总览页同款视觉） */
.filter-chips {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin: -6px 0 12px;
  padding: 0 2px;
}
.chips-label {
  font-size: 12px;
  color: var(--ink-400);
}
.chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 8px;
  border: 1px solid var(--brand-200);
  border-radius: 999px;
  background: var(--brand-50);
  color: var(--brand-700);
  font-size: 12px;
  line-height: 1.6;
}
.chip-x {
  color: var(--brand-600);
  text-decoration: none;
  font-size: 13px;
  line-height: 1;
}
.chip-x:hover {
  color: var(--error);
}
.chips-clear {
  font-size: 12px;
  color: var(--ink-500);
  text-decoration: none;
}
.chips-clear:hover {
  color: var(--brand-600);
  text-decoration: underline;
}

/* 列设置弹层 */
.col-set {
  display: flex;
  flex-direction: column;
}
</style>
