<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';
import type { TableInstance } from 'element-plus';
import ZkIcon from '@/components/ZkIcon.vue';
import { changeCourseStatus, deleteCourse, exportCourses, getCourse, listCourses, updateOfferingScheduleConfig } from '@/api/admin/courses';
import type { AdminCourseOrderBy, AdminCourseVo } from '@/api/admin/courses';
import { getCertDetail } from '@/api/admin/certifications';
import { autoArrange, listSchedules } from '@/api/admin/schedules';
import { listClasses, listTerms } from '@/api/admin/basicdata';
import { getTeachingWeek } from '@/api/admin/config';
import { useUserStore } from '@/store/user';
import type { AdminCourseDetailVo, AdminOfferingVo, CertDetail, CertMaterial } from '@/types/admin';
import CreateCourseDialog from './CreateCourseDialog.vue';
import EditCourseDialog from './EditCourseDialog.vue';

/**
 * 课程总览（2026-10-29 新增；T-01 基础课程口径改造，2026-11-06）
 * ============================================================================
 * ★ T-01 起本页是【基础课程口径】：一门课可开 N 个学期/N 个老师，
 * 课程代码/教师/学期/人数四列从行上移除（开课明细在详情抽屉的「开课记录」区块，
 * 数据源 GET /courses/{id} 的 offerings[]）；新增课程编号/开课数两列。
 * 新建课程走两步向导（CreateCourseDialog：① 基础课程 → ② 开课）。
 * 状态词表：active 启用 / disabled 已停用 / certifying 认证中 / archived 已结课（学期结束自动归档）。
 * ★ 2026-12-09 起：列表默认不再返回 archived（后端 SQL 已排除），要查历史课选「已结课」筛选；
 *   已结课课程只读，编辑/改状态/排课一律被后端以 40906 拒绝。
 * ★ 2026-11-13 实测纠正一条旧注释：原写「creating/certifying 是审核状态、不再出现在本页」，
 *   但库里 `select status,count(*) from course` 实测 active 15 / **certifying 10** / archived 1
 *   ⇒ 这些行**真的会出现在列表里**（列表默认不按 status 过滤）。前端只映射了两个值，
 *   结果 10 行里 8 行裸奔英文 `certifying`。现补齐词表 + 徽标色 + 筛选下拉；
 *   未知状态仍原样透出（不吞成"未知"），但至少已覆盖后端全部真实取值。
 *
 * ★ 认证材料不是本页主数据：C-14 详情按 courseId 取，历史课程可能没有认证记录
 *   ⇒ 详情失败只降级成一句说明，不弹红条、不阻塞列表——这是"可选信息"，不是"页面必需数据"。
 */

const loading = ref(false);
/** 只为 clearSort 服务：清筛选时要同时熄灭表头排序箭头 */
const tableRef = ref<TableInstance>();
const rows = ref<AdminCourseVo[]>([]);
const total = ref(0);
/** 失败态与空态分开存：接口挂了不能显示成"没有课程"（账号页同款处理） */
const loadError = ref('');
const router = useRouter();
const userStore = useUserStore();
/** 新建课程（两步向导）：按钮显隐跟着权限走，与导出同思路 */
const canAdd = computed(() => userStore.hasPermi('admin:courses:add'));
/** T01-3 编辑基础信息（后端 PUT /courses/{id} 早就有，2026-11-18 补前端入口） */
const canEdit = computed(() => userStore.hasPermi('admin:courses:edit'));
/** G5 的另一半：下线用停用不用删（权限 admin:courses:disable） */
const canDisable = computed(() => userStore.hasPermi('admin:courses:disable'));
/** 详情抽屉「为这门课开课」：建课第二步权限 */
const canOffer = computed(() => userStore.hasPermi('admin:offerings:add'));

/* ---------------- 两步建课向导 ---------------- */
const dialogVisible = ref(false);
/** 传给向导的起点：null = 从第 1 步开始；有值 = 直接进第 2 步（为已有课程开课） */
const dialogCourse = ref<{ courseId: string; courseName: string; hours?: number | null } | null>(null);

function openCreate() {
  dialogCourse.value = null;
  dialogVisible.value = true;
}

function openOfferFor(course: { courseId: string; courseName: string; hours?: number | null }) {
  dialogCourse.value = course;
  dialogVisible.value = true;
}

/* 操作列「配置」（2026-11-26 业主：编辑与配置两个入口要挨在一起）：
 * 「编辑」改的是课程基础信息（编号/名称/学分/学时…），「配置」管的是谁教、教哪些班、几周几节，
 * 两件事分在两个列位置（操作列 vs 配置徽标列）确实容易找错。现在操作列并列出现。
 *
 * 落点按配置进度分三种，统一「点一次就到表单」：
 * - 没有任何教学班 → 直接开建课向导第 2 步（选学期/教师/班级/节奏），不用先进抽屉；
 * - 只有 1 条教学班 → 打开抽屉并就地展开该条的教学班设置（教师班级节奏同一块），
 *   省掉「查看 → 找到那一行 → 编辑教学班」两步；
 * - 多条 → 只打开抽屉（多条时替业主选哪条是猜，列表也不知道他要改哪个班）。
 * 无 admin:offerings:add 权限时退化为打开详情，不给死按钮。
 */
async function openConfigFor(row: AdminCourseVo) {
  if (!canOffer.value) {
    void openDetail(row);
    return;
  }
  // 列表行带 offeringCount；抽屉详情 VO 没有这个字段（见 openEdit 的注释），两种入参都要能用
  const count = row.offeringCount === null || row.offeringCount === undefined ? null : Number(row.offeringCount);
  if (count === 0) {
    // 一条教学班都没有：直接进建课向导第 2 步，不必先开抽屉
    openOfferFor(row);
    return;
  }
  await openDetail(row);
  const list = detailData.value?.offerings ?? [];
  // 列表与详情不一致（别处刚删过）时抽屉本身就是「新增配置」空态，不重复弹向导
  if (list.length === 1) void openSchedCfg(list[0]);
}

/** B-7 重新排课（2026-11-10）：对某条开课记录重跑 auto-arrange。失败不影响既有课次 */
const rearrangingId = ref('');
async function onRearrange(o: { offeringId: string; termCode?: string }) {
  try {
    await ElMessageBox.confirm(
      `确定对 ${o.termCode || '该学期'} 的开课记录重新自动排课？已有的课次会被按教学周重新生成。`,
      '重新排课',
      { type: 'warning', confirmButtonText: '确认重排', cancelButtonText: '取消' }
    );
  } catch {
    return;
  }
  rearrangingId.value = o.offeringId;
  try {
    await autoArrange({ offeringId: o.offeringId });
    ElMessage.success('自动排课完成，可到「智能排课」页查看与微调');
    // 刷新抽屉里的课次数：openDetail 是按行对象打开的，这里就地重拉 offerings
    detailOfferLoading.value = true;
    try {
      detailData.value = await getCourse(detailCourse.value?.courseId ?? '');
    } catch {
      /* 保留旧数据 */
    } finally {
      detailOfferLoading.value = false;
    }
  } catch {
    /* request.ts 已弹后端原话 */
  } finally {
    rearrangingId.value = '';
  }
}

/* ---------- 批次7 排课配置（录音口径：排课前先在课程详情选好 一共多少课时 / 一周几节 / 第几周到第几周） ----------
 * 每条「进行中」开课记录就地展开小表单；第X周~第Y周换算为 weekFrom + weekCount（Y-X+1）。
 * 总课时留空 = 按周数×每周节次自然铺满；填了则排满该节次总数即停（auto-arrange 幂等补差额）。
 *
 * ★ 量纲（2026-11-16 业主确认）：1 学时 = 50 分钟；class_period 一个节次 = 「1-2 节」08:00–09:50
 *   = 110 分钟 = 2 学时 × 50 分钟 + 10 分钟课间休息。
 *   ⇒ 一个节次算 **2 学时**、但场地/教师占用是 110 分钟（含休息），换算时两者不能混用。
 *   而 offering.total_lessons 存的是【节次】而非学时（OfferingScheduleConfigBo 原文「节次口径，排满即停」）。
 *   业务确认的对应关系：周数 = 课程学时 ÷ 2 ÷ 每周节次。
 *     64 学时 ÷ 2 = 32 节次，每周 2 节 ⇒ 16 周；56 学时 ⇒ 28 节次，每周 2 节 ⇒ 14 周。
 *   界面若把节次直接标成「课时」，按学时填 64 会让后端排出 64 节次（=128 学时）⇒ 需 32 周，
 *   超出学期周数被截断，后段课时永远排不进去。故界面一律标「节次」并括注等值学时。 */
const HOURS_PER_PERIOD = 2;

const schedCfgId = ref('');
const schedCfgSaving = ref(false);
/* 2026-11-16 业主：「按学时算」按钮不要，直接输入总学时就行。
 * 抽屉里这条「修改配置」与建课向导同口径：只填 起始周 / 每周节次 / 总学时，
 * 节次数（= 学时 ÷ 2）与结束周全部派生，不再让人手填节次再点按钮对齐。 */
const schedCfgForm = reactive({
  weekFrom: 1,
  lessonsPerWeek: 1,
  /** 总学时（可编辑；默认取该配置已有节次×2，否则取课程学时） */
  hours: null as number | null,
  /**
   * 逐节单双周（2026-11-25）：第 i 项 = 每周第 i 节，取值 all/odd/even。
   * ★ 它参与周数换算（这是「48 学时、每周 2 节、第 2 节只上单周」能配出 16 周的关键）：
   *   每周有效节次 = all 记 1、odd/even 记「该周是否轮到」，逐周累加到总节次为止，
   *   所以同一份学时在不同单双周方案下算出的周数不同，不能再按 节次 ÷ 每周节次 简单除。
   */
  weekPatterns: ['all'] as Array<'all' | 'odd' | 'even'>,
  /** 面向班级（clazzId 字符串数组）：[] = 改成不绑班级（选修课） */
  clazzIds: [] as string[]
});

/* ---------- 教学班编辑用的班级下拉（惰性加载，只在本页展开编辑时才拉） ---------- */
const clazzPicker = ref<Array<{ value: string; label: string }>>([]);
const pickersLoading = ref(false);
let pickersLoaded = false;

/**
 * 学期教学周上界（第几周为止）：`biz_config` teaching.week.from + count − 1，现网 1~18。
 * 2026-11-23：与建课向导、智能排课页同口径 —— 一律截到硬编码第 30 周的话，
 * 64 学时 × 每周 1 节会配出一条 30 周的窗口，在 18 周的学期里根本排不满。
 */
const termWeekMax = ref(18);
let termWeekLoaded = false;

async function ensureTermWeekMax() {
  if (termWeekLoaded) return;
  termWeekLoaded = true;
  try {
    const res = await getTeachingWeek();
    const from = Number(res?.weekFrom ?? 1) || 1;
    const cnt = Number(res?.weekCount ?? termWeekMax.value) || termWeekMax.value;
    termWeekMax.value = from + cnt - 1;
  } catch {
    /* 配置接口不可用：保持 18 兜底 */
  }
}

/** 拉班级全量选项（授课教师不在这里选：教学班行头已经显示教师，编辑区不重复选） */
async function ensurePickers() {
  if (pickersLoaded || pickersLoading.value) return;
  pickersLoading.value = true;
  try {
    const cs = await listClasses({ page: 1, pageSize: 300 });
    clazzPicker.value = (cs?.list ?? [])
      .filter(c => c.clazzId)
      .map(c => ({ value: String(c.clazzId), label: String(c.clazzName ?? c.clazzId) }));
    pickersLoaded = clazzPicker.value.length > 0;
  } catch {
    /* 请求层已提示；班级下拉留空，保存时不提交班级字段 */
  } finally {
    pickersLoading.value = false;
  }
}

/** 打开编辑时的班级快照：保存时做差集，没动过就不提交（避免无意义覆盖已排课次） */
const schedCfgClassSnapshot = ref<string[]>([]);
/** 库里存的班级名有对不上 id 的（历史占位值 / 班级已删）⇒ 班级改动不可靠，本次不允许改班级 */
const schedCfgClassUnresolved = ref(false);

/**
 * 某一周该上几节 —— 与后端 `AdminAutoArrangeServiceImpl.countActiveSlots` 同一口径：
 * odd = 学期第 1、3、5… 周（按学期起点锚定的**绝对周号**奇偶，不是区间内的相对序号）。
 */
function activeSlotsOf(patterns: ReadonlyArray<'all' | 'odd' | 'even'>, weekNo: number): number {
  const oddWeek = weekNo % 2 === 1;
  let n = 0;
  for (const p of patterns) {
    if (p === 'all' || (p === 'odd' && oddWeek) || (p === 'even' && !oddWeek)) n += 1;
  }
  return n;
}

/** 「每周节次」变动时把单双周数组对齐到该长度（已有选择保留，新增的那节默认「每周」） */
function syncPatternLen() {
  const len = Math.max(1, Math.min(7, Math.floor(Number(schedCfgForm.lessonsPerWeek) || 1)));
  const cur = [...schedCfgForm.weekPatterns];
  schedCfgForm.weekPatterns = Array.from({ length: len }, (_, i) => cur[i] ?? 'all');
}

/** 单双周方案按「每周节次」归一化：缺的补 all、多的截掉（与后端 normalizeWeekPatterns 一致） */
const schedCfgPatterns = computed<Array<'all' | 'odd' | 'even'>>(() => {
  const perWeek = Math.max(1, Math.min(7, Math.floor(Number(schedCfgForm.lessonsPerWeek) || 1)));
  const out: Array<'all' | 'odd' | 'even'> = [];
  for (let i = 0; i < perWeek; i++) {
    const v = schedCfgForm.weekPatterns[i];
    out.push(v === 'odd' || v === 'even' ? v : 'all');
  }
  return out;
});

/**
 * 表单内实时换算：总学时 → 节次 → 结束周（全部是派生值，不落库）。
 *
 * ★ 2026-11-25 改口径：周数**逐周累加**该周实际节数，不再用 `节次 ÷ 每周节次`。
 *   业主给的例子：48 学时（24 节次）、每周 2 节、第 2 节只上单周
 *   ⇒ 每周轮流上 3 节 / 2 节 ⇒ 24 节次正好铺满 16 周（16 节 + 8 节）。
 *   老的除法会算成 12 周，把那 8 个单周的第 2 节直接挤掉。
 */
const schedCfgPreview = computed(() => {
  const perWeek = Math.max(1, Math.floor(Number(schedCfgForm.lessonsPerWeek) || 1));
  const from = Math.max(1, Math.floor(Number(schedCfgForm.weekFrom) || 1));
  const patterns = schedCfgPatterns.value;
  const h = Number(schedCfgForm.hours);
  const hours = Number.isFinite(h) && h > 0 ? h : null;
  const periods = hours === null ? null : Math.ceil(hours / HOURS_PER_PERIOD);

  /** 单周 / 双周各上几节（纯展示：让「第 2 节单周」这种方案一眼看清） */
  const oddSlots = activeSlotsOf(patterns, 1);
  const evenSlots = activeSlotsOf(patterns, 2);
  const hasParity = patterns.some(p => p !== 'all');

  const maxWeek = termWeekMax.value;
  let weeks: number | null = null;
  let acc = 0;
  let weekTo: number | null = null;
  if (periods === null) {
    // 没填学时 ⇒ 按整学期自然铺满（与「留空 = 每周节次铺满窗口」的旧行为一致）
    weekTo = Math.max(from, maxWeek);
  } else {
    for (let w = from; w <= maxWeek; w++) {
      acc += activeSlotsOf(patterns, w);
      weeks = w - from + 1;
      weekTo = w;
      if (acc >= periods) break;
    }
  }

  const capacity = periods === null ? null : acc;
  const shortfall = periods === null || capacity === null ? 0 : Math.max(0, periods - capacity);
  const spanWeeks = weekTo === null ? null : weekTo - from + 1;
  return {
    hours,
    perWeek,
    periods,
    weeks,
    from,
    weekTo,
    spanWeeks,
    capacity,
    shortfall,
    oddSlots,
    evenSlots,
    hasParity,
    /** 铺满学时后仍撞到学期上界（后面几节排不进这个学期） */
    overflow: shortfall > 0 && weekTo !== null && weekTo >= maxWeek,
    /** 一句话方案，给「排课设置」那行汇总用 */
    patternLabel: hasParity
      ? patterns
          .map((p, i) => `第 ${i + 1} 节${p === 'all' ? '每周' : p === 'odd' ? '单周' : '双周'}`)
          .join('、')
      : ''
  };
});

/** 「未分班」等历史占位值不算真班级（与排课页 isNoClazzName 同词表口径） */
const NO_CLAZZ_TOKENS = new Set(['未分班', '无', '-', '—', 'n/a', 'none']);

function isNoClazzName(name?: string | null): boolean {
  const s = String(name ?? '').trim();
  return !s || NO_CLAZZ_TOKENS.has(s.toLowerCase());
}

/** 选修/通识可不配面向班级（业主 2026-11-16 口径，与排课页 needClazz 一致） */
function isElectiveType(courseType?: string | null): boolean {
  const t = String(courseType ?? '').trim().toLowerCase();
  return t === 'elective' || t === 'general';
}

/**
 * 一条配置是否「配置完整」（2026-11-16 业主口径：除了班级可不选，教师这些必选，选完才能进已配置）：
 * 节奏已保存（scheduleConfigured ≠ 0，字段缺失按旧包宽松处理）+ 教师已选 +（非选修）面向班级已填。
 */
function offeringComplete(o: AdminOfferingVo, courseType?: string | null): boolean {
  if (o.scheduleConfigured !== undefined && o.scheduleConfigured !== null && Number(o.scheduleConfigured) === 0) return false;
  if (!o.teacherId) return false;
  if (isElectiveType(courseType)) return true;
  const clazzes = (Array.isArray(o.targetClasses) ? o.targetClasses : []).map(x => String(x ?? '').trim()).filter(x => !isNoClazzName(x));
  return clazzes.length > 0 || !isNoClazzName(o.classKey);
}

/** 课程行是否「已配置」——与「配置」列同一判据（后端 AdminCourseMapper 已算好 offeringIncomplete）：
 *  有开课记录（offeringCount>0）且没有一条配置不完整。旧运行包不下发 offeringIncomplete，
 *  退化成只看 offeringCount，跟列上的旧口径一致。 */
function isConfigured(row: AdminCourseVo): boolean {
  return Number(row.offeringCount ?? 0) > 0 && !row.offeringIncomplete;
}

/** 抽屉「配置」徽章：有配置且全部完整才算已配置（缺一项都还显示未配置，点进去补） */
const drawerConfigured = computed(() => {
  const offs = detailData.value?.offerings ?? [];
  return offs.length > 0 && offs.every(o => offeringComplete(o, detailData.value?.courseType ?? detailCourse.value?.courseType));
});

/** 逐节单双周的一句话摘要：「第 2 节单周、第 3 节双周」；全每周返回空串 */
function patternSummary(raw?: string | null): string {
  return String(raw ?? '')
    .split(',')
    .map(s => s.trim().toLowerCase())
    .map((p, i) => (p === 'odd' ? `第 ${i + 1} 节单周` : p === 'even' ? `第 ${i + 1} 节双周` : ''))
    .filter(Boolean)
    .join('、');
}

function schedCfgLabel(o: AdminOfferingVo) {
  const from = o.weekFrom ?? 1;
  const weeks = o.weekCount ?? 0;
  const perWeek = o.lessonsPerWeek ?? 1;
  const total = o.totalLessons ?? weeks * perWeek;
  // 2026-11-13 业主反馈：未配置排课节奏的课不可参与自动排课，需在此显式提示
  if (o.scheduleConfigured === 0) return '未配置（不可自动排课）——请保存一次排课设置';
  if (!weeks) return '未设置（缺省整学期 · 每周 1 节）';
  const pat = patternSummary(o.weekPatterns);
  return `第 ${from}~${from + weeks - 1} 周 · 每周 ${perWeek} 节${pat ? `（${pat}）` : ''} · 共 ${total} 节次（= ${total * HOURS_PER_PERIOD} 学时）`;
}

async function openSchedCfg(o: AdminOfferingVo) {
  schedCfgId.value = o.offeringId;
  schedCfgForm.weekFrom = o.weekFrom ?? 1;
  schedCfgForm.lessonsPerWeek = o.lessonsPerWeek ?? 1;
  // 总学时默认取课程本身的学时（学时是课程权威属性，配置只是把它摊到周次上）；
  // 课程没填学时才用已存配置反推（周跨度 × 每周节次 × 2）。
  schedCfgForm.hours = detailData.value?.hours ?? (o.weekCount ? o.weekCount * (o.lessonsPerWeek ?? 1) * HOURS_PER_PERIOD : null);

  // 授课教师只在「新增教学班」时选（教学班行里一直显示教师，编辑区不再重复选一次）
  schedCfgForm.clazzIds = [];
  schedCfgClassSnapshot.value = [];
  schedCfgClassUnresolved.value = false;
  // 逐节单双周回填：库里存的是 "all,odd" 这种逗号串，按每周节次补齐（缺的按每周上）
  const stored = String(o.weekPatterns ?? '')
    .split(',')
    .map(s => s.trim().toLowerCase())
    .filter(Boolean);
  schedCfgForm.weekPatterns = Array.from({ length: Math.max(1, Number(o.lessonsPerWeek) || 1) }, (_, i) =>
    stored[i] === 'odd' ? 'odd' : stored[i] === 'even' ? 'even' : 'all'
  );

  await Promise.all([ensurePickers(), ensureTermWeekMax()]);
  // 库里存的是班级名数组，下拉要的是 clazzId ⇒ 按名字反查（历史占位值先剔掉）
  const names = (Array.isArray(o.targetClasses) ? o.targetClasses : [])
    .map(x => String(x ?? '').trim())
    .filter(x => !isNoClazzName(x));
  const byName = new Map(clazzPicker.value.map(c => [c.label, c.value]));
  const ids: string[] = [];
  for (const n of names) {
    const id = byName.get(n);
    if (id) {
      if (!ids.includes(id)) ids.push(id);
    } else {
      // 名字对不上 id（班级被删/改过名）⇒ 本次只读展示，不许提交班级，免得把已绑班级清空
      schedCfgClassUnresolved.value = true;
    }
  }
  schedCfgForm.clazzIds = ids;
  schedCfgClassSnapshot.value = [...ids];
}

async function saveSchedCfg(o: AdminOfferingVo) {
  const { hours, periods, weekTo, spanWeeks } = schedCfgPreview.value;
  const weekFrom = schedCfgForm.weekFrom;
  const lessonsPerWeek = schedCfgForm.lessonsPerWeek;
  if (hours === null || periods === null || weekTo === null || spanWeeks === null) {
    ElMessage.warning('请先填写该配置的总学时，节次数与结束周会自动算出');
    return;
  }
  // 节次铺不进本学期：拦住，否则会存下一条「每周 N 节 × 18 周」根本排不完的配置
  if (schedCfgPreview.value.shortfall > 0) {
    ElMessage.warning(
      `每周 ${lessonsPerWeek} 节 × ${spanWeeks} 周（第 ${weekFrom}~${weekTo} 周）最多排 ${schedCfgPreview.value.capacity} 节次，还差 ${schedCfgPreview.value.shortfall} 节次排不进本学期，请提高每周节次`
    );
    return;
  }
  schedCfgSaving.value = true;
  try {
    // 节奏 + 逐节单双周一起提交；班级只在动过时传（后端不传 = 不改，避免无意义覆盖已排课次）
    const payload: Parameters<typeof updateOfferingScheduleConfig>[1] = {
      weekFrom: schedCfgForm.weekFrom,
      weekCount: spanWeeks,
      lessonsPerWeek,
      totalLessons: periods,
      // 全「每周」也要传：不传 = 保留库里旧方案，用户刚把单双周改回每周就会不生效
      weekPatterns: [...schedCfgPatterns.value]
    };
    const classNow = [...schedCfgForm.clazzIds].sort();
    const classBefore = [...schedCfgClassSnapshot.value].sort();
    const classChanged = classNow.join(',') !== classBefore.join(',');
    if (classChanged && schedCfgClassUnresolved.value) {
      ElMessage.warning('这条配置的班级与班级名单对不上（班级可能已被删除或改名），本次未改班级；可到「智能排课」页的课程配置里重新绑定');
      return;
    }
    if (classChanged) payload.clazzIds = classNow;
    await updateOfferingScheduleConfig(o.offeringId, payload);
    ElMessage.success(
      classChanged
        ? '教学班已保存：班级已同步到已排课次，节奏与单双周按新设置执行'
        : '排课配置已保存，自动排课将按新节奏执行'
    );
    schedCfgId.value = '';
    detailOfferLoading.value = true;
    try {
      detailData.value = await getCourse(detailCourse.value?.courseId ?? '');
    } catch {
      /* 保留旧数据 */
    } finally {
      detailOfferLoading.value = false;
    }
  } catch {
    /* request.ts 已弹后端原话 */
  } finally {
    schedCfgSaving.value = false;
  }
}

/** 停用 / 启用（幂等；后端不级联动开课记录与课次） */
const toggling = ref('');
async function toggleStatus(row: AdminCourseVo) {
  const toDisable = row.status === 'active';  const verb = toDisable ? '停用' : '启用';
  try {
    await ElMessageBox.confirm(
      toDisable
        ? `确定停用课程「${row.courseName}」？停用后不能再为它开新课次/新课；已开的开课记录与课次不受影响。`
        : `确定启用课程「${row.courseName}」？`,
      `${verb}课程`,
      { type: 'warning', confirmButtonText: `确认${verb}`, cancelButtonText: '取消' }
    );
  } catch {
    return;
  }
  toggling.value = row.courseId;
  try {
    await changeCourseStatus(row.courseId, toDisable ? 'disabled' : 'active');
    ElMessage.success(`已${verb}课程「${row.courseName}」`);
    await fetchList();
  } catch {
    /* request.ts 已弹后端原话 */
  } finally {
    toggling.value = '';
  }
}

/**
 * 导出按钮的显示条件是「真有这个权限」，不是「后端换了包」：
 * admin:courses:export 目前既没建菜单也没授角色（10-29 实测 /system/menu/list 里无此 perms），
 * 非超管账号点了必然 403。规范做法是没权限就不显示，而不是摆一个点不动的按钮。
 */
const canExport = computed(() => userStore.hasPermi('admin:courses:export'));
/** scheduleState：排课状态筛选（'' 全部 / 'scheduled' 已排课 / 'unscheduled' 未排课）
 *  见下方 fetchList 的说明：这个条件没法交给后端分页，只能本地筛。
 *  cfgState：配置情况筛选（'' 全部 / 'configured' 已配置 / 'unconfigured' 未配置）
 *  ★ 2026-11-18 业主：认证取消后「认证中」这个状态筛选没意义了，换成「是否配置」。
 *    判据与「配置」列同源（offeringCount>0 且 offeringIncomplete=0），同样只能本地筛。 */
const query = reactive<{
  page: number;
  pageSize: number;
  keyword: string;
  /** 学期筛选（term.term_id，T-01 换口径：命中"该学期有开课记录"的课程） */
  termId: string;
  /** 状态筛选（T-01：active/disabled；'' = 全部，不再固定 active） */
  status: string;
  scheduleState: string;
  cfgState: string;
  orderBy: AdminCourseOrderBy | '';
  orderDir: 'asc' | 'desc' | '';
}>({ page: 1, pageSize: 10, keyword: '', termId: '', status: '', scheduleState: '', cfgState: '', orderBy: '', orderDir: '' });
/** 排课筛选下的补充说明（例如全量没拉完），空串=无话可说 */
const filterNote = ref('');
/** 是否存在任一筛选条件：决定空态给「清空筛选」还是「去课程审核」 */
const hasFilter = computed(
  () => !!query.keyword.trim() || !!query.termId || !!query.status || !!query.scheduleState || !!query.cfgState
);

const terms = ref<{ termId: string; name: string; code: string }[]>([]);
const termOptionsReady = computed(() => terms.value.length > 0);

/**
 * 课程状态词表。
 * ★ 取值以库为准（2026-11-13 实测 `course.status`：active 15 / certifying 10 / archived 1），
 *   不是以"T-01 只写两值"的设计意图为准 —— 设计意图只约束**新增**的写入，
 *   历史行和被驳回的行仍是 certifying（驳回会把 active 回退成 certifying，见本文 §reject）。
 *   `disabled` 保留：管理端「停用」动作写的就是它。
 * ★ 2026-12-09：`archived` 由「学期结束」的定时任务自动写入，界面统一叫**已结课**（不再叫已归档）——
 *   动作是归档，状态是结课；已结课的课程只读，且默认不出现在列表里（选「已结课」筛选才看得到）。
 */
const STATUS_LABEL: Record<string, string> = {
  active: '启用',
  disabled: '已停用',
  certifying: '认证中',
  archived: '已结课',
  creating: '草稿'
};
const STATUS_BADGE: Record<string, string> = {
  active: 'badge-success',
  disabled: 'badge-neutral',
  certifying: 'badge-warning',
  archived: 'badge-neutral',
  creating: 'badge-neutral'
};
const statusLabel = (s: string) => STATUS_LABEL[s] ?? s ?? '—';
const statusBadge = (s: string) => STATUS_BADGE[s] ?? 'badge-neutral';

/* ---------------- 排课情况（2026-10-29 业主新增列）----------------
 * 课程列表接口（C-12）没有排课字段，只能从课次接口反查：
 *   GET /api/v1/admin/schedules?startDate&endDate&pageSize 一次拉回课次，按 courseId 聚合计数。
 * ★ 三个实测要点（10-29，8080）：
 * 1. 必须走**管理端路径** `/api/v1/admin/schedules`：学生端 `/api/v1/schedules` 按当前登录者过滤，
 *    管理员调它恒返回 0 条（实测 0，差点误判成"全都没排课"）。
 * 2. `startDate`/`endDate` 是**必填**（缺了直接 code=422「startDate 与 endDate 不能为空」）。
 *    "是否排过课"是历史事实、不该受区间限制 ⇒ 给一个足够宽的区间（后端不校验跨度，实测 2000~2100 可拿全量）。
 * 3. 返回里的 `deleted` 默认已排除软删（实测 313 条全为 0）⇒ 放回待排的课次不会误算成"已排课"。
 * 一次拉不完（total > 拉回数）时只统计已拉部分，并把列头标注为统计不全，不假装是全量。
 */
const scheduleCount = ref<Map<string, number>>(new Map());
const scheduleStatsLoading = ref(false);
/** 统计是否成功拿到过。★ 不能只看 Map 是否为空：接口失败时 Map 也是空的，
 *  若此时把"没有记录"当"0 节"，整页课程会全部误报成「未排课」——所以失败一律显示 — */
const scheduleStatsReady = ref(false);
/** 课次总量超过一次拉取上限 ⇒ 计数是部分统计，列头要说明，不能让用户当全量看 */
const scheduleStatsPartial = ref(false);
const SCHEDULE_WIDE_START = '2000-01-01';
const SCHEDULE_WIDE_END = '2100-12-31';
const SCHEDULE_FETCH_LIMIT = 1000;

/* ---------------- 后端能力探测（2026-10-29）----------------
 * 后端 5edbfbb 给课程列表补了 scheduleCount 字段、orderBy/orderDir 排序、POST /export 导出，
 * 但**运行包（8080 的 10-26 包）还没有**：实测无 scheduleCount 字段、asc/desc 顺序完全一致、
 * POST /export 返回 code:500「Request method 'POST' is not supported」。
 * 所以这里用「列表首行有没有 scheduleCount 这个 key」当版本探针——一次列表请求即可判断，
 * 不用额外打探测请求，也不会误判（旧包是**没有这个 key**，不是值为 null）：
 *   新包 → 课次数直接用字段（零请求零聚合）、表头可服务端排序、导出可用
 *   旧包 → 回退到课次接口聚合、排序表头禁用（否则点了没反应更像 bug）、导出按钮明确提示不可用
 */
const serverHasScheduleCount = ref(false);
/** 排序与导出同属 5edbfbb 这一批，一次探测同时决定三者 */
const canServerSort = computed(() => serverHasScheduleCount.value);

async function loadScheduleCounts() {
  scheduleStatsLoading.value = true;
  try {
    const res = await listSchedules({
      startDate: SCHEDULE_WIDE_START,
      endDate: SCHEDULE_WIDE_END,
      page: 1,
      pageSize: SCHEDULE_FETCH_LIMIT
    });
    const list = res?.list ?? [];
    const m = new Map<string, number>();
    for (const c of list) {
      const id = String(c.courseId ?? '');
      if (!id) continue;
      m.set(id, (m.get(id) ?? 0) + 1);
    }
    scheduleCount.value = m;
    scheduleStatsPartial.value = (res?.total ?? 0) > list.length;
    scheduleStatsReady.value = true;
  } catch {
    /* 排课情况是附加信息：拉不到就显示 —，不影响课程列表本身（与认证材料同思路） */
    scheduleCount.value = new Map();
    scheduleStatsPartial.value = false;
    scheduleStatsReady.value = false;
  } finally {
    scheduleStatsLoading.value = false;
  }
  // 返回是否拿到：排课状态筛选依赖它，拿不到就不能假装筛过了（否则会筛出空列表冒充"没有未排课的课"）
  return scheduleStatsReady.value;
}

/** 该课程的节次数；null = 数字还没拿到（与"0 节/未排课"必须区分开，否则会误报未排课）
 *  ★ 优先用后端字段（新包）：一行就带着课次数，既不用拉 1000 条课次，也不会因拉取上限漏数；
 *    旧包没有这个 key，才回退到本页聚合的 Map。判断用 typeof，0 是合法值。 */
function scheduledCount(row: AdminCourseVo): number | null {
  if (typeof row.scheduleCount === 'number') return row.scheduleCount;
  if (!scheduleStatsReady.value) return null;
  return scheduleCount.value.get(String(row.courseId)) ?? 0;
}

/** 「排课情况」列头悬浮说明：把"数据来源 + 能否排序"一次讲清，避免用户点了表头没反应却不知道为什么。
 *  ★ 口径（2026-11-16 后端 P2-4 改定）：scheduleCount 按**当前学期**课次统计（与排课页默认口径一致），
 *    不再是全部课次累加 —— 文案跟着改，否则「列显示 0 节但这课明明排过课」会被当成 bug 报上来。 */
const scheduleHeaderTitle = computed(() => {
  const base = scheduleStatsPartial.value
    ? '课次总数超出单次拉取上限，此处仅统计已拉取部分'
    : '按当前学期课次统计，放回待排的课次不计入';
  return canServerSort.value
    ? `${base}；点表头可按课次数排序`
    : `${base}；当前运行包不支持服务端排序，换包后可按课次数排序`;
});

async function loadTerms() {
  try {
    // ★ listTerms 的形参必填（BasicDataQuery），不传会类型报错；这里给一页足够用的量
    const res = await listTerms({ page: 1, pageSize: 50 });
    terms.value = (res?.list ?? [])
      .filter((t) => t.name || t.code)
      .map((t) => ({
        // ★ 主键一律字符串（19 位雪花 id 过 Number 会丢精度）；筛选值也用 termId 而不是学期名
        termId: String(t.termId ?? ''),
        name: String(t.name ?? t.code ?? ''),
        code: String(t.code ?? '')
      }));
  } catch {
    /* 学期下拉是辅助筛选，拉不到不影响列表（可按关键词搜）；不打扰用户 */
    terms.value = [];
  }
}

/**
 * 列表取数
 * ----------------------------------------------------------------------------
 * 两种模式，按「有没有启用排课状态筛选」分流：
 *  A. 默认（不按排课筛）：服务端分页，与之前一致——数据量变大后这才是正解。
 *  B. 按排课状态筛：**只能本地筛**。原因是排课节次并不在课程列表接口里，
 *     而是本页用课次接口聚合出来的 Map（见上方排课情况注释）；服务端分页的 total
 *     是"全部 active 课程"的 total，拿它当筛选后的总数会直接把分页器画错。
 *     所以该模式下改为「一次拉回全量 active（受关键词/学期约束）→ 本地过滤 → 本地分页」。
 *     ⚠️ 失效条件：active 课程数超过 SCHEDULE_FILTER_FETCH_LIMIT 时只能筛到已拉部分，
 *     此时页脚会明确写出"仅在已拉取的 N 门内筛选"，不假装是全量结果。
 */
const SCHEDULE_FILTER_FETCH_LIMIT = 500;

async function fetchList() {
  loading.value = true;
  try {
    // ★ T-01：status 不再固定 active（状态下拉筛选，默认全部）；
    //   semester 文本筛选换 termId（命中"该学期有开课记录"的课程）
    const base = {
      keyword: query.keyword.trim() || undefined,
      termId: query.termId || undefined,
      status: query.status || undefined,
      // 排序：白名单外的值后端会静默回退 courseId desc，所以这里只在有值时才传
      orderBy: query.orderBy || undefined,
      orderDir: query.orderDir || undefined
    };
    if (query.scheduleState || query.cfgState) {
      // 排课筛选的前提是"知道每门课的节次数"：新包行里直接带 scheduleCount，旧包才需要先聚合
      if (query.scheduleState && !serverHasScheduleCount.value && !scheduleStatsReady.value) {
        await loadScheduleCounts();
      }
      if (query.scheduleState && !serverHasScheduleCount.value && !scheduleStatsReady.value) {
        rows.value = [];
        total.value = 0;
        filterNote.value = '';
        loadError.value = '排课情况统计未取到，无法按排课状态筛选。可清空「排课情况」条件，或稍后重试。';
        return;
      }
      const res = await listCourses({ ...base, page: 1, pageSize: SCHEDULE_FILTER_FETCH_LIMIT });
      const all = res?.list ?? [];
      detectCapabilities(all);
      const onlyScheduled = query.scheduleState === 'scheduled';
      // 逐行判断：有新字段用字段（0 是合法的"未排课"），没有才查聚合 Map
      const countOf = (c: AdminCourseVo) =>
        typeof c.scheduleCount === 'number' ? c.scheduleCount : scheduleCount.value.get(String(c.courseId)) ?? 0;
      // 两个本地筛选可以叠加：先按排课情况，再按配置情况，顺序不影响结果（都是行级布尔判断）
      const notes: string[] = [];
      let filtered = all;
      if (query.scheduleState) {
        filtered = filtered.filter((c) => (onlyScheduled ? countOf(c) > 0 : countOf(c) === 0));
        notes.push(`排课情况=${onlyScheduled ? '已排课' : '未排课'}`);
      }
      if (query.cfgState) {
        const wantConfigured = query.cfgState === 'configured';
        filtered = filtered.filter((c) => isConfigured(c) === wantConfigured);
        notes.push(`配置情况=${wantConfigured ? '已配置' : '未配置'}`);
      }
      total.value = filtered.length;
      const start = (query.page - 1) * query.pageSize;
      rows.value = filtered.slice(start, start + query.pageSize);
      const serverTotal = res?.total ?? 0;
      filterNote.value =
        serverTotal > all.length
          ? `筛选仅在已拉取的 ${all.length} 门课内进行（共 ${serverTotal} 门，超出单次拉取上限 ${SCHEDULE_FILTER_FETCH_LIMIT}）`
          : `按 ${notes.join('、')} 筛选：${filtered.length} 门`;
      loadError.value = '';
      return;
    }
    filterNote.value = '';
    const res = await listCourses({ ...base, page: query.page, pageSize: query.pageSize });
    rows.value = res?.list ?? [];
    total.value = res?.total ?? 0;
    detectCapabilities(rows.value);
    loadError.value = '';
  } catch {
    /* 失败必须清列表 + 归零总数，否则会留着上一次筛选的结果冒充本次结果 */
    rows.value = [];
    total.value = 0;
    filterNote.value = '';
    loadError.value = '课程列表加载失败：没有取到课程数据，可能是网络中断、后端服务未启动或登录状态已过期。';
  } finally {
    loading.value = false;
  }
}

/**
 * 版本探针：用"首行有没有 scheduleCount 这个 key"判断后端是不是 5edbfbb 之后的新包。
 * ★ 空列表不更新结论（没法判断），保留上一次结果 —— 否则筛选到空页会把能力误判成"旧包"，
 *   排序表头突然变灰、导出按钮突然不可用，看着像故障。
 */
function detectCapabilities(list: AdminCourseVo[]) {
  if (!list.length) return;
  serverHasScheduleCount.value = 'scheduleCount' in list[0];
}

/** 表头排序（服务端）：element 的 sort-change 给 { prop, order: 'ascending'|'descending'|null } */
function onSortChange({ prop, order }: { prop: string; order: string | null }) {
  if (!canServerSort.value) return;
  if (!order || !prop) {
    query.orderBy = '';
    query.orderDir = '';
  } else {
    query.orderBy = prop as AdminCourseOrderBy;
    query.orderDir = order === 'ascending' ? 'asc' : 'desc';
  }
  query.page = 1;
  fetchList();
}

function onSearch() {
  query.page = 1;
  fetchList();
}

function resetQuery() {
  query.keyword = '';
  query.termId = '';
  query.status = '';
  query.scheduleState = '';
  query.cfgState = '';
  query.orderBy = '';
  query.orderDir = '';
  query.page = 1;
  // 表头的排序箭头是 el-table 自己的状态，清 query 不会让它熄灭 —— 不调这个，
  // 会出现"箭头还亮着但数据已按默认序"的错位显示
  tableRef.value?.clearSort();
  fetchList();
}

/** 刷新：保留当前筛选与排序，重拉列表（新包不必再拉课次；旧包顺带刷新聚合） */
async function refreshAll() {
  await fetchList();
  if (!serverHasScheduleCount.value) void loadScheduleCounts();
}

/** 跳排课页并只看这门课。
 *  ★ 排课页（schedule/index.vue:612-624）**已支持** ?course=<courseId> 参数，
 *  它只在"切专业"时才校验并清空 courseId，本跳转不改专业 ⇒ 不会被清掉。不需要改排课页。 */
function goSchedule(row: AdminCourseVo) {
  void router.push({ path: '/admin/schedule', query: { course: String(row.courseId) } });
}

/* ================= 列设置（A-1）=================
 * 依据 Ant Design Pro / 通用数据表规范：次要列可以藏，**主键列（课程名称）不能藏**——
 * 藏掉标识列以后用户没法确认这一行是谁。选择存 localStorage，下次进来还是这套列。
 */
interface ColumnDef {
  key: string;
  label: string;
  locked?: boolean;
}
/**
 * T-01 基础课程口径：删 课程代码/教师/学期/人数 四列（开课属性，一行不再有唯一值），
 * 加 课程编号/开课数 两列。列设置 storage key 同步换名 —— 旧 key 里存的偏好结构
 * 是旧列集合，直接复用会读到不存在的列名，换 key 等于一次性作废旧脏数据。
 */
const COLUMN_DEFS: ColumnDef[] = [
  { key: 'courseNo', label: '课程编号' },
  { key: 'courseName', label: '课程名称', locked: true },
  { key: 'status', label: '状态' },
  { key: 'offeringCount', label: '配置' },
  { key: 'scheduleCount', label: '排课情况' }
];
const COLUMN_STORAGE_KEY = 'zk_courses_columns_t01';
const columnVisible = reactive<Record<string, boolean>>({});
COLUMN_DEFS.forEach((c) => { columnVisible[c.key] = true; });
const visibleColumnCount = computed(() => COLUMN_DEFS.filter((c) => columnVisible[c.key]).length);

function loadColumnPrefs() {
  try {
    const raw = localStorage.getItem(COLUMN_STORAGE_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw) as Record<string, boolean>;
    for (const c of COLUMN_DEFS) {
      // locked 列一律强制可见：旧版本存过"名称隐藏"也要纠正回来
      if (c.locked) { columnVisible[c.key] = true; continue; }
      if (typeof saved[c.key] === 'boolean') columnVisible[c.key] = saved[c.key];
    }
  } catch {
    /* 存储内容坏了就当没存过，不影响使用 */
  }
}
function saveColumnPrefs() {
  try {
    localStorage.setItem(COLUMN_STORAGE_KEY, JSON.stringify(columnVisible));
  } catch {
    /* 隐私模式等写不进去：忽略，只影响"下次还记得" */
  }
}
loadColumnPrefs();

/* ================= 筛选条件 chips（A-2）=================
 * 筛完只剩几条时，用户最容易怀疑"数据是不是丢了"。把已生效条件摆成可逐个删除的 chip，
 * 一眼就知道"为什么少"。这是通用数据表规范里最常被提的一条。
 */
type FilterKey = 'keyword' | 'termId' | 'status' | 'scheduleState' | 'cfgState';
interface FilterChip {
  key: FilterKey;
  label: string;
  text: string;
}
const SCHEDULE_STATE_TEXT: Record<string, string> = { scheduled: '已排课', unscheduled: '未排课' };
const CFG_STATE_TEXT: Record<string, string> = { configured: '已配置', unconfigured: '未配置' };
const activeFilterChips = computed<FilterChip[]>(() => {
  const chips: FilterChip[] = [];
  if (query.keyword.trim()) chips.push({ key: 'keyword', label: '关键词', text: query.keyword.trim() });
  if (query.termId) {
    const term = terms.value.find((t) => t.termId === query.termId);
    chips.push({ key: 'termId', label: '学期', text: term ? `${term.name}（${term.code}）` : query.termId });
  }
  if (query.status) chips.push({ key: 'status', label: '状态', text: statusLabel(query.status) });
  if (query.scheduleState) {
    chips.push({ key: 'scheduleState', label: '排课情况', text: SCHEDULE_STATE_TEXT[query.scheduleState] ?? query.scheduleState });
  }
  if (query.cfgState) {
    chips.push({ key: 'cfgState', label: '配置情况', text: CFG_STATE_TEXT[query.cfgState] ?? query.cfgState });
  }
  return chips;
});

/** 逐项去掉某个条件（不用整页重置，其它条件保留） */
function removeFilter(key: FilterKey) {
  query[key] = '';
  query.page = 1;
  fetchList();
}

/* ================= 骨架屏（A-3）=================
 * 只在"首次加载、还一条都没有"时显示：之后刷新要保留旧数据（v-loading 盖一层就够了），
 * 否则每点一次搜索整张表闪成骨架，比转圈更晃眼。
 */
const showSkeleton = computed(() => loading.value && rows.value.length === 0 && !loadError.value);
/** 骨架条的宽度比例，大致对应真实列宽（编号/名称/状态/开课数/排课情况） */
const SKELETON_WIDTHS = ['11%', '30%', '12%', '13%', '18%'];

/* ================= 筛选视图（B-1）=================
 * 把"关键词 + 学期 + 排课情况 + 排序"存成一个命名视图，下次一键回到这个组合。
 * 存 localStorage：本项目没有"用户偏好"后端接口，不做跨设备同步（也不该假装做了）。
 */
interface FilterView {
  id: string;
  name: string;
  keyword: string;
  termId: string;
  status: string;
  scheduleState: string;
  cfgState?: string;
  orderBy: string;
  orderDir: string;
}
const VIEW_STORAGE_KEY = 'zk_courses_views';
/** T-01 白名单同步：semester/studentCount 列已删，新增 courseNo/offeringCount */
const ORDER_BY_WHITELIST: AdminCourseOrderBy[] = ['courseNo', 'scheduleCount', 'offeringCount'];
const savedViews = ref<FilterView[]>([]);

function loadViews() {
  try {
    const raw = localStorage.getItem(VIEW_STORAGE_KEY);
    if (!raw) return;
    const arr = JSON.parse(raw) as FilterView[];
    savedViews.value = Array.isArray(arr) ? arr.filter((v) => v && v.id && v.name) : [];
  } catch {
    savedViews.value = [];
  }
}
function persistViews() {
  try {
    localStorage.setItem(VIEW_STORAGE_KEY, JSON.stringify(savedViews.value));
  } catch {
    /* 忽略 */
  }
}
loadViews();

async function saveCurrentView() {
  if (!activeFilterChips.value.length) {
    ElMessage.info('当前没有筛选条件，先设好条件再保存');
    return;
  }
  let name = '';
  try {
    const { value } = await ElMessageBox.prompt('给这个筛选组合起个名字，下次一键回到这套条件', '保存筛选视图', {
      confirmButtonText: '保存',
      cancelButtonText: '取消',
      inputPlaceholder: '例如：本学期未排课',
      inputValidator: (v: string) => (v && v.trim() ? true : '名字不能为空')
    });
    name = value.trim();
  } catch {
    return; // 用户取消
  }
  const exist = savedViews.value.find((v) => v.name === name);
  const payload: FilterView = {
    id: exist?.id ?? String(Date.now()),
    name,
    keyword: query.keyword,
    termId: query.termId,
    status: query.status,
    scheduleState: query.scheduleState,
    cfgState: query.cfgState,
    orderBy: query.orderBy,
    orderDir: query.orderDir
  };
  // 同名覆盖而不是堆一堆同名视图
  savedViews.value = exist ? savedViews.value.map((v) => (v.id === exist.id ? payload : v)) : [...savedViews.value, payload];
  persistViews();
  ElMessage.success(`已保存视图「${name}」`);
}

function applyView(v: FilterView) {
  query.keyword = v.keyword ?? '';
  query.termId = v.termId ?? '';
  query.status = v.status ?? '';
  query.scheduleState = v.scheduleState ?? '';
  // 旧版本存的视图没有 cfgState 字段，缺省按"全部"处理，不能让它变成 undefined 传给后端
  query.cfgState = v.cfgState ?? '';
  // 白名单校验：视图是本地存的，可能来自旧版本或被手改，非法排序字段不能直接发给后端
  query.orderBy = ORDER_BY_WHITELIST.includes(v.orderBy as AdminCourseOrderBy) ? (v.orderBy as AdminCourseOrderBy) : '';
  query.orderDir = v.orderDir === 'asc' || v.orderDir === 'desc' ? v.orderDir : '';
  query.page = 1;
  fetchList();
}

async function deleteView(v: FilterView) {
  try {
    await ElMessageBox.confirm(`删除视图「${v.name}」？（只删这个保存的筛选组合，不动课程数据）`, '删除视图', {
      type: 'warning',
      confirmButtonText: '删除',
      cancelButtonText: '取消'
    });
  } catch {
    return;
  }
  savedViews.value = savedViews.value.filter((x) => x.id !== v.id);
  persistViews();
}

/* ================= 批量操作（B-2）=================
 * 规范要求：勾选后才出现批量栏、要显示已选数量，并且**必须说明后果**。
 * ★ G5 定案（2026-11-06）改语义：后端不再级联软删课次，而是
 *   「有开课记录或课次 ⇒ 409 拒绝删除」（业务码 40904，"如需下线请使用停用"）。
 *   所以批量删除的预期是"部分成功"：无开课记录的正常删、有开课记录的逐条被拒 ——
 *   确认框和批量栏必须把这两类人数说清，不能再用"课次会一并移除"的旧文案。
 */
const canRemove = computed(() => userStore.hasPermi('admin:courses:remove'));
const selectedRows = ref<AdminCourseVo[]>([]);
const batchDeleting = ref(false);
/** 勾选里可删除的课程（无开课记录且无课次） */
const selectedDeletable = computed(() =>
  selectedRows.value.filter((r) => ((r.offeringCount ?? 0) === 0 && (scheduledCount(r) ?? 0) === 0))
);
/** 勾选里会被拒绝的课程（有开课记录或课次） */
const selectedBlocked = computed(() =>
  selectedRows.value.filter((r) => (r.offeringCount ?? 0) > 0 || (scheduledCount(r) ?? 0) > 0)
);

function onSelectionChange(sel: AdminCourseVo[]) {
  selectedRows.value = sel;
}
function clearSelection() {
  tableRef.value?.clearSelection();
  selectedRows.value = [];
}

async function batchDelete() {
  const targets = selectedRows.value;
  if (!targets.length) {
    ElMessage.warning('请先勾选要删除的课程');
    return;
  }
  // G5 语义：有开课记录的课会被后端拒绝（40904）—— 提前说清，让用户自己决定要不要试
  const deletable = selectedDeletable.value.length;
  const blocked = selectedBlocked.value.length;
  const tip =
    `无开课记录的 ${deletable} 门将删除（软删，可追溯）；` +
    (blocked ? `有开课记录的 ${blocked} 门将被拒绝并逐条提示（如需下线请使用停用）。` : '。') +
    '确定执行？';
  try {
    await ElMessageBox.confirm(tip, '批量删除', { type: 'warning', confirmButtonText: '确认删除', cancelButtonText: '取消' });
  } catch {
    return;
  }
  batchDeleting.value = true;
  let ok = 0;
  const failures: string[] = [];
  // 后端只有单条删除接口，逐条发但**逐条收集结果**：一次失败（40904）不影响其余
  for (const row of targets) {
    try {
      await deleteCourse(row.courseId);
      ok += 1;
    } catch (e) {
      failures.push(`${row.courseName}：${(e as Error)?.message ?? '删除失败'}`);
    }
  }
  batchDeleting.value = false;
  clearSelection();
  await fetchList();
  if (!serverHasScheduleCount.value) void loadScheduleCounts();
  if (failures.length) {
    // 部分失败必须说清是哪几门、为什么——只报"删除失败"等于没说
    ElMessage.warning(`成功 ${ok} 门，失败 ${failures.length} 门：${failures.slice(0, 3).join('；')}${failures.length > 3 ? ' 等' : ''}`);
  } else {
    ElMessage.success(`已删除 ${ok} 门课程`);
  }
}

/* ---------------- 导出（C-12b）----------------
 * 按**当前筛选条件**导出（与列表同口径），但注意：排课状态是前端本地筛出来的，
 * 后端不认这个条件 ⇒ 带排课筛选时导出的仍是"该关键词/学期下的全部课程"。
 * 这一点必须明说，否则用户会以为导出的就是屏幕上看到的那些行。
 */
const exporting = ref(false);
const exportVisible = ref(false);
const exportForm = reactive({ keyword: '', termId: '', status: '' });
const exportCount = ref(0);
const exportRows = ref<AdminCourseVo[]>([]);
const exportCounting = ref(false);
let exportCountTimer: number | undefined;

function scheduleExportCount(delay = 250) {
  if (exportCountTimer) window.clearTimeout(exportCountTimer);
  exportCountTimer = window.setTimeout(countExport, delay);
}

async function countExport() {
  exportCounting.value = true;
  try {
    const res = await listCourses({
      page: 1,
      pageSize: 8,
      keyword: exportForm.keyword.trim() || undefined,
      termId: exportForm.termId || undefined,
      status: exportForm.status || undefined
    });
    exportCount.value = res?.total ?? 0;
    exportRows.value = res?.list ?? [];
  } catch {
    exportCount.value = 0;
    exportRows.value = [];
  } finally {
    exportCounting.value = false;
  }
}

function openExport() {
  if (!serverHasScheduleCount.value) {
    ElMessage.warning('当前运行包不支持课程导出，需后端换包后可用');
    return;
  }
  exportForm.keyword = query.keyword;
  exportForm.termId = query.termId;
  exportForm.status = query.status;
  exportVisible.value = true;
  scheduleExportCount(0);
}

watch(
  () => [exportForm.keyword, exportForm.termId, exportForm.status],
  () => scheduleExportCount()
);

async function onExport() {
  if (!serverHasScheduleCount.value) {
    ElMessage.warning('当前运行包不支持课程导出，需后端换包后可用');
    return;
  }
  if (!exportCount.value) {
    ElMessage.info('没有可导出的课程');
    return;
  }
  exporting.value = true;
  try {
    const blob = await exportCourses({
      keyword: exportForm.keyword.trim() || undefined,
      termId: exportForm.termId || undefined,
      status: exportForm.status || undefined,
      orderBy: query.orderBy || undefined,
      orderDir: query.orderDir || undefined
    });
    const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    saveBlob(blob, `课程清单-${stamp}.xlsx`);
    ElMessage.success(`已导出 ${exportCount.value} 门课程`);
    exportVisible.value = false;
  } catch {
    /* requestBlob 内部已经弹过具体原因 */
  } finally {
    exporting.value = false;
  }
}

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

/* ---------------- 详情抽屉 ---------------- */
const detailVisible = ref(false);
const detailCourse = ref<AdminCourseVo | null>(null);
const detail = ref<CertDetail | null>(null);
const detailLoading = ref(false);
/** 认证材料的缺失原因（历史课程没有认证记录是常态，不是错误） */
const detailNote = ref('');
/** T-01：开课记录区块（GET /courses/{id} 的 offerings[]）；拉不到降级为空列表说明 */
const detailData = ref<AdminCourseDetailVo | null>(null);
const detailOfferLoading = ref(false);

/**
 * 教学班口径提示（2026-11-25 业主）：详情里的「学生人数」是课程级去重人数，
 * 必修课按自然班拆成多条教学班后它仍然等于「班级数 × 40」，容易被误读成"一个班 160 人"。
 * 这里把「几个教学班 · 每班多少人」直接摆出来；人数不齐（选修按报名人数）就不写每班。
 */
const detailClassHint = computed(() => {
  const list = detailData.value?.offerings ?? [];
  if (!list.length) return '';
  const counts = list.map((o) => Number(o.studentCount ?? 0));
  // ★ 2026-11-26：offering.student_count 是冗余列，靠建课/改班级/加退课时回写。
  //   回写没发生（旧包，见 AdminOfferingServiceImpl 的 syncOfferingStudentCounts）时它是 0，
  //   直接拼成「每班 0 人」会与上面的课程级人数（如 85）当场矛盾。此时只报条数，不编数字。
  if (counts.every((c) => c <= 0)) return `${list.length} 个教学班（各教学班人数未同步）`;
  const same = counts.every((c) => c === counts[0]);
  return same ? `${list.length} 个教学班 · 每班 ${counts[0]} 人` : `${list.length} 个教学班（各教学班人数见下方）`;
});

const COURSE_TYPE_LABEL: Record<string, string> = {
  required: '必修',
  elective: '选修',
  core: '专业核心',
  public: '公共基础',
  practice: '实验实践',
  general: '通识选修'
};
const courseTypeLabel = (t?: string | null) => (t ? COURSE_TYPE_LABEL[t] ?? t : '—');

async function openDetail(row: AdminCourseVo) {
  detailCourse.value = row;
  detail.value = null;
  detailNote.value = '';
  detailData.value = null;
  detailVisible.value = true;
  detailLoading.value = true;
  try {
    detail.value = await getCertDetail(Number(row.courseId));
  } catch {
    detailNote.value = '该课程没有可查的认证材料记录（历史课程或认证数据已归档），课程本身仍可正常使用。';
  } finally {
    detailLoading.value = false;
  }
  // 开课记录（T-01 新增区块）：失败降级为提示，不阻塞认证材料展示
  detailOfferLoading.value = true;
  try {
    detailData.value = await getCourse(row.courseId);
  } catch {
    detailData.value = null;
  } finally {
    detailOfferLoading.value = false;
  }
}

/* ---------------- 配置保存后的回读（2026-11-16）----------------
 * 背景：建课向导 emit('created') 原先只接了 fetchList()，列表刷新了、抽屉里的
 * `detailData.offerings` 没刷 ⇒ 从抽屉点「新增配置」存完后，抽屉仍停在
 * 「该课程还没有配置…点上方「新增配置」」的空态，看起来像没保存成功。
 * 这里在列表刷新之外，若抽屉还开着就按当前课程重拉一次详情。
 */
async function onOfferingSaved() {
  await fetchList();
  const courseId = detailCourse.value?.courseId;
  if (!detailVisible.value || !courseId) return;
  // 顺带把抽屉顶部读的那行快照（配置数等）换成列表里的最新值
  const fresh = rows.value.find((r) => String(r.courseId) === String(courseId));
  if (fresh) detailCourse.value = fresh;
  detailOfferLoading.value = true;
  try {
    detailData.value = await getCourse(courseId);
  } catch {
    /* 拉不到就保留旧数据，不打断抽屉 */
  } finally {
    detailOfferLoading.value = false;
  }
}

/* ---------------- 编辑基础信息（T01-3 · 2026-11-18）----------------
 * 后端 PUT /api/v1/admin/courses/{courseId}（admin:courses:edit，菜单 3372）一直都在，
 * 前端漏了入口 —— 用户只能改不能编辑。入口两处：操作列「编辑」+ 详情抽屉「编辑基础信息」。
 * 保存成功后与 onOfferingSaved 同款：刷新列表 + 抽屉还开着就重拉详情。
 */
const editVisible = ref(false);
const editTarget = ref<AdminCourseDetailVo | null>(null);

function openEdit(row: AdminCourseVo) {
  // 优先用抽屉里已拉的详情 VO（带 description/credit/hours 完整字段），没有就用列表行回填
  editTarget.value = detailData.value && String(detailData.value.courseId) === String(row.courseId)
    ? detailData.value
    : { ...row, description: null } as AdminCourseDetailVo;
  editVisible.value = true;
}

async function onEditSaved() {
  await onOfferingSaved();
}

/** 编辑弹窗里点「去配置教学班」：先关本弹窗，再走与列表「配置」按钮同一条路
 *  （未配置 → 向导第 2 步；已配置且只有一条 → 抽屉里直接展开教学班设置）。
 *  未保存提醒在弹窗内做，这里只负责衔接。 */
function onEditGoConfig() {
  const target = editTarget.value;
  editVisible.value = false;
  if (!target) return;
  void openConfigFor(target as unknown as AdminCourseVo);
}

/* ---------------- 删除课程（C-23 · G5 定案语义，2026-11-06）----------------
 * 后端语义（AdminCourseServiceImpl.deleteCourse 重写后）：查开课记录数与课次数，
 * 任一 > 0 ⇒ 业务码 40904 拒绝（"该课程已有开课记录/课次，不可删除；如需下线请使用停用"）；
 * 都为 0 ⇒ 软删主记录。
 * ★ 级联软删课次已移除 —— 确认框不再说"课次会一并移除"，
 *   而是引导：有开课记录的课走「停用」（详情抽屉的操作按钮）。
 */
const deleting = ref<string>('');

async function doDelete(row: AdminCourseVo) {
  const blocked = (row.offeringCount ?? 0) > 0 || (scheduledCount(row) ?? 0) > 0;
  if (blocked) {
    // 有开课记录/课次：后端必拒（40904）。直接引导去停用，别让用户白点一遍吃 409
    ElMessage.warning(`「${row.courseName}」已有开课记录或课次，不可删除；如需下线请使用停用`);
    return;
  }
  const ok = await ElMessageBox.confirm(
    `确定删除课程「${row.courseName}」（${row.courseNo || '未设编号'}）吗？该课程暂无开课记录，删除为软删（可追溯）。`,
    '删除课程',
    { type: 'warning', confirmButtonText: '确定删除' }
  ).catch(() => false);
  if (!ok) return;
  deleting.value = row.courseId;
  try {
    await deleteCourse(row.courseId);
    ElMessage.success(`已删除课程「${row.courseName}」`);
    // 删掉最后一条时回退一页，避免停在空页
    if (rows.value.length === 1 && query.page > 1) query.page -= 1;
    await fetchList();
  } catch {
    /* request.ts 已弹后端原话（40904 拒绝 / 404 等），这里不重复 */
  } finally {
    deleting.value = '';
  }
}

/* ---------------- 认证材料清单（2026-11-16 取消审核裁决）----------------
 * 口径变更：管理端不再对认证做通过/驳回（原 P-3 就地裁决、页脚「撤销通过」一并下线）。
 * 认证只剩「材料是否齐全」一个用途，AI 初审结论作为参考展示，不产生任何裁决。
 * 4 个槽位固定展示，缺哪项就明确标「未上传」，不再用「审核结论」这类裁决措辞。
 *
 * ⚠ 后端 CertMaterialVo.type 把 cert_type 归一成 video/doc/table（outline 原值被丢掉），
 *   所以「教学大纲」只能靠 title 里的 大纲/outline 识别；后端补 certType 原值后可改精确匹配。
 */
const CERT_SLOTS: { key: string; title: string; icon: string; match: (m: CertMaterial) => boolean }[] = [
  { key: 'video', title: '说课视频', icon: 'video', match: (m) => m.type === 'video' },
  { key: 'plan', title: '教学教案', icon: 'file-text', match: (m) => m.type === 'doc' && !/大纲|outline/i.test(m.title || '') },
  { key: 'schedule', title: '教学进度表', icon: 'table', match: (m) => m.type === 'table' },
  { key: 'outline', title: '教学大纲', icon: 'file-text', match: (m) => /大纲|outline/i.test(m.title || '') }
];

const AI_RESULT_LABEL: Record<string, string> = {
  pass: 'AI 初审通过',
  doubt: 'AI 存疑',
  none: '未做 AI 初审'
};

/** 4 个固定槽位：匹配上的显示「已上传」，没匹配上的槽位就是「未上传」 */
const certSlots = computed(() => {
  const list = detail.value?.materials ?? [];
  const used = new Set<number>();
  return CERT_SLOTS.map((slot) => {
    const hit = list.find((m) => !used.has(m.materialId) && slot.match(m));
    if (hit) used.add(hit.materialId);
    return { ...slot, material: hit, uploaded: !!hit };
  });
});

/** 已上传项数（页面顶部「已上传 N / 4」） */
const uploadedCount = computed(() => certSlots.value.filter((s) => s.uploaded).length);

onMounted(async () => {
  void loadTerms();
  // 先拿列表：首行的 scheduleCount 决定要不要再拉课次聚合。
  // 新包（有字段）省掉一次 pageSize=1000 的课次请求；旧包才需要自算。
  await fetchList();
  if (!serverHasScheduleCount.value) void loadScheduleCounts();
});
</script>

<template>
  <div class="page-head">
    <h1>课程总览</h1>
    <!-- P-3（2026-11-10）：「课程审核」页退役，待审课程的通过/驳回在详情抽屉「认证材料」区就地操作 -->
    <!-- ★ 2026-11-19：原先「新建课程」只挂在表格空态里（列表 0 行才出现），有课时页头和工具栏
         都没有入口，而空态文案却写"点右上角「新建课程」"——指向一个不存在的按钮。
         现补到页头右侧，与账号管理「导入/导出」同一位置语义：页头右侧 = 本页操作。
         权限仍是 admin:courses:add；空态里那个按钮保留（首次建课时更近手）。 -->
    <div v-if="canAdd" class="actions">
      <button
        class="btn btn-primary"
        title="新建课程"
        @click="openCreate"
      >
        <ZkIcon name="plus" :size="16" />新建课程
      </button>
    </div>
  </div>

  <div class="toolbar">
    <!-- 列表级操作（刷新）：只重拉数据，不动当前筛选与排序。
         放在工具栏左侧，避免和右侧筛选条件混成一片 -->
    <div class="left">
      <el-button
        class="tb-icon"
        :loading="loading"
        title="刷新列表"
        @click="refreshAll"
      >
        <ZkIcon v-if="!loading" name="refresh-cw" :size="15" />
      </el-button>
      <!-- 列设置：次要列可藏、主键列锁定；选择存 localStorage -->
      <el-popover placement="bottom-start" :width="200" trigger="click">
        <template #reference>
          <el-button class="tb-icon" title="列设置">
            <ZkIcon name="list-checks" :size="15" />
          </el-button>
        </template>
        <div class="col-set">
          <div class="col-set-title">显示列（{{ visibleColumnCount }}/{{ COLUMN_DEFS.length }}）</div>
          <label v-for="c in COLUMN_DEFS" :key="c.key" class="col-set-item">
            <el-checkbox
              v-model="columnVisible[c.key]"
              :disabled="c.locked"
              @change="saveColumnPrefs"
            />
            <span>{{ c.label }}</span>
            <span v-if="c.locked" class="col-set-lock">必显</span>
          </label>
        </div>
      </el-popover>
      <!-- 筛选视图：把当前条件组合存下来，下次一键回到 -->
      <el-popover placement="bottom-start" :width="260" trigger="click">
        <template #reference>
          <el-button class="tb-icon" title="筛选视图">
            <ZkIcon name="book-open" :size="15" />
          </el-button>
        </template>
        <div class="view-set">
          <div class="col-set-title">筛选视图</div>
          <div v-if="!savedViews.length" class="small muted" style="padding: 6px 0">
            还没有保存的视图。
          </div>
          <div v-for="v in savedViews" :key="v.id" class="view-row">
            <a class="view-name" href="javascript:void(0)" @click="applyView(v)">{{ v.name }}</a>
            <a class="view-del" href="javascript:void(0)" title="删除该视图" @click="deleteView(v)">删除</a>
          </div>
          <el-button size="small" style="margin-top: 8px; width: 100%" @click="saveCurrentView">
            保存当前筛选为视图
          </el-button>
        </div>
      </el-popover>
    </div>
    <div class="right" style="gap: 10px">
      <el-input
        v-model="query.keyword"
        placeholder="课程名称 / 课程编号"
        clearable
        style="width: 220px"
        @keyup.enter="onSearch"
        @clear="onSearch"
      />
      <!-- 学期筛选（T-01 换口径）：值 = term.term_id，命中"该学期有开课记录"的课程 -->
      <el-select
        v-model="query.termId"
        placeholder="全部学期"
        clearable
        filterable
        style="width: 160px"
        :disabled="!termOptionsReady"
        @change="onSearch"
      >
        <el-option label="全部学期" value="" />
        <el-option
          v-for="t in terms"
          :key="t.termId"
          :label="t.code ? `${t.name}（${t.code}）` : t.name"
          :value="t.termId"
        />
      </el-select>
      <!-- 状态筛选（T-01）：不再固定 active，默认全部。
           ★ 2026-11-18：认证审核已取消，「认证中」这个选项没有意义（业主口径），去掉；
             库里的历史 certifying 行仍会在状态列如实显示「认证中」，但不再作为筛选项。
           ★ 2026-12-09：archived 由学期结束自动写入，文案改「已结课」；
             默认列表已排除已结课课程，要查历史课必须显式选这一项。 -->
      <el-select v-model="query.status" placeholder="全部状态" clearable style="width: 120px" @change="onSearch">
        <el-option label="全部状态" value="" />
        <el-option label="启用" value="active" />
        <el-option label="已停用" value="disabled" />
        <el-option label="已结课" value="archived" />
      </el-select>
      <!-- 配置情况筛选（2026-11-18 业主：取代原来的「是否认证」）：判据与「配置」列同源，
           有开课记录且不缺教师/节奏/必修班级才算已配置；同样只能本地筛 -->
      <el-select v-model="query.cfgState" placeholder="全部配置情况" clearable style="width: 132px" @change="onSearch">
        <el-option label="全部配置情况" value="" />
        <el-option label="已配置" value="configured" />
        <el-option label="未配置" value="unconfigured" />
      </el-select>
      <!-- 排课情况筛选（10-29 新增）：与「排课情况」列同源，都基于课次聚合 -->
      <el-select
        v-model="query.scheduleState"
        placeholder="全部排课情况"
        clearable
        style="width: 140px"
        @change="onSearch"
      >
        <el-option label="全部排课情况" value="" />
        <el-option label="已排课" value="scheduled" />
        <el-option label="未排课" value="unscheduled" />
      </el-select>
      <el-button type="primary" class="tb-btn tb-btn-main" @click="onSearch">
        <ZkIcon name="search" :size="15" style="margin-right: 4px" />搜索
      </el-button>
      <!-- 重置：与搜索同高同宽同圆角。Element Plus 会给相邻 el-button 加 margin-left:12px，
           和 .right 的 gap:10px 叠加后两者间距变成 22px（其它控件只有 10px），已在样式里清零 -->
      <el-button class="tb-btn tb-btn-reset" @click="resetQuery">
        <ZkIcon name="refresh-cw" :size="15" style="margin-right: 4px" />重置
      </el-button>
      <!-- 导出（C-12b）：按当前关键词/学期/排序导出。★ 排课情况筛选是前端本地筛，
           后端不认 ⇒ 带该条件时导出的是"该关键词/学期下的全部课程"，提示里会明说 -->
      <el-button v-if="canExport" class="tb-btn tb-btn-export" :loading="exporting" @click="openExport">
        <ZkIcon name="file-text" :size="15" style="margin-right: 4px" />导出
      </el-button>
    </div>
  </div>

  <!-- 已生效的筛选条件：可逐个移除。少了这一行，用户看到"只剩 3 条"会怀疑数据丢了 -->
  <div v-if="activeFilterChips.length" class="filter-chips">
    <span class="chips-label">已筛选</span>
    <span v-for="c in activeFilterChips" :key="c.key" class="chip">
      {{ c.label }}：{{ c.text }}
      <a class="chip-x" href="javascript:void(0)" title="移除该条件" @click="removeFilter(c.key)">×</a>
    </span>
    <a class="chips-clear" href="javascript:void(0)" @click="resetQuery">清空全部</a>
  </div>

  <div class="card">
    <!-- 失败态与空态分开画，理由同账号页：空表这一种视觉不能同时承载"没数据"和"没取到" -->
    <div v-if="loadError" class="load-fail" role="alert">
      <ZkIcon name="alert-triangle" :size="16" />
      <span class="load-fail-text">{{ loadError }}</span>
      <el-button text :loading="loading" @click="fetchList()">
        <ZkIcon v-if="!loading" name="refresh-cw" :size="14" style="margin-right: 4px" />重新加载
      </el-button>
    </div>
    <!-- 骨架屏覆盖层与表格同容器：首次加载时表格已挂载但数据为空，
         用骨架盖住比整块空白更稳（不会在数据回来时整体跳一下） -->
    <div class="tbl-wrap">
      <el-table
        ref="tableRef"
        v-loading="loading && !showSkeleton"
        row-key="courseId"
        :data="rows"
        max-height="calc(100vh - 320px)"
        style="width: 100%"
        @sort-change="onSortChange"
        @selection-change="onSelectionChange"
      >
        <!-- 勾选列只对"能删"的人显示：没权限却摆勾选框，用户会以为能批量操作 -->
        <el-table-column v-if="canRemove" type="selection" width="44" fixed="left" />
        <!-- 2026-11-16 全页测试发现：ORDER_BY_WHITELIST 与后端白名单都含 courseNo，
             但这列漏配 :sortable ⇒ 表头点不动、白名单里的 courseNo 成了死配置（配置/排课情况两列都有） -->
        <el-table-column
          v-if="columnVisible.courseNo"
          label="课程编号"
          width="110"
          prop="courseNo"
          fixed="left"
          :sortable="canServerSort ? 'custom' : false"
        >
          <template #default="{ row }">{{ row.courseNo || '—' }}</template>
        </el-table-column>
        <!-- 名称可能很长（如「小程序教师端测试课程1」）：规范要求超长以 … 省略、悬停看全文 -->
        <el-table-column v-if="columnVisible.courseName" label="课程名称" min-width="170" prop="courseName" show-overflow-tooltip>
          <template #default="{ row }">
            <!-- 主键列做成可点链接（Ant Design Pro 的标准做法）：点名称直接看详情，
                 比每次往右挪到「查看」快；右上角「查看」保留，两处入口不冲突 -->
            <a class="course-link" href="javascript:void(0)" @click="openDetail(row)">{{ row.courseName }}</a>
          </template>
        </el-table-column>
        <el-table-column v-if="columnVisible.status" label="状态" width="90">
          <template #default="{ row }">
            <span class="badge" :class="statusBadge(row.status)">{{ statusLabel(row.status) }}</span>
          </template>
        </el-table-column>
        <!-- 配置（2026-11-16 由「配置数」改为二态）：一门课只允许一条配置，
             所以数字列没有意义，直接显示 已配置 / 未配置；未配置 = 只建了基础课程 -->
        <el-table-column
          v-if="columnVisible.offeringCount"
          label="配置"
          width="104"
          align="center"
          prop="offeringCount"
          :sortable="canServerSort ? 'custom' : false"
        >
          <template #default="{ row }">
            <span v-if="row.offeringCount === null || row.offeringCount === undefined" class="muted small">—</span>
            <!-- 2026-11-16 业主：「除了班级可不选，教师这些是必选，选完才能进入已配置」。
                 offeringCount>0 只代表建过配置；缺教师/缺节奏/（必修缺班级）任一项都算未配置完。
                 旧包不下发 offeringIncomplete（undefined）⇒ 退回只看 offeringCount 的旧口径。 -->
            <!-- 已配置（2026-11-26 业主：已配置外面要能一眼看见）：
                 ① 视觉加重——实心绿底白字 + 勾选图标，跟旁边灰色的「未配置」形成明显对比；
                 ② 本身可点，直接进教学班设置。改前已配置是纯静态徽标，想改配置只能先去「查看」，
                    等于配置完成后入口反而消失了。
                 不加 tooltip：本页只有这两个徽标会弹气泡，悬停时比别人多出一层，反而扎眼。 -->
            <button
              v-else-if="row.offeringCount > 0 && !row.offeringIncomplete && canOffer"
              type="button"
              class="badge badge-config-done"
              @click.stop="openConfigFor(row)"
            >
              <ZkIcon name="check" :size="11" />已配置
            </button>
            <span
              v-else-if="row.offeringCount > 0 && !row.offeringIncomplete"
              class="badge badge-config-done is-static"
            ><ZkIcon name="check" :size="11" />已配置</span>
            <!-- 2026-11-16 业主：「未配置」本身就要能点进去配。
                 改前只能「查看」→ 抽屉里再点「新增配置」，两步且入口不显眼；
                 现在点徽标直接进配置表单（向导第 2 步），抽屉那条路保持不动。
                 无 admin:offerings:add 权限时退化成静态徽标，不给死入口。 -->
            <button
              v-else-if="canOffer"
              type="button"
              class="badge badge-neutral badge-action"
              @click.stop="openOfferFor(row)"
            >
              未配置<ZkIcon name="chevron-right" :size="11" />
            </button>
            <span v-else class="badge badge-neutral">未配置</span>
          </template>
        </el-table-column>
        <!-- 排课情况：三种状态必须可辨：— = 统计没拿到 / 未排课 = 真的 0 节 / N 节 = 已排 -->
        <el-table-column
          v-if="columnVisible.scheduleCount"
          width="130"
          align="center"
          prop="scheduleCount"
          :sortable="canServerSort ? 'custom' : false"
        >
          <template #header>
            <span :title="scheduleHeaderTitle">排课情况</span>
          </template>
          <template #default="{ row }">
            <!-- 未配置的课没有 offering，排课页的待排池里根本看不到它 ⇒ 这里不给「去排课」入口（死路），
                 只提示先配置。判据用 offeringCount（列表接口透出的配置条数），不靠 scheduleCount 推断。 -->
            <span
              v-if="!(Number(row.offeringCount) > 0)"
              class="muted small"
              title="该课程尚未配置，先去「课程配置」"
              >—</span
            >
            <span v-else-if="scheduledCount(row) === null" class="muted small">—</span>
            <!-- 未排课给直达入口：这列最常见的用途就是"挑一门没排的课去排" -->
            <div v-else-if="scheduledCount(row) === 0" class="sched-cell">
              <span class="badge badge-neutral">未排课</span>
              <a class="sched-link" href="javascript:void(0)" @click="goSchedule(row)">去排课</a>
            </div>
            <!-- 已排课也能点进去看课表：原来只有未排课能跳，想看已排的反而没入口 -->
            <a v-else class="sched-link" href="javascript:void(0)" @click="goSchedule(row)">
              <span class="badge badge-info">{{ scheduledCount(row) }} 节</span>
            </a>
          </template>
        </el-table-column>
        <!-- 操作列冻结：规范要求"数据列无法一屏展示时操作列默认冻结"，
             否则窗口一窄就只剩半截「查看」（10-29 实测过 1280 下被裁） -->
        <el-table-column label="操作" width="316" align="right" fixed="right" class-name="courses-op">
          <template #default="{ row }">
            <el-button text size="small" @click="openDetail(row)">
              <ZkIcon name="eye" :size="14" style="margin-right: 3px" />查看
            </el-button>
            <el-button v-if="canEdit" text size="small" @click="openEdit(row)">
              <ZkIcon name="pencil" :size="14" style="margin-right: 3px" />编辑
            </el-button>
            <!-- 与「编辑」并列：基础信息归编辑，教师/班级/节奏归配置（2026-11-26 业主）
                 不加 tooltip：同一列其他按钮都没有悬停提示，单给「配置」一个气泡反而突兀 -->
            <el-button v-if="canOffer" text size="small" @click="openConfigFor(row)">
              <ZkIcon name="settings" :size="14" style="margin-right: 3px" />配置
            </el-button>
            <el-button
              v-if="canDisable"
              text
              size="small"
              :loading="toggling === row.courseId"
              @click="toggleStatus(row)"
            >{{ row.status === 'active' ? '停用' : '启用' }}</el-button>
            <el-button
              v-if="canRemove"
              text
              size="small"
              class="op-del"
              :loading="deleting === row.courseId"
              @click="doDelete(row)"
            >删除</el-button>
          </template>
        </el-table-column>
        <!-- 空态说明"为什么空 + 去哪看"：本页列全部基础课程（状态默认全部），
             用户筛空时最可能是条件问题 -->
        <template #empty>
          <div class="empty-block">
            <ZkIcon name="book-open" :size="26" />
            <div class="empty-title">{{ loadError ? '数据未取到' : hasFilter ? '当前筛选条件下没有课程' : '还没有课程' }}</div>
            <div v-if="!loadError && !hasFilter" class="small muted">点右上角「新建课程」创建。</div>
            <div class="empty-actions">
              <el-button v-if="loadError" size="small" @click="fetchList">
                <ZkIcon name="refresh-cw" :size="14" style="margin-right: 4px" />重新加载
              </el-button>
              <template v-else-if="hasFilter">
                <el-button size="small" @click="resetQuery">
                  <ZkIcon name="refresh-cw" :size="14" style="margin-right: 4px" />清空筛选
                </el-button>
              </template>
              <el-button v-else-if="canAdd" size="small" type="primary" @click="openCreate">
                <ZkIcon name="plus" :size="14" style="margin-right: 4px" />新建课程
              </el-button>
            </div>
          </div>
        </template>
      </el-table>

      <!-- 首次加载骨架：行数/列宽按真实列比例摆，数据回来时位置基本不跳 -->
      <div v-if="showSkeleton" class="tbl-skeleton" aria-hidden="true">
        <div class="sk-head">
          <span v-for="(w, i) in SKELETON_WIDTHS" :key="'h' + i" class="sk-cell" :style="{ width: w }"></span>
        </div>
        <div v-for="r in 6" :key="'r' + r" class="sk-row">
          <span v-for="(w, i) in SKELETON_WIDTHS" :key="'c' + i" class="sk-cell" :style="{ width: w }"></span>
        </div>
      </div>
    </div>

    <!-- 批量操作栏：勾选后才出现。G5 语义：有开课记录的会被后端拒绝，提前说清两类去向。 -->
    <div v-if="canRemove && selectedRows.length" class="batch-bar">
      <span class="batch-count">已选 <b>{{ selectedRows.length }}</b> 门</span>
      <span class="batch-ok">其中 {{ selectedDeletable.length }} 门无开课记录将删除</span>
      <span v-if="selectedBlocked.length" class="batch-warn">
        {{ selectedBlocked.length }} 门有开课记录将被拒绝（如需下线请使用停用）
      </span>
      <div class="batch-actions">
        <el-button size="small" @click="clearSelection">取消选择</el-button>
        <el-button size="small" type="danger" :loading="batchDeleting" @click="batchDelete">
          删除所选（{{ selectedRows.length }}）
        </el-button>
      </div>
    </div>

    <div class="between" style="padding: 12px 16px">
      <span class="small muted">
        <template v-if="loadError">记录数未取到（加载失败）</template>
        <template v-else>共 {{ total }} 门课程</template>
        <!-- 总数口径说明：按排课筛时 total 是本地过滤后的数，与后端 total 不同，必须写明 -->
        <span v-if="filterNote" class="filter-note">{{ filterNote }}</span>
      </span>
      <!-- layout 必须含 sizes：改前只写 prev/pager/next，`:page-sizes` 虽然配了但选择器压根不渲染，
           用户无法改每页条数（属于"配了参数却没生效"的静默缺陷） -->
      <el-pagination
        v-model:current-page="query.page"
        v-model:page-size="query.pageSize"
        :total="total"
        :page-sizes="[10, 20, 50]"
        layout="sizes, prev, pager, next"
        @current-change="fetchList"
        @size-change="onSearch"
      />
    </div>
  </div>

  <!-- 详情抽屉（T-01 基础口径）：基本信息（编号/专业/学分/学时/类型/状态）
       + 开课记录区块（offerings[]，第二步回显入口）+ 认证材料（材料缺失只降级说明，不当错误） -->
  <el-drawer v-model="detailVisible" :title="detailCourse?.courseName ?? '课程详情'" size="460px">
    <div v-if="detailCourse" class="stack" style="gap: 14px">
      <div style="display: flex; justify-content: flex-end">
        <el-button v-if="canEdit" size="small" plain @click="openEdit(detailCourse)">
          <ZkIcon name="pencil" :size="13" style="margin-right: 4px" />编辑基础信息
        </el-button>
      </div>
      <div class="pf-grid">
        <div class="pf-row"><span class="k">课程编号</span><span>{{ detailCourse.courseNo || '—' }}</span></div>
        <div class="pf-row"><span class="k">面向专业</span><span>{{ detailCourse.major || '—' }}</span></div>
        <div class="pf-row"><span class="k">学分</span><span>{{ detailCourse.credit ?? '—' }}</span></div>
        <div class="pf-row"><span class="k">学时</span><span>{{ detailCourse.hours ?? '—' }}</span></div>
        <!-- 学生人数：后端按 course_enrollment（status='enrolled'、未删）去重统计，
             与学生端可见性、成绩导出同一口径；不拿教学班 student_count 相加（会漏也会重）。
             2026-11-25：必修课按自然班拆成多条教学班后，这个总数 = 班数 × 40，
             必须补一行「几个教学班 · 每班多少人」，否则会被当成单班人数。 -->
        <div class="pf-row">
          <span class="k">学生人数</span>
          <span>
            {{ detailData?.studentCount ?? '—' }}
            <span v-if="detailClassHint" class="small muted" style="margin-left: 6px">（{{ detailClassHint }}）</span>
          </span>
        </div>
        <div class="pf-row"><span class="k">课程类型</span><span>{{ courseTypeLabel(detailCourse.courseType) }}</span></div>
        <div class="pf-row">
          <span class="k">状态</span>
          <span class="badge" :class="statusBadge(detailCourse.status)">{{ statusLabel(detailCourse.status) }}</span>
        </div>
        <div class="pf-row">
          <span class="k">配置</span>
          <span>
            <span v-if="!(detailData?.offerings ?? []).length" class="badge badge-neutral">未配置</span>
            <span v-else-if="drawerConfigured" class="badge badge-success">已配置</span>
            <!-- 有配置但不完整（缺教师/节奏/必修缺班级）：仍按未配置引导补全（2026-11-16 业主口径） -->
            <el-tooltip v-else-if="canOffer" content="配置不完整，点「编辑教学班」补全" placement="top">
              <button type="button" class="badge badge-neutral badge-action" @click.stop="openOfferFor({ courseId: detailCourse.courseId, courseName: detailCourse.courseName, hours: detailData?.hours ?? detailCourse.hours ?? null })">
                未配置<ZkIcon name="chevron-right" :size="11" />
              </button>
            </el-tooltip>
            <span v-else class="badge badge-neutral">未配置</span>
          </span>
        </div>
        <div class="pf-row">
          <span class="k">排课情况</span>
          <span>
            <!-- 未配置时不存在可排的课次：显示「—」而不是「未排课」，避免误以为排一下就有了 -->
            <template v-if="!(detailData?.offerings ?? []).length">—</template>
            <template v-else-if="scheduledCount(detailCourse) === null">—</template>
            <template v-else-if="scheduledCount(detailCourse) === 0">未排课</template>
            <template v-else>已排 {{ scheduledCount(detailCourse) }} 节</template>
          </span>
        </div>
      </div>

      <!-- 开课记录（T-01 新增）：一门课可开 N 个学期/N 个老师，明细在这里；
           「为这门课开课」直达两步向导第 2 步 -->
      <div>
        <div class="section-title">
          课程配置
          <!-- 一门课可以有多条配置（2026-11-23 放宽，原 11-16 「只允许一条」）：
               同一门课由不同教师分别带不同班级时，每条 = 一个教学班，独立节奏、独立排课。
               所以配过之后仍保留「新增教学班」入口，只改文案。 -->
          <el-button
            v-if="canOffer"
            size="small"
            type="primary"
            plain
            style="margin-left: 8px"
            @click="openOfferFor({ courseId: detailCourse.courseId, courseName: detailCourse.courseName, hours: detailData?.hours ?? detailCourse.hours ?? null })"
          >
            <ZkIcon name="plus" :size="13" style="margin-right: 3px" />{{ (detailData?.offerings ?? []).length ? '新增教学班' : '新增配置' }}
          </el-button>
          <span v-else-if="drawerConfigured" class="small muted" style="margin-left: 8px">已配置完成</span>
          <!-- 有配置但不完整：不能再说「已配置完成」（2026-11-16 业主：选完才能进已配置）。
               教师/班级的补全走行内「编辑教学班」（2026-11-23 起教师与班级都可改），节奏也在同一块里补。 -->
          <span v-else class="small" style="margin-left: 8px; color: var(--el-color-warning)">配置未完成：缺教师 / 节奏{{ isElectiveType(detailCourse?.courseType) ? '' : ' / 必修缺班级' }}</span>
        </div>
        <div v-loading="detailOfferLoading">
          <div v-if="(detailData?.offerings ?? []).length" class="stack" style="gap: 8px">
            <div v-for="o in detailData?.offerings" :key="o.offeringId" class="material-row offering-row">
              <ZkIcon name="calendar" :size="15" />
              <div class="offering-main">
                <div style="font-weight: 600">
                  {{ o.termCode || '—' }}
                  <span class="badge" :class="o.status === 'active' ? 'badge-success' : 'badge-neutral'" style="margin-left: 6px">
                    {{ o.status === 'active' ? '进行中' : '已归档' }}
                  </span>
                </div>
                <div class="small muted">
                  {{ o.teacherName || '教师未知' }}
                  <!-- 选修课不显示班级（2026-12-01 业主口径）：只留教师 -->
                  <template v-if="!isElectiveType(detailCourse?.courseType)">
                    <template v-if="(o.targetClasses ?? []).length"> · {{ o.targetClasses.join('、') }}</template>
                    <template v-else-if="o.classKey"> · {{ o.classKey }}</template>
                  </template>
                </div>
                <div class="small muted">
                  加课码 <b>{{ o.joinCode }}</b> ·
                  <!-- 0 不等于「没人」：冗余列未回写时一律写「未同步」，别让它看起来像空课堂 -->
                  {{ Number(o.studentCount ?? 0) > 0 ? `学生 ${o.studentCount} 人` : '学生数未同步' }} ·
                  课次 {{ o.scheduleCount ?? 0 }} 节
                  <template v-if="o.weekCount"> · {{ o.weekCount }} 教学周</template>
                </div>
                <!-- 批次7 排课配置（录音：排课前先选好 总课时/一周几节/第几周到第几周）
                     2026-11-23 业主：原来「编辑教学班」是这行文字末尾的小链接，藏在两行灰字之间
                     根本看不见。入口改到行底独立操作条（见下方 offering-actions），这里只留只读汇总。 -->
                <div class="small muted" style="margin-top: 2px">
                  排课设置：<span style="color: var(--text, #344054)">{{ schedCfgLabel(o) }}</span>
                </div>
                <div v-if="schedCfgId === o.offeringId" class="cfg-block">
                  <!-- 2026-12-01 业主口径：选修课的课程配置不该显示班级 ⇒ 下面的「上课班级」整项不渲染。
                       原来那条「不选班级就没有上课名单」的黄字提示随之撤掉：字段都不给人看了，
                       再挂一条「你没选」的警告只会一直亮着且无法消除。库里的 target_classes 原样保留，
                       保存时只在真正改过时才提交（见 saveSchedCfg 的 classChanged）。 -->
                  <!-- 抽屉只有 ~240px 可用宽，改成单列「定宽标签 + 数字框」网格：
                       填三个值即可，结束周与节次数由总学时自动派生（不再有「按学时算」按钮）。 -->
                  <div class="cfg-grid">
                    <!-- 授课教师（2026-11-25 业主）：教学班行头已经显示「哪位老师教这个班」，
                         编辑区再放一个教师下拉是重复输入，去掉。换教师走「新增教学班」重建一条。 -->
                    <!-- 选修课不显示班级（2026-12-01 业主口径）：选修不隶属行政班，名单不由这里定义 -->
                    <div v-if="!isElectiveType(detailCourse?.courseType)" class="cfg-cell">
                      <span class="cfg-lab">上课班级</span>
                      <el-select
                        v-model="schedCfgForm.clazzIds"
                        size="small"
                        filterable
                        multiple
                        collapse-tags
                        collapse-tags-tooltip
                        clearable
                        class="cfg-num"
                        :loading="pickersLoading"
                        placeholder="可多选；选多个班 = 合班上课"
                      >
                        <el-option v-for="c in clazzPicker" :key="c.value" :label="c.label" :value="c.value" />
                      </el-select>
                    </div>
                    <div class="cfg-cell">
                      <span class="cfg-lab">起始周</span>
                      <el-input-number v-model="schedCfgForm.weekFrom" class="cfg-num" :min="1" :max="30" size="small" controls-position="right" />
                    </div>
                    <div class="cfg-cell">
                      <span class="cfg-lab">每周节次</span>
                      <el-input-number
                        v-model="schedCfgForm.lessonsPerWeek"
                        class="cfg-num"
                        :min="1"
                        :max="7"
                        size="small"
                        controls-position="right"
                        @change="syncPatternLen"
                      />
                    </div>
                    <!-- 逐节单双周（2026-11-25 业主）：「第 1 节每周 + 第 2 节只在单周」
                         这类排法在这里一次配好，周数按实际累计节次自动算出，不用手工改结束周。 -->
                    <div class="cfg-cell cfg-cell-block">
                      <span class="cfg-lab">单双周</span>
                      <div class="pat-list">
                        <div v-for="(_p, i) in schedCfgPatterns" :key="`pat-${i}`" class="pat-item">
                          <span class="pat-idx">第 {{ i + 1 }} 节</span>
                          <el-select v-model="schedCfgForm.weekPatterns[i]" size="small" class="cfg-num">
                            <el-option label="每周" value="all" />
                            <el-option label="单周" value="odd" />
                            <el-option label="双周" value="even" />
                          </el-select>
                        </div>
                      </div>
                    </div>
                    <div class="cfg-cell">
                      <span class="cfg-lab">总学时</span>
                      <el-input-number
                        v-model="schedCfgForm.hours"
                        class="cfg-num"
                        :min="2"
                        :max="500"
                        size="small"
                        controls-position="right"
                        placeholder="填本课学时"
                      />
                    </div>
                    <div class="cfg-cell">
                      <span class="cfg-lab">结束周</span>
                      <span class="cfg-auto">
                        <template v-if="schedCfgPreview.weekTo !== null">第 {{ schedCfgPreview.weekTo }} 周</template>
                        <span v-else class="muted">待填学时</span>
                      </span>
                    </div>
                  </div>
                  <div class="cfg-actions">
                    <el-button size="small" type="primary" :loading="schedCfgSaving" @click="saveSchedCfg(o)">保存</el-button>
                    <span
                      v-if="schedCfgClassUnresolved && !isElectiveType(detailCourse?.courseType)"
                      class="small"
                      style="margin-left: 8px; color: var(--el-color-warning)"
                    >
                      班级与班级名单对不上，本次只能改教师与节奏
                    </span>
                  </div>
                  <div
                    class="small"
                    style="margin-top: 6px"
                    :style="
                      schedCfgPreview.hours === null || schedCfgPreview.overflow
                        ? 'color: var(--warn-700, #8a6116)'
                        : 'color: var(--text-3, #667085)'
                    "
                  >
                    <template v-if="schedCfgPreview.periods !== null">
                      {{ schedCfgPreview.hours }} 学时 = <b>{{ schedCfgPreview.periods }}</b> 节次（1 节次 = 2 学时）；每周
                      {{ schedCfgPreview.perWeek }} 节 ⇒ 第 {{ schedCfgPreview.from }}~{{ schedCfgPreview.weekTo }} 周，共
                      {{ schedCfgPreview.spanWeeks }} 教学周。<template v-if="schedCfgPreview.shortfall > 0"
                        >排到本学期第 {{ termWeekMax }} 周只上得完 {{ schedCfgPreview.capacity }} 节次，还差
                        {{ schedCfgPreview.shortfall }} 节次：请提高每周节次，或把某几节改成「每周」。</template
                      >
                    </template>
                    <template v-else>请填写该配置的总学时，节次数与结束周会自动算出。</template>
                  </div>
                </div>
              </div>
              <!-- 行底操作条（2026-11-23 业主：编辑入口太隐蔽，重新放）：
                   「编辑教学班」是这个抽屉里最常点的操作（教师/班级/节奏都在里面改），
                   原来缩在「排课设置：xxx」这行灰色小字尾部，等于没有入口。
                   现在按整行宽度独立成条，主按钮带描边+图标，和「重新排课」并排；
                   flex-basis:100% 让它换到内容下方，不跟课程名抢宽度（抽屉只有 460px）。 -->
              <div v-if="canOffer && o.status === 'active'" class="offering-actions">
                <el-button
                  :type="schedCfgId === o.offeringId ? 'default' : 'primary'"
                  :plain="schedCfgId !== o.offeringId"
                  size="small"
                  @click="schedCfgId === o.offeringId ? (schedCfgId = '') : openSchedCfg(o)"
                >
                  <ZkIcon :name="schedCfgId === o.offeringId ? 'chevron-up' : 'settings'" :size="13" style="margin-right: 4px" />
                  {{ schedCfgId === o.offeringId ? '收起教学班设置' : '编辑教学班' }}
                </el-button>
                <!-- B-7 重新排课：对进行中的开课记录一键重跑 auto-arrange
                     （会议 A3"新增的课重新排一次"——除了建课向导，已开的课也随时可重排） -->
                <el-button
                  size="small"
                  :loading="rearrangingId === o.offeringId"
                  @click="onRearrange(o)"
                >
                  <ZkIcon name="refresh-cw" :size="13" style="margin-right: 4px" />重新排课
                </el-button>
              </div>
            </div>
          </div>
          <div v-else-if="!detailOfferLoading" class="small muted">
            该课程还没有配置。
          </div>
        </div>
      </div>

      <div>
        <div class="section-title">认证材料</div>
        <div v-loading="detailLoading">
          <template v-if="detail">
            <!-- 2026-11-16 取消审核：不再有通过/驳回，这里只报「材料齐不齐」。
                 4 个槽位固定展示，缺的槽位显式标「未上传」，避免"没记录"被读成"已通过"。 -->
            <div class="small muted" style="margin-bottom: 8px">
              材料齐全度：已上传
              <b :style="uploadedCount === 4 ? '' : 'color: var(--warn-700, #8a6116)'">{{ uploadedCount }}</b> / 4
              <span v-if="uploadedCount < 4" class="cert-hint">　缺 {{ 4 - uploadedCount }} 项，教师补齐后即可上课</span>
              <span v-else class="cert-hint" style="color: var(--success-strong, #1f7a4d)">　材料已齐</span>
            </div>
            <div class="stack" style="gap: 8px">
              <div
                v-for="s in certSlots"
                :key="s.key"
                class="material-row"
                :class="{ 'material-missing': !s.uploaded }"
              >
                <ZkIcon :name="s.icon" :size="15" />
                <div style="min-width: 0">
                  <div style="font-weight: 600">
                    {{ s.title }}
                    <span class="badge" :class="s.uploaded ? 'badge-success' : 'badge-warning'" style="margin-left: 6px">
                      {{ s.uploaded ? '已上传' : '未上传' }}
                    </span>
                  </div>
                  <div v-if="s.uploaded && s.material?.desc" class="small muted">{{ s.material.desc }}</div>
                  <div v-if="s.uploaded" class="small muted">
                    {{ AI_RESULT_LABEL[s.material?.aiResult || 'none'] ?? s.material?.aiResult }}
                  </div>
                  <div v-else class="small" style="color: var(--warn-700, #8a6116)">
                    教师尚未上传，可在教师端备课管理补齐
                  </div>
                </div>
              </div>
            </div>
            <div v-if="detail.aiSuggestion" class="small muted" style="margin-top: 8px">
              AI 初审意见：{{ detail.aiSuggestion }}（仅作参考，不参与准入判定）
            </div>
          </template>
          <div v-else-if="!detailLoading" class="small muted">{{ detailNote || '无认证材料记录' }}</div>
        </div>
      </div>
    </div>
    <template #footer>
      <!-- 2026-11-16 取消审核裁决：「撤销通过（驳回）」随通过/驳回一起下线，
           认证只剩材料齐全度展示，页脚只保留关闭。 -->
      <el-button @click="detailVisible = false">关闭</el-button>
    </template>
  </el-drawer>

  <!-- 两步建课向导（T-01）：page-head「新建课程」从第 1 步进；
       抽屉「新增课程配置」带 startCourse 直接进第 2 步 -->
  <!-- 导出课程（先筛后导） -->
  <el-dialog draggable v-model="exportVisible" title="导出课程" width="760px">
    <el-form label-width="72px" label-position="left">
      <el-form-item label="关键词">
        <el-input v-model="exportForm.keyword" placeholder="课程名称 / 课程编号" clearable />
      </el-form-item>
      <el-form-item label="学期">
        <el-select v-model="exportForm.termId" clearable filterable style="width: 100%" placeholder="全部学期">
          <el-option label="全部学期" value="" />
          <el-option
            v-for="t in terms"
            :key="t.termId"
            :label="t.code ? `${t.name}（${t.code}）` : t.name"
            :value="t.termId"
          />
        </el-select>
      </el-form-item>
      <el-form-item label="状态">
        <el-select v-model="exportForm.status" clearable style="width: 100%" placeholder="全部状态">
          <el-option label="全部状态" value="" />
          <el-option label="启用" value="active" />
          <el-option label="已停用" value="disabled" />
          <el-option label="已结课" value="archived" />
        </el-select>
      </el-form-item>
    </el-form>
    <el-table v-if="exportRows.length" :data="exportRows" size="small" max-height="260" style="width: 100%; margin-top: 4px">
      <el-table-column prop="courseNo" label="课程编号" width="120" show-overflow-tooltip />
      <el-table-column prop="courseName" label="课程名称" min-width="180" show-overflow-tooltip />
      <el-table-column prop="major" label="专业" min-width="130" show-overflow-tooltip />
      <el-table-column label="状态" width="90">
        <template #default="{ row }">{{ statusLabel(row.status) }}</template>
      </el-table-column>
    </el-table>
    <div class="row between" style="margin-top: 8px">
      <span class="small muted">{{ exportCounting ? '统计中…' : `共 ${exportCount} 门` }}</span>
    </div>
    <template #footer>
      <el-button @click="exportVisible = false">取消</el-button>
      <el-button type="primary" :loading="exporting" :disabled="!exportCount || exportCounting" @click="onExport">
        导出
      </el-button>
    </template>
  </el-dialog>

  <CreateCourseDialog v-model:visible="dialogVisible" :start-course="dialogCourse" @created="onOfferingSaved" />
  <EditCourseDialog v-model:visible="editVisible" :course="editTarget" @saved="onEditSaved" @config="onEditGoConfig" />
</template>

<style scoped>
/* 「未配置」徽标本身就是配置入口（2026-11-16 业主：未配置可以直接点未配置进入配置界面）。
   button 重置成徽标外观：文字走品牌色（状态是"待配置"，品牌色说明可操作）、尾随箭头暗示可点；
   透明边框占位，hover/focus 换成品牌底，避免整列看起来都是静态文本；
   padding 右收窄 3px 是为了塞进箭头图标后仍和左边「已配置」徽标同宽同级。 */
.badge-action {
  appearance: none;
  gap: 1px;
  padding: 2px 6px 2px 9px;
  border: 1px solid transparent;
  background: var(--bg-soft);
  color: var(--brand-600, #2563eb);
  font-family: inherit;
  cursor: pointer;
  transition: background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease;
}
.badge-action:hover,
.badge-action:focus-visible {
  background: var(--brand-50, #eef4ff);
  border-color: var(--brand-200, #b9d0ff);
  color: var(--brand-700, #1d4ed8);
  outline: none;
}
.badge-action:active {
  background: var(--brand-100, #dbe8ff);
}

/* 「已配置」（2026-11-26 业主：已配置外面要能高亮看见）：
   改前是 badge-success 浅绿底 + 深绿字，在满屏灰标签里并不显眼，且不可点。
   现在做成实心绿底白字 + 勾号，和隔壁灰色的「未配置」形成强对比；
   有权限时整块可点（直接进教学班设置），hover 深一档表示可操作。
   ★ 不要用 `button.x / span.x` 分状态：产物压缩会把元素类型前缀吃掉，
     两条规则 specificity 拉平后「静态态」反压到可点按钮上（11-26 实测踩坑），
     静态变体统一走 .is-static 修饰类。 */
.badge-config-done {
  appearance: none;
  display: inline-flex;
  align-items: center;
  flex: none;
  /* 3 个汉字 + 勾号在 104px 列里刚好卡满，不锁 nowrap 会被 flex 压成两行（实测「已配/置」） */
  white-space: nowrap;
  gap: 3px;
  padding: 2px 9px 2px 7px;
  border: 1px solid var(--success, #16a34a);
  background: var(--success, #16a34a);
  color: #fff;
  font-family: inherit;
  cursor: pointer;
  transition: background-color 0.15s ease, border-color 0.15s ease, box-shadow 0.15s ease;
}
.badge-config-done:hover,
.badge-config-done:focus-visible {
  background: var(--success-strong, #15803d);
  border-color: var(--success-strong, #15803d);
  box-shadow: 0 0 0 3px var(--success-soft, #dcfce7);
  outline: none;
}
/* 无 admin:offerings:add 权限时的只读变体：同款外观，但不给手型、不响应 hover */
.badge-config-done.is-static,
.badge-config-done.is-static:hover,
.badge-config-done.is-static:focus-visible {
  background: var(--success, #16a34a);
  border-color: var(--success, #16a34a);
  box-shadow: none;
  cursor: default;
}

/* 失败提示条与空态块：与账号页同款视觉（同类语义在不同页应长得一样） */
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
/* 空态里的下一步按钮：与说明文字留出距离，避免和正文黏在一起 */
.empty-actions {
  display: flex;
  gap: 8px;
  margin-top: 10px;
}
/* 筛选区按钮组（10-29 业主反馈：搜索与重置间隔过大、大小不一样）
   1) 间隔：Element Plus 对相邻 el-button 默认 margin-left:12px，与 .right 的 gap:10px
      叠加成 22px，而其它控件之间只有 10px ⇒ 归零，整行间距统一 10px。
   2) 大小：两个按钮实测都是 78×32，但默认按钮边框是浅灰（#dcdfe6），
      衬得它比实心主按钮"窄一圈"。统一 min-width/height，并给重置更实的描边。 */
/* 窄视口工具栏换行（2026-10-29 实测补）
 * 本页筛选项比其它页多（3 个控件 + 搜索/重置/导出 + 左侧 3 个图标按钮），
 * 1080 视口下这一行放不下 ⇒「重置/导出」被挤到视口外、整页出现横向滚动条
 * （同视口下 dashboard/accounts/review/schedule/logs/monitor 六个页面均正常）。
 * 允许换行，代价是窄屏下工具栏变两行。 */
.toolbar {
  flex-wrap: wrap;
  row-gap: 8px;
}
.toolbar .right {
  flex-wrap: wrap;
  row-gap: 8px;
}
.toolbar :deep(.el-button + .el-button) {
  margin-left: 0;
}
.toolbar :deep(.tb-btn) {
  min-width: 78px;
  height: 32px;
  padding: 0 15px;
  border-radius: var(--r-md, 8px);
  font-size: 14px;
  box-sizing: border-box;
}
.toolbar :deep(.tb-btn-reset) {
  border-color: var(--border-strong, #cbd5e1);
  color: var(--ink-700, #3a4256);
}
.toolbar :deep(.tb-btn-reset:hover) {
  border-color: var(--brand-400, #7aa7f8);
  color: var(--brand-600, #2563eb);
  background: var(--brand-50, #eff6ff);
}
/* 导出：与重置同为次级按钮，仅图标换成文件图标；不做成主色，避免和「搜索」抢注意力 */
.toolbar .left {
  display: flex;
  align-items: center;
  gap: 8px;
}
.toolbar :deep(.tb-icon) {
  width: 32px;
  height: 32px;
  padding: 0;
  border-radius: var(--r-md, 8px);
  border-color: var(--border-strong, #cbd5e1);
  color: var(--ink-600, #475569);
}
.toolbar :deep(.tb-icon:hover) {
  border-color: var(--brand-400, #7aa7f8);
  color: var(--brand-600, #2563eb);
  background: var(--brand-50, #eff6ff);
}
/* 操作列两个文字按钮必须同排。列收窄后（1280 下要腾出排课列的位置）
   默认 white-space:normal 会把「删除」挤到第二行，行高直接翻倍。
   2026-11-26 修：264px 里「查看 编辑 停用 删除」四个按钮（含 EP 相邻 12px 外边距）
   串起来比可用宽度宽 14px，第 4 个「删除」被裁成一个「…」，看着像"更多"按钮却没有反应。
   改成 flex + gap 排布、清掉相邻外边距、按钮内边距收到 7px，四个都完整显示；
   同时给 hover 明确的浅底 + 品牌色反馈（原来 is-text 的默认 hover 底色几乎看不见）。 */
:deep(.courses-op .cell) {
  white-space: nowrap;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 2px;
}
:deep(.courses-op .cell .el-button) {
  margin-left: 0;
  padding: 4px 7px;
  border-radius: 6px;
  transition: background-color 0.16s ease, color 0.16s ease;
}
:deep(.courses-op .cell .el-button:hover) {
  background: var(--brand-100, #dbeafe);
  color: var(--brand-700, #1d4ed8);
}
:deep(.courses-op .cell .el-button.op-del) {
  color: var(--error, #dc2626);
}
:deep(.courses-op .cell .el-button.op-del:hover) {
  background: #fee2e2;
  color: #b91c1c;
}
/* 主键列（课程名称）做成链接样式：蓝色 + 悬停下划线，表明"可以点进去"，
   不能只靠加粗——加粗在表格里更像"强调"而不是"可点击" */
.course-link {
  font-weight: 600;
  color: var(--brand-600, #2563eb);
  text-decoration: none;
}
.course-link:hover {
  text-decoration: underline;
}
/* 未排课单元格：徽标 + 直达链接并排 */
.sched-cell {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
}
.sched-link {
  font-size: 12.5px;
  color: var(--brand-600, #2563eb);
  text-decoration: none;
  white-space: nowrap;
}
.sched-link:hover {
  text-decoration: underline;
}
/* 页脚的总数口径说明：换行显示，不挤掉右侧分页器 */
.filter-note {
  display: block;
  margin-top: 2px;
  font-size: 11.5px;
  color: var(--ink-400, #9aa3b2);
}
/* ---------- 筛选条件 chips ---------- */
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
  color: var(--ink-400, #9aa3b2);
}
.chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 8px;
  border: 1px solid var(--brand-200, #d6e4ff);
  border-radius: 999px;
  background: var(--brand-50, #eff6ff);
  color: var(--brand-700, #1d4ed8);
  font-size: 12px;
  line-height: 1.6;
}
.chip-x {
  color: var(--brand-600, #2563eb);
  text-decoration: none;
  font-size: 13px;
  line-height: 1;
}
.chip-x:hover {
  color: var(--error, #dc2626);
}
.chips-clear {
  font-size: 12px;
  color: var(--ink-500, #64748b);
  text-decoration: none;
}
.chips-clear:hover {
  color: var(--brand-600, #2563eb);
  text-decoration: underline;
}
/* ---------- 列设置 / 筛选视图 弹层 ---------- */
.col-set-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--ink-700, #3a4256);
  margin-bottom: 8px;
}
.col-set-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 2px 0;
  font-size: 13px;
  color: var(--ink-700, #3a4256);
  cursor: pointer;
}
.col-set-lock {
  margin-left: auto;
  font-size: 11px;
  color: var(--ink-300, #b8c0cf);
}
.view-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 5px 0;
  border-bottom: 1px dashed var(--border, #eef1f6);
}
.view-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
  color: var(--brand-600, #2563eb);
  text-decoration: none;
}
.view-name:hover {
  text-decoration: underline;
}
.view-del {
  font-size: 12px;
  color: var(--ink-400, #9aa3b2);
  text-decoration: none;
}
.view-del:hover {
  color: var(--error, #dc2626);
}
/* ---------- 骨架屏 ---------- */
.tbl-wrap {
  position: relative;
}
.tbl-skeleton {
  position: absolute;
  inset: 0;
  padding: 0 16px;
  background: #fff;
  z-index: 3;
}
.sk-head,
.sk-row {
  display: flex;
  align-items: center;
  gap: 16px;
}
.sk-head {
  height: 40px;
  border-bottom: 1px solid var(--border, #eef1f6);
}
.sk-row {
  height: 48px;
  border-bottom: 1px solid var(--border, #eef1f6);
}
.sk-cell {
  height: 10px;
  border-radius: 4px;
  background: linear-gradient(90deg, #eef1f6 25%, #f6f8fb 37%, #eef1f6 63%);
  background-size: 400% 100%;
  animation: sk-shimmer 1.4s ease infinite;
}
@keyframes sk-shimmer {
  0% { background-position: 100% 50%; }
  100% { background-position: 0 50%; }
}
@media (prefers-reduced-motion: reduce) {
  .sk-cell { animation: none; }
}
/* ---------- 批量操作栏 ----------
 * 用 fixed 悬浮而不是 sticky：sticky 仍占文档流，会把表格撑高、
 * 看起来像"表格里多了一行"（10-29 第一版就是这个问题）。
 * 左偏移 +100px 是因为左侧导航固定 200px，纯 50% 会偏左。 */
.batch-bar {
  position: fixed;
  left: calc(50% + 100px);
  transform: translateX(-50%);
  bottom: 24px;
  z-index: 30;
  display: flex;
  align-items: center;
  gap: 12px;
  max-width: min(880px, calc(100vw - 280px));
  padding: 10px 14px;
  border: 1px solid var(--brand-200, #d6e4ff);
  border-radius: 10px;
  background: #fff;
  box-shadow: 0 8px 24px rgba(15, 23, 42, 0.16);
  font-size: 13px;
}
.batch-count b {
  color: var(--brand-600, #2563eb);
}
/* fixed 定位时宽度由内容 shrink-to-fit，flex 子项会被压窄：
 * "已选 1 门"被折成两行就是这里没锁 nowrap 导致的 */
.batch-count,
.batch-warn,
.batch-ok {
  white-space: nowrap;
}
.batch-warn {
  color: var(--warn-700, #8a6116);
}
.batch-ok {
  color: var(--success-700, #15803d);
}
.batch-actions {
  margin-left: auto;
  display: flex;
  gap: 8px;
  flex: none;
}
.pf-grid {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 14px;
  border-radius: 8px;
  background: var(--bg-100, #f6f7fa);
}
.pf-row {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  font-size: 13px;
}
.pf-row .k {
  color: var(--ink-400, #9aa3b2);
  flex: none;
}
.section-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--ink-700, #3a4256);
  margin-bottom: 8px;
}
.material-row {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 8px 10px;
  border: 1px solid var(--line, #eceef3);
  border-radius: 8px;
  font-size: 13px;
}

/* 未上传槽位：虚线边框 + 浅警示底色，与「已上传」的实线卡明确区分，
   避免用户把"缺材料"看成"没有这一项"（2026-11-16 取消审核后改为材料齐全度视图）。 */
.material-row.material-missing {
  border-style: dashed;
  border-color: var(--warning-strong, #b7791f);
  background: var(--warning-soft, #fdf6e7);
}
.cert-hint {
  color: var(--warn-700, #8a6116);
}

/* 开课记录行（2026-11-23）：内容 + 行底操作条。
   material-row 默认 nowrap，操作条用 flex-basis:100% 强制换到下一行，
   padding-left 对齐到日历图标右侧，读起来是「这条配置自己的操作」而不是整块的。
   两个按钮之间的间距统一走 gap，并清掉 Element 的 .el-button + .el-button 左外边距，
   否则会叠成 20px（8 + 12），在 460px 抽屉里显得松散。 */
.offering-row {
  flex-wrap: wrap;
}
.offering-main {
  flex: 1 1 220px;
  min-width: 0;
}
.offering-actions {
  flex: 0 0 100%;
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  padding-left: 23px;
  margin-top: 4px;
}
.offering-actions :deep(.el-button + .el-button) {
  margin-left: 0;
}

/* 抽屉内「修改配置」的排课节奏：单列定宽网格。
   抽屉内容区只有 ~240px，原来四个输入框混在文字里 flex-wrap，
   一行一个、左边缘还各不相同（第/每周/共 起始位置不同）⇒ 看着全没对齐。 */
.cfg-block {
  margin-top: 8px;
  padding: 10px 12px;
  background: var(--fill-1, #f5f6f7);
  border-radius: 8px;
}
.cfg-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 8px;
  align-items: center;
}
.cfg-cell {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.cfg-lab {
  flex: 0 0 56px;
  font-size: 12px;
  line-height: 1;
  color: var(--text-3, #667085);
  text-align: right;
  white-space: nowrap;
}
.cfg-num {
  flex: 1 1 auto;
  width: 100%;
  min-width: 0;
}
/* 单双周：标签列 + 纵向多行（每行「第 N 节 + 下拉」）。抽屉只有 240px，横向排不下 */
.cfg-cell-block {
  align-items: flex-start;
}
.cfg-cell-block .cfg-lab {
  padding-top: 5px;
}
.pat-list {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.pat-item {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.pat-idx {
  flex: 0 0 46px;
  font-size: 12px;
  color: var(--text-3, #667085);
}
/* 只读派生值（结束周）：做成和数字框同宽同高的「假输入框」，保持这一列对齐 */
.cfg-auto {
  flex: 1 1 auto;
  display: flex;
  align-items: center;
  min-width: 0;
  height: 24px;
  padding: 0 8px;
  border: 1px dashed var(--line, #e4e7ec);
  border-radius: 4px;
  background: var(--fill-2, #fff);
  font-size: 12px;
  color: var(--text, #344054);
  white-space: nowrap;
  overflow: hidden;
}
.cfg-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 8px;
}
.cfg-actions :deep(.el-button + .el-button) {
  margin-left: 0;
}

/* 编号 68 同根因（基础数据页 2026-10-30 定性）：EP 分页器「当前页」两层规则叠加
   （background: --el-color-primary + color: --el-pagination-hover-color 又指回 primary）
   ⇒ brand-600 字压 brand-600 底 = 1.0，当前页数字隐形。覆盖为 --brand-700 底 + 白字（5.48:1 AA）。 */
:deep(.el-pagination .el-pager li.is-active) {
  background-color: var(--brand-700);
  color: #fff;
}
</style>
