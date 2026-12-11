<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';
import type { FormInstance, FormRules, TableInstance } from 'element-plus';
import ZkIcon from '@/components/ZkIcon.vue';
import {
  createUser,
  deleteUser,
  downloadImportTemplate,
  exportUsers,
  getUserFootprint,
  importUsers,
  listDeptTree,
  listUsers,
  resetUserPassword,
  updateUser,
  updateUserStatus
} from '@/api/admin/users';
import type { DeptNodeVo } from '@/api/admin/users';
import { listClasses, listMajors } from '@/api/admin/basicdata';
import {
  getTeacherCapabilities,
  revokeTeacherCapability,
  saveTeacherCapabilities,
  type TeacherCapabilityVo
} from '@/api/admin/capabilities';
import { listCourses } from '@/api/admin/courses';
import type { AdminCourseVo } from '@/api/admin/courses';
import type { AdminUserVo, Clazz, FootprintVo, ImportResultVo, Major, UserSaveBo } from '@/types/admin';
import { useUserStore } from '@/store/user';

/* ---------------- 词典 ---------------- */
const route = useRoute();

const ROLE_LABEL: Record<string, string> = {
  admin: '管理员',
  teacher: '教师',
  student: '学生',
  common: '普通用户'
};
const ROLE_BADGE: Record<string, string> = {
  admin: 'badge-info',
  teacher: 'badge-brand',
  student: 'badge-success',
  common: 'badge-neutral'
};
/** 筛选器用的角色词典（口径取自演示库实际存在的 roleKey）。
 *  ★ 2026-12-09 业主口径：去掉「普通用户（common）」。
 *    现网 `sys_user_role` 里 role_id=2 的绑定数为 **0**，没有一个人是这个角色；
 *    留在下拉里只会让人以为系统里有一类「普通用户」账号（那是若依 demo 的通用角色）。
 *    数据侧不动（role 2 仍在表里），只是不再作为筛选项暴露。 */
const ROLE_OPTIONS = [
  { value: '', label: '全部角色' },
  { value: 'admin', label: '管理员' },
  { value: 'teacher', label: '教师' },
  { value: 'student', label: '学生' }
];

/** 状态下拉选项（若依字典 sys_normal_disable：'0'=启用、'1'=停用；与列表徽标同一口径） */
const STATUS_OPTIONS = [
  { value: '', label: '全部状态' },
  { value: '0', label: '启用' },
  { value: '1', label: '停用' }
];

/* ---------------- 列表 ---------------- */
const loading = ref(false);
const rows = ref<AdminUserVo[]>([]);
const total = ref(0);
/**
 * 列表加载失败态（P1-1）。
 * 原实现 fetchList 只有 try/finally、没有 catch ⇒ 接口一挂，rows 保持空数组，
 * 页面照常渲染成「暂无数据 + 共 0 条记录」，屏幕上「后端挂了」和「这个学校真的没账号」
 * 长得一模一样、都零报错（CDP 断网实测复现）。request.ts 那条 toast 3 秒就没了，
 * 用户回头看页面仍然是空表 ⇒ 必须在页面里留下一个不会自己消失的痕迹。
 * 存文案而不是布尔：无数据(空态) / 取数失败(错误态) / 加载中 是三件事，要各自画出来。
 */
const loadError = ref('');
const query = reactive({ page: 1, pageSize: 20, keyword: '', roleKey: '', status: '', deptId: undefined as string | undefined, majorId: undefined as string | undefined, clazzId: undefined as string | undefined, sortField: 'createTime', sortOrder: 'desc' as 'asc' | 'desc' });

/* ---------------- 院系候选（A6 / 编号 23）----------------
 * 10-26 起换成全量：后端选路线②（给 role 100 授 `system:dept:list`），前端接若依原生 GET /system/dept/list。
 * 旧实现是「拉前 200 条账号去重当候选」，账号总数一涨就有院系静默缺项，连同触顶提示一起删掉。
 *
 * ★ 候选范围取「学校根的子树」，不是整棵 sys_dept。后端 10-26 说明按 schoolId 过滤做不了
 *   （school 表无 dept_id、sys_dept 无 school_id、zhike_dev 无 DDL 权限），可落地的口径只有按根截 ancestors；
 *   基础数据页（乙线）按同一口径，两页候选集才一致。
 *   根不写死：拿 DEFAULT_DEPT_ID 在平铺返回里查自己的 ancestors —— "0" 即本身是根，
 *   "0,200" 这类取第一个非 0 节点，日后 200 挂到更上层时这里不用改。
 */
const deptOptions = ref<{ id: string; name: string }[]>([]);
/** 接口不通、或按子树筛完为空，都在浮层底部说明；「下拉是空的」不能只让人自己猜 */
const deptLoadFailed = ref(false);

/** 取某节点所在学校的根 id（一律 String() 归一：原生端点的 deptId 实测还是裸数字，日后加了注解也不用改这里） */
function schoolRootId(list: DeptNodeVo[], selfId: string): string {
  const self = list.find(d => String(d.deptId) === selfId);
  const chain = (self?.ancestors ?? '').split(',').map(s => s.trim()).filter(s => s && s !== '0');
  return chain.length ? chain[0] : selfId;
}

async function loadDeptOptions() {
  try {
    const res = await listDeptTree();
    const root = schoolRootId(res.list, DEFAULT_DEPT_ID);
    const inSchool = res.list.filter(
      d => String(d.deptId) === root || (d.ancestors ?? '').split(',').map(s => s.trim()).includes(root)
    );
    // ★ 2026-12-09：剔除两级噪声
    //   ① 学校根节点（「贵州大学」本身不是院系，选它等于不筛，留在下拉里只是重复维度）
    //   ② 教研室（现网 226/227/228 挂在学院下面，选「计算机软件教研室」其实是拿零散名单当院系）
    //   兜底：过滤后为空说明这棵树还没建学院，退回用全部节点，避免下拉直接空掉。
    const isTeachingOffice = (name?: string) => /教研室|教研组/.test(name || '');
    const colleges = inSchool.filter(
      d => String(d.deptId) !== root && !isTeachingOffice(d.deptName)
    );
    const picked = colleges.length ? colleges : inSchool;
    deptOptions.value = picked
      .map(d => ({ id: String(d.deptId), name: d.deptName }))
      .sort((a, b) => a.name.localeCompare(b.name, 'zh'));
    deptLoadFailed.value = !res.ok || deptOptions.value.length === 0;
  } catch {
    /* 候选拉不到不影响列表本身（request.ts 已提示），置失败态让浮层说清原因 */
    deptLoadFailed.value = true;
  }
}

/* ---------------- 专业 / 班级筛选（be-admin 新增的两个维度）----------------
 * 后端列表 SQL（AdminUserMapper.xml 68-76）已支持 e.major_id / e.clazz_id（school_id 仍在 SQL 里，
 * 但 2026-11-18 业主已把「学校」这个下拉去掉，前端不再传），
 * 但 10-26 运行包的 UserQueryBo 连这些字段都没有 ⇒ 参数被静默忽略：用户选了
 * 「软件 2401」列表却纹丝不动，还以为看到的就是那个班的人——静默失效比 403 更危险。
 * 进页做一次金丝雀探测：clazzId='-1'（不可能存在的班级主键）查 1 条——
 * 新包 ⇒ total=0（筛选真实生效）；旧包 ⇒ total=账号总数（>0）⇒ 两个下拉不渲染。
 */
const advFilterSupported = ref<boolean | null>(null);
const majorOptions = ref<Major[]>([]);
const clazzOptions = ref<Clazz[]>([]);
const advLoadFailed = ref(false);
/** ★ 2026-11-18 业主：「学校筛选不要了」 ⇒ 下拉与候选（listSchools）一并下线，
 *  只留专业/班级两个维度（院系走 sys_dept 树，见上）。 */
const advLoaded = { major: false, clazz: false };

async function probeAdvFilters() {
  try {
    const res = await listUsers({ page: 1, pageSize: 1, clazzId: '-1' });
    advFilterSupported.value = res.total === 0;
  } catch {
    /* 探测失败按旧包处理：宁可少给一个筛选，不给一个会撒谎的筛选 */
    advFilterSupported.value = false;
  }
}

/** 候选懒加载（首次展开下拉才拉）。一个域拉失败就全体置失败：两域同权限族（admin:schools:majors:classes:list），
 *  一个不通多半都不通，逐个报错只会刷两条一样的提示 */
async function loadAdvOptions(kind: 'major' | 'clazz') {
  if (advLoaded[kind] || advLoadFailed.value) return;
  try {
    if (kind === 'major') {
      const res = await listMajors({ page: 1, pageSize: 500 });
      majorOptions.value = res.list ?? [];
    } else {
      const res = await listClasses({ page: 1, pageSize: 500 });
      clazzOptions.value = res.list ?? [];
    }
    advLoaded[kind] = true;
  } catch {
    advLoadFailed.value = true;
  }
}

/** 专业按已选院系客户端过滤（Major.deptId 就是 sys_dept 外键），班级按已选专业过滤
 *  ——级联在前端收敛，不为联动多发一次请求；未选上级时展示全量 */
const majorChoices = computed(() =>
  query.deptId ? majorOptions.value.filter(m => String(m.deptId ?? '') === String(query.deptId)) : majorOptions.value
);
const clazzChoices = computed(() =>
  query.majorId ? clazzOptions.value.filter(c => String(c.majorId ?? '') === String(query.majorId)) : clazzOptions.value
);

/** 院系变了 ⇒ 已选专业/班级可能已不在其子树，级联清空（子级永不保留失去上级的值） */
function onDeptFilterChange() {
  query.majorId = undefined;
  query.clazzId = undefined;
  onSearch();
}
function onMajorFilterChange() {
  query.clazzId = undefined;
  onSearch();
}

const tableRef = ref<TableInstance>();

/** 勾选只在翻页时保留（跨页批量）。EP 的 reserve-selection 在 setData 时一律不裁选
    （store/index.mjs:35 只调 assertRowKey），换筛选或写操作后若不由调用方清空，
    批量启用/停用/删除就会打到不在屏幕上的账号 ⇒ 除 goPage 外全部按默认值清空勾选。 */
async function fetchList(keepSelection = false) {
  if (!keepSelection) tableRef.value?.clearSelection();
  loading.value = true;
  try {
    const res = await listUsers(query);
    // 排序已交服务端（sortField/sortOrder 随 query 发出）⇒ 这里不再页内排序，页内排序只能整当前页，
    // 跨页会各页自己重排一遍，正是 10-22 那句「跨页仍按后端默认序」承认过的缺陷。
    rows.value = res?.list ?? [];
    total.value = res?.total ?? 0;
    loadError.value = '';
  } catch {
    /* ★ P1-1：失败必须同时做三件事——清空 rows（不留上一次查询的残行，否则会显示"别的筛选的结果"）、
       把 total 归零（页码数跟着归零，不会留一个点不动的 /3 页）、落一条常驻错误文案。
       这里只吞异常不另弹 toast：request.ts 已弹过一次，重复弹会让同一故障看起来像两个问题。 */
    rows.value = [];
    total.value = 0;
    loadError.value = '列表加载失败：没有取到账号数据，可能是网络中断、后端服务未启动或登录状态已过期。';
  } finally {
    loading.value = false;
  }
}

/* ---------------- 自定义合并式分页器（‹ [页码] / N 页 | 跳转 ›，与课程审核页同款） ---------------- */
const pageCount = computed(() => Math.max(1, Math.ceil(total.value / query.pageSize)));
const pageInput = ref(1);
watch(
  () => query.page,
  (p) => { pageInput.value = p; },
  { immediate: true }
);
function goPage(n: number) {
  const target = Math.min(Math.max(1, Math.trunc(n) || 1), pageCount.value);
  if (target === query.page) { pageInput.value = target; return; }
  query.page = target;
  fetchList(true);
}

/** 表格「序号」列的序号：跨页连续（第 2 页从 21 起）。EP 默认每页从 1 重计，看不出这是全局第几行。 */
function rowIndex(i: number) {
  return (query.page - 1) * query.pageSize + i + 1;
}

function onSearch() {
  // 去首尾空格：粘贴「张三 」或表格复制来的账号名很常见，带着空格走 LIKE '% 张三 %' 实测 0 命中
  query.keyword = query.keyword.trim();
  query.page = 1;
  fetchList();
}

function resetQuery() {
  query.keyword = '';
  query.roleKey = '';
  query.status = '';
  query.deptId = undefined;
  query.majorId = undefined;
  query.clazzId = undefined;
  query.page = 1;
  query.sortField = 'createTime';
  query.sortOrder = 'desc';
  // 表头箭头要跟数据一致：clearSort 会派发一次 sort-change（order=null），
  // 下面 onSortChange 的「已是默认态就直接返回」那条拦住它，避免多打一次接口。
  tableRef.value?.clearSort();
  fetchList();
}

/**
 * 可排序列的口径（后端 10-27 已追认，编号 12 结案）：参数名 sortField + sortOrder（值 asc/desc）。
 * 白名单是 username/nickName/deptName/status/createTime/loginDate（AdminAccountServiceImpl.java:94-97），
 * 名单外的字段 WARN 后回落默认序、不报错；本页只开放**实测确认过的四列**，别猜。
 * nickName/deptName 后端支持排序，但本页把两者放进「登录账号」列的副行、不是独立列 ⇒ 不挂箭头（挂了也没有可点表头）。
 */
const SORTABLE_FIELDS: Record<string, string> = { username: 'username', status: 'status', createTime: 'createTime', loginDate: 'loginDate' };

function onSortChange(prop: string, order: string | null) {
  const nextField = order && SORTABLE_FIELDS[prop] ? SORTABLE_FIELDS[prop] : 'createTime';
  const nextOrder = order === 'ascending' ? 'asc' : 'desc';
  // 第三次点击 = 取消态：数据回到默认序（createTime desc），但 EP 不会自己把箭头指回去，
  // 表头就变成「无箭头 + 有顺序」的误导状态（10:48 真浏览器复现：th 的 descending 类直接消失）。
  // sort() 会再派发一次 sort-change，被下面那条「已是目标态就返回」吃掉 ⇒ 不多发请求。
  if (!order) tableRef.value?.sort('createTime', 'descending');
  if (query.sortField === nextField && query.sortOrder === nextOrder) return;
  query.sortField = nextField;
  query.sortOrder = nextOrder;
  query.page = 1;
  fetchList();
}

/** ✕ 仅清关键字（不动角色筛选），与课程审核页口径一致 */
function clearKeyword() {
  query.keyword = '';
  query.page = 1;
  fetchList();
}

/* ---------------- 窄视口把三个筛选下拉收进「筛选」浮层 ----------------
 * 折行本身不裁切内容（实测溢出 0），但工具栏在 1366/1440 下折成两行、高 102px，
 * 把列表首屏往下推 ~44px。单行需要 左组固有宽 + 右组固有宽 + 间距 + 内边距，
 * 实测值见 style 里 .toolbar 那条注释 ⇒ 视口要到 ~1627px 才容得下，所以断点定在 1680px 以下启用浮层。
 * 只用 CSS 换容器、不复制一份下拉（两套下拉会各自记住弹层状态，筛选值虽然同源但维护成本翻倍）；
 * 浮层里改筛选 = 走同一个 onSearch，切换断点不丢值。
 */
const FILTER_BREAKPOINT = 1680;
const compactFilter = ref(false);
const filterPanelOpen = ref(false);
const filterHostRef = ref<HTMLElement>();
let filterMql: MediaQueryList | null = null;

/** 已生效的筛选条件数（关键词不算：它有自带的 ✕ 和独立视觉位置）。
    用 truthy 而不是 `!== ''`：EP 的 clearable 清空时发的是 undefined，按空串比会把已清掉的筛选计进徽标。 */
const filterCount = computed(
  () =>
    [query.roleKey, query.status].filter(Boolean).length +
    [query.deptId, query.majorId, query.clazzId].filter(v => v != null).length
);

function toggleFilterPanel() {
  filterPanelOpen.value = !filterPanelOpen.value;
}
/** 点浮层与开关按钮之外任意处即收起（用捕获阶段，先于浮层内控件的 click，才能靠 contains 判边界）。
    ★ EP 的下拉面板被传送到 body，不在 .filter-host 里 ⇒ 不加这条例外，选完一个筛选就会被当成「点外面」
      把整个浮层收掉（实测到：选「学生」后浮层关闭，想再加一个状态筛选得重开）。
      浮层开着时能出现在屏幕上的 popper 只可能是它自己的三个下拉，所以按 .el-popper 整类放行是安全的。 */
function onDocClick(event: MouseEvent) {
  const host = filterHostRef.value;
  if (!host) return;
  const target = event.target as HTMLElement | null;
  if (typeof target?.closest === 'function' && target.closest('.el-popper')) return;
  if (!host.contains(target)) filterPanelOpen.value = false;
}
function syncCompactFilter(matches: boolean) {
  compactFilter.value = matches;
  if (!matches) filterPanelOpen.value = false;
}
function onFilterBreakpoint(e: MediaQueryListEvent) {
  syncCompactFilter(e.matches);
}

onMounted(() => {
  filterMql = window.matchMedia(`(max-width: ${FILTER_BREAKPOINT - 1}px)`);
  syncCompactFilter(filterMql.matches);
  filterMql.addEventListener('change', onFilterBreakpoint);
});
onUnmounted(() => {
  filterMql?.removeEventListener('change', onFilterBreakpoint);
  document.removeEventListener('click', onDocClick, true);
});
watch(filterPanelOpen, (open) => {
  document.removeEventListener('click', onDocClick, true);
  if (open) document.addEventListener('click', onDocClick, true);
});

/**
 * 快速建档入口（ZH-0025，2026-12-09）。
 * 「学生管理 / 教师管理」页是只读的（后端只有 profile GET），建档能力在本页；
 * 那两页的「新增 / 批量导入」按钮会带 `?roleKey=student&open=create|import` 跳过来，
 * 这里直接把弹窗打开并预置角色，省掉"进来还要再找一次按钮"。
 */
function applyQuickAction() {
  const open = route.query.open;
  if (typeof open !== 'string') return;
  if (open === 'create') {
    openCreate();
    const rk = typeof route.query.roleKey === 'string' ? route.query.roleKey : '';
    if (rk === 'teacher' || rk === 'student') form.role = rk;
  } else if (open === 'import') {
    openImport();
  }
}

onMounted(() => {
  // 角色成员反查入口：/admin/accounts?roleKey=teacher（来自角色管理页成员数点击）
  const v = route.query.roleKey;
  if (typeof v === 'string') query.roleKey = v;
  fetchList();
  loadDeptOptions();
  probeAdvFilters();
  applyQuickAction();
});

/** 已挂载期间入口参数变化（如角色页再点另一角色）→ 同步筛选 */
watch(
  () => route.query.roleKey,
  (v) => {
    if (typeof v === 'string' && v !== query.roleKey) {
      query.roleKey = v;
      query.page = 1;
      fetchList();
    }
  }
);

/** 若依字典 sys_normal_disable：'0' 正常/启用，'1' 停用；统一转字符串比较，兼容后端返回数字 */
const statusLabel = (s: unknown) => (String(s) === '0' ? '启用' : '停用');
const statusBadge = (s: unknown) => (String(s) === '0' ? 'badge-success' : 'badge-neutral');

function rolesText(row: AdminUserVo) {
  // 去重：演示库存在两个角色共用 role_key='admin'（role_id 1/100），不去重会显示「管理员、管理员」
  const keys = [...new Set(row.roleKeys ?? [])];
  if (!keys.length) return '—';
  return keys.map(k => ROLE_LABEL[k] ?? k).join('、');
}
function primaryRoleKey(row: AdminUserVo) {
  return (row.roleKeys ?? [])[0] ?? 'common';
}

/** 学生账号才有班级（教师/管理员 biz_user_ext 无 clazz_id） */
const isStudentRow = (row: AdminUserVo) => (row.roleKeys ?? []).includes('student');

/** 详情里的班级名：优先后端冗余的 `class_name`（建档快照，改名/软删后仍是历史原名）；
 *  旧包没下发该字段时退到已经加载过的班级候选映射，最后才给破折号。 */
function clazzText(row: AdminUserVo) {
  if (row.className) return String(row.className);
  const hit = clazzOptions.value.find(c => String(c.clazzId) === String(row.clazzId ?? ''));
  return hit?.clazzName ? String(hit.clazzName) : '—';
}

/* ---------------- 超级管理员保护 ----------------
 * 若依口径：userId=1 为超管，后端停用/删除均拒绝（checkUserAllowed）。
 * 前端按用户拍板锁死其行操作，防止误操作产生「显示学生徽标的超管」这类误导展示。
 * ★ 编号 26：后端 10-26 起把 userId 下发成 19 位字符串（`@JsonFormat(shape=STRING)`），判定跟契约一起改字符串。
 *   留着 `=== 1` 的后果不是编译不过，而是恒为假 ⇒ 超管行不再被锁，删除/停用照发、后端照拒、前端照提示成功。
 */
const SUPER_ADMIN_ID = '1';
const isAdminUser = (row: AdminUserVo) => row.userId === SUPER_ADMIN_ID;
const ADMIN_LOCK_TIP = '超级管理员受保护，不可操作（改密请用右上角「修改密码」）';

/* ---------------- 管理权收敛（用户拍板 10-19）----------------
 * 其他管理员与 admin 权限拉平（数据层 role 100 已挂全菜单），
 * 但「管理员账号」的增改只有超管可以做：非超管不能新增管理员角色账号、不能编辑其他管理员。
 * 当前用户是否超管 = permissions 含 *:*:*（若依 userId==1 硬编码的唯一标记）。
 */
const userStore = useUserStore();
/** 是否超管。走 store 的 hasPermi（口径集中在 store/user.ts 一处），
 *  与手写 permissions.includes('*:*:*') 语义等价——这样 hasPermi 在本页有真实调用点，
 *  后端日后调整超管判定时只改 store 一个文件。 */
const isSuperAdmin = computed(() => userStore.hasPermi('*:*:*'));
/** 行是否为管理员角色账号 */
const isAdminRow = (row: AdminUserVo) => (row.roleKeys ?? []).includes('admin');
const ADMIN_EDIT_TIP = '只有超级管理员可以添加或编辑管理员账号';
const ADMIN_RESET_TIP = '只有超级管理员可以重置管理员密码（改自己的密码请用右上角「修改密码」）';
/** 行操作锁：超管保护 或 非超管管理管理员角色账号。
 *  ★ 不豁免"自己"：10-19 版曾放过自己行（当时设想平台管理员可以改自己的资料），
 *  但后端护栏后来收紧为无例外——2026-10-29 用幂等请求实测（对自身 update 与 toggleStatus
 *  分别回「只有超级管理员可以编辑/停用或启用管理员账号」），前端放开只是让用户点了必 403。
 *  平台管理员改自己资料的正确路径=右上角「修改密码」；昵称等资料需超管代改（产品口径如需
 *  放开"自己改自己资料"，应改后端护栏并在两端同时放开，不能前端单边先放）。 */
function opLockTip(row: AdminUserVo): string | null {
  if (row.userId === SUPER_ADMIN_ID) return ADMIN_LOCK_TIP;
  if (!isSuperAdmin.value && isAdminRow(row)) return ADMIN_EDIT_TIP;
  return null;
}
/** 重置密码专用锁（用户拍板 10-19 16:00）：非超管对管理员角色的行一律不可重置，含自己的行（自己改密走右上角「修改密码」） */
function resetLockTip(row: AdminUserVo): string | null {
  if (row.userId === SUPER_ADMIN_ID) return ADMIN_LOCK_TIP;
  if (!isSuperAdmin.value && isAdminRow(row)) return ADMIN_RESET_TIP;
  return null;
}
/** 编辑/新增时表单里可用的角色选项（编号 24 + A5）：
 *  · 非超管不给「管理员」；
 *  · `common`（普通用户）已从表单候选下架 —— 后端 `IMPORT_ALLOWED_ROLES` 只认 teacher/student/admin
 *    （AdminAccountServiceImpl.java:87），而且实测连手工新建发 common 也回 code=500（`resolveRoleIds` 拒授框架内置角色），
 *    给一个必然报错的取值没有意义；筛选器与徽标映射仍保留 common，存量 common 账号照样能筛出来、照样显示。
 *  · 编辑态把该行**全部**原角色补回候选（A5）：一是 common 这类已下架值要能显示原样，
 *    二是多角色账号补回全部才不会让提示里的角色在下拉里找不到。 */
const formRolesOriginal = ref<string[]>([]);
const roleOptionsForForm = computed(() => {
  const all = ROLE_OPTIONS.filter(x => x.value && x.value !== 'common');
  const list = isSuperAdmin.value ? all : all.filter(x => x.value !== 'admin');
  const missing = formRolesOriginal.value.filter(k => k && !list.some(x => x.value === k));
  if (!missing.length) return list;
  return [...list, ...missing.map(k => ({ value: k, label: ROLE_LABEL[k] ?? k }))];
});
/** 该账号原有多于一个角色时的提示文案（A5：单选是 10-19 拍板，但后端契约是数组，静默降级必须说出来） */
const multiRoleHint = computed(() => {
  const keys = formRolesOriginal.value;
  if (formMode.value !== 'edit' || keys.length < 2) return '';
  return `该账号原有 ${keys.length} 个角色（${keys.map(k => ROLE_LABEL[k] ?? k).join('、')}），本页角色为单选，保存后只保留所选的那一个`;
});

/* ---------------- 新增 / 编辑 ---------------- */
const formVisible = ref(false);
const formMode = ref<'create' | 'edit'>('create');
const saving = ref(false);
/** 新增账号默认落在的院系（演示库 200=示例大学）；A2 起这个值在弹窗里可选可改。
 *  写成字符串字面量：契约里 UserSaveBo.deptId 是 string，且这个值同时是「学校根」的查找入口（见 schoolRootId），
 *  集中在这一个常量里，赋值点不再各自 String()。 */
const DEFAULT_DEPT_ID = '200';
/** 表单模型（含单选角色，提交时包成后端要求的 roleKeys 数组） */
const form = reactive<{ username: string; nickName: string; email: string; phone: string; userNo: string; remark: string; role: string; userId?: string; deptId?: string | null }>({ username: '', nickName: '', email: '', phone: '', userNo: '', remark: '', role: '', userId: undefined, deptId: undefined });
const formRef = ref<FormInstance>();
/** 编辑超管时锁死角色下拉（双保险：行按钮已禁用，弹窗内再兜一层） */
const editingAdmin = computed(() => formMode.value === 'edit' && form.userId === SUPER_ADMIN_ID);
/** 学生/教师：登录账号 == 学号/工号（后端强校验），表单只留一个输入框 */
const isStuOrTea = computed(() => form.role === 'student' || form.role === 'teacher');

/* 表单校验（用户拍板 10-19，A3 起 nickName 的中文口径统一为「姓名」，与导入模板列头同词）：
   必填=登录账号/姓名/角色/工号学号；选填但格式校验=邮箱/手机号。错误以内联红字显示在输入框下方。 */
const EMAIL_RE = /^[\w.+-]+@[\w-]+(\.[\w-]+)+$/;
const PHONE_RE = /^1[3-9]\d{9}$/;
const baseRules: FormRules = {
  nickName: [{ required: true, message: '姓名为必填', trigger: 'blur' }],
  role: [{ required: true, message: '角色为必选', trigger: 'change' }],
  userNo: [{ required: true, message: '工号/学号为必填', trigger: 'blur' }],
  email: [{ pattern: EMAIL_RE, message: '邮箱格式不正确', trigger: 'blur' }],
  phone: [{ pattern: PHONE_RE, message: '手机号格式不正确', trigger: 'blur' }]
};
/** username 校验必须跟着角色走：学生/教师表单里登录账号框不渲染（账号=学号/工号，后端留空自动取号），
 *  若沿用静态 required，el-form 会拿看不见的空 username 拦下提交 —— 师生将永远保存不了（2026-11-12 修复）。 */
const formRules = computed<FormRules>(() => ({
  ...baseRules,
  username: isStuOrTea.value ? [] : [{ required: true, message: '登录账号为必填', trigger: 'blur' }]
}));
// 角色在师生 ⇄ 非师生间切换时，清掉 username 上残留的红字（规则已换，旧提示不再成立）
watch(isStuOrTea, () => formRef.value?.clearValidate('username'));

function openCreate() {
  formMode.value = 'create';
  // ★ 默认预选「学生」：本页新增主体是师生，打开即是「只填工号/学号」形态（登录账号框不出现）；
  //   要建管理员再手动切角色，切到非师生时登录账号框动态出现（watch 里同步清校验态）。
  //   原来 role:'' 会让 isStuOrTea=false ⇒ 弹窗先露出「登录账号」框，被误解成师生也要填两列（2026-11-12 用户截图反馈）。
  Object.assign(form, { username: '', nickName: '', email: '', phone: '', userNo: '', remark: '', role: 'student', userId: undefined, deptId: DEFAULT_DEPT_ID });
  formRolesOriginal.value = [];
  formRef.value?.clearValidate();
  formVisible.value = true;
}

function openEdit(row: AdminUserVo) {
  formMode.value = 'edit';
  Object.assign(form, {
    userId: row.userId,
    username: row.username,
    nickName: row.nickName,
    email: row.email ?? '',
    phone: row.phone ?? '',
    userNo: row.userNo ?? '',
    remark: row.remark ?? '',
    // A2：行原院系回填后可在弹窗里改；null（未入院系）如实带着，提交时省略该键即保持原值不变
    deptId: row.deptId || null,
    role: (row.roleKeys ?? [])[0] ?? 'common'
  });
  formRolesOriginal.value = [...(row.roleKeys ?? [])];
  formRef.value?.clearValidate();
  formVisible.value = true;
}

async function submitForm() {
  // 管理权收敛：非超管不能创建/提升为管理员角色（编辑管理员本人保持原角色不拦）
  if (!isSuperAdmin.value && form.role === 'admin' && !formRolesOriginal.value.includes('admin')) {
    ElMessage.warning(ADMIN_EDIT_TIP);
    return;
  }
  const ok = await formRef.value?.validate().catch(() => false);
  if (!ok) return;
  // 提交前去空白，保证格式口径一致
  form.username = form.username.trim();
  form.nickName = form.nickName.trim();
  form.userNo = form.userNo.trim();
  form.email = form.email.trim();
  form.phone = form.phone.trim();
  saving.value = true;
  try {
    // 后端 BO 收 roleKeys 数组（若依 sys_user_role 关联表），单选包一层。
    // ★ 逐键显式列写（不用 {...form} 摊开）：form 里带 deptId: null 与前端专用的 role，
    //   摊开会污染契约类型；且「省略某个键」正是下面院系那条保原值的手法，必须能精确控制发什么。
    const payload: UserSaveBo = {
      userId: form.userId,
      username: form.username,
      nickName: form.nickName,
      email: form.email,
      phone: form.phone,
      userNo: form.userNo,
      remark: form.remark,
      roleKeys: [form.role]
    };
    if (formMode.value === 'create') {
      // A2：院系由弹窗里选（默认 200 示例大学）；|| 兜底只为防「下拉取不到候选」时发出去一个空值
      payload.deptId = form.deptId || DEFAULT_DEPT_ID;
      const res = await createUser(payload);
      ElMessage.success('新增成功');
      if (res?.tempPassword) {
        pwdMode.value = 'create';
        pwdTitle.value = '请转交给使用者';
        pwdResult.value = res.tempPassword;
        pwdVisible.value = true;
      }
    } else {
      // A2 + A1：编辑态院系下拉回填原值，用户改了就发新值；原本是「未入院系」(null) 且没选新院系 ⇒ 省略该键保持原样。
      // ★ 这里刻意**不提供**「主动摘掉院系」的选项：省略键 ≠ 跳过该列 —— 后端 AdminAccountServiceImpl:169 setDeptId(null)
      //   → SysUserMapper.xml:183 `<if test="deptId != 0">` 在 OGNL 下 null != 0 为真 ⇒ 照样执行 dept_id = NULL。
      //   所以对有院系的行发 null 会真的摘掉院系，而契约 UserSaveBo.deptId 类型是 `string`（不含 null），
      //   要支持这条高危动作得先改契约并让后端确认语义，不在本次范围内。
      // 旧代码一律发 200，会把「计算机学院(201)」等账号静默挪进「示例大学(200)」—— 这条由 A1 保原值挡掉。
      if (form.deptId != null) payload.deptId = form.deptId;
      else delete payload.deptId;
      // 编号 25 备注：编辑态已回填原值（列表接口现在带 remark），故此键始终如实发出 ——
      // 留空发空串即真清空（后端 SysUserMapper.xml:194 `<if test="remark != null">` 对空串成立，只有不发键才跳过该列）
      // 编辑时带原 userId（★ PUT /users 没有 path 段，userId 在 body 里）
      // 编辑时带原 userId（★ PUT /users 没有 path 段，userId 在 body 里）
      await updateUser(payload);
      ElMessage.success('保存成功');
    }
    formVisible.value = false;
    fetchList();
  } finally {
    saving.value = false;
  }
}

/* ---------------- Excel 导入 / 导出（B-7 / B-8 / B-8a） ---------------- */
const exporting = ref(false);
/** 后端把导出行数写死成 page=1 / pageSize=1000（AdminAccountServiceImpl.java:312-317 buildExportRows），
    超出部分静默少导、不报错 ⇒ 条数必须由前端在点导出时说清楚。 */
const EXPORT_MAX_ROWS = 1000;

function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/* ---------------- 导出弹窗：先筛选要导出的账号，再导出 ---------------- */
const exportVisible = ref(false);
const exportForm = reactive({
  keyword: '',
  roleKey: '',
  status: '',
  deptId: undefined as string | undefined,
  majorId: undefined as string | undefined,
  clazzId: undefined as string | undefined
});
const exportCount = ref<number | null>(null);
const exportRows = ref<AdminUserVo[]>([]);
const exportCounting = ref(false);
let exportCountTimer: number | undefined;

/** 导出按钮入参：只带有效筛选项 */
function exportParams() {
  return {
    keyword: exportForm.keyword.trim() || undefined,
    roleKey: exportForm.roleKey || undefined,
    status: exportForm.status || undefined,
    deptId: exportForm.deptId || undefined,
    majorId: exportForm.majorId || undefined,
    clazzId: exportForm.clazzId || undefined
  };
}

function scheduleExportCount(delay = 250) {
  if (exportCountTimer) window.clearTimeout(exportCountTimer);
  exportCountTimer = window.setTimeout(countExport, delay);
}

async function countExport() {
  exportCounting.value = true;
  try {
    const res = await listUsers({ page: 1, pageSize: 8, ...exportParams() });
    exportCount.value = res?.total ?? 0;
    exportRows.value = res?.list ?? [];
  } catch {
    exportCount.value = null;
    exportRows.value = [];
  } finally {
    exportCounting.value = false;
  }
}

function openExport() {
  exportForm.keyword = query.keyword;
  exportForm.roleKey = query.roleKey;
  exportForm.status = query.status;
  exportForm.deptId = query.deptId;
  exportForm.majorId = query.majorId;
  exportForm.clazzId = query.clazzId;
  if (exportForm.roleKey === 'admin' || exportForm.roleKey === 'teacher') {
    exportForm.majorId = undefined;
    exportForm.clazzId = undefined;
  }
  exportVisible.value = true;
  loadAdvOptions('major');
  loadAdvOptions('clazz');
  scheduleExportCount(0);
}

/** 管理员 / 教师没有专业与班级归属，只有学生按专业班级筛 */
const exportShowStudentFilters = computed(() => exportForm.roleKey === '' || exportForm.roleKey === 'student');

function onExportRoleChange() {
  if (!exportShowStudentFilters.value) {
    exportForm.majorId = undefined;
    exportForm.clazzId = undefined;
  }
}

function onExportDeptChange() {
  exportForm.majorId = undefined;
  exportForm.clazzId = undefined;
}

function onExportMajorChange() {
  exportForm.clazzId = undefined;
}

const exportMajorChoices = computed(() =>
  exportForm.deptId
    ? majorOptions.value.filter(m => String(m.deptId ?? '') === String(exportForm.deptId))
    : majorOptions.value
);
const exportClazzChoices = computed(() =>
  exportForm.majorId
    ? clazzOptions.value.filter(c => String(c.majorId ?? '') === String(exportForm.majorId))
    : clazzOptions.value
);

watch(
  () => [exportForm.keyword, exportForm.roleKey, exportForm.status, exportForm.deptId, exportForm.majorId, exportForm.clazzId],
  () => scheduleExportCount()
);

async function doExport() {
  if (exporting.value) return;
  const hit = exportCount.value ?? 0;
  if (!hit) {
    ElMessage.info('没有可导出的账号');
    return;
  }
  exporting.value = true;
  try {
    const blob = await exportUsers(exportParams());
    saveBlob(blob, `账号数据_${new Date().toISOString().slice(0, 10)}.xlsx`);
    if (hit > EXPORT_MAX_ROWS) {
      ElMessage.warning(
        `命中 ${hit} 条，单次最多导出 ${EXPORT_MAX_ROWS} 条，未导出 ${hit - EXPORT_MAX_ROWS} 条。`
      );
    } else {
      ElMessage.success(`已导出 ${hit} 条`);
    }
    exportVisible.value = false;
  } catch {
    /* 接口层已提示 */
  } finally {
    exporting.value = false;
  }
}

const importVisible = ref(false);
const importing = ref(false);
const importUpdateSupport = ref(false);
const importFile = ref<File | null>(null);
const importResult = ref<ImportResultVo | null>(null);

function openImport() {
  importFile.value = null;
  importResult.value = null;
  importUpdateSupport.value = false;
  importVisible.value = true;
}

function onFilePick(e: Event) {
  const input = e.target as HTMLInputElement;
  importFile.value = input.files && input.files[0] ? input.files[0] : null;
}

/**
 * 导入模板下载（P1-2）。
 * ★ 实测：后端进程重启后**第一次**请求 /import-template 用了 84.1 秒才返回 3,885 字节，
 *   之后三次分别是 0.107 / 0.069 / 0.084 秒 ⇒ 是冷启动开销，不是坏接口。
 *   但 request.ts 的 axios 超时上限是 30 秒 ⇒ 那一次点击在浏览器里**必然失败**。
 *   前端改不了超时（那是共享禁改点，已列 P2 交协调线），能做的是两件事：
 *   ① 给按钮一个 loading/文案态，避免用户以为没反应而连点；
 *   ② 失败时说清「这是慢、不是坏」并给出可操作下一步 —— 默认那句英文 Network Error 指导不了任何人。
 */
const tplLoading = ref(false);
async function onDownloadTemplate() {
  if (tplLoading.value) return;
  tplLoading.value = true;
  try {
    const blob = await downloadImportTemplate();
    saveBlob(blob, '账号导入模板.xlsx');
    ElMessage.success('模板已开始下载');
  } catch {
    // 不重复弹 request.ts 那条通用错误：这里给的是能直接照做的说法
    ElMessage.warning('模板没下载下来：后端刚启动时首次生成模板较慢（实测最慢约 84 秒），超过 30 秒会被判超时。请等一会儿再点一次；若反复失败，请让运维确认后端是否正常。');
  } finally {
    tplLoading.value = false;
  }
}

async function onSubmitImport() {
  if (!importFile.value) {
    ElMessage.warning('请先选择 .xlsx 文件');
    return;
  }
  importing.value = true;
  try {
    const r = await importUsers(importFile.value, importUpdateSupport.value);
    importResult.value = r;
    ElMessage.success(`导入完成：新建 ${r.created}，更新 ${r.updated}，跳过 ${r.skipped}，失败 ${r.failed}`);
    await fetchList();
  } catch {
    /* 已提示 */
  } finally {
    importing.value = false;
  }
}

/* ---------------- 启停 / 重置密码 / 删除 ----------------
 * ★ 这几处的确认框必须就地接住「取消」：ElMessageBox.confirm 在点取消/按 ESC 时是
 *   **reject** 的 Promise，事件处理函数里不 catch 会冒成 Vue 的
 *   「Unhandled error during execution of component event handler」（实测：停用一个账号
 *   再点取消 = 控制台 1 条 warn），把「0 控制台报错」的验收口径打掉。
 *   接口失败同理（request.ts 已弹过 ElMessage，这里吞掉即可，不重复提示）。
 */
async function toggleStatus(row: AdminUserVo) {
  const next = row.status === '0' ? '1' : '0';
  const ok = await ElMessageBox.confirm(`确定要${next === '0' ? '启用' : '停用'}账号「${row.username}」吗？`, '提示', { type: 'warning' }).catch(() => false);
  if (!ok) return;
  try {
    // ★ status 走 query
    await updateUserStatus(row.userId, next);
  } catch {
    return;
  }
  // 提示写明做了什么、对哪个账号（request.ts 只在失败时弹提示，成功这条由本页发，不会重复）
  ElMessage.success(`${next === '0' ? '已启用' : '已停用'}账号「${row.username}」`);
  fetchList();
}

const pwdVisible = ref(false);
const pwdResult = ref('');
const pwdTitle = ref('重置密码');
/** 口令弹窗的两条来源要分别给标题和正文：新建账号没有「原密码」，重置密码也不是「转交新口令」。
    标题原本只在新增分支改写、重置分支不回落 ⇒ 先新增再重置会沿用「请转交给使用者」（实测到）。 */
const pwdMode = ref<'create' | 'reset'>('reset');
const pwdLead = computed(() =>
  pwdMode.value === 'create'
    ? '已给该账号下发初始密码，请转交本人；对方首次登录时须改为自己设置的密码。'
    : '已重置为默认密码，原密码立即失效。对方首次登录时须修改为新密码。'
);
async function doResetPwd(row: AdminUserVo) {
  const ok = await ElMessageBox.confirm(`确定要重置账号「${row.username}」的登录密码吗？原密码将立即失效。`, '重置密码', { type: 'warning' }).catch(() => false);
  if (!ok) return;
  let res;
  try {
    res = await resetUserPassword(row.userId);
  } catch {
    return;
  }
  pwdResult.value = res?.tempPassword ?? '';
  pwdMode.value = 'reset';
  pwdTitle.value = '重置密码';
  pwdVisible.value = true;
}

/**
 * 复制临时口令。注意：不能直接在模板里写 navigator.clipboard ——
 * 模板表达式的作用域是组件实例，`navigator` 会被当成实例属性而取不到（vue-tsc 亦会报错）。
 */
async function copyText(text: string) {
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    ElMessage.success('已复制到剪贴板');
  } catch {
    // 兜底：clipboard API 不可用（非安全上下文/无权限）时走 execCommand
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      if (ok) { ElMessage.success('已复制到剪贴板'); return; }
      throw new Error('execCommand failed');
    } catch {
      ElMessage.warning('复制失败，请手动选中复制');
    }
  }
}

async function copyPwd() {
  await copyText(pwdResult.value);
}

async function doDelete(row: AdminUserVo) {
  const ok = await ElMessageBox.confirm(`确定要删除账号「${row.username}」吗？`, '删除账号', { type: 'warning', confirmButtonText: '删除' }).catch(() => false);
  if (!ok) return;
  try {
    await deleteUser(row.userId);
  } catch {
    return;
  }
  ElMessage.success('已删除');
  fetchList();
}

/**
 * 操作列「更多」下拉的分发。低频四项（足迹 / 重置密码 / 停用启用 / 删除）收进下拉后，
 * 列宽从 390px 降到实测值（见 style 里 .op-col 那条），1366 视口不必横向滚动就能看全「操作」列。
 * 锁定关系原样带过来：足迹不锁、重置密码走 resetLockTip、其余走 opLockTip。
 */
function onMoreCommand(cmd: string, row: AdminUserVo) {
  if (cmd === 'footprint') openFootprint(row);
  else if (cmd === 'reset') doResetPwd(row);
  else if (cmd === 'toggle') toggleStatus(row);
  else if (cmd === 'delete') doDelete(row);
  else if (cmd === 'capability') openCapability(row);
}

/* ---------------- 可授课程（会议 #10 · T-04 capability，2026-11-10） ----------------
 * 教师能上哪些课 = 智能排课/开课的教师候选约束来源。三口径：教研室默认/教师自设/管理员代设，
 * 本弹窗是管理员代设入口：读当前集合（GET）→ 勾选 → 保存。
 * ★ 2026-11-20 更正两处：
 *  1. GET 返回对象数组（capabilityId/courseId/…），旧代码 map(String) 会得到 "[object Object]"，
 *     打开弹窗原有勾选全丢 —— 按 courseId 取值。
 *  2. POST 是 INSERT IGNORE **追加**，不是整组覆盖 ⇒ 取消勾选必须按 capabilityId 逐条 DELETE。
 *     只发 POST 的话「取消勾选保存后仍在」是必然结果。
 *  权限点：admin:capabilities:add(3347)/:remove(3348)/:list(3387)。 */
const capVisible = ref(false);
const capSaving = ref(false);
const capLoading = ref(false);
const capTeacher = ref<AdminUserVo | null>(null);
const capCourses = ref<AdminCourseVo[]>([]);
const capSelected = ref<string[]>([]);
/** 打开时的原资格快照：POST 只增不删，撤销要靠 capabilityId */
const capOrig = ref<TeacherCapabilityVo[]>([]);

const isTeacherRow = (row: AdminUserVo) => (row.roleKeys ?? []).includes('teacher');

async function openCapability(row: AdminUserVo) {
  capTeacher.value = row;
  capSelected.value = [];
  capCourses.value = [];
  capOrig.value = [];
  capVisible.value = true;
  capLoading.value = true;
  const jobs: Promise<void>[] = [
    listCourses({ page: 1, pageSize: 500 })
      .then((res) => {
        capCourses.value = res?.list ?? [];
      })
      .catch(() => {
        capCourses.value = [];
      }),
    getTeacherCapabilities(row.userId)
      .then((list) => {
        const arr = Array.isArray(list) ? list.filter((c) => c && c.courseId != null) : [];
        capOrig.value = arr;
        capSelected.value = arr.map((c) => String(c.courseId));
      })
      .catch(() => {
        capOrig.value = [];
        capSelected.value = [];
      })
  ];
  await Promise.all(jobs);
  capLoading.value = false;
}

async function saveCapability() {
  if (!capTeacher.value) return;
  capSaving.value = true;
  try {
    const teacherId = capTeacher.value.userId;
    const before = new Set(capOrig.value.map((c) => String(c.courseId)));
    const after = new Set(capSelected.value.map(String));
    const toAdd = [...after].filter((id) => !before.has(id));
    const toRemove = capOrig.value.filter((c) => !after.has(String(c.courseId)));
    // 先加后删：中途失败时宁可多一门，也不要出现「旧的删了新的没加上」的空档
    if (toAdd.length) await saveTeacherCapabilities(teacherId, toAdd);
    if (toRemove.length) {
      // ★ 后端缺陷：唯一键 uk_teacher_course 不含 deleted，DELETE 是软删 ⇒ 撤销后加不回来。
      //   撤销属于破坏性动作，先确认。
      const names = toRemove.map((c) => c.courseName || String(c.courseId)).join('、');
      const go = await ElMessageBox.confirm(
        `将撤销 ${toRemove.length} 门可授课程：${names}。\n\n` +
          '注意：当前后端撤销后无法再次授予（已知缺陷），除非先修后端或改库。',
        '确认撤销可授课程',
        { type: 'warning', confirmButtonText: '仍然撤销', cancelButtonText: '取消' }
      ).catch(() => false);
      if (!go) {
        capSaving.value = false;
        return;
      }
      for (const c of toRemove) await revokeTeacherCapability(String(c.capabilityId));
    }
    ElMessage.success(
      toAdd.length || toRemove.length
        ? `已保存「${capTeacher.value.nickName}」的可授课程（新增 ${toAdd.length} 门、撤销 ${toRemove.length} 门）`
        : `「${capTeacher.value.nickName}」的可授课程没有变化`
    );
    capVisible.value = false;
  } catch {
    /* request.ts 已弹后端原话 */
  } finally {
    capSaving.value = false;
  }
}

/* ---------------- 批量启停 / 批量删除（循环调既有单条接口，后端护栏兜底） ---------------- */
const selectedRows = ref<AdminUserVo[]>([]);
const batchLoading = ref(false);

function onSelectionChange(rows: AdminUserVo[]) {
  selectedRows.value = rows;
}

type BatchKind = 'enable' | 'disable' | 'delete';
const BATCH_LABEL: Record<BatchKind, string> = { enable: '批量启用', disable: '批量停用', delete: '批量删除' };
// 三种动作的后果不一样，确认框中间那句必须跟着变（原本批量启用也写着「停用后立即踢下线」）
const BATCH_NOTE: Record<BatchKind, string> = {
  delete: '删除后不可恢复，',
  disable: '停用后立即踢下线，',
  enable: '启用后对方即可正常登录，'
};

async function runBatch(kind: BatchKind) {
  const rows = selectedRows.value;
  if (!rows.length) return;
  const admins = rows.filter(isAdminRow);
  const targets = rows.filter((r) => !isAdminRow(r));
  if (!targets.length) {
    ElMessage.warning('选中项均为管理员账号，仅超级管理员可操作，已取消');
    return;
  }
  const nameList = targets.map((r) => r.username).join('、');
  const verb = kind === 'delete' ? '删除' : kind === 'enable' ? '启用' : '停用';
  const confirmed = await ElMessageBox.confirm(
    `确定要${verb}以下 ${targets.length} 个账号吗？${BATCH_NOTE[kind]}该操作逐个生效。\n${nameList}` +
      (admins.length ? `\n（另有 ${admins.length} 个管理员账号已自动跳过）` : ''),
    BATCH_LABEL[kind],
    { type: 'warning', confirmButtonText: `确定${verb}` }
  ).catch(() => false);
  if (!confirmed) return;
  batchLoading.value = true;
  let ok = 0;
  const fails: string[] = [];
  try {
    for (const r of targets) {
      try {
        if (kind === 'delete') await deleteUser(r.userId);
        else await updateUserStatus(r.userId, kind === 'enable' ? '0' : '1');
        ok += 1;
      } catch (e) {
        fails.push(`${r.username}（${e instanceof Error ? e.message : '失败'}）`);
      }
    }
  } finally {
    batchLoading.value = false;
  }
  if (fails.length) {
    await ElMessageBox.alert(`成功 ${ok} 个，失败 ${fails.length} 个：\n${fails.join('\n')}`, '批量结果', { type: 'warning' });
  } else {
    ElMessage.success(`${BATCH_LABEL[kind]}完成：共 ${ok} 个`);
  }
  fetchList();
}

/* ---------------- 查看详情 ---------------- */
const detailVisible = ref(false);
const detailRow = ref<AdminUserVo | null>(null);
function openDetail(row: AdminUserVo) {
  detailRow.value = row;
  detailVisible.value = true;
  // 班级名兜底：后端正常会带 class_name（快照），万一旧包没带就拉一次班级候选来反查，
  // 否则详情里只能显示 id 或破折号。（候选只拉一次，已加载则不重复请求）
  if (isStudentRow(row) && !row.className && !clazzOptions.value.length) loadAdvOptions('clazz');
}

/* ---------------- F-1 账号足迹（登录记录 + 操作记录） ---------------- */
const fpVisible = ref(false);
const fpLoading = ref(false);
const fpTab = ref<'logins' | 'opers'>('logins');
const fpData = ref<FootprintVo | null>(null);

/** sys_oper_log.business_type → 中文 */
const BIZ_TYPES: Record<number, string> = {
  0: '其它', 1: '新增', 2: '修改', 3: '删除', 4: '授权',
  5: '导出', 6: '导入', 7: '强退', 8: '生成代码', 9: '清空'
};
function bizTypeLabel(t: number | undefined) {
  return t === undefined || t === null ? '其它' : BIZ_TYPES[t] ?? `类型${t}`;
}

async function openFootprint(row: AdminUserVo) {
  fpVisible.value = true;
  fpLoading.value = true;
  fpTab.value = 'logins';
  fpData.value = null;
  try {
    fpData.value = await getUserFootprint(row.userId);
  } catch {
    ElMessage.error('足迹加载失败');
  } finally {
    fpLoading.value = false;
  }
}
</script>

<template>
  <div class="page-head">
    <h1>账号管理</h1>
    <!-- ★ 2026-11-18 业主口径：「导入 / 导出」挪到标题右侧。
         它们本来就是**本页操作**（读当前筛选导出 / 批量导入），放在页头 .actions 比
         之前塞在列表底部更符合全站位置语义（页头右侧=本页操作，例：课程总览「新增课程」）；
         顺带也让它们不必再挤工具栏那行（窄视口下工具栏曾因此溢出）。
         排列顺序：本页操作 → 页面间跳转（角色管理/操作日志仍在最右），跳转链接位置不变。 -->
    <div class="actions">
      <a class="btn btn-outline" href="javascript:void(0)" @click="openImport">
        <ZkIcon name="upload" :size="16" />导入
      </a>
      <a
        class="btn btn-outline"
        href="javascript:void(0)"
        :aria-busy="exporting"
        @click="openExport"
      >
        <ZkIcon name="download" :size="16" />导出
      </a>
      <a class="btn btn-outline" href="javascript:void(0)" @click="$router.push('/admin/roles')">
        <ZkIcon name="shield-check" :size="16" />角色管理
      </a>
      <a class="btn btn-outline" href="javascript:void(0)" @click="$router.push('/admin/logs')">
        <ZkIcon name="history" :size="16" />操作日志
      </a>
    </div>
  </div>

  <div class="toolbar">
    <div class="right" style="gap: 10px">
      <el-button type="primary" @click="openCreate">
        <ZkIcon name="plus" :size="15" style="margin-right: 4px" />新增账号
      </el-button>
      <!-- 导入 / 导出**已在页头**（2026-11-18 业主：挪到「账号管理」标题右边），此处不再放。
           历史上它们被从这行挪到过列表底部（.table-foot-bar），起因是这行「3 个操作 + 分隔线
           + 3 个批量 + 搜索单元 + 3 个下拉 + 重置」单行固有宽超窄视口；挪到页头后这个问题一并消失。 -->
      <el-divider direction="vertical" />
      <el-tooltip content="勾选后可用（翻页保留，改筛选即清空）" :disabled="!!selectedRows.length" placement="top">
        <el-button :disabled="!selectedRows.length" :loading="batchLoading" @click="runBatch('enable')">
          <ZkIcon name="power" :size="15" style="margin-right: 4px" />启用{{ selectedRows.length ? `（${selectedRows.length}）` : '' }}
        </el-button>
      </el-tooltip>
      <el-tooltip content="勾选后可用（翻页保留，改筛选即清空）" :disabled="!!selectedRows.length" placement="top">
        <el-button :disabled="!selectedRows.length" :loading="batchLoading" @click="runBatch('disable')">
          <ZkIcon name="ban" :size="15" style="margin-right: 4px" />停用{{ selectedRows.length ? `（${selectedRows.length}）` : '' }}
        </el-button>
      </el-tooltip>
      <el-tooltip content="勾选后可用（翻页保留，改筛选即清空）" :disabled="!!selectedRows.length" placement="top">
        <el-button :disabled="!selectedRows.length" :loading="batchLoading" type="danger" plain @click="runBatch('delete')">
          <ZkIcon name="trash-2" :size="15" style="margin-right: 4px" />删除{{ selectedRows.length ? `（${selectedRows.length}）` : '' }}
        </el-button>
      </el-tooltip>
    </div>
    <div class="right">
      <!-- placeholder 必须显式写：各下拉的「全部」项值都是空串，EP 对空值显示 placeholder
           而不是 option 的 label ⇒ 不写就会一起显示默认的「请选择」，看不出这是筛选器。
           （原此处有「角色筛选」小字标签，2026-10-22 用户要求删除；placeholder 已自带语义，不补别的标签。）
           每个下拉一律 clearable：点 ✕ 即回到「全部」并触发查询，与搜索单元的 ✕ 同一口径。 -->
      <div ref="filterHostRef" class="filter-host" :class="{ compact: compactFilter, open: filterPanelOpen }">
        <el-button
          v-if="compactFilter"
          class="filter-toggle"
          :type="filterCount ? 'primary' : 'default'"
          :aria-expanded="filterPanelOpen"
          @click="toggleFilterPanel"
        >筛选{{ filterCount ? `（${filterCount}）` : '' }}</el-button>
        <div class="filter-panel">
          <!-- ★ 2026-11-18 业主：「学校筛选不要了」⇒ 下拉已删。层级筛选取「院系 → 专业 → 班级」，
               学校这一层本来也不会联动（后端没有 school↔dept 关系，院系候选恒为学校根子树）。 -->
          <!-- 院系候选 = 若依原生 /system/dept/list 里「学校根子树」的全量节点（编号 23，10-26 换掉原来的账号去重快照）。
               范围与基础数据页同一口径；筛出 0 条是「该院系下确实没有账号」，不是候选缺项。 -->
          <el-select v-model="query.deptId" filterable clearable style="width: 160px" placeholder="全部院系" @change="onDeptFilterChange">
            <el-option v-for="o in deptOptions" :key="o.id" :label="o.name" :value="o.id" />
            <!-- 只在取不到候选时出现：静默空下拉会被读成「库里没院系」，这是 1022-P2-1 同类的隐形缺陷，必须说清 -->
            <template v-if="deptLoadFailed" #footer>
              <div class="small muted dept-foot-tip">
                院系候选取不到，可改用关键词搜索定位账号。
              </div>
            </template>
          </el-select>
          <template v-if="advFilterSupported">
            <!-- 专业/班级：be-admin 新增的筛选维度（SQL 在 AdminUserMapper.xml 68-76）。
                 旧包没有这两个入参字段 ⇒ 参数被静默忽略 ⇒ 先金丝雀探测（clazzId=-1）再渲染，
                 绝不给一个「选了却不筛」的下拉。专业按已选院系、班级按已选专业客户端级联。 -->
            <el-select
              v-model="query.majorId"
              filterable
              clearable
              style="width: 150px"
              placeholder="全部专业"
              @visible-change="(v: boolean) => v && loadAdvOptions('major')"
              @change="onMajorFilterChange"
            >
              <el-option v-for="m in majorChoices" :key="m.majorId" :label="m.name" :value="String(m.majorId)" />
            </el-select>
            <el-select
              v-model="query.clazzId"
              filterable
              clearable
              style="width: 150px"
              placeholder="全部班级"
              @visible-change="(v: boolean) => v && loadAdvOptions('clazz')"
              @change="onSearch"
            >
              <el-option v-for="c in clazzChoices" :key="c.clazzId" :label="c.clazzName" :value="String(c.clazzId)" />
            </el-select>
          </template>
          <el-select v-model="query.roleKey" filterable clearable style="width: 130px" placeholder="全部角色" @change="onSearch">
            <el-option v-for="o in ROLE_OPTIONS" :key="o.value" :label="o.label" :value="o.value" />
          </el-select>
          <el-select v-model="query.status" filterable clearable style="width: 110px" placeholder="全部状态" @change="onSearch">
            <el-option v-for="o in STATUS_OPTIONS" :key="o.value" :label="o.label" :value="o.value" />
          </el-select>
        </div>
      </div>
      <!-- 搜索整体单元（与课程审核页同款）：占位文案用覆盖层，物理杜绝选中复制 -->
      <div class="search-unit">
        <ZkIcon name="search" :size="14" class="su-icon" />
        <div class="su-field">
          <input
            v-model="query.keyword"
            class="su-input"
            aria-label="搜索登录账号 / 姓名 / 手机号 / 工号学号"
            @keyup.enter="onSearch"
          />
          <span v-if="!query.keyword" class="su-ph">搜索登录账号 / 姓名 / 手机号 / 工号学号</span>
        </div>
        <button v-if="query.keyword" class="su-clear" title="清空" aria-label="清空搜索" @click="clearKeyword">
          <ZkIcon name="x" :size="13" />
        </button>
        <button class="su-btn" @click="onSearch">搜索</button>
      </div>
      <!-- 重置：带描边的次级按钮（课程总览页 10-29 业主反馈后打磨的同款）。
           原先是无边框 text 按钮，夹在带边框的下拉和搜索单元之间视觉上缺一块（11-03 反馈格格不入）；
           前一个兄弟是 .search-unit 不是 el-button，EP 的 margin-left:12px 不会叠加，间距仍走 .right 的 gap。 -->
      <el-button class="reset-btn" @click="resetQuery">
        <ZkIcon name="refresh-cw" :size="14" style="margin-right: 4px" />重置
      </el-button>
    </div>
  </div>

  <div class="card">
    <!-- P1-1 失败态：独立于空态存在。出现时不遮表格（遮了就看不到"上一次的结果已清空"），
         而是压一条常驻提示 + 重试按钮；文案不会自己消失，区别于 request.ts 那条 3 秒 toast。 -->
    <div v-if="loadError" class="load-fail" role="alert">
      <ZkIcon name="alert-triangle" :size="16" />
      <span class="load-fail-text">{{ loadError }}</span>
      <el-button text :loading="loading" @click="fetchList()">
        <ZkIcon v-if="!loading" name="refresh-cw" :size="14" style="margin-right: 4px" />重新加载
      </el-button>
    </div>
    <el-table ref="tableRef" v-loading="loading" row-key="userId" :data="rows" style="width: 100%" :default-sort="{ prop: 'createTime', order: 'descending' }" @selection-change="onSelectionChange" @sort-change="(s: { prop: string; order: string | null }) => onSortChange(s.prop, s.order)">
      <el-table-column type="selection" width="42" reserve-selection />
      <!-- 列宽全部按真页面实测取（10-23 同源 iframe 造 1366 视口，量各列内容宽 + 单元格左右内边距 24px）：
           登录账号列需 240（副行原为「姓名 · 邮箱」，A1 起改成「姓名 · 院系」；院系名比邮箱短 ⇒ 240 仍是够的，
           隐藏态 viewport=0x0 量不了宽，这条按"变短方向"判断，可视窗口里要复扫一次溢出）、角色「普通用户」需 90、
           状态徽标「启用」需 66、两个时间列「2026-10-23 10:19:31」各需 154 ⇒ 依次给 64 / 240 / 100 / 84 / 164，每列留 10~18px 余量。
           八列合计 42+64+240+100+84+164+164+196 = 1054 ≤ 1366 视口可用的 1069 ⇒ 不再需要横向滚动（收纳前是 1276，差 207）。
           ★ A1 决定不另开「院系」列（加 120 要腾 105，能省的只有 38），改成把院系放进本列副行 ⇒ 零列宽代价。 -->
      <el-table-column type="index" label="序号" width="64" align="center" :index="rowIndex" />
      <el-table-column label="登录账号" min-width="240" prop="username" sortable="custom">
        <template #default="{ row }">
          <div class="row" style="gap: 8px">
            <span class="avatar sm">{{ (row.nickName || row.username || '?').slice(0, 1) }}</span>
            <span>
              <div style="font-weight: 600; color: var(--ink-900)">{{ row.username }}</div>
              <!-- A1：副行 = 姓名 · 院系，让「按院系筛选」在列表上就能核对；邮箱挪到详情抽屉与编辑弹窗 -->
              <div class="small muted">{{ row.nickName }} · {{ row.deptName || '未入院系' }}</div>
            </span>
          </div>
        </template>
      </el-table-column>
      <!-- 角色列不给排序：后端按 roleKeys 排会落回默认列（10-26 实测），给了箭头就是假可排序 -->
      <el-table-column label="角色" min-width="100">
        <template #default="{ row }">
          <span class="badge" :class="ROLE_BADGE[primaryRoleKey(row)]">{{ rolesText(row) }}</span>
        </template>
      </el-table-column>
      <!-- 班级 / 专业（2026-12-09 业主口径：账号管理里的学生要能看出读什么专业）。
           仅学生行有值；教师/管理员留「—」，保证列宽不跳。
           学生列表和账号列表共用同一个 /api/v1/admin/users，majorName 由 clazz.major_name 带出。 -->
      <el-table-column label="班级 / 专业" min-width="168">
        <template #default="{ row }">
          <div v-if="row.clazzId || row.className" class="clazz-cell">
            <div class="clazz-name">{{ row.className || '未分班' }}</div>
            <div class="small muted">{{ row.majorName || '未绑定专业' }}</div>
          </div>
          <span v-else class="muted">—</span>
        </template>
      </el-table-column>
      <el-table-column label="状态" width="84" prop="status" sortable="custom">
        <template #default="{ row }">
          <span class="badge" :class="statusBadge(row.status)">{{ statusLabel(row.status) }}</span>
        </template>
      </el-table-column>
      <el-table-column label="创建时间" width="164" prop="createTime" sortable="custom">
        <template #default="{ row }">{{ row.createTime || '—' }}</template>
      </el-table-column>
      <el-table-column label="最近登录" width="164" prop="loginDate" sortable="custom">
        <template #default="{ row }">{{ row.loginDate || '—' }}</template>
      </el-table-column>
      <el-table-column label="操作" width="196" align="right" class-name="op-col" fixed="right">
        <template #default="{ row }">
          <el-button text size="small" @click="openDetail(row)">
            <ZkIcon name="eye" :size="14" style="margin-right: 3px" />查看
          </el-button>
          <el-button
            text size="small"
            :disabled="!!opLockTip(row)"
            :title="opLockTip(row) ?? undefined"
            @click="openEdit(row)"
          >编辑</el-button>
          <!-- 低频四项收进「更多」：常驻 6 个按钮要 367px，收到 196px 后 1366 视口不必横向滚动就看得全 -->
          <el-dropdown trigger="click" @command="(c: string | number | object) => onMoreCommand(String(c), row)">
            <el-button text size="small" class="op-more">更多</el-button>
            <template #dropdown>
              <el-dropdown-menu>
                <el-dropdown-item command="footprint">足迹</el-dropdown-item>
                <el-dropdown-item v-if="isTeacherRow(row)" command="capability">可授课程</el-dropdown-item>
                <el-dropdown-item command="reset" :disabled="!!resetLockTip(row)">重置密码</el-dropdown-item>
                <el-dropdown-item command="toggle" :disabled="!!opLockTip(row)">
                  {{ row.status === '0' ? '停用' : '启用' }}
                </el-dropdown-item>
                <el-dropdown-item command="delete" :disabled="!!opLockTip(row)" class="op-danger">删除</el-dropdown-item>
              </el-dropdown-menu>
            </template>
          </el-dropdown>
        </template>
      </el-table-column>
      <!-- P2 空态：EP 自带的空态只有「暂无数据」四个字，不说为什么空、也不说下一步做什么。
           这里把最常见的两个原因（筛选太窄 / 库里真的没号）和对应动作写出来；
           失败态复用同一个块但换文案，避免"空表"这一种视觉承载两种互斥语义。 -->
      <template #empty>
        <div class="empty-block">
          <ZkIcon name="users" :size="26" />
          <div class="empty-title">{{ loadError ? '数据未取到' : '没有符合条件的账号' }}</div>
          <div v-if="!loadError" class="small muted">
            没有符合条件的账号，可重置筛选后再试。
          </div>
        </div>
      </template>
    </el-table>

    <div class="between page-foot" style="padding: 12px 16px">
      <span class="small muted">
        <!-- 失败时不能照常印「共 0 条记录」：那个数字会被读成"库里真没有"，是本次最误导的一处 -->
        <template v-if="loadError">记录数未取到（加载失败）</template>
        <template v-else>
          <!-- 2026-11-18 业主：删掉「（点表头排序走服务端，整表重排、跨页连续）」。
               那是实现细节不是用户信息——排序怎么算的、翻页连不连续，用户点一下就知道，
               写在记录数旁边只是噪点。行为本身不变（仍是服务端排序、跨页连续）。 -->
          共 {{ total }} 条记录
        </template>
      </span>
      <div class="mini-pager">
        <button
          class="mp-btn"
          :disabled="query.page <= 1 || loading"
          aria-label="上一页"
          @click="goPage(query.page - 1)"
        >
          <ZkIcon name="chevron-left" :size="14" />
        </button>
        <input
          v-model.number="pageInput"
          class="mp-input"
          type="number"
          min="1"
          :max="pageCount"
          title="输入页码后按回车跳转"
          @keyup.enter="goPage(pageInput)"
        />
        <span class="mp-total">/ {{ pageCount }} 页</span>
        <button class="mp-go" title="跳转到输入的页码" @click="goPage(pageInput)">跳转</button>
        <button
          class="mp-btn"
          :disabled="query.page >= pageCount || loading"
          aria-label="下一页"
          @click="goPage(query.page + 1)"
        >
          <ZkIcon name="chevron-right" :size="14" />
        </button>
      </div>
    </div>
  </div>

  <!-- 新增 / 编辑 -->
  <el-dialog draggable v-model="formVisible" :title="formMode === 'create' ? '新增账号' : '编辑账号'" width="480px">
    <el-form ref="formRef" :model="form" :rules="formRules" label-width="86px" label-position="left">
      <!-- 必填在前（带红星），选填在后；错误内联红字显示。
           ★ 占位文案全部用自绘覆盖层（.fc-ph）：原生 ::placeholder 在部分浏览器可被选中复制 -->
      <!-- 学生/教师：账号 = 学号/工号，只留「工号学号」一个框，避免两列填出不同值。
           管理员仍走独立登录账号。 -->
      <el-form-item v-if="!isStuOrTea" label="登录账号" prop="username">
        <el-input v-model="form.username" :disabled="formMode === 'edit'" />
        <span v-if="formMode === 'create' && !form.username" class="fc-ph">用于登录，创建后不可改</span>
      </el-form-item>
      <el-form-item label="姓名" prop="nickName">
        <el-input v-model="form.nickName" />
        <span v-if="!form.nickName" class="fc-ph">真实姓名</span>
      </el-form-item>
      <el-form-item label="角色" prop="role">
        <el-select v-model="form.role" style="width: 100%" :disabled="editingAdmin" placeholder="请选择角色">
          <el-option v-for="o in roleOptionsForForm" :key="o.value" :label="o.label" :value="o.value" />
        </el-select>
        <div v-if="editingAdmin" class="small muted" style="margin-top: 2px">超级管理员角色不可修改</div>
        <!-- A5：本页角色是单选（10-19 拍板），而后端契约 roleKeys 是数组 ⇒ 多角色账号必须当场说清会降级 -->
        <div v-if="multiRoleHint" class="small" style="margin-top: 2px; color: var(--warn-600, #b45309)">{{ multiRoleHint }}</div>
      </el-form-item>
      <!-- A2：院系可选可改（候选 = 编号 23 打通的本校子树全量）；不提供「主动摘掉院系」，理由写在提交分支的注释里 -->
      <el-form-item label="所属院系" prop="deptId">
        <el-select v-model="form.deptId" filterable clearable style="width: 100%" :placeholder="formMode === 'create' ? '示例大学（默认）' : '选择院系'">
          <el-option v-for="o in deptOptions" :key="o.id" :label="o.name" :value="o.id" />
        </el-select>
      </el-form-item>
      <el-form-item label="工号/学号" prop="userNo">
        <el-input v-model="form.userNo" :disabled="formMode === 'edit' && isStuOrTea" />
        <span v-if="!form.userNo && !isStuOrTea" class="fc-ph">教师填工号，学生填学号</span>
        <div v-if="isStuOrTea" class="small muted" style="margin-top: 2px">
          {{ formMode === 'edit' ? '学号/工号即登录账号，创建后不可修改' : '学生/教师直接用学号/工号当登录账号' }}
        </div>
      </el-form-item>
      <el-form-item label="手机号" prop="phone">
        <el-input v-model="form.phone" maxlength="11" />
        <span v-if="!form.phone" class="fc-ph">选填</span>
      </el-form-item>
      <el-form-item label="邮箱" prop="email">
        <el-input v-model="form.email" />
        <span v-if="!form.email" class="fc-ph">选填</span>
      </el-form-item>
      <el-form-item label="备注" prop="remark">
        <el-input v-model="form.remark" type="textarea" :rows="2" />
        <!-- 编辑态会把原备注回填进来，所以「留空」在两种来源下语义不同，提示分开写 -->
        <span v-if="!form.remark" class="fc-ph ta">{{ formMode === 'create' ? '选填' : '留空并保存会清掉该账号的原备注' }}</span>
      </el-form-item>
    </el-form>
    <template #footer>
      <el-button @click="formVisible = false">取消</el-button>
      <el-button type="primary" :loading="saving" @click="submitForm">保存</el-button>
    </template>
  </el-dialog>

  <!-- 可授课程（管理员代设，会议 #10）：整组覆盖保存 -->
  <el-dialog draggable
    v-model="capVisible"
    :title="capTeacher ? `可授课程 · ${capTeacher.nickName}（${capTeacher.username}）` : '可授课程'"
    width="560px"
    :close-on-click-modal="false"
  >
    <div v-loading="capLoading">
      <el-select
        v-model="capSelected"
        multiple
        filterable
        clearable
        placeholder="选择该教师可上的课程，可多选"
        style="width: 100%"
      >
        <el-option
          v-for="c in capCourses"
          :key="c.courseId"
          :label="`${c.courseName}（${c.courseNo}）`"
          :value="c.courseId"
          :disabled="c.status !== 'active'"
        />
      </el-select>
      <div class="small muted" style="margin-top: 8px">已停用课程不可选。</div>
    </div>
    <template #footer>
      <el-button @click="capVisible = false">取消</el-button>
      <el-button type="primary" :loading="capSaving" @click="saveCapability">保存</el-button>
    </template>
  </el-dialog>

  <!-- 重置密码结果 -->
  <el-dialog draggable v-model="pwdVisible" :title="pwdTitle" width="420px">
    <p class="muted small" style="margin-top: 0">{{ pwdLead }}</p>
    <div class="rowline" style="margin-top: 10px">
      <span class="mono" style="font-size: 16px; font-weight: 700">{{ pwdResult }}</span>
      <el-button text @click="copyPwd">
        <ZkIcon name="copy" :size="14" style="margin-right: 3px" />复制
      </el-button>
    </div>
    <template #footer>
      <el-button type="primary" @click="pwdVisible = false">知道了</el-button>
    </template>
  </el-dialog>

  <!-- 查看详情 -->
  <el-dialog draggable v-model="detailVisible" title="账号详情" width="480px">
    <div v-if="detailRow" class="stack" style="gap: 10px">
      <div class="pf-row"><span class="k">登录账号</span><span>{{ detailRow.username }}</span></div>
      <div class="pf-row"><span class="k">姓名</span><span>{{ detailRow.nickName }}</span></div>
      <div class="pf-row"><span class="k">角色</span><span>{{ rolesText(detailRow) }}</span></div>
      <div class="pf-row"><span class="k">状态</span><span class="badge" :class="statusBadge(detailRow.status)">{{ statusLabel(detailRow.status) }}</span></div>
      <div class="pf-row"><span class="k">邮箱</span><span>{{ detailRow.email || '—' }}</span></div>
      <div class="pf-row"><span class="k">手机号</span><span>{{ detailRow.phone || '—' }}</span></div>
      <div class="pf-row"><span class="k">工号/学号</span><span>{{ detailRow.userNo || '—' }}</span></div>
      <div class="pf-row"><span class="k">所属学校</span><span>{{ detailRow.schoolName || '—' }}</span></div>
      <div class="pf-row"><span class="k">所属院系</span><span>{{ detailRow.deptName || '—' }}</span></div>
      <!-- 学生账号补「所属班级 / 专业」：学籍归属靠班级定位，详情里没有专业等于看不出这个学生读什么专业。
           教师/管理员没有班级专业（biz_user_ext 无 clazz_id），这两行不出现。 -->
      <div v-if="isStudentRow(detailRow)" class="pf-row">
        <span class="k">所属专业</span><span>{{ detailRow.majorName || '未绑定专业' }}</span>
      </div>
      <div v-if="isStudentRow(detailRow)" class="pf-row"><span class="k">所属班级</span><span>{{ clazzText(detailRow) }}</span></div>
      <div class="pf-row"><span class="k">创建时间</span><span>{{ detailRow.createTime || '—' }}</span></div>
      <div class="pf-row"><span class="k">首次登录需改密</span><span>{{ detailRow.mustChangePwd ? '是' : '否' }}</span></div>
    </div>
    <template #footer>
      <el-button @click="detailVisible = false">关闭</el-button>
    </template>
  </el-dialog>

  <!-- 导出账号（先筛后导） -->
  <el-dialog draggable v-model="exportVisible" title="导出账号" width="760px">
    <el-form label-width="72px" label-position="left">
      <el-form-item label="关键词">
        <el-input
          v-model="exportForm.keyword"
          placeholder="登录账号 / 姓名 / 手机号 / 工号学号"
          clearable
          @keyup.enter="countExport"
        />
      </el-form-item>
      <el-form-item label="角色">
        <el-select v-model="exportForm.roleKey" clearable style="width: 100%" placeholder="全部角色" @change="onExportRoleChange">
          <el-option v-for="o in ROLE_OPTIONS" :key="o.value" :label="o.label" :value="o.value" />
        </el-select>
      </el-form-item>
      <el-form-item label="状态">
        <el-select v-model="exportForm.status" clearable style="width: 100%" placeholder="全部状态">
          <el-option v-for="o in STATUS_OPTIONS" :key="o.value" :label="o.label" :value="o.value" />
        </el-select>
      </el-form-item>
      <el-form-item label="院系">
        <el-select
          v-model="exportForm.deptId"
          clearable
          filterable
          style="width: 100%"
          placeholder="全部院系"
          @change="onExportDeptChange"
        >
          <el-option label="全部院系" value="" />
          <el-option v-for="o in deptOptions" :key="o.id" :label="o.name" :value="o.id" />
        </el-select>
      </el-form-item>
      <template v-if="advFilterSupported !== false && exportShowStudentFilters">
        <el-form-item label="专业">
          <el-select
            v-model="exportForm.majorId"
            clearable
            filterable
            style="width: 100%"
            placeholder="全部专业"
            @change="onExportMajorChange"
          >
            <el-option label="全部专业" value="" />
            <el-option v-for="m in exportMajorChoices" :key="m.majorId" :label="m.name" :value="String(m.majorId)" />
          </el-select>
        </el-form-item>
        <el-form-item label="班级">
          <el-select v-model="exportForm.clazzId" clearable filterable style="width: 100%" placeholder="全部班级">
            <el-option label="全部班级" value="" />
            <el-option v-for="c in exportClazzChoices" :key="c.clazzId" :label="c.clazzName" :value="String(c.clazzId)" />
          </el-select>
        </el-form-item>
      </template>
    </el-form>
    <el-table v-if="exportRows.length" :data="exportRows" size="small" max-height="260" style="width: 100%; margin-top: 4px">
      <el-table-column prop="username" label="登录账号" min-width="130" show-overflow-tooltip />
      <el-table-column prop="nickName" label="姓名" width="90" />
      <el-table-column label="角色" width="90">
        <template #default="{ row }">{{ rolesText(row) }}</template>
      </el-table-column>
      <el-table-column label="状态" width="76">
        <template #default="{ row }">
          <span class="badge" :class="statusBadge(row.status)">{{ statusLabel(row.status) }}</span>
        </template>
      </el-table-column>
      <el-table-column prop="deptName" label="院系" min-width="110" show-overflow-tooltip />
    </el-table>
    <div class="row between" style="margin-top: 8px">
      <span class="small muted">{{ exportCounting ? '统计中…' : exportCount === null ? '—' : `共 ${exportCount} 条` }}</span>
    </div>
    <template #footer>
      <el-button @click="exportVisible = false">取消</el-button>
      <el-button type="primary" :loading="exporting" :disabled="!exportCount || exportCounting" @click="doExport">
        导出
      </el-button>
    </template>
  </el-dialog>

  <!-- 批量导入（B-8） -->
  <el-dialog draggable v-model="importVisible" title="批量导入账号" width="520px">
    <div class="stack" style="gap: 12px">
      <div class="row between">
        <span>
          <span v-if="tplLoading" class="small muted">模板生成中…</span>
          <a v-else href="javascript:void(0)" class="small" style="color: var(--brand-600)" @click="onDownloadTemplate">下载导入模板</a>
        </span>
        <span class="small muted">单次最多 500 行</span>
      </div>
      <label class="imp-file" :class="{ active: importFile }">
        <input type="file" accept=".xlsx,.xls" @change="onFilePick" />
        <ZkIcon name="upload" :size="18" />
        <span>{{ importFile ? importFile.name : '点击选择 Excel 文件' }}</span>
      </label>
      <div class="row" style="gap: 8px">
        <el-switch v-model="importUpdateSupport" />
        <span class="small">账号已存在时更新</span>
      </div>
      <div v-if="importResult" class="imp-result">
        <div>
          结果：新建 <b>{{ importResult.created }}</b>，更新 <b>{{ importResult.updated }}</b>，
          跳过 <b>{{ importResult.skipped }}</b>，失败 <b>{{ importResult.failed }}</b>
        </div>
        <ul v-if="importResult.errors.length" class="imp-errors">
          <li v-for="(e, i) in importResult.errors" :key="i">{{ e }}</li>
        </ul>
      </div>
    </div>
    <template #footer>
      <el-button @click="importVisible = false">关闭</el-button>
      <el-button type="primary" :loading="importing" :disabled="!importFile" @click="onSubmitImport">开始导入</el-button>
    </template>
  </el-dialog>

  <!-- F-1 账号足迹抽屉（登录记录 + 操作记录，复用若依自带日志表） -->
  <el-drawer v-model="fpVisible" size="460px" :with-header="true">
    <template #header>
      <div>
        <div style="font-size: 15px; font-weight: 500">账号足迹 · {{ fpData?.userName || '…' }}</div>
        <div class="small muted" style="margin-top: 2px">登录与操作历史</div>
      </div>
    </template>
    <div v-loading="fpLoading">
      <template v-if="fpData">
        <div class="fp-metrics">
          <div class="fp-metric">
            <span class="k">累计登录</span>
            <span class="v">{{ fpData.loginTotal }}</span>
          </div>
          <div class="fp-metric">
            <span class="k">近 7 天操作</span>
            <span class="v">{{ fpData.weekOperCount }}</span>
          </div>
        </div>
        <div class="fp-tabs">
          <button :class="{ on: fpTab === 'logins' }" @click="fpTab = 'logins'">登录记录</button>
          <button :class="{ on: fpTab === 'opers' }" @click="fpTab = 'opers'">操作记录</button>
        </div>
        <div v-if="fpTab === 'logins'" class="fp-list">
          <div v-for="it in fpData.logins" :key="it.infoId" class="fp-item">
            <div class="fp-item-head">
              <span :class="it.status === '0' ? 'fp-ok' : 'fp-bad'">{{ it.status === '0' ? '登录成功' : '登录失败' }}</span>
              <span class="fp-time">{{ it.loginTime }}</span>
            </div>
            <div class="fp-item-sub">
              {{ [it.browser, it.os, it.ipaddr].filter(Boolean).join(' · ') || '—' }}
            </div>
          </div>
          <div v-if="!fpData.logins.length" class="small muted" style="padding: 12px 0">暂无登录记录</div>
        </div>
        <div v-else class="fp-list">
          <div v-for="it in fpData.opers" :key="it.operId" class="fp-item">
            <div class="fp-item-head">
              <span :class="it.status === '0' ? 'fp-ok' : 'fp-bad'">
                {{ bizTypeLabel(it.businessType) }} · {{ it.title }}{{ it.status === '0' ? '' : '（失败）' }}
              </span>
              <span class="fp-time">{{ it.operTime }}</span>
            </div>
            <div class="fp-item-sub">
              {{ [it.requestMethod, it.operIp].filter(Boolean).join(' · ') }}
              <span v-if="it.errorMsg" class="fp-bad">{{ it.errorMsg }}</span>
            </div>
          </div>
          <div v-if="!fpData.opers.length" class="small muted" style="padding: 12px 0">暂无操作记录</div>
        </div>
      </template>
    </div>
  </el-drawer>
</template>

<style scoped>
/* 页头右侧按钮组允许换行：2026-11-18 导入/导出搬进来后变成 4 个（导入 · 导出 · 角色管理 · 操作日志），
   合计固有宽约 460 + 标题 ~110 + 间距 ⇒ 视口 <700 时会顶出去。theme.css 的 .page-head 是 flex+nowrap，
   这里只在本页作用域补 wrap（选择器带 data-v，不影响其它页面）。 */
.page-head {
  flex-wrap: wrap;
}
.page-head .actions {
  flex-wrap: wrap;
  justify-content: flex-end;
}
/* 工具栏允许换行：共享样式 .toolbar 是 flex + nowrap（theme.css:216-217），窄视口下不会折行、只会溢出。
   真页面实测（同源 iframe 造视口，10-23）：左组固有宽 425 + 右组 878 + 间距 12 + 内边距 32 = 单行需 1347px，
   加侧栏 224 与主区内边距 56 ⇒ 视口要到 ~1627px 才容得下单行；1366 可用 1069、1440 可用 1143 ⇒ 都会折成两行（实测高 102px）。
   折行只压纵向高度、不裁内容（实测溢出 0、搜索单元仍 380），所以保留 wrap 兜底；
   ≤1679px 另走「筛选」浮层：右组缩成 搜索 380 + 开关 58~94 + 重置 ~80（11-03 改描边按钮后变宽，原 46）+ 两处间距 20 = 538~574，
   与左组 425 相加 963~999 ≤ 1069 ⇒ 1366 起回到单行（开关带计数时最宽 574，仍放得下）。
   .right 也要能换行：只给 .toolbar 换行时，1024 视口下右组 878 > 可用 711，仍溢出 151px。
   只改本页作用域（scoped 选择器带 data-v，不影响其它页面的 .toolbar），共享 theme.css 不动。 */
.toolbar {
  flex-wrap: wrap;
}
.toolbar .right {
  flex-wrap: wrap;
}

/* 重置按钮（11-03）：与课程总览页同款次级按钮 —— 实描边 + 品牌色 hover，与左侧带边框的
   下拉/搜索单元同一视觉重量；高度 32px 与 el-select 齐平（搜索单元 30px，差 2px 是它本来的口径） */
.reset-btn {
  height: 32px;
  padding: 0 14px;
  border-radius: 8px;
  border-color: var(--border-strong);
  color: var(--ink-700);
}
.reset-btn:hover {
  border-color: var(--brand-400);
  color: var(--brand-600);
  background: var(--brand-50);
}

/* 筛选组：宽视口就地平铺（.right 的直接子项换成这一个组，项间距仍按 theme.css .right 的 10px，
   4 个间隔位不变 ⇒ 总宽与收纳前一致，不会因多包一层而变宽）；
   窄视口换成「筛选」开关 + 绝对定位浮层，浮层里竖排、下拉拉满宽度（内联 style 的宽度只能用 !important 覆盖）。 */
.filter-host {
  display: flex;
  align-items: center;
  gap: 10px;
  position: relative;
}
.filter-panel {
  display: flex;
  align-items: center;
  gap: 10px;
}
.filter-host.compact .filter-panel {
  display: none;
  position: absolute;
  top: calc(100% + 6px);
  right: 0;
  z-index: 30;
  flex-direction: column;
  align-items: stretch;
  gap: 8px;
  width: 220px;
  padding: 12px;
  background: #fff;
  border: 1px solid var(--border);
  border-radius: 10px;
  box-shadow: var(--sh-2, 0 8px 24px rgba(15, 23, 42, 0.12));
}
.filter-host.compact.open .filter-panel {
  display: flex;
}
.filter-host.compact :deep(.el-select) {
  width: 100% !important;
}

/* 院系下拉「候选可能不全」提示：只在账号总数超过快照大小时出现 */
.dept-foot-tip {
  line-height: 1.6;
  white-space: normal;
}

/* F-1 足迹抽屉 */
.fp-metrics {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
  margin-bottom: 14px;
}
.fp-metric {
  background: var(--surface-2, #f6f7f9);
  border-radius: 8px;
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.fp-metric .k {
  font-size: 12px;
  color: var(--muted, #8a8f99);
}
.fp-metric .v {
  font-size: 22px;
  font-weight: 500;
  line-height: 1.2;
}
.fp-tabs {
  display: flex;
  gap: 6px;
  margin-bottom: 12px;
}
.fp-tabs button {
  border: 0.5px solid var(--border, #e2e4e9);
  background: transparent;
  border-radius: 999px;
  padding: 3px 12px;
  font-size: 12px;
  color: var(--muted, #8a8f99);
  cursor: pointer;
}
.fp-tabs button.on {
  background: var(--brand-50, #eef4ff);
  color: var(--brand-600, #2f6bff);
  border-color: transparent;
}
.fp-list {
  display: flex;
  flex-direction: column;
}
.fp-item {
  padding: 8px 0 8px 12px;
  border-left: 2px solid var(--border, #e2e4e9);
  margin-left: 2px;
}
.fp-item + .fp-item {
  margin-top: 4px;
}
.fp-item-head {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  font-size: 13px;
}
.fp-time {
  font-size: 12px;
  color: var(--muted, #8a8f99);
  white-space: nowrap;
}
.fp-item-sub {
  font-size: 12px;
  color: var(--muted, #8a8f99);
  margin-top: 2px;
  word-break: break-all;
}
.fp-ok {
  color: var(--success, #22a06b);
}
.fp-bad {
  color: var(--error, #e5484d);
  margin-left: 6px;
}
/* 操作列：查看 / 编辑 常驻，其余四项（足迹、重置密码、停用启用、删除）收进「更多」下拉。
   为什么收：常驻 6 个按钮在真页面实测内容宽 343px + 单元格左右内边距 24px = 需 367px，列宽给到 390；
   八列合计 1276px 超过 1366 视口可用的 1069px（差 207）⇒「重置密码/停用/删除」落到可视区外，
   而横向滚动条不可见（EP 自绘条 display:none、容器 scrollbar-width:none）⇒ 使用方看不出右边还有按钮。
   收纳后的列宽按实测取（同一份收紧规则在 Chrome 150 里量 .workbuddy/tmp/fe-jia/measure-more-col.html）：
   查看 55 + 编辑 38 + 更多 38 + 两处间距 16 ⇒ 内容需 154、加内边距 178 ⇒ 列宽给 196（余 18）。
   八列合计随之降到 1054 ≤ 1069 ⇒ 1366 起不必横向滚动；≤1280 仍要滚，所以该列另加 fixed="right" 钉在右侧。
   EP 的 text 按钮只换颜色与边框，内边距仍由 size 给
   （theme-chalk/el-button.css：.el-button--small{padding:5px 11px} 与 .el-button+.el-button{margin-left:12px}）⇒ 一并收紧。 */
:deep(.op-col) .cell {
  white-space: nowrap;
}
:deep(.op-col) .el-button {
  padding: 5px 7px;
}
:deep(.op-col) .el-button + .el-button {
  margin-left: 8px;
}
:deep(.op-col) .el-button + .el-dropdown {
  margin-left: 8px;
}
/* EP 的 .el-dropdown 自带 margin-top:-1px 与 vertical-align:top，跟同行的 text 按钮会对不齐 */
:deep(.op-col) .el-dropdown {
  margin-top: 0;
  vertical-align: middle;
}
:deep(.op-col) .op-more {
  margin: 0;
}

/* 表单标签对齐：星号绝对定位脱离文字流，所有标签统一 padding-left:12px
   → 必填/选填文字左缘由同一条规则决定，严格同列，不受星形字形宽度影响 */
:deep(.el-form-item.is-required) > .el-form-item__label {
  position: relative;
  padding-left: 12px;
}
:deep(.el-form-item.is-required) > .el-form-item__label::before {
  position: absolute;
  left: 0;
  top: 50%;
  transform: translateY(-50%);
  width: auto;
  margin-right: 0;
}
:deep(.el-form-item:not(.is-required)) > .el-form-item__label {
  padding-left: 12px;
}

/* ===== 以下两套控件与课程审核页同款（保持全后台一致） ===== */

/* 自定义合并式分页器：‹ [页码] / N 页 | 跳转 › 整合进同一个边框容器 */
.mini-pager {
  display: flex;
  align-items: stretch;
  width: fit-content;
  height: 32px;
  border: 1px solid var(--border-strong);
  border-radius: 8px;
  overflow: hidden;
  background: #fff;
}
.mini-pager:focus-within {
  border-color: var(--brand-400);
  box-shadow: 0 0 0 3px var(--brand-100);
}
.mp-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  border: none;
  border-radius: 0;
  background: transparent;
  color: var(--ink-600);
  cursor: pointer;
  padding: 0;
}
.mp-btn:hover:not(:disabled) {
  color: var(--primary-hover);
  background: var(--primary-softer);
}
.mp-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}
.mp-input {
  box-sizing: border-box;
  width: 32px;
  height: 100%;
  border: none;
  border-left: 1px solid var(--border);
  background: transparent;
  text-align: center;
  font-family: inherit;
  font-size: 13px;
  color: var(--ink-900);
  padding: 0;
  outline: none;
  -moz-appearance: textfield;
  appearance: textfield;
}
.mp-input::-webkit-outer-spin-button,
.mp-input::-webkit-inner-spin-button {
  -webkit-appearance: none;
  margin: 0;
}
.mp-input:focus {
  box-shadow: none;
}
.mp-total {
  display: flex;
  align-items: center;
  font-size: 13px;
  font-weight: 400;
  color: var(--ink-600);
  padding: 0 6px 0 2px;
  cursor: default;
  user-select: none;
}
.mp-go {
  border: none;
  border-left: 1px solid var(--border);
  background: transparent;
  color: var(--primary-hover);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  padding: 0 12px;
  height: 100%;
}
.mp-go:hover {
  background: var(--primary-softer);
}
.mp-go + .mp-btn {
  border-left: 1px solid var(--border);
}

/* 搜索整体单元：图标 + 输入 + 清空 + 搜索按钮合为一个带边框圆角的控件 */
/* 380px（原 300px）：占位文案「搜索账号 / 姓名 / 手机号 / 工号学号」实测宽 217px
   （离线复刻页在 Chrome 150 里量 .su-ph 的 offsetWidth；我先前口算 ~245px，偏大 28）。
   输入区（.su-field）可用宽 = 单元总宽 − 图标区 28px（14 图标 + 左 10 右 4 边距）− 「搜索」按钮 54px（实测）− 上下边框 1px×2。
   ⇒ 300px 时实测只剩 217px（占位文案要 217px）＝ 零余量，文案 nowrap 正好压在「搜索」按钮左缘上
     （2026-10-22 用户反馈，复刻页 phHitsBtn=true）；
     380px 时实测输入区 297px，余 80px，键入后出现的清空按钮（18px + 2px 右边距 = 20px）也吃得下。 */
.search-unit {
  display: flex;
  align-items: stretch;
  width: 380px;
  height: 30px;
  border: 1px solid var(--border-strong);
  border-radius: 8px;
  overflow: hidden;
  background: #fff;
}
.search-unit:focus-within {
  border-color: var(--brand-400);
  box-shadow: 0 0 0 3px var(--brand-100);
}
.su-icon {
  align-self: center;
  margin: 0 4px 0 10px;
  color: var(--ink-400);
  flex: none;
}
.su-field {
  position: relative;
  flex: 1;
  min-width: 0;
}
.su-input {
  display: block;
  width: 100%;
  height: 100%;
  border: none;
  outline: none;
  background: transparent;
  font-size: 14px;
  line-height: 28px;
  color: var(--ink-900);
  padding: 0 4px;
}
/* 自绘占位文案：不响应鼠标事件、不可选中复制 */
.su-ph {
  position: absolute;
  left: 4px;
  top: 50%;
  transform: translateY(-50%);
  font-size: 14px;
  color: var(--ink-400);
  pointer-events: none;
  user-select: none;
  white-space: nowrap;
}
/* ★ 弹窗表单占位文案同款防复制方案（父级 .el-form-item__content 自带 position:relative） */
.fc-ph {
  position: absolute;
  left: 12px;
  top: 0;
  height: 32px;
  display: flex;
  align-items: center;
  font-size: 14px;
  color: var(--ink-400);
  pointer-events: none;
  user-select: none;
  white-space: nowrap;
}
/* textarea 多行版：贴左上角，不垂直居中 */
.fc-ph.ta {
  top: 6px;
  height: auto;
  display: block;
  line-height: 1.5;
}
/* 下拉框占位文字同样不可选中 */
:deep(.el-select__placeholder) {
  user-select: none;
}
.su-clear {
  flex: none;
  align-self: center;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  margin-right: 2px;
  border: none;
  border-radius: 50%;
  background: transparent;
  color: var(--ink-400);
  cursor: pointer;
  padding: 0;
}
.su-clear:hover {
  background: var(--bg-soft);
  color: var(--ink-700);
}
.su-btn {
  flex: none;
  border: none;
  background: var(--primary-soft);
  color: var(--primary-hover);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  padding: 0 14px;
}
.su-btn:hover {
  background: var(--brand-200);
}

.imp-file {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 18px 12px;
  border: 1px dashed var(--line-400, #ccc);
  border-radius: 8px;
  cursor: pointer;
  color: var(--ink-600, #666);
  transition: border-color 0.15s;
}
.imp-file:hover {
  border-color: var(--brand-600, #4a7dff);
}
.imp-file.active {
  border-color: var(--brand-600, #4a7dff);
  color: var(--ink-900, #111);
}
.imp-file input {
  display: none;
}
.imp-result {
  padding: 10px 12px;
  border-radius: 8px;
  background: var(--bg-100, #f6f7fa);
  font-size: 12px;
  line-height: 1.7;
}
.imp-errors {
  margin: 6px 0 0;
  padding-left: 18px;
  color: var(--danger-600, #d54941);
  max-height: 140px;
  overflow: auto;
}

/* P1-1 失败提示条：用警示色，但刻意不做整块红底 —— 红底在管理后台里的既有语义是
   "你这个操作被拒绝了"，而这里的语义是"数据没取到、可以重试"，两者混淆会让人以为是权限问题。 */
.load-fail {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--danger-100, #fbe3e1);
  background: var(--danger-50, #fef6f5);
  color: var(--danger-600, #d54941);
  font-size: 13px;
}
.load-fail-text {
  flex: 1;
  min-width: 0;
  line-height: 1.6;
}

/* P2 空态：给图标 + 主标题 + 说明三行，替掉 EP 那行「暂无数据」 */
.empty-block {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  padding: 28px 16px;
  color: var(--ink-400, #9aa3b2);
  line-height: 1.7;
}
.empty-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--ink-700, #3a4256);
}
/* 班级 / 专业单元格：两行紧凑排布，专业用小字弱化，避免和数据列抢注意力 */
.clazz-cell {
  display: flex;
  flex-direction: column;
  gap: 1px;
  line-height: 1.35;
  min-width: 0;
}
.clazz-name {
  font-size: 13px;
  color: var(--ink-800, #262c3a);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.clazz-cell .small {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
