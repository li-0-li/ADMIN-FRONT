import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import { apiGetInfo, apiLogin, apiLogout, type LoginPayload } from '@/api/auth';
import { TOKEN_KEY } from '@/api/request';

const NICK_KEY = 'zk_admin_nick';
const AVATAR_KEY = 'zk_admin_avatar';

export const useUserStore = defineStore('user', () => {
  const token = ref<string>(sessionStorage.getItem(TOKEN_KEY) ?? '');
  const username = ref<string>('');
  const nickName = ref<string>(sessionStorage.getItem(NICK_KEY) ?? '');
  const roles = ref<string[]>([]);
  const permissions = ref<string[]>([]);
  /**
   * 编号 67：`/getInfo` 下发的 `user.deptId` 在此保留（原值可能是裸数字或字符串，统一转 string；
   * 后端没给就是 null，由调用方决定兜底）。此前 store 不保留该字段，页面「学校根」只能取常量 `'200'`。
   */
  const deptId = ref<string | null>(null);
  /**
   * 头像相对路径（如 `/profile/avatar/2026/12/07/x.png`）。`/getInfo` 已下发该字段，
   * 以前 store 不接，导致「上传头像成功但满站看不到自己的头像」——头像只能靠首字母兜底。
   */
  const avatar = ref<string>(String(sessionStorage.getItem(AVATAR_KEY) ?? ''));

  const isLogin = computed(() => token.value.length > 0);

  /** 按权限标识判断（若依口径：超管硬编码 *:*:*） */
  function hasPermi(perm: string) {
    if (!perm) return true;
    return permissions.value.includes('*:*:*') || permissions.value.includes(perm);
  }

  function setToken(value: string) {
    token.value = value;
    if (value) sessionStorage.setItem(TOKEN_KEY, value);
    else sessionStorage.removeItem(TOKEN_KEY);
  }

  /** 头像变化后同步到 sessionStorage：刷新页面时顶部栏先拿到旧值再被 /getInfo 覆盖，不闪空 */
  function setAvatar(value: string) {
    avatar.value = value;
    if (value) sessionStorage.setItem(AVATAR_KEY, value);
    else sessionStorage.removeItem(AVATAR_KEY);
  }

  async function fetchUserInfo() {
    const res = await apiGetInfo();
    if (res.code !== 200) {
      throw new Error(String(res.msg ?? '获取用户信息失败'));
    }
    roles.value = (res.roles as string[] | undefined) ?? [];
    permissions.value = (res.permissions as string[] | undefined) ?? [];
    const user = (res.user ?? {}) as Record<string, unknown>;
    username.value = String(user.userName ?? '');
    nickName.value = String(user.nickName ?? username.value);
    const rawDeptId = user.deptId;
    deptId.value = rawDeptId === undefined || rawDeptId === null ? null : String(rawDeptId);
    setAvatar(String(user.avatar ?? ''));
    if (nickName.value) sessionStorage.setItem(NICK_KEY, nickName.value);
  }

  async function login(payload: LoginPayload) {
    const res = await apiLogin(payload);
    if (res.code !== 200 || !res.token) {
      throw new Error(String(res.msg ?? '登录失败'));
    }
    setToken(String(res.token));
    await fetchUserInfo();
  }

  function logout() {
    apiLogout();
    setToken('');
    username.value = '';
    nickName.value = '';
    roles.value = [];
    permissions.value = [];
    deptId.value = null;
    setAvatar('');
  }

  return {
    token,
    username,
    nickName,
    avatar,
    roles,
    permissions,
    deptId,
    isLogin,
    hasPermi,
    setToken,
    setAvatar,
    fetchUserInfo,
    login,
    logout
  };
});
