<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue';
import { ElMessage } from 'element-plus';
import ZkIcon from '@/components/ZkIcon.vue';
import {
  assignRolePermissions,
  fetchPermissionTree,
  fetchRoleMenuIds,
  listRoles
} from '@/api/admin/roles';
import type { AdminRoleVo, PermissionNodeVo } from '@/types/admin';
import { useUserStore } from '@/store/user';

/** 与 AdminRoleController 的 @ss.hasPermi('admin:roles:perms') 对应；超管恒 true */
const userStore = useUserStore();
const canAssignPerms = computed(() => userStore.hasPermi('admin:roles:perms'));

/* ---------------- 列表 ---------------- */
const loading = ref(false);
const rows = ref<AdminRoleVo[]>([]);

async function fetchList() {
  loading.value = true;
  try {
    rows.value = (await listRoles()) ?? [];
  } finally {
    loading.value = false;
  }
}

function statusLabel(s: string) {
  return s === '0' ? '正常' : '停用';
}
function statusBadge(s: string) {
  return s === '0' ? 'badge-success' : 'badge-neutral';
}

/* ---------------- 权限配置弹窗 ---------------- */
const permVisible = ref(false);
const permLoading = ref(false);
const permSaving = ref(false);
const currentRole = ref<AdminRoleVo | null>(null);
const treeData = ref<PermissionNodeVo[]>([]);
const treeRef = ref();
/** 勾选期间开 strictly，回显已授权集合不做父子级联；nextTick 后关掉恢复级联交互 */
const checkStrictly = ref(false);
/** 被「端过滤」隐藏、但原本已授权的菜单 id（ZH-0026）：保存时要原样并回去 */
const hiddenMenuIds = ref<number[]>([]);

/**
 * 权限树的「端」过滤（ZH-0026，2026-12-09）。
 *
 * <p>原来弹窗把 sys_menu 全树直接铺开：给「学生」角色配权限时，423 个 checkbox 里混着
 * `system:user:delete` 这类管理端权限，勾上就真生效 ⇒ 能配出越权角色。
 *
 * <p>口径（2026-12-09 确认「按角色类型过滤」）：role_key 含 student 只渲染学生端的顶层子树、
 * 含 teacher 只渲染教师端；admin / common 不限，仍旧全树。
 *
 * <p>两个必须守住的点：
 * <ol>
 *   <li>只过滤<b>顶层菜单</b>，选中子树整棵保留 —— 顶层 path/名称就代表它是哪一端，子孙无需再判；</li>
 *   <li>过滤只影响展示与勾选，<b>不能改变原有授权</b>：后端保存是整表重建，若把没渲染出来的端
 *       一并提交成"未勾选"，等于静默剥权。所以隐藏部分记在 {@link hiddenMenuIds}，保存时并回去。</li>
 * </ol>
 */
type MenuSide = 'admin' | 'teacher' | 'student';

function sideOfMenu(node: PermissionNodeVo): MenuSide {
  const path = String(node.path ?? '').toLowerCase();
  const name = String(node.menuName ?? '');
  if (/student|mp-stu|stu\b/.test(path) || /学生/.test(name)) return 'student';
  if (/teacher|mp-teacher/.test(path) || /教师/.test(name)) return 'teacher';
  return 'admin';
}

/** 该角色只该看哪一端；null = 不限制（管理员 / 普通角色） */
function scopeOfRole(roleKey: string): MenuSide | null {
  if (/student/i.test(roleKey)) return 'student';
  if (/teacher/i.test(roleKey)) return 'teacher';
  return null;
}

function flattenMenuIds(nodes: PermissionNodeVo[], out: Set<number> = new Set<number>()): Set<number> {
  for (const n of nodes) {
    out.add(n.menuId);
    if (n.children?.length) flattenMenuIds(n.children, out);
  }
  return out;
}

const permScopeHint = computed(() => {
  const scope = scopeOfRole(currentRole.value?.roleKey ?? '');
  if (!scope) return '';
  const label = scope === 'student' ? '学生端' : '教师端';
  return `按角色类型只显示${label}菜单；其它端的原有授权保持不变（不会被清掉）。`;
});

async function openPerms(row: AdminRoleVo) {
  currentRole.value = row;
  permVisible.value = true;
  permLoading.value = true;
  try {
    const [tree, menuIds] = await Promise.all([fetchPermissionTree(), fetchRoleMenuIds(row.roleId)]);
    const all = tree ?? [];
    const scope = scopeOfRole(row.roleKey);
    const visible = scope ? all.filter(n => sideOfMenu(n) === scope) : all;
    /* 过滤后为空（该端在 sys_menu 里还没有菜单节点，或角色是刚建的）⇒ 退回全树。
       空树比"看到别人的端"更糟：一个权限都配不了，功能直接死。 */
    treeData.value = visible.length ? visible : all;
    /* 原授权里落在「没渲染出来的端」的部分：保存是整表重建，不并回去就等于静默剥权 */
    const visibleIds = flattenMenuIds(treeData.value);
    hiddenMenuIds.value = (menuIds ?? []).filter(id => !visibleIds.has(id));
    checkStrictly.value = true;
    await nextTick();
    treeRef.value?.setCheckedKeys(menuIds ?? []);
    await nextTick();
    checkStrictly.value = false;
  } finally {
    permLoading.value = false;
  }
}

async function savePerms() {
  if (!currentRole.value) return;
  // 半选的父节点也要带上：B-8 是整表重建，丢了父级会导致菜单树断链
  const checked = [
    ...treeRef.value.getCheckedKeys(),
    ...treeRef.value.getHalfCheckedKeys(),
    // ZH-0026：被端过滤隐藏、但原本已授权的菜单必须原样并回去 —— 不并就是静默剥权
    ...hiddenMenuIds.value
  ];
  permSaving.value = true;
  try {
    await assignRolePermissions(currentRole.value.roleId, checked);
    ElMessage.success('权限已保存');
    permVisible.value = false;
    await fetchList();
  } finally {
    permSaving.value = false;
  }
}

onMounted(fetchList);
</script>

<template>
  <div class="page-head">
    <h1>角色管理</h1>
    <div class="actions">
      <a class="btn btn-outline" href="javascript:void(0)" @click="$router.push('/admin/accounts')">
        <ZkIcon name="arrow-left" :size="16" />返回账号管理
      </a>
    </div>
  </div>

  <div class="card">
    <div class="between" style="padding: 14px 16px 0">
      <span class="small muted">维护各角色的功能权限；角色成员在账号管理页分配</span>
    </div>
    <el-table v-loading="loading" :data="rows" style="margin-top: 10px">
      <el-table-column label="角色" min-width="140">
        <template #default="{ row }">
          <div class="role-name">
            {{ row.roleName }}
            <!-- 若依基座出厂演示角色（role_id=2），业务上未使用 -->
            <span v-if="row.roleId === 2" class="badge badge-neutral ry-tag">若依内置</span>
          </div>
          <div class="small muted">{{ row.roleKey }}</div>
        </template>
      </el-table-column>
      <el-table-column label="状态" width="90">
        <template #default="{ row }">
          <span class="badge" :class="statusBadge(row.status)">{{ statusLabel(row.status) }}</span>
        </template>
      </el-table-column>
      <el-table-column label="成员数" width="100" align="center">
        <template #default="{ row }">
          <!-- 成员反查：点击跳账号管理页并自动按该角色过滤 -->
          <el-link
            type="primary"
            :underline="false"
            :title="`查看「${row.roleName}」的账号列表`"
            @click="$router.push({ path: '/admin/accounts', query: { roleKey: row.roleKey } })"
          >
            {{ row.memberCount }}
          </el-link>
        </template>
      </el-table-column>
      <el-table-column label="已授权限数" width="130">
        <template #default="{ row }">
          <!-- 超管权力来自代码硬编码 *:*:*，不读授权表：64 只是管理端业务登记数，别误导 -->
          <span v-if="row.builtIn" class="small muted">全部权限（硬编码）</span>
          <span v-else>{{ row.menuCount }}</span>
        </template>
      </el-table-column>
      <el-table-column label="备注" min-width="220" prop="remark">
        <template #default="{ row }">{{ row.remark || '—' }}</template>
      </el-table-column>
      <el-table-column label="创建时间" width="170" prop="createTime" />
      <el-table-column v-if="canAssignPerms" label="操作" width="140" align="right">
        <template #default="{ row }">
          <el-button
            text size="small"
            :disabled="!!row.builtIn"
            :title="row.builtIn ? '内置超级管理员无需分配权限' : undefined"
            @click="openPerms(row)"
          >
            <ZkIcon name="shield-check" :size="14" style="margin-right: 3px" />配置权限
          </el-button>
        </template>
      </el-table-column>
    </el-table>
  </div>

  <!-- 配置权限 -->
  <el-dialog draggable
    v-model="permVisible"
    :title="`配置权限 · ${currentRole?.roleName ?? ''}`"
    width="520px"
  >
    <div v-if="permScopeHint" class="perm-scope-hint">
      <ZkIcon name="info" :size="14" />
      <span>{{ permScopeHint }}</span>
    </div>
    <div v-loading="permLoading" class="perm-tree-box">
      <el-tree
        ref="treeRef"
        :data="treeData"
        node-key="menuId"
        show-checkbox
        :check-strictly="checkStrictly"
        default-expand-all
        :props="{ label: 'menuName', children: 'children' }"
      >
        <template #default="{ data }">
          <span class="perm-node">
            {{ data.menuName }}
            <span v-if="data.perms" class="small muted perm-code">{{ data.perms }}</span>
          </span>
        </template>
      </el-tree>
    </div>
    <template #footer>
      <el-button @click="permVisible = false">取消</el-button>
      <el-button type="primary" :loading="permSaving" @click="savePerms">保存</el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.role-name {
  font-weight: 600;
}
/* 端过滤提示条（ZH-0026）：说明为什么树里只剩这一端，避免被当成"权限丢了" */
.perm-scope-hint {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  margin-bottom: 10px;
  padding: 8px 10px;
  border-radius: 8px;
  background: var(--brand-50, #eef4ff);
  color: var(--ink-600, #4b5563);
  font-size: 12.5px;
  line-height: 1.5;
}
.perm-tree-box {
  max-height: 52vh;
  overflow: auto;
}
.perm-node {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
.perm-code {
  font-family: var(--font-mono, monospace);
  font-size: 11px;
}
.ry-tag {
  margin-left: 6px;
  font-size: 11px;
}
</style>
