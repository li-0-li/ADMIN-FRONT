import type { DeptNodeVo } from './users';

/**
 * 院系候选的统一口径（2026-12-09 抽取公用，缺陷 ZH-0018）
 * ============================================================================
 * 为什么要有这个文件：同一套「院系下拉候选」逻辑原本在账号管理页写了一份、基础数据页又各写一份，
 * 结果是账号页 12-09 剔掉了学校根与教研室，基础数据页没剔 —— 建班时「所属院系」下拉里能直接选到
 * 「贵州大学」（学校根 200），选中即 `clazz.dept_id=200`，班级挂到学校根而不是学院，
 * 后续按院系统计/筛选全部落错桶（现网 `clazz` 25「测试班级2309」就是这么建出来的）。
 * 口径抽到这里后两页共用，以后只改一处，不会再劈叉。
 *
 * 口径三条：
 *   ① 候选只在「学校根的子树」内 —— 后端按 schoolId 过滤做不了（school 表无 dept_id、
 *      sys_dept 无 school_id），可落地的只有按 ancestors 截子树；
 *   ② 剔除学校根自身 —— 「贵州大学」不是院系，选它等于不筛；
 *   ③ 剔除教研室 —— 现网 226/227/228 挂在学院下面，选「计算机软件教研室」是拿零散名单当院系。
 */

/** 演示/现网学校根部门 id（200=贵州大学）。后端日后换成别的根时改这里即可。 */
export const DEFAULT_DEPT_ID = '200';

/**
 * 取某节点所在学校的根 id。
 * 根不写死：拿 selfId 在平铺返回里查它自己的 ancestors —— "0" 即本身是根，
 * "0,200" 这类取第一个非 0 节点，日后 200 挂到更上层时这里不用改。
 */
export function schoolRootId(list: DeptNodeVo[], selfId: string): string {
  const self = list.find(d => String(d.deptId) === selfId);
  const chain = (self?.ancestors ?? '')
    .split(',')
    .map(s => s.trim())
    .filter(s => s && s !== '0');
  return chain.length ? chain[0] : selfId;
}

/**
 * 院系候选（学院级节点）。
 * 返回空数组表示这棵树还没建学院 —— 调用方自行决定是提示还是降级，别在这里静默塞学校根回去。
 */
export function pickCollegeDepts(list: DeptNodeVo[], selfId = DEFAULT_DEPT_ID): DeptNodeVo[] {
  const root = schoolRootId(list, selfId);
  const inSchool = list.filter(
    d => String(d.deptId) === root || (d.ancestors ?? '').split(',').map(s => s.trim()).includes(root)
  );
  const isTeachingOffice = (name?: string) => /教研室|教研组/.test(name || '');
  const colleges = inSchool.filter(d => String(d.deptId) !== root && !isTeachingOffice(d.deptName));
  // 兜底：过滤后为空说明这棵树还没有学院节点，退回子树全集，避免下拉直接空掉
  return colleges.length ? colleges : inSchool;
}

/** 判断某个 deptId 是否就是学校根 —— 后端/前端保存前用它拦住「班级挂学校根」 */
export function isSchoolRootDept(list: DeptNodeVo[], deptId: unknown): boolean {
  if (deptId === undefined || deptId === null || String(deptId) === '') return false;
  return String(deptId) === schoolRootId(list, DEFAULT_DEPT_ID) || String(deptId) === DEFAULT_DEPT_ID;
}
