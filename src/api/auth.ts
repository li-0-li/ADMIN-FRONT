import { rawRequest, request, TOKEN_KEY, type ApiEnvelope } from '@/api/request';

export interface LoginPayload {
  username: string;
  password: string;
  code?: string;
  uuid?: string;
}

export interface CaptchaInfo {
  captchaEnabled?: boolean;
  uuid?: string;
  img?: string;
}

export interface UserInfoPayload {
  user?: Record<string, unknown>;
  roles?: string[];
  permissions?: string[];
}

/** 图形验证码。实测 captchaEnabled=false，此时后端不校验 code/uuid */
export function apiCaptcha(type: 'math' | 'char' = 'math') {
  return rawRequest<CaptchaInfo>({ url: '/captchaImage', method: 'get', params: { type } });
}

/** 登录：若依原生口径，token 平铺在响应体顶层（不在 data 里） */
export function apiLogin(data: LoginPayload) {
  return rawRequest<never>({ url: '/login', method: 'post', data });
}

/** 取用户信息：roles / permissions / user 也在顶层平铺 */
export function apiGetInfo() {
  return rawRequest<UserInfoPayload>({ url: '/getInfo', method: 'get' });
}

/**
 * 修改当前登录用户自己的密码：若依原生端点 /system/user/profile/updatePwd。
 * 后端校验 oldPassword 正确、新旧不同；成功返回 { code: 200 }（无 data）。
 */
export function apiUpdatePwd(oldPassword: string, newPassword: string) {
  return request<never>({ url: '/system/user/profile/updatePwd', method: 'put', data: { oldPassword, newPassword } });
}

/** 本人档案（若依原生 `GET /system/user/profile`，`data` 是完整 SysUser，角色/岗位在顶层） */
export interface MyProfile {
  userId?: number;
  userName?: string;
  nickName?: string;
  email?: string | null;
  phonenumber?: string | null;
  sex?: string | null;
  avatar?: string | null;
  status?: string;
  remark?: string | null;
  createTime?: string;
  loginDate?: string;
  loginIp?: string;
  pwdUpdateDate?: string;
  dept?: { deptId?: number; deptName?: string } | null;
  roles?: { roleId?: number; roleName?: string; roleKey?: string }[];
}

/**
 * 读本人档案。**必须用 rawRequest**：`roleGroup` / `postGroup` 与 `data` 平级，
 * 走 `request` 会被解包掉两层只剩 user。
 */
export function apiMyProfile() {
  return rawRequest<MyProfile>({ url: '/system/user/profile', method: 'get' });
}

/**
 * 改本人资料。后端（SysProfileController#updateProfile）**只取这 4 个字段**：
 * nickName / email / phonenumber / sex；多传的字段会被静默丢弃，所以这里也只送这 4 个。
 * 手机号、邮箱后端会做唯一性校验，重复会返回 `code=500` + 具体文案。
 */
export function apiUpdateMyProfile(data: {
  nickName: string;
  email: string;
  phonenumber: string;
  sex: string;
}) {
  return rawRequest<never>({ url: '/system/user/profile', method: 'put', data });
}

/**
 * 上传头像：后端字段名是 **avatarfile**（不是 avatar），成功后在响应**顶层**回 `imgUrl`
 * （形如 `/profile/avatar/2026/12/07/xxx.png`，由若依资源映射 `/profile/**` 提供，
 *  前端 vite 与 p04 网关都已把 `/profile` 转发到后端）。
 */
export function apiUploadAvatar(file: File) {
  const form = new FormData();
  form.append('avatarfile', file);
  return rawRequest<never>({ url: '/system/user/profile/avatar', method: 'post', data: form });
}

/**
 * 登出：api-docs 里**没有 /logout 路径**（后端未提供），所以只做本地登出。
 * 若后端后续补齐，这里换成真实调用即可。
 */
export function apiLogout(): ApiEnvelope {
  sessionStorage.removeItem(TOKEN_KEY);
  return { code: 200, msg: '本地登出' };
}

/** 一台登录设备（一个在线会话）。后端只下发当前登录人自己的会话。 */
export interface LoginSession {
  tokenId: string;
  browser?: string | null;
  os?: string | null;
  ipaddr?: string | null;
  loginLocation?: string | null;
  /** 毫秒时间戳 */
  loginTime?: number | null;
  /** 是不是当前这台设备（当前设备不允许从本页下线） */
  current?: boolean;
}

/** 我的登录设备（/api/v1/admin/self/sessions，管理端新增口） */
export function apiMySessions() {
  return request<LoginSession[]>({ url: '/api/v1/admin/self/sessions', method: 'get' });
}

/** 下线我的某台设备。后端强校验会话归属，越权回 403。 */
export function apiLogoutSession(tokenId: string) {
  return request<never>({ url: `/api/v1/admin/self/sessions/${encodeURIComponent(tokenId)}`, method: 'delete' });
}
