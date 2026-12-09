import axios, { type AxiosRequestConfig } from 'axios';
import { ElMessage } from 'element-plus';

/**
 * 后端存在**两套响应壳**（实测确证，不是猜的）：
 *   ① 若依原生（/login、/getInfo、/captchaImage 等）：{ code: 200, msg, ... 其余字段平铺 }
 *   ② 项目模块（/api/v1/admin/**）：{ code: 0, message, data }
 * 两套的 HTTP 状态码**都是 200**，成功与否只能看 body 里的 code ⇒ 这里统一判。
 */
const SUCCESS_CODES = new Set([0, 200]);

/**
 * 登录态存 **sessionStorage（per-tab）**，不是 localStorage（per-origin）。
 * ★ 原因：localStorage 同一浏览器所有标签页共享同一份 token，开第二个标签登录另一个账号
 *   会把前一个标签的登录态覆盖掉 —— 现象就是「两个标签的个人信息都是最后登录那个人」。
 *   sessionStorage 刷新不丢、关标签即登出、多标签各自独立。
 * 注意：列设置/视图/排课撤销栈等 UI 偏好仍走 localStorage（跨标签共享是期望行为），别一起改。
 */
export const TOKEN_KEY = 'zk_admin_token';

export interface ApiEnvelope<T = unknown> {
  code?: number;
  msg?: string;
  message?: string;
  data?: T;
  [key: string]: unknown;
}

/**
 * 请求配置：在 axios 配置上加 `silent`。
 * silent = true ⇒ 业务失败/网络失败都**只 throw 不弹 toast**，提示交给调用方（典型用法：能力探测
 * 与「有兜底方案」的可降级请求——页面自己能降级时，弹一条英文技术报错只会污染界面）。
 * ★ 401 不受 silent 影响：登录失效必须提示并跳登录，静默会把用户留在坏状态。
 */
export type ApiRequestConfig = AxiosRequestConfig & { silent?: boolean };

const http = axios.create({ baseURL: '/', timeout: 30000 });

http.interceptors.request.use(config => {
  const token = sessionStorage.getItem(TOKEN_KEY);
  if (token) config.headers.set('Authorization', `Bearer ${token}`);
  return config;
});

function gotoLogin() {
  sessionStorage.removeItem(TOKEN_KEY);
  // 登录页跟随部署 base（子路径 /admin/ 下为 /admin/login），不能写死根路径 /login（那是后端 POST 接口）
  const loginPath = import.meta.env.BASE_URL + 'login';
  if (!location.pathname.startsWith(loginPath)) {
    location.href = loginPath;
  }
}

/** 拿原始响应体（需要读平铺字段，比如 /login 的 token 时用它） */
export async function rawRequest<T = unknown>(config: ApiRequestConfig): Promise<ApiEnvelope<T>> {
  const { silent = false, ...axiosConfig } = config;
  try {
    const res = await http.request<ApiEnvelope<T>>(axiosConfig);
    return res.data ?? {};
  } catch (error) {
    const status = (error as { response?: { status?: number; data?: { msg?: string } } })?.response?.status;
    if (status === 401) {
      // 401 不静默：这不是「可降级」场景，静默会把用户留在没登录的坏状态里。
      // ZH-0027：被「后登录踢前登录」顶掉时后端会给一句明确提示（账号已在其他设备登录），
      // 这种情况要原样展示，否则用户只看到「登录已失效」根本不知道发生了什么。
      const serverMsg = (error as { response?: { data?: { msg?: string } } })?.response?.data?.msg;
      const kicked = typeof serverMsg === 'string' && serverMsg.includes('其他设备');
      ElMessage.error(kicked ? serverMsg : '登录已失效，请重新登录');
      gotoLogin();
    } else if (!silent) {
      ElMessage.error((error as Error)?.message ?? '网络异常');
    }
    throw error;
  }
}

/** 统一解包：成功返回 data；业务失败抛错并提示（silent=true 时只抛错不提示） */
export async function request<T = unknown>(config: ApiRequestConfig): Promise<T> {
  const silent = config.silent === true;
  const body = await rawRequest<T>(config);
  const code = body.code;
  if (code === undefined || SUCCESS_CODES.has(code)) {
    return body.data as T;
  }
  const message = String(body.message ?? body.msg ?? '请求失败');
  if (code === 401) {
    ElMessage.error(message || '登录已失效，请重新登录');
    gotoLogin();
  } else if (!silent) {
    ElMessage.error(message);
  }
  throw new Error(message);
}

/**
 * 二进制下载（Excel 导出/模板）：后端直接回文件流（无 JSON 壳），
 * 所以这里不能走 request 的解包逻辑，直接拿 Blob。
 * 注意：若后端报业务错（如 403），HTTP 层是 200 + JSON 壳 —— 此时返回的 Blob
 * 是 JSON 文本，靠 type 判别后抛错。
 */
export async function requestBlob(config: AxiosRequestConfig): Promise<Blob> {
  let res: Awaited<ReturnType<typeof http.request<Blob>>>;
  try {
    res = await http.request<Blob>({ ...config, responseType: 'blob' });
  } catch (error) {
    const status = (error as { response?: { status?: number } })?.response?.status;
    if (status === 401) {
      ElMessage.error('登录已失效，请重新登录');
      gotoLogin();
    } else {
      ElMessage.error((error as Error)?.message ?? '下载失败');
    }
    throw error;
  }
  const blob = res.data;
  if (blob instanceof Blob && blob.type.includes('application/json')) {
    // 业务错误被包成了 JSON：解析并提示
    const text = await blob.text();
    try {
      const body = JSON.parse(text) as { code?: number; message?: string; msg?: string };
      const message = String(body.message ?? body.msg ?? '下载失败');
      ElMessage.error(message);
      throw new Error(message);
    } catch (e) {
      if (e instanceof SyntaxError) throw new Error('下载失败');
      throw e;
    }
  }
  return blob;
}

export default http;
