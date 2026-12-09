/** 后端出参类型：字段名严格照 OpenAPI（/v3/api-docs）里的 schema，不自行改名 */

export interface PageResult<T> {
  list: T[];
  total: number;
  page: number;
  pageSize: number;
}

/** AdminUserVo */
export interface AdminUserVo {
  /** 19 位雪花主键：后端 10-26 起按字符串下发（`@JsonFormat(shape = STRING)`），按数字比较会打在不存在的行上 */
  userId: string;
  username: string;
  nickName: string;
  email: string;
  phone: string;
  status: string;
  deptId: string;
  deptName: string;
  schoolId: string;
  schoolName: string;
  /**
   * 学籍归属（`biz_user_ext`）。列表接口已下发（2026-11-20 实测），
   * 学生编辑弹窗的回显与筛选都靠它。
   * ★ 注意 `clazzName` 恒为 null —— 后端只带了 id，班级名没回填，
   *   要显示班级名请用详情接口（StudentProfile.className）或 clazz 候选映射。
   */
  clazzId?: string | null;
  clazzName?: string | null;
  /**
   * 行政班级名（`biz_user_ext.class_name`，后端 AdminUserMapper 里 `e.class_name as className`）。
   * 2026-12-02 起用于账号详情展示：这是**建档时的班级名快照**，班级被改名/软删后仍保留历史原名，
   * 所以展示优先级高于 `clazzName`（后者恒 null）。为空 ⇒ 该账号没挂班级（教师/管理员）。
   */
  className?: string | null;
  majorId?: string | null;
  /**
   * 专业名（`clazz.major_name`，后端 2026-12-09 起随列表下发）。
   * `majorId` 现网大量为空（导入只写了班级），而专业名一定有 ⇒ 展示专业用它。
   */
  majorName?: string | null;
  /** 年级（`clazz.grade_year`，如 2023），用于核对学号年级与班级年级是否一致 */
  gradeYear?: number | null;
  userNo: string;
  bizStatus: string;
  mustChangePwd: boolean;
  createTime: string;
  /** 最近登录时间（sys_user.login_date），从未登录为 null */
  loginDate?: string | null;
  /** 备注（sys_user.remark），未填为 null */
  remark?: string | null;
  roleKeys: string[];
  /** 角色 ID 是基线里的手工小整数（1 超管 / 100 平台管理员），后端显式登记为不发字符串，故保持数字 */
  roleIds: number[];
}

/** UserQueryBo */
export interface UserQuery {
  page?: number;
  pageSize?: number;
  keyword?: string;
  roleKey?: string;
  status?: string;
  deptId?: string;
}

/** UserSaveBo —— 注意：PUT /users 没有 path，userId 在 body 里 */
export interface UserSaveBo {
  userId?: string;
  username?: string;
  nickName?: string;
  email?: string;
  phone?: string;
  roleKeys?: string[];
  /**
   * 所属院系 / 学院（`sys_user.dept_id`）—— 教师与学生都写这一个字段。
   * `null` 会被后端 mapper 的 `deptId != 0` 判断落成「清空所属院系」，缺省 = 保持原值，
   * 所以师生编辑弹窗只在有值时下发，不提供「清空」入口。
   * 学生传了 `clazzId` 时，`school_id` / `major_id` 由班级覆盖推导；`dept_id` **不会**被覆盖
   * （后端 `fillDeptFromClazz` 只在 deptId 为空时兜底）⇒ 学院与班级的一致性由前端把关。
   */
  deptId?: string | null;
  userNo?: string;
  remark?: string;
  /**
   * 学生所属班级（`biz_user_ext.clazz_id`）—— 学生归属的唯一入口，
   * 后端以班级为准反推 school_id / major_id（clazz 表自带这两列）。
   * ★ 只有传了才写；传 null 等于「不修改」⇒ 清空班级这条动作本期不支持。
   */
  clazzId?: string;
}

/** BasicDataQueryBo */
export interface BasicDataQuery {
  page?: number;
  pageSize?: number;
  keyword?: string;
  parentId?: number;
}

/*
 * ⚠️ 基础数据五域的主键/外键一律 string（对齐后端 @JsonFormat(shape=STRING)，10-28 eb3400b 入库）。
 * 后端是 19 位雪花 id，写 number 会在 JSON.parse 阶段就被截断（Number.MAX_SAFE_INTEGER = 2^53-1），
 * 之后无论怎么修都救不回来——所以契约层面必须是 string，而不是「用时再 String()」。
 * 现役 10-26 运行包还没有这个注解（返回裸数字），页面层用 isSafeInteger 探测做旧包降级。
 */
export interface School {
  schoolId?: string;
  name?: string;
  code?: string;
  domain?: string;
  bindMode?: string;
  status?: string;
  remark?: string;
}

export interface Major {
  majorId?: string;
  deptId?: string;
  name?: string;
  majorCode?: string;
  sortNo?: number;
  status?: string;
  remark?: string;
}

export interface Clazz {
  clazzId?: string;
  schoolId?: string;
  deptId?: string;
  majorId?: string;
  majorName?: string;
  clazzName?: string;
  clazzCode?: string;
  gradeYear?: number;
  headStudentId?: number;
  studentCount?: number;
  status?: string;
  remark?: string;
}

export interface Term {
  termId?: string;
  schoolId?: string;
  name?: string;
  code?: string;
  startDate?: string;
  endDate?: string;
  isCurrent?: number;
  status?: string;
  remark?: string;
}

/** classroom 表（C-21 教室 4 件套，2026-10-15） */
export interface Classroom {
  classroomId?: string;
  schoolId?: string;
  name?: string;
  code?: string;
  /** physical 物理教室 / virtual 虚拟教室（线上直播间） */
  roomType?: string;
  capacity?: number;
  location?: string;
  device?: string;
  status?: string;
  remark?: string;
}

/** /api/v1/admin/dashboard/summary */
export interface DashboardSummary {
  totalCourses: number;
  teacherCount: number;
  activeStudents: number;
  pendingHomework: number;
  updatedAt: string;
}

/** 创建类接口返回的一次性临时口令 */
export interface UserCreateVo {
  userId: string;
  tempPassword: string;
}

/* ================= 课程审核（C-13 列表 / C-14 详情 / C-15 裁决） ================= */

/**
 * GET /api/v1/certifications —— 按**课程**聚合的一行（认证表是一个材料一行，后端做了聚合）。
 * 枚举口径来自后端 SQL：certStatus = rejected | approved | pending，aiDecision = manual | pass | none。
 */
export interface CertReviewItem {
  /** = min(cert_id)，裁决时用它反查 courseId */
  certId: number;
  courseId: number;
  courseName: string;
  teacherName?: string;
  submittedAt?: string;
  /** rejected | approved | pending */
  certStatus: string;
  /** manual | pass | none */
  aiDecision: string;
}

/** 认证材料（后端已把 cert_type 归一成 type：video | doc | table） */
export interface CertMaterial {
  materialId: number;
  /** video 说课视频 | doc 教学教案 | table 教学进度表 */
  type: string;
  title: string;
  desc?: string;
  /** pass | doubt | none */
  aiResult: string;
  /** 预览地址（后端取 playUrl || fileUrl，可能为空） */
  previewUrl?: string;
}

/**
 * GET /api/v1/courses/{courseId}/certifications
 * ★ 出参是 VO 对象本身，**不是分页壳**（契约点，勿套 .list）。
 */
export interface CertDetail {
  certId?: number;
  courseId: number;
  courseName?: string;
  teacherName?: string;
  /** rejected | approved | pending */
  certStatus: string;
  materials?: CertMaterial[];
  /** 各材料 aiComment 拼接而成 */
  aiSuggestion?: string;
}

/** PUT /api/v1/certifications/{certId}/review —— 按课程整体裁决 */
export interface CertReviewBo {
  /** approve 逐项通过并解锁备课 | reject 驳回 */
  action: 'approve' | 'reject';
  /** 驳回时**必填**，否则后端 500「驳回必须填写原因」 */
  rejectReason?: string;
}

export interface CertReviewResult {
  certId: number;
  status: string;
}

/* ================= 智能排课（C-16 周课表 / C-17 新建课次） ================= */

/**
 * 课程池用到的课程摘要。取自 `GET /api/v1/courses` 的 list 行（实测字段）。
 * ★ teacherId / teacherName 是课程自带的授课教师 —— 拖动排课时默认用它预选教师。
 * 编号 66：两个 id 转 string（后端 CourseVo 带 `@JsonFormat(STRING)`，实测响应体就是带引号字符串）。
 */
export interface CourseBrief {
  courseId: string;
  courseName: string;
  courseCode?: string;
  teacherId?: string;
  teacherName?: string;
  studentCount?: number;
  /** active | certifying | archived */
  status?: string;
  semester?: string;
}

/** GET /api/v1/schedules —— 一行 = 一个课次（后端按 class_time 排序，无按格聚合） */
export interface ScheduleCell {
  /**
   * 编号 66：五个 id 转 string —— 后端 ScheduleCellVo 对应字段全带 `@JsonFormat(STRING)`，
   * 实测响应体为带引号字符串；此处继续声明 number 会诱导后来的人写 `Number()`，
   * 19 位雪花 id 一旦过 `Number()` 就丢精度（课排到不存在的行上）。
   * `deleted`（软删标记 0/1）与 weekday/periodNo 不是 id，保持 number。
   */
  scheduleId: string;
  courseId: string;
  /** 所属学期（course.term_id）——待排池「已排」判定按学期口径用 */
  termId?: string;
  /** 软删标记（1=已放回待排）：仅 includeDeleted 查询返回的行带值 */
  deleted?: number;
  courseName?: string;
  courseCode?: string;
  /** 上课班级（后端取 schedule.target_class，是冗余字符串，非 join 班级表；合班课只有首个班） */
  clazzName?: string;
  /**
   * 开课登记的**全部**班级（2026-12-01 合班支持）。
   * 合班选修一节面向 3~5 个班，`target_class` 只能记首个班，其余班在按班看课表时会「漏课」。
   * 后端从 `course_offering.target_classes` 解析后下发；老包没有该字段时前端回退 `clazzName`。
   */
  clazzNames?: string[];
  teacherId?: string;
  teacherName?: string;
  classroomId?: string;
  /** 后端取 classroom.name */
  roomName?: string;
  /** 1 周一 ~ 7 周日 */
  weekday?: number;
  /** 节次序号，= class_period.seq（1 起） */
  periodNo?: number;
  /**
   * 冲突文案。⚠️ 实测后端 selectScheduleList **未 select 该列** ⇒ 恒为空；
   * 保留字段仅为对齐 VO 契约，页面按空值渲染（不显示冲突样式）。
   */
  conflict?: string;
  /**
   * 发布状态（C-24 起）：draft=未发布（学生/教师端不可见，卡片带「未发布」标识）、
   * published=已发布、normal=历史存量（与 published 同义）。
   */
  status?: string;
  /** 课次调整状态（批次6）：normal=正常（缺省）、canceled=本次停课、makeup=补课 */
  lessonStatus?: string;
  /** 代课教师 id（后端 STRING 序列化；未代课为空） */
  substituteTeacherId?: string;
  /** 代课教师姓名 */
  substituteTeacherName?: string;
  /** 调整原因（停课/补课/代课说明） */
  adjustReason?: string;
  /**
   * 教学周次（schedule.week_ref，1 起；2026-11-17 起下发）。
   * 待排池判「已兑现签」的差集必须带周维度——同一门课每周复用同一「星期+节次」，
   * 只按星期+节次判会把「放回了第 5 周那一节」误判成已兑现，签不显示。
   */
  weekNo?: number;
  /** 上课时间（schedule.class_time）；2026-11-17 拖动「全部跟着动」按位移换算兄弟日期用 */
  classTime?: string;
  /** 后端取 schedule.remark */
  note?: string;
}

/** 周课表查询入参。★ startDate / endDate **必填**，缺则 code=422 */
export interface ScheduleQuery {
  startDate: string;
  endDate: string;
  termId?: string | number;
  /** 院系过滤（course.school_id），空 = 全部 */
  schoolId?: string | number;
  courseId?: string | number;
  teacherId?: string | number;
  classroomId?: string | number;
  page?: number;
  pageSize?: number;
  /** true = 连同软删（放回待排）的课次一并返回：待排池据此判定「课程已回池」 */
  includeDeleted?: boolean;
}

/** POST /api/v1/schedules 入参（★ 无 remark 字段，备注后端不接收） */
export interface ScheduleCreateBo {
  /**
   * 编号 66：id 一律 string。页面从读接口拿到的就是字符串（后端 Vo 带 `@JsonFormat(STRING)`），
   * 再 `Number()` 回写就会在 19 位雪花 id 上丢精度、把课排到不存在的行上。
   */
  courseId: string;
  teacherId: string;
  classroomId?: string;
  /** yyyy-MM-dd HH:mm:ss */
  classTime: string;
  durationMin: number;
  /** 教学周 */
  /** 教学周号。★ 不由管理端提交：后端按 `offering_id → term.start_date` 推算为唯一真值源（周数区间取 R-2 教学周配置，不写死 16）。此字段仅为兼容旧入参保留，前端表单不要填它。 */
  weekRef?: number;
  /** 1-7 */
  weekday: number;
  /** 节次序号（= class_period.seq） */
  periodNo: number;
  /** 上课班级（schedule.target_class）：可不传 */
  targetClass?: string;
}

/** POST 出参：命中冲突时**不落库**，返回 conflict=true + conflictMsg */
export interface ScheduleCreateResult {
  scheduleId?: string | null;
  conflict: boolean;
  conflictMsg?: string | null;
}

/**
 * PUT /api/v1/schedules/{scheduleId} 入参（C-19 移动课次 · 表内拖动换到**空白格**）。
 * ★ 不传 courseId / teacherId —— 移动不改变所属课程与授课教师（教师由后端从原记录继承）；
 *   `classroomId` 不传则沿用原教室。
 */
export interface ScheduleUpdateBo {
  /** yyyy-MM-dd HH:mm:ss */
  classTime: string;
  durationMin: number;
  /** 1-7 */
  weekday: number;
  /** 节次序号（= class_period.seq） */
  periodNo: number;
  /** 编号 66：id 走字符串，理由同 `ScheduleCreateBo` */
  classroomId?: string;
  remark?: string;
  /** 上课班级（schedule.target_class）：null/缺省=不改，空串=清空 */
  targetClass?: string;
  /** 授课教师：null/缺省=沿用原教师 */
  teacherId?: string;
}

/**
 * PUT /api/v1/schedules/swap 入参（C-20 互换课次 · 表内拖动落到**已占用格**）。
 * ★ 只对调两节课的「时间坐标」（class_time / duration_min / weekday / period_no），
 *   课程 / 教师 / 教室**跟着课次本身走**、不随格子移动。
 */
export interface ScheduleSwapBo {
  /**
   * 编号 66：转 string。两枚值直接取自 `ScheduleCell.scheduleId`（Vo 已带 `@JsonFormat(STRING)`），
   * 保持 number 会逼页面写 `Number()` 回宽，19 位雪花 id 丢精度后互换到不存在的课次。
   */
  /** 被拖动的课次（源） */
  fromScheduleId: string;
  /** 被落在其上的课次（目标，格子里原有的那节） */
  toScheduleId: string;
}

/* ================= 全校学情（#13 GET /api/v1/admin/analytics/school） ================= */

/** 顶部统计卡聚合数 */
export interface AnalyticsSummary {
  avgScore: number;
  passRate: number;
  /** 较上期的变化量（带符号；平均分） */
  avgScoreDelta: number;
  passRateDelta: number;
  liveClassCount: number;
  alertCount: number;
  /** 预警学生去重人数（口径 distinct student_id where status='open'）；alertCount 是条数，两者可以不等 */
  alertStudents?: number;
  /** 预警数变化（负数 = 比上期减少） */
  alertDelta: number;
  courseCount: number;
  teacherCount: number;
  studentCount: number;
}

/** 课程分类统计行 */
export interface AnalyticsCategory {
  category: string;
  courseCount: number;
  studentCount: number;
  avgScore: number;
  passRate: number;
}

/** 成绩分布区间桶 */
export interface AnalyticsBucket {
  range: string;
  count: number;
}

/** 院系及格率行（按任课教师所属院系聚合） */
export interface AnalyticsDeptPass {
  deptId: number;
  deptName: string;
  /** 该口径下已批改成绩份数 */
  scoreCount: number;
  /** 0-100 */
  passRate: number;
}

/** 院系下拉选项（有任课教师的部门，供筛选条渲染） */
export interface AnalyticsDeptOption {
  deptId: number;
  deptName: string;
  courseCount: number;
}

/** 成绩趋势点（近 8 周） */
export interface AnalyticsTrendPoint {
  week: string;
  avgScore: number;
}

/** 教师教学排行行（按批改份数降序） */
export interface AnalyticsTeacherRank {
  teacherId: number;
  teacher: string;
  dept?: string | null;
  courseCount: number;
  scoreCount: number;
  avgScore: number;
  passRate: number;
}

/** 课程及格率排行行（倒数 TOP：薄弱课先冒头） */
export interface AnalyticsCourseRank {
  courseId: number;
  course: string;
  dept?: string | null;
  scoreCount: number;
  avgScore: number;
  passRate: number;
}

/** 学期环比（当前学期 vs 上一学期；任一段无数据为 null，前端显示「无对比」） */
export interface AnalyticsTermCompare {
  prevSemester: string;
  curAvg?: number | null;
  curPass?: number | null;
  prevAvg?: number | null;
  prevPass?: number | null;
  /** 两学期各自的去重学生数（不是行数）；10-26 后端新增，数值是否有意义取决于成绩提交覆盖面 */
  curCount?: number | null;
  prevCount?: number | null;
}

/** 备课与实验进度明细（教师 × 课程，前端按院系/课程聚合） */
export interface AnalyticsPrepDetail {
  teacher: string;
  course: string;
  dept: string;
  prepDone: number;
  prepTotal: number;
  expDone: number;
  expTotal: number;
}

/** 当前上课课堂（实时） */
export interface AnalyticsLiveClass {
  course: string;
  teacher: string;
  room: string;
  slot: string;
  /** 如 "28/32" */
  online: string;
}

/** 预警名单行 */
export interface AnalyticsAlert {
  alertId?: number;
  student: string;
  course: string;
  dept: string;
  type: string;
  score: number;
  level: string;
  /** open 待处理 / closed 已处理（旧包无此字段时按 open 处理） */
  status?: string;
  /** 已处理时间，yyyy-MM-dd HH:mm */
  handledAt?: string | null;
  /** 处理备注（标记已处理时填写，可空；旧包无此字段） */
  handleNote?: string | null;
}

/** 全校学情聚合 VO */
export interface SchoolAnalyticsVo {
  summary: AnalyticsSummary;
  categories: AnalyticsCategory[];
  distribution: AnalyticsBucket[];
  /** 院系及格率对比（后端旧包无此字段，置空展示） */
  deptPassRates?: AnalyticsDeptPass[];
  /** 院系下拉选项（有任课教师的部门；后端旧包无此字段） */
  deptOptions?: AnalyticsDeptOption[];
  /** 教师教学排行（后端旧包无此字段，置空展示） */
  teacherRankings?: AnalyticsTeacherRank[];
  /** 课程及格率倒数 TOP（后端旧包无此字段，置空展示） */
  courseRankings?: AnalyticsCourseRank[];
  /** 学期环比（选中学期才有；后端旧包无此字段） */
  termCompare?: AnalyticsTermCompare | null;
  trend: AnalyticsTrendPoint[];
  /** 0-100 */
  experimentRate: number;
  prepDetails: AnalyticsPrepDetail[];
  liveClasses: AnalyticsLiveClass[];
  alerts: AnalyticsAlert[];
}

/** 报表导出（GET /api/v1/admin/export/report）返回 */
export interface ReportFileVo {
  fileUrl: string;
  fileName: string;
}

/** 权限点树节点（B-7 GET /api/v1/admin/permissions） */
export interface PermissionNodeVo {
  menuId: number;
  menuName: string;
  perms: string;
  /** M 目录 / C 菜单 / F 按钮 */
  menuType: 'M' | 'C' | 'F';
  parentId: number;
  path: string;
  icon: string;
  orderNum: number;
  children: PermissionNodeVo[];
}

/** 角色管理行（R-1 GET /api/v1/admin/roles） */
export interface AdminRoleVo {
  roleId: number;
  roleName: string;
  roleKey: string;
  status: string;
  remark: string;
  createTime: string;
  /** 成员数（关联该角色的未删账号数） */
  memberCount: number;
  /** 已授权菜单数（sys_role_menu 行数） */
  menuCount: number;
  /** 内置超级管理员（role_id=1）：禁用配置权限 */
  builtIn: boolean;
}

/** 账号批量导入结果（B-8 POST /api/v1/admin/users/import 出参） */
export interface ImportResultVo {
  created: number;
  updated: number;
  skipped: number;
  failed: number;
  errors: string[];
}

/** 账号足迹 · 登录记录项（F-1，sys_logininfor 行） */
export interface FootprintLoginItem {
  infoId: number;
  ipaddr: string;
  browser: string;
  os: string;
  /** 0 成功 / 1 失败 */
  status: string;
  msg: string;
  loginTime: string;
}

/** 账号足迹 · 操作记录项（F-1，sys_oper_log 行） */
export interface FootprintOperItem {
  operId: number;
  /** 模块标题（如「账号管理」） */
  title: string;
  /** 业务类型：0 其它 1 新增 2 修改 3 删除 4 授权 5 导出 6 导入 7 强退 8 生成 9 清空 */
  businessType: number;
  requestMethod: string;
  operIp: string;
  /** 0 正常 / 1 异常 */
  status: string;
  errorMsg: string | null;
  operTime: string;
}

/** 账号足迹（F-1 GET /api/v1/admin/users/{userId}/footprint 出参） */
export interface FootprintVo {
  userName: string;
  loginTotal: number;
  weekOperCount: number;
  logins: FootprintLoginItem[];
  opers: FootprintOperItem[];
}

/* ================= 基础课程层（T-01，2026-11-06） ================= */

/**
 * 开课记录行（AdminOfferingVo —— T-01 契约底座，T-02 在此扩翻页/编辑/归档/重置加课码，
 * ★ 字段命名不得再改）。
 * targetClasses 是班级名【字符串数组】如 ["计科2026-1班"]（业主定案禁对象格式，
 * 与教师端 replace(replace(...)) 的解析口径一致）。
 */
export interface AdminOfferingVo {
  offeringId: string;
  termId: string;
  /** 学期编码（T-00b 统一后如 26-27-1） */
  termCode: string;
  teacherId: string;
  teacherName?: string | null;
  /** 班级编码组合（clazz_code 按 clazz_id 升序 | 拼接；无班级为空串） */
  classKey: string;
  /** 班级名字符串数组；无班级为空数组 */
  targetClasses: string[];
  /** 加课码（学生输入加入本开课） */
  joinCode: string;
  studentCount: number;
  /** 该开课名下未删除课次数（走 schedule.offering_id） */
  scheduleCount: number;
  /** 教学周数（T-00a 迁移行可能为 null = 还没设过） */
  weekCount?: number | null;
  /** 起始周（第几周开始上课；null = 未设过，缺省 1） */
  weekFrom?: number | null;
  /** 一周几节（课次/周，批次7 排课配置；缺省 1） */
  lessonsPerWeek?: number | null;
  /** 一共多少课时（节次口径；null = 按周数×每周节次自然铺满） */
  totalLessons?: number | null;
  /**
   * 逐节单双周（2026-11-19）：逗号分隔的 all/odd/even，第 i 项 = 每周第 i 节。
   * 例："all,odd" = 每周 2 节，第 1 节每周、第 2 节只有单周。null/空 = 全部每周。
   */
  weekPatterns?: string | null;
  /** 排课节奏是否已配置（0=未配置，不可参与自动排课；1=已配置） */
  scheduleConfigured?: number | null;
  /** active 进行中 / archived 已归档 */
  status: string;
  createTime: string;
}

/** 课程详情出参（GET /api/v1/admin/courses/{courseId}；列表行 + 简介 + 内嵌开课记录） */
export interface AdminCourseDetailVo {
  courseId: string;
  courseNo: string;
  courseName: string;
  major?: string | null;
  credit?: number | null;
  hours?: number | null;
  courseType?: string | null;
  description?: string | null;
  /** active 启用 / disabled 已停用 */
  status: string;
  scheduleCount: number;
  offeringCount: number;
  /** 未配置排课节奏的开课数（>0 ⇒ 自动排课跳过该课对应开课，2026-11-13） */
  offeringUnconfigured?: number;
  /** 课程总人数：status='enrolled' 且未删除的选课学生数（按 student_id 去重，后端算） */
  studentCount?: number;
  /** 配置不完整的开课数：缺教师/缺节奏/（非选修缺班级）任一即计（2026-11-16，选完才能进已配置） */
  offeringIncomplete?: number;
  certPassed?: boolean;
  schoolId: string;
  createTime?: string;
  updateTime?: string;
  offerings: AdminOfferingVo[];
}

/** 建课第二步入参（POST /api/v1/admin/courses/{courseId}/offerings）。
 * termCode/classKey/target_classes 由后端派生（termId 反查 term.code；clazzIds 派生
 * class_key = clazz_code 按 clazz_id 升序 | 拼接、target_classes = 同序班级名字符串数组），
 * ★ 前端不传这三个字段，传了也被忽略。 */
export interface OfferingCreateBo {
  /** 学期（下拉选 GET /admin/terms；后端反查 code） */
  termId: string;
  /** 授课教师（教师下拉 GET /admin/users?roleKey=teacher） */
  teacherId: string;
  /** 班级多选（GET /admin/classes）；空 = 不绑班级。含停用/跨校班级 ⇒ 422 拒绝 */
  clazzIds?: string[];
  /** 加课码（可空；不传自动生成 JM + 6 位）；手填须过正则 + 全局唯一 */
  joinCode?: string;
  /** 教学周数（默认 18，1~30，校验在后端） */
  weekCount?: number;
  /** 本学期教学大纲（可空） */
  outline?: string;
  /** 是否公开课（默认 0） */
  isPublic?: number;
  /** 开课级 AI 日配额（可空；空则用全局 sys_config） */
  aiQuota?: number;
}
