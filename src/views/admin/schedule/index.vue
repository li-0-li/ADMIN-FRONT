<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';
import ZkIcon from '@/components/ZkIcon.vue';
import { useUserStore } from '@/store/user';
import { autoArrange, createSchedule, deleteSchedule, fetchClazzPool, listCourseOfferings, listCoursePool, listSchedules, moveSchedule, publishSchedules, swapSchedules, updateLessonStatus } from '@/api/admin/schedules';
import type { ClazzPoolItem, OfferingBrief, ScheduleCreateBody, ScheduleSwapBody, ScheduleUpdateBody } from '@/api/admin/schedules';
import { createOffering, deleteCourse, updateCourse, updateOfferingScheduleConfig } from '@/api/admin/courses';
import { listClasses, listClassrooms, listMajors, listSchools, listTerms, updateClassroom } from '@/api/admin/basicdata';
import { listUsers } from '@/api/admin/users';
import { listPeriods } from '@/api/admin/periods';
import { getTeachingWeek } from '@/api/admin/config';
import { getCourseCapabilityTeachers } from '@/api/admin/capabilities';
import type { Classroom, CourseBrief, ScheduleCell, ScheduleQuery } from '@/types/admin';

/**
 * 节次表（★ 已不是常量——主数据源是 GET /api/v1/admin/periods，见 loadPeriods）。
 * 下面这份是**兜底初值**：接口不可用时（10-26 运行包无此端点、或后端故障）页面照常渲染，
 * 数据与库内现值一致（10-28 后端线 D1 已把库对齐到 110 分钟口径）；接口可用后兜底永不触发。
 * 换成 reactive 而不是 ref：本文件 22 处使用点（grid 的 PERIODS.map、节次上下导航的
 * findIndex/find、文案拼接）全部按普通数组写法消费，reactive 数组不必改任何一行；
 * 整体替换必须用 splice（reactive 代理不能重新赋值，赋了就丢响应）。
 * 旧注释留档：时间由业务方给出每段 110 分钟；库里原值 08:30/95 分钟曾与这里不一致，
 * 10-28 起两边都是 110 口径，且以接口为准后此注释只剩历史意义。
 */
const PERIODS = reactive([
  { seq: 1, label: '1-2 节', start: '08:00', end: '09:50', duration: 110, evening: false },
  { seq: 2, label: '3-4 节', start: '10:10', end: '12:00', duration: 110, evening: false },
  { seq: 3, label: '5-6 节', start: '14:30', end: '16:20', duration: 110, evening: false },
  { seq: 4, label: '7-8 节', start: '16:40', end: '18:30', duration: 110, evening: false },
  { seq: 5, label: '9-10 节', start: '19:00', end: '20:50', duration: 110, evening: true }
]);

/* ---------------- 节次配置加载（接口主源 + 兜底回落，施工项 #3）----------------
 * 为什么要回落而不是报错：/api/v1/admin/periods 是后端 10-28 新增端点，8080 的运行包
 * （10-26）里还没有 ⇒ 换包前这个请求**必然**拿到 "No static resource"。排课页是演示
 * 重点页，节次行结构（grid）直接由 PERIODS 驱动，报错方案会让页面在换包前一直不可用；
 * 兜底值与库内现值一致（后端线 D1 已对齐 110 口径），回落期间演示无感。
 * 接口可用后回落分支永不触发；届时若库内再调节次时间，前端零改动。
 *
 * ★ 映射键是 seq：课次数据的 periodNo（数字）对应接口的 seq；
 *   接口的 periodNo 是 "1-2" 展示串，不是键——按字面用它映射会全部 miss（实测样本可查）。
 *
 * ★ 失效条件（2026-10-29 复核补充）：接口只返回 status=1 的启用行（PeriodVo 刻意不返回 status，
 *   理由见后端 AdminPeriod 注释）。若某行节次被停用：接口返 4 行 ⇒ 网格 4 行，但该 seq 名下的
 *   历史课次仍在 cellMap 里收集（按课次 weekday+periodNo 建键，与 PERIODS 无关），
 *   于是这批课次在网格上**没有对应的行可画** —— 表现为「课次不显示」，不是数据被删。
 *   当前库 class_period 5 行全启用（10-29 实测），不触发；真要停用某节次，须先清理该 seq 的课次。
 */
const periodsFallback = ref(true);
const PERIODS_FALLBACK_TIP = '节次时段为本地默认值（节次接口暂不可用），如与教务实际作息不符请以后者为准';

/** "HH:mm" 差值分钟数；跨午夜的节次按 0 处理并留给调用方兜底（当前业务不存在跨午夜段） */
function minutesBetween(start: string, end: string): number {
  const [sh, sm] = start.split(':').map(Number);
  const [eh, em] = end.split(':').map(Number);
  const diff = (eh * 60 + em) - (sh * 60 + sm);
  return diff > 0 ? diff : 0;
}

async function loadPeriods() {
  try {
    const res = await listPeriods({ page: 1, pageSize: 10 });
    const rows = (res?.list ?? [])
      .filter(p => p && p.seq != null && p.startTime && p.endTime)
      .map(p => {
        const startHour = Number(String(p.startTime).slice(0, 2));
        return {
          seq: Number(p.seq),
          label: p.periodName,
          start: p.startTime,
          end: p.endTime,
          // 接口没有 duration 字段 ⇒ 由起止时间实算（拖动冲突检查的 durationMin 消费）
          duration: minutesBetween(p.startTime, p.endTime),
          // 接口没有 evening 字段 ⇒ 推导：晚课段命名带"晚"（现库口径），或开始时间在 19 点后。
          // 失效条件：业务把晚课挪到 19 点前开始且改名 ⇒ 需后端补 evening 字段，别再猜。
          evening: p.periodName.includes('晚') || startHour >= 19
        };
      })
      .sort((a, b) => a.seq - b.seq); // 节次上下导航（findIndex ± 1）依赖数组有序，不能信后端返回序
    if (!rows.length) throw new Error('节次列表为空');
    PERIODS.splice(0, PERIODS.length, ...rows);
    periodsFallback.value = false;
  } catch {
    /* 保持兜底初值不动；静默降级 + 顶部提示条说明，不弹 toast（页面照常可用的降级不值得打断） */
    periodsFallback.value = true;
  }
}
const WEEKDAYS = [
  { v: 1, label: '周一' },
  { v: 2, label: '周二' },
  { v: 3, label: '周三' },
  { v: 4, label: '周四' },
  { v: 5, label: '周五' }
];
const CN = '一二三四五六日';
const timeRange = (p: { start: string; end: string }) => `${p.start}–${p.end}`;
/** 一周课次一般几十条；给足 pageSize，避免被后端默认 50 截断
 *  ★ 2026-12-01：这个请求带 includeDeleted=true（同一页里既有真课次，也有「放回待排」的软删签），
 *  两种行共用这一页配额。原来 200 条时，只要软删行攒到 190+ 条，真课次就被挤出第一页，
 *  表现为「课表只剩几节课」。1000 条 ≈ 一周真课次上限（5 班 × 25 节）的 8 倍，留够余量。 */
const PAGE_SIZE = 1000;

const pad = (n: number) => `${n}`.padStart(2, '0');
const fmt = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
function mondayOf(d: Date) {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  const day = x.getDay();
  x.setDate(x.getDate() + (day === 0 ? -6 : 1 - day));
  return x;
}

const weekStart = ref(mondayOf(new Date()));
const weekStartStr = computed(() => fmt(weekStart.value));
/** 当前显示周的日期范围文案（周一 ~ 周日）：跨年时两端都带年份 */
const weekRangeLabel = computed(() => {
  const s = weekStart.value;
  const e = new Date(s);
  e.setDate(e.getDate() + 6);
  if (s.getFullYear() !== e.getFullYear()) {
    return `${s.getFullYear()}年${s.getMonth() + 1}月${s.getDate()}日 ~ ${e.getFullYear()}年${e.getMonth() + 1}月${e.getDate()}日`;
  }
  return `${s.getMonth() + 1}月${s.getDate()}日 ~ ${e.getMonth() + 1}月${e.getDate()}日`;
});
/* 批次2（录音）：恢复「第 N 周」标注——按选中学期（学期筛选 > 当前学期）起点折算当前浏览周。
 * 2026-10-29 曾整体移除，11-12 盘点（B2）拍板恢复：翻周没有周号，管理员无法对齐「教学周 1~18」口径。 */
const weekNoLabel = computed(() => {
  const info = termInfoOf(filters.termId || currentTermId.value);
  const anchor = termAnchorOf(info);
  if (!anchor) return '';
  const weeks = Math.floor((weekStart.value.getTime() - anchor.getTime()) / (7 * 86400000)) + 1;
  const total = termWeeksOf(info);
  if (weeks < 1 || (total > 0 && weeks > total) || weeks > 30) return '';
  return `第 ${weeks} 周`;
});
const weekEndStr = computed(() => {
  const e = new Date(weekStart.value);
  e.setDate(e.getDate() + 6);
  return fmt(e);
});
/**
 * 当前浏览周 = 学期第 N 周（**数字**版，weekNoLabel 只给展示文案）。
 * 用途：手动排课弹窗选「仅本周一次」时，要明确告诉用户这一节会落到第几周——
 * 「仅本周一次」的日期基准是 weekStart.value（当前浏览周），不是弹窗里的起始周，
 * 界面上又不显示周次，用户没法确认到底补在哪一周（2026-11-30）。
 */
const browseWeekNo = computed(() => {
  const info = termInfoOf(filters.termId || currentTermId.value);
  const anchor = termAnchorOf(info);
  if (!anchor) return 0;
  const w = Math.floor((weekStart.value.getTime() - anchor.getTime()) / (7 * 86400000)) + 1;
  return w >= 1 && w <= 30 ? w : 0;
});
/** 这节用的教室名：教室字段在「高级设置」里、默认收起，补单节时把结果直接写在提示行上 */


const allCells = ref<ScheduleCell[]>([]);
const loading = ref(false);
/**
 * ★ 为什么和 loading 分开：落库后的**回读**要用「可见但不阻挡」的遮罩。
 * 用户反馈"有时候按住拖动不了"，实测根因是刷新时 Element Plus 的 `.el-loading-mask`
 * （rgba(255,255,255,.9)、z-index 2000、**pointer-events: auto**、覆盖整块课表）
 * 把 mousedown 全部吃掉 ⇒ dragstart 根本不会触发（CDP 实测：顶点=el-loading-mask、只有 mousedown）。
 * 用户最容易撞上的时刻，恰恰是"刚拖完一节、马上拖下一节"——那时正在回读。
 * 而首次加载 / 切周是**整体替换**，保留阻挡：否则会被人把旧周的课拖到新周日期的格子上。
 */
const refreshing = ref(false);
/** 读取失败标记：区分「接口挂了导致的空表」与「真的没课」。
 *  旧写法 catch 里只清数据，两种空在界面上长得一样，用户只能猜（2026-10-22 复盘缺陷 2）。 */
const loadError = ref(false);
const filters = reactive({
  courseId: '',
  teacherId: '',
  clazzName: '',
  classroomId: '',
  major: '',
  termId: '',
  schoolId: '',
  /** 课程性质筛选（2026-11-26）：'' = 全部；'required' = 只看必修；'elective' = 只看选修。
   *  值域与后端 `course.course_type` 归一后一致（选修类 elective/general 归「选修」，其余归「必修」，
   *  与 `isElectiveCourse` 同一白名单，见其注释）。 */
  courseNature: ''
});
/** 任一维度处于筛选中 ⇒ 工具栏出现「清空筛选」总入口 */
const anyFilter = computed(() => Object.values(filters).some(v => v !== ''));

/* ---------------- 权限门禁（2026-11-15 补）
 * 权限点与后端 `AdminScheduleController` 的 @PreAuthorize 一一对应（sys_menu 3280/3290~3295/3302/
 * 3349/3368/3369/3370 已登记）。后端 10 个里前端用到 9 个：
 *   create=新建课次/手动排课/点空格/拖入新课程   update=拖动已有课次·改详情·撤销
 *   swap=两节课互换   remove=放回待排（单个/批量）   auto=自动排课
 *   clazzPool=按班排课   publish=发布课表   lessonStatus=课次状态调整（停课/补课）
 *   batch 后端的批量排课端点前端没有调用入口，故不设门禁，免得留一个永远 false 的开关。
 * 「删除课程」走的是 AdminCourseController 的 remove（admin:courses:remove），不是 schedules 的。
 * 观感与 courses/questions 一致：无权限直接不出按钮；拖拽这类无按钮入口在函数开头拦并说明原因。
 */
const userStore = useUserStore();
const canCreate = computed(() => userStore.hasPermi('admin:schedules:create'));
const canUpdate = computed(() => userStore.hasPermi('admin:schedules:update'));
const canSwap = computed(() => userStore.hasPermi('admin:schedules:swap'));
const canRemoveSch = computed(() => userStore.hasPermi('admin:schedules:remove'));
const canAuto = computed(() => userStore.hasPermi('admin:schedules:auto'));
const canClazzPool = computed(() => userStore.hasPermi('admin:schedules:clazzPool'));
const canPublish = computed(() => userStore.hasPermi('admin:schedules:publish'));
const canLessonStatus = computed(() => userStore.hasPermi('admin:schedules:lessonStatus'));
const canCourseRemove = computed(() => userStore.hasPermi('admin:courses:remove'));
/** 「所有教室」弹窗里改容量/位置走 AdminBasicDataController 的 classrooms 编辑端点 */
const canRoomEdit = computed(() => userStore.hasPermi('admin:classrooms:edit'));
/** 一个写权限都没有 ⇒ 顶部挂只读提示，解释为什么既没有按钮也拖不动 */
const readOnly = computed(
  () =>
    !canCreate.value &&
    !canUpdate.value &&
    !canSwap.value &&
    !canRemoveSch.value &&
    !canAuto.value &&
    !canClazzPool.value &&
    !canPublish.value &&
    !canLessonStatus.value &&
    !canCourseRemove.value &&
    !canRoomEdit.value
);
function clearFilters() {
  filters.courseId = '';
  filters.teacherId = '';
  filters.clazzName = '';
  filters.classroomId = '';
  filters.major = '';
  filters.termId = '';
  filters.schoolId = '';
  filters.courseNature = '';
  // 学期清空会经 watcher 再 load 一次；非空时这次 load 就是把服务端过滤撤掉的那一次
  void load();
}
// termId/schoolId 用 string：基础数据主键 10-28 起后端字符串化（@JsonFormat STRING），19 位雪花 id 用 number 会截断
/** 学期下拉（后端 ScheduleQueryBo 支持 termId 过滤 ⇒ 服务端筛，变化即重查）；
 *  startDate/endDate 用于「学期第 N 周」标注（2026-10-21） */
const terms = ref<{ termId: string; name: string; startDate?: string; endDate?: string }[]>([]);
/** 学校列表（基础数据 school 表，学校级）：≥2 个才显示学校筛选，单校无筛选意义 */
const schools = ref<{ schoolId: string; name: string }[]>([]);
/** 班级名 → 专业名 映射（schedule.target_class 是冗余字符串、无 clazzId 外键，
 *  专业信息只能借基础数据的班级列表接口按名称映射） */
const clazzMajorMap = ref<Record<string, string>>({});
/** 班级名 → 主表 clazzId（loadPickers 填充；按班成池下拉只列有主键的班级） */
const clazzIdByName = ref<Record<string, string>>({});

/**
 * 拉取本周课次。
 * @param soft 落库后的回读（同周同筛选，只是重读一遍）⇒ 遮罩不阻挡；否则整体替换 ⇒ 遮罩阻挡。
 */
/** 请求序号：翻周 / 换筛选会并发多个 load，只让最后一次的结果落盘（旧响应后到会盖掉新周的数据） */
let loadSeq = 0;
/**
 * 学期口径自愈（2026-11-16 P0 的兜底）：只在首次加载、且「带 termId 查 0 行 / 不带 termId 同周有课」时降级一次。
 * 这个组合正是「学期归属字段接错了表」的症状 —— 真没课的情况（两查都空）不降级，不会把用户骗到别的学期。
 * 只做一次：用户之后手动选空学期，看到空态是合理预期。
 */
let termFallbackTried = false;
async function load(soft = false) {
  const my = ++loadSeq;
  if (soft) refreshing.value = true;
  else {
    loading.value = true;
    // 周或口径变了就先清掉上一批：不清的话摘要条会继续挂着上一周的人数，看起来像"数据没变"
    allCells.value = [];
    returnedCells.value = [];
  }
  loadError.value = false;
  try {
    const res = await listSchedules({
      startDate: weekStartStr.value,
      endDate: weekEndStr.value,
      termId: filters.termId || undefined,
      schoolId: filters.schoolId || undefined,
      page: 1,
      pageSize: PAGE_SIZE,
      includeDeleted: true
    });
    if (my !== loadSeq) return;
    const rows = res?.list ?? [];
    if (!rows.length && filters.termId && !soft && !termFallbackTried) {
      termFallbackTried = true;
      const probe = await listSchedules({
        startDate: weekStartStr.value,
        endDate: weekEndStr.value,
        schoolId: filters.schoolId || undefined,
        page: 1,
        pageSize: PAGE_SIZE,
        includeDeleted: true
      });
      if (my !== loadSeq) return;
      if ((probe?.list ?? []).length > 0) {
        filters.termId = '';
        ElMessage.warning('按所选学期查不到课次，但同一周其它学期有课 —— 已切到「全部学期」');
        void load();
        return;
      }
    }
    allCells.value = rows.filter(c => !c.deleted);
    // 软删行 = 本周被放回待排的课次：每条 = 待排池里的一张签（1 节课 1 签，可拖 1 次）
    returnedCells.value = rows.filter(c => !!c.deleted);
  } catch {
    if (my !== loadSeq) return;
    allCells.value = [];
    returnedCells.value = [];
    loadError.value = true;
  } finally {
    if (my !== loadSeq) return;
    // 卡片整批重渲染后原触发元素已离开 DOM，悬浮层不收会浮在原地成为孤儿
    hideCardTip();
    if (soft) refreshing.value = false;
    else loading.value = false;
  }
}

function gotoThisWeek() {
  weekStart.value = mondayOf(new Date());
  load();
}

/** 日历面板选日期：跳到所选日期所在的一周（周一为起点） */
function onDatePick(v: string | Date | null) {
  if (!v) return;
  const d = typeof v === 'string' ? new Date(v) : v;
  if (Number.isNaN(d.getTime())) return;
  const m = mondayOf(d);
  if (fmt(m) === weekStartStr.value) return;
  weekStart.value = m;
  load();
}

/** 翻周：±7 天对齐到相邻一周的周一 */
function shiftWeek(delta: number) {
  const m = mondayOf(weekStart.value);
  m.setDate(m.getDate() + delta);
  weekStart.value = m;
  load();
}

/* ---------- 下拉选项：课程/教师/专业/班级 = 主表全量 ∪ 本周课次推导（见各 computed） ---------- */
/** 课程选项 = **课程主表全量**（courseList，listCoursePool 拉取）∪ 本周课次出现的课程。
 *  ⛔ 只从课次推导的旧口径：本周没排到的课程在下拉里"消失"——新增的课程尤其如此。
 *  主表全量保证「全部课程」始终完整；选专业后的收窄只作用于课次推导部分（主表课程无专业关联）。 */
const courseOptions = computed(() => {
  const m = new Map<string, string>();
  const put = (v?: string | number, l?: string) => {
    if (v === undefined || v === null || v === '') return;
    const k = String(v);
    if (!m.has(k)) m.set(k, l || k);
  };
  for (const o of courseList.value) put(o.value, o.label);
  const rows = filters.major
    ? allCells.value.filter(r => majorsOf(r).includes(filters.major))
    : allCells.value;
  for (const r of rows) put(r.courseId, r.courseName);
  return Array.from(m, ([value, label]) => ({ value, label }));
});
/** 教师选项 = **教师主表全量**（teacherList，账号接口按 teacher 角色拉取）∪ 本周课次的教师 */
const teacherOptions = computed(() => {
  const m = new Map<string, string>();
  for (const o of teacherList.value) m.set(o.value, o.label);
  for (const r of allCells.value) {
    const k = r.teacherId === undefined || r.teacherId === null ? '' : String(r.teacherId);
    if (!k || k === '0') continue;
    if (!m.has(k)) m.set(k, r.teacherName || k);
  }
  return Array.from(m, ([value, label]) => ({ value, label }));
});

/**
 * 教室下拉 = **真数据源**（C-21 `GET /api/v1/admin/classrooms`，随 loadPickers 拉全量）。
 * 此前从本周课次里去重推导（接口缺位的替代做法），本周没课/没教室时下拉为空。
 * 兜底：课次里引用了但教室列表里已不存在的 id（如刚被删的教室）补一项，避免 el-select 显示成裸 id。
 */
const classroomsAll = ref<Classroom[]>([]);
const classroomList = ref<{ value: string; label: string }[]>([]);
const roomOptions = computed(() => {
  const opts = [...classroomList.value];
  const known = new Set(opts.map(o => o.value));
  for (const c of allCells.value) {
    const id = c.classroomId === undefined || c.classroomId === null ? '' : String(c.classroomId);
    if (id && !known.has(id)) {
      opts.push({ value: id, label: c.roomName || id });
      known.add(id);
    }
  }
  return opts;
});

/* ---------- 「全部教室」弹窗：C-21 教室列表只读查看，弹窗内可再按关键字过滤 ---------- */
const roomsVisible = ref(false);
const roomKeyword = ref('');
/** 教室类型 / 状态与基础数据页同一套口径 */
const ROOM_TYPE_TEXT: Record<string, string> = { physical: '物理教室', virtual: '虚拟教室' };
const STATUS_TEXT: Record<string, string> = { active: '启用', inactive: '停用', '0': '启用', '1': '停用' };
const STATUS_CLS: Record<string, string> = { active: 'badge-success', inactive: 'badge-neutral', '0': 'badge-success', '1': 'badge-neutral' };
const roomsFiltered = computed(() => {
  const kw = roomKeyword.value.trim().toLowerCase();
  if (!kw) return classroomsAll.value;
  return classroomsAll.value.filter(r =>
    [r.name, r.code, r.location, r.device, r.capacity]
      .some(v => v !== undefined && v !== null && String(v).toLowerCase().includes(kw))
  );
});
function openRooms() {
  roomKeyword.value = '';
  roomsVisible.value = true;
}

/* ---------- 教室编辑（C-21 PUT）：在「所有教室」弹窗内按行编辑 ---------- */
const roomEditVisible = ref(false);
const roomEditSaving = ref(false);
const roomEditForm = reactive<Classroom>({
  classroomId: undefined,
  name: '',
  code: '',
  roomType: 'physical',
  capacity: undefined,
  location: '',
  device: '',
  status: 'active',
  remark: ''
});
function openRoomEdit(row: Classroom) {
  if (!canRoomEdit.value) {
    ElMessage.warning('当前账号没有编辑教室的权限（admin:classrooms:edit）');
    return;
  }
  Object.assign(roomEditForm, {
    classroomId: row.classroomId,
    name: row.name ?? '',
    code: row.code ?? '',
    roomType: row.roomType ?? 'physical',
    capacity: row.capacity,
    location: row.location ?? '',
    device: row.device ?? '',
    status: row.status ?? 'active',
    remark: row.remark ?? ''
  });
  roomEditVisible.value = true;
}
async function saveRoomEdit() {
  if (!roomEditForm.classroomId || roomEditSaving.value) return;
  if (!roomEditForm.name?.trim()) {
    ElMessage.warning('教室名称不能为空');
    return;
  }
  roomEditSaving.value = true;
  try {
    await updateClassroom({ ...roomEditForm, name: roomEditForm.name.trim() });
    ElMessage.success(`教室「${roomEditForm.name.trim()}」已更新`);
    roomEditVisible.value = false;
    // 教室下拉缓存失效：清空强制 loadPickers 重拉
    classroomsAll.value = [];
    classroomList.value = [];
    await loadPickers();
  } catch {
    /* 请求层已提示 */
  } finally {
    roomEditSaving.value = false;
  }
}

/** 班级筛选：**班级主表全量**（listClasses → clazzNameList）∪ 本周课次出现过的班级名。
 *  旧口径只从课次推导，课次没登记班级时下拉为空；主表兜底保证「全部班级」始终有完整选项。
 *  空字符串仍不生成选项（空白项没有筛选意义）。 */
const clazzOptions = computed(() => {
  const m = new Map<string, string>();
  const put = (n?: string) => {
    if (!n || m.has(n)) return;
    if (filters.major && majorOf(n) !== filters.major) return;
    m.set(n, n);
  };
  for (const n of clazzNameList.value) put(n);
  // 合班课要把覆盖到的每个班都放进下拉，否则那些班在筛选里根本选不到
  for (const r of allCells.value) for (const n of classNamesOf(r)) put(n);
  return Array.from(m, ([value, label]) => ({ value, label }));
});
/** 切换专业时，已选的班级/课程若不在新专业范围内则自动清空，避免筛出空集 */
watch(
  () => filters.major,
  () => {
    if (filters.clazzName && !clazzOptions.value.some(o => o.value === filters.clazzName)) {
      filters.clazzName = '';
    }
    if (filters.courseId && !courseOptions.value.some(o => o.value === filters.courseId)) {
      filters.courseId = '';
    }
  }
);
/** 班级名 → 专业名：先查班级主表映射（clazz.majorName，数据规范时的正名），
 *  映射不到再按班级名前缀兜底——取首个数字前的部分（计科2301→计科、软件2201→软件、计科2026-1班→计科），
 *  并把前缀展开为**完整专业名**（先查常见缩写对照，再跟专业主表名称做前缀匹配，兜底原样返回）。
 *  背景：schedule.target_class 是冗余字符串（无 clazzId 外键），演示课次的班级大多未登记进班级主表。 */
/** 常见专业缩写 → 完整专业名（班级名前缀是缩写时的正名对照） */
const MAJOR_ABBR: Record<string, string> = {
  计科: '计算机科学与技术',
  软件: '软件工程',
  网工: '网络工程',
  物联: '物联网工程',
  信安: '信息安全',
  大数据: '数据科学与大数据技术',
  数媒: '数字媒体技术',
  通信: '通信工程',
  电信: '电子信息工程',
  自动化: '自动化'
};
/** 专业主表的完整名称列表（loadPickers 拉取），用于前缀→正名的数据驱动匹配 */
const majorNames = ref<string[]>([]);
function majorOf(clazzName?: string): string | undefined {
  if (!clazzName) return undefined;
  const mapped = clazzMajorMap.value[clazzName];
  if (mapped) return mapped;
  const prefix = clazzName.match(/^(.+?)\d/)?.[1];
  if (!prefix) return undefined;
  return MAJOR_ABBR[prefix] || majorNames.value.find(n => n.startsWith(prefix)) || prefix;
}
/**
 * 课次涉及的班级（2026-12-01 合班支持）。
 *
 * 后端 `schedule.target_class` 只有一列，合班选修落库只记首个班；现在响应里额外下发
 * `clazzNames`（开课登记的班级全集）。老包没有该字段时回退 `clazzName` 单值，
 * 行为与改动前完全一致，不会因为后端没升级就把课表筛空。
 */
function classNamesOf(c: { clazzName?: string | null; clazzNames?: string[] | null }): string[] {
  const arr = (c.clazzNames ?? []).map(n => (n ?? '').trim()).filter(Boolean);
  if (arr.length) return arr;
  const one = (c.clazzName ?? '').trim();
  return one ? [one] : [];
}
/** 课次涉及的专业（合班跨专业时两边都能筛到） */
function majorsOf(c: { clazzName?: string | null; clazzNames?: string[] | null }): string[] {
  const out: string[] = [];
  for (const n of classNamesOf(c)) {
    const m = majorOf(n);
    if (m && !out.includes(m)) out.push(m);
  }
  return out;
}
/**
 * 卡片上的班级文案（2026-12-01 v2）：合班课不写具体班级，直接标「合班」。
 *   · 单班课照常写班级名；
 *   · 合班课（选修整建制上课）原来写「计算机2301 等 5 班」，一行挤掉教师/教室的空间，
 *     而且管理员看选修课时关心的不是「哪几个班」，而是「这是合班上的」——
 *     完整名单仍放 title，悬停可查。
 */
function clazzLine(c: { clazzName?: string | null; clazzNames?: string[] | null }): string {
  const names = classNamesOf(c);
  if (!names.length) return '未填班级';
  if (names.length === 1) return names[0]!;
  return '合班';
}
/** 合班完整名单（卡片 title 用） */
function clazzTip(c: { clazzName?: string | null; clazzNames?: string[] | null }): string {
  const names = classNamesOf(c);
  return names.length > 1 ? `合班上课：${names.join('、')}` : names[0] ?? '';
}
/** 专业选项 = **专业主表全量**（listMajors）∪ 本周课次班级推导出的专业 ∪ **课程池里出现的专业**。
 *  ⛔ 只从课次推导的旧口径有致命缺陷：本周课次没登记班级（target_class 空）时下拉直接空——
 *  「全部专业」本就该列出所有可选专业，与本周有没有对应课无关。
 *  ★ 2026-11-03 补第三路来源（课程池）：实测本机库 `majors` 表 **0 条**，而课程行 21/21 都带
 *    `major`（10 个专业名）。不并进来就会出现「专业筛选下拉空着、池子却被静默过滤」——
 *    用户既筛不动，也不知道自己正在漏课。并进来之后，「能筛的专业」= 「真有课的专业」。
 */
const majorOptions = computed(() => {
  const m = new Map<string, string>();
  for (const n of majorNames.value) {
    if (n) m.set(n, n);
  }
  for (const r of allCells.value) {
    for (const major of majorsOf(r)) {
      if (!m.has(major)) m.set(major, major);
    }
  }
  for (const c of poolCourses.value) {
    const major = (c.major ?? '').trim();
    if (major && !m.has(major)) m.set(major, major);
  }
  return Array.from(m, ([value, label]) => ({ value, label }));
});

/**
 * 课程性质归一（2026-11-26）：必修 / 选修，供工具栏「必修/选修」筛选使用。
 *
 * ★ 课次行（`ScheduleCell`）本身**不带** `course_type`，只能借课程池里的课程行反查
 *   （`courseById` 由 `GET /admin/courses` 全量列表建立，含 `courseType`）。
 * ★ 反查不到（课程已软删、旧包没下发该字段）时按**必修**归类 —— 与 `isElectiveCourse`
 *   的严格口径同向：宁可把不明归属的课算进必修，也不让它借「选修」溜出必修筛选。
 */
function natureOfCourse(courseId?: string | null): 'required' | 'elective' {
  const c = courseById.value.get(String(courseId ?? ''));
  return isElectiveCourse(c?.courseType) ? 'elective' : 'required';
}

/* ---------- 筛选在前端做：一周课次量小，立刻生效且选项不会被自身筛空 ---------- */
const filtered = computed(() =>
  allCells.value.filter(
    c =>
      (!filters.courseId || String(c.courseId) === filters.courseId) &&
      (!filters.teacherId || String(c.teacherId) === filters.teacherId) &&
      (!filters.clazzName || classNamesOf(c).includes(filters.clazzName)) &&
      (!filters.major || majorsOf(c).includes(filters.major)) &&
      (!filters.classroomId || String(c.classroomId) === filters.classroomId) &&
      (!filters.courseNature || natureOfCourse(c.courseId) === filters.courseNature)
  )
);

/* ---------- 占用判定用的「有效课次」（2026-12-10）----------
 * 后端冲突判定明确排除 lesson_status='canceled'（AdminScheduleMapper.xml：停课后该时段教师/教室/班级
 * 空闲，可以另排）。前端原来只有 fetchSameSlotSiblings 一处排除，其余冲突/占用判定仍把停课当占用 ⇒
 * 停课之后想在同一格补一节，被前端自己挡住，只能绕「待排池 → 排到本周」。
 * 另外这里刻意用**未筛选**的 allCells：占用关系与页面筛选无关，按 filtered 判会漏判（筛选生效时
 * 前端放行、后端报冲突，冲突徽标也少报）。
 * 渲染仍走 filtered/shownCells —— 停课卡片继续显示（灰标），只是不再占位。 */
const activeCells = computed(() => allCells.value.filter(c => c.lessonStatus !== 'canceled'));

/* ---------- 冲突本地推导（2026-10-20）：后端 conflict 列从不回填（恒空）⇒ 前端按同款规则推导 ----------
 * 规则与后端编号 60 的三维同查一致：同一节次「同教师 / 同教室 / 同班级」= 冲突（三者都不同的并行合法）。
 * ⚠️ 现役 8080 包（10-26 11:39 构建）仍是二维，同班级这维要等 10-28 换包后两边才对得上；
 *    换包前页面会多标出「同班级」这一类红，属预期，不是页面缺陷。
 * 推导只用于可视化标红与计数；落库拦截仍以真实接口返回为准。 */
const conflictInfo = computed(() => {
  const reasons = new Map<string, string[]>();
  const add = (id: string, why: string) => {
    const list = reasons.get(id);
    if (list) {
      if (!list.includes(why)) list.push(why);
    } else reasons.set(id, [why]);
  };
  // keyOfCell 允许返回数组：合班课一节同时属于多个班，要分别并入每个班的分组
  const scan = (
    keyOfCell: (c: ScheduleCell) => string | string[] | null,
    whyOf: (first: ScheduleCell) => string
  ) => {
    const groups = new Map<string, ScheduleCell[]>();
    for (const c of activeCells.value) {
      if (!c.weekday || !c.periodNo) continue;
      const raw = keyOfCell(c);
      const keys = raw == null ? [] : Array.isArray(raw) ? raw : [raw];
      for (const k of keys) {
        if (!k) continue;
        const gk = `${c.weekday}-${c.periodNo}-${k}`;
        const list = groups.get(gk);
        // 同一行在同一分组只记一次（合班课的同名班不会重复，但脏数据里可能）
        if (list) {
          if (!list.includes(c)) list.push(c);
        } else groups.set(gk, [c]);
      }
    }
    for (const list of groups.values()) {
      if (list.length < 2) continue;
      for (const c of list) add(String(c.scheduleId), whyOf(list[0]));
    }
  };
  scan(
    c =>
      c.teacherId !== undefined && c.teacherId !== null
        ? `t${c.teacherId}`
        : c.teacherName && c.teacherName.trim()
          ? `n${c.teacherName.trim()}`
          : null,
    first => `与「${first.courseName ?? '另一节课'}」同教师`
  );
  scan(
    c => (c.classroomId !== undefined && c.classroomId !== null ? `r${c.classroomId}` : null),
    first => `与「${first.courseName ?? '另一节课'}」同教室`
  );
  // 合班课要对它覆盖的每个班各扫一次：只扫首班的话，其余班的课表上看不出撞课
  scan(
    c => classNamesOf(c),
    first => `与「${first.courseName ?? '另一节课'}」同班级`
  );
  return reasons;
});
/** 该课次命中的冲突原因列表（空 = 无冲突） */
function conflictOf(s: ScheduleCell): string[] {
  return conflictInfo.value.get(String(s.scheduleId)) ?? [];
}
/** 冲突课次总数（工具栏徽标） */
const conflictCount = computed(() => conflictInfo.value.size);

/* ================= 2026-10-21 丙：只看冲突 / 逐个跳转 / 视角概览 / 视图状态进 URL ================= */

/* ---------- 「只看冲突」 ----------
 * ★ 冲突判定仍基于**筛选后的全量课次**（conflictInfo ← filtered），只在渲染时收窄。
 *   若把过滤塞进 filtered，会出现"只剩冲突 pair 中的一节 ⇒ 冲突自己消失"的漏判。 */
const onlyConflicts = ref(false);
/** 视角概览点中的那一行（key = 前缀 + 显示名：t1001 / n未指定教师 / r9002 / x未指定教室 / c计算机2301）
 *  ★ 不写进 filters，只在渲染层收窄：① 点一行看它时概览其余行仍在，能直接点下一行；
 *    ② 未登记 ID 的行按名字也能聚焦（2026-10-22 实测本周 3 节里 2 节 classroomId=null，
 *       旧版按 ID 筛选对这些行只能禁用，等于"点不动"）。 */
const rosterFocus = ref('');
function focusMatch(c: ScheduleCell) {
  const k = rosterFocus.value;
  if (!k) return true;
  const head = k[0];
  const name = k.slice(1);
  if (viewMode.value === 'teacher')
    return head === 't' ? String(c.teacherId ?? '') === name : ((c.teacherName ?? '').trim() || '未指定教师') === name;
  if (viewMode.value === 'room')
    return head === 'r' ? String(c.classroomId ?? '') === name : ((c.roomName ?? '').trim() || '未指定教室') === name;
  if (viewMode.value === 'class') {
    const names = classNamesOf(c);
    return names.length ? names.includes(name) : name === '未填班级';
  }
  return true;
}
const shownCells = computed(() =>
  filtered.value.filter(c => (!onlyConflicts.value || conflictInfo.value.has(String(c.scheduleId))) && focusMatch(c))
);
/** 冲突课次按「节次 → 星期」的阅读顺序排队，上一处/下一处按此序走 */
const conflictQueue = computed(() =>
  filtered.value
    .filter(c => conflictInfo.value.has(String(c.scheduleId)) && c.weekday && c.periodNo)
    .sort((a, b) => (a.periodNo ?? 0) - (b.periodNo ?? 0) || (a.weekday ?? 0) - (b.weekday ?? 0))
);
const jumpIdx = ref(-1);
/** 描边只在当前这一跳亮 1.6 秒；★ 与 jumpIdx 分开——跳完亮完，计数仍停在「2 / 5」，
 *  否则徽标回落到「— / 5」，用户不知道自己在第几处（首版踩过，探针实测到）。 */
const jumpFlashId = ref<string | number>(0);
const jumpTargetId = computed(() => jumpFlashId.value);
let jumpResetTimer: ReturnType<typeof setTimeout> | undefined;
/** 跳上一处/下一处冲突：自动开启「只看冲突」，展开叠牌格，滚动到可视区并描边 1.6 秒 */
async function jumpConflict(step: 1 | -1) {
  const n = conflictQueue.value.length;
  if (!n) {
    jumpIdx.value = -1;
    ElMessage.info('本周当前筛选下没有冲突课次');
    return;
  }
  onlyConflicts.value = true;
  jumpIdx.value = jumpIdx.value < 0 ? (step > 0 ? 0 : n - 1) : (jumpIdx.value + step + n) % n;
  const t = conflictQueue.value[jumpIdx.value];
  // 目标课次不在"只看它"的范围里 ⇒ 先放开聚焦，否则跳过去了屏幕上什么也没有
  if (rosterFocus.value && !focusMatch(t)) rosterFocus.value = '';
  await nextTick();
  if (t.weekday && t.periodNo) expandCell(t.weekday, t.periodNo);
  await nextTick();
  document.querySelector(`[data-sid="${t.scheduleId}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  jumpFlashId.value = t.scheduleId;
  if (jumpResetTimer) clearTimeout(jumpResetTimer);
  jumpResetTimer = setTimeout(() => (jumpFlashId.value = 0), 1600);
}
/** 队列变了（换周 / 改筛选 / 关掉过滤）⇒ 位置失效，回到「未开始」而不是指着越界的一项 */
watch(conflictQueue, (q) => {
  if (jumpIdx.value >= q.length) jumpIdx.value = -1;
  if (!q.length) jumpFlashId.value = 0;
});

/* ---------- 视角概览（班级 / 教师 / 教室） ----------
 * 与筛选的差别：筛选是单值收敛，一次只能看一位教师，**无法横向比较**"谁本周占了几节、
 * 谁的课撞了"。概览条把当前周按维度聚合出来，点一行 = 课表只看它（rosterFocus，只收渲染层），
 * 再点同一行取消 ⇒ 网格与拖拽逻辑一行不动（避免动叠牌与落点判定）。 */
type ViewMode = '' | 'class' | 'teacher' | 'room';
const viewMode = ref<ViewMode>('');
const VIEW_OPTIONS: { m: ViewMode; t: string }[] = [
  { m: 'class', t: '班级' },
  { m: 'teacher', t: '教师' },
  { m: 'room', t: '教室' }
];
const roster = computed(() => {
  if (!viewMode.value) return [];
  const rows = new Map<string, { key: string; label: string; lessons: number; conflicts: number }>();
  for (const c of filtered.value) {
    /* key 前缀必须区分"按 ID 聚合"与"按名字聚合"：focusMatch 靠首字符决定比 ID 还是比名字，
       两类共用前缀会让名字行（如 t未指定教师）去和 teacherId 比 ⇒ 点它反而变空表（首版踩过） */
    const id = viewMode.value === 'teacher' ? c.teacherId : viewMode.value === 'room' ? c.classroomId : undefined;
    const targets: { key: string; label: string }[] = [];
    if (viewMode.value === 'teacher') {
      const label = (c.teacherName ?? '').trim() || '未指定教师';
      targets.push({ key: id !== undefined && id !== null ? 't' + String(id) : 'n' + label, label });
    } else if (viewMode.value === 'room') {
      const label = (c.roomName ?? '').trim() || '未指定教室';
      targets.push({ key: id !== undefined && id !== null ? 'r' + String(id) : 'x' + label, label });
    } else {
      // 班级视角：合班课要计入它覆盖的**每一个**班，否则其余班的「本周节数」会少算
      const names = classNamesOf(c);
      if (!names.length) targets.push({ key: 'c未填班级', label: '未填班级' });
      else for (const n of names) targets.push({ key: 'c' + n, label: n });
    }
    for (const t of targets) {
      const r = rows.get(t.key) ?? { key: t.key, label: t.label, lessons: 0, conflicts: 0 };
      r.lessons += 1;
      if (conflictInfo.value.has(String(c.scheduleId))) r.conflicts += 1;
      rows.set(t.key, r);
    }
  }
  return [...rows.values()]
    .map(r => ({ key: r.key, label: r.label, lessons: r.lessons, conflicts: r.conflicts }))
    .sort((a, b) => b.lessons - a.lessons || a.label.localeCompare(b.label, 'zh-CN'));
});
/** 点概览行 = 课表只看它；再点同一个 = 取消 */
function pickRoster(row: { key: string }) {
  rosterFocus.value = rosterFocus.value === row.key ? '' : row.key;
}
function setViewMode(m: ViewMode) {
  viewMode.value = viewMode.value === m ? '' : m;
  // 聚焦 key 的维度前缀跟着视角走，换视角必须作废，否则「教师 t1001」会被当成教室行
  rosterFocus.value = '';
}
/** 概览条标题：正在"只看它"时把对象名回显出来，避免用户忘了网格被收窄 */
const rosterHead = computed(() => {
  const dim = viewMode.value === 'teacher' ? '教师' : viewMode.value === 'room' ? '教室' : '班级';
  const picked = roster.value.find(r => r.key === rosterFocus.value);
  return picked
    ? `${dim}视角 · 课表当前只看「${picked.label}」（共 ${roster.value.length} 个${dim}，点别的行直接切；再点它或退出视角恢复整周）`
    : `${dim}视角 · 本周 ${roster.value.length} 个${dim} · 点一行只看它`;
});

/* ---------- 视图状态写进 URL query ----------
 * 现状：刷新后一律回到「本周 + 无筛选」，也没法把"第 9 周只看计算机学院"链接发给同事。
 * 做法：setup 内**同步**读一次 query（早于 :1857 那个学期/学校 watcher 注册 ⇒ 不会触发重复请求），
 * 变更时 router.replace 换 query。**只读现成路由**，不动禁改的 src/router/index.ts。 */
const route = useRoute();
const router = useRouter();
const qv = (v: unknown) => (typeof v === 'string' ? v : Array.isArray(v) ? String(v[0] ?? '') : '');
function applyQueryState() {
  const w = qv(route.query.week);
  if (/^\d{4}-\d{2}-\d{2}$/.test(w) && !Number.isNaN(Date.parse(w))) weekStart.value = mondayOf(new Date(`${w}T00:00:00`));
  filters.termId = qv(route.query.term);
  filters.schoolId = qv(route.query.school);
  filters.major = qv(route.query.major);
  filters.courseId = qv(route.query.course);
  filters.clazzName = qv(route.query.clazz);
  filters.teacherId = qv(route.query.teacher);
  filters.classroomId = qv(route.query.room);
  onlyConflicts.value = qv(route.query.conflict) === '1';
  const vm = qv(route.query.view);
  viewMode.value = vm === 'teacher' || vm === 'room' || vm === 'class' ? vm : '';
  rosterFocus.value = qv(route.query.focus);
}
function syncQueryState() {
  const next: Record<string, string> = {};
  if (weekStartStr.value !== fmt(mondayOf(new Date()))) next.week = weekStartStr.value;
  if (filters.termId) next.term = filters.termId;
  if (filters.schoolId) next.school = filters.schoolId;
  if (filters.major) next.major = filters.major;
  if (filters.courseId) next.course = filters.courseId;
  if (filters.clazzName) next.clazz = filters.clazzName;
  if (filters.teacherId) next.teacher = filters.teacherId;
  if (filters.classroomId) next.room = filters.classroomId;
  if (onlyConflicts.value) next.conflict = '1';
  if (viewMode.value) next.view = viewMode.value;
  if (rosterFocus.value) next.focus = rosterFocus.value;
  /* 2026-11-27 业主反馈：点「上一周」页面就跳回顶部。
   * 原因不在本页：翻周会把 week 写进 URL（router.replace），而 `src/router/index.ts`
   * 的 `scrollBehavior` 固定返回 `{ left: 0, top: 0 }`（该文件注明禁改），于是每次
   * 导航都把窗口拉回顶部——站在第 5~10 节看课时，翻一周就得重新滚一次。
   * 做法：记住切走时的位置，导航结束后还回去。
   * ★ 时机只能落在宏任务上（setTimeout），两种更"快"的写法实测都不行：
   *   - `nextTick`/`.then` 微任务：vue-router 的滚动也在微任务里应用，此时 scrollY
   *     还是旧值 ⇒ 判"没变化"直接跳过，紧接着它才把页面拉回 0；
   *   - `requestAnimationFrame`：标签页在后台/不可见时**永不触发**（实测 visibility
   *     为 hidden 时 300ms 都不回调），用户切回来一看已经回到顶部。
   *   setTimeout(0) 排在微任务之后、通常赶在同一帧绘制前 ⇒ 用户看不到跳动；
   *   80ms 那次只是兜底（万一首帧已绘制）。两次都是幂等的"位置不对才写"。 */
  const keepY = window.scrollY;
  void router
    .replace({ query: next })
    .then(() => {
      if (keepY <= 0) return;
      const restore = () => {
        if (Math.abs(window.scrollY - keepY) > 1) window.scrollTo({ top: keepY });
      };
      setTimeout(restore, 0);
      setTimeout(restore, 80);
    })
    .catch(() => {
      /* 导航被取消/重复 replace 时忽略：位置由下一次成功的导航自己还原 */
    });
}
applyQueryState();
watch([weekStart, filters, onlyConflicts, viewMode, rosterFocus], syncQueryState, { deep: true });

/* ---------- 补单节课：教室自动匹配（2026-12-01）----------
 * 「新增课次」里教室是选填项，但空着的结果是这节在课表上没有地点、也不进教室冲突判定。
 * 业主补「某一周单独加一节」时正好踩到——补完教室是空的。这里按「当格空闲 → 容量够 → 取最小」
 * 自动配一间，用户仍可在高级设置里改；改过之后再换星期/节次不做二次覆盖。 */
/** 点空白格时自动挑中的教室（只用来判断「用户是否动过这个字段」） */
const autoPickedRoom = ref('');
function autoPickRoom(weekday: number, periodNo: number, need: number): string {
  if (!classroomsAll.value.length) return '';
  const busy = new Set<string>();
  for (const c of activeCells.value) {
    if (c.weekday !== weekday || c.periodNo !== periodNo) continue;
    if (c.classroomId) busy.add(String(c.classroomId));
  }
  const fit = classroomsAll.value
    .filter(r => !busy.has(String(r.classroomId)))
    .filter(r => Number(r.capacity ?? 0) >= need)
    .sort(
      (a, b) =>
        Number(a.capacity ?? 0) - Number(b.capacity ?? 0) ||
        String(a.classroomId).localeCompare(String(b.classroomId))
    );
  return fit[0] ? String(fit[0].classroomId) : '';
}

/* ---------- 教室容量校验（2026-10-20）：行业标配「人数→容量匹配」，数据都有、此前没用 ---------- */
/** 这节用的教室名：教室字段在「高级设置」里、默认收起，补单节时把结果直接写在提示行上 */
const presetRoomName = computed(() => {
  const hit = classroomsAll.value.find(r => String(r.classroomId) === form.classroomId);
  return hit?.name || '';
});
/**
 * 这节实际要坐多少人（2026-12-01）。
 * ★ 课程级 `studentCount` 是**该课所有教学班合计**（高等数学 A = 4 个班 × 50 = 200），
 *   拿它比教室容量会把「50 人教室坐 40 人」判成爆满——多教学班下必误报。
 *   优先取本条教学班的人数，取不到再回落课程级。
 */
const createStudentCount = computed(() => {
  const offs = offeringByCourse.value[String(form.courseId)] ?? [];
  const off =
    (presetOfferingId.value && offs.find(o => String(o.offeringId) === String(presetOfferingId.value))) || offs[0];
  const n = Number(off?.studentCount ?? poolCourses.value.find(c => String(c.courseId) === form.courseId)?.studentCount ?? 0);
  return Number.isFinite(n) ? n : 0;
});
/** 新增课次：所选教室容量 < 这节实际人数 ⇒ 提示（不硬拦，教室紧张时管理员自行取舍） */
const createCapacityWarn = computed(() => {
  const room = classroomsAll.value.find(r => String(r.classroomId) === form.classroomId);
  const need = createStudentCount.value;
  if (!room || !need) return '';
  if (need <= (room.capacity ?? Number.MAX_SAFE_INTEGER)) return '';
  const course = poolCourses.value.find(c => String(c.courseId) === form.courseId);
  const who = form.clazzName.trim() || course?.courseName || '该课程';
  return `该教室容量 ${room.capacity} 人，小于「${who}」的 ${need} 名学生`;
});
/** 课次详情：同口径 */
const detailCapacityWarn = computed(() => {
  const c = detailCell.value;
  if (!c) return '';
  const room = classroomsAll.value.find(r => String(r.classroomId) === editForm.classroomId);
  const course = poolCourses.value.find(x => String(x.courseId) === String(c.courseId));
  if (!room || course?.studentCount === undefined || course.studentCount === null) return '';
  return (course.studentCount ?? 0) > (room.capacity ?? Number.MAX_SAFE_INTEGER)
    ? `该教室容量 ${room.capacity} 人，小于选课人数 ${course.studentCount}`
    : '';
});

const keyOf = (weekday: number, periodNo: number) => `${weekday}-${periodNo}`;

/**
 * 节次格 → 该格内的**全部**课次。
 * ★ 一个节次格可以容纳多节课：同一时间不同教师、不同教室并行上课是合法的
 *   （后端只把「同教师」或「同教室」判为冲突，见 countConflict）。
 *   所以这里必须是数组，不能像原来那样一格只留最后一节课（会把并行的课吞掉）。
 */
const cellMap = computed(() => {
  const m: Record<string, ScheduleCell[]> = {};
  for (const c of shownCells.value) {
    if (!c.weekday || !c.periodNo) continue;
    const k = keyOf(c.weekday, c.periodNo);
    (m[k] ??= []).push(c);
  }
  return m;
});
/** 行 × 列 二维结构，模板里可直接拿到「该格课次列表」，避免在模板中重复调用取值函数 */
const grid = computed(() =>
  PERIODS.map(period => ({
    period,
    cells: WEEKDAYS.map(d => ({ weekday: d.v, list: cellMap.value[keyOf(d.v, period.seq)] ?? [] }))
  }))
);

/* ================= 拖动排课 =================
 * 拖动落点与对应操作（都真实落库）：
 *   ① 课程池卡片     → 任意节次格           ⇒ C-17 新建（POST /api/v1/schedules）
 *   ② 课表内已有课次 → 空格子               ⇒ C-19 改到该时间（PUT /api/v1/schedules/{scheduleId}）
 *   ③ 课表内已有课次 → **别的教师**的课次卡 ⇒ 弹选择：C-19「并入这一节」/ C-20「互换上课时间」
 *   ④ 课表内已有课次 → **同一教师**的课次卡 ⇒ 只能 C-20 互换上课时间
 *   ⑤ 课表内已有课次 → 自己那张卡           ⇒ 拦下并说明原因
 * 后端原本只有 GET/POST、无移动接口；C-19/C-20 由管理端模块补两条 PUT
 *   （C-19 冲突检查**排除自己**、C-20 排除**双方**；两次都只动时间/星期/节次，
 *    课程与授课教师从原记录继承、教室不传则沿用）。
 * ★ 互换的语义是「两节课对调上课时间」：课程 / 教师 / 教室跟着课次本身走，不随格子移动。
 * ★★ **一个节次格可以容纳多节课**，但能否并存取决于教师：
 *   不同教师并存合法、同一教师并存必冲突（后端 countConflict 只把「同教师」或「同教室」判为冲突；
 *   已实测：不同教师+不同教室 → conflict=false 放行；同教师 / 同教室 → 拦）。
 *   ⇒ 规则据此分成「可选并入/互换」与「只能互换」两种，见 ③④。
 * ★ 互换会把对方也挪走（破坏性大于"并入"），所以两种都可行时必须由用户显式选择，
 *   不做默认自动决定 —— 避免"我只是想把他俩放一起，怎么把另一节挪走了"。
 * ✔ 已接后端端点：`/schedules/auto`（runAuto 逐门调 autoArrange；未配置课程的课由后端跳过并提示）
 *   ✔ 已实现并真发请求：`publishSchedules()`（发布课表，`:2215`）、`deleteSchedule()`（删除课次，`:1294` / `:1300` / `:1475`）
 */
/**
 * 课程池行 = `AdminCourseVo`（`GET /api/v1/admin/courses`）。
 * ★ 这里比共享类型 `CourseBrief` 多声明两个字段（2026-11-03），后端都已下发、只是共享类型没写；
 *   不改 `src/types/admin.ts`（归综合线）——就地加宽，避免跨界动共享契约：
 *   - `major`：实测 21/21 行都有值，「专业」筛选能真正落到待排池的唯一依据；
 *   - `targetClasses`：后端 `5058079` 起下发（数据源 `course.target_classes`，json 数组，班级名，
 *     与 `schedule.target_class` 同口径，**无班级时返回 `[]` 而不是 null**）。
 *     它是「整门没排过的课」唯一可能知道自己属于哪个班的信息来源。
 *     ⚠️ 本机 8080 运行包**尚未换到 5058079**，实测响应里没有这个 key ⇒ 读取处一律做
 *     `Array.isArray()` 能力探测，旧包下自动退化为「未知」，不报错、不误判。
 */
type PoolCourse = CourseBrief & {
  /** 课程编号（后端 AdminCourseVo.courseNo）：配置弹窗改学时时回传 updateCourse 必填字段（2026-11-20） */
  courseNo?: string;
  /** 学分（后端 AdminCourseVo.credit，0~9.9）：updateCourse 回传时原样带上，避免编辑接口清掉 */
  credit?: number | null;
  major?: string;
  targetClasses?: string[];
  /**
   * 课程性质（后端 `AdminCourseVo.courseType`：required 必修 / elective 选修 / core 专业核心 /
   * public 公共基础 / practice 实验实践 / general 通识选修）。
   * ★ 2026-11-16 新增：业主口径「**选修课可以没有面向班级，必修课必须面向班级**」——
   *   「已配置」判定要据此区别对待班级这一项，否则选修课永远进不了自动排课。
   * ★ `CourseBrief` 契约里没有这个字段（课程池复用该类型），这里就地加宽，不跨界改共享类型。
   */
  courseType?: string;
  /**
   * 该课程名下开课记录数（后端 `AdminCourseVo.offeringCount`）。
   * ★ 2026-11-12 新增：T-01 后课程行不再带教师，教师挂在开课记录上 ⇒
   *   「有没有教师可查」全靠这个数判断（0 = 只建了基础课程、还没开课）。
   * ★ 旧包可能不下发 ⇒ 一律 `Number(x ?? 0)` 读，缺省按 0 处理（= 不查 offerings）。
   */
  offeringCount?: number;
  /** 还没配齐排课设置的开课数（后端 AdminCourseVo.offeringUnconfigured，2026-11-13）。
   *  ★ 旧包不下发 ⇒ `?? 0` 读，缺省按 0（= 不标记，不阻塞）。 */
  offeringUnconfigured?: number;
  /**
   * 课程学时（后端 `AdminCourseVo.hours`，2026-11-16 用于「总节次配置体检」）。
   * 换算：1 节次 = 110 分钟 = 2 学时 ⇒ 应有节次 = ⌈学时 ÷ 2⌉。
   * ★ 可选：`CourseBrief` 契约里没有这个字段，这里只在本地加宽，不动作业类型。
   */
  hours?: number;
};
const poolCourses = ref<PoolCourse[]>([]);

/* ---------- 三重认证门槛（2026-10-29 需求）→ 已退役（2026-11-16 取消审核裁决）----------
 * 原口径（2026-11-05）：后端 AdminCourseVo.certPassed —— certification 表 video/plan/schedule
 * 三项均 approved；作用面：待排池、新增课次的课程下拉、网格内存量课次（标灰 + 角标）。
 * ★ 2026-11-16 业主定案取消认证审核：管理端不再有任何通过/驳回入口 ⇒ 没有课能再变成
 *   approved，certPassed 语义悬空（17/24 门课 approved=0，课表永远挂「未认证」，见
 *   20261117 现场反馈）。且 2026-11-11（录音 A3）起认证已不拦截任何排课操作，仅剩提示。
 * ⇒ 2026-11-17 摘除全部认证角标/标灰/下拉后缀，`certPassed` 函数与类型字段一并删除。
 *   排课资格口径统一为「已配置/未配置」（节奏+教师+班级三项齐备），认证不再参与。 */
/** courseId -> 课程池记录：认证判定与教师回显共用一张表 */
const courseById = computed(() => {
  const m = new Map<string, PoolCourse>();
  for (const c of poolCourses.value) m.set(String(c.courseId), c);
  return m;
});

/* ---------- 教师归属：走开课记录（T-01 口径，2026-11-12） ----------
 * 后端 T-01 把课程改成「基础课程口径」后，`GET /admin/courses` **不再下发** teacherId/teacherName
 * （`AdminCourseVo` 类注释：六列是开课属性，从行上移除），教师改挂 `course_offering`。
 * 所以「课程池里看不到教师、待排签全显示未指定教师、选课带不出教师」都不是接口坏了，
 * 而是**前端还在读一个已经不下发的字段**。
 *
 * 做法：课程池加载完补一轮开课记录，把教师**合并回课程行**（就地改 poolCourses）：
 *   · 只有一个教师 ⇒ 写回 teacherId/teacherName —— 待排签显示、选课默认带出、noSlotReason 判据同时恢复
 *   · 有多个教师   ⇒ teacherId 留空（**不自动带出**，否则会把 A 老师默认成 B 老师），
 *                   teacherName 显示「张三 / 李四」提示这是多教学班
 * ⛔ 不做的是：不逐门课去查详情（N+1 更慢），也不改后端（这是既定的契约口径，不是缺陷）。
 */
const offeringByCourse = ref<Record<string, OfferingBrief[]>>({});

/** 并发上限：池子最多 200 行，串行会被后端打回，6 路并发够快又不压库 */
const OFFERING_FETCH_LIMIT = 6;

/**
 * 正在拉取中的 courseId（值是该课的请求 Promise）。
 * ★ 必要性：`loadPickers` 有 7 个调用点，其中两处是 `Promise.all([load(), loadPickers()])`
 *   并发跑的——只靠 `offeringByCourse` 判缓存，两个并发请求会同时看到空缓存，
 *   同一批 offerings 被打两遍（实测 21 门课发了 42 个请求）。这里按 courseId 去重。
 */
const offeringInflight = new Map<string, Promise<OfferingBrief[]>>();

async function loadOfferingTeachers(rows: PoolCourse[]) {
  // 只捞有开课记录、且**还没拉过**的课：loadPickers 在全页有多处调用点
  // （首屏 / 换学校 / 换学期 / 刷新），不拦一道会把同一批 offerings 打两遍。
  const cached = offeringByCourse.value;
  const targets = rows.filter(c => Number(c.offeringCount ?? 0) > 0 && !cached[String(c.courseId)]);
  if (!targets.length) return;
  const next: Record<string, OfferingBrief[]> = { ...cached };
  let cursor = 0;
  const worker = async () => {
    while (cursor < targets.length) {
      const row = targets[cursor++];
      const key = String(row.courseId);
      try {
        // 同一门课已在飞行中 ⇒ 直接复用那次请求，不再发第二个
        let p = offeringInflight.get(key);
        if (!p) {
          p = listCourseOfferings(row.courseId).catch(() => [] as OfferingBrief[]);
          offeringInflight.set(key, p);
          void p.finally(() => offeringInflight.delete(key));
        }
        const list = await p;
        if (list.length) next[key] = list;
      } catch {
        /* 旧包/缺权限一律静默降级为「教师未知」，绝不阻断课程池渲染 */
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(OFFERING_FETCH_LIMIT, targets.length) }, worker));
  offeringByCourse.value = next;
}

/** 把开课记录里的教师合并回课程行（就地改，poolCourses 是唯一真值源，computed 会自动重算） */
function mergeOfferingTeachers() {
  for (const c of poolCourses.value) {
    const offs = offeringByCourse.value[String(c.courseId)];
    if (!offs?.length) continue;
    const uniq = new Map<string, string>();
    let students = 0;
    for (const o of offs) {
      students += Number(o.studentCount ?? 0);
      if (o?.teacherId) uniq.set(String(o.teacherId), (o.teacherName || '').trim() || `教师 #${o.teacherId}`);
    }
    // 学生数也跟着走 offering：T-01 后课程行同样不再下发 studentCount，
    // 不补就会让待排签全显示「0 人」（比不显示更误导）
    if (students > 0) c.studentCount = students;
    if (!uniq.size) continue;
    if (uniq.size === 1) {
      const [id, name] = [...uniq.entries()][0];
      c.teacherId = id;
      c.teacherName = name;
    } else {
      const names = [...uniq.values()];
      // 多教师：不自动带出（teacherId 留空），但名字要让管理员看得见是谁在开这门课
      delete c.teacherId;
      c.teacherName = names.length > 2 ? `${names[0]} 等 ${names.length} 人` : names.join(' / ');
    }
  }
}

/**
 * 失效并重拉指定课程的**课时进度**（`scheduleCount` / `totalLessons`）。
 *
 * ★ 成因（2026-11-30 业主报「批量放回后待排池不自动刷新，要手动刷新才出现」）：
 *   `offeringByCourse` 是全页唯一缓存课时进度的地方，而 `isCourseDone()`（整学期已排满）
 *   直接读它的 `scheduleCount`。写操作（放回/排课）只 `load(true)` 重读课次、**没失效这份缓存**，
 *   于是刚放回的课仍按旧计数（16/16）判「整学期已排完」，被 `isWeekFilled` 挡在待排栏外；
 *   直到重进待排面板（openPoolPanel 清缓存重拉）才出现 —— 表现就是「要手动刷新」。
 *
 * 只清传入的课程：全清会让所有卡片的进度短暂归零、整池闪一下。
 */
async function refreshOfferingProgress(courseIds: Iterable<string | number | undefined>) {
  const keys = Array.from(new Set(Array.from(courseIds, v => String(v ?? '')).filter(Boolean)));
  if (!keys.length) return;
  const next = { ...offeringByCourse.value };
  keys.forEach(k => delete next[k]);
  offeringByCourse.value = next;
  const rows = poolCourses.value.filter(
    c => keys.includes(String(c.courseId)) && Number(c.offeringCount ?? 0) > 0
  );
  if (!rows.length) return;
  await loadOfferingTeachers(rows);
  mergeOfferingTeachers();
}

/**
 * 把开课记录里出现、但不在教师下拉里的教师补进去。
 *
 * ★ 为什么必须补：`el-select` 的值匹配不到选项时，Element Plus 会把**原始值**直接显示出来——
 *   实测弹窗「授课教师」显示成裸的 `1`。根因是演示库的 `course_offering.teacher_id = 1`
 *   指向超管「若依」，而教师下拉是按 `roleKey=teacher` 拉的（12 人，不含超管）。
 *   后端 `doCreate` 只校验 teacherId 非空、没有"必须是 teacher 角色"的约束 ⇒ 这类教师
 *   本来就是合法授课人，补进下拉比显示裸 ID 正确。
 */
function syncTeacherOptionsFromOfferings() {
  const have = new Set(teacherList.value.map(t => t.value));
  const added: { value: string; label: string }[] = [];
  for (const offs of Object.values(offeringByCourse.value)) {
    for (const o of offs) {
      if (!o?.teacherId) continue;
      const id = String(o.teacherId);
      if (have.has(id)) continue;
      have.add(id);
      added.push({ value: id, label: (o.teacherName || '').trim() || `教师 #${id}` });
    }
  }
  if (added.length) teacherList.value = [...teacherList.value, ...added];
}
/**
 * 排课节奏配置状态（2026-11-16）：把后端按 offering 汇总的两个计数翻成签上可判定的状态。
 * 口径来自课程列表 `AdminCourseVo`：
 *   · `offeringCount`       该课程名下开课记录数；
 *   · `offeringUnconfigured` 其中 schedule_configured=0 的条数。
 * ★ 课程行**没有** offerings（total=0）也判「未配置」：后端 auto-arrange 是按 offering 排的，
 *   一门没有开课记录的课，点了自动排课只会得到空结果——让它落进「未配置」栏并提示先建开课记录才对。
 * ★ 字段缺失（旧包）一律 `unknown`，回落旧行为，绝不因为前端拿不到状态就把课判成「不能排」。
 */
/**
 * 「已配置课程」缺什么（2026-11-16 业主口径）。
 *
 * ★ 业主原话：「已配置里面课程有些连教师和班级都没选，怎么会进已配置」。
 *   根因：判定只看 `schedule_configured`（排课节奏是否保存），而排课节奏、授课教师、
 *   面向班级是三件独立的事 —— 演示库里 8 门「已配置」课有 6 门 `target_classes` 为空，
 *   自动排课照样能把它们排出来，只是课次没有班级归属（`target_class` 落 NULL）。
 *   所以「已配置」必须三项齐备：节奏（总节次/每周节次/周范围）+ 授课教师 + 面向班级。
 *
 * 判定优先级：
 *   ① 有开课明细（`offeringByCourse`）⇒ 逐条查，最准；
 *   ② 明细还没拉到 / 接口失败 ⇒ 退回课程行的 `offeringUnconfigured`（只知道节奏这一维），
 *      宁可先按旧口径归类，也不要把课误塞进未配置栏造成「课都不见了」；
 *   ③ 旧包连 `offeringUnconfigured` 都没有 ⇒ `unknown`（按已配置兜底，理由同 ②）。
 */
/**
 * 课程性质 → 是否**不要求**面向班级（2026-11-16 业主口径）。
 *
 * 业主原话：「选修课可以没有面向班级，必修课必须面向班级」。
 * 落地成**白名单放宽**：只有明确登记为选修类（`elective` 选修 / `general` 通识选修）才免班级要求；
 * `required` 必修 / `core` 专业核心 / `public` 公共基础 / `practice` 实验实践，
 * 以及**字段为空或历史脏值**，一律按必修严格要求。
 * ★ 为什么脏值往严里判：库里 `course.course_type` 目前只有 required(13) / elective(8)，
 *   但缺值随时可能出现（教师端建课不传即为空）。漏判一门选修只是多要一项配置，
 *   误放一门必修则是「必修课没班级也能自动排课」——课次排出来没有班级归属，前面刚修过这个坑。
 */
const ELECTIVE_COURSE_TYPES = new Set(['elective', 'general']);
function isElectiveCourse(courseType?: string | null): boolean {
  return ELECTIVE_COURSE_TYPES.has(String(courseType ?? '').trim().toLowerCase());
}

/**
 * 「无班级」的占位值（2026-11-16）。
 *
 * 历史上没有班级的课次被写成 `未分班` 这类字符串（后端 11-13 起无班级落 NULL，但历史行还在，
 * 本机库里就有 `schedule.target_class = '未分班'` 的选修课）。它**不是班级名**：
 * 出现在卡片上会让选修课看起来「有班级」，与「选修 · 可不配班级」自相矛盾；
 * 参与「必修课必须有班级」的判定时更会放走一门本该补班级的必修课。展示与判定都要先归一。
 */
const NO_CLAZZ_TOKENS = new Set([
  '未分班', '未分班级', '未填班级', '未指定班级', '未指定', '无班级', '无', '-', '—', 'null', 'unknown'
]);
function isNoClazzName(name?: string | null): boolean {
  const s = String(name ?? '').trim();
  return !s || NO_CLAZZ_TOKENS.has(s.toLowerCase());
}

type CfgGap = 'rhythm' | 'teacher' | 'clazz';
interface CfgVerdict {
  cfg: PoolEntry['cfg'];
  gaps: CfgGap[];
  /** 缺排课节奏的开课条数（角标「未配 1/2」的分子） */
  missingRhythm: number;
}

function cfgVerdictOf(c: PoolCourse): CfgVerdict {
  const total = Number(c.offeringCount ?? 0);
  const offs = offeringByCourse.value[String(c.courseId)];
  if (offs?.length) {
    const gaps = new Set<CfgGap>();
    let missingRhythm = 0;
    for (const o of offs) {
      const one = verdictOneOffering(c, o);
      one.gaps.forEach(g => gaps.add(g));
      missingRhythm += one.missingRhythm;
    }
    const list = [...gaps];
    // 只缺节奏且只缺一部分 ⇒ partial（角标仍写「未配 1/2」，两栏都不进已配置）
    const cfg: PoolEntry['cfg'] = list.length === 0 ? 'ready' : list.length === 1 && list[0] === 'rhythm' ? 'partial' : 'none';
    return { cfg, gaps: list, missingRhythm };
  }
  if (typeof c.offeringUnconfigured !== 'number') return { cfg: 'unknown', gaps: [], missingRhythm: 0 };
  if (!Number.isFinite(total) || total <= 0) return { cfg: 'none', gaps: [], missingRhythm: 0 };
  const un = Number(c.offeringUnconfigured ?? 0);
  if (!Number.isFinite(un) || un >= total) return { cfg: 'none', gaps: ['rhythm'], missingRhythm: total };
  return un > 0
    ? { cfg: 'partial', gaps: ['rhythm'], missingRhythm: un }
    : { cfg: 'ready', gaps: [], missingRhythm: 0 };
}

/**
 * 单条开课记录（= 一个教学班）的三项体检（2026-11-23）。
 * 从 `cfgVerdictOf` 里抽出来，是因为池子拆成「一卡一教学班」后要**逐条**判，
 * 不能再把整门课的缺口合在一起算——否则 A 班缺教师会把 B 班也拖进未配置栏。
 */
function verdictOneOffering(c: PoolCourse, o: OfferingBrief): { gaps: CfgGap[]; missingRhythm: number } {
  // 班级这一项按课程性质区别对待（2026-11-16 业主口径）：选修课可以没有面向班级
  const needClazz = !isElectiveCourse(c.courseType);
  const gaps: CfgGap[] = [];
  let missingRhythm = 0;
  // 节奏：字段缺失（旧包）按已配，只有明确为 0 才算缺
  if (o.scheduleConfigured !== undefined && o.scheduleConfigured !== null && Number(o.scheduleConfigured) === 0) {
    missingRhythm = 1;
    gaps.push('rhythm');
  }
  if (!o.teacherId) gaps.push('teacher');
  // 占位值（`未分班` 等）不算班级：它正是「没登记班级」的历史写法（见 isNoClazzName）
  const clazzes = (Array.isArray(o.targetClasses) ? o.targetClasses : [])
    .map(x => String(x ?? '').trim())
    .filter(x => !isNoClazzName(x));
  const key = String(o.classKey ?? '').trim();
  if (needClazz && !clazzes.length && isNoClazzName(key)) gaps.push('clazz');
  return { gaps, missingRhythm };
}

/** 单个教学班的配置状态（多卡模式：一卡只判自己那一条） */
function cfgVerdictOfOne(c: PoolCourse, o: OfferingBrief): CfgVerdict {
  const { gaps, missingRhythm } = verdictOneOffering(c, o);
  const cfg: PoolEntry['cfg'] = gaps.length === 0 ? 'ready' : gaps.length === 1 && gaps[0] === 'rhythm' ? 'partial' : 'none';
  return { cfg, gaps, missingRhythm };
}

/**
 * 某节课次属于哪条开课记录（2026-11-23，池子拆教学班卡片后要用）。
 *
 * 判据只有两样现成的：`schedule.teacher_id` 与 `schedule.target_class`
 * （课次 VO **没有下发 offering_id**，所以只能按这两个字段反推）。
 *   · 教师不同 ⇒ 肯定不是这条（这是最主要的分辨依据，库里教师必填）；
 *   · 这条配置登记了班级 ⇒ 课次的班级要落在其中（合班时多个班都算）；
 *   · 这条没登记班级（选修课常见）⇒ 只能按教师判，匹配即算。
 * 判不出来时返回 true（宁可两卡都算上，也不要让「本周已排」凭空少一节）。
 */
function cellBelongsToOffering(cell: ScheduleCell, off: OfferingBrief): boolean {
  const tid = String(off.teacherId ?? '').trim();
  const cellTid = String(cell.teacherId ?? '').trim();
  if (tid && cellTid && tid !== cellTid) return false;
  const clazzes = (Array.isArray(off.targetClasses) ? off.targetClasses : [])
    .map(x => String(x ?? '').trim())
    .filter(x => !isNoClazzName(x));
  if (!clazzes.length) return true;
  // 合班：课次可能只记了首个班，但覆盖班级是全集 ⇒ 求交，别要求「首班相等」
  return classNamesOf(cell).some(n => clazzes.includes(n));
}

/** 本周被「放回待排」的课次（软删行全集）：每条 = 待排池里的一张签 */
const returnedCells = ref<ScheduleCell[]>([]);

/** 当前学期 id（loadPickers 拉学期列表时记录）：未选学期（=全部学期）时池子按它判定「已排」 */
const currentTermId = ref('');

/**
 * 教学周全局总周数（biz_config: teaching.week.count，管理员在「配置 → 教学周设置」维护）。
 * null = 还没取到 / 端点不可用 ⇒ 各处沿用历史兜底值，不阻塞页面。
 * ★ 2026-11-12：加这个 ref 是为了收口「一个学校几个周数」的分歧 —— 此前
 *   自动排课写死 18、教学周设置缺省 16、学期起止算出来 20，三处各说各话。
 */
const teachingWeekCount = ref<number | null>(null);

/* ---------- 学期周次标注：2026-10-29 需求整体移除（页头胶囊、摘要内联、两处弹窗警告、weekNo 计算） ---------- */

/** 待排池条目：1 条 = 1 节课（放回课次逐条成签）或 1 门本周未排的课程 */
interface PoolEntry extends CourseBrief {
  /** 唯一键：lesson-{scheduleId} / course-{courseId} */
  key: string;
  /** 专业（来自课程行，见 `PoolCourse`）：外层「专业」筛选靠它落到池子上 */
  major?: string;
  /** 课程性质（来自课程行，见 `PoolCourse`）：选修课不要求面向班级，卡片据此解释「为什么它没班级也算配齐」 */
  courseType?: string;
  /** 课程登记的面向班级（来自课程行，见 `PoolCourse`）：整门没排过的课靠它参与「按班级筛课」 */
  targetClasses?: string[];
  /**
   * 放回签的原课次时间坐标（2026-11-05）：只有 key 以 `lesson-` 开头的签才有。
   * ★ 一门课整周 5 节一次性放回时，池子里是 5 张同名卡；只显示课程名会像「重复数据」，
   *   带上「原 周X 第N节」才能分辨这一张是哪一节要重排。
   */
  fromWeekday?: number;
  fromPeriodNo?: number;
  /** 放回签的原教学周次（2026-11-17 起后端下发 weekNo；差集/展示都要带周维度） */
  fromWeekNo?: number;
  /**
   * 该教学班**还没兑现**的放回签数（2026-11-30）。
   *
   * 整学期批量放回后，一门课会留下「每周一节」的十几张软删行。池子口径是
   * 「一个教学班一张卡」，只取最新一条当拖拽入口（key/原时间），但角标必须如实写共几节
   * —— 否则 728 节全放回，池子只显示 32 节，看起来像「放回把课弄丢了」。
   */
  signCount?: number;
  /**
   * 该课程在本学期已有活跃课次 ⇒ 这张签是**重复排课入口**（2026-10-30 P0-A）。
   * 成因：放回=软删课次行，而软删行会一直留在池里成签（后端列表仍返回 deleted 行）；
   * 这门课其余节次还好端端在课表上，于是每点一次自动排课就把它重排一遍
   * （10-29 实测一次多出 126 条 = 7 张残留签 × 18 周）。
   * 自动排课默认跳过这类签（见 autoEntries）；要重排整门课，先把该课全部放回。
   */
  inSchedule: boolean;
  /**
   * 本周课表里已有的活跃课次数（2026-11-23）。
   *
   * 与 `inSchedule` 的区别：`inSchedule` 是「整学期有课次」（放回签也可能为 true），
   * 本字段只数**当前浏览这一周**的非软删课次。
   * 用途：一门课整学期都排满时，它每周都有课次 ⇒ 原先连卡片都不出现（见 buildPoolEntries 的 else 分支），
   * 待排池看起来像「这门课不存在」。带上节数后卡片仍列出，角标写「本周已排 N 节」，
   * 排满的课不会凭空消失，也不必每次都翻右侧课表确认。
   */
  weekPlaced?: number;
  /**
   * 所属开课记录（教学班），2026-11-23 业主口径：**教师或班级不一样的，池子里要拆成多张卡**。
   *
   * 一门课有几条 `course_offering` 就是几个教学班，各有各的教师/班级/节奏；
   * 合成一张卡时只能写「张老师 / 杨超」这种聚合名，看不出哪个班该排几节。
   * 拆开后：每张卡 = 一个教学班，`offeringId` 用来把「排到本周 / 自动排课 / 拖拽排课」
   * 精确打在这条配置上（后端 auto-arrange 支持 offeringId），不会再一操作就两个班一起动。
   *
   * 缺失（undefined）= 该课只有一条配置、或明细还没拉到 ⇒ 保持旧的按课程行为。
   */
  offeringId?: string;
  /** 第几个教学班（1 起）与总数，仅用于卡片角标「教学班 1/2」 */
  offeringIdx?: number;
  offeringTotal?: number;
  /**
   * 排课节奏配置状态（2026-11-16 业主口径：待排池拆「已配置课程 / 未配置课程」两栏，
   * 自动排课只收已配置的课）。
   * - `ready`   全部开课记录都配过（总节次 / 每周节次 / 周范围）⇒ 才算「已配置课程」，可自动排课；
   * - `partial` 有开课记录没配完 ⇒ **归未配置栏**（业主 11-16：只配了一部分不算配置完成），
   *             卡片角标写「未配 1/2」把缺口说清，自动排课不收录；
   * - `none`    全部开课记录都没配、或根本还没有开课记录 ⇒ 归未配置栏，只能手动排；
   * - `unknown` 运行包不下发 `offeringUnconfigured`（旧包）⇒ 按已配置处理，回落旧行为。
   *             ★ 宁可多列也不把课藏起来：旧包下若全判「未配置」，会出现「一门课都排不了」的假故障。
   */
  cfg: 'ready' | 'partial' | 'none' | 'unknown';
  /**
   * 没配齐的具体项（2026-11-16）：节奏 / 教师 / 班级。
   * 角标与悬停按它写「缺班级」「缺教师·班级」「未配 1/2」，让管理员知道该去补哪一步，
   * 而不是笼统一句「未配置」。
   */
  cfgGaps?: CfgGap[];
  /** 缺排课节奏的开课条数（角标「未配 1/2」的分子） */
  missingRhythm?: number;
  /** 该课名下的开课记录数（`AdminCourseVo.offeringCount`）：0 = 只建了基础课程，排课无从下手 */
  offeringCount?: number;
  /** 还没配排课设置的开课记录数（`AdminCourseVo.offeringUnconfigured`）：卡片角标「未配 1/2」的分子 */
  offeringUnconfigured?: number;
  /**
   * 这个教学班在**当前浏览这一周**应上几节（2026-11-26）。
   *
   * 用途：判「本周是否已排满」。排满的课不再挂在「待排课程」栏里——业主反馈
   * 「排过的课为什么还在已配置课程里面」，那栏应当只剩还有节次要排的课。
   * 口径按逐节单双周（`weekPatterns`）算：本周是双周时，配了 `all,odd` 的课
   * 本周只上 1 节，排了 1 节就该算满，不能拿 `lessonsPerWeek=2` 当门槛。
   * `undefined` = 节奏/周号判不出来（旧包、学期没配起点）⇒ 不据此剔除，宁多列不藏课。
   */
  weekTarget?: number;
  /**
   * 该教学班整学期的排课进度（2026-11-27）。
   *
   * `totalLessons` = 配好的总课时（节次口径），`scheduleCount` = 已排课次数
   * （后端 `AdminOfferingVo.scheduleCount`，按 offering_id 数 deleted=0 的行）。
   *
   * 用途：判「这门课这学期是不是已经上完了」。48 学时 = 24 节次、每周 2 节 ⇒ 第 12 周就结课，
   * 但 `weekTarget` 只按「本周该上几节」算，第 13 周之后照样判「本周没排满」，于是这些已经
   * 结课的班长期挂在待排栏；点「自动排课」后端走 `已达总课时` 幂等跳过，排完数字纹丝不动
   * ——业主实测「这 35 节排了一次怎么还是 35 节」就是它。
   */
  totalLessons?: number;
  scheduleCount?: number;
}

/**
 * 当前浏览的是**学期第几周**（1 起；0 = 判不出来，例如学期没配起点）。
 * 与页头「第 N 周」标注同口径（见 `weekNoLabel`），抽出来供待排池判「本周是否已排满」。
 */
const browsedWeekNo = computed(() => {
  const info = termInfoOf(filters.termId || currentTermId.value);
  const anchor = termAnchorOf(info);
  if (!anchor) return 0;
  const weeks = Math.floor((weekStart.value.getTime() - anchor.getTime()) / (7 * 86400000)) + 1;
  return weeks >= 1 && weeks <= 30 ? weeks : 0;
});

/**
 * 某教学班在「第 weekNo 周」应上几节（2026-11-26）。
 *
 * `week_patterns` 是**逐节**存的（第 i 项 = 每周第 i 节，all/odd/even），项数不足时按 `all`
 * 补足——与后端「没写就是每周」的缺省一致。所以配了 `all,odd`、`lessonsPerWeek=2` 的课，
 * 单周 2 节、双周 1 节，本周排满的门槛要跟着变，不能一律按 2 节卡。
 *
 * 周号或节奏拿不到时退回 `lessonsPerWeek` 上限：此刻判不出「满没满」，
 * 宁可让卡片继续留在待排栏，也不要把还有节次要排的课藏起来（业主最忌讳「课不见了」）。
 */
function weekSlotsOf(o: OfferingBrief | undefined, weekNo: number): number | undefined {
  const lpw = Math.round(Number(o?.lessonsPerWeek ?? 0));
  if (!Number.isFinite(lpw) || lpw <= 0) return undefined;
  const raw = String(o?.weekPatterns ?? '').trim();
  if (!raw || !weekNo) return lpw;
  const pats = raw.split(',').map(s => s.trim().toLowerCase());
  const odd = weekNo % 2 === 1;
  let n = 0;
  for (let i = 0; i < lpw; i++) {
    const p = pats[i] || 'all';
    if (p === 'all' || (p === 'odd' && odd) || (p === 'even' && !odd)) n += 1;
  }
  return n;
}

/**
 * 一个教学班面向的班级（开课明细 `targetClasses`，滤掉「无班级」占位值）。
 * ★ 2026-12-01：课程行级别的 `targetClasses` **后端列表接口并不下发**（实测 20/20 门课都是
 *   undefined），唯一可靠来源是开课明细。池子卡片、自动排课排序都必须走这里，
 *   否则合班课会被当成「无班级」课，排序掉到最后（见 arrangePressure）。
 */
function offeringClassNames(off?: OfferingBrief | null): string[] {
  return (off?.targetClasses ?? [])
    .map(x => String(x ?? '').trim())
    .filter(x => x && !isNoClazzName(x));
}

/**
 * 待排池**全集**：不叠外层筛选、也不再按三重认证过滤（2026-11-11 放开，见 buildPoolEntries 末尾）。
 * 抽成独立函数（2026-11-03）是为了能算出「被外层筛选排除了多少条」——
 * 不抽出来的话，弹窗只能显示剩下几条，用户看不出还有多少课被筛选挡住了。
 * 只依赖响应式数据、无副作用，被两个 computed 各调用一次（数据量 ~20 门课，不必优化）。
 */
function buildPoolEntries(): PoolEntry[] {
  const scope = filters.termId || currentTermId.value;
  // termId 为 NULL 的课次（演示数据课程未关联学期）按「在范围内」处理，否则选中学期后池子误判全未排
  const inScope = scope
    ? allCells.value.filter(
        c => c.termId === undefined || c.termId === null || String(c.termId) === String(scope)
      )
    : allCells.value;
  const used = new Set(inScope.map(c => String(c.courseId)));
  /** courseId -> 本周活跃课次（2026-11-23：排满的课要在池里留下，靠它写「本周已排 N 节」；
   *  拆成教学班卡片后还要按 offering 再分一遍，所以留的是明细不是计数） */
  const placedByCourse = new Map<string, ScheduleCell[]>();
  for (const c of inScope) {
    const k = String(c.courseId);
    const arr = placedByCourse.get(k);
    if (arr) arr.push(c);
    else placedByCourse.set(k, [c]);
  }
  // courseId -> 本周放回的课次列表
  const returned = new Map<string, ScheduleCell[]>();
  for (const r of returnedCells.value) {
    const rk = String(r.courseId);
    const list = returned.get(rk);
    if (list) list.push(r);
    else returned.set(rk, [r]);
  }
  const out: PoolEntry[] = [];
  // 配置体检结果按 courseId 缓存：一门课多张放回签时不必重复算（判定还依赖异步拉来的开课明细）
  const cfgByCourse = new Map<string, CfgVerdict>();
  const verdict = (c: PoolCourse) => {
    const k = String(c.courseId);
    let v = cfgByCourse.get(k);
    if (!v) {
      v = cfgVerdictOf(c);
      cfgByCourse.set(k, v);
    }
    return v;
  };
  for (const c of poolCourses.value) {
    const rows = returned.get(String(c.courseId)) ?? [];
    // 该课的开课明细（异步补拉的）：>1 条 = 多个教学班，池子要拆成多张卡（2026-11-23 业主口径）
    const offs = offeringByCourse.value[String(c.courseId)];
    const multiOffs = Array.isArray(offs) && offs.length > 1;
    const cells = placedByCourse.get(String(c.courseId)) ?? [];

    if (multiOffs) {
      // ★ 2026-11-23 业主口径：教师或班级不一样的，池子里就该是多张卡，只是显示的信息不同。
      //   一门课几条开课记录就是几个教学班。这里**以教学班为单位**出卡：每个教学班要么出一张
      //   属于它的放回签（拖回去排的就是那一节），要么出一张普通卡。
      //   ★ 不能「有签就只出签」——首版就是这么写的，结果另一条没有签的配置整张漏掉，
      //     池子里只剩 1 张卡、还标着「教学班 2/2」。
      const offList = offs as OfferingBrief[];
      // 已兑现的槽位：放回后又在同一「周+星期+节次」排回来了（键带周维度，2026-11-17）
      const liveSlots = new Set(cells.map(x => `${x.weekNo ?? ''}-${x.weekday}-${x.periodNo}`));
      /** 已被别的教学班用掉的槽位（同一槽位只出一张卡） */
      const usedSignSlots = new Set<string>();
      offList.forEach((o, i) => {
        const v = cfgVerdictOfOne(c, o);
        const seat = cells.filter(x => cellBelongsToOffering(x, o)).length;
        const clazzes = offeringClassNames(o);
        const base = {
          ...c,
          offeringId: String(o.offeringId),
          offeringIdx: i + 1,
          offeringTotal: offList.length,
          // 教师/班级/人数一律换成这条配置自己的，不再用课程行的聚合值
          teacherId: o.teacherId ? String(o.teacherId) : undefined,
          teacherName: (o.teacherName ?? '').trim() || undefined,
          targetClasses: clazzes,
          studentCount: Number(o.studentCount ?? 0),
          // ★ 只能按本教学班自己的课次判（seat）：拆卡后再用「整门课有课次」兜底，
          //   会让没排过的那个班也挂上「已在课表」，看起来像两个班都排好了。
          inSchedule: seat > 0,
          weekPlaced: seat,
          // 本周应排几节（单双周口径）：与 weekPlaced 比出「是否已排满」，排满的移出待排栏
          weekTarget: weekSlotsOf(o, browsedWeekNo.value),
          // 整学期进度（2026-11-27）：总课时与已排节数，用来判「这门课是不是已经上完」
          totalLessons: Number(o.totalLessons ?? 0) || undefined,
          scheduleCount: Number(o.scheduleCount ?? 0),
          cfg: v.cfg,
          cfgGaps: v.gaps,
          missingRhythm: v.missingRhythm
        };
        // 这个教学班自己的放回签：未兑现、且槽位没被别的教学班占
        // ★ 2026-11-30：先收全部未兑现签（`ownAll`）再取最新一条当入口——角标要写「×N 节」，
        //   否则整学期放回后每个教学班只显示 1 节。
        const ownAll = rows
          .filter(r => cellBelongsToOffering(r, o))
          .sort((a, b) => Number(b.scheduleId) - Number(a.scheduleId))
          .filter(r => {
            const k = `${r.weekNo ?? ''}-${r.weekday}-${r.periodNo}`;
            return !liveSlots.has(k) && !usedSignSlots.has(k);
          });
        const own = ownAll[0];
        if (own) {
          usedSignSlots.add(`${own.weekNo ?? ''}-${own.weekday}-${own.periodNo}`);
          out.push({
            ...base,
            key: `lesson-${own.scheduleId}`,
            signCount: Math.min(ownAll.length, Math.max(1, base.weekTarget ?? ownAll.length)),
            fromWeekday: own.weekday,
            fromPeriodNo: own.periodNo,
            fromWeekNo: own.weekNo
          });
        } else {
          out.push({ ...base, key: `course-${c.courseId}-off-${o.offeringId}` });
        }
      });
      continue;
    }

    if (rows.length) {
      // ① 已兑现的签不再显示（2026-11-16 业主「×2 节只能有一节」的一半成因）：
      //    放回后又在同一「周+星期+节次」排回了新课次 ⇒ 这张签已经被兑现，再挂着只会让人
      //    以为主课有重复。差集键带周维度（2026-11-17）：同一门课每周复用同一「星期+节次」，
      //    只按星期+节次判会把「放回了第 5 周那一节」误判成已兑现（别的周还占着同槽），
      //    签不显示、那一节就永远拖不回课表。旧后端无 weekNo 时退化为按星期+节次（原口径）。
      const liveSlots = new Set(
        inScope
          .filter(x => String(x.courseId) === String(c.courseId))
          .map(x => `${x.weekNo ?? ''}-${x.weekday}-${x.periodNo}`)
      );
      // ② 同一「周+星期+节次」只出一张签（去重软删残影）；但**不再截断成一条**
      //    （2026-11-30 修：整学期批量放回后一门课留十几张签，原来只留最新一条 ⇒
      //     728 节全放回，池子只显示 32 节，业主以为放回把课弄丢了）。
      //    卡片仍是一个教学班一张（groupChips 聚合），角标按 `signCount` 写「×N 节」。
      const kept: ScheduleCell[] = [];
      const seenSlots = new Set<string>();
      for (const r of [...rows].sort((a, b) => Number(b.scheduleId) - Number(a.scheduleId))) {
        if (liveSlots.has(`${r.weekNo ?? ''}-${r.weekday}-${r.periodNo}`)) continue;
        const k = `${r.weekNo ?? ''}-${r.weekday}-${r.periodNo}`;
        if (seenSlots.has(k)) continue;
        seenSlots.add(k);
        kept.push(r);
      }
      // 拖拽/点击入口取最新一条（key 与「原 周X 第N节」都按它显示），其余节数只做角标
      for (const r of kept.slice(0, 1)) {
        // 单教学班的课：放回签只代表「这一节要重排」，没有班可归属，按课程级判定即可
        //（多教学班的放回签在上面的 multiOffs 分支里已经各自归位）
        const v = verdict(c);
        // 放回签同样要带班级（2026-12-01）：清空/批量放回后池子里全是签，这一支才是自动排课
        // 的常走路径。原课次只记首个班，完整名单仍取开课明细。
        const signClasses = offeringClassNames(offs?.[0]);
        out.push({
          ...c,
          key: `lesson-${r.scheduleId}`,
          targetClasses: signClasses.length
            ? signClasses
            : Array.isArray(c.targetClasses) ? c.targetClasses : undefined,
          inSchedule: used.has(String(r.courseId)),
          signCount: Math.min(
            kept.length,
            Math.max(1, weekSlotsOf(offs?.[0], browsedWeekNo.value) ?? kept.length)
          ),
          // 整学期进度（2026-11-27 修）：放回签原来不带这两个字段，`isCourseDone` 永远判 false，
          // 于是一旦某门课留过一条软删残影签、而它整学期课时又已经排完，这张签就会**永久挂在待排栏**
          // （实测 3 门选修：16/16 已排，却仍显示「本周还没排满」，点排到本周后端幂等跳过、纹丝不动）。
          totalLessons: Number(offs?.[0]?.totalLessons ?? 0) || undefined,
          scheduleCount: Number(offs?.[0]?.scheduleCount ?? 0),
          cfg: v.cfg,
          cfgGaps: v.gaps,
          missingRhythm: v.missingRhythm,
          // 2026-11-05：带上原课次时间坐标，供池子卡片区分「同一门课的哪一节」
          fromWeekday: r.weekday,
          fromPeriodNo: r.periodNo,
          fromWeekNo: r.weekNo
        });
      }
    } else {
      // ★ 2026-11-23 修：原先这里是 `else if (!used.has(courseId))`——本周课表上已有课次的课
      //   **整条不进池**，于是「1~16 周每周都有课」的课在任何一周都看不到，像课程丢了。
      //   还能在池里看到的课，靠的其实是历史上「放回」留下的软删残影签（有签才走上面的分支），
      //   所以出现了「别的课都在、就这门没有」的错觉。
      // ★ 2026-11-26：这里仍然**全量出卡**（含本周已排满的），是否展示交给 `isWeekFilled`
      //   在 poolColumns 里判——池子全集还要供自动排课/筛选计数用，不能在这里就丢数据；
      //   左栏只保留还没排满的，排满的由池子头报数。
      const seat = cells.length;
      const v = verdict(c);
      // ★ 2026-12-01：单教学班的课必须带上**本教学班**的班级。课程行的 targetClasses 后端
      //   列表接口不下发（实测全为 undefined），不补这一层的话合班选修在池子里是「无班级」，
      //   自动排课排序把它当最松的课排到最后 ⇒ 前面 12 周已被必修铺满，五个班再也凑不齐同一格
      //   （业主 12-01 反馈的「一堆课排不进去」，实测只排进 668/752）。
      const ownClasses = offeringClassNames(offs?.[0]);
      out.push({
        ...c,
        key: `course-${c.courseId}`,
        targetClasses: ownClasses.length
          ? ownClasses
          : Array.isArray(c.targetClasses) ? c.targetClasses : undefined,
        inSchedule: seat > 0 || used.has(String(c.courseId)),
        weekPlaced: seat,
        // 单教学班的课：节奏取它唯一那条配置（明细没拉到 ⇒ undefined，卡片继续留在待排栏）
        weekTarget: weekSlotsOf(offs?.[0], browsedWeekNo.value),
        // 整学期进度（2026-11-27）：明细没拉到就不判「已上完」，宁多列不藏课
        totalLessons: Number(offs?.[0]?.totalLessons ?? 0) || undefined,
        scheduleCount: Number(offs?.[0]?.scheduleCount ?? 0),
        cfg: v.cfg,
        cfgGaps: v.gaps,
        missingRhythm: v.missingRhythm
      });
    }
  }
  // 2026-11-11 放开认证门槛（录音 A3）：未认证课程**照常进待排池**。
  // 原口径（2026-10-29）是「未过认证的课程连签都不出」——管理者既排不了课也看不见这门课，
  // 等于把教师个人材料（说课视频）变成了排课的前置条件，与录音「排课是排课」直接冲突。
  return out;
}

/**
 * 待排池 = 全集 ∩ 外层筛选（2026-11-03 业主需求：被筛选排除在外的课不参与自动排课）。
 *
 * ★ 筛选能落到哪一层，取决于**数据在哪个粒度上真的存在**：
 *   - 课程（courseId）✔ / 教师（teacherId）✔ / 专业（major）✔ —— 课程行上就有（`AdminCourseVo`）；
 *   - 班级（clazzName）◐ —— 两种来源（见 `declaredClazzesOf`）：
 *       放回签用原课次的 `clazzName`（真课次，最准）；
 *       整门没排过的课用课程行登记的 `targetClasses`（后端 5058079 起下发）；
 *     两边都没有的签**判断不了归属** ⇒ 保留并单独报数，不假装判过（业主 11-03 口径）；
 *   - 教室（classroomId）✘ —— 不参与候选过滤，改成自动排课的**落点硬锁**（见 `autoLockRoomId`）。
 *     教室是排课结果不是课程属性，用它筛"要排哪些课"在语义上说不通。
 * ★ 学期（termId）走的是 `buildPoolEntries` 里的 scope 口径（判定哪些课次算「已排」），不在这里重复过滤。
 */
const poolEntries = computed<PoolEntry[]>(() => {
  const all = buildPoolEntries();
  const { courseId, teacherId, major, clazzName, courseNature } = filters;
  if (!courseId && !teacherId && !major && !clazzName && !courseNature) return all;
  return all.filter(c => {
    if (courseId && String(c.courseId) !== courseId) return false;
    if (teacherId && String(c.teacherId) !== teacherId) return false;
    // 课程性质（2026-11-26）：池条目自带 courseType，直接判，不用像课表那样反查 courseById
    if (courseNature && (isElectiveCourse(c.courseType) ? 'elective' : 'required') !== courseNature) return false;
    // 专业为空的课程在「按专业筛」时按排除处理：宁可少排，不把不明归属的课塞进某个专业批次
    if (major && String(c.major ?? '') !== major) return false;
    // 班级：只有**明确登记了别的班**才排除；一条都没登记（未知）的留给 poolClazzUnknown 报数
    if (clazzName) {
      const declared = declaredClazzesOf(c);
      if (declared && !declared.includes(clazzName)) return false;
    }
    return true;
  });
});

/** 被外层筛选排除的签数（弹窗里必须显示，否则用户以为池子本来就这么多） */
const poolFilterExcluded = computed(() => {
  const all = buildPoolEntries().length;
  return all > poolEntries.value.length ? all - poolEntries.value.length : 0;
});

/**
 * 按班级筛时「没法判断归属」的签数（业主 11-03 口径：保留在候选里，但必须报出来）。
 * 成因有两类，对用户都是同一件事「这条课没登记班级」：
 *   ① 整门没排过的课，且课程行的 `targetClasses` 为空（数据缺失）；
 *   ② 本机运行包还没换到 5058079，字段根本不下发（能力探测失败的退化路径）。
 * 不报数就等于悄悄按"它属于该班"处理了，用户会以为筛选是干净的。
 */
const poolClazzUnknown = computed(() => {
  if (!filters.clazzName) return 0;
  return poolEntries.value.filter(c => !declaredClazzesOf(c)).length;
});

/**
 * 按班级筛时**确实不属于**所选班级、被真筛掉的签数（只按班级这一维统计，与 `poolFilterExcluded` 不混）。
 * ★ 与 `poolClazzUnknown` 分开报数的原因（审查线 11-03 派单 §4.4）：
 *   一个是「课程没登记班级」（数据缺失，课上没录），一个是「登记了、但确实不是这个班」（筛对了被排除）。
 *   混成一个数，用户无法判断到底是该去补数据，还是筛选真的在生效。
 */
const poolClazzMismatch = computed(() => {
  const clz = filters.clazzName;
  if (!clz) return 0;
  return buildPoolEntries().filter(c => {
    const declared = declaredClazzesOf(c);
    return !!declared && !declared.includes(clz);
  }).length;
});

/**
 * 只有「班级」一个维度在筛候选课（课程/教师/专业都空）。
 * 用途：避免同一屏把同一个数字报两遍——「筛选」行报总排除数、「班级」行又报"登记别的班级已排除 N 条"，
 * 两条数字相同而说法不同，用户会以为是两批课。只筛班级时，数字交给「班级」行解释。
 */
const onlyClazzFiltering = computed(() =>
  !!filters.clazzName && !filters.courseId && !filters.teacherId && !filters.major
);

/* ---------- 待排池两栏：待排课程 / 未配置课程 ----------
 * 为什么分两栏：以前 20 多条签混在一行里，管理员看不出「哪些课排不进去是因为没配节奏」，
 * 每次自动排课都要先在弹窗里读一遍「N 条未配置」才知道；把配置状态搬到池子外面，
 * 一眼就能看出缺什么、该先去补哪门课的排课设置。
 * 分工（别混）：
 *   · 待排栏（原「已配置课程」，2026-11-26 业主改名）= 全部开课记录都配完、**且本周还没排满**的课，
 *     也是自动排课的唯一候选来源。已排满的不列卡片，只在池子头 + 栏脚报数；
 *   · 未配置栏 = 没配 / 只配了一部分 / 还没有开课记录的课——只能手动排课。
 *     ★ 业主 11-16 明确：「只有全部配置完成才进已配置」。partial 以前挂在已配置栏里
 *       靠「部分未配」角标提示，看起来像已配置却排不全，语义更乱，现一律归未配置。
 * 栏内筛选与搜索是**各栏独立**的（管理员常在未配置栏里找某门课去补配置，
 * 待排栏的筛选不该影响它）；外层工具栏的筛选则两栏同时生效，这一层不重复做。
 */
/** 是否算「已配置课程」：配齐了（ready），或旧包拿不到字段时的兜底（unknown） */
function isCfgReady(cfg: PoolEntry['cfg'] | undefined) {
  return cfg === 'ready' || cfg === 'unknown';
}

/**
 * 本周这个教学班是否已经排满（2026-11-26 业主口径）。
 *
 * 业主原话：「排过的课为什么还在已配置课程里面」。池子是按周看的待排来源，
 * 本周该上的节数已经排进课表后，它就不再是「待排」，留在栏里只会让人以为还要再拖一次。
 *
 * 三条边界：
 *   · 未配置的课不按进度剔除——右栏本职是提醒去补教师/节奏/班级，与排没排无关；
 *   · `weekTarget` 判不出来（旧包、学期没配起点）⇒ 保留，宁多列不藏课；
 *   · `weekTarget === 0`（本校单双周里本周不上课）⇒ 同样算「没有待排」，一并移出。
 *     它本来就排不了，留在栏里只能拖出「教师/教室冲突」的报错。
 */

/**
 * 这个教学班整学期的课时是否已经排满（2026-11-27）。
 *
 * `scheduleCount` 是后端按 offering 数出来的已排课次数，`totalLessons` 是配置的总课时；
 * 两者齐备且已排 ≥ 总课时 ⇒ 本学期这门课已经上完，后续周次本来就没有课。
 * 拿不到其一（旧包不给 scheduleCount / 没配总课时）一律判 false —— 宁可多列，不藏课。
 */
function isCourseDone(e: PoolEntry) {
  const total = Number(e.totalLessons ?? 0);
  const done = Number(e.scheduleCount ?? 0);
  return total > 0 && done >= total;
}

function isWeekFilled(e: PoolEntry) {
  if (!isCfgReady(e.cfg)) return false;
  // 整学期课时已经排满 ⇒ 这门课本学期上完了，本周本来就没课，不该再算「待排」（2026-11-27）。
  // 判据优先于周内节数：总课时 24 节 × 每周 2 节 = 12 周上完，第 13 周起 weekTarget 仍是 2、
  // weekPlaced 是 0，只看这两个数会永远判「没排满」，课就永远赖在待排栏里。
  if (isCourseDone(e)) return true;
  if (e.weekTarget === undefined) return false;
  return (e.weekPlaced ?? 0) >= e.weekTarget;
}
const poolConfigured = computed(() => poolEntries.value.filter(e => isCfgReady(e.cfg)));
const poolUnconfigured = computed(() => poolEntries.value.filter(e => !isCfgReady(e.cfg)));

/**
 * 池子里的「一张卡」= 一个**教学班**（2026-11-16 业主要求同名课不要裂成多张；
 * 2026-11-23 追加：教师或班级不一样时**必须**裂开，只是每组信息不同）。
 *
 * ★ 成因：池子条目的粒度是「1 节 = 1 签」，一门课整周 5 节被「放回」就会留下 5 张同名签。
 *   以前靠 `poolSubLabel` 写「原 周一 1-2 节」区分，但两列布局后卡片变窄，多张同名卡挤在一栏里
 *   看起来就是重复课程。所以按「课程 + 教学班」聚合：同一门课同一教学班只有一张卡，
 *   卡角标写「×N 节」，拖拽/点击仍按「排一节」执行，N=1 时角标不显示。
 *   `course_offering` 有多条时按 offeringId 分组 ⇒ 一个教学班一张卡，各显示自己的教师/班级。
 */
type PoolChip = PoolEntry & { count: number; sigKeys: string[] };

function groupChips(list: PoolEntry[]): PoolChip[] {
  const byCourse = new Map<string, PoolEntry[]>();
  for (const e of list) {
    // ★ 2026-11-23：分组键带上 offeringId —— 一门课多个教学班时，每个教学班各自一张卡；
    //   同一教学班的多张放回签仍合成一张卡（`count` = 签数，角标「×N 节」）。
    const k = `${e.courseId}|${e.offeringId ?? ''}`;
    const arr = byCourse.get(k);
    if (arr) arr.push(e);
    else byCourse.set(k, [e]);
  }
  const out: PoolChip[] = [];
  for (const [cid, arr] of byCourse) {
    // ★ key 保留第一张签的原 key（`lesson-*` / `course-*`）：sourceClazzOf / poolSubLabel /
    //   poolChipTitle 都靠前缀判「是不是放回签」，改成 `grp-*` 会把原节次与原班级一起丢掉。
    //   每门课至少一张签 ⇒ 原 key 天然唯一，可直接当 v-for 的 key。
    // ★ 2026-11-30：`count` 不再是「条目数」而是「待排节数」——`signCount` 是该教学班
    //   在池里的未兑现签数（整学期放回 = 十几节）。buildPoolEntries 已按教学班收敛成 1 条，
    //   所以这里是 1×N，不会重复计数。
    const signTotal = arr.reduce((n, a) => n + Math.max(1, Number(a.signCount ?? 1)), 0);
    out.push({ ...arr[0], count: signTotal, sigKeys: arr.map(a => a.key) });
  }
  return out;
}

/** 本周已排满、因此**不在**「待排课程」栏里的教学班（2026-11-26）。
 *  单独算出来是为了在池子头上报数——卡片被剔出栏后，管理员第一反应是「课丢了」，
 *  报一句「另有 N 个本周已排满」就能把疑虑答掉。 */
const poolWeekDone = computed(() => groupChips(poolConfigured.value.filter(e => isWeekFilled(e))));
const poolWeekDoneStats = computed(() => ({
  cards: poolWeekDone.value.length,
  slots: poolWeekDone.value.reduce((n, c) => n + c.count, 0)
}));
/**
 * 上面那批「已移出待排」里，有多少是**整学期课时已排完**（2026-11-27）。
 * 单独报数是因为两者性质不同：一个是「本周排满了、下周还要上」，一个是「这门课上完了」；
 * 混成一句「本周已排满」会让管理员以为下周还得回来排它。
 */
const poolCourseDoneCards = computed(
  () => groupChips(poolConfigured.value.filter(e => isCourseDone(e))).length
);

type PoolColKey = 'configured' | 'unconfigured';
/** 栏内筛选状态：关键字（课程名 / 教师名）+ 教师下拉 */
const poolColKeyword = reactive<Record<PoolColKey, string>>({ configured: '', unconfigured: '' });
const poolColTeacher = reactive<Record<PoolColKey, string>>({ configured: '', unconfigured: '' });

function matchPoolColumn(e: PoolEntry, col: PoolColKey) {
  const kw = poolColKeyword[col].trim().toLowerCase();
  if (kw) {
    const hay = `${e.courseName ?? ''} ${e.teacherName ?? ''}`.toLowerCase();
    if (!hay.includes(kw)) return false;
  }
  const tid = poolColTeacher[col];
  if (tid && String(e.teacherId ?? '') !== tid) return false;
  return true;
}

const poolColumns = computed(() => {
  const total = poolEntries.value.length;
  // ★ 2026-11-26 业主口径：左栏是「待排」，不是课程清单——本周已排满的教学班（含本周不上课的）
  //   不再列出，只在池子头上报数（见 poolWeekDoneStats），避免「课怎么没了」的误解。
  const cfgChips = groupChips(poolConfigured.value.filter(e => !isWeekFilled(e)));
  const unChips = groupChips(poolUnconfigured.value);
  return [
    {
      key: 'configured' as PoolColKey,
      title: '待排课程',
      hint: '本周还没排满的教学班，可自动排课或直接拖到课表',
      icon: 'check',
      blank: !total
        ? '本周课程已全部排入课表'
        : cfgChips.length
          ? '没有匹配的课程（清掉栏内搜索/筛选）'
          : poolWeekDoneStats.value.cards
            ? `本周 ${poolWeekDoneStats.value.cards} 个教学班都已排满或已结课，没有待排的课`
            : '没有可自动排的课——都在右栏，先去补教师 / 排课设置（必修课补班级）',
      // 徽标数 = 门（一张卡一门），不是节；节的条数在池子 head 上统一报
      count: cfgChips.length,
      entries: cfgChips.filter(e => matchPoolColumn(e, 'configured'))
    },
    {
      key: 'unconfigured' as PoolColKey,
      title: '未配置课程',
      hint: '可手动排课；配好教师·排课设置（必修课还要面向班级）后才可自动排课',
      icon: 'alert-triangle',
      blank: !total
        ? '本周课程已全部排入课表'
        : unChips.length
          ? '没有匹配的课程（清掉栏内搜索/筛选）'
          : '所有待排课程都已配齐（教师 / 排课设置，必修课还含面向班级）',
      count: unChips.length,
      entries: unChips.filter(e => matchPoolColumn(e, 'unconfigured'))
    }
  ];
});

/** 两栏合计的卡片数（= 门数）；节的条数另报，两者不混（2026-11-16 池子按课程聚合后） */
const poolChipCount = computed(() => poolColumns.value.reduce((n, col) => n + col.count, 0));

/** 正在「排到本周」的签 key（防连点；'' = 空闲） */
const placingKey = ref('');

/**
 * 「排到本周」（2026-11-16 业主）：不用挑具体格子，后端在本周内自动找空位
 * （避开教师/教室/班级冲突与偏好网格）。走 auto-arrange 的 weekFrom/weekCount 覆盖，
 * 与开课配置的周范围取交集——配置外的周后端会明确拒绝，不会把课排到窗口外。
 *
 * ★ 2026-11-23：卡片按教学班拆分后，带 `offeringId` 的卡只排自己这一条配置；
 *   否则（单配置的课）仍按整门课下发，行为与之前一致。
 */
async function placeInCurrentWeek(c: PoolChip) {
  if (placingKey.value) return;
  if (!canCreate.value) {
    ElMessage.warning('当前账号没有新建课次的权限（admin:schedules:create）');
    return;
  }
  const tid = filters.termId || currentTermId.value;
  const t = termInfoOf(tid);
  const anchor = termAnchorOf(t);
  if (!anchor) {
    ElMessage.warning('该学期没有配置开始日期，算不出「本周」是第几周——请先在基础数据补全学期起止');
    return;
  }
  const w = Math.floor((mondayOf(new Date()).getTime() - anchor.getTime()) / (7 * 86400000)) + 1;
  if (w < 1) {
    ElMessage.warning(`今天还在学期开始（${t?.startDate ?? '未知'}）之前，没有可排的「本周」`);
    return;
  }
  /** 卡片上带着哪个教学班（多人多班时提示里要写清是哪个班，否则两张同名卡分不出结果） */
  const who = teachingClassLabel(c);
  placingKey.value = c.key;
  try {
    const rows = await autoArrange({
      ...(c.offeringId ? { offeringId: c.offeringId } : { courseId: String(c.courseId) }),
      weekFrom: w,
      weekCount: 1,
      termId: tid || undefined
    });
    // ★ 2026-11-23：按整门课下发时后端会对每条 offering 各排一遍，返回多行；只读 rows[0] 会漏报
    const list = rows ?? [];
    const placed = list.reduce((n, r) => n + (r.arranged ?? 0), 0);
    const skipped = list.flatMap(r => r.skipped ?? []);
    const name = who ? `「${c.courseName}」${who}` : `「${c.courseName}」`;
    if (placed > 0) {
      const parts = list
        .filter(r => (r.arranged ?? 0) > 0)
        .map(r => `${r.courseName || c.courseName}：${r.arranged} 节`);
      ElMessage.success(`${name}已排入第 ${w} 周 ${placed} 节${list.length > 1 ? `（${parts.join('，')}）` : ''}`);
    } else if (skipped.some(s => /幂等跳过/.test(s.reason || ''))) {
      ElMessage.info(`${name}第 ${w} 周已排满，无需再排`);
    } else {
      ElMessage.warning(`${name}第 ${w} 周未排入：${skipped[0]?.reason ?? '偏好网格内教师与教室均无空闲'}`);
    }
    // 课次变了 ⇒ 池子里的课时进度（scheduleCount）也变了（2026-11-30）：
    // 只刷课表的话，这一排满的教学班仍会按旧计数挂在待排栏里
    await Promise.all([load(true), refreshOfferingProgress([c.courseId])]);
  } catch {
    /* request.ts 已弹后端原话 */
  } finally {
    placingKey.value = '';
  }
}

/**
 * 未配置课程按缺口归因（2026-11-16）。
 * ★ 业主看到「已配置只剩 2 门」第一反应必然是「其他的为什么不行」，所以在这里一句话报清
 *   右栏那 N 门各缺什么、补哪一项最快能让它们进自动排课。按「门」统计，与栏徽标同量纲。
 */
const poolGapSummary = computed(() => {
  const chips = groupChips(poolUnconfigured.value);
  if (!chips.length) return '';
  let noOffering = 0;
  let clazz = 0;
  let teacher = 0;
  let rhythm = 0;
  for (const c of chips) {
    if (!Number(c.offeringCount ?? 0)) {
      noOffering += 1;
      continue;
    }
    const g = c.cfgGaps ?? [];
    if (g.includes('clazz')) clazz += 1;
    if (g.includes('teacher')) teacher += 1;
    if (g.includes('rhythm')) rhythm += 1;
  }
  const parts: string[] = [];
  // 单位用「条」不用「门」：一门课多个教学班时，右栏里可能是同一门课的几条配置各缺一项
  if (clazz) parts.push(`缺班级（必修课）${clazz} 条`);
  if (teacher) parts.push(`缺教师 ${teacher} 条`);
  if (rhythm) parts.push(`缺排课设置 ${rhythm} 条`);
  if (noOffering) parts.push(`无开课记录 ${noOffering} 条`);
  // 各项会重叠（一门课可能同时缺班级与排课设置），不注明的话 16+13 > 19 会让人以为数错了
  const overlap = parts.length > 1 ? '（同一条可能同时缺多项）' : '';
  return `右栏 ${chips.length} 条未配置：${parts.join(' · ')}${overlap}——补齐后自动进「待排课程」`;
});

/** 两栏各多少张卡（池子 head 上一句话报清；拆教学班后一卡 = 一个教学班，与「共 N 个教学班」同一量纲） */
const poolCfgCounts = computed(() => ({
  // 与左栏同口径剔除本周排满的（2026-11-26），否则 head 上的数会比栏里多，看着像丢卡
  ready: groupChips(poolConfigured.value.filter(e => !isWeekFilled(e))).length,
  unready: groupChips(poolUnconfigured.value).length
}));

/** head 上的「N 节待排」：扣掉本周已排满的那些签（它们已经不在待排栏里了） */
/** 待排栏里的**节数**（2026-11-30 改口径）：按卡片角标累加 `signCount`。
 *  原来是「条目数 − 已排满数」，一个教学班一次带回十几节放回签时只会算成 1 节，
 *  头部就写「32 节」，而卡片上明明写着 ×6 节。 */
const poolPendingSlots = computed(() =>
  (poolColumns.value[0]?.entries ?? []).reduce((n, c) => n + c.count, 0)
);

/** 两栏里被栏内搜索/筛选挡掉的条数（head 上如实报，避免"课怎么少了"） */
const poolColumnFiltered = computed(() =>
  poolColumns.value.reduce((n, col) => n + (col.count - col.entries.length), 0)
);

/** 缺口短名（角标用）：尽量短，两列卡片里不能把课程名挤没 */
const CFG_GAP_SHORT: Record<CfgGap, string> = { rhythm: '排课设置', teacher: '教师', clazz: '班级' };
/** 缺口全称（悬停说明用） */
const CFG_GAP_FULL: Record<CfgGap, string> = { rhythm: '排课设置（总节次/每周节次/周范围）', teacher: '授课教师', clazz: '面向班级' };

/**
 * 未配置卡片的角标文案（2026-11-16）。
 * 业主口径：连教师 / 班级都没选的课不该进「已配置」，所以角标必须说清**缺哪一项**，
 * 否则管理员只看到「未配置」三个字，不知道该去课程详情改什么。
 */
function cfgGapLabel(e: PoolEntry): string {
  if (!Number(e.offeringCount ?? 0)) return '未建开课';
  const gaps = e.cfgGaps ?? [];
  if (!gaps.length) return '未配置';
  // 只缺节奏：沿用「未配 1/2」这种带分子分母的写法，管理员能立刻知道是几条开课记录没配
  if (gaps.length === 1 && gaps[0] === 'rhythm') {
    const un = Number(e.missingRhythm ?? e.offeringUnconfigured ?? 0);
    const total = Number(e.offeringCount ?? 0);
    return un >= total ? '缺排课设置' : `未配 ${un}/${total}`;
  }
  // 固定「班级 → 教师 → 排课设置」的书写顺序：业务属性在前、配置项在后，读起来更顺
  const ordered = (['clazz', 'teacher', 'rhythm'] as CfgGap[]).filter(g => gaps.includes(g));
  return `缺${ordered.map(g => CFG_GAP_SHORT[g]).join('·')}`;
}

/** 缺口短句（表单提示用）：缺排课设置、教师 */
function cfgGapSentence(gaps: CfgGap[] | undefined): string {
  if (!gaps?.length) return '配置不全';
  const ordered = (['clazz', 'teacher', 'rhythm'] as CfgGap[]).filter(g => gaps.includes(g));
  return '缺' + ordered.map(g => CFG_GAP_SHORT[g]).join('、');
}

/** 未配置原因的悬停说明：逐项列缺口 + 指路到具体页面 */
function cfgGapTip(e: PoolEntry): string {
  const total = Number(e.offeringCount ?? 0);
  if (!total) {
    return '未配置课程：还没有开课记录（谁教、面向哪个班都没登记）⇒ 自动排课无从下手；手动排课仍可直接建课次。补：课程管理 → 课程详情 → 开课记录，先建一条并选好授课教师与面向班级';
  }
  const gaps = e.cfgGaps ?? [];
  if (!gaps.length) return '未配置课程';
  const un = Number(e.missingRhythm ?? e.offeringUnconfigured ?? 0);
  const parts: string[] = [];
  if (gaps.includes('rhythm')) parts.push(`${CFG_GAP_FULL.rhythm}${un && un < total ? `（${total} 条开课记录里 ${un} 条没配）` : ''} 未配`);
  if (gaps.includes('teacher')) parts.push('授课教师未选');
  if (gaps.includes('clazz')) parts.push('面向班级未选');
  // 判定规则随课程性质不同（2026-11-16）：选修课免班级要求，说明里不能再说成「三项齐备」
  // 2026-11-26 补充：选修课不再开放学生自选，没选班级就没有名单 —— 免的是配置门槛，不是后果
  const rule = isElectiveCourse(e.courseType)
    ? '节奏、教师两项齐备（选修课不要求面向班级，但没班级就没有学生名单）'
    : '节奏、教师、班级三项齐备';
  return (
    `未配置课程：${parts.join('、')} ⇒ 自动排课不收录（${rule}才进「待排课程」）；` +
    '手动排课不受影响。补：课程管理 → 课程详情 → 课程配置 → 该条记录的「编辑教学班」（教师 / 班级 / 节奏都在里面）'
  );
}

/** 课程池的签标题：把「能不能自动排课」写进悬停说明，不让人靠颜色猜 */
function poolChipTitle(e: PoolEntry) {
  if (!canCreate.value) return '只读：当前账号无新建课次权限';
  const base = e.key.startsWith('lesson-') ? '拖动排回这 1 节' : '拖动新建 1 节课次';
  const cnt = (e as PoolChip).count ?? 0;
  const countTip = cnt > 1 ? `；该课共 ${cnt} 节待排，拖一次排回一节` : '';
  const placedTip = e.weekPlaced ? `；本周课表已有 ${e.weekPlaced} 节` : '';
  const cfgTip = isCfgReady(e.cfg) ? '' : `；${cfgGapTip(e)}`;
  // 多教学班：说清这张卡是哪个班（两张同名卡只看课程名分不清）
  const classTip = multiOffering(e) ? `；教学班 ${e.offeringIdx}/${e.offeringTotal ?? e.offeringCount}${teachingClassLabel(e)}` : '';
  return `${base}${countTip}${placedTip}，或点击打开新增表单：${e.courseName}${classTip}${cfgTip}`;
}

/* ---------- 待排课程展开浮层（非模态可拖动；内含搜索与教师筛选） ---------- */
const poolPanelVisible = ref(false);
const panelKeyword = ref('');
const panelTeacherId = ref('');
/** 面板课程列表 = 当前待排池 + 面板内筛选（关键字匹配课程名；教师下拉筛选）；同样按课程聚合，避免同名多卡 */
const panelEntries = computed(() =>
  groupChips(
    poolEntries.value.filter(c => {
      if (panelKeyword.value && !(c.courseName ?? '').toLowerCase().includes(panelKeyword.value.trim().toLowerCase())) return false;
      if (panelTeacherId.value && String(c.teacherId ?? '') !== panelTeacherId.value) return false;
      return true;
    })
  )
);
async function openPoolPanel() {
  panelKeyword.value = '';
  panelTeacherId.value = '';
  poolPanelVisible.value = true;
  // 待排池/教师/班级强制刷新：别处刚新增的课程、教师、班级立即可见（loadPickers 内部有缓存判定，清空才重拉）
  courseList.value = [];
  poolCourses.value = [];
  // 开课记录缓存一并失效：别处可能刚改过某门课的授课教师，只清课程池会读到旧教师
  offeringByCourse.value = {};
  teacherList.value = [];
  clazzNameList.value = [];
  clazzMajorMap.value = {};
  majorNames.value = [];
  await loadPickers();
}

const draggingCourse = ref<CourseBrief | PoolEntry | null>(null);
/** 正在拖动的**已有课次**（表内移动 C-19 / 互换 C-20） */
const draggingCell = ref<ScheduleCell | null>(null);
const dragOverKey = ref('');
/** 写请求进行中（移动/互换）——**只覆盖写请求本身**，回读不算，否则"保存中"窗口会翻倍 */
const busy = ref(false);

/* ---------- 多课格子的展开/折叠 ----------
 * 并入后一个节次格里有多节课。默认**压缩叠加**：全部课程都显示，
 * 但像一叠牌一样压在一起（只露每张的课程名行）+ 底部显眼的「同段共 N 节 · 点击展开」条；
 * 点击（卡片或条）完全展开平铺，再点收起。
 * key = weekday-periodNo；数据刷新后残留的 key 无副作用（压缩态只在 >1 节时生效）。 */
const expandedCells = ref(new Set<string>());
const cellKey = (weekday: number, periodNo: number) => `${weekday}-${periodNo}`;
function isCellExpanded(weekday: number, periodNo: number) {
  return expandedCells.value.has(cellKey(weekday, periodNo));
}
function toggleCellExpand(weekday: number, periodNo: number) {
  const k = cellKey(weekday, periodNo);
  const next = new Set(expandedCells.value);
  if (next.has(k)) next.delete(k);
  else next.add(k);
  expandedCells.value = next;
}
/** 该格当前是否处于压缩叠加态 */
function isCollapsedCell(weekday: number, periodNo: number, count: number) {
  return count > 1 && !isCellExpanded(weekday, periodNo);
}
/** 折叠叠牌几何：浅灰格 td.cell 97px（border-box）− 上下 padding 5×2 = 内容区 87px。
 * 顶卡最多 84px（n≤2 时全高不压缩，即「之前的样子」）；节数多时顶卡按 87 − 3×(n−1) 压矮，
 * 压到 48px 下限为止，保证整叠永远不出格子。 */
const CELL_CONTENT_H = 87;
const CARD_MAX_H = 84;
const REVEAL_PX = 3;
function deckGeom(n: number) {
  const cardH = Math.max(48, Math.min(CARD_MAX_H, CELL_CONTENT_H - (n - 1) * REVEAL_PX));
  return { cardH, deckH: cardH + (n - 1) * REVEAL_PX };
}
/** 压缩态点击卡片＝展开该格；展开态点击卡片＝打开详情 */
function onCardClick(s: ScheduleCell, weekday: number, periodNo: number, count: number) {
  hideCardTip();
  if (isCollapsedCell(weekday, periodNo, count)) toggleCellExpand(weekday, periodNo);
  else openDetail(s);
}
/** 并入/新建落到某格成功后自动展开，让"多节并存"立刻可见 */
function expandCell(weekday: number, periodNo: number) {
  if (!expandedCells.value.has(cellKey(weekday, periodNo))) {
    expandedCells.value = new Set(expandedCells.value).add(cellKey(weekday, periodNo));
  }
}

/* ---------- 课表网格键盘可达（2026-10-22 落地第一档）----------
 * roving tabindex：整张网格在 Tab 序列里只占一个停靠点（当前锚点格里的那张卡，
 * 空格子则是空格本身），进网之后用方向键在格子间走，Enter/Space 激活。
 * 这样 Tab 键不会被几百张卡片淹没，键盘路径和鼠标路径指向同一批动作。
 * 第二档（键盘完成"移动/互换"这类拖拽语义）改动量约 150 行，另批做。 */
const gridFocus = reactive<{ wd: number; pn: number; sid: string | number | null }>({
  wd: WEEKDAYS[0].v,
  pn: PERIODS[0].seq,
  sid: null
});
function cellListAt(weekday: number, periodSeq: number): ScheduleCell[] {
  return cellMap.value[keyOf(weekday, periodSeq)] ?? [];
}
/** 锚点格里的停靠课次：该课次已被撤回/删除时退化成本格第一节，空格子退化为 null */
const tabStopSid = computed<string | number | null>(() => {
  const list = cellListAt(gridFocus.wd, gridFocus.pn);
  if (!list.length) return null;
  return list.some(s => String(s.scheduleId) === String(gridFocus.sid)) ? gridFocus.sid : list[0].scheduleId;
});
/** 卡片是否为本轮 Tab 停靠点（true → tabindex=0，其余 -1） */
function isTabStop(weekday: number, periodSeq: number, sid: string | number | null): boolean {
  if (weekday !== gridFocus.wd || periodSeq !== gridFocus.pn) return false;
  // 空格的停靠点用 null 表示；null 与任何 id 都不相等，故先同判 null 再比字符串
  if (sid === null || tabStopSid.value === null) return sid === tabStopSid.value;
  return String(sid) === String(tabStopSid.value);
}
function cardTabindex(weekday: number, periodSeq: number, sid: string | number): string {
  return isTabStop(weekday, periodSeq, sid) ? '0' : '-1';
}
function emptyTabindex(weekday: number, periodSeq: number): string {
  return isTabStop(weekday, periodSeq, null) ? '0' : '-1';
}
/** 卡片拿到焦点时把锚点挪过来（鼠标点选后再按 Tab 会回到刚操作的那格） */
function onCardFocus(s: ScheduleCell, weekday: number, periodSeq: number, e: FocusEvent) {
  gridFocus.wd = weekday;
  gridFocus.pn = periodSeq;
  gridFocus.sid = s.scheduleId;
  showCardTip(e.target as HTMLElement | undefined, s, weekday, periodSeq);
}
/** 空格子拿到焦点时也把锚点挪过来：弹窗关闭时浏览器会把焦点还给「打开弹窗前那个元素」，
 * 走不到 onCardFocus，停靠点就会留在原处（Tab 出去再回来落回别的格子） */
function onEmptyFocus(weekday: number, periodSeq: number) {
  gridFocus.wd = weekday;
  gridFocus.pn = periodSeq;
  gridFocus.sid = null;
}
async function focusGridCell(weekday: number, periodSeq: number) {
  const list = cellListAt(weekday, periodSeq);
  gridFocus.wd = weekday;
  gridFocus.pn = periodSeq;
  gridFocus.sid = list.length ? list[0].scheduleId : null;
  await nextTick();
  const td = document.querySelector(`.sched td.cell[data-wd="${weekday}"][data-pn="${periodSeq}"]`);
  const target = (list.length
    ? td?.querySelector(`.cblock[data-sid="${gridFocus.sid}"]`)
    : td?.querySelector('.c-empty')) as HTMLElement | null;
  target?.focus();
}
const GRID_ARROW_STEPS: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1]
};
function onGridKey(e: KeyboardEvent, weekday: number, periodSeq: number, s: ScheduleCell | null) {
  const count = cellListAt(weekday, periodSeq).length;
  if (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar') {
    e.preventDefault();
    if (s) onCardClick(s, weekday, periodSeq, count);
    else openCreate(weekday, periodSeq);
    return;
  }
  if (e.key === 'Home' || e.key === 'End') {
    e.preventDefault();
    const d = e.key === 'Home' ? WEEKDAYS[0] : WEEKDAYS[WEEKDAYS.length - 1];
    void focusGridCell(d.v, periodSeq);
    return;
  }
  const step = GRID_ARROW_STEPS[e.key];
  if (!step) return;
  e.preventDefault();
  const wi = WEEKDAYS.findIndex(x => x.v === weekday);
  const pi = PERIODS.findIndex(x => x.seq === periodSeq);
  if (wi < 0 || pi < 0) return;
  const nw = WEEKDAYS[Math.min(Math.max(wi + step[0], 0), WEEKDAYS.length - 1)].v;
  const np = PERIODS[Math.min(Math.max(pi + step[1], 0), PERIODS.length - 1)].seq;
  void focusGridCell(nw, np);
}

/** 本周 weekday 对应的日期（1=周一） */
function dateOf(weekday: number) {
  const d = new Date(weekStart.value);
  d.setDate(d.getDate() + (weekday - 1));
  return fmt(d);
}

/* ---------- 调整课次 · 每周节数核对（2026-10-20，只读提示，补齐靠手动拖）----------
 * 单个课次没有"每周几节"属性（schedule 一行 = 一个日期），所以这里反过来做：
 * 拉该课程未来 25 周的真实课次，按周计数并压缩成区间（如「第1~16周 2节；第17~18周 1节」），
 * 让"哪些周缺节"一眼可见；补齐方式 = 把待排池签拖到缺节那周的空格。 */
const weeklyCheck = ref<{ loading: boolean; text: string; uneven: boolean } | null>(null);

/** 分批翻页拉全量课次（2026-12-10）。
 *  整学期现网已 1164 条，而两处「整学期/25 周」查询固定 pageSize=500 ⇒ 静默截断：
 *  「每周节数核对」少算、拖动时的「其他周同槽」漏周。这里按 total 收敛翻页（与放回待排弹窗同口径）。 */
async function fetchAllSchedules(query: ScheduleQuery): Promise<ScheduleCell[]> {
  const PAGE = 500;
  const out: ScheduleCell[] = [];
  for (let p = 1; p <= 40; p++) {
    const res = await listSchedules({ ...query, page: p, pageSize: PAGE });
    const chunk = (res?.list ?? []) as ScheduleCell[];
    out.push(...chunk);
    const total = Number(res?.total ?? 0);
    if (chunk.length < PAGE) break;
    if (total && p * PAGE >= total) break;
  }
  return out;
}

async function loadWeeklyCheck(courseId: string | number) {
  weeklyCheck.value = { loading: true, text: '', uneven: false };
  try {
    // 统计窗口 = 重复排课同款锚定：当前显示周为第 1 周，向后 25 周
    const end = new Date(weekStart.value);
    end.setDate(end.getDate() + 25 * 7 - 1);
    const raw = await fetchAllSchedules({
      startDate: fmt(weekStart.value),
      endDate: fmt(end),
      includeDeleted: true
    } as ScheduleQuery);
    if (!weeklyCheck.value?.loading) return; // 弹窗已关或换了课次，丢弃过期结果
    // ★ 适配层：契约 ScheduleCell 无 classTime，但后端实际返回该字段（实测确认）——
    //   页内扩展类型读取，不动 types.ts；字段缺失时降级为"无法按周统计"。
    type RowWithDate = ScheduleCell & { classTime?: string };
    const rows = (raw as RowWithDate[]).filter(c => String(c.courseId) === String(courseId) && !c.deleted);
    const byWeek = new Map<number, number>();
    let sawDate = false;
    for (const c of rows) {
      const d = new Date(String(c.classTime ?? '').slice(0, 10).replace(/-/g, '/'));
      if (Number.isNaN(d.getTime())) continue;
      sawDate = true;
      const w = Math.floor((d.getTime() - weekStart.value.getTime()) / (7 * 86400000)) + 1;
      if (w >= 1 && w <= 25) byWeek.set(w, (byWeek.get(w) ?? 0) + 1);
    }
    if (!sawDate) {
      weeklyCheck.value = { loading: false, text: '接口未返回课次日期，无法按周统计（可翻周肉眼核对）', uneven: false };
      return;
    }
    if (!byWeek.size) {
      weeklyCheck.value = { loading: false, text: '未来 25 周内没有该课程的课次', uneven: false };
      return;
    }
    const maxWeek = Math.max(...byWeek.keys());
    const runs: Array<{ from: number; to: number; n: number }> = [];
    for (let w = 1; w <= maxWeek; w++) {
      const n = byWeek.get(w) ?? 0;
      const last = runs[runs.length - 1];
      if (last && last.n === n) last.to = w;
      else runs.push({ from: w, to: w, n });
    }
    weeklyCheck.value = {
      loading: false,
      text: runs.map(r => (r.from === r.to ? `第${r.from}周 ${r.n} 节` : `第${r.from}~${r.to}周 ${r.n} 节`)).join('；'),
      uneven: runs.length > 1
    };
  } catch {
    if (weeklyCheck.value?.loading) weeklyCheck.value = { loading: false, text: '统计失败（接口异常），可稍后重开弹窗重试', uneven: false };
  }
}

/* ---------- 2026-10-20 UI 惯例对标（Google Calendar / WebUntis / UniTime）----------
 * ① 今天列高亮 ② 课程卡一门课一色 ③ hover 同课程联动 + 完整信息 tooltip ④ 本周摘要条 */

/** 今天是显示周的周几（1=周一…7=周日；0=不在本周）——weekStart 恒为周一，按天数差直接算 */
const todayWeekday = computed(() => {
  const n = new Date();
  const diff = (new Date(n.getFullYear(), n.getMonth(), n.getDate()).getTime() - weekStart.value.getTime()) / 86400000;
  return diff >= 0 && diff < 7 ? diff + 1 : 0;
});

/** 课程配色：10 色低饱和调色板，按 courseId 取模 ⇒ 同一课程跨格、跨周稳定同色。
 *  冲突红优先级更高（冲突卡走 c-conf，不叠加课程色）；未发布灰是角标，不抢底色。 */
const COURSE_TONES = ['t1', 't2', 't3', 't4', 't5', 't6', 't7', 't8', 't9', 't10'] as const;
/** 大整数 id 取模：19 位雪花 id 若先转成 JS 数值再取模会丢精度，取模结果就不是真值 ⇒ 按十进制字符串逐位取模。
 *  已暴力核过等价性：0~99999 × 模 10/3/7/12 共 400,000 例与「先转数值再取模」全等，另取 4 个 19~20 位大 id
 *  对 BigInt 取模全等（合计 400,016 例、0 处不符）⇒ 2^53 以内恒等，超过 2^53 时本函数才是对的那个。 */
function idMod(id: string | number, m: number): number {
  const s = String(id);
  let r = 0;
  for (let i = 0; i < s.length; i++) {
    const d = s.charCodeAt(i) - 48;
    if (d < 0 || d > 9) continue;
    r = (r * 10 + d) % m;
  }
  return r;
}
function courseTone(courseId?: string | number | null): string {
  const k = courseId === undefined || courseId === null ? '' : String(courseId);
  if (!k || k === '0') return 't1';
  return COURSE_TONES[idMod(k, COURSE_TONES.length)];
}

/** 卡片 hover 联动：悬停时高亮同课程的其他课次（WebUntis 惯例——一眼看出一门课一周占哪几格） */
const hoverCourseId = ref<string | number | null>(null);

/** 配色第二通道：形状与 10 色互质 ⇒ 30 种「色 + 形」组合不重复，
 *  色弱用户与黑白打印下仍能区分课程（原配色只有色相一个通道，是无障碍缺口）。 */
const COURSE_MARKS = ['●', '▲', '■'] as const;
function courseMark(courseId?: string | number | null): string {
  const k = courseId === undefined || courseId === null ? '0' : String(courseId);
  return COURSE_MARKS[idMod(k, COURSE_MARKS.length)];
}

/** 卡片明细行：tooltip 逐行渲染（原生 title 只能靠 \n，行距与断行不可控） */
function cardLines(s: ScheduleCell): string[] {
  const p = PERIODS.find(x => x.seq === s.periodNo);
  const name = s.courseName || '（未命名课程）';
  const lines = [
    s.courseCode ? `${name} · ${s.courseCode}` : name,
    `时间：周${CN[(s.weekday ?? 1) - 1]} ${p ? `${p.label}（${timeRange(p)}）` : ''} · ${dateOf(s.weekday ?? 1)}`,
    `教师：${s.teacherName || '—'} · 班级：${s.clazzName || '未填'}`,
    `教室：${s.roomName || '未指定教室'}`
  ];
  if (s.note) lines.push(`备注：${s.note}`);
  const why = conflictOf(s);
  if (why.length) lines.push(`冲突：${why.join('；')}`);
  return lines;
}

/** 读屏朗读文本：tooltip 是悬浮层，读屏用户拿不到，键盘可达必须靠 aria-label */
function cardAria(s: ScheduleCell, sameCellCount: number): string {
  const more = sameCellCount > 1 ? `，同节次共 ${sameCellCount} 节` : '';
  return `${cardLines(s).join('；')}${more}。按回车查看或调整这一节`;
}
function emptyCellAria(weekday: number, periodSeq: number): string {
  const p = PERIODS.find(x => x.seq === periodSeq);
  return `周${CN[weekday - 1]} ${p ? `${p.label}（${timeRange(p)}）` : ''}空闲。按回车在这里新增课次`;
}

/* ---------- 卡片明细悬浮层（2026-10-22 替换原生 title）----------
 * 整张网格共用一个 tooltip（虚拟触发 + manual），不是每张卡各挂一个实例：
 * 一张卡一个实例会往 body 里塞上百个 popper 节点，且 EP 的 OnlyChild 克隆触发元素
 * 会干扰叠牌的绝对定位与 `.cblock + .cblock` 相邻选择器。
 * 原生 title 的问题：换行靠 \n 不可控、无法样式化、悬停 1 秒才出、触屏与键盘拿不到。 */
const cardTipVisible = ref(false);
const cardTipEl = ref<HTMLElement | undefined>(undefined);
const cardTipLines = ref<string[]>([]);
const cardTipHint = ref('');
function showCardTip(el: HTMLElement | undefined, s: ScheduleCell, weekday: number, periodSeq: number) {
  if (!el) return;
  cardTipEl.value = el;
  cardTipLines.value = cardLines(s);
  const n = cellListAt(weekday, periodSeq).length;
  cardTipHint.value =
    `同节次共 ${n} 节 · 拖到空格=移动 · 拖到别的教师的课次=并入/互换 · 拖到同一教师的课次=互换`;
  cardTipVisible.value = true;
}
function hideCardTip() {
  cardTipVisible.value = false;
}
function onCardEnter(e: MouseEvent, s: ScheduleCell, weekday: number, periodSeq: number) {
  hoverCourseId.value = s.courseId ?? null;
  showCardTip(e.currentTarget as HTMLElement | undefined, s, weekday, periodSeq);
}
function onCardLeave() {
  hoverCourseId.value = null;
  hideCardTip();
}

/** 本周摘要条：当前筛选下课次数 / 教师数 / 教室数 / 冲突课次数 */
const weekStats = computed(() => {
  const teachers = new Set<string>();
  const rooms = new Set<string>();
  let conflicts = 0;
  for (const c of filtered.value) {
    if (c.teacherName) teachers.add(c.teacherName);
    if (c.roomName) rooms.add(c.roomName);
    if (conflictOf(c).length) conflicts++;
  }
  return { total: filtered.value.length, teachers: teachers.size, rooms: rooms.size, conflicts };
});

function onDragStart(c: CourseBrief | PoolEntry, e: DragEvent) {
  draggingCell.value = null;
  draggingCourse.value = c;
  dragOverKey.value = '';
  if (e.dataTransfer) {
    e.dataTransfer.effectAllowed = 'copy';
    e.dataTransfer.setData('text/plain', String(c.courseId));
  }
}
/**
 * 拖动课表内已有课次（表内移动 C-19 / 互换 C-20 的来源）。
 * ★ 这里**不再**因为"写请求进行中"就静默 `preventDefault()`——那样用户按下去毫无反应、
 *   也得不到任何解释（这本身就是"有时候按不住"的一个来源）。能不能落库改到 onCellDrop 判定，
 *   并由那里给出明确提示。
 */
function onCellBlockDragStart(cell: ScheduleCell, e: DragEvent) {
  // 2026-11-11 放开认证门槛（录音 A3）：未认证课次**允许**移动/互换。
  // 原口径（2026-10-29）在这里 preventDefault，拖拽根本起不来——存量未认证课次就成了"只能看不能动"的死数据。
  // 认证状态仍在格子角标与详情里显示（提示用途），但不再阻断排课操作。
  draggingCourse.value = null;
  draggingCell.value = cell;
  dragOverKey.value = '';
  hideCardTip();
  if (e.dataTransfer) {
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', `cell:${cell.scheduleId}`);
  }
}
function onDragEnd() {
  draggingCourse.value = null;
  draggingCell.value = null;
  dragOverKey.value = '';
  poolDragOver.value = false;
  stopDragAutoScroll();
}

/* ---------- 拖到视野边缘自动滚动（2026-11-26 业主反馈） ----------
 * 现象：把待排课往下拖到窗口底部，页面不跟着走，下面几节看不见也放不进去，
 *       只能先松手、滚页、再重新拖一次。
 * 原因：Chrome 对 HTML5 `draggable` 的拖拽**不会**自动滚动文档（那是拖动选中文字的行为）。
 * 做法：自己开一个 rAF 循环，读最后一次 dragover 的指针位置，靠近窗口上下边缘就滚；
 *       指针底下如果是个内部可滚容器（展开的待排池、按班排课弹窗里的列表）就滚它，
 *       否则滚窗口。只在拖拽进行中跑，松手/放下立即停。
 * 速度：越贴边越快，最贴边每帧 18px（60fps 下约 1k px/秒）——实测 24px 会一下冲过要放的那一行。
 */
const DRAG_SCROLL_EDGE = 120;
const DRAG_SCROLL_MAX_STEP = 18;
let dragScrollRAF = 0;
let dragPointerX = 0;
let dragPointerY = 0;

/** 指针下方最近的可滚动祖先；没有（页面整体滚动）就返回 null */
function scrollableUnderPointer(x: number, y: number): HTMLElement | null {
  let el = document.elementFromPoint(x, y) as HTMLElement | null;
  while (el && el !== document.body && el !== document.documentElement) {
    const oy = getComputedStyle(el).overflowY;
    if ((oy === 'auto' || oy === 'scroll') && el.scrollHeight - el.clientHeight > 2) return el;
    el = el.parentElement;
  }
  return null;
}

function dragAutoScrollStep() {
  dragScrollRAF = 0;
  if (!draggingCourse.value && !draggingCell.value) return;
  const h = window.innerHeight;
  const y = dragPointerY;
  let dy = 0;
  if (y < DRAG_SCROLL_EDGE) dy = -Math.ceil(((DRAG_SCROLL_EDGE - y) / DRAG_SCROLL_EDGE) * DRAG_SCROLL_MAX_STEP);
  else if (y > h - DRAG_SCROLL_EDGE) dy = Math.ceil(((y - (h - DRAG_SCROLL_EDGE)) / DRAG_SCROLL_EDGE) * DRAG_SCROLL_MAX_STEP);
  if (dy) {
    const box = scrollableUnderPointer(dragPointerX, y);
    if (box) box.scrollTop += dy;
    else window.scrollBy(0, dy);
  }
  // 即使这一帧没滚也继续排：指针停在边缘不动时 HTML5 拖拽不再持续发 dragover，
  // 靠 dragover 唤醒会让滚动「滚一下就停」。
  dragScrollRAF = requestAnimationFrame(dragAutoScrollStep);
}

function stopDragAutoScroll() {
  if (dragScrollRAF) cancelAnimationFrame(dragScrollRAF);
  dragScrollRAF = 0;
}

/**
 * 捕获阶段监听 document 的 dragover：模板里课次卡片上有 `@dragover.stop`
 * （防冒泡到格子），冒泡阶段会漏掉这些位置，捕获阶段才能一直拿到指针坐标。
 */
function onDocDragOver(e: DragEvent) {
  if (!draggingCourse.value && !draggingCell.value) return;
  dragPointerX = e.clientX;
  dragPointerY = e.clientY;
  if (!dragScrollRAF) dragScrollRAF = requestAnimationFrame(dragAutoScrollStep);
}

function onDocDragFinish() {
  stopDragAutoScroll();
}
/* ---------- 拖回待排池（C-22 的拖拽入口）：把已有课次拖到「待排课程」卡片上松手 ---------- */
const poolDragOver = ref(false);
function onPoolDragOver(e: DragEvent) {
  if (!draggingCell.value) return; // 只接受「已有课次」拖回；从池里拖出来的课程不算
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
  poolDragOver.value = true;
}
function onPoolDragLeave() {
  poolDragOver.value = false;
}
async function onPoolDrop(e: DragEvent) {
  e.preventDefault();
  poolDragOver.value = false;
  const cell = draggingCell.value;
  draggingCell.value = null; // 先清拖拽态，确认弹窗期间不留高亮
  if (!cell) return;
  await returnToPool(cell);
}
/**
 * 当前拖动源落到某格时的处置方式：
 *   ''         该格不是当前悬停目标
 *   'ok'       可放置 —— 落到**格子空白处**，或落到**别的教师的课次卡片**上：
 *                课程池卡片               ⇒ 该节次新建（C-17）
 *                已有课次 → 空格 / 别人的卡 ⇒ 改到该时间（C-19，与原课次并存）
 *                已有课次 → 不同教师的卡   ⇒ 放下后**由用户选择**「并入这一节」或「互换上课时间」
 *   'swaponly' 只能互换 —— 落到**同一教师**的另一节课卡片上。
 *              同一教师在同一个节次开两门课必然冲突（后端只按"同教师 / 同教室"判冲突），
 *              所以这里没有"并入"这个选项，落下去＝互换上课时间。
 *   'no'       不允许 —— ① 拖到自己所在的那张卡片上（原地放下没有意义）；
 *              ② 该班级在这一节次已另有课（后端编号 60 起「同班级同节次」也判冲突，
 *                 并入放不住、互换只是同班级对调，两种都不成立）
 * ★ 一个节次格可容纳多节课（同时间不同教师/教室并行）：**不同教师并存合法、同一教师并存必冲突**，
 *   规则据此分成「可选并入/互换」与「只能互换」两种。
 * ★ 互换会**把对方也挪走**（比"并入"破坏性大），所以两种都可行时必须让用户显式选，
 *   不做任何默认自动决定 —— 避免"我只是想把他俩放一起，怎么把另一节挪走了"。
 * ★ 真正的冲突仍由后端在落库时判定，前端只负责"这里哪几种操作可行"的引导。
 */
type DropMode = '' | 'ok' | 'swaponly' | 'no';
/** 悬停到的**卡片本体**所属课次 id（0＝不是卡片本体） */
const dragOverCardId = ref<string | number>(0);

/** 两节课是否同一教师：优先比 id，id 缺失时退回比姓名（都拿不准就当作"不同"） */
function isSameTeacher(a: ScheduleCell, b: ScheduleCell) {
  const ai = a.teacherId ?? null;
  const bi = b.teacherId ?? null;
  if (ai !== null && bi !== null) return String(ai) === String(bi);
  const an = (a.teacherName ?? '').trim();
  const bn = (b.teacherName ?? '').trim();
  return !!an && an === bn;
}

/**
 * 该班级在这一「周X 第N节」是否已另有课（排除被拖的那节自己）。
 * 后端编号 60 起把「同班级同节次」也判为冲突 ⇒ 前端提前拦下，省一次注定失败的写请求。
 */
function classBusyAt(cell: ScheduleCell, weekday: number, periodNo: number) {
  // 合班：这条课覆盖多个班，其中**任意一个**班在该格另有课就是冲突（与后端同口径）
  const own = classNamesOf(cell);
  if (!own.length) return false;
  return activeCells.value.some(
    c =>
      c.scheduleId !== cell.scheduleId &&
      c.weekday === weekday &&
      c.periodNo === periodNo &&
      classNamesOf(c).some(n => own.includes(n))
  );
}

/**
 * 该教师在这一「周X 第N节」是否已有别的课（2026-10-30 B 项）。
 * 拖到空白格时教师冲突后端必拒，前端提前标 no：悬停就有红标，省一次注定失败的写请求。
 */
function teacherBusyAt(cell: ScheduleCell, weekday: number, periodNo: number) {
  if (cell.teacherId === undefined || cell.teacherId === null) return false;
  return activeCells.value.some(
    c =>
      c.scheduleId !== cell.scheduleId &&
      c.weekday === weekday &&
      c.periodNo === periodNo &&
      String(c.teacherId) === String(cell.teacherId)
  );
}

/**
 * 该教室在这一格是否已被别的课占用（2026-10-30 B 项）。
 * 移动课次会**沿用原教室**（doMove 不传 classroomId），所以教室冲突同样会挡下这次移动。
 */
function roomBusyAt(cell: ScheduleCell, weekday: number, periodNo: number) {
  if (cell.classroomId === undefined || cell.classroomId === null) return false;
  return activeCells.value.some(
    c =>
      c.scheduleId !== cell.scheduleId &&
      c.weekday === weekday &&
      c.periodNo === periodNo &&
      String(c.classroomId) === String(cell.classroomId)
  );
}

function dropMode(weekday: number, periodNo: number): DropMode {
  if (!draggingCourse.value && !draggingCell.value) return '';
  if (dragOverKey.value !== keyOf(weekday, periodNo)) return '';
  if (draggingCell.value) {
    // 拖回自己那张卡片：原地放下没有意义
    if (String(dragOverCardId.value) === String(draggingCell.value.scheduleId)) return 'no';
    // 同一教师的另一节课 ⇒ 只能互换（同一教师不可能在同一节次上两门课）
    const hovered = filtered.value.find(x => String(x.scheduleId) === String(dragOverCardId.value));
    if (hovered && isSameTeacher(draggingCell.value, hovered)) return 'swaponly';
    // 该班级在此节次已另有课 ⇒ 并入和互换都放不进（互换是把同班级的两节对调，落点还是同一格）
    if (classBusyAt(draggingCell.value, weekday, periodNo)) return 'no';
    // 拖到**空白格**：教师/教室冲突后端必拒 ⇒ 悬停阶段就标 no（2026-10-30 B 项，省一次注定失败的写请求）
    if (!hovered) {
      if (teacherBusyAt(draggingCell.value, weekday, periodNo)) return 'no';
      if (roomBusyAt(draggingCell.value, weekday, periodNo)) return 'no';
    }
  }
  return 'ok';
}
/** 悬停在某张**别的教师**的卡片上 ⇒ 放开后由用户选：并入 / 互换 */
function isChoiceHover(weekday: number, periodNo: number, s: ScheduleCell) {
  return String(dragOverCardId.value) === String(s.scheduleId) && dropMode(weekday, periodNo) === 'ok';
}
/** 悬停在**同一教师**的另一节课卡片上 ⇒ 只能互换 */
function isSwapOnlyHover(weekday: number, periodNo: number, s: ScheduleCell) {
  return String(dragOverCardId.value) === String(s.scheduleId) && dropMode(weekday, periodNo) === 'swaponly';
}

function applyDropEffect(mode: DropMode, e: DragEvent) {
  if (e.dataTransfer) {
    e.dataTransfer.dropEffect = draggingCell.value ? 'move' : 'copy';
  }
  // 只有「可放置 / 可互换」才 preventDefault，否则浏览器显示禁止光标且 drop 不触发；
  // 'no' 也放行 drop，好让落点时给出"不能放到原位"的明确解释（静默拦截是上一轮修过的坑）。
  if (mode !== '') e.preventDefault();
}

function onCellDragOver(weekday: number, periodNo: number, e: DragEvent) {
  if (!draggingCourse.value && !draggingCell.value) return;
  dragOverKey.value = keyOf(weekday, periodNo);
  dragOverCardId.value = 0;
  applyDropEffect(dropMode(weekday, periodNo), e);
}
/** 悬停到某张课次卡片上（卡片自己接管，不冒泡给 td）：分「可选并入/互换」与「只能互换」两种 */
function onBlockDragOver(weekday: number, periodNo: number, cell: ScheduleCell, e: DragEvent) {
  if (!draggingCourse.value && !draggingCell.value) return;
  dragOverKey.value = keyOf(weekday, periodNo);
  dragOverCardId.value = cell.scheduleId;
  applyDropEffect(dropMode(weekday, periodNo), e);
}
function onCellDragLeave(e: DragEvent) {
  const cur = e.currentTarget as HTMLElement | null;
  const to = e.relatedTarget as Node | null;
  if (cur && to && cur.contains(to)) return; // 在格子内部移动，不算离开
  dragOverKey.value = '';
  dragOverCardId.value = 0;
}
async function onCellDrop(weekday: number, periodNo: number, e: DragEvent) {
  e.preventDefault();
  await handleDrop(weekday, periodNo, 0);
}
async function onBlockDrop(weekday: number, periodNo: number, cell: ScheduleCell, e: DragEvent) {
  e.preventDefault();
  e.stopPropagation();
  await handleDrop(weekday, periodNo, cell.scheduleId);
}

/* ---- 「并入 或 互换」二选一弹窗（不同教师两节课落到同一节次时） ---- */
const choiceVisible = ref(false);
const choiceFrom = ref<ScheduleCell | null>(null);
const choiceTo = ref<ScheduleCell | null>(null);
/** 把课次渲染成「周X 3-4 节」，用于弹窗里说明"谁去哪" */
function slotText(c: ScheduleCell | null) {
  if (!c) return '';
  const p = PERIODS.find(x => x.seq === c.periodNo);
  return `周${CN[(c.weekday ?? 1) - 1]} ${p?.label ?? ''}`;
}
function openChoice(from: ScheduleCell, to: ScheduleCell) {
  choiceFrom.value = from;
  choiceTo.value = to;
  choiceVisible.value = true;
}
async function applyChoice(kind: 'join' | 'swap') {
  const from = choiceFrom.value;
  const to = choiceTo.value;
  choiceVisible.value = false;
  choiceFrom.value = null;
  choiceTo.value = null;
  if (!from || !to) return;
  if (kind === 'join') {
    const wd = to.weekday ?? 1;
    const pn = to.periodNo ?? 0;
    await doMove(from, wd, pn);
    // 并入后该格变多课 ⇒ 自动展开（若冲突没并成，格内只有一节，展开条不会出现）
    expandCell(wd, pn);
  } else {
    await doSwap(from, to);
  }
}

/**
 * 落地统一处理。
 * @param targetCardId 落在哪张课次卡片上（0＝落在格子空白处）
 * ★ 规则由"同一节次能不能放下两节课"推导：
 *    空格                ⇒ 直接改到该时间（C-19，该节次原有课次不动）
 *    卡片 + **不同教师** ⇒ 弹出选择：**并入这一节**（C-19）/ **互换上课时间**（C-20）
 *    卡片 + **同一教师** ⇒ 只能互换（同一教师在同一节次开两门课必然冲突，并入放不住）
 *    卡片 + 自己         ⇒ 拦下并说明原因
 */
async function handleDrop(weekday: number, periodNo: number, targetCardId: string | number) {
  dragOverKey.value = '';
  dragOverCardId.value = 0;
  const movingCell = draggingCell.value;
  const newCourse = draggingCourse.value;
  draggingCell.value = null;
  draggingCourse.value = null;

  if (!movingCell && !newCourse) return;
  // ★ 权限闸（2026-11-15）：拖拽是最主要的写入口，没有按钮可隐藏 ⇒ 在落点统一判，
  //   且必须在改任何本地状态之前返回（上面已清空 dragging，视图状态无副作用）。
  if (movingCell && !canUpdate.value) {
    ElMessage.warning('当前账号没有调整课次的权限（admin:schedules:update），这次拖动没生效');
    return;
  }
  if (newCourse && !canCreate.value) {
    ElMessage.warning('当前账号没有新建课次的权限（admin:schedules:create），拖入未生效');
    return;
  }
  // ★ 写请求进行中：不静默丢弃，明确告诉用户这次为什么没生效
  //   （窗口已缩小到只剩写请求本身，回读不再算"保存中"）
  if (busy.value) {
    ElMessage.warning('上一次调整还在保存中，请稍候再拖一次');
    return;
  }

  // ① 课表内已有课次
  if (movingCell) {
    // 同班级同节次拦在本地：后端会拒绝，提前说明比让它报一次冲突更省
    if (classBusyAt(movingCell, weekday, periodNo)) {
      // 点名占位的课程，避免被当成"误判占用"（2026-11-17）
      const blocker = filtered.value.find(
        c =>
          c.scheduleId !== movingCell.scheduleId &&
          c.weekday === weekday &&
          c.periodNo === periodNo &&
          (c.clazzName ?? '').trim() === (movingCell.clazzName ?? '').trim()
      );
      ElMessage.warning(
        `「${(movingCell.clazzName ?? '').trim()}」周${CN[weekday - 1]}这一节已有「${blocker?.courseName ?? '其他课'}」——同班级不能同时上两门课，这次拖动没生效`
      );
      return;
    }
    if (targetCardId) {
      // ①-1 落回自己 → 原地放下没有意义
      if (String(targetCardId) === String(movingCell.scheduleId)) {
        ElMessage.warning('这就是它当前所在的格子');
        return;
      }
      const target = filtered.value.find(x => String(x.scheduleId) === String(targetCardId));
      if (!target) {
        // 理论上不会发生；兜底按"落到该时间"处理
        await doMove(movingCell, weekday, periodNo);
        return;
      }
      // ①-2 同一教师 ⇒ 只能互换
      if (isSameTeacher(movingCell, target)) {
        ElMessage.info('同一教师不能在同一个节次上两门课，已改为与它互换上课时间');
        await doSwap(movingCell, target);
        return;
      }
      // ①-3 不同教师 ⇒ 交给用户选：并入这一节 / 互换上课时间
      openChoice(movingCell, target);
      return;
    }
    // ①-4 落到格子空白处 ⇒ 先本地判教师/教室冲突（后端必拒），给出具体原因再拦下（2026-10-30 B 项）
    if (teacherBusyAt(movingCell, weekday, periodNo)) {
      ElMessage.warning(
        `「${movingCell.teacherName || '该教师'}」在周${CN[weekday - 1]}这一节已有别的课，同一教师不能同时上两门，这次拖动没生效`
      );
      return;
    }
    if (roomBusyAt(movingCell, weekday, periodNo)) {
      ElMessage.warning(
        `「${movingCell.roomName || '原教室'}」在周${CN[weekday - 1]}这一节已被占用（移动沿用原教室），这次拖动没生效`
      );
      return;
    }
    await doMove(movingCell, weekday, periodNo);
    return;
  }
  // ② 课程池卡片 → 该节次新建（C-17）
  //    该格已有别的课也照常放行：同节次不同教师/不同教室是合法排课，
  //    是否冲突交给后端判定（冲突时会在提交后明确提示原因）。
  if (newCourse) {
    // 从某张教学班卡片拖进来 ⇒ 带上 offeringId，教师/班级按那一条配置预填（2026-11-23）
    const offId = 'offeringId' in newCourse ? newCourse.offeringId : undefined;
    await openCreate(weekday, periodNo, { courseId: String(newCourse.courseId), offeringId: offId });
  }
}

/* ---------- 撤回（2026-10-18）：每步写操作落库成功后记一条逆向动作，撤回按钮回退上一步 ---------- */
/** 撤回条目：move/edit 记原坐标与原教室班级；swap 对称（再换一次即还原）；
 *  putback 记完整新建参数（原时间原教师原班级）；create 记新建的课次 id（撤回=放回待排） */
type UndoAction =
  | { kind: 'move' | 'edit'; scheduleId: string | number; label: string; prev: ScheduleUpdateBody }
  | { kind: 'swap'; fromScheduleId: string | number; toScheduleId: string | number; label: string }
  | { kind: 'putback'; label: string; restore: ScheduleCreateBody }
  | { kind: 'create'; scheduleId: string | number; label: string }
  /** 周次重复排课（2026-10-20）：一次操作 = 多周课次，撤回 = 逐条放回待排 */
  | { kind: 'batchCreate'; scheduleIds: Array<string | number>; label: string };
const MAX_UNDO = 30;
const historyStack = ref<UndoAction[]>([]);

/**
 * 撤销栈持久化（2026-10-30 E 项）。
 * 原来栈只活在本页内存：刷新一次「刚才拖错的几步」就没了，而真实调课节奏恰恰是
 * 「拖几下 → 刷新/切周看效果 → 回来想撤回」。落 localStorage，带**学期 + 时间戳**做失效校验：
 * 换学期、或超过 24 小时的记录一律丢弃（期间课次可能已被别人改过，按旧 id 撤回会撤错行）。
 * 存储本身失败（隐私模式 / 配额满）只影响下次能否恢复，不影响本次会话的撤回。
 */
const UNDO_STORE_KEY = 'zk_schedule_undo';
const UNDO_MAX_AGE_MS = 24 * 60 * 60 * 1000;

function currentUndoScope() {
  return String(filters.termId || currentTermId.value || '');
}

function persistUndo() {
  try {
    localStorage.setItem(
      UNDO_STORE_KEY,
      JSON.stringify({ termId: currentUndoScope(), savedAt: Date.now(), stack: historyStack.value })
    );
  } catch {
    /* 配额满 / 隐私模式：持久化是增强项，失败不影响本次会话撤回 */
  }
}

/** 逐条校验结构：localStorage 可能被手改或来自旧版本，字段不全的条目必须丢掉（否则撤回时会抛错） */
function isUndoEntry(a: unknown): a is UndoAction {
  if (!a || typeof a !== 'object') return false;
  const e = a as Record<string, unknown>;
  if (typeof e.label !== 'string') return false;
  switch (e.kind) {
    case 'move':
    case 'edit':
      return e.scheduleId !== undefined && e.scheduleId !== null && !!e.prev;
    case 'swap':
      return e.fromScheduleId !== undefined && e.toScheduleId !== undefined;
    case 'putback':
      return !!e.restore;
    case 'create':
      return e.scheduleId !== undefined && e.scheduleId !== null;
    case 'batchCreate':
      return Array.isArray(e.scheduleIds);
    default:
      return false;
  }
}

/** 进页面时恢复上次未撤回的记录；失效则直接清掉，不留脏数据 */
function restoreUndo() {
  try {
    const raw = localStorage.getItem(UNDO_STORE_KEY);
    if (!raw) return;
    const obj = JSON.parse(raw) as { termId?: string; savedAt?: number; stack?: unknown[] };
    const fresh = typeof obj.savedAt === 'number' && Date.now() - obj.savedAt < UNDO_MAX_AGE_MS;
    const sameScope = String(obj.termId ?? '') === currentUndoScope();
    if (!fresh || !sameScope || !Array.isArray(obj.stack)) {
      localStorage.removeItem(UNDO_STORE_KEY);
      return;
    }
    const valid = obj.stack.filter(isUndoEntry).slice(-MAX_UNDO);
    if (!valid.length) {
      localStorage.removeItem(UNDO_STORE_KEY);
      return;
    }
    historyStack.value = valid;
    ElMessage.info(`已恢复 ${valid.length} 步未撤回的调整记录（24 小时内有效），撤回按钮可回退`);
  } catch {
    localStorage.removeItem(UNDO_STORE_KEY);
  }
}

function pushUndo(a: UndoAction) {
  historyStack.value.push(a);
  if (historyStack.value.length > MAX_UNDO) historyStack.value.shift();
  persistUndo();
}
/** 撤回按钮 tooltip：显示将被撤回的那步是什么 */
const undoLabel = computed(() => historyStack.value[historyStack.value.length - 1]?.label ?? '');
/** 本次调整记录（最新在前）。depth = 撤回「这一步及其之后」所需的步数 */
const undoHistory = computed(() =>
  historyStack.value
    .map((h, i) => ({ no: i + 1, label: h.label, depth: historyStack.value.length - i }))
    .reverse()
);

/** 单条逆向动作的结果：ok=整步撤成；partial=批量里有条目失败（已撤的算数）；failed=整步没撤成 */
type UndoStep = { state: 'ok' | 'partial' | 'failed'; failed: number; total: number };
async function applyUndoEntry(entry: UndoAction): Promise<UndoStep> {
  /** 后端「拒绝执行」也是 200：conflict=true（不落库）/ removed=false（本来就不存在）。
   *  ★ 2026-12-10：原来只 catch 异常，被拒也当成功 —— 会弹「已撤回」并把这条从撤销栈里弹掉。 */
  const rejected = (res?: { conflict?: boolean; removed?: boolean; scheduleId?: string | number | null } | null) =>
    !res || res.conflict === true || res.removed === false || (res.scheduleId !== undefined && !res.scheduleId);
  try {
    if (entry.kind === 'move' || entry.kind === 'edit') {
      if (rejected(await moveSchedule(entry.scheduleId, entry.prev))) return { state: 'failed', failed: 1, total: 1 };
    } else if (entry.kind === 'swap') {
      if (rejected(await swapSchedules({ fromScheduleId: entry.fromScheduleId, toScheduleId: entry.toScheduleId })))
        return { state: 'failed', failed: 1, total: 1 };
    } else if (entry.kind === 'putback') {
      if (rejected(await createSchedule(entry.restore))) return { state: 'failed', failed: 1, total: 1 };
    } else if (entry.kind === 'batchCreate') {
      // 批量撤回：逐条放回待排；个别失败不中断（已撤的撤了，失败的提示后可重试或手动处理）
      let failed = 0;
      for (const id of entry.scheduleIds) {
        try {
          if (rejected(await deleteSchedule(id))) failed++;
        } catch {
          failed++;
        }
      }
      if (failed) return { state: 'partial', failed, total: entry.scheduleIds.length };
    } else {
      if (rejected(await deleteSchedule(entry.scheduleId))) return { state: 'failed', failed: 1, total: 1 };
    }
    return { state: 'ok', failed: 0, total: 0 };
  } catch {
    /* 请求层已弹提示；撤回失败保留记录，可再点重试 */
    return { state: 'failed', failed: 1, total: 1 };
  }
}

async function undoLast() {
  const entry = historyStack.value[historyStack.value.length - 1];
  if (!entry || busy.value) return;
  // 撤销是按条目类型回放（move/edit→update、create→remove），两类权限都没有就没法撤
  if (!canUpdate.value && !canRemoveSch.value) {
    ElMessage.warning('当前账号没有调整课次的权限，无法撤回');
    return;
  }
  busy.value = true;
  const r = await applyUndoEntry(entry);
  if (r.state === 'failed') {
    busy.value = false;
    return; // 视图未变，不用回读；记录留在栈里可重试
  }
  historyStack.value.pop();
  persistUndo();
  if (r.state === 'partial') ElMessage.warning(`撤回完成 ${r.total - r.failed}/${r.total} 条，失败的条目可稍后重试`);
  else ElMessage.success(`已撤回：${entry.label}`);
  busy.value = false;
  await load(true);
}

/** 回退到某一步之前（「本次调整记录」下拉点选）：从最新一条起连续撤 depth 步，撤不动就停在已完成处 */
async function undoToStep(depth: number) {
  if (busy.value) return;
  const target = Math.min(depth, historyStack.value.length);
  if (target <= 0) return;
  busy.value = true;
  let done = 0;
  let stopped = '';
  let partialNote = '';
  for (let i = 0; i < target; i++) {
    const entry = historyStack.value[historyStack.value.length - 1];
    if (!entry) break;
    const r = await applyUndoEntry(entry);
    if (r.state === 'failed') {
      stopped = `第 ${done + 1}/${target} 步「${entry.label}」没撤成`;
      break;
    }
    if (r.state === 'partial') partialNote = `批量步里有 ${r.failed}/${r.total} 条没删掉`;
    historyStack.value.pop();
    persistUndo();
    done++;
  }
  busy.value = false;
  if (stopped) ElMessage.warning(`已回退 ${done} 步后中断：${stopped}，已撤的不再重复`);
  else ElMessage.success(`已回退 ${done} 步${partialNote ? `（${partialNote}）` : ''}`);
  await load(true);
}

/**
 * 其他周同槽兄弟查询（2026-11-17 业主口径：拖动排课时，若其他周也有该课程，
 * 可选「全部跟着动」或「单独动」）。全学期拉一次该课课次，筛出与被拖课次
 * 同「星期+节次」但周次不同的行（自动排课/排到本周会让一门课每周复用同一槽）。
 */
async function fetchSameSlotSiblings(cell: ScheduleCell): Promise<ScheduleCell[]> {
  const info = currentTermInfo.value;
  if (!info?.startDate || !info?.endDate) return [];
  const rows = await fetchAllSchedules({
    startDate: String(info.startDate).slice(0, 10),
    endDate: String(info.endDate).slice(0, 10),
    termId: String(currentTermId.value || info.termId || '')
  } as ScheduleQuery);
  return rows.filter(
    x =>
      !x.deleted &&
      x.lessonStatus !== 'canceled' &&
      String(x.courseId) === String(cell.courseId) &&
      x.weekday === cell.weekday &&
      x.periodNo === cell.periodNo &&
      Number(x.weekNo) !== Number(cell.weekNo)
  );
}

/** 三态确认：confirm=全部跟着动 / cancel 按钮=仅这一节 / 关闭(X·ESC)=取消整次拖动 */
function confirmFollow(n: number, target: string): Promise<'follow' | 'single' | 'cancel'> {
  return new Promise(resolve => {
    ElMessageBox.confirm(
      `这门课在其他 ${n} 个周也占着同一时段（星期+节次相同）。这次拖动要怎么处理？`,
      '其他周也有这门课',
      {
        distinguishCancelAndClose: true,
        confirmButtonText: `全部跟着动（${n} 周）`,
        cancelButtonText: '仅这一节',
        type: 'info'
      }
    )
      .then(() => resolve('follow'))
      .catch(act => resolve(act === 'cancel' ? 'single' : 'cancel'));
  });
}

/** 学期第 N 周星期 w 的日期（与 repeatDates / 后端 resolveWeekRef 同口径）：学期没配起点返回 null */
/** 学期第 N 周星期 w 的日期（与 repeatDates / 后端 resolveWeekRef 同口径）：学期没配起点返回 null。
 *  ★ 「全部跟着动」用它换算兄弟新日期：兄弟周次不变、星期/节次跟主课次走——
 *  语义是「整门课每周的同槽时间统一改到新时段」，且保证落回各自教学周窗口内。
 *  （不用日期位移法：存量行 weekday 与 class_time 有老口径错位，位移会把兄弟平移出学期窗口。） */
function classTimeAtWeek(weekNo: number, weekday: number, periodStart: string): string | null {
  const start = parseDateOnly(currentTermInfo.value?.startDate);
  if (!start) return null;
  const swd = start.getDay() === 0 ? 7 : start.getDay();
  const d = new Date(start);
  d.setDate(d.getDate() + (weekNo - 1) * 7 + ((weekday - swd + 7) % 7));
  return `${fmt(d)} ${periodStart}:00`;
}

/**
 * 执行移动（C-19，落到空白格）。★ 不做乐观更新：先落库、成功后再刷新视图。
 * 冲突/失败时视图本就未变，避免「看着动了、其实没存」的假象。
 */
async function doMove(cell: ScheduleCell, weekday: number, periodNo: number) {
  const period = PERIODS.find(p => p.seq === periodNo);
  if (!period) return;
  const target = `周${CN[weekday - 1]} ${period.label}`;
  // 目标节次原有的课次（不含自己）：有的话，这次移动的效果就是"两节课排到同一节"
  const siblings = (cellMap.value[keyOf(weekday, periodNo)] ?? []).filter(
    s => s.scheduleId !== cell.scheduleId
  );
  // 撤回快照：原时间坐标（classTime 由 weekday/periodNo 精确重算）
  const prevPeriod = PERIODS.find(p => p.seq === cell.periodNo);
  const prev: ScheduleUpdateBody = {
    classTime: `${dateOf(cell.weekday ?? 1)} ${prevPeriod?.start ?? '08:00'}:00`,
    durationMin: prevPeriod?.duration ?? 110,
    weekday: cell.weekday ?? 1,
    periodNo: cell.periodNo ?? 1
  };
  busy.value = true;
  // 2026-11-17 业主口径：其他周也占同一「星期+节次」时，落库**前**先让用户选——
  // 「全部跟着动」= 其他周同槽课次一起搬到新槽（各自按学期周历换算日期），保持周期同步；
  // 「仅这一节」= 其他周不动；关闭弹窗 = 取消整次拖动（什么都还没写）。
  let followSiblings: ScheduleCell[] = [];
  let follow = false;
  try {
    followSiblings = await fetchSameSlotSiblings(cell);
  } catch (e) {
    console.error('[follow] 同槽兄弟查询失败，本次按「单独动」处理', e);
    followSiblings = [];
  }
  if (followSiblings.length) {
    const choice = await confirmFollow(followSiblings.length, target);
    if (choice === 'cancel') {
      busy.value = false;
      return;
    }
    follow = choice === 'follow';
  }
  busy.value = true;
  try {
    const res = await moveSchedule(cell.scheduleId, {
      classTime: `${dateOf(weekday)} ${period.start}:00`,
      durationMin: period.duration,
      weekday,
      periodNo
    });
    if (res?.conflict) {
      ElMessage.warning(
        `「${cell.courseName ?? '该课次'}」无法移到${target}：${res.conflictMsg || '该时段教师、教室或班级已被占用'}`
      );
      return;
    }
    pushUndo({
      kind: 'move',
      scheduleId: cell.scheduleId,
      label: `移动「${cell.courseName ?? '该课次'}」到${target}`,
      prev
    });
    if (follow) {
      const failed: string[] = [];
      let moved = 0;
      for (const sib of followSiblings) {
        const sibPeriod = PERIODS.find(p => p.seq === sib.periodNo) ?? period;
        const sibPrev: ScheduleUpdateBody = {
          classTime: sib.classTime ?? '',
          durationMin: sibPeriod.duration,
          weekday: sib.weekday ?? 1,
          periodNo: sib.periodNo ?? 1
        };
        const ct = classTimeAtWeek(Number(sib.weekNo ?? 1), weekday, period.start);
        if (!ct) {
          failed.push(`第 ${sib.weekNo ?? '?'} 周（学期未配开始日期）`);
          continue;
        }
        try {
          const r2 = await moveSchedule(sib.scheduleId, {
            classTime: ct,
            durationMin: period.duration,
            weekday,
            periodNo
          });
          if (r2?.conflict) {
            failed.push(`第 ${sib.weekNo ?? '?'} 周（${r2.conflictMsg || '冲突'}）`);
            continue;
          }
          pushUndo({
            kind: 'move',
            scheduleId: sib.scheduleId,
            label: `移动「${cell.courseName ?? '该课次'}」第 ${sib.weekNo ?? '?'} 周课次到${target}`,
            prev: sibPrev
          });
          moved++;
        } catch {
          failed.push(`第 ${sib.weekNo ?? '?'} 周`);
        }
      }
      if (moved && failed.length) {
        ElMessage.warning(`已一起移动 ${moved} 周，另有 ${failed.length} 周没动成：${failed.join('、')}`);
      } else if (moved) {
        ElMessage.success(`已把「${cell.courseName ?? '该课次'}」移到${target}，其他 ${moved} 个周的同槽课次已一起跟着移`);
      } else {
        ElMessage.warning(`本周已移到${target}，但其他周都没动成：${failed.join('、')}`);
      }
      await load(true);
      return;
    }
    ElMessage.success(
      siblings.length
        ? `已把「${cell.courseName ?? '该课次'}」也排到${target}，与该节原有 ${siblings.length} 节课次同时段`
        : `已把「${cell.courseName ?? '该课次'}」移到${target}`
    );
  } catch {
    /* 请求层已弹提示 */
  } finally {
    busy.value = false;
  }
  // ★ 回读放在 busy 之外，且用软遮罩：用户刚拖完一节就能马上拖下一节
  await load(true);
}

/**
 * 执行互换（C-20，落到已占用格）。
 * ★ 后端只对调两节课的时间坐标，课程/教师/教室跟着各自课次走 —— 所以这里
 *   直接按「谁的课去哪一格」来提示，不出现「把课程换过去」这种误导说法。
 * ★ 同样不做乐观更新：后端可能因第三方冲突整体不写，先落库再刷新。
 */
async function doSwap(from: ScheduleCell, to: ScheduleCell) {
  // 互换走的是另一个端点（admin:schedules:swap），与「移动」分开授权；入口在拖到已占用卡片时
  if (!canSwap.value) {
    ElMessage.warning('当前账号没有互换课次的权限（admin:schedules:swap），这次互换没生效');
    return;
  }
  const fromLabel = from.courseName ?? '该课次';
  const toLabel = to.courseName ?? '该课次';
  const fromSlot = `周${CN[(from.weekday ?? 1) - 1]} ${PERIODS.find(p => p.seq === from.periodNo)?.label ?? ''}`;
  const toSlot = `周${CN[(to.weekday ?? 1) - 1]} ${PERIODS.find(p => p.seq === to.periodNo)?.label ?? ''}`;
  busy.value = true;
  try {
    const res = await swapSchedules({
      fromScheduleId: from.scheduleId,
      toScheduleId: to.scheduleId
    });
    if (res?.conflict) {
      ElMessage.warning(
        `「${fromLabel}」与「${toLabel}」无法互换：${res.conflictMsg || '互换后该时段教师、教室或班级已被占用'}`
      );
      return;
    }
    // 撤回：互换是对称操作，再换一次即还原
    pushUndo({
      kind: 'swap',
      fromScheduleId: from.scheduleId,
      toScheduleId: to.scheduleId,
      label: `互换「${fromLabel}」⇄「${toLabel}」`
    });
    ElMessage.success(`已把「${fromLabel}」与「${toLabel}」互换：${fromSlot} ⇄ ${toSlot}`);
  } catch {
    /* 请求层已弹提示 */
  } finally {
    busy.value = false;
  }
  await load(true);
}

/* ---------- 课次详情 ---------- */
/** C-22 放回待排：**两道确认** → 软删课次 → 课程自动回到待排池 */
const returning = ref(false);
async function returnToPool(cell: ScheduleCell) {
  if (!canRemoveSch.value) {
    ElMessage.warning('当前账号没有放回待排的权限（admin:schedules:remove）');
    return;
  }
  if (!cell || returning.value) return;
  const name = cell.courseName || '该课次';
  const slot = `周${CN[(cell.weekday ?? 1) - 1]} ${PERIODS.find(p => p.seq === cell.periodNo)?.label ?? ''}`;
  // 该课程**学期口径内**还剩几节活跃课次（不含本节）：仅用于提示，不影响回池（放回即回池）
  const scope = filters.termId || currentTermId.value;
  // termId 为 NULL 的课次按「在范围内」处理（同 poolEntries 口径）
  const scopeCells = scope
    ? allCells.value.filter(
        c => c.termId === undefined || c.termId === null || String(c.termId) === String(scope)
      )
    : allCells.value;
  const remaining = scopeCells.filter(c => c.courseId === cell.courseId && c.scheduleId !== cell.scheduleId).length;
  const note = remaining > 0
    ? `该课程本周还有 ${remaining} 节课在课表，不受影响。`
    : '这节课将从课表移除，课程回到「待排课程」池。';
  try {
    // 单次确认即可（2026-10-16 按需求去掉二次确认）
    await ElMessageBox.confirm(
      `确定要把「${name}」（${slot}）放回待排课程吗？${note}`,
      '放回待排',
      { type: 'warning', confirmButtonText: '确认放回', cancelButtonText: '取消' }
    );
  } catch {
    return;
  }
  returning.value = true;
  try {
    await deleteSchedule(cell.scheduleId);
    // 撤回快照：按原时间/教师/教室/班级新建一节（后端会消费本条软删槽位）
    const backPeriod = PERIODS.find(p => p.seq === cell.periodNo);
    pushUndo({
      kind: 'putback',
      label: `放回「${name}」（${slot}）`,
      restore: {
        courseId: cell.courseId,
        // 原课次必有授课教师；极端脏数据缺失时传 0，撤回会被后端拒绝并明确提示
        teacherId: cell.teacherId ?? 0,
        classroomId: cell.classroomId,
        classTime: `${dateOf(cell.weekday ?? 1)} ${backPeriod?.start ?? '08:00'}:00`,
        durationMin: backPeriod?.duration ?? 110,
        weekday: cell.weekday ?? 1,
        periodNo: cell.periodNo ?? 1,
        targetClass: cell.clazzName || undefined
      }
    });
    ElMessage.success(`「${name}」已回到待排课程池，可拖到新时间重新排课`);
    detailVisible.value = false;
    // 课时进度同步失效：放回最后一节后这门课不再「整学期已排满」，要能立刻回到待排栏
    await Promise.all([load(true), refreshOfferingProgress([cell.courseId])]);
  } catch {
    /* 请求层已提示 */
  } finally {
    returning.value = false;
  }
}

/* ---------- C-23 删除课程（G5 定案语义，2026-11-06）：
   有开课记录或课次 ⇒ 后端 409/40904 拒绝（"如需下线请使用停用"）；都为 0 才软删。
   ★ 级联软删课次已移除 —— 确认文案不再说"课次会一并移除"。
   ⚠️ 本入口从课次/课表进来，目标课程名下必有课次 ⇒ 大概率被 40904 拒绝：
      文案如实说明，后端拒绝时 toast 后端原话（request.ts 已处理）。 */
const deletingCourse = ref(false);
async function confirmCourseDelete(courseId: string | number, name: string) {
  if (deletingCourse.value) return;
  if (!canCourseRemove.value) {
    ElMessage.warning('当前账号没有删除课程的权限（admin:courses:remove）。如需下线课程请用「停用」');
    return;
  }
  if (!courseId) {
    ElMessage.warning('该课次没有关联的课程ID，无法删除课程');
    return;
  }
  try {
    await ElMessageBox.confirm(
      `确定要删除课程「${name}」吗？若该课程名下还有开课记录或课次，删除将被拒绝（如需下线请使用停用）。`,
      '删除课程',
      { type: 'warning', confirmButtonText: '继续', cancelButtonText: '取消' }
    );
  } catch {
    return;
  }
  try {
    await ElMessageBox.confirm(
      '删除后课程从课程列表消失，此操作不可撤销。确认删除？',
      '最终确认',
      { type: 'warning', confirmButtonText: '确认删除', cancelButtonText: '取消' }
    );
  } catch {
    return;
  }
  deletingCourse.value = true;
  try {
    await deleteCourse(courseId);
    ElMessage.success(`课程「${name}」已删除`);
    detailVisible.value = false;
    createVisible.value = false;
    // 课程池与下拉缓存失效：清空强制 loadPickers 重拉
    courseList.value = [];
    poolCourses.value = [];
  // 开课记录缓存一并失效：别处可能刚改过某门课的授课教师，只清课程池会读到旧教师
  offeringByCourse.value = {};
    await Promise.all([load(true), loadPickers()]);
  } catch {
    /* 请求层已提示 */
  } finally {
    deletingCourse.value = false;
  }
}
const detailVisible = ref(false);
const detailCell = ref<ScheduleCell | null>(null);
const detailPeriod = computed(() => PERIODS.find(p => p.seq === detailCell.value?.periodNo));
/** 详情弹窗里的可编辑项（C-19：只改教室与备注，上课时间不动） */
const editForm = reactive({ classroomId: '', remark: '', clazzName: '', teacherId: '', major: '' });
/** 全部班级名（基础数据班级列表）：详情弹窗「班级」下拉数据源 */
const clazzNameList = ref<string[]>([]);
/**
 * 班级下拉选项 = 班级主表名单 ∪ 课表里出现过的班级名。
 * ★ 主表登记不全（演示数据大多只存在于课表 target_class 冗余列），只用主表会让
 *   「可选班级」比实际在上课的班级少一大截——用户反馈「只能选一部分」就是这个原因。
 */
const classListOptions = computed(() => {
  const names = new Set<string>(clazzNameList.value);
  for (const o of clazzOptions.value) names.add(o.value);
  return [...names].sort();
});
const detailSaving = ref(false);

/*
 * 详情弹窗教师改为可下拉手选（2026-11-11 · 录音 A2）。
 * 原 `detailTeacher` computed（只读展示 + 「失效条件：允许代课/换教师」）已按该条件移除——
 * 现在教师取 `editForm.teacherId`，与教室/班级同一条保存链路（saveDetail → moveSchedule）。
 */

/** 与原值比对，没改就不让点保存（避免无意义写库） */
const detailDirty = computed(() => {
  const c = detailCell.value;
  if (!c) return false;
  const cur = c.classroomId === undefined || c.classroomId === null ? '' : String(c.classroomId);
  // 2026-11-11：教师恢复可改（录音 A2），dirty 判定必须同步纳入——否则换了老师按钮还是不亮
  const curTeacher = c.teacherId === undefined || c.teacherId === null ? '' : String(c.teacherId);
  return (
    editForm.classroomId !== cur ||
    editForm.remark !== (c.note ?? '') ||
    editForm.clazzName !== (c.clazzName ?? '') ||
    editForm.teacherId !== curTeacher
  );
});

/** 详情弹窗班级选项：按选中专业过滤（专业来自班级主表映射或班级名前缀推断）；未选专业=全部 */
const filteredClassOptions = computed(() => {
  if (!editForm.major) return classListOptions.value;
  return classListOptions.value.filter(n => clazzMajorMap.value[n] === editForm.major || majorOf(n) === editForm.major);
});
/** 切换专业后，已选班级若不属于新专业则清空 */
watch(
  () => editForm.major,
  () => {
    if (editForm.clazzName && editForm.major && !filteredClassOptions.value.includes(editForm.clazzName)) {
      editForm.clazzName = '';
    }
  }
);

function openDetail(cell: ScheduleCell) {
  detailCell.value = cell;
  editForm.classroomId = cell.classroomId === undefined || cell.classroomId === null ? '' : String(cell.classroomId);
  editForm.remark = cell.note ?? '';
  editForm.clazzName = cell.clazzName ?? '';
  editForm.teacherId = cell.teacherId === undefined || cell.teacherId === null ? '' : String(cell.teacherId);
  // 联动初值：优先班级主表映射，映射不到按班级名前缀推断
  editForm.major = (cell.clazzName && clazzMajorMap.value[cell.clazzName]) || (cell.clazzName ? majorOf(cell.clazzName) : '') || '';
  detailVisible.value = true;
  // 每周节数核对（只读提示，补齐靠手动拖）：异步拉取，不阻塞弹窗打开
  if (cell.courseId) void loadWeeklyCheck(cell.courseId);
  else weeklyCheck.value = null;
  // 教师/班级/专业下拉强制刷新：别处（账号/基础数据）刚新增的立即可选（异步补拉，不阻塞弹窗打开）
  teacherList.value = [];
  clazzNameList.value = [];
  clazzMajorMap.value = {};
  majorNames.value = [];
  void loadPickers();
  // 课次调整表单（批次6 B-10）：随弹窗初始化；停课/补课/代课结构化，替代纯 remark 文字
  lessonForm.lessonStatus = (cell.lessonStatus && ['normal', 'canceled', 'makeup'].includes(cell.lessonStatus)
    ? cell.lessonStatus
    : 'normal') as 'normal' | 'canceled' | 'makeup';
  lessonForm.substituteTeacherId = cell.substituteTeacherId ?? '';
  lessonForm.adjustReason = cell.adjustReason ?? '';
}

/* ---------- 课次调整（批次6 B-10，后端 1a3682b5）----------
 * 停课 canceled：行保留、课表标灰+「停课」标，冲突检测让位（该时段教师/教室/班级空闲可另排）；
 * 补课 makeup：补出来的课次标「补课」；恢复正常：后端清空代课与原因。
 * 代课教师与状态独立保存（可与 normal 组合=只换人上课）。 */
const lessonSaving = ref(false);
const lessonForm = reactive({
  lessonStatus: 'normal' as 'normal' | 'canceled' | 'makeup',
  substituteTeacherId: '' as string | number,
  adjustReason: ''
});

function lessonStatusText(cell: ScheduleCell) {
  const parts: string[] = [];
  if (cell.lessonStatus === 'canceled') parts.push('已停课');
  else if (cell.lessonStatus === 'makeup') parts.push('补课');
  if (cell.substituteTeacherName) parts.push(`由 ${cell.substituteTeacherName} 代课`);
  if (cell.adjustReason) parts.push(cell.adjustReason);
  return parts.join(' · ') || '正常';
}

async function saveLessonStatus() {
  if (!detailCell.value) return;
  if (!canLessonStatus.value) {
    ElMessage.warning('当前账号没有课次状态调整的权限（admin:schedules:lessonStatus）');
    return;
  }
  lessonSaving.value = true;
  try {
    await updateLessonStatus(detailCell.value.scheduleId, {
      lessonStatus: lessonForm.lessonStatus,
      substituteTeacherId: lessonForm.lessonStatus === 'canceled' ? null : lessonForm.substituteTeacherId || null,
      adjustReason: lessonForm.adjustReason || null
    });
    // 就地更新弹窗里的行（课表网格由 load(true) 重拉）
    detailCell.value.lessonStatus = lessonForm.lessonStatus;
    detailCell.value.adjustReason = lessonForm.adjustReason || undefined;
    detailCell.value.substituteTeacherId = lessonForm.substituteTeacherId
      ? String(lessonForm.substituteTeacherId)
      : undefined;
    ElMessage.success(
      lessonForm.lessonStatus === 'canceled'
        ? '已停课（课表保留标注，该时段教师/教室已释放）'
        : lessonForm.lessonStatus === 'makeup'
          ? '已标记为补课'
          : '已恢复正常'
    );
    await load(true);
  } catch {
    /* request.ts 已弹后端原话 */
  } finally {
    lessonSaving.value = false;
  }
}

/**
 * 保存课次调整（复用 C-19）。
 * ★ 只改教室 / 备注：上课时间坐标按**原值**回传（后端必填），所以上课时间不变。
 * ★ 改教室可能撞车（同一时间该教室已被别的课占用）⇒ 后端不落库并回 conflict。
 */
async function saveDetail() {
  if (!canUpdate.value) {
    ElMessage.warning('当前账号没有调整课次的权限（admin:schedules:update）');
    return;
  }
  const c = detailCell.value;
  if (!c || !detailDirty.value) return;
  const period = PERIODS.find(p => p.seq === c.periodNo);
  if (!period) {
    ElMessage.warning('该课次节次异常，暂时无法调整');
    return;
  }
  const weekday = c.weekday ?? 1;
  // 撤回快照：保存前的教室/备注/班级/教师原值（detailCell 尚未被写回，c 就是原值）
  const prevBo: ScheduleUpdateBody = {
    classTime: `${dateOf(weekday)} ${period.start}:00`,
    durationMin: period.duration,
    weekday,
    periodNo: period.seq,
    classroomId: c.classroomId ?? undefined,
    remark: c.note ?? '',
    targetClass: c.clazzName ?? '',
    teacherId: c.teacherId ?? undefined
  };
  detailSaving.value = true;
  try {
    const res = await moveSchedule(c.scheduleId, {
      classTime: `${dateOf(weekday)} ${period.start}:00`,
      durationMin: period.duration,
      weekday,
      periodNo: period.seq,
      classroomId: editForm.classroomId || undefined,
      remark: editForm.remark,
      targetClass: editForm.clazzName.trim(),
      teacherId: editForm.teacherId || undefined
    });
    if (res?.conflict) {
      ElMessage.warning(`调整未保存：${res.conflictMsg || '该时段教师、教室或班级已被占用'}`);
      return;
    }
    pushUndo({
      kind: 'edit',
      scheduleId: c.scheduleId,
      label: `调整「${c.courseName ?? '该课次'}」的教室/班级/教师`,
      prev: prevBo
    });
    ElMessage.success('课次已调整');
    detailVisible.value = false;
  } catch {
    /* 请求层已弹提示 */
  } finally {
    detailSaving.value = false;
  }
  await load(true);
}

/* ---------- 新增课次（C-17 真接口） ---------- */
const createVisible = ref(false);
const saving = ref(false);
/** termId（2026-11-09 A4）：排课归属学期，必选。放在 form 里而不是直接读页面筛选，
 *  是因为「排到哪个学期」与「现在看哪个学期」是两件事，用户必须能分别控制。 */
const form = reactive({ termId: '', courseId: '', teacherId: '', classroomId: '', clazzName: '', weekday: 1, periodNo: 1 });
/**
 * 「课程配置」模式下的**多班级**（2026-11-23）。
 *
 * 与 `form.clazzName` 的分工（别混）：
 * - 拖拽/点格子建课次 = 排一节具体的课，课次只能落在一个班上 ⇒ 仍用单值 `clazzName`；
 * - 课程配置 = 定义这门课给哪些班开。业主 11-16 定案「一门课只允许一条配置」，
 *   所以「三个班一起上」只能靠一条配置里多选班级（合班上课），原先这里只有单选下拉，
 *   已配好的课没有任何入口把第二个班加进来。
 */
const formClazzNames = ref<string[]>([]);
/**
 * 当前弹窗所选课程是否**选修**（2026-12-01 业主口径：「选修课的课程配置不该显示班级」）。
 *
 * 选修课不隶属某个行政班：它面向的是可报名范围，不是某个班的固定课表，
 * 所以「上课班级」这项在配置里不露面。库里已登记的 target_classes **不动**，
 * 保存时也照旧只在「用户真的改过」才提交（隐藏 ⇒ 不会改 ⇒ 不会被清空）。
 * 用 `natureOfCourse` 而不是直接读 courseType：课程软删/旧包缺字段时统一按必修处理，
 * 宁可多显示一项，也不让选修课借「性质判不出来」溜过去。
 */
const cfgElective = computed(() => natureOfCourse(form.courseId) === 'elective');
const createTitle = ref('新增课次');
/** 打开弹窗时落点是否已定（从课表格子拖进来/点进来）：已定则节次沿用格子，不做自动分配（2026-11-17） */
const createPresetCell = ref(false);
/**
 * 拖拽排课弹窗「高级设置」展开态（2026-11-23）。
 *
 * 业主口径：在课表格子里点「+」，要做的只有一件事——选是哪门课。教师、班级是排课上下文，
 * 页头筛过、或课程的开课记录里已经定了，不该每建一节课次再选一遍。
 * 所以拖拽模式下默认只露「课程」，教师/班级/教室/周次全部收进这里，需要改时再展开。
 */
const advancedOpen = ref(false);
/** 新增课次弹窗里的「上课班级」下拉，@opened 时把焦点直接放到这个必填项 */
const clazzSelRef = ref<{ focus?: () => void } | null>(null);
let focusClazzOnOpen = false;
const courseList = ref<{ value: string; label: string }[]>([]);
/** 新增课次弹窗「删除课程」按钮上显示的课程名（按当前选中项反查） */
const selectedCourseName = computed(
  () => courseList.value.find(o => o.value === form.courseId)?.label || '该课程'
);
const teacherList = ref<{ value: string; label: string }[]>([]);
/** 拖动/点击课程卡进来时，记录来源课程，用于自动预选授课教师 */
const presetCourseId = ref('');
/**
 * 从池子里某个**教学班卡片**点进来时记录它的 offeringId（2026-11-23）。
 * 一门课多个教学班时，卡片上点谁就该编辑谁：课程配置弹窗默认选中这条，
 * 拖拽排课模式则按它的教师/班级预填，而不是永远取第一条。
 */
const presetOfferingId = ref('');

/**
 * 新增弹窗的课程选项（2026-11-11 放开认证前置 · 录音 A3）。
 *
 * 原口径（2026-10-29）：只列**已通过三重认证**的课，未认证的课连下拉都进不来。
 * 会议录音 A3 明确否掉：
 *   「排课是排课，你上传视频只是老师的一个人的内容……那这里就是有冲突的」
 * ⇒ 排课不再被认证状态拦住，课程照常可选。
 * ★ 2026-11-17：认证角标整体退役（2026-11-16 取消审核），下拉不再带「（未认证）」后缀。 */
const selectionCourseOptions = computed(() =>
  courseList.value.map(o => ({
    value: o.value,
    label: o.label
  }))
);

/**
 * 手动排课表单里「所选课程的排课节奏配置状态」（2026-11-16）。
 * ★ 用途只有一个：**告知**，绝不阻断。业主口径是「未配置的课也要能手动排」——
 *   `schedule_configured` 只决定后端自动排课（auto-arrange）是否按周铺课，
 *   `AdminScheduleServiceImpl.doCreate` 只校验 courseId / teacherId / classTime / durationMin / 周号，
 *   **不校验排课设置**。所以这里给一行中性提示，而不是禁用「保存课次」。
 */
const createCourseCfg = computed<CfgVerdict | null>(() => {
  const c = form.courseId ? courseById.value.get(String(form.courseId)) : undefined;
  return c ? cfgVerdictOf(c) : null;
});

/** 拖拽排课弹窗收起高级设置时，摘要行里显示的教师名（下拉里查不到就退回裸 ID，别显示空白） */
const createTeacherLabel = computed(() => {
  const v = String(form.teacherId || '');
  if (!v) return '未指定';
  return teacherOptions.value.find(o => String(o.value) === v)?.label || `教师 #${v}`;
});

/** 该课排课设置里的「每周节数」（2026-11-23 业主反馈「设置 32 课时这里却对不上」）：
 *  拖一次格子只排 1 节/周，若课程配置是每周 2 节，总节次自然只有配置的一半。
 *  用它把差距直接说出来，别让人自己算。取不到（旧数据/未配置）返回 0，不提示。 */
const createCfgWeekLessons = computed(() => {
  const offs = offeringByCourse.value[String(form.courseId || '')];
  const v = Number(offs?.[0]?.lessonsPerWeek ?? 0);
  return Number.isFinite(v) && v > 0 ? v : 0;
});
/** 摘要行的落点：周几 + 第几节（落点来自格子，用户点完就不该再需要确认一次） */
const createSlotLabel = computed(() => {
  const p = PERIODS.find(x => x.seq === form.periodNo);
  return `周${CN[form.weekday - 1] ?? ''} ${p?.label ?? ''}`.trim();
});

/** 课程自带的授课教师——只作**默认值**，不再是唯一可选值（2026-11-11） */
const autoTeacherId = computed(() => {
  const hit = form.courseId ? courseById.value.get(String(form.courseId)) : undefined;
  return hit?.teacherId ? String(hit.teacherId) : '';
});

/**
 * 选课带出默认教师（2026-11-11 改口径）。
 *
 * 原逻辑（2026-10-29）：教师**只读**，固定 = 课程接口返回的 teacherId/teacherName，不提供手选。
 * 依据是"选了课老师就定了"。会议录音 A2 明确否掉这条路：
 *   「老是自动带出都是有问题的啊，这里要支持选老师」「排课一定是我所有老师我都可以选」
 * ⇒ 现在只把课程认证教师当**默认值**填进去，用户可改选任意教师；
 *   课程没有认证教师时**保留**用户已选的人（原先会清空，等于把用户的选择吞掉）。
 *
 * 后端侧已核对：`AdminScheduleServiceImpl.doCreate` 只校验 teacherId 非空，
 * 冲突检测也按 teacherId 独立判三维（教师/教室/班级），不存在"必须是课程认证人"的约束。
 */
watch(
  () => form.courseId,
  () => {
    // 换课：上一次自动带出的班级不能留在新课程上（否则会把 A 班的课排到 B 班）；
    // 人工改过的班级（≠ prefilledClazz）保留，尊重用户当次的选择。
    if (prefilledClazz && form.clazzName === prefilledClazz) {
      form.clazzName = '';
      prefilledClazz = '';
    }
    if (autoTeacherId.value) {
      form.teacherId = autoTeacherId.value;
    } else if (!form.courseId) {
      form.teacherId = '';
    }
    // 选课变了就重圈候选教师（2026-11-12，见 loadCapabilityTeachers）
    void loadCapabilityTeachers(form.courseId);
    // 换课 ⇒ 周次上限跟着该课开课记录走（2026-11-23，见 loadCourseWeekWindow）
    void loadCourseWeekWindow(form.courseId);
    // 拖拽模式下换课：重新按该课的开课记录补教师与班级（点格子进来时课程是空的，选完才拿得到）。
    // 仍是「从某张教学班卡片进来」的那门课 ⇒ 按那张卡的配置预填；用户改选了别的课就不带 offering。
    void prefillTeachingForCell(
      form.courseId,
      String(form.courseId) === String(presetCourseId.value) ? presetOfferingId.value : ''
    );
    // 「课程配置」模式：查该课是否已有配置（有 ⇒ 只能更新节奏，教师/班级只读展示）
    void loadConfigOffering();
  }
);

/* ========== 「课程配置」模式（2026-11-17 业主终口径，2026-11-23 扩展为多教学班）==========
 * 手动打开（非拖拽）的弹窗 = 纯配置入口：只写 course_offering（教师/班级/周范围/每周节数/总课时），
 * **不创建任何课次**——「选了星期就自动进课表」被业主否掉，课表时间全部由
 * 「自动排课」（或把待排课程拖进格子）生成。
 *
 * ★ 2026-11-23 放宽「一门课只允许一条配置」：业主提出「三个班要上」「同一门课两个老师各带一个班」，
 *   一条配置只有一个 teacher_id，撑不住这两类需求。改为**一门课可有多条教学班配置**：
 *   每条 = 教师 + 班级（可多选，多选即合班）+ 独立节奏，各自独立排课。
 *   池子/配置体检本来就是按多条 offering 遍历的，只有这个弹窗原先写死取 list[0]。 */
const configOffering = ref<OfferingBrief | null>(null);
/** 该课程全部教学班配置（弹窗顶部供切换/新增）；空数组 = 这门课还没配过 */
const configOfferings = ref<OfferingBrief[]>([]);
const configExisting = ref(false);
/**
 * 已有配置的「教师/班级」初始快照（2026-11-19）。
 *
 * 有了它才能只提交**真正改过的**字段：后端把「不传 clazzIds」解读为不改、
 * 「传 []」解读为改成不绑班级，若每次保存都无脑带上现值，一旦回填没命中
 * （班级重名/未加载完）就会把班级误清空。
 */
const configSnapshot = ref<{ teacherId: string; clazzName: string; clazzNames: string[] }>({
  teacherId: '',
  clazzName: '',
  clazzNames: []
});
/** 把一条教学班配置回填到表单（教师 / 班级 / 节奏）。切换教学班与首次加载共用一处，避免两套口径。 */
async function applyOfferingToForm(o: OfferingBrief) {
  // 教师/班级是多值回填：切班时必须覆盖，不能像以前那样「已有值就不动」，否则会带着上一条的教师
  form.teacherId = o.teacherId ? String(o.teacherId) : '';
  const tcs = (Array.isArray(o.targetClasses) ? o.targetClasses : [])
    .map(x => String(x ?? '').trim())
    .filter(x => !isNoClazzName(x));
  formClazzNames.value = [...tcs];
  form.clazzName = tcs[0] ?? '';
  configSnapshot.value = {
    teacherId: String(form.teacherId || ''),
    clazzName: String(form.clazzName || ''),
    clazzNames: [...tcs]
  };
  // 节奏回填：让用户看到现在存的是什么再改
  // ★ 回填期间暂停「结束周按学时派生」（cfgBackfilling）：先把起始周/每周节数还原成
  //   库里现值，结束周等暂停解除后统一对齐派生值——学时固定后结束周没有自由度，
  //   库里可能存着旧口径（手填总课时时代）的宽窗口，展示的应是当下口径算出的窗口。
  cfgBackfilling.value = true;
  repeatForm.weekFrom = Number(o.weekFrom ?? 1);
  repeatForm.weekly = Math.max(1, Number(o.lessonsPerWeek ?? 1));
  // 逐节单双周回填（2026-11-27）：库里存的是逗号串（all,even），第 i 项 = 每周第 i 节
  cfgPatterns.value = patternsOf(repeatForm.weekly, String(o.weekPatterns ?? '').split(','));
  repeatForm.weekTo = Math.min(createWeekMax.value, repeatForm.weekFrom + Number(o.weekCount ?? 1) - 1);
  if (o.totalLessons) repeatForm.total = Number(o.totalLessons);
  await nextTick();
  cfgBackfilling.value = false;
  // 学时固定 ⇒ 结束周 = 起始周 + ⌈⌈学时÷2⌉ ÷ 每周节数⌉ − 1（课程没填学时时保持回填值）
  if (cfgHoursKnown.value) repeatForm.weekTo = cfgWeekTo.value;
}

async function loadConfigOffering() {
  configOffering.value = null;
  configExisting.value = false;
  configOfferings.value = [];
  configSnapshot.value = { teacherId: '', clazzName: '', clazzNames: [] };
  formClazzNames.value = [];
  // 学时输入框以课程总览现值起算（换课后重置，不带上一门课的输入）
  cfgHoursInput.value = cfgOverviewHours.value || null;
  // 逐节单双周也随课程/教学班重来，避免把上一门课的节奏带过来
  cfgPatterns.value = [];
  if (!form.courseId || createPresetCell.value) return;
  try {
    const list = (await listCourseOfferings(form.courseId)) ?? [];
    configOfferings.value = list;
    if (list.length) {
      // 默认编辑第一条；从某个教学班卡片点进来的（presetOfferingId）则直接选中那一条，
      // 其余教学班仍可在弹窗顶部切换（2026-11-23）
      const prefer = presetOfferingId.value
        ? list.find(o => String(o.offeringId) === String(presetOfferingId.value))
        : undefined;
      const pick = prefer ?? list[0];
      configOffering.value = pick;
      configExisting.value = true;
      await applyOfferingToForm(pick);
    }
  } catch {
    /* 查询失败按无配置处理，保存时后端会把重复配置的 40902 拦出来 */
  } finally {
    // 查询失败/回填中断也要解除暂停，否则整块联动就此失效
    cfgBackfilling.value = false;
  }
}

/** 切换到另一条教学班配置（同一门课的另一个教师/班级组合） */
async function selectConfigOffering(o: OfferingBrief) {
  if (String(o.offeringId) === String(configOffering.value?.offeringId)) return;
  configOffering.value = o;
  configExisting.value = true;
  await applyOfferingToForm(o);
}

/** 新增教学班：清掉教师/班级与节奏快照，保存时走 createOffering 建第二条配置 */
function startNewConfigOffering() {
  configOffering.value = null;
  configExisting.value = false;
  configSnapshot.value = { teacherId: '', clazzName: '', clazzNames: [] };
  formClazzNames.value = [];
  form.clazzName = '';
  form.teacherId = '';
  // 新教学班的节奏从「每周」起步，不继承上一条的隔周方案
  cfgPatterns.value = patternsOf(cfgPerWeek.value);
}

/** 「课程配置」保存（2026-11-17 业主终口径）：只存配置不进课表。 */
async function submitConfigOnly() {
  if (!form.termId) {
    ElMessage.warning('请先选择学期');
    return;
  }
  if (createWeekRangeError.value) {
    ElMessage.warning(createWeekRangeError.value);
    return;
  }
  // 2026-11-20：学时可编辑——没填/清空算不出节次与结束周，先拦
  if (!cfgHoursKnown.value) {
    ElMessage.warning('请填写学时（1 节次 = 2 学时），否则算不出结束周');
    return;
  }
  // 课程配置模式：节次铺不进学期窗口（每周节数太少/起始周太靠后）说明撞到学期/教学周上限，
  // 存下去会变成「配置说 24 节次、实际只能排 18 节次」，这里直接拦住。
  // 放在「选课/选教师」之前：这是纯节奏问题，先让用户把节奏调对，别再依次报一串必填。
  // 单双周配错时先拦（2026-11-30）：两边都没排满每周节次的话，后端会把短的方案补齐成 all，
  // 排出来的节数和用户填的不是一回事——不能让它先落库。
  if (cfgParityError.value) {
    ElMessage.warning(`单双周没配好：${cfgParityError.value}`);
    return;
  }
  if (cfgOverflowLessons.value > 0) {
    ElMessage.warning(
      `本课 ${cfgCourseHours.value} 学时（${cfgLessonCount.value} 节次）在本学期排不下：第 ${repeatForm.weekFrom}~${cfgWeekTo.value} 周最多 ${cfgWindowCapacity.value} 节次，还差 ${cfgOverflowLessons.value} 节次——请加大每周节数、把隔周节次改回「每周」，或把起始周提前`
    );
    return;
  }
  if (!form.courseId) {
    ElMessage.warning('请选择课程');
    return;
  }
  if (!form.teacherId) {
    ElMessage.warning('请选择授课教师（教师必选，班级可不选）');
    return;
  }
  const weekCount = Math.max(1, cfgWeekTo.value - repeatForm.weekFrom + 1);
  const lessonsPerWeek = Math.max(1, repeatForm.weekly);
  saving.value = true;
  let hoursSynced = false;
  try {
    // 学时改了 ⇒ 先同步回课程总览（2026-11-20 业主：更改学时并排课之后总览那边也要改）。
    // 放在配置保存之前：同步失败就整体中止，避免出现「配置按新学时、总览还是旧学时」的劈叉。
    if (cfgCourseHours.value !== cfgOverviewHours.value) {
      const row = courseById.value.get(String(form.courseId));
      // updateCourse 必填 courseNo/courseName —— 池子没加载完就拦下，别发一个残缺请求
      if (!row?.courseNo || !row.courseName) {
        ElMessage.warning('课程数据未加载完成，请刷新页面后重试');
        saving.value = false;
        return;
      }
      await updateCourse(form.courseId, {
        courseNo: row.courseNo,
        courseName: row.courseName,
        major: row.major,
        credit: row.credit ?? undefined,
        hours: cfgCourseHours.value,
        courseType: row.courseType ?? undefined
      });
      // 池子就地更新（courseById 由 poolCourses 派生），别处引用学时（如配置体检）立即看到新值
      if (row) row.hours = cfgCourseHours.value;
      hoursSynced = true;
    }
    // 配置模式的班级是多选（合班上课）：一次解析成 id 列表。解析不到说明班级下拉还没加载完，
    // 直接中止而不是「静默把没解析到的班丢掉」——那会让用户以为三个班都配上了。
    // ★ 2026-12-01：选修课不显示班级（cfgElective），这里也就不解析——否则库里若有已删/改名的班级，
    //   用户什么都没动却会被「班级数据未加载完成」拦下来，存不了节奏。
    const cfgClazzIds: string[] = [];
    if (!cfgElective.value) {
      for (const n of formClazzNames.value) {
        const cid = clazzIdByName.value[n];
        if (!cid) {
          ElMessage.warning(`班级「${n}」数据未加载完成，请刷新页面后重试`);
          saving.value = false;
          return;
        }
        cfgClazzIds.push(String(cid));
      }
    }
    let offeringId = configOffering.value?.offeringId;
    if (!offeringId) {
      const res = await createOffering(form.courseId, {
        termId: form.termId,
        teacherId: form.teacherId,
        clazzIds: cfgClazzIds.length ? cfgClazzIds : undefined,
        weekCount
      });
      offeringId = res.offeringId;
    }
    // 2026-11-19：已有配置时教师/班级也能改，但**只提交真正改过的字段**——
    // 不传=不改，clazzIds:[]=改成不绑班级，无脑带现值会把班级误清空。
    const payload: {
      weekFrom: number;
      weekCount: number;
      lessonsPerWeek: number;
      totalLessons?: number | null;
      weekPatterns?: Array<'all' | 'odd' | 'even'>;
      teacherId?: string;
      clazzIds?: string[];
    } = {
      weekFrom: repeatForm.weekFrom,
      weekCount,
      lessonsPerWeek,
      // 逐节单双周（2026-11-27）：长度按每周节数归一，全「每周」也照传——业主在这个弹窗里改过的节奏要落库，
      // 否则「单周 1 节 / 双周 2 节」只存在于课程总览那条入口，排课这边保存一次就被覆盖回每周。
      weekPatterns: normalizeCfgPatterns(lessonsPerWeek),
      // 2026-11-20：总节次 = ⌈课程学时 ÷ 2⌉（学时来自课程总览，只读），不再取用户手填值
      totalLessons: cfgLessonCount.value
    };
    if (configExisting.value) {
      const teacherNow = String(form.teacherId || '');
      if (teacherNow && teacherNow !== configSnapshot.value.teacherId) {
        payload.teacherId = teacherNow;
      }
      // 班级按**集合**比对：后端回填顺序是 clazz_id 升序，用户在末尾追加一个班时顺序不同但集合相同，
      // 用串比较会误判成「改过」而多发一次同步课次的请求。
      const snapClazz = configSnapshot.value.clazzNames ?? [];
      const nowClazz = [...formClazzNames.value];
      const sameClazz =
        snapClazz.length === nowClazz.length &&
        [...snapClazz].sort().join('\u0001') === [...nowClazz].sort().join('\u0001');
      if (!sameClazz) {
        payload.clazzIds = nowClazz.length ? cfgClazzIds : []; // [] = 明确的「改成不绑班级」
      }
    }
    await updateOfferingScheduleConfig(offeringId!, payload);
    // 这门课的配置变了 ⇒ 池子「已配置/缺教师/缺班级」判定要重算，直接写入最新值
    try {
      const fresh = (await listCourseOfferings(form.courseId)) as OfferingBrief[];
      offeringByCourse.value = { ...offeringByCourse.value, [String(form.courseId)]: fresh };
      // 教学班列表同步刷新：新增的那条要立刻出现在切换区，否则连续保存会以为没成功而重复建
      configOfferings.value = fresh ?? [];
      const keep = configOfferings.value.find(o => String(o.offeringId) === String(offeringId));
      if (keep) {
        configOffering.value = keep;
        configExisting.value = true;
      }
    } catch {
      /* 刷新失败不阻断，下次进池子会重拉 */
    }
    createVisible.value = false;
    const teachingTouched = !!(payload.teacherId || payload.clazzIds);
    ElMessage.success(
      configExisting.value
        ? `配置已更新（第 ${repeatForm.weekFrom}~${repeatForm.weekTo} 周 · ${cfgRhythmText(lessonsPerWeek)}）${
            hoursSynced ? '；学时已同步到课程总览' : ''
          }${teachingTouched ? '；教师/班级变更已同步到已排课次' : ''}`
        : `课程配置已保存${hoursSynced ? '；学时已同步到课程总览' : ''}`
    );
  } catch {
    /* 请求层已弹后端原话（40902 重复配置 / 422 等） */
  } finally {
    saving.value = false;
  }
}

/**
 * 新建课次：教师候选按「该课程的授课资格」收口（2026-11-12）。
 * 录音原话：「他会把一个上英语的排去上数学，是不是但是逻辑说不通的」
 * —— 此前下拉是全量教师、与课程无关，自动排课又硬卡资格，两头口径不一致。
 *
 * 规则（三条兜底，保证任何一条坏掉都不堵排课）：
 *   ① 选了课程且有资格行 ⇒ 只列有资格的教师；
 *   ② 没选课程 / 教材无资格行（空集合）⇒ 退化为全量；
 *   ③ 端点不可用或缺权限点 ⇒ 退化为全量，不弹错。
 * 另给「显示全部教师」勾选框，保留 11-11「这里要支持选老师」的自由度。
 */
const capTeacherIds = ref<Set<string> | null>(null);
const capTeacherLoading = ref(false);
const showAllTeachers = ref(false);
/** 由「该课程唯一有资格教师」自动带出的那个 id（仅用于在下拉下方说明来由，不参与保存逻辑） */
const capAutoTeacherId = ref('');
let capTeacherSeq = 0;
async function loadCapabilityTeachers(courseId: string) {
  const my = ++capTeacherSeq;
  capAutoTeacherId.value = '';
  if (!courseId) {
    capTeacherIds.value = null;
    return;
  }
  capTeacherLoading.value = true;
  try {
    const rows = await getCourseCapabilityTeachers(courseId);
    if (my !== capTeacherSeq) return;
    const list = rows ?? [];
    capTeacherIds.value = list.length ? new Set(list.map(r => String(r.teacherId))) : null;
    // 唯一有资格的教师 ⇒ 直接带出（2026-11-26 业主反馈「未配置的课点进去怎么还要选教师」）。
    // 这门课只有一个人能上，再让用户点开下拉、从一行里挑同一个人，纯属多一次操作；
    // 有多位候选时仍然留空——那才是真的需要人来定。
    // 只填「下拉里确实存在的人」：教师列表还没拉到、或该 id 不是 teacher 角色时不要填，
    // 否则 el-select 会把裸 ID 显示出来（见 addMissingOfferingTeachers 的注释）。
    if (capTeacherIds.value?.size === 1 && !form.teacherId) {
      const only = [...capTeacherIds.value][0];
      if (teacherList.value.some(t => String(t.value) === only)) {
        form.teacherId = only;
        capAutoTeacherId.value = only;
      }
    }
  } catch {
    if (my !== capTeacherSeq) return;
    capTeacherIds.value = null;
  } finally {
    if (my === capTeacherSeq) capTeacherLoading.value = false;
  }
}
const createTeacherOptions = computed(() => {
  if (showAllTeachers.value || !capTeacherIds.value) return teacherOptions.value;
  return teacherOptions.value.filter(o => capTeacherIds.value!.has(String(o.value)));
});

async function loadPickers() {
  if (!courseList.value.length) {
    try {
      const res = await listCoursePool(filters.schoolId || undefined);
      poolCourses.value = res?.list ?? [];
      // T-01 后教师只在开课记录上：补一轮再合并，否则待排签全是「未指定教师」、
      // 选课也带不出默认教师（课程行已不含 teacherId，见 loadOfferingTeachers 注释）
      await loadOfferingTeachers(poolCourses.value);
      mergeOfferingTeachers();
      courseList.value = poolCourses.value
        .map(c => ({ value: String(c.courseId), label: c.courseName || String(c.courseId) }))
        .filter(o => o.value);
    } catch {
      /* 已在请求层提示 */
    }
  }
  if (!teacherList.value.length) {
    try {
      const res = await listUsers({ roleKey: 'teacher', page: 1, pageSize: 100 });
      teacherList.value = (res?.list ?? []).map(u => ({
        value: String(u.userId),
        label: u.nickName || u.username
      }));
    } catch {
      /* 已在请求层提示 */
    }
  }
  // 课程池与教师下拉都到位后再补：开课记录里的教师若不在 roleKey=teacher 名单内，
  // 不补进下拉的话 el-select 会把值原样显示成裸 ID（实测显示成「1」）
  syncTeacherOptionsFromOfferings();
  if (!terms.value.length) {
    try {
      const res = await listTerms({ page: 1, pageSize: 50 });
      terms.value = (res?.list ?? [])
        .filter(t => t.termId !== undefined)
        .map(t => ({
          termId: t.termId as string,
          name: t.name || String(t.termId),
          startDate: t.startDate,
          endDate: t.endDate
        }));
      // ⛔ 不再默认选中「当前学期」（2026-10-20 实测）：演示数据的课次 term_id 为 NULL，
      // 后端按 termId 过滤会把它们**全部筛掉**（带任何 termId 查询都返回 0 行）⇒ 课表整页空白。
      // 默认「全部学期」，让用户显式选学期；selected 后若为空见模板里的空态提示。
      // 记录当前学期：池子「已排」判定在「全部学期」视图下按它收口
      const curTerm = res?.list?.find(t => t.isCurrent === 1) ?? res?.list?.[0];
      currentTermId.value = curTerm?.termId !== undefined ? String(curTerm.termId) : '';
      // ★ 2026-11-12：恢复「默认锁当前学期」。
      //   10-20 撤掉它的阻塞条件是「演示数据 term_id 为 NULL ⇒ 带 termId 查必空」；
      //   T-00a 已把 schedule.offering_id 全量回填（实测 9/9 行有 offering，offering.term_id 全 = 当前学期），
      //   该条件已消失。不锁学期的代价是**跨学期课次同屏**，正是录音里「排课中课程混乱」的观感来源。
      //   仍保留「全部学期」空选项：想跨学期看，手动切回即可。
      if (curTerm?.termId !== undefined && !filters.termId) {
        filters.termId = String(curTerm.termId);
      }
    } catch {
      /* 已在请求层提示 */
    }
  }
  if (!schools.value.length) {
    try {
      const res = await listSchools({ page: 1, pageSize: 50 });
      schools.value = (res?.list ?? [])
        .filter(s => s.schoolId !== undefined)
        .map(s => ({ schoolId: s.schoolId as string, name: s.name || String(s.schoolId) }));
    } catch {
      /* 已在请求层提示 */
    }
  }
  // 教学周全局设置（只取一次）：拿到就用它当「铺满整学期」的周数，拿不到保留 null 走历史兜底
  if (teachingWeekCount.value === null) {
    try {
      const tw = await getTeachingWeek();
      const n = Number(tw?.weekCount);
      if (Number.isFinite(n) && n >= 1 && n <= 30) teachingWeekCount.value = n;
    } catch {
      /* 端点未上线 / 缺权限点 ⇒ 不打扰用户，兜底值照旧 */
    }
  }
  if (!classroomList.value.length) {
    try {
      const res = await listClassrooms({ page: 1, pageSize: 200 });
      classroomsAll.value = res?.list ?? [];
      classroomList.value = classroomsAll.value.map(r => ({
        value: String(r.classroomId),
        label: r.name || String(r.classroomId)
      }));
    } catch {
      /* 已在请求层提示 */
    }
  }
  if (!Object.keys(clazzMajorMap.value).length || !majorNames.value.length) {
    try {
      const [clsRes, majRes] = await Promise.all([listClasses({ page: 1, pageSize: 200 }), listMajors({ page: 1, pageSize: 100 })]);
      const map: Record<string, string> = {};
      const names: string[] = [];
      for (const c of clsRes?.list ?? []) {
        if (c.clazzName) names.push(c.clazzName);
        if (c.clazzName && c.majorName) map[c.clazzName] = c.majorName;
      }
      clazzNameList.value = names;
      clazzMajorMap.value = map;
      /** 班级名 → 主表 clazzId（按班成池 B-9 需要主键定位；主表没登记的班级进不了按班排课） */
      const ids: Record<string, string> = {};
      for (const c of clsRes?.list ?? []) {
        if (c.clazzName && c.clazzId) ids[c.clazzName] = String(c.clazzId);
      }
      clazzIdByName.value = ids;
      majorNames.value = (majRes?.list ?? []).map(m => m.name || '').filter(Boolean);
    } catch {
      /* 已在请求层提示 */
    }
  }
}

/** 上一次由开课记录自动带出的班级名：换课时据此区分「自动填的」与「人工选的」 */
let prefilledClazz = '';

/**
 * 拖拽排课（点格子「+」/ 拖入）时把教师与班级先填好（2026-11-23）。
 * 取值优先级：
 *   ① 页头筛选的教师/班级——用户眼前正在看谁，默认要排的就是谁；
 *   ② 该课程的开课记录（`course_offering.teacher_id` / `target_classes`）——课程的既定授课安排；
 *   ③ 兜底交给 `watch(form.courseId)` 按课程带出的默认教师。
 * 三步都取不到（课程没登记、页头也没筛）就留空，保存时再展开高级设置让人补，不在这里瞎猜。
 */
async function prefillTeachingForCell(courseId: string, offeringId = '') {
  if (!createPresetCell.value) return;
  if (filters.teacherId && !form.teacherId) form.teacherId = filters.teacherId;
  if (filters.clazzName && !form.clazzName.trim()) form.clazzName = filters.clazzName;
  const key = String(courseId || '');
  if (!key) return;
  let offs = offeringByCourse.value[key];
  if (!offs) {
    try {
      offs = ((await listCourseOfferings(key)) ?? []) as OfferingBrief[];
      offeringByCourse.value = { ...offeringByCourse.value, [key]: offs };
    } catch {
      offs = []; // 旧包/缺权限：保持空，不阻断打开弹窗
    }
  }
  // 异步回来时用户可能已经改选课程/已关闭弹窗 ⇒ 只在课程未变时写回
  if (String(form.courseId || '') !== key) return;
  // 点空格/拖入且用户没指定教室 ⇒ 按落点自动配一间（2026-12-01，见 autoPickRoom）
  const fillRoom = (count?: number | null) => {
    if (!createPresetCell.value || form.classroomId || !classroomsAll.value.length) return;
    const id = autoPickRoom(form.weekday, form.periodNo, Number(count ?? 0) || 0);
    if (!id) return;
    form.classroomId = id;
    autoPickedRoom.value = id;
  };
  // 指定了教学班（从某张卡点/拖进来）⇒ 用它自己的教师与班级，而不是永远第一条
  const picked = offeringId ? offs?.find(o => String(o.offeringId) === String(offeringId)) : undefined;
  if (picked) {
    if (picked.teacherId) form.teacherId = String(picked.teacherId);
    const own = picked.targetClasses?.[0];
    if (own) form.clazzName = prefilledClazz = own;
    fillRoom(picked.studentCount);
    return;
  }
  const first = offs?.[0];
  if (!form.teacherId && first?.teacherId) form.teacherId = String(first.teacherId);
  const tc = first?.targetClasses?.[0];
  if (!form.clazzName.trim() && tc) form.clazzName = prefilledClazz = tc;
  fillRoom(first?.studentCount);
}

/** 换星期/节次后重配教室：只重配「上次自动挑的」那一间，用户手动选过的房间不覆盖 */
watch([() => form.weekday, () => form.periodNo], ([wd, pn]) => {
  if (!createPresetCell.value || !autoPickedRoom.value) return;
  if (form.classroomId !== autoPickedRoom.value) return;
  const id = autoPickRoom(Number(wd) || 1, Number(pn) || 1, createStudentCount.value);
  form.classroomId = id;
  autoPickedRoom.value = id;
});

/**
 * 打开新增课次弹窗。
 * @param weekday / periodNo 拖放或点空白格时有值（预填）；从课程卡点击进入时为 null（弹窗内自选）
 * @param preset  预选字段（拖动排课会带上 courseId；从某个教学班卡片进入时带 offeringId）
 */
async function openCreate(
  weekday: number | null,
  periodNo: number | null,
  preset: { courseId?: string; classroomId?: string; offeringId?: string } = {}
) {
  // 权限闸：点空白格、待排池「+」、拖入新课程都会走到这里，统一在此拦（2026-11-15）
  if (!canCreate.value) {
    ElMessage.warning('当前账号没有新建课次的权限（admin:schedules:create）');
    return;
  }
  // 课程/教师/班级下拉强制刷新：别处（基础数据/审核/账号）刚新增的无需刷新页面即可选到
  courseList.value = [];
  poolCourses.value = [];
  // ★ 这里**不清** offeringByCourse：点签/点空格只是打开表单，开课记录（教师、人数）不会因此变化。
  //   清了会让每次开窗都重打一轮 offerings（实测 21 门课 × 每次开窗）。真正需要刷新的两处
  //   （保存课次后、打开待排池面板）已各自清缓存。
  teacherList.value = [];
  clazzNameList.value = [];
  clazzMajorMap.value = {};
  majorNames.value = [];
  await loadPickers();
  form.classroomId = preset.classroomId ?? '';
  autoPickedRoom.value = '';
  form.clazzName = filters.clazzName || '';
  prefilledClazz = '';
  form.weekday = weekday ?? 1;
  form.periodNo = periodNo ?? 1;
  // 学期默认取当前浏览学期（省一次点击），用户可改；未选则「确定」不可点（A4：不接受隐式归属）
  form.termId = String(filters.termId || currentTermId.value || '');
  // 拖拽排课默认收起高级设置（2026-11-23）；学期没定下来时不收起——否则保存被拦在看不见的字段上
  advancedOpen.value = false;
  // 上一门课的开课周窗口不能带进这次弹窗：默认结束周会按它收窄，看着像「怎么只排到 16 周」
  courseWeekWindow.value = null;
  // 周次区间默认整学期：起点第 1 周、结束周 = 该学期真实周数（#11 上限跟学期走）
  repeatForm.weekFrom = 1;
  repeatForm.weekTo = defaultWeekTo.value;
  // 每周多节：额外节位给个顺手默认（第 2 节默认排到下一工作日、同时段）
  for (const s of extraSlots) {
    s.weekday = form.weekday >= 5 ? 1 : form.weekday + 1;
    s.periodNo = form.periodNo;
  }
  presetCourseId.value = preset.courseId ?? '';
  // 从某个教学班卡片进来：记住是哪条配置（弹窗默认选中它、拖拽模式按它的教师/班级预填）
  presetOfferingId.value = preset.offeringId ?? '';
  form.courseId = preset.courseId ?? '';
  // 每次开窗重置「显示全部教师」：上一门课勾过的宽集不该带进下一门课
  showAllTeachers.value = false;

  // 拖动排课：教师/班级按「页头筛选 → 该课开课记录 → 课程默认教师」预填（见 prefillTeachingForCell）
  form.teacherId = filters.teacherId || '';

  const period = PERIODS.find(x => x.seq === periodNo);
  // 2026-11-17 业主口径：这个弹窗就是「课程配置」——上课时间（第几节 + 具体时段）不在这里选，
  // 由系统自动分配空位；只有从格子拖进来/点进来时落点已定，才沿用格子坐标。
  createPresetCell.value = weekday != null && periodNo != null;
  // 课程配置模式：每周节次按默认 1 起算 —— 弹窗是复用的，不清会带着上一门课的节奏进来；
  // 学时来自课程总览（只读），结束周由「学时派生」统一算，不在这里赋值。
  // 拖拽模式同样归 1（2026-11-23）：高级设置默认收起时，上周留下的「每周 3 节」会静默生效，
  // 用户只看到「选了门课怎么排进 3 节」，展开高级设置可再改。
  repeatForm.weekly = 1;
  // 重复方式同样归位「每周」：单双周也是上次留下的，收起时看不见却会生效
  if (createPresetCell.value) repeatForm.mode = 'all';
  if (!createPresetCell.value) {
    repeatForm.total = Math.max(1, repeatForm.weekTo - repeatForm.weekFrom + 1);
  }
  // 必须在 createPresetCell 定下来之后调用：拖拽模式把总课时同步成满额，
  // 配置模式按固定学时重算结束周（学时未知时不派生，保持当前窗口）。
  syncRepeatTotal();
  createTitle.value = createPresetCell.value
    ? `拖动排课 · 周${CN[(weekday as number) - 1]} ${period?.label ?? ''}`
    : '课程配置';
  createVisible.value = true;
  // 拖拽模式：教师、班级先按上下文填好，弹窗里就只剩「选课程」一件事
  void prefillTeachingForCell(form.courseId, presetOfferingId.value);
  // 该课开课记录的教学周窗口（收窄周次上限；预设了课程时不会触发 watch，这里要主动取一次）
  void loadCourseWeekWindow(form.courseId);
  // 学期没定、或周次窗口本身非法时不收起高级设置——被拦在看不见的字段上等于没提示
  if (createPresetCell.value && (!form.termId || createWeekRangeError.value)) advancedOpen.value = true;
  // 班级是唯一推不出来的必填项（课程接口不带班级）⇒ 展开高级设置时把焦点放上去，省一次"找框"的点击。
  // 焦点要等 @opened（EP 的开场动画结束）再设，nextTick 时输入框还没法接收焦点。
  focusClazzOnOpen = advancedOpen.value && !form.clazzName;
}

function onCreateOpened() {
  if (!focusClazzOnOpen) return;
  focusClazzOnOpen = false;
  clazzSelRef.value?.focus?.();
}

/**
 * 「课程配置」模式的节次自动分配（2026-11-17 业主口径：配置页不选第几节，时间是排出来的）。
 *
 * 输入 = 第一节（表单「星期」）+ 第 2~weekly 节（extraSlots 的星期）；输出 = 每节的 (weekday, periodNo)。
 * 占用判定用**当前浏览周课表**：同教师 / 同班级 / 同教室已占的节位让开（换周铺课后真冲突由后端拦截）。
 * 某个星期全天节次都被占 ⇒ 返回 null 并就地提示换星期，而不是硬塞一个必然冲突的节次。
 */
function autoAssignPeriods(): Array<{ weekday: number; periodNo: number }> | null {
  const wanted = buildRepeatSlots().map(s => s.weekday);
  const occupied = new Set<string>();
  for (const c of activeCells.value) {
    const sameTeacher = form.teacherId && String(c.teacherId ?? '') === String(form.teacherId);
    const sameClazz = form.clazzName.trim() && c.clazzName === form.clazzName.trim();
    const sameRoom = form.classroomId && String(c.classroomId ?? '') === String(form.classroomId);
    if (sameTeacher || sameClazz || sameRoom) {
      occupied.add(`${c.weekday}-${c.periodNo}`);
    }
  }
  const out: Array<{ weekday: number; periodNo: number }> = [];
  for (const weekday of wanted) {
    let picked: number | null = null;
    for (const p of PERIODS) {
      const k = `${weekday}-${p.seq}`;
      if (!occupied.has(k)) {
        picked = p.seq;
        occupied.add(k); // 本批内多节也互不让位
        break;
      }
    }
    if (picked == null) {
      ElMessage.warning(`周${CN[weekday - 1]}当天的节次都已被教师/班级占用，请换一个星期`);
      return null;
    }
    out.push({ weekday, periodNo: picked });
  }
  return out;
}

async function submitCreate() {
  // 2026-11-17 业主终口径：手动打开的弹窗 = 纯「课程配置」——只存配置不建课次
  // （「选了星期就自动进课表」被否），课表时间全部交给自动排课/拖拽；
  // 只有拖拽（落点已定）才走建课次的老路径。
  if (!createPresetCell.value) {
    await submitConfigOnly();
    return;
  }
  if (!form.termId) {
    advancedOpen.value = true;
    ElMessage.warning('请先选择学期');
    return;
  }
  if (createWeekRangeError.value) {
    advancedOpen.value = true;
    ElMessage.warning(createWeekRangeError.value);
    return;
  }
  if (!form.courseId) {
    ElMessage.warning('请选择课程');
    return;
  }
  if (!form.teacherId) {
    // 高级设置收起时这个字段看不见 ⇒ 先把区域展开，否则提示等于让人自己找
    advancedOpen.value = true;
    ElMessage.warning(form.courseId ? '该课程没有登记授课教师，请在高级设置里选一位' : '请先选择课程（教师随课程自动带出）');
    return;
  }
  if (!form.clazzName.trim()) {
    advancedOpen.value = true;
    ElMessage.warning('请选择上课班级（已展开高级设置）');
    return;
  }
  // 节次落点（2026-11-17 业主口径）：弹窗内不再选「第几节」——
  // ① 从格子拖进来/点进来：落点已定（createPresetCell），节次 = 格子坐标，extra 节沿用落点节次；
  // ② 「课程配置」手动进入：按每节所选星期，从当前课表里同教师/同班级/同教室已占的节位让开，
  //    按节次顺序取第一个空闲；真冲突仍由后端把关（保存后 failed 列表会列出）。
  if (createPresetCell.value) {
    const period = PERIODS.find(x => x.seq === form.periodNo);
    if (!period) {
      ElMessage.warning('节次不合法');
      return;
    }
  } else {
    const assigned = autoAssignPeriods();
    if (!assigned) return; // 提示已在函数内给出
    form.periodNo = assigned[0].periodNo;
    assigned.slice(1).forEach((a, i) => {
      if (extraSlots[i]) extraSlots[i].periodNo = a.periodNo;
    });
  }
  // 每周多节：同周内两节选了相同「星期+节次」= 自己撞自己，直接拦
  const slots = buildRepeatSlots();
  // 同一门课一天内不能有两节（2026-11-17 业主口径）：每周多节时各节必须选不同的星期
  const seenDays = new Set<number>();
  for (const s of slots) {
    if (seenDays.has(s.weekday)) {
      ElMessage.warning('同一门课一天内不能有两节：每周多节时请为每节选不同的星期');
      return;
    }
    seenDays.add(s.weekday);
  }
  const seenSlots = new Set<string>();
  for (const s of slots) {
    const k = `${s.weekday}-${s.periodNo}`;
    if (seenSlots.has(k)) {
      ElMessage.warning('每周有两节选了同一个「星期 + 节次」，请调整后再保存');
      return;
    }
    seenSlots.add(k);
  }
  // 重复口径下的回退定位：老 jar 可能不回传 scheduleId，靠 load 前后差集找出新建的课次
  const knownIds = new Set(allCells.value.map(c => c.scheduleId));
  saving.value = true;
  try {
    const { createdIds, failed, total } = await createBatch(
      {
        courseId: form.courseId,
        teacherId: form.teacherId,
        classroomId: form.classroomId || undefined,
        weekday: form.weekday,
        periodNo: form.periodNo,
        targetClass: form.clazzName.trim() || undefined
      },
      {
        slots,
        capTotal: repeatForm.total,
        // 显式传周次区间：repeatDates 默认读 repeatForm，但这里明确写出「铺哪几周」，
        // 避免将来 repeatForm 结构变化时被静默带偏（2026-11-09）
        repeat: { mode: repeatForm.mode, weekFrom: repeatForm.weekFrom, weekTo: repeatForm.weekTo },
        // 起始周是「学期第 N 周」⇒ 必须锚学期起点；锚点用**弹窗所选学期**，不是页面筛选的学期
        anchorToTerm: true,
        ctx: {
          anchor: createTermAnchorMonday.value,
          semEnd: parseDateOnly(createTermInfo.value?.endDate),
          start: parseDateOnly(createTermInfo.value?.startDate)
        }
      }
    );
    await load(true);
    const ids = createdIds.length
      ? createdIds
      : allCells.value
          .filter(
            x =>
              String(x.courseId) === String(form.courseId) &&
              x.weekday === form.weekday &&
              x.periodNo === form.periodNo &&
              !knownIds.has(x.scheduleId)
          )
          .map(x => x.scheduleId);
    const courseLabel = courseList.value.find(o => o.value === form.courseId)?.label ?? '课次';
    if (ids.length) {
      for (const s of slots) expandCell(s.weekday, s.periodNo);
      createVisible.value = false;
      const trimmed = repeatForm.total < repeatForm.weekly * effectiveRepeatTimes.value;
      pushUndo({
        kind: 'batchCreate',
        scheduleIds: ids,
        label: `新增「${courseLabel}」× ${ids.length} 节（${REPEAT_TEXT[repeatForm.mode]}${repeatForm.weekly > 1 ? ` · 每周 ${repeatForm.weekly} 节` : ''}${trimmed ? ' · 前满后少' : ''}）`
      });
      ElMessage.success(
        `已排入 ${ids.length} 节（${REPEAT_TEXT[repeatForm.mode]}${repeatForm.weekly > 1 ? ` · 每周 ${repeatForm.weekly} 节` : ''}${createPresetCell.value ? '' : ' · 节次为系统自动分配，可在课表拖动调整'}，翻周即可查看）`
      );
      if (failed.length) {
        // 标题不再是「因冲突」：失败可能是周次越界/缺教学班等非冲突原因，逐行带着后端原文
        ElMessageBox.alert(
          `以下时段未排入（原因见每行）：${failed.join('；')}`,
          '部分课次未排入',
          { type: 'warning' }
        ).catch(() => {});
      }
    } else if (failed.length) {
      ElMessage.warning(`未保存：${failed[0]}`);
    } else {
      ElMessage.warning('未保存，请稍后重试');
    }
    void total;
  } catch {
    /* 已在请求层提示 */
  } finally {
    saving.value = false;
  }
}

/* ================= 周次重复（2026-10-20 需求）：排一次 = 整学期各周都有课 =================
 * 数据模型：schedule 一行 = 一个具体日期的课次（class_time 存日期、无 week_pattern 字段）。
 * ⇒ 「1-18 周、一周两节」= 第一周排好后，把同 weekday/periodNo 的课次按周逐条 POST
 *   （每行一个真实日期），第 2~18 周翻周即可见 —— 不依赖后端任何新字段。
 * 单双周 = 隔周重复：默认按学期起点锚定——学期第 1、3、5…周 = 单周（odd）、
 *   第 2、4、6…周 = 双周（even）；学期未配开始日期才回退「锚定当前浏览周」（有对调风险，弹窗有提示）。
 */
type RepeatMode = 'once' | 'all' | 'odd' | 'even';
const REPEAT_TEXT: Record<RepeatMode, string> = {
  once: '仅本周一次',
  all: '每周重复',
  odd: '单周（隔周上）',
  even: '双周（隔周上）'
};
/** 会话内记忆上次选择：连续排几门课不必每次重设。
 *  ★ 2026-11-09 会议 #6/#11：`times`（裸周数）换成显式的**起始周 weekFrom / 结束周 weekTo**。
 *    原因：times 只表达「几周」，起点被隐式固定在学期第 1 周（或当前浏览周），
 *    用户无法表达「从第 9 周开始排」这种最常见的插班/半学期场景；
 *    上限也必须跟着所选学期走（#11），而不是写死 25。
 *  weekly = 每周节数（1~5，每节可分别定时间）；total = 总节数（可小于满额，前满后少）。 */
const repeatForm = reactive<{ mode: RepeatMode; weekFrom: number; weekTo: number; weekly: number; total: number }>({
  mode: 'all',
  weekFrom: 1,
  weekTo: 18,
  weekly: 1,
  total: 18
});
/* ---------- 学期锚定（2026-10-29 重开单双周后配套） ----------
 * 隔周奇偶按学期日历算：学期第 1、3、5…周 = 单周，第 2、4、6…周 = 双周。
 * 学期起止来自基础数据-学期（terms 页面已加载）；起点未配置/日期非法时回退旧行为
 * （锚定当前浏览周，并在弹窗里给出橙色风险提示）。★ 日期解析容错：后端实返
 * "2026-08-24 00:00:00"，统一截前 10 位再拼 T，否则带时分秒原串拼 T 得 NaN。 */
function parseDateOnly(v?: string | null): Date | null {
  if (!v) return null;
  const d = new Date(`${String(v).slice(0, 10).replace(/\//g, '-')}T00:00:00`);
  return Number.isNaN(d.getTime()) ? null : d;
}
/** 按 termId 查学期行：弹窗学期下拉与页面顶部筛选共用同一份 terms。
 *  统一用 String 比较（主键 19 位雪花字符串化，number 会截断）。 */
function termInfoOf(termId?: string | number | null) {
  if (termId === undefined || termId === null || String(termId) === '') return null;
  return terms.value.find(t => String(t.termId) === String(termId)) ?? null;
}
/** 学期第 1 周的周一（学期周中开课也算整第 1 周）；学期没配起点时 = null */
function termAnchorOf(info: { startDate?: string } | null | undefined): Date | null {
  const s = parseDateOnly(info?.startDate);
  if (!s) return null;
  s.setDate(s.getDate() - ((s.getDay() + 6) % 7));
  return s;
}
/** 学期真实周数（起点周一起算、含头尾）；未配起止日期 → 0（由调用方兜底为 25 或 AUTO_WEEKS）。
 *  clamp 1~30 防脏日期（如 startDate 晚于 endDate、或差了几年）把写入量放大到不可控。 */
function termWeeksOf(info: { startDate?: string; endDate?: string } | null | undefined): number {
  const anchor = termAnchorOf(info);
  const end = parseDateOnly(info?.endDate);
  if (!anchor || !end) return 0;
  const days = Math.floor((end.getTime() - anchor.getTime()) / 86400000) + 1;
  return Math.max(0, Math.min(30, Math.ceil(days / 7)));
}
/** 起始周按奇偶口径对齐：单周→区间内首个奇周，双周→首个偶周（学期第 1 周 = 单周）。
 *  例：weekFrom=2 选双周 ⇒ 仍是第 2 周；weekFrom=3 选双周 ⇒ 顺延到第 4 周。 */
function alignParityWeek(mode: RepeatMode, weekFrom: number): number {
  const wf = Math.max(1, Math.round(weekFrom || 1));
  if (mode === 'odd' && wf % 2 === 0) return wf + 1;
  if (mode === 'even' && wf % 2 === 1) return wf + 1;
  return wf;
}

const currentTermInfo = computed(() => termInfoOf(currentTermId.value));
const termAnchorMonday = computed<Date | null>(() => termAnchorOf(currentTermInfo.value));

/* ---------- 弹窗所属学期（A4）----------
 * 排课归属学期必须显式选，不用「页面顶部筛选的学期」隐式代入：顶部筛选是查询过滤，
 * 弹窗学期决定的是**这批课次写进哪个学期**（决定周次锚定与结束周上限），二者语义不同。
 * 默认值仍取当前浏览学期，省一次点击；但用户必须看得见、可改。 */
const createTermInfo = computed(() => termInfoOf(form.termId));
const createTermAnchorMonday = computed<Date | null>(() => termAnchorOf(createTermInfo.value));

/* ---------- 该课开课记录的教学周窗口（2026-11-23）----------
 * 后端判周次越界的上界 = min(教学周设置, 开课记录窗口)：开课记录只能把窗口**收窄**。
 * 弹窗原来只按「学期周数 ∩ 教学周设置」算上限（本地 18 周），而现网开课记录都是
 * week_from=1 / week_count=16 ⇒ 默认铺 1~18 周时，第 17、18 周必然被后端拒掉，
 * 前端又把这个异常统一显示成「保存失败」，用户看不出是周次越界还是网络问题。
 * 这里同口径取一次窗口，用它收窄输入上限并说明原因。 */
const courseWeekWindow = ref<{ from: number; to: number } | null>(null);
/** 起始周下限 / 结束周上限（无开课记录时不额外收窄） */
const courseWeekFrom = computed(() => courseWeekWindow.value?.from ?? 1);

/**
 * 取该课的开课周窗口，并把已填的周次拉回窗口内。
 * 口径对齐后端 `resolveWeekWindow` 的第 ② 级：取 week_count 非空、offering_id 最小的那条。
 */
async function loadCourseWeekWindow(courseId: string) {
  const key = String(courseId || '');
  if (!key) {
    courseWeekWindow.value = null;
    return;
  }
  let offs = offeringByCourse.value[key];
  if (!offs) {
    try {
      offs = ((await listCourseOfferings(key)) ?? []) as OfferingBrief[];
      offeringByCourse.value = { ...offeringByCourse.value, [key]: offs };
    } catch {
      offs = []; // 旧包/缺权限：不阻断弹窗，上限退回学期口径
    }
  }
  // 异步回来时课程可能已改选/弹窗已关 ⇒ 只在课程未变时写回
  if (String(form.courseId || '') !== key) return;
  const hit = (offs ?? [])
    .filter(o => Number(o?.weekCount) > 0)
    .sort((a, b) => Number(a.offeringId ?? 0) - Number(b.offeringId ?? 0))[0];
  if (!hit) {
    courseWeekWindow.value = null;
    return;
  }
  const from = Math.max(1, Math.round(Number(hit.weekFrom) || 1));
  courseWeekWindow.value = { from, to: from + Math.round(Number(hit.weekCount)) - 1 };
  // 已填的周次拉到窗口内：留着越界值只会在保存时整批失败（见文件头的成因说明）
  if (repeatForm.mode !== 'once') {
    if (Math.round(repeatForm.weekFrom) < from) repeatForm.weekFrom = from;
    if (Math.round(repeatForm.weekTo) > courseWeekWindow.value.to) repeatForm.weekTo = courseWeekWindow.value.to;
    syncRepeatTotal();
  }
}

/** 弹窗所选学期的真实周数；0 = 该学期未配起止日期（结束周上限退化为 25 并给橙色提示） */
const createTermWeeks = computed(() => termWeeksOf(createTermInfo.value));
/** 结束周上限：学期周数已知取真实周数，未知退 25（与历史 times 上限一致）。
 *  ★ 2026-11-17：再与「教学周设置」取小——后端按教学周设置判周次越界（本地 18 周），
 *    学期天数折算出的 20 周若不收口，起始周锚在周一会铺出第 0 周/第 19 周被后端整批拒掉。 */
const createWeekMax = computed(() => {
  const termWeeks = createTermWeeks.value > 0 ? createTermWeeks.value : 25;
  const tw = teachingWeekCount.value;
  const base = tw ? Math.min(termWeeks, tw) : termWeeks;
  // 再被该课开课记录收窄（2026-11-23）：后端对越界周的拒收口径就是 min(教学周设置, 开课记录)
  const ow = courseWeekWindow.value;
  return ow ? Math.min(base, ow.to) : base;
});
/** 结束周的默认值：学期周数已知 ⇒ 铺满整学期（「排一次 = 整学期都有课」的既有语义）；
 *  学期未配日期 ⇒ 退回 18（历史默认值），不要拿 25 当默认——那等于默认多排 7 周。同样与教学周设置取小，
 *  并再被该课开课记录收窄（默认值越过开课记录 ⇒ 一保存就有两条注定失败的周次）。 */
const defaultWeekTo = computed(() => {
  const termWeeks = createTermWeeks.value > 0 ? createTermWeeks.value : 18;
  const tw = teachingWeekCount.value;
  const base = tw ? Math.min(termWeeks, tw) : termWeeks;
  const ow = courseWeekWindow.value;
  return ow ? Math.min(base, ow.to) : base;
});

/** 当前浏览的学期（顶部筛选优先，其次是页面认定的当前学期）。
 *  模板里不能写 currentTermId.value —— ref 在模板中已自动解包，会报 TS2551。 */
const viewTermId = computed(() => String(filters.termId || currentTermId.value || ''));
/** 弹窗所选学期与当前浏览学期是否不一致（不一致 ⇒ 保存后当前课表看不到新排的课次） */
const creatingOtherTerm = computed(() => !!form.termId && form.termId !== viewTermId.value);

/** 弹窗表单的周次区间（已按学期上限与开课记录窗口收敛；weekTo 不会小于 weekFrom） */
function weekRange(): { wf: number; wt: number } {
  const maxW = createWeekMax.value;
  const minW = Math.min(courseWeekFrom.value, maxW);
  const wf = Math.max(minW, Math.min(maxW, Math.round(repeatForm.weekFrom || minW)));
  const wt = Math.max(wf, Math.min(maxW, Math.round(repeatForm.weekTo || wf)));
  return { wf, wt };
}

/** 实际重复次数（once=1）——总节数满额 = weekly × 此值。
 *  ★ 学期锚定的隔周：实际次数 = 区间内的单/双周数，否则结束周显示的是「周」而不是「次」。 */
const effectiveRepeatTimes = computed(() => {
  if (repeatForm.mode === 'once') return 1;
  const { wf, wt } = weekRange();
  if (repeatForm.mode === 'odd' || repeatForm.mode === 'even') {
    const start = alignParityWeek(repeatForm.mode, wf);
    if (start > wt) return 1; // 区间内无匹配周次：由 createWeekRangeError 拦住提交，这里只保证 UI 不为 0
    return Math.floor((wt - start) / 2) + 1;
  }
  return wt - wf + 1;
});

/* ---------- 课程配置模式：学时可编辑 + 保存同步总览，周范围随节奏派生（2026-11-20 业主定案） ----------
 * 口径（业主 11-20 中午改定）：
 *   · 学时输入框可编辑，初始值 = 课程总览现值，旁边展示「总览原设置 N 学时」作参照；
 *     保存时若与总览不一致 ⇒ 先 PUT updateCourse 同步回课程总览（失败则整体中止），
 *     再保存配置，totalLessons = ⌈学时 ÷ 2⌉（1 节次 = 2 学时，与建课向导第 2 步同口径）
 *   · 改每周节数 / 起始周 / 学时 ⇒ 结束周 = 起始周 + ⌈节次 ÷ 每周节数⌉ − 1 实时重算
 *   · 结束周只读派生（禁用输入框）——改结束周没有自由度，双向联动的弹回/补满问题不再存在
 *   · 节次铺不进学期窗口（每周节数太少/起始周太靠后）⇒ 红字提示并拦住保存
 *   · 学时留空 ⇒ 不派生、拦保存
 * ★ 拖拽排课模式（createPresetCell）不参与：那里总课时仍是用户手填，口径不变。 */
const cfgPerWeek = computed(() => Math.max(1, Math.round(Number(repeatForm.weekly) || 1)));
/**
 * 逐节单双周（2026-11-27 业主：单周 1 节、双周 2 节。
 * 口径与课程总览「编辑教学班」完全一致：第 i 项 = 每周第 i 节，all/odd/even。
 * 原来这个弹窗只有「每周 N 节」一个整数，设 1 就报「16 周最多 16 节次，还差 8 节次」，
 * 一套「单周 1 双周 2」的节奏在这里根本表达不出来。保存时写进 course_offering.week_patterns。
 */
const cfgPatterns = ref<Array<'all' | 'odd' | 'even'>>([]);
/** 纯函数版：按长度补齐/截断逐节方案（computed 里不能改响应式状态，用这个） */
function patternsOf(len: number, src: readonly string[] = cfgPatterns.value) {
  const out: Array<'all' | 'odd' | 'even'> = [];
  for (let i = 0; i < Math.max(1, len); i++) {
    const v = String(src[i] ?? '').trim().toLowerCase();
    out.push(v === 'odd' || v === 'even' ? v : 'all');
  }
  return out;
}
/** 把逐节方案对齐到当前每周节数（改「每周节数」后多余的截掉、缺的补「每周」） */
function normalizeCfgPatterns(len = cfgPerWeek.value) {
  const out = patternsOf(len);
  if (out.join(',') !== cfgPatterns.value.join(',')) cfgPatterns.value = out;
  return out;
}
/* 「单双周」勾选 + 两列（2026-11-30 业主口径：设置入口放回「课程配置」）
 * ★ 单一真值仍是 cfgPatterns（落库写的就是它）：勾选态与两列数值全部从它**派生**，
 *   不在旁边另存一份数字 —— 否则「勾选框 / 两个下拉 / 要保存的数组」三处必然有一天不同步。
 * ★ 必须有一边等于每周节次：后端会把长度不足的方案补齐成 all，两边都少就会凭空多出「每周都上」的节。 */
const cfgParityStat = computed(() => patternsToParity(patternsOf(cfgPerWeek.value)));
const cfgOddSlots = computed(() => cfgParityStat.value.odd);
const cfgEvenSlots = computed(() => cfgParityStat.value.even);
const cfgParityOn = computed(() => {
  const n = cfgPerWeek.value;
  return cfgParityStat.value.odd !== n || cfgParityStat.value.even !== n;
});
const cfgParityError = computed(() => {
  if (!cfgParityOn.value) return '';
  const n = cfgPerWeek.value;
  const { odd, even } = cfgParityStat.value;
  if (!odd && !even) return '单周、双周都是 0 节，这门课排不出课次';
  if (Math.max(odd, even) < n) {
    return `还差 ${n - Math.max(odd, even)} 节没分配周次：单周或双周至少有一边要排满每周 ${n} 节`;
  }
  return '';
});
const cfgParityHint = computed(() =>
  cfgParityOn.value
    ? `单周上 ${cfgOddSlots.value} 节 · 双周上 ${cfgEvenSlots.value} 节（单周 = 第 1/3/5… 周，双周 = 第 2/4/6… 周）`
    : `每周 ${cfgPerWeek.value} 节`
);
/** 勾 / 取消单双周：勾上默认「单周比双周少一节」——业主的例子正是单 1 / 双 2 */
function setCfgParityOn(on: boolean) {
  const n = cfgPerWeek.value;
  cfgPatterns.value = on
    ? parityToPatterns(Math.max(0, n - 1), n)
    : Array.from({ length: n }, () => 'all' as WeekPattern);
  syncCfgWeekToFromLessons();
}
/** 改某一列 ⇒ 折算回逐节方案，结束周与「还差多少节次」立刻重算 */
function setCfgParitySlot(which: 'odd' | 'even', v: number) {
  const n = cfgPerWeek.value;
  const clamp = (x: number) => Math.min(n, Math.max(0, Math.round(Number(x) || 0)));
  const cur = cfgParityStat.value;
  const odd = which === 'odd' ? clamp(v) : clamp(cur.odd);
  const even = which === 'even' ? clamp(v) : clamp(cur.even);
  cfgPatterns.value = parityToPatterns(odd, even);
  syncCfgWeekToFromLessons();
}
/** 节奏文案（2026-11-27）：全「每周」写「每周 2 节」；有隔周就写成「每周 2 节（1 节每周 · 1 节双周）」，
 *  否则保存成功的提示只说「每周 2 节」，业主看不出自己刚设的单双周有没有存上。 */
function cfgRhythmText(perWeek = cfgPerWeek.value, pats: readonly string[] = cfgPatterns.value) {
  const arr = patternsOf(perWeek, pats);
  const odd = arr.filter(p => p === 'odd').length;
  const even = arr.filter(p => p === 'even').length;
  if (!odd && !even) return `每周 ${perWeek} 节`;
  const bits: string[] = [];
  const allN = perWeek - odd - even;
  if (allN > 0) bits.push(`${allN} 节每周`);
  if (odd) bits.push(`${odd} 节单周`);
  if (even) bits.push(`${even} 节双周`);
  return `每周 ${perWeek} 节（${bits.join(' · ')}）`;
}
/** 某周按逐节方案实际排几节（单周只上 all+odd，双周只上 all+even） */
function activeSlotsOf(weekNo: number, pats: readonly string[]) {
  const isOdd = weekNo % 2 === 1;
  let n = 0;
  for (let i = 0; i < cfgPerWeek.value; i++) {
    const p = pats[i] || 'all';
    if (p === 'all' || (p === 'odd' && isOdd) || (p === 'even' && !isOdd)) n += 1;
  }
  return n;
}
/** from~to 周的容量：**逐周累加**（有单双周时每周节数不同，「每周节数 × 周数」会算错） */
function cfgCapacity(from: number, to: number, pats: readonly string[] = cfgPatterns.value) {
  let n = 0;
  for (let w = Math.max(1, from); w <= to; w++) n += activeSlotsOf(w, pats);
  return n;
}

/** 学时输入（2026-11-20 业主终口径：**可编辑**——保存时若与课程总览不一致，同步回课程总览） */
const cfgHoursInput = ref<number | null>(null);
/** 课程总览当前学时（只用于展示「总览原设置 N 学时」的参照） */
const cfgOverviewHours = computed(() => {
  const h = Number(courseById.value.get(String(form.courseId || ''))?.hours ?? 0);
  return Number.isFinite(h) && h > 0 ? Math.round(h) : 0;
});
/** 当前生效学时（输入框为空/非法 = 0，不参与派生） */
const cfgCourseHours = computed(() =>
  cfgHoursInput.value != null && Number(cfgHoursInput.value) > 0 ? Math.round(Number(cfgHoursInput.value)) : 0
);
const cfgHoursKnown = computed(() => cfgCourseHours.value > 0);
/** 学时换算成节次：1 节次 = 110 分钟 = 2 学时（未填学时 = 0，不参与派生） */
const cfgLessonCount = computed(() => (cfgHoursKnown.value ? Math.ceil(cfgCourseHours.value / 2) : 0));
/** 铺完这些节次需要几周（学时未知 = 0，不派生）。
 *  ★ 2026-11-27：有单双周时每周节数是浮动的，只能从起始周起**逐周累加**到够数，
 *    不能再「⌈节次 ÷ 每周节数⌉」——那会把「单周 1 双周 2」的 24 节次算成 12 周。 */
const cfgWeeksNeeded = computed(() => {
  if (cfgLessonCount.value <= 0) return 0;
  const wf = Math.max(1, Math.round(Number(repeatForm.weekFrom) || 1));
  const pats = patternsOf(cfgPerWeek.value);
  let acc = 0;
  let w = wf;
  while (w <= createWeekMax.value) {
    acc += activeSlotsOf(w, pats);
    if (acc >= cfgLessonCount.value) break;
    w += 1;
  }
  return Math.max(1, Math.min(createWeekMax.value, w) - wf + 1);
});
/** 派生结束周（已按学期/教学周上限收敛；学时未知时保持当前值不动） */
const cfgWeekTo = computed(() => {
  if (cfgWeeksNeeded.value <= 0) return Math.max(1, Math.round(Number(repeatForm.weekTo) || 1));
  const wf = Math.max(1, Math.round(Number(repeatForm.weekFrom) || 1));
  return Math.min(createWeekMax.value, wf + cfgWeeksNeeded.value - 1);
});
/** 被子学期上限截断后还差多少节次排不下（0 = 装得下；学时未知 = 0，由保存前的校验拦） */
const cfgOverflowLessons = computed(() => {
  if (cfgLessonCount.value <= 0) return 0;
  const wf = Math.max(1, Math.round(Number(repeatForm.weekFrom) || 1));
  const capacity = cfgCapacity(wf, cfgWeekTo.value);
  return Math.max(0, cfgLessonCount.value - capacity);
});
/** 当前窗口能排下多少节次（逐节单双周口径；红字与拦截文案共用，避免两处各算一遍） */
const cfgWindowCapacity = computed(() =>
  cfgCapacity(
    Math.max(1, Math.round(Number(repeatForm.weekFrom) || 1)),
    cfgWeekTo.value
  )
);
/** 已有配置回填期间暂停派生（否则回填出来的原样窗口会被「按课时重算」改掉） */
const cfgBackfilling = ref(false);
/** 「每周节数」上限（2026-11-20 业主：取消写死的 5 节）：
 *  5 是早期随手拍的数，和建课向导的动态上限对不上。真正的物理上限来自排课网格：
 *  每天节次数（节次表启用行数，PERIODS 就是主数据源）× 一周 5 个工作日，现网 5×5=25。
 *  只对「课程配置」模式放开——拖拽模式下每一节都要手选星期，节位选择器只有
 *  第 1 节 + 4 个备选，超过 5 节的节位没有星期可填，物理上就排不了。 */
const weekLessonsMax = computed(() => Math.max(1, PERIODS.length) * 5);

/** 弹窗可提交性（A4 + #6/#11）：学期必选 + 周起止合法 ⇒ 否则禁用「确定」并给出可读原因。
 *  校验放在前端而不是靠后端：ScheduleCreateBo 没有 weekFrom 字段，后端根本不知道用户填了什么，
 *  逐条铺日期是前端完成的 ⇒ 前端不校验就没人校验。 */
const createWeekRangeError = computed(() => {
  if (!form.termId) return '请先选择学期';
  if (repeatForm.mode === 'once') return '';
  const wf = Math.round(repeatForm.weekFrom || 0);
  const wt = Math.round(repeatForm.weekTo || 0);
  if (!Number.isFinite(wf) || wf < 1) return '起始周不能小于 1';
  if (!Number.isFinite(wt) || wt < wf) return '结束周不能早于起始周';
  // 开课记录的窗口比学期/教学周都窄时，越界周保存必然被后端整条拒收（2026-11-23）
  const ow = courseWeekWindow.value;
  if (ow && (wf < ow.from || wt > ow.to)) {
    return `该课开课记录的教学周是第 ${ow.from}~${ow.to} 周，周次不能超出这个范围（要排更长请先在课程详情改开课记录）`;
  }
  if (createTermWeeks.value > 0 && wt > createTermWeeks.value) {
    return `结束周不能超过该学期周数（${createTermWeeks.value} 周）`;
  }
  if ((repeatForm.mode === 'odd' || repeatForm.mode === 'even') && alignParityWeek(repeatForm.mode, wf) > wt) {
    return repeatForm.mode === 'odd' ? '该区间内没有单周，请调整起始周' : '该区间内没有双周，请调整起始周';
  }
  return '';
});
/** 拖拽模式收起高级设置时，学期/周次的问题都发生在看不见的字段上（保存按钮会直接置灰）
 *  ⇒ 一旦出现就自动展开，别让人对着灰按钮猜原因 */
watch(createWeekRangeError, v => {
  if (v && createPresetCell.value) advancedOpen.value = true;
});
/** 每周第 2~5 节的时间（第 1 节 = 表单里的 星期/节次）；weekly 减小时多余项自动不渲染/不提交 */
const extraSlots = reactive(Array.from({ length: 4 }, () => ({ weekday: 1, periodNo: 1 })));
const extraSlotList = computed(() => extraSlots.slice(0, Math.max(0, repeatForm.weekly - 1)));
/* ---------- 派生执行体 ----------
 * 配置模式只有一个联动方向：改每周节数 / 起始周 / 学时 ⇒ 结束周按「⌈学时÷2⌉ ÷ 每周节数」重算。
 * 仍用输入框 @change 直接驱动，不靠 watch。 */
/** 改每周节数 / 起始周 / 学时 ⇒ 结束周按「节次 ÷ 每周节数」重算 */
function syncCfgWeekToFromLessons() {
  if (createPresetCell.value || cfgBackfilling.value) return;
  const to = cfgWeekTo.value;
  if (repeatForm.weekTo !== to) repeatForm.weekTo = to;
}
/** 每周节数变化：拖拽模式把总课时补到满额；配置模式学时固定、只重算结束周 */
function syncRepeatTotal() {
  if (!createPresetCell.value) {
    normalizeCfgPatterns();
    syncCfgWeekToFromLessons();
    return;
  }
  repeatForm.total = Math.max(1, repeatForm.weekly * effectiveRepeatTimes.value);
}
/** 起始周单独一个入口：拖拽模式下改起始周**不该**把用户手动调小的总课时重置回满额
 *  （那里由 watch 兜底只做上限收敛），配置模式才需要重算结束周。 */
function onCfgWeekFromChange() {
  if (createPresetCell.value) return;
  syncCfgWeekToFromLessons();
}
/** 换学期 ⇒ 周次区间重新按新学期收敛（A4 + #11）：学期周数变了，旧的结束周可能越界。
 *  同时把 anchorToTerm 的锚点隐式换成新学期的（createTermAnchorMonday 是 computed，自动跟随）。 */
watch(
  () => form.termId,
  () => {
    if (!form.termId) return;
    repeatForm.weekFrom = courseWeekFrom.value;
    repeatForm.weekTo = defaultWeekTo.value;
    syncRepeatTotal();
  }
);
/** 拖拽排课模式：周起止手动调整后，总节数不能大于新的满额（否则「前满后少」的提示会算错）。
 *  课程配置模式不走这里——那里双向联动由输入框 @change 驱动，不靠 watch 兜底。 */
watch(
  () => [repeatForm.weekFrom, repeatForm.weekTo, repeatForm.mode] as const,
  () => {
    if (!createPresetCell.value) return;
    const full = Math.max(1, repeatForm.weekly * effectiveRepeatTimes.value);
    if (repeatForm.total > full) repeatForm.total = full;
    if (repeatForm.total < 1) repeatForm.total = 1;
  }
);
/** 本次的全部「节位」：第 1 节 = 表单星期/节次，第 2~weekly 节 = extraSlots 前几项 */
function buildRepeatSlots(): Array<{ weekday: number; periodNo: number }> {
  const slots = [{ weekday: form.weekday, periodNo: form.periodNo }];
  for (let i = 0; i < repeatForm.weekly - 1 && i < extraSlots.length; i++) {
    slots.push({ weekday: extraSlots[i].weekday, periodNo: extraSlots[i].periodNo });
  }
  return slots;
}
/** 锚定前缀：学期配了开始日期就按学期起点；未配则退化为「当前浏览周 = 第 1 周」 */
const repeatAnchorLabel = computed(() => {
  if (createTermAnchorMonday.value) {
    const name = createTermInfo.value?.name ? `${createTermInfo.value.name} · ` : '';
    return `按学期起点锚定（${name}第 1 周 = ${fmt(createTermAnchorMonday.value)}）`;
  }
  return '学期未配开始日期 · 以当前浏览周为第 1 周';
});
const repeatHint = computed(() => {
  if (repeatForm.mode === 'once') return '';
  const { wf, wt } = weekRange();
  const n = effectiveRepeatTimes.value;
  const span = wf === wt ? `第 ${wf} 周` : `第 ${wf}~${wt} 周`;
  // 「每周同一时间」会被读成「每周一」，加个「的」断开（2026-11-23，截图里就误读成周一）
  if (repeatForm.mode === 'all') return `${span}每周的同一时段上课，共 ${n} 次`;
  const first = alignParityWeek(repeatForm.mode, wf);
  const which = repeatForm.mode === 'odd' ? '单周' : '双周';
  return `${span}内的${which}（第 ${first}、${first + 2}…周）上课，共 ${n} 次`;
});
/** 重复计划展开成的上课日期串（YYYY-MM-DD）。once=1 条；odd/even 隔 14 天；all 隔 7 天。
 *  rp = 重复口径，缺省跟随弹窗表单；自动排课必须传固定口径，否则会被弹窗残留的单双周带偏（2026-10-29 修）。
 *  ★ 隔周锚定学期起点（2026-10-29）：单周=学期第 1、3、5…周、双周=第 2、4、6…周，
 *    从学期中间哪一周排都不错位，且补全整学期（含已过去的周，业主拍板）；
 *    学期没配起点才回退锚定当前浏览周。学期锚定时不出学期结束日。 */
function repeatDates(
  weekday: number,
  rp: { mode: RepeatMode; weekFrom?: number; weekTo?: number; times?: number } = repeatForm,
  /**
   * 自动排课传 true：**无视 mode 一律从学期起点铺到学期末**（2026-10-30 修）。
   * 为什么必须这样：原实现只有隔周（odd/even）才锚定学期，每周（all）是从
   *   `weekStart.value`（当前浏览的那一周）起算 ⇒ 实测 10-30 的库：学期 2026-08-24~2027-01-15，
   *   课次却分布成「8~9 月 0 条、10 月 29、11 月 118、12 月 128、次年 1~2 月 230」——
   *   既漏掉学期前 9 周，又排到学期结束日之后 6 周。自动排课语义就是「给整学期排课」，必须锚学期。
   * 手动排课（2026-11-09 起）也传 true：起始周是「学期第 N 周」，不锚学期就没法解释这个 N。
   */
  anchorToTerm = false,
  /**
   * 锚定上下文覆盖（2026-11-09，随弹窗学期下拉引入）：
   * 自动排课不传 ⇒ 沿用页面学期（currentTermInfo / termAnchorMonday）；
   * 手动排课必须传弹窗所选学期的 anchor/semEnd —— 否则「弹窗选 2026-2027-2、页面在看 2026-2027-1」
   * 时会把日期铺到错误的学期里。
   */
  ctx?: { anchor?: Date | null; semEnd?: Date | null; start?: Date | null }
): string[] {
  const anchor = ctx ? (ctx.anchor ?? null) : termAnchorMonday.value;
  const semEnd = ctx ? (ctx.semEnd ?? null) : parseDateOnly(currentTermInfo.value?.endDate);
  // once = 「仅这一次」，永远落当前浏览周，不受学期锚定影响
  const anchored = rp.mode === 'once' ? false : !!anchor && (anchorToTerm || rp.mode === 'odd' || rp.mode === 'even');
  const hasRange = typeof rp.weekFrom === 'number' && typeof rp.weekTo === 'number';
  const wf = Math.max(1, Math.round(rp.weekFrom ?? 1));
  const wt = Math.max(wf, Math.round(rp.weekTo ?? wf));
  // 单双周按「学期第 N 周」的奇偶对齐：起始周为偶数但选单周时顺延一周，避免整体错位一周
  const startWeek = rp.mode === 'odd' || rp.mode === 'even' ? alignParityWeek(rp.mode, wf) : wf;
  // 2026-11-17：学期锚定时与后端 resolveWeekRef **同口径**——第 N 周 = termStart+(N-1)*7 起的 7 天窗口，
  // weekday 落点 = 窗口起点 + ((w - 起点的星期序 + 7) % 7)。原实现从「学期第 1 周周一」起算，
  // 学期从周二开学时会把周一的课铺到 termStart 前一天（08-31），后端判「第 0 周」整批拒掉。
  const start = ctx?.start ?? parseDateOnly(currentTermInfo.value?.startDate);
  const swd = start ? (start.getDay() === 0 ? 7 : start.getDay()) : 0;
  let base: Date;
  if (anchored && start) {
    base = new Date(start);
    base.setDate(base.getDate() + (startWeek - 1) * 7 + ((weekday - swd + 7) % 7));
  } else {
    base = new Date(anchored ? anchor! : weekStart.value);
    if (anchored) base.setDate(base.getDate() + (startWeek - 1) * 7);
    base.setDate(base.getDate() + (weekday - 1));
  }
  const step = rp.mode === 'odd' || rp.mode === 'even' ? 14 : 7;
  const count =
    rp.mode === 'once'
      ? 1
      : hasRange
        ? Math.max(1, Math.floor((wt - startWeek) / (step / 7)) + 1)
        : Math.max(1, Math.min(25, Math.round(rp.times || 1)));
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    const d = new Date(base);
    d.setDate(d.getDate() + step * i);
    if (anchored && semEnd && d > new Date(semEnd.getTime() + 86399000)) break;
    // ★ 每个日期只 push 一次。6329cab 曾误写成连 push 两次 ⇒ 每门课多出一倍「必自我冲突」的
    //   尝试：串行时表现为速度减半 + 报告里「跳过 18 周」；并发下相邻重复日期会同时通过
    //   冲突检查，真的写出重复课次（10-29 16:22 实测 5 门课全部双份）。
    out.push(fmt(d));
  }
  return out;
}

/**
 * 按当前重复口径批量创建课次（手动排课与自动排课共用）。
 * 每条一次真实 POST，6 路并发执行（2026-10-29 提速，见函数内注释）；某条冲突只跳过并记录，不打断其余。
 * slots = 本次的全部「节位」（手动排课每周节数>1 时传多组；自动排课省略 = 单节位）。
 * capTotal = 总节数截断（手动排课传 repeatForm.total）：全部节位按日期升序展开后
 *   只保留最早的 capTotal 条 —— 缺的节从最后一周往前扣（前满后少）。
 */
async function createBatch(
  base: {
    courseId: string | number;
    teacherId: string | number;
    classroomId?: string | number;
    weekday: number;
    periodNo: number;
    targetClass?: string;
  },
  opts?: {
    slots?: Array<{ weekday: number; periodNo: number }>;
    capTotal?: number;
    /** 重复口径覆盖：自动排课传「每周/隔周 × 学期真实周数」，不跟随弹窗残留的单双周选择（2026-10-29） */
    repeat?: { mode: RepeatMode; weekFrom?: number; weekTo?: number; times?: number };
    /** 铺日期时锚定学期起点（自动排课必传）：见 repeatDates 第三参说明（2026-10-30） */
    anchorToTerm?: boolean;
    /** 锚定上下文（2026-11-09）：手动排课传弹窗所选学期的 anchor/semEnd，自动排课不传 */
    ctx?: { anchor?: Date | null; semEnd?: Date | null; start?: Date | null };
  },
  onProgress?: (done: number, total: number) => void
) {
  const slots = opts?.slots?.length ? opts.slots : [{ weekday: base.weekday, periodNo: base.periodNo }];
  type Plan = { date: string; weekday: number; periodNo: number };
  const plans: Plan[] = [];
  for (const s of slots) {
    for (const d of repeatDates(s.weekday, opts?.repeat, opts?.anchorToTerm, opts?.ctx)) plans.push({ date: d, weekday: s.weekday, periodNo: s.periodNo });
  }
  plans.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const cap = opts?.capTotal;
  let final = cap !== undefined && plans.length > Math.max(1, cap) ? plans.slice(0, Math.max(1, cap)) : plans;
  // 并发防重保险：同一「日期×节位」只发一次。就算上游再产出重复日期，也不会因并发竞态
  // 双双通过冲突检查写出两行（10-29 实测教训：重复日期 + 6 路并发 = 真重复落库）。
  const seen = new Set<string>();
  final = final.filter(pl => {
    const k = `${pl.date}|${pl.periodNo}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  /* 并发写入（2026-10-29 提速）：原来一条一条 await，一门课 18 周 = 18 次串行往返，
   * 实测单条 1.0~1.6s ⇒ 一门课 20~30s、20 门课 10 分钟（业主实测就是这个数）。
   * 实测后端**不串行化**：6 条并发总耗时 721ms，反而比单条 1054ms 还短。
   * 取 6 的理由：同一门课的各周落在不同日期，冲突检查互不干扰；再高会挤占连接池
   * （页面上还有列表轮询在跑），6 是实测稳定值。结果按日期下标归集，报告顺序不变。 */
  const results = new Array<{ id?: string | number; fail?: string }>(final.length);
  let doneCount = 0;
  let cursor = 0;
  const runOne = async (i: number) => {
    const pl = final[i];
    const period = PERIODS.find(p => p.seq === pl.periodNo);
    if (!period) {
      results[i] = { fail: `${pl.date}：节次不合法` };
      onProgress?.(++doneCount, final.length);
      return;
    }
    try {
      const res = await createSchedule(
        {
          ...base,
          weekday: pl.weekday,
          periodNo: pl.periodNo,
          classTime: `${pl.date} ${period.start}:00`,
          durationMin: period.duration
        },
        // 失败原因由本函数汇总成一条报告，逐条 toast 会把报告盖掉
        { silent: true }
      );
      if (res?.conflict) {
        results[i] = {
          fail: `${pl.date.slice(5)}（周${CN[pl.weekday - 1]} ${period.label}）：${res.conflictMsg || '该时段教师、教室或班级已被占用'}`
        };
      } else if (res.scheduleId) {
        results[i] = { id: res.scheduleId };
      } else {
        results[i] = { fail: `${pl.date.slice(5)}（周${CN[pl.weekday - 1]} ${period.label}）：保存失败（响应无课次 id）` };
      }
    } catch (e) {
      // 后端非冲突类失败（周次越界、缺教学班、落库 0 行……）带着可读原因返回，原先统一写成
      // 「保存失败」把它丢了 —— 用户分不清是网络问题还是这条课本来就不该存在（2026-11-23）。
      const raw = (e as Error)?.message?.trim() ?? '';
      results[i] = {
        fail: `${pl.date.slice(5)}（周${CN[pl.weekday - 1]} ${period.label}）：${raw || '保存失败'}`
      };
    }
    onProgress?.(++doneCount, final.length);
  };
  // 6 路工作池：cursor 是唯一分发点，Promise 串行取号、响应乱序但结果按下标归位
  const worker = async () => {
    while (cursor < final.length) {
      const i = cursor++;
      await runOne(i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(6, final.length) }, worker));
  // 并发完成顺序不可依赖 ⇒ 按日期下标归集，createdIds / failed 顺序与旧版串行一致
  const createdIds: Array<string | number> = [];
  const failed: string[] = [];
  for (const r of results) {
    if (!r) continue;
    if (r.id !== undefined) createdIds.push(r.id);
    if (r.fail) failed.push(r.fail);
  }
  return { createdIds, failed, total: final.length };
}

/* ================= 自动排课（2026-10-20 本地实现；2026-10-22 丙修三处） =================
 * 规则（后端同款冲突判定 + 行业通行做法）：
 *   ① 只排「待排课程」池里的课，课表上已落座的一律不碰（= 行业的「手动排课锁定保护」）。
 *   ② 找位：在该教师空闲的格子里，对 5×5=25 个候选全部打分（见下方 AUTO_W）取最低分，不是取第一个空位。
 *   ③ 教室自动匹配：容量 ≥ 选课人数的空闲教室中取「余量最小」的；没有合适教室则不填（可手动补）。
 *   ④ 排不下/无教师的课跳过并进报告，不卡住其他课。
 * 重复口径固定「每周 × AUTO_WEEKS」，不跟随弹窗残留的单双周选择（2026-10-29 解耦，曾共用 repeatForm 有被带偏的隐患）。
 * ★ 10-29 调研重构（工作汇报/20261029-丙线-自动排课算法调研-对比与改进选项.md）：规划/写库两阶段——
 *   「生成排课方案」只在内存算（动态饱和度排序 + 腾挪回溯 + 随机重启择优），弹窗先给预览，
 *   用户点「确认写入课表」才逐门真实写库；失败课先在方案里救一轮，不再「排不进就直接放弃」。
 * ★ 10-22 修①「点了像没反应」：原代码在开跑那一行就把 autoReport 置成空对象 ⇒ 弹窗立刻切到
 *   「报告视图」，进度文案住在 v-if="!autoReport" 分支里全程不显示，用户从头看到的就是
 *   「排课结果：成功 0 门，跳过 0 门」+「知道了」（零写入探针实测：跑动中显示"成功 8 门"，
 *   而真实待排 12 门 × 18 周 = 187 次串行 POST、单次往返实测均值 327 ms ≈ 一分多钟）。
 *   ⇒ 跑动中只更新 autoProgress，结束后才写 autoReport。
 * ★ 10-22 修②「排出来的课没有班级」：同一探针捕获的 187 条 payload **全部不带 targetClass**，
 *   因为 /courses 出参实测只有 courseCode/courseId/courseName/semester/status/studentCount/teacherId/teacherName，
 *   没有班级字段 ⇒ 自动排的课次按班级筛选看不到、班级视角恒显示「未填班级」。
 *   ⇒ 放回签沿用原课次的班级（内存里就有）；整门新课由弹窗里选一次统一班级；都没选则如实留空并在报告里标明。
 * ★ 10-22 修③「排上了但没排开」：原②是「取第一个空位就 break」，而待排池按课程 id 升序进出、
 *   周一 1 节又常被现有课表占掉 ⇒ 实测 8 门课全落在周一 2~5 节 + 周二 1~5 节，周三门以后空的。
 *   ⇒ 改成对 25 个格子全打分择优，主目标「同班级不同天」，次目标「各天节数拉平」，再次「同教师连排」。 */
const autoVisible = ref(false);
const autoRunning = ref(false);
const autoProgress = ref('');
/**
 * 自动排课结果（2026-11-16 重构：按门聚合 + 区分「已排满」与「真排不上」）。
 *
 * ★ 旧结构只有 ok/skip 两桶，把后端三种性质完全不同的 skipped 混成一个红色清单：
 *   ① `已达总课时 8 节（幂等跳过）` / `该周已排满 2 节（幂等跳过）` —— 这是**正常完成**
 *      （配置的总节次已经排满，后面的周本来就不该再排），不是失败；
 *   ② `偏好网格内教师与教室均无空闲` —— 这才是真排不上；
 *   ③ `该周已排满 / 单周不上` 等 —— 幂等或口径跳过。
 *   混在一起后，一门 8 节的课会被刷成「第5~20周都排不上（教师/教室无空档）」，
 *   看上去像排课坏了，其实是配置的总节次只有 8 节。这里按性质分桶，并给出配置体检建议。
 */
interface AutoReport {
  /** 已排入的课（一门一行） */
  ok: string[];
  /** 已按配置排满、无需再排的课（中性，不是失败） */
  done: string[];
  /** 真未排入（教师/教室冲突、缺班级等） */
  skip: string[];
  /** 未参与 / 需要先补配置的提示 */
  tips: string[];
  /** 三门计数（按「门」，不是按周次行数） */
  okCount: number;
  doneCount: number;
  skipCount: number;
}
const autoReport = ref<AutoReport | null>(null);
/**
 * 是否连「课程已在课表」的签也重排（默认关，2026-10-30 P0-A）。
 * 关 = 护栏生效：inSchedule 的签是放回留下的软删行，课程其实还在课表上，
 * 让它参与排课就是重复排课（10-29 那次 126 条重复就是这么来的）。
 * 真实需求如果是「整门课换时间」，正确操作是把该课全部节次放回（used 里没它了 → inSchedule 自动变 false）。
 */
const autoIncludeScheduled = ref(false);

/**
 * 本次自动排课实际参与的签。
 * ★ 2026-11-16 业主口径：**只收「已配置课程」**（开课记录全部配齐，见 `isCfgReady`）。
 *   未配置的课在待排池里单独成栏、只能手动排，压根不进候选列表——
 *   以前是"默认不勾但列在那里"，管理员仍会看到一排灰行、也仍可能手滑勾上去，
 *   而它们排出来必然是 Skip(week=0)，只会把报告刷满「未配置」。
 *   ★ partial（只配了一部分）同样不收：业主口径是「只有全部配置完成才进已配置」，
 *     半配的课放进去排，只会排出一半课次再报一堆「跳过」，不如先补配置。
 * ★ 排序口径（2026-12-01 重新定，替换 11-26 的「必修在前」）：
 *   后端是一门一门排的（runAuto 按本数组顺序逐条调 auto-arrange），时段与教室先到先得
 *   ⇒ **顺序决定谁拿得到稀缺格子**。原口径「必修先排、选修后排」实测在本数据集上直接
 *   丢掉 70+ 节：合班选修一节要 3~5 个班**同时**空着同一格，是全局最稀缺的资源；
 *   等必修把各班白天铺满，五个班就再也凑不出同一格（业主看到的「一堆课排不进去」）。
 *   必修只与本班冲突，晚一步排仍有余量。故改为**约束紧度从紧到松**（most-constrained-first）：
 *     ① 覆盖班级多的先排（多班同堂 > 单班）
 *     ② 剩余节数多的先排（大课先占位，别留到最后去塞零碎格子）
 *     ③ 同紧度时必修优先（11-26 口径：好时段先给必修，且必修硬禁晚课，见后端 isEveningPeriod）
 *   `Array.sort` 稳定，其余保持池子原有顺序。
 */
/** 一门课/一个教学班的「排课压力」：越紧越先排 */
function arrangePressure(e: PoolEntry) {
  const classes = (e.targetClasses ?? [])
    .map(x => String(x ?? '').trim())
    .filter(x => x && !isNoClazzName(x)).length;
  const remain = Math.max(0, Number(e.totalLessons ?? 0) - Number(e.scheduleCount ?? 0));
  return { classes, remain, required: isElectiveCourse(e.courseType) ? 0 : 1 };
}

function byArrangePressure(a: PoolEntry, b: PoolEntry) {
  const pa = arrangePressure(a);
  const pb = arrangePressure(b);
  if (pa.classes !== pb.classes) return pb.classes - pa.classes;
  if (pa.remain !== pb.remain) return pb.remain - pa.remain;
  return pb.required - pa.required;
}

const autoEntries = computed(() =>
  poolEntries.value
    // ★ 2026-11-27：整学期课时已排满的教学班不进候选 —— 后端对这种班会直接
    //   「已达总课时 N 节，剩余 X 周不再排」幂等跳过，列在弹窗里只会让人以为
    //   「勾了 35 条却一条没排进去」。业主实测「排了一次还是 35 节」就是这个。
    .filter(e => !isCourseDone(e) && (autoIncludeScheduled.value || !e.inSchedule) && isCfgReady(e.cfg))
    .sort(byArrangePressure)
);
/** 被护栏挡下的签数（设置视图上说明，不静默吞） */
const autoSkippedInSchedule = computed(() =>
  autoIncludeScheduled.value ? 0 : poolEntries.value.filter(e => e.inSchedule && isCfgReady(e.cfg)).length
);
/** 未配置课程（含只配了一部分）、不在候选里的签数（弹窗里指路到课程详情，不静默吞） */
const autoNotConfigured = computed(() => poolEntries.value.filter(e => !isCfgReady(e.cfg)).length);
/**
 * 本次要排哪些课（2026-11-02 业主需求）：勾选粒度 = 一张签（= 一节课）。
 * 会话级状态，key = PoolEntry.key；未登记的按「参与」处理，显式取消才置 false
 * （这样新增的签、切「连已在课表的也重排」后多出来的签，默认都是参与）。
 * 与上方护栏的分工：护栏是「这门课其实还在课表上」的安全判断，这里是业务选择
 * （这一轮只想排其中几门），两者独立计数、分开报数，不混成一句「已跳过」。
 */
const poolPick = reactive<Record<string, boolean>>({});
/** 真正参与排课的签：过了护栏 + 用户没取消勾选（未配置的课已在 autoEntries 被挡住） */
const autoSelected = computed(() => autoEntries.value.filter(e => poolPick[e.key] !== false));
/** 用户手动取消的条数（与护栏跳过分开统计） */
const autoUnpicked = computed(() => autoEntries.value.length - autoSelected.value.length);

function resetPoolPick() {
  for (const k of Object.keys(poolPick)) delete poolPick[k];
  for (const e of autoEntries.value) poolPick[e.key] = true;
}

/* ---------- 单双周（2026-11-30 业主口径：一个勾选 + 两列）----------
 * 2026-11-19 那版是「逐节下拉 每周/单周/双周」：一门课每周 2 节就要连点两次下拉，业主嫌绕。
 * 现在收成一个勾选——勾上后就地展开两列，直接填「单周上几节 / 双周上几节」。
 *
 * ★ 2026-11-30 二次修订（业主原话：「这个应该在课程配置里面选吧」）：录入入口**只留在「课程配置」弹窗**，
 *   本弹窗改成只读展示。原因：自动排课弹窗里改只影响这一轮（不落课程配置），
 *   用户以为改了课的节奏，实际课程里还是老方案，下次排课又变回去 —— 两处入口必然打架。
 *
 * ★ 落库口径：week_patterns 逗号串，第 i 项 = 每周第 i 节；all = 两边都上、odd = 只单周、even = 只双周。
 *   两列数值 → min(单,双) 记 all，多出来的分别记 odd / even，长度 = max(单,双)。
 * ★ 必须有一边等于「每周节次」：后端会按 lessonsPerWeek 把短的方案补齐成 all，
 *   两边都少就会凭空多出「每周都上」的节，和用户填的对不上 ⇒ 课程配置那边直接拦。
 */
type WeekPattern = 'all' | 'odd' | 'even';
const autoPatterns = reactive<Record<string, WeekPattern[]>>({});

/**
 * 该签真正的开课记录（教学班）。
 * ★ 2026-11-24：原先一律取 `[0]`，多教学班下第 2 张卡会读到**第 1 条**配置的
 *   lessonsPerWeek / weekPatterns ⇒ 每周节次不同的两个班，单双周行数与非空方案全错
 *   （还会被后端按 lessonsPerWeek 补齐成「每周」）。按 offeringId 精确取，取不到再回落第一条。
 */
function offeringOf(e: PoolEntry): OfferingBrief | undefined {
  const list = offeringByCourse.value[String(e.courseId)] ?? [];
  if (e.offeringId) {
    const hit = list.find((o) => String(o.offeringId) === String(e.offeringId));
    if (hit) return hit;
  }
  return list[0];
}

/** 该签对应的「每周几节」——自动排课按它铺课 */
function slotsOf(e: PoolEntry): number {
  const off = offeringOf(e);
  return Math.min(7, Math.max(1, Number(off?.lessonsPerWeek ?? 1)));
}

/** 逐节方案 → 两列数值（单周共几节 / 双周共几节）。all 两周边都上，各算一次 */
function patternsToParity(arr: readonly WeekPattern[]) {
  let all = 0;
  let odd = 0;
  let even = 0;
  for (const v of arr) {
    if (v === 'odd') odd++;
    else if (v === 'even') even++;
    else all++;
  }
  return { odd: all + odd, even: all + even };
}

/** 两列数值 → 逐节方案（落库口径）。两边都上的记 all，多出来的分别记 odd / even */
function parityToPatterns(oddN: number, evenN: number): WeekPattern[] {
  const both = Math.min(oddN, evenN);
  const arr: WeekPattern[] = [];
  for (let i = 0; i < both; i++) arr.push('all');
  for (let i = both; i < oddN; i++) arr.push('odd');
  for (let i = both; i < evenN; i++) arr.push('even');
  return arr;
}

/** 打开弹窗时按库里 week_patterns 回填（长度对齐每周节次），只为展示 */
function resetAutoPatterns() {
  for (const e of autoEntries.value) {
    const n = slotsOf(e);
    const off = offeringOf(e);
    const stored = String(off?.weekPatterns ?? '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    autoPatterns[e.key] = Array.from({ length: n }, (_, i) => {
      const v = stored[i];
      return v === 'odd' || v === 'even' ? (v as WeekPattern) : 'all';
    });
  }
}

/** 落库明细（只读）：第 1 节每周 · 第 2 节双周 */
function patternDetail(e: PoolEntry): string {
  const NAME: Record<WeekPattern, string> = { all: '每周', odd: '单周', even: '双周' };
  const arr = autoPatterns[e.key] ?? [];
  return arr.map((v, i) => `第 ${i + 1} 节 ${NAME[v]}`).join(' · ');
}

/** 行内只读摘要：「每周 2 节」/「单 1 · 双 2」。改节奏请去「课程配置」 */
function patternText(e: PoolEntry) {
  const n = slotsOf(e);
  const p = patternsToParity(autoPatterns[e.key] ?? []);
  if (p.odd === n && p.even === n) return `每周 ${n} 节`;
  return `单 ${p.odd} · 双 ${p.even}`;
}

function pickAllEntries(v: boolean) {
  for (const e of autoEntries.value) poolPick[e.key] = v;
}

function openAuto() {
  if (!canAuto.value) {
    ElMessage.warning('当前账号没有自动排课的权限（admin:schedules:auto）');
    return;
  }
  if (!poolEntries.value.length) {
    // 池子空有两因：真的没课 / 全被外层筛选挡掉。分开提示，否则用户会以为库里没课。
    if (poolFilterExcluded.value > 0) {
      ElMessage.warning(`当前筛选下没有可排的课（有 ${poolFilterExcluded.value} 条被页面筛选排除），先清掉筛选再试`);
    } else {
      // 2026-11-30：排满后待排池是空的，这时最常见的诉求其实是「某周补一节」，
      // 直接给出可操作路径，别只报一句「没有可排的课」。
      ElMessage.info('待排课程为空（各课都已按配置排满）。要给某门课在某周单独补一节：点课表里的空格 → 选课程 → 重复方式选「仅本周一次」→ 保存');
    }
    return;
  }
  // 安全默认：每次打开都回到「跳过已在课表的签」，避免上一次勾选遗留成隐性重复排课
  autoIncludeScheduled.value = false;
  // 勾选状态也每次重置为「全选」：上一轮手动取消的课不该悄悄影响这一轮
  resetPoolPick();
  // 单双周按每门课的「每周节次」重建并回填上次方案（2026-11-19）
  resetAutoPatterns();
  if (!autoEntries.value.length) {
    ElMessage.warning(
      autoNotConfigured.value
        ? `待排池里的 ${autoNotConfigured.value} 条课都属于「未配置课程」：自动排课只收教师、班级、排课设置都齐的课，本次没有可自动排的对象。这些课可以直接在待排池里手动排（点卡片打开表单，或拖到课表格子）；想批量自动排，先到「课程管理 → 课程详情 → 课程配置」给每条教学班点「编辑教学班」，选好授课教师与上课班级并保存节奏`
        : '待排池里的签都对应「课程已在课表上」的放回记录，没有需要排的课；若要整门重排，先把该课全部节次放回'
    );
    return;
  }
  autoReport.value = null;
  autoProgress.value = '';
  // 班级不再在弹窗里选（2026-11-26 业主需求）：池子已按教学班拆卡，每张卡自带自己的班级，
  // 写入班级一律取卡片所属教学班的 target_classes（放回签优先沿用原课次班级）。
  autoVisible.value = true;
}

/**
 * 弹窗内一键清掉外层筛选（2026-11-03）。
 * ★ 为什么需要：外层筛了某门课/某位老师后，候选课可能只剩 1~2 条，用户在弹窗里看到的是
 *   「就这么点课」，不知道自己正漏排。给一个就地的出口，比让他关弹窗、找工具栏、再重开省事。
 * ★ 清六个：课程性质 / 课程 / 教师 / 专业 / 班级（这些都筛候选）+ 教室（会锁死落点）。
 *   学期不清——它决定「已排」判定范围，清掉等于换视界，与「把课放回来」不是一回事。
 *   清完池子变大，勾选态必须重置为全选。
 */
function clearFiltersForAuto() {
  filters.courseId = '';
  filters.teacherId = '';
  filters.major = '';
  filters.clazzName = '';
  filters.classroomId = '';
  filters.courseNature = '';
  resetPoolPick();
}

/**
 * 这张签**自带的**班级（= 它源自的那条放回课次的班级）。
 * 只有 `lesson-*` 签有：整门没排过的课（`course-*`）没有真实课次，返回 undefined。
 * ★ 只给 `entryClass`（写入口径）用，**不要拿它做班级筛选**——筛选用 `declaredClazzesOf`，
 *   后者对整门课还会读课程登记的 `targetClasses`。
 * ★ 也不要把 `targetClasses` 塞进这里：一门课可能登记了多个班，而一条课次只能写一个 `target_class`，
 *   拿数组第一项当写入值等于替用户瞎猜。
 */
function sourceClazzOf(entry: PoolEntry): string | undefined {
  if (!entry.key.startsWith('lesson-')) return undefined;
  const src = returnedCells.value.find(r => String(r.scheduleId) === entry.key.slice(7));
  return (src?.clazzName ?? '').trim() || undefined;
}

/**
 * 这张签**登记过**的班级集合 —— 只用于「按班级筛课」，不用于写入（写入仍走 `entryClass`）。
 * 来源按可信度排序：
 *   ① `lesson-*` 放回签：原课次的 `clazzName`（真实课次，最准，且只有一个）；
 *   ② `course-*` 整门课：课程行的 `targetClasses`（后端 5058079 起下发，`List<String>`，无班级时 `[]`）。
 * 返回 `undefined` = **不知道它属于哪个班**（不是"不属于"），调用方必须按"未知"处理并报数，
 * 绝不能当空数组处理后排除掉——那会让用户以为课丢了（审查线派单 §3 明确要求）。
 *
 * ★ `Array.isArray` 是刻意做成能力探测的：本机 8080 运行包还没换到 5058079，
 *   响应里**没有这个 key**。旧包下返回 undefined ⇒ 走"未知"分支 ⇒ 行为与接入前完全一致，
 *   既不报错也不误判。换包后自动生效，前端不用改第二次。
 */
function declaredClazzesOf(entry: PoolEntry): string[] | undefined {
  const own = sourceClazzOf(entry);
  if (own) return [own];
  if (!entry.key.startsWith('course-')) return undefined;
  const list = entry.targetClasses;
  if (!Array.isArray(list)) return undefined;
  const cleaned = list.map(x => String(x ?? '').trim()).filter(Boolean);
  return cleaned.length ? cleaned : undefined;
}

/**
 * 池子卡片第二行的区分信息（2026-11-05）：同名课程（高等数学/大学英语）并排时，
 * 卡片只显示课程名 + 教师名，同一位老师开两个学期就会看起来"完全重复"。
 *
 * ★ 不改数据、不合并：`course` 表是「开课记录」粒度（uk_course_code 唯一、course_name 无唯一约束、
 *   teacher_id/semester 均 NOT NULL），一门课多教师/多学期各一条是正常的多教学班。
 *   这里只把「学期 · 面向班级」显示出来，让用户一眼分辨哪条是哪条。
 */
function poolSubLabel(entry: PoolEntry): string {
  const parts: string[] = [];
  // 放回签优先显示原课次时间：一门课整周 5 节全放回时，靠「原 周X 第N节」区分是哪一节
  // （2026-11-16 起多张签已聚合成一张卡，这里显示的是第一张的原时间，节数由卡上「×N 节」角标报）
  if (entry.fromWeekday && entry.fromPeriodNo) {
    const wd = CN[entry.fromWeekday - 1] ?? '';
    const label = PERIODS.find(x => x.seq === entry.fromPeriodNo)?.label ?? `${entry.fromPeriodNo} 节`;
    // 2026-11-17：带上原教学周——同一门课每周复用同槽，不带周根本分不清是哪一周的那一节
    const wk = entry.fromWeekNo ? `第 ${entry.fromWeekNo} 周 ` : '';
    parts.push(`原 ${wk}周${wd} ${label}`);
  }
  const sem = (entry.semester ?? '').trim();
  if (sem) parts.push(sem);
  // 占位班级（`未分班`）当「没填」处理：否则选修课卡片会显示成「未分班」，
  // 看着像真有班级，和下一行的「选修 · 可不配班级」对不上
  const rawClazzes = declaredClazzesOf(entry) ?? [];
  const clazzes = rawClazzes.filter(n => !isNoClazzName(n));
  if (clazzes.length) parts.push(clazzes.join('、'));
  // 选修课没有面向班级是合法配置（2026-11-16 业主口径）：写出来，免得管理员看到「已配置却没有班级」又犯疑
  else if (isElectiveCourse(entry.courseType)) parts.push('选修 · 可不配班级');
  else if (rawClazzes.length) parts.push('班级未填');
  return parts.join(' · ');
}

/**
 * 这张签实际写入的班级，优先级：放回签的原课次班级 > 该教学班登记的班级。
 *
 * ★ 2026-11-26 业主需求「自动排课里面选班级去掉」：弹窗里的「默认班级」下拉与逐条班级下拉已移除，
 *   班级**只**来自数据本身 —— 池子已按教学班拆卡（2026-11-23），每张卡的 `targetClasses`
 *   就是它自己那条 `course_offering` 的面向班级，不需要也不该再让人手选一遍。
 * ★ 两处都要读到同一套口径（硬约束 clazzBusy、同班分天、写入的 targetClass），否则会出现
 *   「按 A 班排、写成 B 班」这种对不上的情况。
 * ★ 都取不到时返回空串（选修课可不配班级）⇒ 课次按「无班级」落库，与配置口径一致，
 *   不再有「兜底默认班级」可以掩盖配置缺失。
 */
function entryClass(entry: PoolEntry) {
  const own = sourceClazzOf(entry);
  if (own) return own;
  const declared = (entry.targetClasses ?? []).map(x => String(x ?? '').trim()).filter(x => !isNoClazzName(x));
  return declared.length ? declared[0] : '';
}

/**
 * 这张卡是否属于「多个教学班」的课（2026-11-23）。
 * 池子已按教学班拆卡，本函数只用于卡片上写「教学班 1/2」这类角标；
 * 判据优先用拆卡时算好的 `offeringTotal`，回落到后端下发的 `offeringCount`。
 */
function multiOffering(e: Pick<PoolEntry, 'offeringCount' | 'offeringTotal'>): boolean {
  return Number(e.offeringTotal ?? e.offeringCount ?? 0) > 1;
}

/**
 * 卡片对应的教学班标识（2026-11-23）：`（张老师 · 计算机2302）`。
 * 用于「排到本周」的结果提示——两张同名卡排完，只说课程名分不出是哪个班。
 * 没有 `offeringId`（单配置课）返回空串，提示保持原样。
 */
function teachingClassLabel(e: Pick<PoolEntry, 'offeringId' | 'teacherName' | 'targetClasses'>): string {
  if (!e.offeringId) return '';
  const parts: string[] = [];
  if (e.teacherName) parts.push(e.teacherName);
  const clazzes = (e.targetClasses ?? []).map(x => String(x ?? '').trim()).filter(x => !isNoClazzName(x));
  if (clazzes.length) parts.push(clazzes.join('、'));
  return parts.length ? `（${parts.join(' · ')}）` : '';
}

/* ---------- 自动排课落位规则（2026-10-22：贪心取首个空位 → 全候选打分择优） ----------
 * 原规则：外层按「周一→周五」、内层按「1→5 节」取第一个空位就 break ⇒
 * 8 门课会全堆进周一 2~5 节 + 周二 1~5 节，看着"排上了但没排开"。
 * 现规则：把 5×5=25 个格子全部过一遍硬约束，再按下面的权重打分取最低分。
 * 权重集中在这里，日后按业务口径调参只动这张表，不动结构。 */
/**
 * 自动排课的**兜底**周数：只在学期没配开始/结束日期时使用（2026-10-29 起与弹窗表单解耦）。
 * ★ 2026-10-30 更正：原来把它当唯一口径（写死 18 周），而学期实际 2026-08-24~2027-01-15 = 21 周，
 *   于是自动排课每次都少排 3 周、且起点跟着「当前浏览周」跑。真实周数以 termWeekCount 为准，
 *   本值退化为「学期没配日期时」的兜底值。
 * ★ 2026-11-12：兜底值改为读「教学周设置」（biz_config teaching.week.count），
 *   未取到才退 18。此前写死 18 与设置页缺省 16、学期真实 20 三处打架。
 */
const AUTO_WEEKS = computed(() => teachingWeekCount.value ?? 18);
/** 自动排课要铺的周数 = 学期真实周数（学期起点周一起算，含头尾）；学期没配日期回落 AUTO_WEEKS */
const termWeekCount = computed(() => {
  const anchor = termAnchorMonday.value;
  const end = parseDateOnly(currentTermInfo.value?.endDate);
  if (!anchor || !end) return AUTO_WEEKS.value;
  const days = Math.floor((end.getTime() - anchor.getTime()) / 86400000) + 1;
  // clamp 1~25（自动排课的安全上限，与历史口径一致）；手动排课的结束周上限走 termWeeksOf 的 1~30
  return Math.max(1, Math.min(25, Math.ceil(days / 7)));
});
/* ---------- 每门课的自动排课口径 ----------
 * 2026-11-16 业主口径：待排签上不再挂「每周 / 单周 / 双周」胶囊，自动排课一律**每周**铺满学期
 * （请求体不传 weekParity，接口层默认 'all'）。手动排课的「单双周重复」仍保留在新增课次弹窗里，
 * 那是建课次时的排课方式，与这里「自动排课口径」不是同一件事。
 * 原实现（2026-10-29 起）按签切换隔周，隔周次数 = 学期周数 / 2；摘掉胶囊后此分支不再可达，
 * 相关状态与汇总一并删除，避免留下「改了没生效」的死代码。 */
/**
 * 自动排课锁定的教室（外层「教室」筛选，2026-11-03 业主口径：**硬锁，排不进就报**）。
 * ★ 教室是排课的**落点**、不是课程属性，所以它做不了「筛掉哪些课」，只能约束「排到哪儿」。
 *   筛了 101 教室 ⇒ 每节课都必须真占到 101，占不到就算排不进（进报告），绝不偷偷换到别的教室。
 * ★ 空值 = 不锁，仍按容量最贴自动配（原行为）。
 */
const autoLockRoomId = computed(() => filters.classroomId || '');

/** 锁定教室对应的记录（弹窗文案与容量判断共用） */
const autoLockRoom = computed(() =>
  autoLockRoomId.value ? classroomsAll.value.find(r => String(r.classroomId) === autoLockRoomId.value) : undefined
);


/** 本学期自动排课会写入的日期范围（设置视图明示，避免「排了但没覆盖整学期」这种事后才发现的问题） */
const autoTermRangeLabel = computed(() => {
  const anchor = termAnchorMonday.value;
  const end = parseDateOnly(currentTermInfo.value?.endDate);
  if (!anchor || !end) return `未配置学期起止日期，按兜底 ${AUTO_WEEKS.value} 周铺`;
  const fmt = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return `学期第 1~${termWeekCount.value} 周（${fmt(anchor)} ~ ${fmt(end)}）`;
});

/**
 * 批次2（2026-11-12）：自动排课统一走后端 POST /schedules/auto-arrange，前端本地规划器已下线。
 * ★ 为什么不再本地规划：前端按 course 算、后端按 offering 算，两套口径并存正是录音里
 *   「课程混乱」的根因；且后端才握有教师资格闸门（capability）与学期锚点的唯一真值。
 * ★ 逐门调用 courseId 口径（后端幂等：已有课次的周自动跳过），因此「放回签」也走同一入口——
 *   后端只补缺失的周，不会重复排课。
 * ★ 班级（2026-11-26 起弹窗不再提供选择）：只取卡片所属教学班的班级（放回签优先沿用原课次班级）；
 *   教室锁定沿用外层「教室」筛选（后端 preferredClassroomId）。口径固定每周（不传 weekParity，接口层默认 'all'）。
 */
/*
 * 规则强度档位已取消（2026-12-01 业主要求）：排课规则对使用者不该有「调松紧」的旋钮——
 * 调松了课表乱、调紧了课排不满，管理员没有依据去判断该选哪档。后端仍认 ruleProfile 字段
 * （不传即按 standard），从此固定 standard，前端不再暴露。
 */

async function runAuto() {
  if (autoRunning.value) return;
  if (!autoSelected.value.length) {
    ElMessage.warning(autoEntries.value.length ? '一门课都没勾选，先在「参与排课」里勾上要排的课' : '没有可排的课');
    return;
  }
  // 单双周不再在本弹窗设置（2026-11-30 二次修订）：节奏以课程配置里存的 week_patterns 为准，
  // 请求体不带 weekPatterns ⇒ 后端读库里现值，不会因为弹窗里残留的方案把课程配置改掉。
  autoRunning.value = true;
  autoReport.value = null;
  const ok: string[] = [];
  const done: string[] = [];
  const skip: string[] = [];
  const tips: string[] = [];
  const entries = autoSelected.value;
  // 后端 skipped 的三种性质（见 AdminAutoArrangeServiceImpl）：幂等满 / 真无空档 / 其他前置校验
  const IDEM = /幂等跳过/;
  const NOSLOT = /无空闲|无空档|已被占用/;
  const CAP_RE = /已达总课时\s*(\d+)\s*节/;
  try {
    for (const [i, e] of entries.entries()) {
      autoProgress.value = `正在排「${e.courseName}」（${i + 1}/${entries.length}）`;
      try {
        const rows = await autoArrange({
          // ★ 2026-11-23：卡片 = 教学班。带 offeringId 的卡只排这一条配置（教师/班级/节奏都是它的）；
          //   单配置的课不带 offeringId，仍按整门课下发，行为与之前一致。
          ...(e.offeringId ? { offeringId: e.offeringId } : { courseId: e.courseId }),
          // 多个教学班时不能传 targetClass：后端会用它覆盖**每一条** offering 自己的班级，
          // 两个老师会被排进同一个班。要改班级请到课程详情「编辑教学班」。
          targetClass: multiOffering(e) ? undefined : entryClass(e).trim() || undefined,
          preferredClassroomId: autoLockRoomId.value || undefined,
          // 单双周（2026-11-30 二次修订）：不传 ⇒ 后端用课程配置里存的 week_patterns。
          // 本弹窗只读展示节奏，改配置请到「课程配置」，避免两处入口互相覆盖。
          // 只排当前学期（2026-11-13）：不传时后端也会排除已结束学期，但显式传更准
          termId: filters.termId || currentTermId.value || undefined
        });
        for (const r of rows ?? []) {
          const name = r.courseName || e.courseName;
          const placed = r.arranged ?? r.weeksPlaced?.length ?? 0;
          const weeks = r.weeksPlaced ?? [];
          const sk = r.skipped ?? [];
          const idem = sk.filter(s => IDEM.test(s.reason || ''));
          const noslot = sk.filter(s => NOSLOT.test(s.reason || ''));
          const others = sk.filter(s => !IDEM.test(s.reason || '') && !NOSLOT.test(s.reason || ''));
          // 配置体检用：后端「已达总课时 N 节」里的 N 就是 offering.total_lessons
          const capHit = sk.map(s => (s.reason || '').match(CAP_RE)).find(Boolean);
          const cap = capHit ? Number(capHit[1]) : null;
          // ★ arranged = 课次条数（后端 `setArranged(weeksPlaced.size())`，而 weeksPlaced 每插一条课次就 add 一次，
          //   所以 8 节 / 4 周会是 [1,1,2,2,3,3,4,4]）。每周节次要用「去重后的周数」反推，不能拿数组长度当周数。
          const uniqWeeks = new Set(weeks).size;
          const lpw = uniqWeeks ? Math.max(1, Math.round(placed / uniqWeeks)) : 1;
          // 一门课最多各出一行：宁可少说，也不要把 20 周逐条铺成 20 行（业主 11-16：重复太多）
          if (placed > 0) {
            ok.push(`「${name}」已排 ${placed} 节（${uniqWeeks || '?'} 周${weeks.length ? `：${weeksLabel(weeks)}` : ''}）`);
          } else if (idem.length && !noslot.length) {
            done.push(`「${name}」已按配置排满，本次无需再排（${idem.length} 周跳过）`);
          } else if (!sk.length && rows?.length) {
            done.push(`「${name}」本学期各周都已有课次，未排新课次`);
          }
          if (placed > 0 && idem.length) {
            done.push(`「${name}」其余 ${idem.length} 周已按配置排满，无需再排`);
          }
          if (noslot.length) {
            skip.push(`「${name}」教师/教室无空闲，${noslot.length} 周未排入${noslot.length <= 6 ? `（${weeksLabel(noslot.map(s => s.week).filter((w): w is number => typeof w === 'number'))}）` : ''}`);
          }
          // 其他原因（如「未配置节奏」「无教师」）原样带出，不兜底成「无空档」——那是猜
          if (others.length) {
            tips.push(`「${name}」${others[0].reason || '前置校验未通过'}${others.length > 1 ? `（同类 ${others.length} 周）` : ''}`);
          }
          // 配置体检（2026-11-16）：总节次该是多少由**学时**决定（1 节次 = 2 学时），
          // 不是「铺满学期」——64 学时 = 32 节 + 每周 2 节 = 16 周，学期 20 周里剩下的 4 周本来就不排。
          // 所以这里只比「配置值 vs 学时折算值」，别再建议「改成 学期周数×每周节次」（那会引导错误配置）。
          if (cap !== null && cap > 0) {
            const hours = Number(courseById.value.get(String(e.courseId))?.hours ?? 0);
            const expect = hours > 0 ? Math.ceil(hours / 2) : 0;
            if (expect > 0 && cap !== expect) {
              tips.push(
                `「${name}」排课设置的总节次是 ${cap} 节，与本课学时对不上：${hours} 学时 = ${expect} 节次（1 节次 110 分钟 = 2 学时）。` +
                  `到「课程管理 → 课程详情 → 课程配置 → 编辑教学班」把总学时改成 ${hours} 再排一次`
              );
            } else if (!expect) {
              tips.push(
                `「${name}」本次按配置的总节次 ${cap} 节排满（约 ${Math.ceil(cap / lpw)} 周），其余周不再排；` +
                  `若本课学时比这更多，请到「课程详情 → 课程配置 → 编辑教学班」核对总学时`
              );
            }
          }
        }
      } catch (err) {
        // 抛异常 = 这门课压根没参与（如「所选学期没有开课记录」），不是「排不上」，单独归入提示
        tips.push(`「${e.courseName}」未参与本次排课：${err instanceof Error ? err.message : String((err as { message?: string })?.message ?? err)}`);
      }
    }
    autoReport.value = { ok, done, skip, tips, okCount: ok.length, doneCount: done.length, skipCount: skip.length };
  } finally {
    autoRunning.value = false;
    autoProgress.value = '';
  }
  // 课时进度同步失效（2026-11-30）：排满的课要立刻「整学期已排完」移出待排栏，而不是等下次手动重拉
  await Promise.all([load(true), refreshOfferingProgress(entries.map(e => e.courseId))]);
}

/**
 * 周次列表 → 人话（2026-11-16）。
 * 连续区间压成「第 1–8 周」，零散的最多列 5 个再加「等 N 周」——
 * 后端 skipped 是按周给的，原样铺开会把弹窗刷成几十行（业主反馈「重复的课程太多」）。
 */
function weeksLabel(ws: number[]): string {
  const a = [...new Set(ws)].sort((x, y) => x - y);
  if (!a.length) return '';
  if (a.length === 1) return `第 ${a[0]} 周`;
  const contiguous = a.every((v, i) => i === 0 || v === a[i - 1] + 1);
  if (contiguous) return `第 ${a[0]}–${a[a.length - 1]} 周`;
  const head = a.slice(0, 5).join('、');
  return a.length > 5 ? `第 ${head} 等 ${a.length} 周` : `第 ${head} 周`;
}

/* ---------- 按班成池（批次5 B-9，后端 f3118e42，2026-11-13） ----------
 * 录音（11-11）原话「必修课按行政班直接分进去，不让学生选；只有选修课才开放选课」。
 * 缺口：整建制排课要先想得起"这个班这学期有哪些必修课"，页面此前只能从课程角度反查，
 * 管理员得自己拼班级→课程清单。这里选班拉池（/schedules/clazz-pool），逐门点「排课」
 * 复用 autoArrange（幂等，已排的周自动跳过），排完就地刷新计数。
 * 班级下拉只列班级主表登记过的班（池接口按 clazzId 定位）——主表没登记的班先去基础数据补档。 */
const poolVisible = ref(false);
const poolLoading = ref(false);
const poolClazzId = ref('');
const poolClazzName = computed(() => {
  const hit = Object.entries(clazzIdByName.value).find(([, v]) => v === poolClazzId.value);
  return hit?.[0] || '';
});
const poolRows = ref<ClazzPoolItem[]>([]);
const poolRunningKey = ref('');
const poolResults = ref<string[]>([]);
/** 有主键的班级下拉选项（名→id），按名排序 */
const poolClazzOptions = computed(() =>
  Object.entries(clazzIdByName.value)
    .map(([label, value]) => ({ label, value }))
    .sort((a, b) => a.label.localeCompare(b.label, 'zh-Hans-CN'))
);
/** 行是否已排满（scheduledCount ≥ 周数）——已排满仍可重排（幂等跳过），只做提示不拦 */
function poolFull(r: ClazzPoolItem) {
  const sc = r.scheduledCount ?? 0;
  return sc > 0 && r.weekCount != null && sc >= r.weekCount;
}

/**
 * 选修课不进「按班池」的原因（2026-11-25 业主实测反馈：选「计算机2301」只回 2 门，选修课不见了）。
 *
 * 后端 `/schedules/clazz-pool` 的 SQL 是 `json_contains(target_classes, 当前班级)`，
 * 而选修课的 target_classes 是**可报名范围**、通常为空（不绑班）⇒ 任何班都匹配不到它。
 * 这不是漏查，是语义决定的：选修课不属于某个行政班，硬塞进「整建制必修」池会误导。
 *
 * 所以弹窗里单列一块「本学期选修课」，直接在这里排（不传 targetClass：课排一次全校共用）；
 * 主待排池里同样能排，两条入口排的是同一条开课记录，幂等不重复。
 */
interface ElectivePoolRow {
  key: string;
  offeringId: string;
  courseName: string;
  teacherName: string;
  weekFrom: number | null;
  weekCount: number | null;
  studentCount: number;
  configured: boolean;
}
const poolElectives = computed<ElectivePoolRow[]>(() => {
  const rows: ElectivePoolRow[] = [];
  // 只看当前学期：/courses/{id}/offerings 会把这门课历次开课全带回来，
  // 不筛就会把上学期的选修也列进「本学期选修课」
  const term = String(filters.termId || currentTermId.value || '');
  for (const c of poolCourses.value) {
    if (!isElectiveCourse(c.courseType)) continue;
    for (const o of offeringByCourse.value[String(c.courseId)] ?? []) {
      if (term && String(o.termId ?? '') && String(o.termId) !== term) continue;
      rows.push({
        key: String(o.offeringId),
        offeringId: String(o.offeringId),
        courseName: c.courseName,
        teacherName: (o.teacherName || '').trim() || '未定',
        weekFrom: o.weekFrom ?? 1,
        weekCount: o.weekCount ?? null,
        studentCount: Number(o.studentCount ?? 0),
        // 字段缺失（旧包）按已配置处理，只有明确 0 才算未配置 —— 与池子体检口径一致
        configured: Number(o.scheduleConfigured ?? 1) !== 0
      });
    }
  }
  return rows;
});

async function openClazzPool() {
  if (!canClazzPool.value) {
    ElMessage.warning('当前账号没有按班排课的权限（admin:schedules:clazzPool）');
    return;
  }
  poolVisible.value = true;
  poolResults.value = [];
  poolRows.value = [];
  poolClazzId.value = '';
  await loadPickers();
}

async function loadPool() {
  if (!poolClazzId.value) {
    poolRows.value = [];
    return;
  }
  poolLoading.value = true;
  poolResults.value = [];
  try {
    poolRows.value = await fetchClazzPool(poolClazzId.value);
  } catch {
    poolRows.value = [];
  } finally {
    poolLoading.value = false;
  }
}

/** 逐门自动排课：targetClass 固定传所选班级（池是按班拉出来的，别让 offering 首选班把课带去别的班） */
async function runPoolRow(row: ClazzPoolItem) {
  if (poolRunningKey.value) return;
  const key = String(row.offeringId);
  poolRunningKey.value = key;
  try {
    const rows = await autoArrange({ offeringId: row.offeringId, targetClass: poolClazzName.value || undefined });
    for (const r of rows ?? []) {
      const name = r.courseName || row.courseName;
      const placed = r.arranged ?? r.weeksPlaced?.length ?? 0;
      // 整开课被前置校验跳过（未配置节奏 / 无教师）：把后端原因原样带出来，别吞成「无空档」
      const blocking = (r.skipped ?? []).find(x => x.week === 0);
      if (blocking) poolResults.value.push(`「${name}」→ ${blocking.reason || '前置校验未通过，已跳过'}`);
      else if (placed > 0) poolResults.value.push(`「${name}」→ 已排 ${placed}/${r.totalWeeks ?? '?'} 周`);
      else poolResults.value.push(`「${name}」→ 本学期各周已有课次或无空档，未排新课次`);
    }
  } catch (err) {
    poolResults.value.push(`「${row.courseName}」→ ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    poolRunningKey.value = '';
  }
  await Promise.all([loadPool(), load(true)]);
}

/**
 * 选修课排课：**不传 targetClass**。
 * 选修课没有（也不需要）行政班归属，传班名会把它绑到某个班上，与「全校共用一套课表」矛盾。
 */
async function runElectiveRow(row: ElectivePoolRow) {
  if (poolRunningKey.value) return;
  poolRunningKey.value = row.key;
  try {
    const rows = await autoArrange({ offeringId: row.offeringId });
    for (const r of rows ?? []) {
      const name = r.courseName || row.courseName;
      const placed = r.arranged ?? r.weeksPlaced?.length ?? 0;
      const blocking = (r.skipped ?? []).find(x => x.week === 0);
      if (blocking) poolResults.value.push(`「${name}」（选修）→ ${blocking.reason || '前置校验未通过，已跳过'}`);
      else if (placed > 0) poolResults.value.push(`「${name}」（选修）→ 已排 ${placed}/${r.totalWeeks ?? '?'} 周`);
      else poolResults.value.push(`「${name}」（选修）→ 本学期各周已有课次或无空档，未排新课次`);
    }
  } catch (err) {
    poolResults.value.push(`「${row.courseName}」（选修）→ ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    poolRunningKey.value = '';
  }
  await load(true);
}

/* ---------- 批量放回待排（2026-10-30）：课程级批量入口 ----------
 * 缺口：原来只有单节放回（C-22：拖到池子 / 详情弹窗）⇒ 取消整门课要重复 21 次；
 *   10-29 清空整张课表（417 条）时页面根本没有入口，是走接口脚本删的。
 * 设计：按课程聚合（该范围内共几节），选中课程一次性软删 —— 与单节放回**同一个端点**，
 *   所以回池口径、撤销能力、报告文案全部一致，不引入第二套删除语义。
 * 并发：后端没有批量删端点，仍逐条 DELETE；沿用 createBatch 实测结论（6 路稳定，12 路打满连接池）。 */
interface ReturnGroup {
  courseId: string;
  courseName: string;
  teacherName: string;
  count: number;
}
const returnVisible = ref(false);
const returnLoading = ref(false);
const returnRunning = ref(false);
const returnProgress = ref('');
/** 放回范围：整学期（选中学期起止）/ 本周（当前浏览周） */
const returnScope = ref<'term' | 'week'>('term');
const returnGroups = ref<ReturnGroup[]>([]);
/** courseId -> 该课程待放回的 scheduleId 列表（聚合时顺手记下，删除时不再二次查询） */
const returnCellIds = ref<Record<string, Array<string | number>>>({});
const returnPicked = ref<string[]>([]);

/** 放回范围对应的日期区间：整学期取选中学期（没有则取当前学期），缺日期时回落本周 */
function returnRange() {
  if (returnScope.value === 'week') return { startDate: weekStartStr.value, endDate: weekEndStr.value };
  const term = terms.value.find(t => String(t.termId) === String(filters.termId || currentTermId.value));
  const s = parseDateOnly(term?.startDate);
  const e = parseDateOnly(term?.endDate);
  return s && e ? { startDate: fmt(s), endDate: fmt(e) } : { startDate: weekStartStr.value, endDate: weekEndStr.value };
}

async function loadReturnGroups() {
  returnLoading.value = true;
  returnProgress.value = '';
  try {
    const range = returnRange();
    const base = {
      ...range,
      termId: filters.termId || undefined,
      schoolId: filters.schoolId || undefined,
      includeDeleted: false
    };
    // ★ 2026-11-27 修：原来只拉一页 `pageSize: 1000`，课次超过 1000 时（现网整学期 1164 条）
    //   弹窗里只有前 1000 条，「全选放回」恰好放回 1000 条，剩下的课次留在课表上 ——
    //   表现成「点了放回，课表还有课」。改成循环翻页拉全量（每页 500，按 total 收敛）。
    const PAGE = 500;
    const rows: ScheduleCell[] = [];
    for (let p = 1; p <= 40; p++) {
      const res = await listSchedules({ ...base, page: p, pageSize: PAGE });
      const chunk = res?.list ?? [];
      rows.push(...chunk.filter(c => !c.deleted));
      const total = Number(res?.total ?? 0);
      if (chunk.length < PAGE) break;
      if (total && p * PAGE >= total) break;
    }
    const ids: Record<string, Array<string | number>> = {};
    const groups = new Map<string, ReturnGroup>();
    for (const c of rows) {
      const k = String(c.courseId);
      (ids[k] ??= []).push(c.scheduleId);
      const g = groups.get(k);
      if (g) g.count++;
      else groups.set(k, { courseId: k, courseName: c.courseName ?? '—', teacherName: c.teacherName ?? '', count: 1 });
    }
    returnCellIds.value = ids;
    returnGroups.value = [...groups.values()].sort((a, b) => b.count - a.count || a.courseName.localeCompare(b.courseName));
    // 默认全选：这个入口最常见的用法就是「整张课表退回待排」（10-29 业主的原话）
    returnPicked.value = returnGroups.value.map(g => g.courseId);
  } catch {
    ElMessage.error('拉取课次失败，请稍后重试');
    returnGroups.value = [];
    returnCellIds.value = {};
    returnPicked.value = [];
  } finally {
    returnLoading.value = false;
  }
}

async function openReturn() {
  if (!canRemoveSch.value) {
    ElMessage.warning('当前账号没有放回待排的权限（admin:schedules:remove）');
    return;
  }
  returnPicked.value = [];
  returnGroups.value = [];
  returnCellIds.value = {};
  returnVisible.value = true;
  await loadReturnGroups();
}

/** 切范围：重新聚合（旧的选择作废，避免「整学期选的课」被带到「本周」范围上） */
async function switchReturnScope(scope: 'term' | 'week') {
  if (returnRunning.value || returnScope.value === scope) return;
  returnScope.value = scope;
  await loadReturnGroups();
}

/** 已选课程合计要放回的条数（页脚与按钮文案都读它，保证「点之前就知道删多少」） */
const returnPickCount = computed(() =>
  returnPicked.value.reduce((n, cid) => n + (returnCellIds.value[cid]?.length ?? 0), 0)
);

/** 执行放回：两道确认 → 6 路并发软删 → 回读刷新（失败条目如实计入，不假装成功） */
async function runReturn() {
  if (returnRunning.value) return;
  if (!canRemoveSch.value) {
    ElMessage.warning('当前账号没有放回待排的权限（admin:schedules:remove）');
    return;
  }
  const ids = returnPicked.value.flatMap(cid => returnCellIds.value[cid] ?? []);
  if (!ids.length) return;
  try {
    await ElMessageBox.confirm(
      `将把选中的 ${returnPicked.value.length} 门课、共 ${ids.length} 条课次放回待排池（软删，之后可重新排课）。确定放回？`,
      '批量放回待排',
      { type: 'warning', confirmButtonText: '确认放回', cancelButtonText: '取消' }
    );
  } catch {
    return; // 用户取消
  }
  returnRunning.value = true;
  let cursor = 0;
  let done = 0;
  let failed = 0;
  const CONCURRENCY = 6;
  const worker = async () => {
    while (cursor < ids.length) {
      const i = cursor++;
      try {
        const r = await deleteSchedule(ids[i]);
        // r 为空（响应体缺失）也按失败计：放回是否有 404/false 是唯一可信判据
        if (!r || r.removed === false) failed++;
      } catch {
        failed++;
      }
      done++;
      returnProgress.value = `已放回 ${done}/${ids.length}${failed ? `（失败 ${failed}）` : ''}`;
    }
  };
  try {
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, ids.length) }, worker));
  } finally {
    returnRunning.value = false;
  }
  if (failed) ElMessage.warning(`已放回 ${done - failed} 条，${failed} 条失败（可重试）`);
  else ElMessage.success(`已放回 ${done} 条课次`);
  const touched = [...returnPicked.value];
  returnVisible.value = false;
  returnProgress.value = '';
  // 两件事一起刷（2026-11-30）：① 本周课次（软删行 = 放回签，进待排池）；
  // ② 课时进度（scheduleCount 减掉，否则整学期排满的课仍被判「已排完」而不出签）
  await Promise.all([load(true), refreshOfferingProgress(touched)]);
}

/* ---------- 发布课表（C-24）：draft→published，整学期口径 ----------
 * ★ 新建课次 = 未发布（学生/教师端不可见，卡片带「未发布」灰标）；
 *   点发布后其他端才可见。已发布课次再改动保持已发布（2026-10-19 拍板）。 */
async function onPublish() {
  if (!canPublish.value) {
    ElMessage.warning('当前账号没有发布课表的权限（admin:schedules:publish）');
    return;
  }
  try {
    await ElMessageBox.confirm(
      '将把全部未发布的课次设为已发布（整学期范围），学生端/教师端即可看到。已发布过的课次不受影响。确定发布？',
      '发布课表',
      { confirmButtonText: '发布', cancelButtonText: '取消', type: 'warning' }
    );
  } catch {
    return; // 用户取消
  }
  const res = await publishSchedules();
  ElMessage.success(res.published > 0 ? `已发布 ${res.published} 条课次` : '没有需要发布的课次');
  await load(true);
}

/* ---------- 导出：前端本地 CSV（2026-10-20 加维度：总表 / 按教师 / 按教室） ---------- */
function exportCsv(mode: 'week' | 'teacher' | 'classroom' = 'week') {
  const rows = (filtered.value.length ? filtered.value : allCells.value).slice();
  if (!rows.length) {
    ElMessage.info('当前没有可导出的课次');
    return;
  }
  rows.sort((a, b) => (a.weekday ?? 0) - (b.weekday ?? 0) || (a.periodNo ?? 0) - (b.periodNo ?? 0));
  const line = (cols: (string | number | undefined)[]) =>
    cols.map(v => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',');
  const head = ['节次', '时间', '星期', '课程', '班级', '教师', '教室', '备注'];
  const rowLine = (r: ScheduleCell) => {
    const p = PERIODS.find(x => x.seq === r.periodNo);
    return line([
      p?.label ?? String(r.periodNo ?? ''),
      p ? timeRange(p) : '',
      `周${CN[(r.weekday ?? 1) - 1]}`,
      r.courseName ?? '',
      r.clazzName ?? '',
      r.teacherName ?? '',
      r.roomName ?? '',
      r.note ?? ''
    ]);
  };
  let csv = '';
  let nameSuffix = '';
  if (mode === 'week') {
    csv = [line(head), ...rows.map(rowLine)].join('\r\n');
  } else {
    // 分组导出：同一份数据换聚合视角（教师课表 / 教室课表），组间空行分隔
    const keyOfRow = mode === 'teacher' ? (r: ScheduleCell) => r.teacherName || '未指定教师' : (r: ScheduleCell) => r.roomName || '未指定教室';
    const groups = new Map<string, ScheduleCell[]>();
    for (const r of rows) {
      const k = keyOfRow(r);
      const list = groups.get(k);
      if (list) list.push(r);
      else groups.set(k, [r]);
    }
    const parts: string[] = [];
    for (const [k, list] of [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0], 'zh'))) {
      parts.push(line([`${mode === 'teacher' ? '教师' : '教室'}：${k}`]), ...list.map(rowLine), '');
    }
    csv = parts.join('\r\n');
    nameSuffix = mode === 'teacher' ? '_按教师' : '_按教室';
  }
  const blob = new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `课表${nameSuffix}_${weekStartStr.value}_${weekEndStr.value}.csv`;
  a.click();
  URL.revokeObjectURL(url);
  ElMessage.success(
    mode === 'week' ? '课表已导出（CSV，可用 Excel/WPS 打开）' : `已按${mode === 'teacher' ? '教师' : '教室'}分组导出`
  );
}

onMounted(async () => {
  // 拖拽自动滚动只挂一次全局监听（捕获阶段，见 onDocDragOver）
  document.addEventListener('dragover', onDocDragOver, true);
  document.addEventListener('drop', onDocDragFinish, true);
  document.addEventListener('dragend', onDocDragFinish, true);
  // 节次配置不进 await 链：兜底初值已让表格行结构成立，接口晚到只晚一帧重渲染，
  // 没必要让它拖慢课表与下拉的首屏
  void loadPeriods();
  await Promise.all([load(), loadPickers()]);
  // 撤销栈恢复放在数据加载之后：判定「同一学期」依赖 currentTermId 已就绪（2026-10-30 E 项）
  restoreUndo();
});

onUnmounted(() => {
  stopDragAutoScroll();
  document.removeEventListener('dragover', onDocDragOver, true);
  document.removeEventListener('drop', onDocDragFinish, true);
  document.removeEventListener('dragend', onDocDragFinish, true);
});

/** 学期切换（服务端过滤）⇒ 重查本周课次 */
watch(
  () => [filters.termId, filters.schoolId],
  () => load()
);
</script>

<template>
  <!-- 节次降级提示（施工项 #3）：只在兜底生效时出现；用中性警示色而非红底——
       页面此时是完全可用的，红底"操作被拒"的既有语义会把人吓去查权限 -->
  <div v-if="periodsFallback" class="periods-fallback" role="status">
    <ZkIcon name="info" :size="15" style="flex: none" />
    <span>{{ PERIODS_FALLBACK_TIP }}</span>
  </div>
  <!-- 只读提示（2026-11-15 补权限门禁）：排课页主交互是拖动，无权限时按钮会消失、拖动会被拦，
       「东西不见了但没解释」比报错更让人迷惑 ⇒ 页面顶部直接说明缺什么 -->
  <div v-if="readOnly" class="readonly-banner" role="status">
    <ZkIcon name="lock" :size="15" style="flex: none" />
    <span>当前账号对课表为<b>只读</b>：没有排课 / 调整 / 发布权限，拖动与相关按钮均不可用。如需编辑，请管理员在「角色管理」授予排课相关权限。</span>
  </div>
  <div class="page-head">
    <h1>智能排课</h1>
    <div class="actions">
      <!-- trigger 默认 hover：点一下不开菜单，键盘 / 触屏用户到不了导出 ⇒ 改点击触发 -->
      <el-dropdown trigger="click" @command="(m: 'week' | 'teacher' | 'classroom') => exportCsv(m)">
        <button class="btn btn-outline" type="button">
          <ZkIcon name="download" :size="16" style="margin-right: 4px" />导出课表<i class="icaret" aria-hidden="true"></i>
        </button>
        <template #dropdown>
          <el-dropdown-menu>
            <el-dropdown-item command="week">本周总课表</el-dropdown-item>
            <el-dropdown-item command="teacher">按教师分组（教师课表）</el-dropdown-item>
            <el-dropdown-item command="classroom">按教室分组（教室课表）</el-dropdown-item>
          </el-dropdown-menu>
        </template>
      </el-dropdown>
      <!-- 手动排课与自动排课必须并排：录音（11-10 教学讨论）原话「手动排课这个功能放到自动排课
           那一边，排在一起了，要不然这两个按钮都分得太远了」。入口只打开已有的「新增课次」表单，
           字段正好是录音点名的 课程 / 教师 / 班级 / 教室 / 节次 / 星期，不另做第二套表单；
           教师下拉已放开为全量教师（录音「手动排课也要覆盖所有老师」）。 -->
      <button
        v-if="canCreate"
        class="btn btn-outline"
        type="button"
        title="课程配置：指定课程、教师、班级与排课节奏（周范围/每周节数/总课时）——上课时间由自动排课生成，这里不选；也可把下方待排课程拖进课表格子手动排"
        @click="openCreate(null, null)"
      >
        <ZkIcon name="pencil" :size="16" style="margin-right: 4px" />手动排课
      </button>
      <!-- 按班排课（批次5 B-9）：录音「必修课按行政班直接分进去」——选班拉必修课清单，逐门自动排。
           2026-11-23 业主：与「自动排课」调换位置（按班排课在前）。 -->
      <button
        v-if="canClazzPool"
        class="btn btn-outline"
        type="button"
        title="按行政班整建制排课：选一个班，拉出本学期面向该班的必修课清单，逐门自动排入课表"
        @click="openClazzPool"
      >
        <ZkIcon name="layers" :size="16" style="margin-right: 4px" />按班排课
      </button>
      <button v-if="canAuto" class="btn btn-primary" title="把待排课程自动找空闲时段排入课表" @click="openAuto">
        <ZkIcon name="zap" :size="16" style="margin-right: 4px" />自动排课
      </button>
    </div>
  </div>

  <div class="toolbar">
    <div class="right" style="gap: 8px; flex-wrap: wrap; width: 100%">
      <div class="week-nav">
        <el-date-picker
          :model-value="weekStart"
          type="date"
          placeholder="选择日期"
          style="width: 140px; height: 38px; --el-component-size: 38px"
          :clearable="false"
          :editable="false"
          @update:model-value="onDatePick"
        />
      </div>
      <!-- 学期：不带 clearable（有值时悬停显示叉叉会挤掉箭头、观感与其他框不一），但选项表头补一条
           「全部学期」⇒ 选完仍有回去的路，不用刷新页面 -->
      <!-- 宽度单独放宽：学期名是长值（「2026-2027学年第1学期」11 字），.f-select 均分到 110px 时
           只显示「2026-2027学年…」，看不出是第 1 还是第 2 学期（2026-11-13 全页巡查实测） -->
      <el-select
        v-model="filters.termId"
        class="f-select"
        style="min-width: 190px"
        placeholder="全部学期"
      >
        <el-option label="全部学期" value="" />
        <el-option v-for="t in terms" :key="t.termId" :label="t.name" :value="String(t.termId)" />
      </el-select>
      <!-- 学校：≥2 个学校才显示（单校筛选无意义），按课程的 school_id 过滤课表与待排池；
           school 表是「学校」级（贵州大学），不是院系 ⇒ 文案用学校 -->
      <el-select
        v-if="schools.length > 1"
        v-model="filters.schoolId"
        class="f-select"
        placeholder="全部学校"
        clearable
        filterable
      >
        <el-option v-for="s in schools" :key="s.schoolId" :label="s.name" :value="String(s.schoolId)" />
      </el-select>
      <!-- 筛选下拉：filterable = 输入关键字搜索选项；clearable = 一键清空该维度 -->
      <el-select v-model="filters.major" class="f-select" placeholder="全部专业" clearable filterable>
        <el-option v-for="o in majorOptions" :key="o.value" :label="o.label" :value="o.value" />
      </el-select>
      <!-- 课程性质（2026-11-26 业主需求：「课表增加筛选：必修与选修」）：只分两类，
           选修类（elective / general）归「选修」，其余（required/core/public/practice/空值）归「必修」。
           与其它维度一样同时作用于课表与待排池，保证「看得到的课」和「能排的课」是同一批。 -->
      <el-select
        v-model="filters.courseNature"
        class="f-select"
        placeholder="必修/选修"
        clearable
        title="只看必修课或只看选修课"
      >
        <el-option label="必修课" value="required" />
        <el-option label="选修课" value="elective" />
      </el-select>
      <el-select v-model="filters.courseId" class="f-select" placeholder="全部课程" clearable filterable>
        <el-option v-for="o in courseOptions" :key="o.value" :label="o.label" :value="o.value" />
      </el-select>
      <el-select v-model="filters.clazzName" class="f-select" placeholder="全部班级" clearable filterable>
        <el-option v-for="o in clazzOptions" :key="o.value" :label="o.label" :value="o.value" />
      </el-select>
      <el-select v-model="filters.teacherId" class="f-select" placeholder="全部教师" clearable filterable>
        <el-option v-for="o in teacherOptions" :key="o.value" :label="o.label" :value="o.value" />
      </el-select>
      <div class="room-filter">
        <el-select v-model="filters.classroomId" class="f-select" placeholder="全部教室" clearable filterable>
          <el-option v-for="o in roomOptions" :key="o.value" :label="o.label" :value="o.value" />
        </el-select>
        <button class="btn btn-outline" title="查看所有教室" @click="openRooms">
          <ZkIcon name="list-checks" :size="14" style="margin-right: 4px" />打开
        </button>
      </div>
      <!-- 六个维度叠起来能叠到"课表一片空"，逐个清太累 ⇒ 有任一筛选时给一个总入口 -->
      <button
        v-if="anyFilter"
        class="btn btn-outline btn-sm"
        type="button"
        title="清空全部筛选"
        @click="clearFilters"
      >
        <ZkIcon name="refresh-cw" :size="13" style="margin-right: 4px" />清空筛选
      </button>
      <!-- 冲突计数徽标（本地推导，口径与后端一致：同节次同教师 / 同教室） -->
      <span v-if="conflictCount" class="badge badge-error">
        <ZkIcon name="alert-triangle" :size="12" style="margin-right: 4px" />{{ conflictCount }} 处冲突待调整
      </span>
      <!-- 冲突处置与视角概览已移到课表下方（2026-10-22 用户要求），工具栏只留上方这枚冲突计数徽标 -->
    </div>
  </div>

  <!-- 课程池：拖动排课的来源 -->
  <div
    class="card card-pad pool-card"
    :class="{ 'pool-drop-target': poolDragOver }"
    @dragover="onPoolDragOver"
    @dragleave="onPoolDragLeave"
    @drop="onPoolDrop"
  >
    <span v-if="poolDragOver" class="pool-drop-hint">
      <ZkIcon name="undo-2" :size="16" />松手放回待排课程
    </span>
    <div class="pool-head">
      <!-- 卡片标题改「课程池」（2026-11-26）：左栏本身已叫「待排课程」，两处同名会让人
           以为标题在重复标注同一栏；这块实际是「待排 + 未配置」的合集。 -->
      <span class="card-title"><ZkIcon name="list-checks" :size="16" />课程池</span>
      <span class="small muted">
        <!-- 计数单位是「教学班」而不是「门课」：2026-11-23 起一门课多个教学班（教师/班级不同）
             会拆成多张卡，写「N 门课」与实际卡数对不上 -->
        待排 {{ poolChipCount }} 个教学班 · {{ poolPendingSlots }} 节（可自动排 {{ poolCfgCounts.ready }} · 未配置
        {{ poolCfgCounts.unready }}）<template v-if="poolWeekDoneStats.cards">
          · 另有 {{ poolWeekDoneStats.cards }} 个教学班不在待排<template v-if="poolCourseDoneCards">（其中
          {{ poolCourseDoneCards }} 个整学期课时已排完）</template></template>
        <template v-if="poolFilterExcluded">· 另有 {{ poolFilterExcluded }} 节被筛选排除</template>
        <template v-if="poolColumnFiltered">· 栏内筛选再挡掉 {{ poolColumnFiltered }} 张</template>
        —— 拖到下方课表格子完成排课
      </span>
      <span class="spacer" style="flex: 1"></span>
      <button class="btn btn-outline btn-sm" title="展开待排课程" @click="openPoolPanel">
        <ZkIcon name="eye" :size="13" style="margin-right: 4px" />展开
      </button>
      <!-- 「添加课程」原按钮名会让人以为在加基础课程（实际上是新建 1 节课次），与页头「手动排课」
           同一个动作 ⇒ 改名对齐，避免两处按钮看着是两个功能 -->
      <button v-if="canCreate" class="btn btn-outline btn-sm" title="新建课次" @click="openCreate(null, null)">
        <ZkIcon name="plus" :size="13" style="margin-right: 4px" />新建课次
      </button>
      <span v-if="draggingCourse" class="badge badge-info">
        <ZkIcon name="grip-vertical" :size="12" style="margin-right: 4px" />正在拖动：{{ draggingCourse.courseName }}
      </span>
      <span v-else-if="draggingCell" class="badge badge-info">
        <ZkIcon name="move" :size="12" style="margin-right: 4px" />正在拖动：{{ draggingCell.courseName }}
      </span>
    </div>
    <!-- 两栏（2026-11-16 业主口径）：已配置 = 自动排课的唯一候选来源；未配置 = 只能手动排。
         每栏自带搜索（课程名/教师名）与教师筛选，互不影响；外层工具栏的筛选仍然两栏同时生效。 -->
    <div v-if="poolCourses.length" class="pool-cols">
      <section
        v-for="col in poolColumns"
        :key="col.key"
        class="pool-col"
        :class="`pool-col-${col.key}`"
        :data-pool-col="col.key"
      >
        <div class="pool-col-head">
          <span class="pool-col-title">
            <ZkIcon :name="col.icon" :size="13" />{{ col.title }}
            <span class="pool-col-count">{{ col.entries.length }}<template v-if="col.entries.length !== col.count"> / {{ col.count }}</template></span>
          </span>
          <span class="spacer" style="flex: 1"></span>
          <span class="small muted pool-col-hint">{{ col.hint }}</span>
        </div>
        <div class="pool-col-tools">
          <el-input
            v-model="poolColKeyword[col.key]"
            placeholder="搜索课程或教师"
            size="small"
            clearable
            class="pool-col-search"
          >
            <template #prefix><ZkIcon name="search" :size="12" /></template>
          </el-input>
          <el-select
            v-model="poolColTeacher[col.key]"
            placeholder="全部教师"
            size="small"
            clearable
            filterable
            class="pool-col-teacher"
          >
            <el-option v-for="o in teacherOptions" :key="o.value" :label="o.label" :value="o.value" />
          </el-select>
        </div>
        <div v-if="col.entries.length" class="pool-list">
          <div
            v-for="c in col.entries"
            :key="c.key"
            class="pool-chip"
            :class="{ 'is-unconfigured': c.cfg === 'none' }"
            :draggable="canCreate"
            :title="poolChipTitle(c)"
            @dragstart="onDragStart(c, $event)"
            @dragend="onDragEnd"
            @click="openCreate(null, null, { courseId: String(c.courseId), offeringId: c.offeringId })"
          >
            <ZkIcon name="grip-vertical" :size="13" class="grip" />
            <!-- 两列布局（2026-11-16 业主口径：每行显示两门课）：卡片变窄后，课程名与元信息
                 拆成上下两行——课程名独占一行才好省略，元信息（教师/人数/原节次）放第二行，
                 否则横向挤在一行时只剩课程名看得见。 -->
            <div class="chip-body">
              <div class="chip-top">
                <b class="chip-name">{{ c.courseName }}</b>
                <!-- 多节待排（2026-11-16）：同课程的多张签已聚合成一张卡，这里报节数；
                     有它时优先于配置角标（栏标题已说明配置状态），避免角标把课程名挤掉 -->
                <span
                  v-if="c.count > 1"
                  class="badge chip-badge chip-count"
                  :title="`该课有 ${c.count} 节待排（来自「放回」的课次记录）：拖一次排回一节，点卡片可只排其中一节`"
                >×{{ c.count }} 节</span>
                <!-- 未配置原因角标（2026-11-16）：从「未配置」三个字改成**缺什么就写什么**——
                     缺排课设置 / 未配 1/2 / 缺教师 / 缺班级 / 缺教师·班级 / 未建开课。
                     起因：业主发现「已配置课程」里有课连教师和班级都没选，说明只判排课节奏不够；
                     归到未配置栏之后，角标必须指明该去补哪一步。 -->
                <span
                  v-else-if="!isCfgReady(c.cfg)"
                  class="badge badge-warning chip-badge"
                  :title="cfgGapTip(c)"
                >{{ cfgGapLabel(c) }}</span>
              </div>
              <div class="chip-bottom">
                <span class="chip-meta">{{ c.teacherName || '未指定教师' }} · {{ c.studentCount ?? 0 }} 人</span>
                <!-- 同名课程区分（2026-11-05）：course 表是开课记录粒度，一师一学期一条，
                     只显示课程名会让多教学班看起来像重复数据；这里补「学期 · 面向班级」。 -->
                <span v-if="poolSubLabel(c)" class="chip-meta pool-sub" :title="poolSubLabel(c)">{{ poolSubLabel(c) }}</span>
                <!-- 多教学班（2026-11-23 业主：教师或班级不一样，池子里就该是多张卡）：
                     池子已按教学班拆卡，这张卡只代表一条开课记录，角标写清是第几个。
                     「排到本周」「自动排课」「拖拽排课」都只作用于这一条配置。 -->
                <span
                  v-if="multiOffering(c)"
                  class="badge badge-neutral chip-badge"
                  :title="`这门课共 ${c.offeringTotal ?? c.offeringCount} 个教学班（各有教师/班级/节奏），本卡是第 ${c.offeringIdx} 个：「排到本周」「自动排课」只排这一个班`"
                >教学班 {{ c.offeringIdx }}/{{ c.offeringTotal ?? c.offeringCount }}</span>
                <!-- 本周已排节数（2026-11-23）：排满的课不再从池里消失，用节数说明它就在课表上。
                     与「已在课表」是两条不同的信息：这里是本周真课次，后者是放回留下的软删签。 -->
                <span
                  v-if="c.weekPlaced"
                  class="badge badge-neutral chip-badge"
                  :title="`本周课表里已有 ${c.weekPlaced} 节。要改时间请到右侧课表拖动或先放回待排；「排到本周」可继续补排剩余节次`"
                >本周已排 {{ c.weekPlaced }} 节</span>
                <!-- 重复排课入口的可视化（2026-10-30 P0-A）：这门课还在课表上，这张签是放回留下的软删记录 -->
                <span
                  v-else-if="c.inSchedule"
                  class="badge badge-warning chip-badge"
                  title="该课程在课表上已有课次，这张签是「放回」留下的记录。自动排课默认跳过它（否则会把整门课重排一遍）；要整门重排请先把该课全部节次放回"
                >已在课表</span>
              </div>
              <!-- 排到本周（2026-11-16 业主）：不用挑具体格子，后端在这周内自动找空位。
                   拖到格子上仍然是精确排（想指定星期/节次时用）。 -->
              <button
                type="button"
                class="chip-place-week"
                :disabled="placingKey === c.key"
                :title="'在本周内自动找空位排 1 节（避开教师/教室/班级冲突）'"
                @click.stop="placeInCurrentWeek(c)"
              >
                <ZkIcon name="zap" :size="11" />
                {{ placingKey === c.key ? '排入中…' : '排到本周' }}
              </button>
            </div>
          </div>
        </div>
        <div v-else class="pool-empty">
          <ZkIcon :name="col.key === 'configured' ? 'check' : 'info'" :size="14" />
          {{ col.blank }}
        </div>
        <!-- 已配置栏脚下的归因（2026-11-16）：严格口径下只剩少数几门时，左栏会空出一块，
             这里一句话说明「其余课各缺什么」，避免管理员以为筛选坏了或者课丢了 -->
        <div v-if="col.key === 'configured' && poolGapSummary" class="pool-gap-foot">
          <ZkIcon name="info" :size="12" />
          <span>{{ poolGapSummary }}</span>
        </div>
        <!-- 本周已排满的教学班不再列卡片（2026-11-26 业主要求「排过的别留在待排里」）：
             只报数并指明去哪改，否则管理员第一反应是「这门课丢了」。 -->
        <div v-if="col.key === 'configured' && poolWeekDoneStats.cards" class="pool-gap-foot">
          <ZkIcon name="check" :size="12" />
          <span>
            {{ poolWeekDoneStats.cards }} 个教学班不在待排（本周已排满<template v-if="poolCourseDoneCards">或整学期课时已排完</template>）—— 要改时间请到右侧课表拖动，或把那一节放回待排
          </span>
        </div>
      </section>
    </div>
    <div v-else class="pool-empty">
      <ZkIcon name="check" :size="14" />
      课程池为空（后端课程列表未返回数据）
    </div>
  </div>

  <div
    v-loading="loading || refreshing"
    :class="{ 'is-soft-refreshing': refreshing }"
    class="card card-pad"
  >
    <div v-if="draggingCell" class="move-hint">
      <ZkIcon name="move" :size="14" />
      <span>
        正在拖动「<b>{{ draggingCell.courseName }}</b>」：放到<b>空格子</b>，这节就改到那个时间上课；
        放到<b>别的教师的课次</b>上，放开后可选<b>并入这一节</b>或<b>互换上课时间</b>；
        放到<b>同一教师的课次</b>上，只能<b>互换上课时间</b>
      </span>
    </div>
    <!-- 翻周条：课表上方——上一周贴左 · 日期范围+本周按钮居中 · 下一周贴右 -->
    <div class="week-pager">
      <button class="btn btn-outline" @click="shiftWeek(-7)">
        <ZkIcon name="chevron-left" :size="15" style="margin-right: 4px" />上一周
      </button>
      <div class="week-center">
        <button class="btn btn-outline" @click="gotoThisWeek">本周</button>
        <div class="sched-week">{{ weekRangeLabel }}</div>
        <!-- 批次2：恢复「第 N 周」胶囊（2026-10-29 移除、11-12 盘点拍板恢复）；
             学期没配起点或浏览周在学期范围外时隐藏 -->
        <span v-if="weekNoLabel" class="badge badge-info" title="按选中学期起点折算的教学周序号">{{ weekNoLabel }}</span>
      </div>
      <button class="btn btn-outline" @click="shiftWeek(7)">
        下一周<ZkIcon name="chevron-right" :size="15" style="margin-left: 4px" />
      </button>
    </div>
    <!-- 本周摘要条（UI 对标第 5 项）：当前筛选下的课次总量/教师/教室/冲突一眼可见 -->
    <div class="week-stats">
      <template v-if="weekStats.total">
        <span>本周共 <b>{{ weekStats.total }}</b> 节课</span>
        <span class="sep">·</span>
        <span>{{ weekStats.teachers }} 位教师</span>
        <span class="sep">·</span>
        <span>{{ weekStats.rooms }} 间教室</span>
        <span v-if="weekStats.conflicts" class="stat-conflict">
          · {{ weekStats.conflicts }} 处冲突待调整
        </span>
      </template>
      <span v-else class="muted">{{
        loading
          ? '正在读取本周课次…'
          : loadError
            ? '读取失败，下面不是真实课表'
            : allCells.length
              ? `当前筛选下没有课次（本周实有 ${allCells.length} 节，清空筛选即可看到）`
              : '本周暂无课次'
      }}</span>
    </div>
    <!-- 失败态（2026-10-22 缺陷 2）：读取失败时明确说「读取失败」并给重试入口，不再与空表同形 -->
    <div v-if="loadError" class="move-hint is-error">
      <ZkIcon name="alert-triangle" :size="14" />
      <span>课表读取失败——下面的空格子不代表本周没课，是接口没返回。</span>
      <button class="btn btn-outline btn-sm" type="button" :disabled="loading" @click="load()">重试</button>
    </div>
    <table class="sched">
      <thead>
        <tr>
          <th style="width: 96px">节次</th>
          <th v-for="d in WEEKDAYS" :key="d.v" :class="{ 'is-today': d.v === todayWeekday }">
            {{ d.label }}<span class="th-date">{{ dateOf(d.v).slice(5) }}</span>
          </th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="row in grid" :key="row.period.seq" :class="{ 'row-evening': row.period.evening }">
          <td class="slot">
            {{ row.period.label }}<br />
            <span class="muted">{{ timeRange(row.period) }}</span>
          </td>
          <td
            v-for="c in row.cells"
            :key="c.weekday"
            class="cell"
            :data-wd="c.weekday"
            :data-pn="row.period.seq"
            :class="{
              'is-today-col': c.weekday === todayWeekday,
              'drop-ok': dropMode(c.weekday, row.period.seq) === 'ok',
              'drop-swap': dropMode(c.weekday, row.period.seq) === 'swaponly',
              'drop-no': dropMode(c.weekday, row.period.seq) === 'no'
            }"
            @dragover="onCellDragOver(c.weekday, row.period.seq, $event)"
            @dragleave="onCellDragLeave"
            @drop="onCellDrop(c.weekday, row.period.seq, $event)"
          >
            <!-- 该节次内的课次（可以有多节：同时间不同教师/教室并行）。
                 多节时默认叠成一叠牌：最上面一张显示全部内容，
                 下面每张只从底部露出一条边框边；点击任意处展开平铺 -->
            <div
              v-if="c.list.length"
              class="cell-stack"
              :class="{ 'is-collapsed': isCollapsedCell(c.weekday, row.period.seq, c.list.length) }"
            >
              <!-- 叠牌容器：折叠态高度 = 顶卡高度（按节数自适应）+ 每张底下露出 3px -->
              <div
                class="cards-deck"
                :style="
                  isCollapsedCell(c.weekday, row.period.seq, c.list.length)
                    ? { height: deckGeom(c.list.length).deckH + 'px' }
                    : undefined
                "
              >
                <!-- 三重认证门槛已退役（2026-11-16 取消审核 + 2026-11-17 摘除）：不再按认证标灰 -->
                <div
                  v-for="(s, idx) in c.list"
                  :key="s.scheduleId"
                  class="cblock"
                  :data-sid="s.scheduleId"
                  :class="[
                    conflictOf(s).length ? 'c-conf' : ['c-ok', courseTone(s.courseId)],
                    {
                      'c-dragging': draggingCell?.scheduleId === s.scheduleId,
                      'c-peer': hoverCourseId !== null && String(s.courseId) === String(hoverCourseId),
                      'c-join-target': isChoiceHover(c.weekday, row.period.seq, s),
                      'c-swap-target': isSwapOnlyHover(c.weekday, row.period.seq, s),
                      'c-jump': String(s.scheduleId) === String(jumpTargetId),
                      'c-canceled': s.lessonStatus === 'canceled'
                    }
                  ]"
                  :style="
                    isCollapsedCell(c.weekday, row.period.seq, c.list.length)
                      ? { top: idx * 3 + 'px', zIndex: c.list.length - idx, height: deckGeom(c.list.length).cardH + 'px' }
                      : undefined
                  "
                  :draggable="canUpdate"
                  role="button"
                  :tabindex="cardTabindex(c.weekday, row.period.seq, s.scheduleId)"
                  :aria-label="cardAria(s, c.list.length)"
                  @dragstart="onCellBlockDragStart(s, $event)"
                  @dragend="onDragEnd"
                  @dragover.stop="onBlockDragOver(c.weekday, row.period.seq, s, $event)"
                  @drop.stop="onBlockDrop(c.weekday, row.period.seq, s, $event)"
                  @mouseenter="onCardEnter($event, s, c.weekday, row.period.seq)"
                  @mouseleave="onCardLeave"
                  @focus="onCardFocus(s, c.weekday, row.period.seq, $event)"
                  @blur="hideCardTip"
                  @keydown="onGridKey($event, c.weekday, row.period.seq, s)"
                  @click="onCardClick(s, c.weekday, row.period.seq, c.list.length)"
                >
                  <!-- 未发布标识（C-24）：draft 课次学生/教师端不可见，点「发布课表」后才可见 -->
                  <span v-if="s.status === 'draft'" class="draft-tag">未发布</span>
                  <!-- 批次6 课次调整（B-10）：停课红标（冲突检测已让位）/ 补课蓝标 / 代课黄标 -->
                  <span
                    v-if="s.lessonStatus === 'canceled'"
                    class="lesson-tag lesson-tag--canceled"
                    :title="lessonStatusText(s)"
                  >已停课</span>
                  <span
                    v-else-if="s.lessonStatus === 'makeup'"
                    class="lesson-tag lesson-tag--makeup"
                    :title="lessonStatusText(s)"
                  >补课</span>
                  <span
                    v-else-if="s.substituteTeacherName"
                    class="lesson-tag lesson-tag--sub"
                    :title="lessonStatusText(s)"
                  >代课·{{ s.substituteTeacherName }}</span>
                  <!-- 悬停反馈：不同教师 ⇒ 放下后可选「并入 / 互换」；同一教师 ⇒ 只能互换 -->
                  <span v-if="isChoiceHover(c.weekday, row.period.seq, s)" class="card-tag">
                    <ZkIcon name="plus" :size="11" />{{ draggingCell ? '可并入 / 可互换' : '也排到这一节' }}
                  </span>
                  <span
                    v-else-if="draggingCell && isSwapOnlyHover(c.weekday, row.period.seq, s)"
                    class="card-tag is-warn"
                  >
                    <ZkIcon name="arrow-left-right" :size="11" />同一教师 · 只能互换
                  </span>
                  <b><span class="tone-mark" aria-hidden="true">{{ courseMark(s.courseId) }}</span>{{ s.courseName || '（未命名课程）' }}</b>
                  <span class="who" :title="clazzTip(s)"><ZkIcon name="users" :size="11" />{{ clazzLine(s) }}</span>
                  <span class="who"><ZkIcon name="user" :size="11" />{{ s.teacherName || '—' }}</span>
                  <span class="who"><ZkIcon name="map-pin" :size="11" />{{ s.roomName || '未指定教室' }}</span>
                  <!-- 冲突原因（本地推导）：让红卡"为什么红"一眼可见 -->
                  <span v-for="w in conflictOf(s)" :key="w" class="who">
                    <ZkIcon name="alert-triangle" :size="11" />{{ w }}
                  </span>
                  <!-- ★ 叠牌常驻标志：不用悬停也能一眼看出下面还压着课 -->
                  <span
                    v-if="idx === 0 && c.list.length > 1"
                    class="stack-chip"
                  >
                    <ZkIcon name="copy" :size="10" />共 {{ c.list.length }} 节
                  </span>
                </div>
                <!-- 悬停浮现的展开提示（纯 CSS hover 显隐，不占布局、不挡点击） -->
                <span class="stack-hint">
                  <i class="icaret icaret--sm" aria-hidden="true"></i>同段共 {{ c.list.length }} 节 · 点击展开
                </span>
              </div>
            </div>
            <!-- 完全展开后：收起条 -->
            <button
              v-if="c.list.length > 1 && !isCollapsedCell(c.weekday, row.period.seq, c.list.length)"
              class="more-strip is-open"
              type="button"
              @click.stop="toggleCellExpand(c.weekday, row.period.seq)"
            >
              <i class="icaret icaret--up" aria-hidden="true"></i>收起（同段共 {{ c.list.length }} 节）
            </button>
            <!-- 空格子：点一下手动新增（键盘：方向键走到本格按回车，同一条路径） -->
            <div
              v-if="!c.list.length"
              class="cblock c-empty"
              role="button"
              :tabindex="emptyTabindex(c.weekday, row.period.seq)"
              :aria-label="emptyCellAria(c.weekday, row.period.seq)"
              @focus="onEmptyFocus(c.weekday, row.period.seq)"
              @keydown="onGridKey($event, c.weekday, row.period.seq, null)"
              @click="openCreate(c.weekday, row.period.seq)"
            >
              <template v-if="dropMode(c.weekday, row.period.seq) === 'ok'">
                <ZkIcon name="move" :size="16" />
                <span class="drop-text">{{ draggingCell ? '移动到这里' : '放这里排课' }}</span>
              </template>
              <ZkIcon v-else name="plus" :size="16" />
            </div>
          </td>
        </tr>
      </tbody>
    </table>

    <!-- 全网格共用的卡片明细悬浮层：虚拟触发（不克隆卡片节点，DOM 结构零改动），
         显示/隐藏由卡片的 mouseenter/focus 驱动，manual 模式故 EP 不会自行接线 -->
    <el-tooltip
      v-model:visible="cardTipVisible"
      trigger="manual"
      effect="dark"
      placement="right"
      virtual-triggering
      :virtual-ref="cardTipEl"
      :persistent="false"
      :show-arrow="false"
      popper-class="sched-card-popper"
    >
      <template #content>
        <div class="sched-tip">
          <div
            v-for="(ln, i) in cardTipLines"
            :key="i"
            class="sched-tip-line"
            :class="{ 'is-head': i === 0 }"
          >
            {{ ln }}
          </div>
          <div class="sched-tip-hint">{{ cardTipHint }}</div>
        </div>
      </template>
    </el-tooltip>

    <!-- 冲突处置 + 视角概览（2026-10-22 用户要求：从工具栏移到课表下面，看过课再操作） -->
    <div class="grid-tools">
      <button
        class="btn btn-outline"
        :class="{ 'btn-primary': onlyConflicts }"
        type="button"
        :disabled="!conflictCount"
        :title="conflictCount ? '课表只显示命中冲突的课次' : '本周当前筛选下没有冲突课次'"
        @click="onlyConflicts = !onlyConflicts"
      >
        只看冲突{{ conflictCount ? `（${conflictCount}）` : '' }}
      </button>
      <!-- 逐个跳转：按「节次 → 星期」的阅读顺序走，跳到时自动展开叠牌格并描边 -->
      <div v-if="onlyConflicts && conflictQueue.length" class="conflict-jump">
        <button class="btn btn-outline" type="button" :disabled="jumpIdx <= 0" @click="jumpConflict(-1)">上一处</button>
        <span class="muted small mono">{{ jumpIdx >= 0 ? jumpIdx + 1 : '—' }} / {{ conflictQueue.length }}</span>
        <button class="btn btn-outline" type="button" @click="jumpConflict(1)">下一处</button>
      </div>
      <!-- 撤回组（2026-10-26 用户指令：从翻周条中列挪到课表左下、贴着「只看冲突」）。
           撤回栈存到 30 步，界面只露最后一步不够 ⇒ 另挂「本次调整记录」列出每一步并可回退到任意一步之前。
           2026-11-02 业主定序：「本次调整记录」在左、撤回在右（原为撤回在左）。DOM 顺序即视觉顺序，
           键盘 Tab 也按这个次序走。 -->
      <span class="undo-group">
        <el-dropdown trigger="click" popper-class="sched-undo-popper" @command="(n: number) => undoToStep(n)">
          <button
            class="btn btn-outline"
            type="button"
            :disabled="!historyStack.length || busy"
            title="列出本次打开页面后的每一步调整；点某一步 = 连撤到这一步之前"
          >
            本次调整记录（{{ historyStack.length }}）<i class="icaret" aria-hidden="true"></i>
          </button>
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item v-for="h in undoHistory" :key="h.no" :command="h.depth">第 {{ h.no }} 步 · {{ h.label }}</el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
        <button
          class="btn btn-outline"
          type="button"
          :disabled="!historyStack.length || busy"
          :title="undoLabel ? `撤回上一步：${undoLabel}` : '暂无可撤回的调整（仅记录本次打开页面后的操作）'"
          @click="undoLast"
        >
          <ZkIcon name="undo-2" :size="16" style="margin-right: 4px" />撤回
        </button>
      </span>
      <span class="spacer" style="flex: 1"></span>
      <div class="view-switch">
        <button
          v-for="v in VIEW_OPTIONS"
          :key="v.m"
          class="btn btn-outline"
          :class="{ 'btn-primary': viewMode === v.m }"
          type="button"
          :title="`按${v.t}看本周谁占了几节、谁的课撞了（点同一按钮退出）`"
          @click="setViewMode(v.m)"
        >
          {{ v.t }}视角
        </button>
      </div>
    </div>
    <!-- 视角概览：点一行 = 课表只看它（只在渲染层收窄，其余行仍可点，切换不用先取消） -->
    <div v-if="viewMode && roster.length" class="roster-bar">
      <div class="small muted" style="margin-bottom: 8px">{{ rosterHead }}</div>
      <div style="display: flex; flex-wrap: wrap; gap: 8px">
        <button
          v-for="r in roster"
          :key="r.key"
          class="btn btn-outline"
          :class="{ 'btn-primary': rosterFocus === r.key }"
          type="button"
          :title="rosterFocus === r.key ? '取消「只看它」，恢复整周课表' : `课表只看「${r.label}」${r.conflicts ? ` · 其中 ${r.conflicts} 节有冲突` : ''}`"
          @click="pickRoster(r)"
        >
          {{ r.label }} · {{ r.lessons }} 节<span v-if="r.conflicts" class="roster-conf"> · 冲突 {{ r.conflicts }}</span>
        </button>
      </div>
    </div>

    <div class="row mt16" style="gap: 16px; flex-wrap: wrap">
      <span class="row small"><i class="legend-dot ok"></i>正常</span>
      <span class="row small"><i class="legend-dot conf"></i>冲突</span>
      <span class="row small"><i class="legend-dot drop"></i>可放置（拖动中）</span>
      <span class="small muted">拖动调课：拖到空格即移动 · 拖到已有课可并入或互换（同一教师只能互换）</span>
      <span class="spacer" style="flex: 1"></span>
      <button
        v-if="canRemoveSch"
        class="btn btn-outline"
        :disabled="!allCells.length"
        title="按课程把课次批量退回待排池（可选整学期 / 本周），与单节放回同一个软删端点"
        @click="openReturn"
      >
        <ZkIcon name="undo-2" :size="13" style="margin-right: 4px" />批量放回
      </button>
      <button v-if="canPublish" class="btn btn-primary" @click="onPublish">发布课表</button>
    </div>
  </div>

  <!-- 批量放回待排（2026-10-30）：按课程聚合的批量入口，补「取消整门课要拖 21 次」的缺口 -->
  <el-dialog draggable v-model="returnVisible" title="批量放回待排" width="560px" :close-on-click-modal="!returnRunning">
    <p class="small" style="margin-top: 0">
      把选中课程的课次退回待排池（<b>软删</b>，之后可用自动排课或拖拽重新排）。只影响所选范围内的课次。
    </p>
    <div class="detail-row">
      <span class="detail-k">范围</span>
      <div class="row" style="flex: 1; min-width: 0; gap: 6px; align-items: center">
        <button
          type="button"
          class="btn btn-sm"
          :class="returnScope === 'term' ? 'btn-primary' : 'btn-outline'"
          :disabled="returnRunning"
          @click="switchReturnScope('term')"
        >整学期</button>
        <button
          type="button"
          class="btn btn-sm"
          :class="returnScope === 'week' ? 'btn-primary' : 'btn-outline'"
          :disabled="returnRunning"
          @click="switchReturnScope('week')"
        >本周</button>
        <span class="small muted" style="margin-left: 6px">
          {{ returnRange().startDate }} ~ {{ returnRange().endDate }}
        </span>
      </div>
    </div>
    <div v-loading="returnLoading" style="max-height: 320px; overflow: auto; margin-top: 6px">
      <div v-if="!returnGroups.length && !returnLoading" class="small muted">该范围内没有可放回的课次</div>
      <label
        v-for="g in returnGroups"
        :key="g.courseId"
        class="row"
        style="gap: 8px; padding: 5px 0; align-items: center; cursor: pointer"
      >
        <input v-model="returnPicked" type="checkbox" :value="g.courseId" :disabled="returnRunning" />
        <span class="small">
          <b>{{ g.courseName }}</b>
          <span class="muted">{{ g.teacherName || '未指定教师' }} · {{ g.count }} 节</span>
        </span>
      </label>
    </div>
    <p v-if="returnProgress" class="small" style="margin: 10px 0 0">
      <ZkIcon name="refresh-cw" :size="13" style="margin-right: 4px" />{{ returnProgress }}
    </p>
    <template #footer>
      <span class="small muted" style="float: left; line-height: 32px">
        已选 {{ returnPicked.length }}/{{ returnGroups.length }} 门，共 {{ returnPickCount }} 条
      </span>
      <el-button :disabled="returnRunning" @click="returnVisible = false">取消</el-button>
      <el-button type="danger" :loading="returnRunning" :disabled="!returnPickCount" @click="runReturn">
        放回 {{ returnPickCount }} 条
      </el-button>
    </template>
  </el-dialog>

  <!-- 课次详情 / 调整（C-19：教室与备注可改，时间坐标原样回传，不改上课时间） -->
  <el-dialog draggable v-model="detailVisible" :title="`调整课次 · ${detailCell?.courseName ?? ''}`" width="460px">
    <template v-if="detailCell">
      <div class="detail-row">
        <span class="detail-k">时间</span>
        <span>
          周{{ CN[(detailCell.weekday ?? 1) - 1] }} {{ detailPeriod?.label ?? '' }}（{{
            detailPeriod ? timeRange(detailPeriod) : ''
          }}）
        </span>
      </div>
      <div class="detail-row"><span class="detail-k">课程</span><span>{{ detailCell.courseName || '—' }}</span></div>
      <div class="detail-row"><span class="detail-k">课程码</span><span>{{ detailCell.courseCode || '—' }}</span></div>
      <div class="detail-row">
        <span class="detail-k">专业</span>
        <el-select
          v-model="editForm.major"
          placeholder="全部专业（可先选专业再选班级）"
          clearable
          filterable
          style="flex: 1; min-width: 0"
        >
          <el-option v-for="o in majorOptions" :key="o.value" :label="o.label" :value="o.value" />
        </el-select>
      </div>
      <div class="detail-row">
        <span class="detail-k">班级</span>
        <el-select
          v-model="editForm.clazzName"
          placeholder="未填班级"
          clearable
          filterable
          style="flex: 1; min-width: 0"
        >
          <el-option v-for="n in filteredClassOptions" :key="n" :label="n" :value="n" />
        </el-select>
      </div>
      <div class="detail-row">
        <span class="detail-k">教师</span>
        <!-- 2026-11-11 恢复可改（录音 A2）：原先「教师 = 提交三重认证的老师，弹窗内不可改」，
             正是注释里写的失效条件「产品将来允许代课/换教师」被触发了。
             后端 moveSchedule 的 ScheduleUpdateBo 本就支持传 teacherId 换教师。 -->
        <!-- ★ 2026-12-10：去掉 clearable。后端 ScheduleUpdateBo 的语义是「null=沿用原值」，
             清空发过去等于没改，但页面会提示「课次已调整」—— 静默失败。要换人只能选另一个教师。 -->
        <el-select
          v-model="editForm.teacherId"
          placeholder="未指定教师"
          filterable
          style="flex: 1; min-width: 0"
        >
          <el-option v-for="t in teacherList" :key="t.value" :label="t.label" :value="t.value" />
        </el-select>
      </div>
      <div class="detail-row">
        <span class="detail-k">教室</span>
        <div style="flex: 1; min-width: 0">
          <el-select
            v-model="editForm.classroomId"
            placeholder="未指定教室"
            filterable
            style="width: 100%"
          >
            <el-option v-for="o in roomOptions" :key="o.value" :label="o.label" :value="o.value" />
          </el-select>
          <!-- 容量校验：教室容量 < 课程选课人数时提示（不硬拦） -->
          <div v-if="detailCapacityWarn" class="small" style="color: var(--error, #d92d20)">
            {{ detailCapacityWarn }}
          </div>
        </div>
      </div>
      <!-- 每周节数核对（只读）：按周统计该课程实际排了几节，缺节的周提示手动补齐 -->
      <div class="detail-row">
        <span class="detail-k">每周节数</span>
        <div style="flex: 1; min-width: 0">
          <span v-if="!weeklyCheck || weeklyCheck.loading" class="small muted">统计中…</span>
          <template v-else>
            <div class="small">{{ weeklyCheck.text }}</div>
            <div v-if="weeklyCheck.uneven" class="small" style="color: var(--warning, #b45309); line-height: 1.7">
              各周节数不均：翻到缺节的那一周，把「待排课程」签拖到空格（或点空格新增）即可补齐
            </div>
            <div class="small muted">以当前显示周为第 1 周向后统计 25 周（已放回待排的课次不计）</div>
          </template>
        </div>
      </div>
      <div class="detail-row">
        <span class="detail-k">备注</span>
        <el-input
          v-model="editForm.remark"
          placeholder="如：本周由助教代课 / 调换至机房"
          maxlength="200"
          style="flex: 1; min-width: 0"
        />
      </div>
      <!-- 批次6 课次调整（B-10）：停课/补课/代课结构化，替代纯 remark 文字。
           停课=课表保留并标注、冲突检测让位；补课=补出来的课次标「补课」；恢复正常=清空代课与原因。 -->
      <div class="detail-row">
        <span class="detail-k">课次状态</span>
        <div style="flex: 1; min-width: 0">
          <div style="display: flex; gap: 8px; align-items: center; flex-wrap: wrap">
            <el-radio-group v-model="lessonForm.lessonStatus" size="small" :disabled="!canLessonStatus">
              <el-radio-button value="normal">正常</el-radio-button>
              <el-radio-button value="canceled">停课</el-radio-button>
              <el-radio-button value="makeup">补课</el-radio-button>
            </el-radio-group>
            <el-select
              v-model="lessonForm.substituteTeacherId"
              placeholder="代课教师（可选）"
              clearable
              filterable
              size="small"
              style="width: 158px"
              :disabled="!canLessonStatus || lessonForm.lessonStatus === 'canceled'"
            >
              <el-option v-for="t in teacherList" :key="t.value" :label="t.label" :value="t.value" />
            </el-select>
            <el-button v-if="canLessonStatus" size="small" type="primary" plain :loading="lessonSaving" @click="saveLessonStatus">
              保存状态
            </el-button>
          </div>
          <el-input
            v-if="lessonForm.lessonStatus !== 'normal'"
            v-model="lessonForm.adjustReason"
            placeholder="调整原因（如：教师外出培训 / 补第 8 周课）"
            maxlength="200"
            size="small"
            style="margin-top: 6px"
            :disabled="!canLessonStatus"
          />
          <div
            v-if="detailCell.lessonStatus && detailCell.lessonStatus !== 'normal'"
            class="small"
            style="color: var(--warning, #b45309); margin-top: 4px"
          >
            当前：{{ lessonStatusText(detailCell) }}
          </div>
        </div>
      </div>
      <p v-if="canUpdate || canSwap" class="move-hint">
        <ZkIcon name="move" :size="14" />
        <span>拖动这张卡片即可改上课时间：<b>拖到空格即移动 · 拖到别的教师的课可并入或互换 · 拖到同一教师的课只能互换</b></span>
      </p>
    </template>
    <template #footer>
      <div style="display: flex; justify-content: space-between; width: 100%">
        <span style="display: inline-flex; gap: 8px">
          <!-- C-23 删除课程：删的是课程主记录（级联删全部课次），双重确认 -->
          <el-button
            v-if="canCourseRemove && detailCell?.courseId !== undefined && detailCell?.courseId !== null"
            type="danger"
            :loading="deletingCourse"
            @click="confirmCourseDelete(detailCell.courseId, detailCell.courseName || '该课程')"
          >
            <ZkIcon name="trash-2" :size="14" style="margin-right: 4px" />删除
          </el-button>
          <el-button v-if="canRemoveSch" type="danger" plain :loading="returning" @click="detailCell && returnToPool(detailCell)">
            <ZkIcon name="undo-2" :size="14" style="margin-right: 4px" />放回待排
          </el-button>
        </span>
        <span>
          <el-button @click="detailVisible = false">关闭</el-button>
          <el-button v-if="canUpdate" type="primary" :loading="detailSaving" :disabled="!detailDirty" @click="saveDetail">
            保存调整
          </el-button>
        </span>
      </div>
    </template>
  </el-dialog>

  <!-- 「并入 或 互换」二选一：拖已有课次落到**不同教师**的课次卡片上时弹出 -->
  <el-dialog draggable v-model="choiceVisible" title="这两节课怎么处理？" width="500px">
    <p class="choice-lead">
      你把「<b>{{ choiceFrom?.courseName || '该课次' }}</b>」（{{
        choiceFrom?.teacherName || '未填教师'
      }}）拖到了 <b>{{ slotText(choiceTo) }}</b> 已有的一节课上。两节课教师不同，两种做法都可行，请选一个：
    </p>
    <div class="choice-opts">
      <button class="choice-opt" @click="applyChoice('join')">
        <ZkIcon name="plus" :size="16" />
        <b>并入这一节</b>
        <span>
          「{{ choiceFrom?.courseName || '该课次' }}」也排到 {{ slotText(choiceTo) }}，与「{{
            choiceTo?.courseName || '该课次'
          }}」<b>同一时段</b>；原来那节课<b>不动</b>
        </span>
      </button>
      <button class="choice-opt is-warn" @click="applyChoice('swap')">
        <ZkIcon name="arrow-left-right" :size="16" />
        <b>互换上课时间</b>
        <span>
          两节课的<b>上课时间对调</b>：{{ slotText(choiceFrom) }} ⇄ {{ slotText(choiceTo) }}；
          课程 / 教师 / 教室各跟各的课
        </span>
      </button>
    </div>
    <template #footer>
      <el-button @click="choiceVisible = false">取消（什么都不改）</el-button>
    </template>
  </el-dialog>

  <!-- 待排课程展开浮层：非模态 + 可拖动，方便与课表对照着拖课排课。
       ★ modal-penetrable 必须加：EP 的 :modal="false" 仍会渲染一个全屏 fixed 透明层
        （el-overlay 的 mask=false 分支），把底下课表格子的 dragover/drop 全部拦掉 ——
        从浮层拖课到课表永远落不下去。加穿透后 overlay 变 pointer-events:none、
        对话框本体恢复 auto，拖拽/点击都能到达课表 -->
  <el-dialog
    v-model="poolPanelVisible"
    title="全部待排课程"
    width="640px"
    :modal="false"
    modal-penetrable
    draggable
    append-to-body
  >
    <div class="panel-tools">
      <el-input v-model="panelKeyword" placeholder="搜索课程名" clearable size="small" style="flex: 1">
        <template #prefix><ZkIcon name="search" :size="13" /></template>
      </el-input>
      <el-select v-model="panelTeacherId" placeholder="全部教师" clearable filterable size="small" style="width: 150px">
        <el-option v-for="o in teacherOptions" :key="o.value" :label="o.label" :value="o.value" />
      </el-select>
      <span class="small muted" style="white-space: nowrap">共 {{ panelEntries.length }} 条</span>
    </div>
    <div class="panel-list">
      <div
        v-for="c in panelEntries"
        :key="c.key"
        class="panel-card"
        :draggable="canCreate"
        :title="canCreate ? `拖到课表格子完成排课：${c.courseName}` : '只读：当前账号无新建课次权限'"
        @dragstart="onDragStart(c, $event)"
        @dragend="onDragEnd"
      >
        <ZkIcon name="grip-vertical" :size="13" class="grip" />
        <div class="panel-info">
          <b>{{ c.courseName }}</b>
          <span class="small muted">{{ c.teacherName || '未指定教师' }} · {{ c.studentCount ?? 0 }} 人</span>
        <!-- 重复排课入口的可视化（2026-10-30 P0-A）：这门课还在课表上，这张签是放回留下的软删记录 -->
        <span
          v-if="c.inSchedule"
          class="badge badge-warning"
          title="该课程在课表上已有课次，这张签是「放回」留下的记录。自动排课默认跳过它（否则会把整门课重排一遍）；要整门重排请先把该课全部节次放回"
        >已在课表</span>
        <span
          v-if="multiOffering(c)"
          class="badge badge-neutral"
          :title="`这门课共 ${c.offeringTotal ?? c.offeringCount} 个教学班，本卡是第 ${c.offeringIdx} 个`"
        >教学班 {{ c.offeringIdx }}/{{ c.offeringTotal ?? c.offeringCount }}</span>
        <span
          v-if="!isCfgReady(c.cfg)"
          class="badge badge-warning"
          :title="cfgGapTip(c)"
        >{{ cfgGapLabel(c) }}</span>
        </div>
        <button
          v-if="canCreate"
          class="btn btn-outline btn-sm"
          @click="openCreate(null, null, { courseId: String(c.courseId), offeringId: c.offeringId }); poolPanelVisible = false"
        >排课</button>
      </div>
      <div v-if="!panelEntries.length" class="pool-empty">
        <ZkIcon name="check" :size="14" />没有匹配的待排课程
      </div>
    </div>
    <p class="move-hint" style="margin-top: 10px">
      <ZkIcon name="move" :size="14" />
      <span>把课程<b>拖到课表的空格子</b>即可排课；也可以点「排课」按钮手动选时间。</span>
    </p>
  </el-dialog>

  <!-- 新增课次（C-17 真接口，带冲突检查） -->
  <el-dialog draggable v-model="createVisible" :title="createTitle" width="460px" @opened="onCreateOpened">
    <el-form label-width="92px" label-position="right">
      <!-- 学期（2026-11-09 A4）：排课归属学期，必选、不接受手填。
           与页面顶部筛选的学期是两个概念——顶部决定「现在看哪一学期」，这里决定「这批课次写进哪一学期」。
           选中学期后：用它的 startDate 锚定第 1 周，并用 startDate~endDate 算出结束周上限（#11）。
           2026-11-23：拖拽排课时默认收起（已取当前浏览学期），需要跨学期排课再展开高级设置。 -->
      <el-form-item v-if="!createPresetCell || advancedOpen" label="学期" required>
        <el-select v-model="form.termId" placeholder="请选择学期（决定周次锚定与上限）" filterable style="width: 100%">
          <el-option v-for="t in terms" :key="t.termId" :label="t.name" :value="String(t.termId)" />
        </el-select>
        <div v-if="!terms.length" class="small" style="color: var(--warning, #b45309); width: 100%">
          没有可选的学期——请先到「基础数据 → 学期」维护学期，否则无法排课
        </div>
        <div v-else-if="form.termId && !createTermWeeks" class="small" style="color: var(--warning, #b45309); width: 100%">
          该学期未配置起止日期：周次只能以当前浏览周为第 1 周，结束周上限暂用 25——建议先到「基础数据 → 学期」补齐日期
        </div>
        <!-- 排到「非当前浏览学期」是合法用法（提前排下学期），但必须提前说清：保存后当前课表看不到 -->
        <div v-else-if="creatingOtherTerm" class="small muted" style="width: 100%">
          该学期不是当前浏览的学期：保存后课次不会出现在当前课表，翻到该学期即可查看
        </div>
      </el-form-item>
      <el-form-item label="课程" required>
        <el-select v-model="form.courseId" placeholder="请选择课程" filterable style="width: 100%">
          <el-option v-for="o in selectionCourseOptions" :key="o.value" :label="o.label" :value="o.value" />
        </el-select>
        <!-- 未配置课程 ≠ 不能排（2026-11-16）：只提示「自动排课不会收录」，说明手动排照常可用，
             并给出补配置的路径。绝不因此禁用保存——那会把「没配节奏」变成「排不了课」。 -->
        <div
          v-if="createCourseCfg && !isCfgReady(createCourseCfg.cfg)"
          class="small"
          style="color: var(--warning, #b45309); width: 100%"
        >
          该课属于「未配置课程」（{{ cfgGapSentence(createCourseCfg.gaps) }}）：
          <b>手动排课不受影响</b>，
          <template v-if="createPresetCell">选好课程直接保存即可（按默认整学期、每周 1 节铺开，要改周次请展开「高级设置」）。</template>
          <template v-else>按下面选好周范围即可保存（节次自动分配）。</template>
          想以后用「自动排课」省事，到「课程管理 → 课程详情 → 课程配置」点「编辑教学班」补齐授课教师与上课班级（<b>选修课可不填班级</b>），并保存节奏。
        </div>
      </el-form-item>
      <!-- 教学班切换（2026-11-23）：同一门课可以有多个「教师 + 班级」组合（两个老师各带一个班），
           也可以一条里多选班级（三个班合班）。每条独立节奏、独立排课，切换即编辑对应那条。 -->
      <el-form-item v-if="!createPresetCell && configOfferings.length" label="教学班">
        <div class="cfg-offer-list">
          <!-- 2026-12-01 业主：选修课不显示班级。这条 chip 原来写「教师 · 班级名单」，
               选修课挂着 5 个班时又长又容易误读成「这门课属于这些行政班」，改成只写教师。 -->
          <button
            v-for="o in configOfferings"
            :key="o.offeringId"
            type="button"
            class="cfg-offer-chip"
            :class="{ 'is-active': String(o.offeringId) === String(configOffering?.offeringId) }"
            :title="cfgElective
              ? `切换到这条配置：${o.teacherName || '教师未知'}`
              : `切换到这条配置：${o.teacherName || '教师未知'} · ${(o.targetClasses ?? []).join('、') || '未绑班级'}`"
            @click="selectConfigOffering(o)"
          >
            <b>{{ o.teacherName || '教师未知' }}</b>
            <span v-if="!cfgElective" class="cfg-offer-cls">{{ (o.targetClasses ?? []).join('、') || '未绑班级' }}</span>
          </button>
          <button type="button" class="cfg-offer-add" @click="startNewConfigOffering">
            <ZkIcon name="plus" :size="12" /> 新增教学班
          </button>
        </div>
        <div class="small muted" style="width: 100%">
          {{ cfgElective
            ? '同一门课可以由多位教师各带一拨学生：点「新增教学班」换教师，各条独立配置节奏、独立排课。'
            : '同一门课可以拆成多个教学班：换教师或换班级就点「新增教学班」，各条独立配置节奏、独立排课。' }}
        </div>
      </el-form-item>
      <!-- 拖拽排课（2026-11-23 业主口径）：点格子的「+」只该选课程。教师、班级、周次都是排课上下文，
           页头筛过 / 课程的开课记录里已经定了，默认只在下面这一行汇总展示，不占一个输入框的版面。 -->
      <div v-if="createPresetCell" class="create-context">
        <template v-if="!advancedOpen">
          <div class="ctx-line">
            <span class="ctx-k">教师</span><span class="ctx-v">{{ createTeacherLabel }}</span>
            <span class="ctx-divider"></span>
            <span class="ctx-k">班级</span><span class="ctx-v">{{ form.clazzName || '未指定' }}</span>
          </div>
          <div class="ctx-line">
            <span class="ctx-k">时段</span><span class="ctx-v">{{ createSlotLabel }}</span>
            <span class="ctx-divider"></span>
            <span class="ctx-k">周次</span>
            <span class="ctx-v">
              {{ repeatForm.mode === 'once' ? '单次' : `第 ${repeatForm.weekFrom}~${repeatForm.weekTo} 周` }} · 每周
              {{ repeatForm.weekly }} 节
            </span>
          </div>
        </template>
        <button class="ctx-link" type="button" @click="advancedOpen = !advancedOpen">
          {{ advancedOpen ? '收起高级设置' : '高级设置（改教师 / 班级 / 教室 / 周次）' }}
        </button>
      </div>
      <el-form-item v-if="!createPresetCell || advancedOpen" label="授课教师" required>
        <!-- 2026-11-11 放开手选（录音 A2：「老是自动带出都是有问题的啊，这里要支持选老师」）：
             默认按课程带出授课教师，但允许改成任一教师。
             2026-11-12 收口：候选默认只列**该课程有授课资格**的教师（录音「不能把上英语的排去上数学」），
             想用其他教师勾一下「显示全部教师」即可 —— 自由度不丢，默认不乱排。
             ★ 2026-11-19：已有配置也能改（业主定案「改配置并同步课表」），改完会同步到已排课次；
               文案去掉「认证」——11-16 取消认证审核后系统里已无「认证教师」这一说。 -->
        <el-select
          v-model="form.teacherId"
          placeholder="请选择授课教师"
          filterable
          clearable
          :loading="capTeacherLoading"
          style="width: 100%"
        >
          <el-option v-for="t in createTeacherOptions" :key="t.value" :label="t.label" :value="t.value" />
        </el-select>
        <div class="small muted" style="width: 100%">
          <template v-if="capAutoTeacherId && form.teacherId === capAutoTeacherId">
            该课程只有 1 位有授课资格的教师，已自动带出；如需更换请勾选下方「显示全部教师」
          </template>
          <template v-else-if="form.courseId && autoTeacherId && form.teacherId === autoTeacherId">
            已按课程带出授课教师，可改选其他教师
          </template>
          <template v-else-if="!teacherList.length">
            教师列表未取到——可点工具栏刷新后重试，或先到「基础数据 → 教师」确认有教师账号
          </template>
          <template v-else-if="capTeacherIds && !showAllTeachers">
            已按「该课程有资格的教师」收口（{{ createTeacherOptions.length }} 人），需要其他人请勾下方选项
          </template>
          <template v-else>候选为全部教师（该课程暂无资格登记，或已勾选显示全部）</template>
        </div>
        <el-checkbox v-if="form.courseId && capTeacherIds" v-model="showAllTeachers" size="small" style="width: 100%">
          显示全部教师（含无该课程资格）
        </el-checkbox>
      </el-form-item>
      <!-- 课程配置模式（非拖拽）的班级是**多选**（2026-11-23）：业主 11-16 定案「一门课只允许一条配置」，
           所以「三个班一起上」只能落在一条配置里多选班级；原先这里是单选，已配好的课没有入口把
           第二个班加进来。拖拽建课次仍走下面那个单选——一节具体的课只能落在一个班上。
           ★ 2026-12-01 业主：「选修课的课程配置不该显示班级」⇒ 选修课整项不渲染（见 cfgElective）。 -->
      <el-form-item v-if="!createPresetCell && !cfgElective" label="上课班级">
        <el-select
          v-model="formClazzNames"
          multiple
          filterable
          clearable
          placeholder="可不选；选多个班 = 合班上课"
          style="width: 100%"
        >
          <el-option v-for="n in classListOptions" :key="n" :label="n" :value="n" />
        </el-select>
        <div class="small muted" style="width: 100%">
          选多个班表示这些班同一时段一起上课（合班）。三个班若要分开上、各自排时间，需为每个班单独建课。
        </div>
      </el-form-item>
      <el-form-item v-else-if="advancedOpen" label="上课班级">
        <!-- 业主口径：班级可不选（选修课常不绑班），所以不挂 required。
             ★ 2026-11-19：已有配置也能改，改完同步到已排课次。 -->
        <el-select
          ref="clazzSelRef"
          v-model="form.clazzName"
          placeholder="可不选（选修课常不绑班级）"
          filterable
          clearable
          style="width: 100%"
        >
          <el-option v-for="n in classListOptions" :key="n" :label="n" :value="n" />
        </el-select>
      </el-form-item>
      <el-form-item v-if="createPresetCell && advancedOpen" label="上课教室">
        <el-select v-model="form.classroomId" placeholder="可不填" clearable style="width: 100%">
          <el-option v-for="o in roomOptions" :key="o.value" :label="o.label" :value="o.value" />
        </el-select>
        <!-- 容量校验：教室容量 < 课程选课人数时提示（不硬拦） -->
        <div v-if="createCapacityWarn" class="small" style="color: var(--error, #d92d20); width: 100%">
          {{ createCapacityWarn }}
        </div>
      </el-form-item>
      <!-- 上课时间（2026-11-23 业主口径）：拖拽模式的时段由「拖到哪个格子」决定，弹窗里
           不再让人重选一遍星期——展开高级设置是为了改教师/班级/教室，不是为了再选一次时间。
           要换时间直接把课拖到别的格子。每周节数 > 1 时，第 2 节起的节位仍需选星期
           （那是「多出来的那几节排哪天」），见下方 extraSlotList。 -->
      <el-form-item v-if="createPresetCell && advancedOpen" label="上课时间">
        <div class="slot-fixed">
          <b>{{ createSlotLabel }}</b>
        </div>
      </el-form-item>
      <!-- 每周节数（2026-10-20）：一周多节的课一次排完
           2026-11-17 业主终口径：课程配置不选「星期」——上课时间（星期几 + 第几节 + 时段）
           全部由自动排课生成；拖拽模式下每节可分别指定星期 -->
      <el-form-item v-if="!createPresetCell || advancedOpen" label="每周节数">
        <div style="display: flex; gap: 8px; width: 100%; align-items: center">
          <el-input-number
            v-model="repeatForm.weekly"
            :min="1"
            :max="createPresetCell ? 5 : weekLessonsMax"
            @change="syncRepeatTotal"
            style="width: 110px"
          />
          <span v-if="createPresetCell" class="small muted">大于 1 时可为每节分别选星期</span>
        </div>
        <!-- 排课设置 vs 本次只排节的差距（2026-11-23）：拖一次只落 1 节/周，课程配置是 2 节时
             总节次只有一半，不说清就会被当成"课时对不上"。
             ★ 2026-12-01：「仅本周一次」是**故意**只补一节，这时再报「只有 50%」纯属噪音，跳过。 -->
        <div
          v-if="createPresetCell && createCfgWeekLessons > repeatForm.weekly && repeatForm.mode !== 'once'"
          class="small"
          style="color: var(--warning, #b45309); width: 100%"
        >
          该课排课设置是<b>每周 {{ createCfgWeekLessons }} 节</b>；当前每周只排 {{ repeatForm.weekly }} 节，
          总节次只有配置的
          {{ Math.round((repeatForm.weekly / createCfgWeekLessons) * 100) }}%。要排满请把这里改成
          {{ createCfgWeekLessons }}（第 2 节起需指定星期），或分多次拖到别的格子。
        </div>
      </el-form-item>
      <!-- 单双周（2026-11-30 业主口径终版）：这里是**唯一**设置入口。
           一个勾选 + 两列（单周节数 / 双周节数），勾上默认「单周比双周少一节」。
           落库仍写 course_offering.week_patterns：min(单,双) 记 all、多出来的记 odd/even。
           单周 = 学期第 1、3、5… 周，双周 = 第 2、4、6… 周；结束周与容量按逐周累加算。 -->
      <el-form-item v-if="!createPresetCell" label="单双周">
        <div style="display: flex; gap: 10px; align-items: center; flex-wrap: wrap">
          <el-checkbox
            :model-value="cfgParityOn"
            @change="(v: boolean) => setCfgParityOn(!!v)"
          >单双周</el-checkbox>
          <template v-if="cfgParityOn">
            <span class="small muted">单周</span>
            <el-select
              :model-value="cfgOddSlots"
              style="width: 84px"
              @update:model-value="(v: number) => setCfgParitySlot('odd', Number(v))"
            >
              <el-option v-for="n in cfgPerWeek + 1" :key="'cfg-odd-' + n" :label="`${n - 1} 节`" :value="n - 1" />
            </el-select>
            <span class="small muted">双周</span>
            <el-select
              :model-value="cfgEvenSlots"
              style="width: 84px"
              @update:model-value="(v: number) => setCfgParitySlot('even', Number(v))"
            >
              <el-option v-for="n in cfgPerWeek + 1" :key="'cfg-even-' + n" :label="`${n - 1} 节`" :value="n - 1" />
            </el-select>
          </template>
        </div>
        <div
          class="small"
          :style="{ marginTop: '4px', color: cfgParityError ? 'var(--danger-600, #dc2626)' : '' }"
        >{{ cfgParityError || cfgParityHint }}</div>
      </el-form-item>
      <el-form-item
        v-for="(s, i) in extraSlotList"
        :key="'extra-slot-' + i"
        :label="`第${i + 2}节`"
        v-if="createPresetCell && advancedOpen"
      >
        <div style="display: flex; gap: 8px; width: 100%; align-items: center">
          <el-select v-model="s.weekday" style="width: 100%">
            <el-option v-for="d in WEEKDAYS" :key="d.v" :label="d.label" :value="d.v" />
          </el-select>
          <span class="small muted" style="white-space: nowrap">节次自动分配</span>
        </div>
      </el-form-item>
      <!-- 周次重复（2026-10-20）：拖拽排课一次 = 按周展开成整学期的课次
           2026-11-17 课程配置模式：这里显示的周范围 = 排课节奏的铺课窗口（weekFrom~weekTo），
           不再选重复方式（单双周等是排课时的概念，配置里没有） -->
      <el-form-item v-if="!createPresetCell || advancedOpen" :label="createPresetCell ? '重复' : '周范围'">
        <div v-if="createPresetCell" style="display: flex; gap: 8px; width: 100%; align-items: center; flex-wrap: wrap">
          <el-select v-model="repeatForm.mode" style="flex: 1; min-width: 140px">
            <el-option v-for="(t, m) in REPEAT_TEXT" :key="m" :label="t" :value="m" />
          </el-select>
        </div>
        <!-- 「仅本周一次」不给周次输入（2026-11-30）：这一节的日期基准是**当前浏览周**，
             不是弹窗里的起始周。原界面把周范围整行藏起来，用户没法确认补在哪一周，
             补完还得翻周去找。这里直接把目标周写出来。 -->
        <div v-if="createPresetCell && repeatForm.mode === 'once'" class="small muted" style="width: 100%">
          只补 {{ browseWeekNo > 0 ? `第 ${browseWeekNo} 周` : '当前浏览这一周' }} 1 节 ·
          {{ presetRoomName ? `教室 ${presetRoomName}` : '当格没有空闲教室，这节先不占教室（可在高级设置里指定）' }} ·
          只插这一条，不改课程配置，该课已按配置排满也能补
        </div>
        <!-- 周起止（2026-11-09 会议 #6）：显式表达「从第 N 周排到第 M 周」，
             取代原来的裸周数 times —— 后者起点被隐式固定，插班/半学期场景无法表达。
             上限 = 所选学期的真实周数（#11）；学期未配日期时上限 25 并在上方给橙色提示。 -->
        <div
          v-if="!createPresetCell || repeatForm.mode !== 'once'"
          style="display: flex; gap: 8px; width: 100%; align-items: center; flex-wrap: wrap; margin-top: 8px"
        >
          <span class="small muted">第</span>
          <el-input-number
            v-model="repeatForm.weekFrom"
            :min="courseWeekFrom"
            :max="createWeekMax"
            :step="1"
            step-strictly
            style="width: 110px"
            @change="onCfgWeekFromChange"
          />
          <span class="small muted">周 至 第</span>
          <!-- 2026-11-20：学时固定来自课程总览 ⇒ 结束周只读派生，不再提供输入框。
               用禁用输入框而不是裸数字：和左侧起始周同宽同款，视觉对称，也不再显得空 -->
          <el-input-number
            :model-value="cfgWeekTo"
            :min="repeatForm.weekFrom"
            :max="createWeekMax"
            disabled
            step-strictly
            style="width: 110px"
          />
          <span class="small muted">周（自动算出）</span>
          <span class="small muted" style="margin-left: 8px">上限 {{ createWeekMax }} 周</span>
        </div>
        <!-- 上限是谁定的要说清（2026-11-23）：现网开课记录的教学周（16 周）比教学周设置（18 周）短，
             默认按 18 周铺课时，第 17、18 周会被后端按「超出教学周」拒收，前端只显示「保存失败」。 -->
        <div v-if="courseWeekWindow" class="small muted" style="width: 100%">
          该课开课记录排到第 {{ courseWeekWindow.from }}~{{ courseWeekWindow.to }} 周，周次上限按它收窄（教学周设置允许
          {{ teachingWeekCount || createTermWeeks }} 周）；要排更长请先在课程详情里改开课记录的教学周。
        </div>
        <!-- 拖拽模式的重复方式说明（功能性提示，保留）：配置模式的说明显然删掉了 -->
        <div v-if="createPresetCell && repeatForm.mode !== 'once'" class="small muted" style="width: 100%">
          {{ repeatAnchorLabel }} · {{ repeatHint }}
        </div>
        <!-- 单双周锚定说明（2026-10-29）：默认按学期起点算奇偶，从哪周排都不错位；
             学期未配开始日期才回退「锚定当前浏览周」，此时才有对调风险（橙色提示去补日期） -->
        <div
          v-if="createPresetCell && (repeatForm.mode === 'odd' || repeatForm.mode === 'even')"
          class="small"
          :style="{ color: createTermAnchorMonday ? 'var(--ink-600, #52525b)' : 'var(--warning, #b45309)', width: '100%' }"
        >
          {{
            createTermAnchorMonday
              ? `按学期锚定：单周=学期第 1、3、5…周，双周=第 2、4、6…周（第 1 周起于 ${fmt(createTermAnchorMonday)}，可在基础数据-学期修改起点）`
              : '该学期未配置开始日期，隔周只能锚定当前浏览的周——请先翻到学期第 1 周再保存，或先到基础数据-学期补开始日期'
          }}
        </div>
        <!-- 校验不通过时把原因直接写在表单项里：只把按钮置灰、不说为什么，用户会反复试点 -->
        <div v-if="createWeekRangeError" class="small" style="color: var(--error, #d92d20); width: 100%">
          {{ createWeekRangeError }}
        </div>
      </el-form-item>
      <!-- 学时（2026-11-20 业主终口径）：可编辑；保存时与课程总览不一致会同步回总览。
           节次 = ⌈学时 ÷ 2⌉，结束周按「节次 ÷ 每周节数」自动派生 -->
      <el-form-item v-if="!createPresetCell" label="学时">
        <div style="display: flex; gap: 8px; width: 100%; align-items: center; flex-wrap: wrap">
          <el-input-number
            v-model="cfgHoursInput"
            :min="1"
            :max="999"
            :step="1"
            step-strictly
            style="width: 130px"
            @change="syncCfgWeekToFromLessons"
          />
          <template v-if="cfgHoursKnown">
            <span class="small muted">= {{ cfgLessonCount }} 节次</span>
            <span v-if="cfgOverviewHours > 0" class="small muted">总览原设置 {{ cfgOverviewHours }} 学时</span>
            <span v-if="cfgOverflowLessons > 0" class="small" style="color: var(--error, #d92d20)">
              第 {{ repeatForm.weekFrom }}~{{ cfgWeekTo }} 周最多排
              {{ cfgWindowCapacity }} 节次，还差 {{ cfgOverflowLessons }} 节次
            </span>
          </template>
          <span v-else class="small muted">未填写</span>
        </div>
      </el-form-item>
      <!-- 总节次（2026-11-23 业主反馈「设置 32 课时但这里最大 18」）：
           业主口径「1 节次 = 2 学时」，原来标签写「总课时」容易被当成学时——
           32 学时的课这里显示 16，看着就像「对不上」。所以标签与提示统一说「节次」，
           并直接把学时换算写出来（16 节次 = 32 学时），一眼能对上课程总览。 -->
      <el-form-item v-if="createPresetCell && advancedOpen && repeatForm.mode !== 'once'" label="总节次">
        <div style="display: flex; gap: 8px; width: 100%; align-items: center; flex-wrap: wrap">
          <el-input-number
            v-model="repeatForm.total"
            :min="1"
            :max="repeatForm.weekly * effectiveRepeatTimes"
            style="width: 130px"
          />
          <span v-if="repeatForm.total < repeatForm.weekly * effectiveRepeatTimes" class="small" style="color: var(--warning, #b45309)">
            不足满额 {{ repeatForm.weekly * effectiveRepeatTimes }} 节次（{{ repeatForm.weekly * effectiveRepeatTimes * 2 }} 学时）：从最后一周往前少排（前满后少）
          </span>
          <span v-else class="small muted">
            共 {{ repeatForm.weekly * effectiveRepeatTimes }} 节次 = {{ repeatForm.weekly * effectiveRepeatTimes * 2 }} 学时（每周 {{ repeatForm.weekly }} 节 × {{ effectiveRepeatTimes }} 周）
          </span>
        </div>
      </el-form-item>
    </el-form>
    <template #footer>
      <div style="display: flex; justify-content: space-between; width: 100%">
        <!-- C-23 删除课程：仅在已选课程时可用（删课程主记录，级联删课次，双重确认） -->
        <el-button
          type="danger"
          plain
          :disabled="!form.courseId"
          :loading="deletingCourse"
          @click="confirmCourseDelete(form.courseId, selectedCourseName)"
        >
          <ZkIcon name="trash-2" :size="14" style="margin-right: 4px" />删除课程
        </el-button>
        <span>
          <el-button @click="createVisible = false">取消</el-button>
          <!-- 学期未选 / 周次区间非法时禁用（原因已写在「重复」表单项里）。
               tip 挂在 title：置灰按钮本身不可点，不给悬停解释用户不知道差什么。 -->
          <el-button
            type="primary"
            :loading="saving"
            :disabled="!!createWeekRangeError"
            :title="createWeekRangeError || (createPresetCell ? '保存这些课次' : '只保存课程配置，不进课表')"
            @click="submitCreate"
          >{{ createPresetCell ? '保存课次' : '保存配置' }}</el-button>
        </span>
      </div>
    </template>
  </el-dialog>

  <!-- 自动排课（批次2 统一口径）：逐门调后端 auto-arrange（幂等），结束出报告 -->
  <el-dialog draggable v-model="autoVisible" title="自动排课" width="560px" :close-on-click-modal="!autoRunning">
    <template v-if="!autoReport">
      <!-- 2026-11-27 业主：不在弹窗里选规则（原先那 7 个勾选框已撤掉），规则固定执行，只留一行提示。 -->
      <div class="detail-row" style="margin-top: 0">
        <span class="detail-k">规则</span>
        <div class="small muted" style="flex: 1; min-width: 0; line-height: 1.7">
          合班课（多班同堂）先排，再排其余课程；必修课不排晚课（9-10 节），选修课白天优先、占满才用晚课兜底；
          同一老师一天优先只排一节，并尽量避开连续两天的早八；同一门课同周两节尽量隔天，且固定时段、固定教室。
        </div>
      </div>
      <!-- 外层筛选对候选课的作用（2026-11-03 业主需求：被筛选排除的课不参与自动排课）。
           必须显式报数：筛了某门课/某位老师后候选只剩 1~2 条，不提示会以为要排的课本来就这么少，
           排完就当排完了。这里同时给一个就地清筛选的出口。
           ★ 显示条件不能只看「有课被排除」：班级/教室筛选可能一条都没排除（新课保留、教室只锁落点），
             那时按钮会整个消失，用户想清也清不掉（2026-11-03 探针 C1 踩到）。 -->
      <div v-if="poolFilterExcluded || filters.clazzName || filters.classroomId" class="detail-row">
        <span class="detail-k">筛选</span>
        <div class="small" style="flex: 1; min-width: 0; line-height: 1.7">
          <template v-if="poolFilterExcluded && !onlyClazzFiltering">页面筛选生效中：本次候选 <b>{{ poolEntries.length }}</b> 条，另有 <b>{{ poolFilterExcluded }}</b> 条被筛选排除，<b>不参与这次排课</b>。</template>
          <template v-else>页面筛选生效中（{{ filters.clazzName ? '班级' : '' }}{{ filters.clazzName && filters.classroomId ? '、' : '' }}{{ filters.classroomId ? '教室' : '' }}）。</template>
          <el-button link size="small" type="primary" @click="clearFiltersForAuto">清掉筛选</el-button>
        </div>
      </div>
      <!-- 班级筛选的两类计数（2026-11-03 审查线派单 §4.4：必须分开报）。
           ①「登记了、但确实是别的班」= 筛对了被排除 —— poolClazzMismatch；
           ②「课程没登记面向班级」= 数据缺失、判断不了，保留在候选里 —— poolClazzUnknown。
           混成一个数，用户分不清该去补课程数据，还是筛选真的在生效。 -->
      <div v-if="poolClazzMismatch || poolClazzUnknown" class="detail-row">
        <span class="detail-k">班级</span>
        <div class="small muted" style="flex: 1; min-width: 0; line-height: 1.7">
          按「{{ filters.clazzName }}」筛：<template v-if="poolClazzMismatch"><b>{{ poolClazzMismatch }}</b> 条登记的是别的班级，已排除；</template><template v-if="poolClazzUnknown"><b>{{ poolClazzUnknown }}</b> 条课程未登记面向班级，判断不了，已保留在候选里。</template>
        </div>
      </div>
      <!-- 教室筛选 = 落点硬锁（2026-11-03 业主口径）：教室是排课结果不是课程属性，做不了「筛课」 -->
      <div v-if="autoLockRoomId" class="detail-row">
        <span class="detail-k">教室</span>
        <div class="small" style="flex: 1; min-width: 0; line-height: 1.7">
          已锁定「{{ autoLockRoom?.name || autoLockRoomId }}」：每节课都会排进这个教室，占不到就算排不进并列出原因；想自动配教室就先清掉教室筛选。
        </div>
      </div>
      <!-- P0-A 护栏（2026-10-30）：池里会有「课程已在课表」的放回残留签（软删行一直成签），
           它们默认不参与排课，否则每排一次就把那门课重排一遍。这里如实报数，不静默跳。
           2026-11-02 起再加一层「用户自己勾掉」的条数，两者分开报，不混成一句「已跳过」。 -->
      <div v-if="autoSkippedInSchedule || autoIncludeScheduled || autoUnpicked" class="detail-row">
        <span class="detail-k">参与</span>
        <div class="small" style="flex: 1; min-width: 0">
          本次排 <b>{{ autoSelected.length }}</b> 条
          <span v-if="autoUnpicked" class="muted"> · 手动取消 <b>{{ autoUnpicked }}</b> 条（下面可重新勾上）</span>
          <span v-if="autoSkippedInSchedule" class="muted">
            · 已跳过 <b>{{ autoSkippedInSchedule }}</b> 条「课程已在课表」的放回记录（避免重复排课）
          </span>
          <div style="margin-top: 4px">
            <el-checkbox v-model="autoIncludeScheduled" size="small">
              连「已在课表」的也重排（会重复排课）
            </el-checkbox>
          </div>
        </div>
      </div>
      <!-- 写入范围（2026-10-30）：自动排课锚学期起点铺到学期末，范围与条数在这里明示，
           避免「排完才发现只覆盖一半学期」——原实现从当前浏览周起算、写死 18 周，正是这个坑 -->
      <div class="detail-row">
        <span class="detail-k">范围</span>
        <div class="small" style="flex: 1; min-width: 0">{{ autoTermRangeLabel }}</div>
      </div>
      <!-- 排课规则说明已上移到弹窗开头（紧跟「把待排课程…」那句）：夹在「范围」与「预警」中间会打断信息流 -->
      <!-- 未配置课程（2026-11-16 业主口径）：不进自动排课候选；手动排课照常可用 -->
      <div v-if="autoNotConfigured" class="detail-row">
        <span class="detail-k">未配置</span>
        <div class="small" style="flex: 1; min-width: 0; color: var(--warning, #b45309)">
          还有 <b>{{ autoNotConfigured }}</b> 条课属于「未配置课程」（缺教师 / 必修课缺班级 / 缺排课设置 / 没有开课记录），
          <b>不在本次候选里</b>；这些课<b>仍可手动排课</b>（待排池里点它或直接拖到格子）。
          想让它们参与自动排课：到「课程管理 → 课程详情 → 课程配置」给每条教学班点「编辑教学班」，选好<b>授课教师</b>与<b>上课班级</b>（<b>选修课可不配班级</b>），
          再保存节奏（总学时 / 每周节次 / 起始周）。
        </div>
      </div>
      <!-- 逐条参与（2026-11-02）：勾选框决定这轮排不排这门课（业主需求）。
           2026-11-26 起班级不再在这里选：每张卡就是一条教学班，班级跟着它自己的配置走。 -->
      <div v-if="autoEntries.length" class="detail-row pick-row">
        <span class="detail-k">参与排课</span>
        <div style="flex: 1; min-width: 0">
          <div class="pick-head">
            <span class="pick-head-l">
              已选 <b>{{ autoSelected.length }}</b> / {{ autoEntries.length }} 条
              <span v-if="autoUnpicked">· 未选 {{ autoUnpicked }}</span>
            </span>
            <span class="pick-head-r">
              <el-button link size="small" :disabled="autoSelected.length === autoEntries.length" @click="pickAllEntries(true)">
                全选
              </el-button>
              <el-button link size="small" :disabled="!autoSelected.length" @click="pickAllEntries(false)">清空</el-button>
            </span>
          </div>
          <div style="max-height: 220px; overflow-y: auto">
            <div v-for="e in autoEntries" :key="'pk-' + e.key" class="pick-item">
              <div class="pick-line">
                <el-checkbox
                  :model-value="poolPick[e.key] !== false"
                  size="small"
                  style="flex: none"
                  @change="poolPick[e.key] = !!$event"
                />
                <span
                  class="small"
                  :title="`${e.courseName}${e.teacherName ? ' · ' + e.teacherName : ''}${e.inSchedule ? ' · 课程已在课表（勾选会重复排课）' : ''}`"
                  :style="{
                    flex: '1 1 auto',
                    minWidth: 0,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                    opacity: poolPick[e.key] === false ? 0.4 : 1,
                    textDecoration: poolPick[e.key] === false ? 'line-through' : 'none'
                  }"
                >{{ e.courseName }}</span>
                <span v-if="e.inSchedule" class="badge badge-warning" style="flex: none">已在课表</span>
                <!-- 单双周（2026-11-30 业主口径修订）：改成只读展示。
                     设置入口只留「课程配置」一处——这里能改会让人以为改了配置，
                     实际只影响本轮排课，和课程里的节奏对不上。 -->
                <span
                  class="small muted"
                  style="flex: none; min-width: 64px; text-align: right"
                  :title="patternDetail(e) ? `落库节奏：${patternDetail(e)}（在「课程配置」里改）` : ''"
                >{{ patternText(e) }}</span>
              </div>
            </div>
          </div>
        </div>
      </div>
      <!-- 2026-11-30 业主问：「课已排满，想在某周单独补一节怎么办」——
           自动排课按配置铺满就结束了，补单节走手动入口（点课表空格 + 仅本周一次），
           这里直接把路径写出来，省得用户以为是功能缺失。 -->
      <p v-if="autoEntries.length" class="small muted" style="margin: 8px 0 0; line-height: 1.7">
        <b>已排满的课想单独补一节？</b>关掉本弹窗，直接<b>点课表里的空格</b>，
        选那门课 + 重复方式「仅本周一次」保存即可：只插这一条课次，不改课程配置，也不受「已按配置排满」限制。
      </p>
      <p v-if="autoProgress" class="small" style="margin: 12px 0 0">
        <ZkIcon name="refresh-cw" :size="13" style="margin-right: 4px" />{{ autoProgress }}
      </p>
      <p v-else-if="autoRunning" class="small muted" style="margin: 12px 0 0">准备中…</p>
    </template>
    <template v-else-if="autoReport">
      <p style="margin-top: 0">
        <b>
          排课结果：新排入 {{ autoReport.okCount }} 门 · 有周次已排满 {{ autoReport.doneCount }} 门 · 未排入
          {{ autoReport.skipCount }} 门
        </b>
      </p>
      <!-- 四段分色（2026-11-16）：原来只有「成功 / 未排入」两桶，把「配置的总节次已排满」
           当成失败刷成红色长清单，看着像排课坏了。现在按性质分桶、每门课最多一行。 -->
      <div v-if="autoReport.okCount" class="rpt-block">
        <b class="small">已排入</b>
        <ul class="small rpt-list rpt-ok">
          <li v-for="(t, i) in autoReport.ok" :key="'ok' + i">{{ t }}</li>
        </ul>
      </div>
      <div v-if="autoReport.doneCount" class="rpt-block">
        <b class="small">已按配置排满（正常结束，不是失败）</b>
        <ul class="small rpt-list rpt-done">
          <li v-for="(t, i) in autoReport.done" :key="'done' + i">{{ t }}</li>
        </ul>
      </div>
      <div v-if="autoReport.skipCount" class="rpt-block">
        <b class="small">未排入（需要处理）</b>
        <ul class="small rpt-list rpt-bad">
          <li v-for="(t, i) in autoReport.skip" :key="'skip' + i">{{ t }}</li>
        </ul>
      </div>
      <div v-if="autoReport.tips.length" class="rpt-block">
        <b class="small">提示与待补配置</b>
        <ul class="small rpt-list rpt-tip">
          <li v-for="(t, i) in autoReport.tips" :key="'tip' + i">{{ t }}</li>
        </ul>
      </div>
      <p
        v-if="!autoReport.okCount && !autoReport.doneCount && !autoReport.skipCount && !autoReport.tips.length"
        class="small muted"
      >
        本次没有产生任何变更。
      </p>
    </template>
    <template #footer>
      <span v-if="autoReport">
        <el-button type="primary" @click="autoVisible = false">知道了</el-button>
      </span>
      <span v-else>
        <el-button :disabled="autoRunning" @click="autoVisible = false">取消</el-button>
        <el-button type="primary" :loading="autoRunning" :disabled="!autoSelected.length" @click="runAuto">开始排课</el-button>
      </span>
    </template>
  </el-dialog>

  <!-- 按班成池（批次5 B-9）：选班 → 本学期必修课池 → 逐门自动排（复用 autoArrange 幂等） -->
  <el-dialog draggable v-model="poolVisible" title="按班排课（必修课整建制）" width="720px">
    <p class="small" style="margin-top: 0">
      选一个行政班，列出本学期面向该班的<b>必修课</b>（按开课记录的面向班级精确匹配）；逐门点「排课」会自动找空闲时段铺满教学周，
      已排过的周自动跳过（重复执行不产生重复课）。班级下拉来自班级主表，没登记的班先去「基础数据 → 班级」补档。
    </p>
    <p class="small muted" style="margin: -4px 0 8px">
      选修课不在这张表里：它的「面向班级」只是<b>可报名范围</b>，课本身不属于某个行政班，按班匹配永远拉不到。
      本学期的选修开课都在下面单独一块，可以直接排。
    </p>
    <div class="detail-row">
      <span class="detail-k">班级</span>
      <div style="flex: 1; min-width: 0">
        <el-select
          v-model="poolClazzId"
          placeholder="选择行政班"
          filterable
          style="width: 100%"
          :loading="poolLoading"
          @change="loadPool"
        >
          <el-option v-for="o in poolClazzOptions" :key="o.value" :label="o.label" :value="o.value" />
        </el-select>
      </div>
    </div>
    <template v-if="poolClazzId">
      <el-table :data="poolRows" v-loading="poolLoading" height="300" size="small" style="margin-top: 8px">
        <el-table-column prop="courseName" label="课程" min-width="140" show-overflow-tooltip />
        <el-table-column prop="teacherName" label="教师" width="110">
          <template #default="{ row }">{{ row.teacherName || '未定' }}</template>
        </el-table-column>
        <el-table-column label="教学周" width="130">
          <template #default="{ row }">第 {{ row.weekFrom ?? 1 }} 周起 · {{ row.weekCount ?? '—' }} 周</template>
        </el-table-column>
        <el-table-column label="排课节奏" width="120">
          <template #default="{ row }">
            <!-- 2026-11-13 业主反馈：必须先在课程详情配置总课时/每周几节/周范围才能参与自动排课 -->
            <el-tag v-if="row.scheduleConfigured === 0" size="small" type="warning">未配置</el-tag>
            <el-tag v-else size="small" type="success">已配置</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="已排" width="120">
          <template #default="{ row }">
            <span :class="{ muted: !poolFull(row) }">{{ row.scheduledCount ?? 0 }} 次</span>
            <el-tag v-if="poolFull(row)" size="small" type="success" style="margin-left: 6px">已排满</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="96">
          <template #default="{ row }">
            <el-button
              link
              type="primary"
              size="small"
              :loading="poolRunningKey === String(row.offeringId)"
              :disabled="!!poolRunningKey && poolRunningKey !== String(row.offeringId)"
              @click="runPoolRow(row)"
            >排课</el-button>
          </template>
        </el-table-column>
      </el-table>
      <p v-if="!poolLoading && !poolRows.length" class="small muted" style="margin: 8px 0 0">
        本学期没有面向「{{ poolClazzName || '该班' }}」的必修开课记录（先到课程管理给课程登记面向班级与开课）。
      </p>
    </template>

    <!-- 选修课单列一块（2026-11-25）：不按行政班归属，因此不受上面选班影响 -->
    <div class="pool-elective">
      <div class="pool-elective-head">
        <b>选修课（本学期 {{ poolElectives.length }} 门开课）</b>
        <span class="small muted">不按班归属 · 排一次全校共用一套课表</span>
      </div>
      <el-table v-if="poolElectives.length" :data="poolElectives" height="200" size="small">
        <el-table-column prop="courseName" label="课程" min-width="150" show-overflow-tooltip />
        <el-table-column prop="teacherName" label="教师" width="110" />
        <el-table-column label="教学周" width="130">
          <template #default="{ row }">第 {{ row.weekFrom ?? 1 }} 周起 · {{ row.weekCount ?? '—' }} 周</template>
        </el-table-column>
        <el-table-column label="人数" width="70" align="center">
          <template #default="{ row }">{{ row.studentCount ?? 0 }}</template>
        </el-table-column>
        <el-table-column label="排课节奏" width="100">
          <template #default="{ row }">
            <el-tag v-if="!row.configured" size="small" type="warning">未配置</el-tag>
            <el-tag v-else size="small" type="success">已配置</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="96">
          <template #default="{ row }">
            <el-button
              link
              type="primary"
              size="small"
              :loading="poolRunningKey === row.key"
              :disabled="!!poolRunningKey && poolRunningKey !== row.key"
              @click="runElectiveRow(row)"
            >排课</el-button>
          </template>
        </el-table-column>
      </el-table>
      <p v-else class="small muted" style="margin: 6px 0 0">
        本学期没有选修开课（选修课需先在「课程管理」建课并开课；没配班级也能开课）。
      </p>
    </div>

    <ul v-if="poolResults.length" class="small" style="padding-left: 18px; line-height: 2; margin: 10px 0 0">
      <li v-for="(t, i) in poolResults" :key="'pr' + i">{{ t }}</li>
    </ul>
    <template #footer>
      <el-button @click="poolVisible = false">关闭</el-button>
    </template>
  </el-dialog>

  <!-- 全部教室：C-21 教室列表只读查看（数据与筛选下拉同源 loadPickers） -->
  <el-dialog draggable v-model="roomsVisible" title="所有教室" width="880px">
    <div class="rooms-head">
      <el-input v-model="roomKeyword" placeholder="搜索名称 / 编码 / 位置 / 设备" clearable style="width: 260px" />
      <span class="small muted">共 {{ roomsFiltered.length }} 间教室（关键字即时过滤）</span>
    </div>
    <el-table :data="roomsFiltered" height="420" size="small">
      <el-table-column prop="name" label="名称" min-width="120" show-overflow-tooltip>
        <template #default="{ row }">{{ row.name || '—' }}</template>
      </el-table-column>
      <el-table-column prop="code" label="编码" width="96">
        <template #default="{ row }">{{ row.code || '—' }}</template>
      </el-table-column>
      <el-table-column prop="roomType" label="类型" width="90">
        <template #default="{ row }">{{ ROOM_TYPE_TEXT[String(row.roomType)] ?? row.roomType ?? '—' }}</template>
      </el-table-column>
      <el-table-column prop="capacity" label="容量" width="70" align="center">
        <template #default="{ row }">{{ row.capacity ?? '—' }}</template>
      </el-table-column>
      <el-table-column prop="location" label="位置" min-width="110" show-overflow-tooltip>
        <template #default="{ row }">{{ row.location || '—' }}</template>
      </el-table-column>
      <el-table-column prop="device" label="设备" min-width="110" show-overflow-tooltip>
        <template #default="{ row }">{{ row.device || '—' }}</template>
      </el-table-column>
      <el-table-column prop="status" label="状态" width="76" align="center">
        <template #default="{ row }">
          <span class="badge" :class="STATUS_CLS[String(row.status)] ?? 'badge-neutral'">
            {{ STATUS_TEXT[String(row.status)] ?? row.status ?? '—' }}
          </span>
        </template>
      </el-table-column>
      <el-table-column prop="remark" label="备注" min-width="100" show-overflow-tooltip>
        <template #default="{ row }">{{ row.remark || '—' }}</template>
      </el-table-column>
      <el-table-column v-if="canRoomEdit" label="操作" width="70" align="center" fixed="right">
        <template #default="{ row }">
          <el-button link type="primary" @click="openRoomEdit(row)">编辑</el-button>
        </template>
      </el-table-column>
    </el-table>
    <template #footer>
      <el-button @click="roomsVisible = false">关闭</el-button>
    </template>
  </el-dialog>

  <!-- 编辑教室（C-21 PUT）：从「所有教室」行内进入 -->
  <el-dialog draggable v-model="roomEditVisible" title="编辑教室" width="460px" append-to-body>
    <el-form label-width="72px">
      <el-form-item label="名称" required>
        <el-input v-model="roomEditForm.name" placeholder="如：教A-301" maxlength="50" />
      </el-form-item>
      <el-form-item label="编码">
        <el-input v-model="roomEditForm.code" placeholder="如：A301" maxlength="20" />
      </el-form-item>
      <el-form-item label="类型">
        <el-select v-model="roomEditForm.roomType" style="width: 100%">
          <el-option label="物理教室" value="physical" />
          <el-option label="虚拟教室" value="virtual" />
        </el-select>
      </el-form-item>
      <el-form-item label="容量">
        <el-input-number v-model="roomEditForm.capacity" :min="0" :max="9999" style="width: 100%" />
      </el-form-item>
      <el-form-item label="位置">
        <el-input v-model="roomEditForm.location" placeholder="如：明德楼 3 层" maxlength="100" />
      </el-form-item>
      <el-form-item label="设备">
        <el-input v-model="roomEditForm.device" placeholder="如：投影 / 录播" maxlength="100" />
      </el-form-item>
      <el-form-item label="状态">
        <el-select v-model="roomEditForm.status" style="width: 100%">
          <el-option label="启用" value="active" />
          <el-option label="停用" value="inactive" />
        </el-select>
      </el-form-item>
      <el-form-item label="备注">
        <el-input v-model="roomEditForm.remark" type="textarea" :rows="2" maxlength="200" />
      </el-form-item>
    </el-form>
    <template #footer>
      <el-button @click="roomEditVisible = false">取消</el-button>
      <el-button type="primary" :loading="roomEditSaving" @click="saveRoomEdit">保存</el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.week-nav {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
/* 翻周条：三列网格——上一周贴左、日期范围严格居中、下一周贴右（1fr auto 1fr 保证居中不受两侧按钮宽度差影响） */
.week-pager {
  display: grid;
  grid-template-columns: 1fr auto 1fr;
  /* 1024px 一带三列刚好塞满（98+529+98 vs 容器 727）⇒ 左右按钮与中列贴死（实测间距 0）
     留 12px 列间距，窄到放不下时由下面的断点让中列换行 */
  column-gap: 12px;
  align-items: center;
  margin-bottom: 16px;
  padding: 0 4px;
}
.week-pager > button {
  justify-self: start;
}
.week-pager > button:last-child {
  justify-self: end;
}
/* 翻周条中列：日期范围标签 + 本周按钮成组，grid 1fr auto 1fr 下该列整体居中 */
.week-center {
  display: flex;
  align-items: center;
  gap: 10px;
}
/* 两个框统一尺寸：同高 38px、同内边距，与全站 .btn（38px）一个口径
   （原先定 36px 是为了和日期标签配对，结果同页并存 31/36/38 三档按钮高度） */
.week-center .sched-week {
  display: inline-flex;
  align-items: center;
  height: 38px;
  padding: 0 14px;
}
.week-center .btn {
  height: 38px;
  padding: 0 14px;
}
/* 撤回组：两个控件当一个整体（现挂在课表下方工具条 `.grid-tools` 里，跟着那条的 8px 间距口径） */
.undo-group {
  display: inline-flex;
  align-items: center;
  /* 2026-11-02 业主定序（含自我更正）：先「本次调整记录」、后「撤回」。
     顺序由 DOM 决定（模板里就是记录在前），这里不再用 order 反向覆盖；
     gap 4px 让两者成对，margin-left 4px 与前面「只看冲突」拉开（合计 12px）。 */
  gap: 4px;
  margin-left: 4px;
}
.undo-group > .btn,
.undo-group :deep(.el-dropdown) > .btn {
  white-space: nowrap;
}
/* 下拉 / 收起指示角：ZkIcon 白名单里没有 chevron-down、chevron-up（未登记的名字只画一个淡灰方块，
   页面上就是一个空灰格子）。图标表在 components/* 属禁改路径 ⇒ 页内用纯 CSS 三角补上 */
.icaret {
  display: inline-block;
  width: 0;
  height: 0;
  margin-left: 6px;
  vertical-align: middle;
  border-left: 4px solid transparent;
  border-right: 4px solid transparent;
  border-top: 5px solid currentColor;
}
.icaret--up {
  border-top: 0;
  border-bottom: 5px solid currentColor;
}
.icaret--sm {
  margin-left: 0;
  border-left-width: 3px;
  border-right-width: 3px;
  border-top-width: 4px;
}
/* 周日期范围：翻周条中间的块状标签。
   ★ 中性深灰描边样式，刻意与课程签（品牌绿底）区分——两者都是"块状"，同色系会混淆 */
.sched-week {
  display: inline-block;
  font-size: 16px;
  font-weight: 700;
  color: var(--ink-900);
  background: var(--bg-soft);
  border: 1px solid var(--border-strong);
  padding: 4px 14px;
  border-radius: 8px;
  white-space: nowrap;
}
/* 日期选择器与右侧筛选框高度对齐（38px）。
   ★ 必须 :deep()：EP date-picker 根元素不带本组件 scoped 属性，
   普通 .week-nav .el-date-editor 选择器匹配不上 */
.week-nav :deep(.el-date-editor) {
  height: 38px;
}
.week-nav :deep(.el-input__inner) {
  height: 34px;
  line-height: 34px;
}
/* 筛选下拉弹性等分剩余宽度（日期组之外）：
   宽度由 flex 决定、与选项文本无关 ⇒ 展开下拉/切换选项都不会引起工具栏回流变形 */
/* 工具栏窄视口兜底：筛选框放不下时整组换行（否则教室组被挤出可视区、要横向滚动才能看到） */
.toolbar {
  flex-wrap: wrap;
  row-gap: 8px;
}
.toolbar .select.grow {
  flex: 1 1 0;
  min-width: 96px;
}
/* el-select 版筛选框：同 38px 高、flex 等分，可输入关键字搜索（filterable） */
.toolbar .f-select {
  flex: 1 1 0;
  min-width: 110px;
  --el-component-size: 38px;
}
.toolbar .f-select :deep(.el-select__wrapper) {
  min-height: 38px;
}
/* 教室筛选 = 下拉 + 「打开」按钮拼成一个控件组（无缝、共用圆角），
   按钮从属于下拉一眼可见；组内含按钮 ⇒ 分配比纯下拉稍多的宽度 */
.room-filter {
  display: inline-flex;
  flex: 1.5 1 0;
  /* 组内下拉要 100px + 「打开」按钮 ~84px + 边框 ⇒ 整组至少 196px，
     否则 1280/900 一带整组会被挤到溢出（实测 sw 187 > cw 176） */
  min-width: 196px;
}
.room-filter .f-select {
  flex: 1 1 auto;
  /* 曾设 min-width:0 ⇒ 组内下拉能被压到 49px，「全部教室」四个字直接被裁（1280px 实测 sw 56 > cw 49）
     给到能放下占位文 + 箭头的宽度 */
  min-width: 100px;
}
.room-filter .f-select :deep(.el-select__wrapper) {
  border-top-right-radius: 0;
  border-bottom-right-radius: 0;
}
.room-filter .btn {
  height: 38px;
  border-top-left-radius: 0;
  border-bottom-left-radius: 0;
  margin-left: -1px;
  white-space: nowrap;
}
/* 「全部教室」弹窗头部：搜索框 + 计数 */
.rooms-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 10px;
}
.week-label {
  min-width: 154px;
  text-align: center;
}
/* 以下 .sched / .cblock 系列原为原型页面内联样式（不在 theme.css），此处照搬 */
.sched {
  border-collapse: separate;
  border-spacing: 4px;
  width: 100%;
  /* 固定布局：各列等宽，不被某格的长内容（如长课程名）撑宽变形 */
  table-layout: fixed;
}
.sched th:first-child,
.sched td.slot {
  width: 96px;
}
.sched th {
  font-size: 12px;
  color: var(--ink-500);
  font-weight: 500;
  padding: 8px;
  background: var(--bg-subtle);
  border-radius: 8px;
}
.sched td.slot {
  background: var(--bg-subtle);
  color: var(--ink-500);
  font-size: 12px;
  text-align: center;
  padding: 8px;
  border-radius: 8px;
  white-space: nowrap;
  line-height: 1.5;
}
.sched td.cell {
  background: var(--bg-soft);
  border-radius: 8px;
  /* ★ 97px = 折叠叠牌 84px 顶卡 + 露边 3px + 上下 padding 5×2 —— 给「大卡」留足高度，
     整叠（87px ≤ 内容区 87px）完整压在浅灰格内。
     ⚠️ 不能回到 78px：内容区只剩 68px，84px 大卡物理上放不下，
     行高一旦不被别的内容撑起就向下溢出 14px（10-18 04:00 实测）。
     行高是表格行的下限，所有行统一 97px，课表观感整齐 */
  height: 97px;
  vertical-align: top;
  padding: 5px;
  min-width: 140px;
  /* ★ 空格子的虚线框用绝对定位撑满（见 .c-empty）：
     定高内容块贴不住格子底 —— 用户看到"虚线框下面离浅灰框很远"就是这么来的 */
  position: relative;
  /* 压缩叠加态的卡片层用绝对定位悬浮在格子内（不占布局流），
     数学上保证多课格**永远不会撑大**浅灰格子 —— 格子大小只由 78px 与行内其他格决定 */
  position: relative;
  transition: 0.12s;
}
.cblock {
  position: relative;
  border-radius: 8px;
  padding: 6px 8px;
  font-size: 12px;
  /* ★ 用 min-height 而不是 height:100% —— 一个节次格现在可以叠多节课，
     每张卡按自身内容高度排布，格子（td 的 height 在表格里本就是下限）自然被撑高。 */
  min-height: 68px;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 2px;
  cursor: grab;
  transition: 0.12s;
  /* ★ 叠牌态卡片是固定高度（deckGeom），课程名/班级名变长换行会把内容顶出卡片、
     连带超出浅灰格子 —— 内容一律单行省略 + 卡片裁边，双保险 */
  overflow: hidden;
}
/* 同一个节次格里的第 2、3… 节课 */
.cblock + .cblock {
  margin-top: 4px;
}

/* ---------- 多课格子的叠牌态（默认）与完全展开态 ---------- */
.cell-stack {
  display: flex;
  flex-direction: column;
  width: 100%;
}
.cards-deck {
  position: relative;
  display: flex;
  flex-direction: column;
  width: 100%;
}
/* 叠牌态：整层绝对定位悬浮在格子内（不占布局流 ⇒ 不改变浅灰格子大小）；
   卡片全部同位重叠，第 idx 张下移 idx*3px（模板内联 style），
   顶卡显示全部内容，下面每张只露出自己的底边框 —— 一叠纸的效果 */
.cell-stack.is-collapsed {
  position: absolute;
  left: 5px;
  right: 5px;
  top: 5px;
  /* 基础样式里的 width:100% 会让 right:5px 失效（过约束）⇒ 右侧冲出格子，必须改回自适应 */
  width: auto;
  cursor: pointer;
  overflow: visible;
}
.cell-stack.is-collapsed .cards-deck .cblock {
  position: absolute;
  left: 0;
  right: 0;
  /* 定高兜底 84px（内联 style 会按 deckGeom 覆盖）：td.cell 97px（border-box）− padding 5×2
     = 内容区 87px，84 + 露边 3px×(n−1) ≤ 87 ⇒ 整叠永远压在格内。
     ⚠️ 基础 .cblock 的 min-height:68px 会压过更矮的内联卡高（节数 ≥8 时），
     折叠态 .who 行已隐藏，必须归零 */
  height: 84px;
  min-height: 0;
  padding: 3px 8px;
  overflow: hidden;
}
/* 非顶卡：只留卡片底色与描边（露出的底缘），内容全部隐藏 —— 圆角缝隙也不透字 */
.cell-stack.is-collapsed .cards-deck .cblock:not(:first-child) {
  box-shadow: 0 0 0 1px var(--border);
}
/* ★ 折叠卡是绝对定位（top: idx*step px），基础样式里的 .cblock + .cblock { margin-top:4px }
   会额外下压 4px ⇒ 下层底缘冲出叠牌容器。折叠态必须归零。 */
.cell-stack.is-collapsed .cards-deck .cblock + .cblock {
  margin-top: 0;
}
.cell-stack.is-collapsed .cards-deck .cblock:not(:first-child) > * {
  visibility: hidden;
}
/* 悬停浮现的展开提示：默认透明，鼠标移入叠牌才浮现；
   pointer-events:none ⇒ 点击穿透到卡片，点哪都是展开 */
.stack-hint {
  position: absolute;
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
  z-index: 60;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 3px 10px;
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.78);
  color: #fff;
  font-size: 10px;
  font-weight: 700;
  line-height: 1.3;
  white-space: nowrap;
  opacity: 0;
  transition: opacity 0.15s;
  pointer-events: none;
}
.cell-stack.is-collapsed:hover .stack-hint {
  opacity: 1;
}
/* ★ 叠牌常驻标志：顶卡右上角品牌色胶囊「共 N 节」，不用悬停即可见 */
.stack-chip {
  position: absolute;
  top: 2px;
  right: 2px;
  z-index: 30;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--brand-600);
  color: #fff;
  font-size: 10px;
  font-weight: 800;
  line-height: 1.4;
  pointer-events: none;
}

/* 显眼的展开/收起条 */
.more-strip {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  width: 100%;
  margin-top: 4px;
  padding: 4px 6px;
  border: 1.5px dashed var(--brand-600);
  border-radius: 8px;
  background: var(--brand-100);
  color: var(--brand-600);
  font-size: 11px;
  font-weight: 700;
  line-height: 1.4;
  cursor: pointer;
  transition: 0.12s;
}
.more-strip:hover {
  background: var(--brand-600);
  border-style: solid;
  color: #fff;
}
.more-strip.is-open {
  border-style: solid;
  background: transparent;
}
.cblock:hover {
  transform: translateY(-1px);
  box-shadow: var(--sh-1);
}
.cblock b {
  font-size: 12px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.cblock .who {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  opacity: 0.85;
  /* 单行省略：班级/教师名过长时不换行撑高卡片（叠牌态高度固定） */
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
}
.c-ok {
  background: var(--brand-100);
  color: var(--brand-800);
  border: 1px solid var(--brand-300);
}
.c-conf {
  background: var(--error-soft);
  color: var(--error);
  border: 1px solid #fca5a5;
}
/* 正在被拖动的课次卡片（表内移动 C-19 / 互换 C-20）：淡出 + 虚线，表示"已拿起" */
.c-dragging {
  opacity: 0.45;
  border-style: dashed;
  cursor: grabbing;
}
/* 逐个跳转的当前目标卡：描边 + 外发光，1.6s 后自动撤（不改底色，冲突红仍然可见） */
.cblock.c-jump {
  box-shadow: 0 0 0 3px var(--error), 0 6px 18px rgba(239, 68, 68, 0.35);
  transform: translateY(-1px);
}
/* 「只看冲突」旁边的上一处/下一处计数组 */
.conflict-jump {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
/* 视角切换三按钮：与筛选框同行，靠右成组 */
.view-switch {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
/* 课表下方工具条（2026-10-22 从工具栏移来：看完课再决定"只看冲突 / 换视角"） */
.grid-tools {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 12px;
  padding-top: 12px;
  border-top: 1px solid var(--border);
}
/* 视角概览条：跟着上面的按钮，聚焦态用淡底强调 */
.roster-bar {
  margin-top: 10px;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--bg-soft);
}
.roster-conf {
  color: var(--error);
}
/**
 * ★ 落库后回读用的是「软遮罩」：可见（用户知道在刷新）但不吃指针事件。
 * Element Plus 的 .el-loading-mask 默认 rgba(255,255,255,.9) + z-index 2000 + pointer-events:auto，
 * 覆盖整块课表 ⇒ 刷新期间按在卡片上，按下会落在遮罩上，dragstart 永远不触发。
 * 而"刚拖完一节、马上拖下一节"恰好总在这个窗口里 ⇒ 表现为「有时候按住拖动不了」。
 * 整体替换（首次加载 / 切周）仍走 loading，遮罩照旧阻挡。
 */
.is-soft-refreshing :deep(.el-loading-mask) {
  pointer-events: none;
}
/* 拖动提示条（课表上方拖动中显示 / 课次详情弹窗底部说明）
   ★ 文字必须整段包在一个 <span> 里：flex 会把被 <b> 切开的每段文字当成独立 flex 项，
     逐项被压到最小宽度，结果文字竖着挤成一绺（备注"太拥挤"的真实原因）。 */
.move-hint {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin: 0 0 10px;
  padding: 8px 12px;
  border-radius: 8px;
  background: var(--brand-100);
  border: 1px solid var(--brand-300);
  color: var(--brand-800);
  font-size: 12px;
  line-height: 1.6;
}
.move-hint > :first-child {
  flex: none;
  margin-top: 2px;
}
.move-hint > span {
  flex: 1;
  min-width: 0;
}
/* 失败态（2026-10-22 缺陷 2）：复用提示条布局，只换配色，与「拖动提示」区分开 */
.move-hint.is-error {
  background: rgba(217, 45, 32, 0.08);
  border-color: var(--error, #d92d20);
  color: var(--error, #d92d20);
}
.c-empty {
  /* ★ 绝对定位撑满格子（td.cell 已 position:relative）：上下左右各留 5px 与 padding 对齐，
     虚线框永远贴住浅灰格四壁，行头把行撑多高它就跟着多高 */
  position: absolute;
  top: 5px;
  left: 5px;
  right: 5px;
  bottom: 5px;
  min-height: 0;
  background: transparent;
  border: 1px dashed var(--border-strong);
  color: var(--ink-400);
  align-items: center;
  opacity: 0.45;
  cursor: pointer;
}
.c-empty:hover {
  opacity: 1;
  border-color: var(--brand-600);
  color: var(--brand-600);
}
/* ---- 拖动排课：投放目标高亮 ---- */
.sched td.cell.drop-ok {
  outline: 2px dashed var(--brand-600);
  outline-offset: -3px;
  background: var(--brand-100);
}
.sched td.cell.drop-no {
  outline: 2px dashed #fca5a5;
  outline-offset: -3px;
  background: var(--error-soft);
}
/* 可互换：拖动已有课次悬停到**同一教师**的另一节课上 ⇒ 放下去只能互换（C-20）。
   用告警色而非品牌色 —— 与「可放置」在视觉上区分开。 */
.sched td.cell.drop-swap {
  outline: 2px dashed var(--warning);
  outline-offset: -3px;
  background: var(--warning-soft);
}
/* 不同教师 ⇒ 放开后可选「并入 / 互换」，用品牌色（与"可放置"同一语义） */
.cblock.c-join-target {
  box-shadow: 0 0 0 2px var(--brand-600) inset;
}
/* 同一教师 ⇒ 只能互换，用告警色 */
.cblock.c-swap-target {
  box-shadow: 0 0 0 2px var(--warning) inset;
}
/* 卡片右上角的状态角标：只占一角，不遮挡卡片内容（整卡遮罩会把课程名盖住） */
.card-tag {
  position: absolute;
  top: -1px;
  right: -1px;
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 1px 6px;
  border-radius: 0 8px 0 8px;
  background: var(--brand-600);
  color: #fff;
  font-size: 10px;
  font-weight: 600;
  white-space: nowrap;
}
.card-tag.is-warn {
  background: var(--warning);
}
/* 拖拽排课「只选课程」模式的上下文摘要（2026-11-23）：
   把教师/班级/时段/周次压成两行灰底文字，替掉原来四个输入框的版面 */
/* 教学班切换（2026-11-23）：一门课多条「教师 + 班级」配置时的选择条。
   用 chip 而不是下拉，是因为管理员要一眼看出这门课被拆成了几个班、分别谁教。 */
.cfg-offer-list {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  width: 100%;
}
.cfg-offer-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 100%;
  padding: 4px 10px;
  border: 1px solid var(--line, #e4e4e7);
  border-radius: 999px;
  background: #fff;
  color: var(--ink-700, #3f3f46);
  font-size: 12px;
  cursor: pointer;
}
.cfg-offer-chip:hover {
  border-color: var(--brand-400, #7ba7f5);
}
.cfg-offer-chip.is-active {
  border-color: var(--brand-600, #1e5fd0);
  background: var(--brand-50, #eef4ff);
  color: var(--brand-700, #17489e);
}
.cfg-offer-cls {
  color: var(--ink-500, #71717a);
  max-width: 180px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.cfg-offer-chip.is-active .cfg-offer-cls {
  color: inherit;
}
.cfg-offer-add {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 10px;
  border: 1px dashed var(--line, #d4d4d8);
  border-radius: 999px;
  background: transparent;
  color: var(--brand-700, #17489e);
  font-size: 12px;
  cursor: pointer;
}
.cfg-offer-add:hover {
  border-color: var(--brand-400, #7ba7f5);
  background: var(--brand-50, #eef4ff);
}
.create-context {
  margin: 0 0 12px;
  padding: 10px 12px;
  border: 1px solid var(--line, #e4e4e7);
  border-radius: 8px;
  background: var(--surface-2, #fafafa);
  font-size: 12px;
  color: var(--ink-700, #3f3f46);
}
.create-context .ctx-line {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  line-height: 1.9;
}
.create-context .ctx-k {
  color: var(--ink-400, #a1a1aa);
  flex: none;
}
.create-context .ctx-v {
  font-weight: 500;
  color: var(--ink-800, #27272a);
}
.create-context .ctx-divider {
  width: 1px;
  height: 11px;
  background: var(--line, #e4e4e7);
  margin: 0 4px;
  flex: none;
}
.create-context .ctx-link {
  margin-top: 4px;
  padding: 0;
  border: 0;
  background: none;
  color: var(--primary, #2563eb);
  font-size: 12px;
  cursor: pointer;
}
.create-context .ctx-link:hover {
  text-decoration: underline;
}
/* 高级设置里的「上课时间」只读行：与左侧输入框同高，视觉上是一块信息而不是待填的框 */
.slot-fixed {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 32px;
  width: 100%;
  flex-wrap: wrap;
}
.slot-fixed b {
  font-weight: 600;
  color: var(--ink-800, #27272a);
}
/* 未发布（draft）标识：中性灰、左上角 —— 避开右上角的拖拽悬停标签 */
.draft-tag {
  position: absolute;
  /* 2026-12-01：原来钉在左上角，正好压住首行课程名（「未发布」把「学术写作…」的
     「学术」二字盖掉）。卡片只有 4 行、格子又窄，左上角已经没有可让的空间，
     改钉右下角：课名/班级/教师三行完整可见，代价是可能压住教室名的尾部。 */
  bottom: -1px;
  right: -1px;
  padding: 1px 6px;
  border-radius: 0 0 8px 0;
  background: var(--ink-500);
  color: #fff;
  font-size: 10px;
  font-weight: 600;  white-space: nowrap;
  z-index: 1;
}
/* 批次6 课次调整标识：左下角（避开左上 draft / 右上悬停标签）；停课红、补课蓝、代课黄 */
.lesson-tag {
  position: absolute;
  bottom: -1px;
  left: -1px;
  padding: 1px 6px;
  border-radius: 0 8px 0 8px;
  color: #fff;
  font-size: 10px;
  font-weight: 600;
  white-space: nowrap;
  z-index: 1;
  max-width: calc(100% + 2px);
  overflow: hidden;
  text-overflow: ellipsis;
}
.lesson-tag--canceled {
  background: var(--error, #d92d20);
}
.lesson-tag--makeup {
  background: var(--brand-600, #2563eb);
}
.lesson-tag--sub {
  background: var(--warning, #b45309);
}
/* 批次6 停课课次：半透明仍可见（时间位置还在，点开可恢复正常）
   （认证标灰/角标样式已随 2026-11-16 取消审核裁决摘除） */
.cblock.c-canceled {
  opacity: 0.55;
}
/* 新增弹窗：授课教师只读展示（2026-10-29） */
.teacher-ro {
  width: 100%;
  padding: 5px 11px;
  border: 1px solid var(--line, #e5e7eb);
  border-radius: 6px;
  background: var(--bg-muted, #f9fafb);
  font-size: 13px;
  color: var(--ink-800, #1f2937);
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 32px;
  box-sizing: border-box;
}
.sched td.cell.drop-ok .c-empty {
  opacity: 1;
  border-color: var(--brand-600);
  border-style: solid;
  color: var(--brand-700);
}
/* ---- 「并入 或 互换」二选一弹窗 ---- */
.choice-lead {
  margin: 0 0 12px;
  font-size: 13px;
  line-height: 1.7;
}
.choice-opts {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.choice-opt {
  display: grid;
  grid-template-columns: 18px 1fr;
  align-items: start;
  gap: 2px 8px;
  padding: 10px 12px;
  border: 1px solid var(--brand-300, #bfdbfe);
  border-radius: 10px;
  background: var(--brand-100);
  color: var(--ink-700, #334155);
  text-align: left;
  cursor: pointer;
  transition: 0.12s;
}
.choice-opt:hover {
  border-color: var(--brand-600);
  background: #fff;
}
.choice-opt > b {
  font-size: 13px;
  color: var(--brand-800, #1e40af);
}
.choice-opt > span {
  grid-column: 2;
  font-size: 12px;
  line-height: 1.6;
  color: var(--ink-500, #64748b);
}
.choice-opt.is-warn {
  border-color: #fcd34d;
  background: var(--warning-soft);
}
.choice-opt.is-warn > b {
  color: var(--warning);
}
.drop-text {
  font-size: 11px;
  margin-top: 2px;
}
.row-evening td.slot {
  color: var(--ink-400);
}
/* ---- 课程池 ---- */
.pool-card {
  position: relative;
  margin-bottom: 10px;
}
/* 拖已有课次悬停到池上：整卡高亮为可放回落点 */
.pool-card.pool-drop-target {
  outline: 2px dashed var(--brand-600);
  outline-offset: -2px;
}
.pool-drop-hint {
  position: absolute;
  inset: 0;
  z-index: 6;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  border-radius: inherit;
  background: color-mix(in srgb, var(--brand-600) 12%, transparent);
  color: var(--brand-600);
  font-size: 14px;
  font-weight: 700;
  pointer-events: none;
}
.pool-head {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  margin-bottom: 10px;
}
/**
 * ★ 全局 theme.css 的 `.card-title{ margin-bottom:12px }` 是给**块布局**用的。
 * 这里 .card-title 是 flex 行的一个 item，那个 12px 下边距会让它的 margin 盒变成
 * 22.5+12=34.5 高，在 align-items:center 下内容被整体顶高 6px ⇒ 与旁边那行小字错开 6px
 *（实测 deltaCenterY = 6，正是 12/2）。所以在 flex 行里必须清零，并显式给图标留间距
 *（原来图标与文字间距 0，"待"字被图标压住，看着像重叠）。
 */
.pool-head .card-title {
  margin-bottom: 0;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.pool-list {
  /* 两列（2026-11-16 业主口径：每行显示两门课）：原来 flex 横排一行挤三四张，
     课程一多就得上下滚；两列定宽后每张卡的宽度一致，扫视更快。
     max-height 也随两列调大——同样的滚动高度能看两倍的课。
     ★ 竖向滑动：课程多时上下滚动浏览。
     ⛔ 不能写 scrollbar-width / scrollbar-color 标准属性：Chrome 121+ 一旦设置，
     ::-webkit-scrollbar 自绘整体失效，回落 Win11 悬浮滚动条 —— 不滚动时完全隐形
     （10-18「超过四个就看不到」的根因）。删掉后自绘条强制常显 */
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  align-content: start;
  /* 两列后一行两张、每张约 49px：240 ≈ 4 行（8 门课）不滚动，再多才滚。
     flex: 1 让列表区在两栏等高时吃掉剩余高度（短栏不空一截白底）；min-height: 0 是
     flex 子项里套滚动容器的必需项，否则内容高度会顶穿 max-height。 */
  flex: 1 1 auto;
  min-height: 0;
  max-height: 240px;
  overflow-y: auto;
  gap: 8px;
  padding-right: 4px;
}
.pool-list::-webkit-scrollbar {
  width: 8px;
}
.pool-list::-webkit-scrollbar-track {
  background: var(--bg-soft);
}
.pool-list::-webkit-scrollbar-thumb {
  background: var(--brand-400, var(--brand-300));
  border-radius: 4px;
}
.pool-list::-webkit-scrollbar-thumb:hover {
  background: var(--brand-500, var(--brand-400));
}
.pool-chip {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 9px;
  border: 1px solid var(--brand-300);
  background: var(--brand-100);
  color: var(--brand-800);
  border-radius: 8px;
  font-size: 12px;
  cursor: grab;
  user-select: none;
  transition: 0.12s;
  /* 两列后不再强撑单行：课程名与元信息各自省略，卡片高度统一由两行内容决定 */
  min-width: 0;
  white-space: normal;
  flex: none;
}
/* 卡内两行：上行课程名 + 状态角标，下行教师/人数/原节次。窄卡里这样排才不会互相挤掉 */
.chip-body {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.chip-top {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
}
.chip-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  line-height: 16px;
}
.chip-badge {
  flex: none;
  font-size: 10px;
  line-height: 15px;
  padding: 0 5px;
}
/* 多节待排角标：品牌色实心，与琥珀色的配置角标区分（一个是"有几节"，一个是"缺配置"） */
.chip-count {
  background: var(--brand-800);
  border-color: var(--brand-800);
  color: #fff;
  font-weight: 600;
}
/* 排到本周（2026-11-16）：签脚下的小动作按钮。不用挑格子，后端在本周内自动找位。
   默认弱化成一行小字，hover 才浮现品牌色底；卡窄（两列布局）也不挤占元信息行。 */
.chip-place-week {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 3px;
  width: 100%;
  margin-top: 4px;
  padding: 2px 0;
  font-size: 11px;
  color: var(--brand-800);
  background: transparent;
  border: 1px dashed color-mix(in srgb, var(--brand-800) 40%, transparent);
  border-radius: 4px;
  cursor: pointer;
}
.chip-place-week:hover {
  background: color-mix(in srgb, var(--brand-800) 10%, transparent);
  border-style: solid;
}
.chip-place-week:disabled {
  opacity: 0.55;
  cursor: wait;
}
.chip-bottom {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  overflow: hidden;
}
.chip-meta {
  font-size: 11px;
  color: color-mix(in srgb, var(--brand-800) 62%, transparent);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  flex: none;
  max-width: 60%;
}
.pool-chip:hover {
  transform: translateY(-1px);
  box-shadow: var(--sh-1);
}
/* 同名课程区分信息（2026-11-05）：学期 · 面向班级，比教师名更淡；
   两列卡片里它吃掉剩余宽度（教师/人数先占位），超出省略 */
.pool-sub {
  flex: 1;
  min-width: 0;
  max-width: none;
  overflow: hidden;
  text-overflow: ellipsis;
  font-size: 11px;
  opacity: 0.72;
}
/* ---- 待排池两栏（2026-11-16） ----
 * 两栏等宽并排，窄屏（<1040px，含 IDE 内置预览）自动竖排——池子是拖动排课的入口，
 * 横排挤压到每栏 200px 宽时课名会全被截断，竖排反而更好用。 */
/* 按班排课弹窗里的「选修课」块（2026-11-25）：与上面的必修表用一条分隔线隔开，
   免得看起来像「同一个池子里混着必修和选修」 */
.pool-elective {
  margin-top: 12px;
  padding-top: 10px;
  border-top: 1px dashed var(--el-border-color);
}
.pool-elective-head {
  display: flex;
  align-items: baseline;
  gap: 8px;
  margin-bottom: 6px;
}
.pool-cols {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 10px;
  /* 两栏等高（2026-11-16 业主反馈「已配置和未配置两个栏大小不一样」）：
     原来 `align-items: start` 让每栏按自己内容高度收，一栏 8 门、一栏 13 门时高度差半屏；
     改 stretch（grid 默认）后短的一栏被拉到与高的一栏齐平，栏内的列表区用 flex 撑满。 */
  align-items: stretch;
}
@media (max-width: 1040px) {
  .pool-cols {
    grid-template-columns: minmax(0, 1fr);
  }
  /* 竖排后每栏拿到整行宽度，两列仍成立；高度给到 4 行，8 门课不用滚 */
  .pool-col .pool-list {
    max-height: 240px;
  }
}
/* 再窄（含手机/极小预览）两列会挤成省略号，退回单列 */
@media (max-width: 720px) {
  .pool-list {
    grid-template-columns: minmax(0, 1fr);
    max-height: 260px;
  }
}
.pool-col {
  min-width: 0;
  /* 竖向 flex：表头/筛选固定，列表区吃掉剩余高度 ⇒ 两栏等高时短栏的列表也铺到同一条底边，
     不会出现「左栏到 240px、右栏只到 90px」的参差（2026-11-16 业主反馈） */
  display: flex;
  flex-direction: column;
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 8px 10px 10px;
  background: var(--bg-soft);
}
/* 未配置栏用警示底色：一眼能看出「这部分课自动排课排不进去」，不用去读字 */
.pool-col-unconfigured {
  border-color: color-mix(in srgb, var(--warning) 45%, var(--border));
  background: color-mix(in srgb, var(--warning-soft) 55%, var(--bg-soft));
}
.pool-col-head {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 8px;
}
.pool-col-title {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12.5px;
  font-weight: 700;
  color: var(--ink-800);
}
.pool-col-count {
  padding: 0 7px;
  border-radius: 9px;
  background: var(--brand-100);
  color: var(--brand-800);
  font-size: 11px;
  font-weight: 600;
  line-height: 17px;
}
.pool-col-unconfigured .pool-col-count {
  background: color-mix(in srgb, var(--warning) 18%, transparent);
  color: var(--warn-700, var(--warning));
}
.pool-col-hint {
  font-size: 11px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.pool-col-tools {
  display: flex;
  gap: 6px;
  margin-bottom: 8px;
}
.pool-col-tools .pool-col-search {
  flex: 1 1 auto;
  min-width: 0;
}
.pool-col-tools .pool-col-teacher {
  flex: 0 0 118px;
  width: 118px;
}
/* 栏内签：窄栏里长课名要收口，否则会把栏撑出横向滚动 */
.pool-col .pool-chip {
  max-width: 100%;
}
.pool-col .pool-chip > b {
  max-width: 260px;
  overflow: hidden;
  text-overflow: ellipsis;
}
/* 未配置栏的签：降饱和 + 虚线边，与「可自动排」的签区分开（仍可拖 = 手动排课不受限） */
.pool-chip.is-unconfigured {
  border-style: dashed;
  border-color: color-mix(in srgb, var(--warning) 55%, var(--border));
  background: color-mix(in srgb, var(--warning-soft) 70%, #fff);
  color: var(--ink-800);
}
/* ---- 待排课程展开浮层 ---- */
.panel-tools {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 10px;
}
.panel-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-height: 56vh;
  overflow-y: auto;
  /* ⛔ 与 .pool-list 同理：不能设 scrollbar-width/color，否则 Chrome 121+ 自绘失效、
     Win11 悬浮条隐形。自绘常显滚动条与池子条带同款 */
  padding-right: 4px;
}
.panel-list::-webkit-scrollbar {
  width: 8px;
}
.panel-list::-webkit-scrollbar-track {
  background: var(--bg-soft);
  border-radius: 4px;
}
.panel-list::-webkit-scrollbar-thumb {
  background: var(--brand-400, var(--brand-300));
  border-radius: 4px;
}
.panel-list::-webkit-scrollbar-thumb:hover {
  background: var(--brand-500, var(--brand-400));
}
.panel-card {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  border: 1px solid var(--brand-300);
  background: var(--brand-100);
  border-radius: 8px;
  cursor: grab;
  transition: 0.12s;
}
.panel-card:hover {
  box-shadow: var(--sh-1);
}
.panel-info {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.panel-info b {
  font-size: 13px;
  color: var(--brand-800);
}
.pool-chip:active {
  cursor: grabbing;
}
.pool-chip .grip {
  opacity: 0.45;
}
.pool-empty {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--ink-500);
  font-size: 12px;
}
/* 栏内空态：撑满列表本该占的高度并居中，两栏等高时空栏不会在底部留一块突兀的白 */
.pool-col > .pool-empty {
  flex: 1 1 auto;
  justify-content: center;
  min-height: 72px;
  border: 1px dashed var(--border);
  border-radius: 8px;
  padding: 10px;
}
/* 已配置栏脚下的缺口归因（2026-11-16）：严格口径下这栏常只剩几门，空出的地方放一句
   「其余课各缺什么」，比一片白更能解释现状；贴底显示，不抢列表注意力 */
.pool-gap-foot {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  flex: none;
  margin-top: auto;
  padding-top: 8px;
  border-top: 1px dashed var(--border);
  color: var(--ink-500);
  font-size: 11px;
  line-height: 1.55;
}
.pool-gap-foot svg,
.pool-gap-foot .zk-icon {
  flex: none;
  margin-top: 2px;
}
.legend-dot {
  width: 12px;
  height: 12px;
  border-radius: 3px;
  display: inline-block;
}
.legend-dot.ok {
  background: var(--brand-200);
}
.legend-dot.conf {
  background: #fca5a5;
}
.legend-dot.drop {
  background: transparent;
  border: 2px dashed var(--brand-600);
}
.legend-dot.swap {
  background: transparent;
  border: 2px dashed var(--warning);
}
.spacer {
  flex: 1;
}
/* ---- 自动排课结果四段（2026-11-16）----
 * 一段一块，各自带色：已排入=品牌绿、已排满=中性灰（明确「不是失败」）、
 * 未排入=红、提示与待补配置=琥珀。原来红绿两桶会把正常结束刷成一片红。 */
.rpt-block {
  margin: 10px 0 0;
}
.rpt-list {
  margin: 4px 0 0;
  padding-left: 18px;
  line-height: 1.9;
  max-height: 180px;
  overflow-y: auto;
}
.rpt-ok {
  color: var(--ink-700, inherit);
}
.rpt-done {
  color: var(--ink-500, #6b7280);
}
.rpt-bad {
  color: var(--error, #d92d20);
}
.rpt-tip {
  color: var(--warning, #b45309);
}
.detail-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 6px 0;
  font-size: 14px;
}
.detail-k {
  width: 56px;
  color: var(--ink-500);
  flex: none;
}
/* 参与排课列表头（2026-11-02）：计数靠左、全选/清空靠右，用一条虚线跟列表分开。
   原来两个文字按钮直接跟在计数文本后面，一旦有「未选 N 条」就把按钮挤到第二行。 */
.pick-row {
  /* 列表比标签高得多，居中对齐会让「参与排课」四个字浮在中间，改为顶对齐 */
  align-items: flex-start;
}
.pick-row > .detail-k {
  padding-top: 3px;
}
.pick-head {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
  padding-bottom: 6px;
  border-bottom: 1px dashed var(--border);
}
.pick-head-l {
  flex: 1;
  min-width: 0;
  font-size: 12px;
  color: var(--ink-500);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pick-head-r {
  flex: none;
  display: flex;
  align-items: center;
}
.gap-hint {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  margin: 12px 0 0;
  padding: 8px 10px;
  background: var(--warning-soft);
  color: var(--warning);
  border-radius: 8px;
  font-size: 12px;
  line-height: 1.6;
}
/* 同上：图标不参与压缩，文字整段作为单个 flex 项换行 */
.gap-hint > :first-child {
  flex: none;
  margin-top: 2px;
}
.gap-hint > span {
  flex: 1;
  min-width: 0;
}

/* ========== 2026-10-20 UI 惯例对标：今天列高亮 + 课程配色 + hover 联动 + 摘要条 ========== */

/* 列头日期小字（WebUntis 惯例：周一 10/20） */
.th-date {
  display: block;
  font-size: 10px;
  font-weight: 400;
  color: var(--ink-400);
  line-height: 1.3;
}

/* 今天列头：Google Calendar 同款强调（填充色 + 反白） */
.sched th.is-today {
  background: var(--brand-600);
  color: #fff;
  font-weight: 600;
}
.sched th.is-today .th-date {
  color: rgba(255, 255, 255, 0.85);
}

/* 今天整列铺淡底。拖拽放置态（drop-ok/swap/no）优先——它们在拖动中临时覆盖本底色 */
.sched td.cell.is-today-col:not(.drop-ok):not(.drop-swap):not(.drop-no) {
  background: #f2faf6;
}

/* 课程卡一门课一色：低饱和 tint 底 + 同系深字（密集网格不花、扫读快）。
   仅覆盖 c-ok 的三件套（背景/文字/描边），布局样式不动；冲突红走 c-conf，天然优先。 */
.cblock.t1 { background: #eef2ff; color: #3730a3; border-color: #c7d2fe; }
.cblock.t2 { background: #eff6ff; color: #1d4ed8; border-color: #bfdbfe; }
.cblock.t3 { background: #ecfdf5; color: #047857; border-color: #a7f3d0; }
.cblock.t4 { background: #fff7ed; color: #c2410c; border-color: #fed7aa; }
.cblock.t5 { background: #fdf2f8; color: #be185d; border-color: #fbcfe8; }
.cblock.t6 { background: #f0fdfa; color: #0f766e; border-color: #99f6e4; }
.cblock.t7 { background: #faf5ff; color: #7e22ce; border-color: #e9d5ff; }
.cblock.t8 { background: #fefce8; color: #a16207; border-color: #fde68a; }
.cblock.t9 { background: #f8fafc; color: #334155; border-color: #cbd5e1; }
.cblock.t10 { background: #ecfeff; color: #0e7490; border-color: #a5f3fc; }

/* hover 联动：悬停某节课时，同课程的所有课次描边高亮（WebUntis 惯例）。
   用 outline 不占布局、不挤叠牌几何；色彩取品牌绿，与冲突红/可放置虚线可区分。 */
.cblock.c-peer {
  outline: 2px solid var(--brand-600);
  outline-offset: -1px;
}

/* 本周摘要条：翻周条与课表之间的一行小字 */
.week-stats {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: -4px 0 10px;
  padding: 0 4px;
  font-size: 12px;
  color: var(--ink-500);
}
.week-stats b {
  color: var(--ink-900);
}
.week-stats .sep {
  color: var(--ink-300);
}
.week-stats .stat-conflict {
  color: var(--error);
  font-weight: 600;
}

/* 学期周次标注 CSS：2026-10-29 随「取消第几周显示」一并移除 */

/* ---------- 键盘可达（2026-10-22 第一档）：可见焦点环 ----------
 * outline 不占布局，不改叠牌几何；取深品牌色，与冲突红、可放置虚线区分得开 */
.cblock:focus-visible {
  outline: 2px solid var(--brand-800);
  outline-offset: 1px;
}

/* 配色第二通道：形状标记（色相 + 形状双编码，色觉障碍与黑白打印下仍可分辨课程） */
.tone-mark {
  margin-right: 3px;
  font-size: 9px;
}

/* 卡片明细悬浮层的内部结构（tooltip 插槽里的节点带本组件 scope，样式照常命中） */
.sched-tip {
  max-width: 320px;
  line-height: 1.7;
}
.sched-tip-line.is-head {
  font-weight: 600;
}
.sched-tip-hint {
  margin-top: 6px;
  padding-top: 6px;
  border-top: 1px dashed rgba(255, 255, 255, 0.28);
  font-size: 11px;
  opacity: 0.78;
}

/* ---------- 窄视口（≤900px，2026-10-22 补第一处响应式）----------
 * 现状：全页零条 @media，6 列固定布局在 900px 以下把卡片压成一列文字、按钮溢出卡片。
 * 课表列宽不能靠换行解决（节次行头 96px + 5 天），所以这里给课表一条横向滚动，
 * 其余条状区域改为换行。宽视口下这些规则不命中，渲染结果与改动前逐像素相同。 */
/* 1024~1180：翻周条中列（本周按钮 + 日期范围 + 周次徽标）放不下时让它换行，而不是把左右按钮挤到相贴 */
@media (max-width: 1180px) {
  .week-center {
    flex-wrap: wrap;
    justify-content: center;
    row-gap: 8px;
  }
}
/* ≤480：页头标题与右侧按钮组叠成两行（这一档下 layout/.shell 的固定侧栏本身就会顶出视口，
   见 20261023 全功能实测报告第五节，页内先把"自己贡献的那一段"收住） */
@media (max-width: 480px) {
  .page-head {
    flex-direction: column;
    align-items: flex-start;
    row-gap: 10px;
  }
  .page-head .actions {
    width: 100%;
    justify-content: flex-start;
  }
}
@media (max-width: 900px) {
  .card-pad {
    overflow-x: auto;
  }
  .sched {
    min-width: 620px;
  }
  .page-head,
  .toolbar,
  .week-pager,
  .week-stats,
  .grid-tools,
  .roster-bar {
    flex-wrap: wrap;
    row-gap: 8px;
  }
  /* 页头右侧按钮组：全局规则 .page-head .actions{display:flex;gap:10px} 不换行，
     765px 视口下整组 530px 宽、比容器多出 17px ⇒ 顶穿 main 让页面横向滚动。
     这里只在本页作用域内允许它换行（全局样式不在我可改范围） */
  .page-head .actions {
    flex-wrap: wrap;
    justify-content: flex-end;
    row-gap: 6px;
  }
  /* 780px 下翻周条的 1fr auto 1fr 仍会把中列撑到溢出：改用 flex 居中并允许换行
     （上一周/下一周跟着一起排，不再钉在两端） */
  .week-pager {
    display: flex;
    justify-content: center;
    column-gap: 8px;
  }
  .week-center,
  .undo-group {
    flex-wrap: wrap;
    justify-content: center;
    row-gap: 8px;
  }
  /* 10-27 实测：780 档容器只有 447px，「上一周(109)+中列(318)+下一周(109)+两条 8px 间距」= 546 放不下
     ⇒ 下一周被挤到第二行，第一行只剩「上一周 + 中列」，中列右偏 53px。
     让中列独占第一行（flex-basis 100% + order -1），两个翻周按钮并排到下一行后各自都居中。 */
  .week-center {
    order: -1;
    flex: 1 1 100%;
  }
  .sched th,
  .sched td.slot {
    padding: 6px 4px;
    font-size: 11px;
  }
  .cblock {
    font-size: 11px;
  }
  .cblock .who {
    font-size: 10px;
  }
}

/* 节次降级提示条（施工项 #3）：淡黄底信息条，页面可用状态下的降级说明，非错误。
   放 scoped：类名本页独占，但不给全局样式表添条目是本文件既有惯例（4470 行后的
   全局块只放 popper 覆写这类"必须穿透 scoped"的东西） */
.periods-fallback {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0 16px 8px;
  padding: 8px 12px;
  border: 1px solid var(--warn-200, #f5e3b3);
  border-radius: 8px;
  background: var(--warn-50, #fdf8ec);
  color: var(--warn-700, #8a6116);
  font-size: 12.5px;
  line-height: 1.6;
}

/* 只读提示（2026-11-15）：排课页无写权限时按钮会消失、拖拽被拦，用中性信息色说明原因，
   不用红/黄警示色——「只读」是权限配置的常态结果，不是错误 */
.readonly-banner {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0 16px 8px;
  padding: 8px 12px;
  border: 1px solid #ccd8e8;
  border-radius: 8px;
  background: #f3f7fc;
  color: #3d5573;
  font-size: 12.5px;
  line-height: 1.6;
}

/* 自动排课「参与排课」的单双周（2026-11-30）：一个勾选 + 勾开后的两列，
   取代 2026-11-19 那个「逐节下拉」浮层——一门课每周 2 节要点两次下拉，太绕 */
.pick-item + .pick-item {
  margin-top: 6px;
}
.pick-line {
  display: flex;
  align-items: center;
  gap: 8px;
}
.parity-switch {
  margin-right: 0;
}
.parity-panel {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 14px;
  margin: 6px 0 2px 24px;
  padding: 8px 10px;
  border: 1px solid var(--line-2, #e5e7eb);
  border-radius: 8px;
  background: var(--bg-2, #f9fafb);
}
.parity-col {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: none;
}
.parity-note {
  flex: 1 1 100%;
  min-width: 0;
  font-size: 11.5px;
  line-height: 1.6;
  text-align: left;
}
.parity-warn {
  color: var(--danger-600, #dc2626);
}
</style>

<style>
/* 悬浮层与下拉面板被 teleport 到 body 上，scoped 选择器（[data-v-*]）够不到它们的根节点，
   故单独开这一块。只写这两条，类名带 sched- 前缀不会撞到其他页面 */
.sched-card-popper {
  max-width: 340px;
}
.sched-undo-popper {
  max-height: 320px;
  overflow-y: auto;
}
</style>
