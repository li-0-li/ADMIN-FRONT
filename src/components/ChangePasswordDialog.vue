<script setup lang="ts">
/**
 * 修改本人密码（共用弹窗）
 * -----------------------------------------------------------------------------
 * 从 `AppTopbar` 里抽出来：原来改密只有顶部头像菜单一个入口，且密码规则硬编码在布局组件里。
 * 现在「个人信息」页也要改密，两处各写一份必然漂移（实际已经漂过一次：
 * 弹窗 placeholder 写「6 ~ 20 位」，校验却是 8 ~ 20 位）。所以规则只留这一份。
 *
 * 成功后强制重新登录：后端改密后会作废旧凭据，继续留在页面上会得到一串 401。
 */
import { reactive, ref } from 'vue';
import { ElMessage, ElMessageBox, type FormInstance, type FormRules } from 'element-plus';
import { apiUpdatePwd } from '@/api/auth';
import { useUserStore } from '@/store/user';

const visible = defineModel<boolean>({ default: false });
const userStore = useUserStore();

const formRef = ref<FormInstance>();
const submitting = ref(false);
const form = reactive({ oldPassword: '', newPassword: '', confirm: '' });

const rules: FormRules = {
  oldPassword: [{ required: true, message: '请输入原密码', trigger: 'blur' }],
  newPassword: [
    { required: true, message: '请输入新密码', trigger: 'blur' },
    { min: 8, max: 20, message: '新密码长度 8 ~ 20 位', trigger: 'blur' },
    {
      validator: (_rule, value: string, callback) => {
        if (value && (!/[A-Za-z]/.test(value) || !/[0-9]/.test(value))) {
          callback(new Error('新密码须同时包含字母和数字'));
        } else if (value && value.includes(' ')) {
          callback(new Error('新密码不能包含空格'));
        } else {
          callback();
        }
      },
      trigger: 'blur'
    }
  ],
  confirm: [
    { required: true, message: '请再次输入新密码', trigger: 'blur' },
    {
      validator: (_rule, value: string, callback) => {
        if (value !== form.newPassword) callback(new Error('两次输入的新密码不一致'));
        else callback();
      },
      trigger: 'blur'
    }
  ]
};

function reset() {
  form.oldPassword = '';
  form.newPassword = '';
  form.confirm = '';
  formRef.value?.clearValidate();
}

async function submit() {
  const instance = formRef.value;
  if (!instance) return;
  const ok = await instance.validate().catch(() => false);
  if (!ok) return;
  submitting.value = true;
  try {
    await apiUpdatePwd(form.oldPassword, form.newPassword);
  } finally {
    submitting.value = false;
  }
  visible.value = false;
  await ElMessageBox.alert('密码已修改，请使用新密码重新登录。', '修改成功', {
    type: 'success',
    confirmButtonText: '重新登录'
  });
  userStore.logout();
  // 跟随部署 base（/admin/ 下为 /admin/login），不能写死根路径
  location.href = import.meta.env.BASE_URL + 'login';
}

defineExpose({ reset });
</script>

<template>
  <el-dialog
    v-model="visible"
    title="修改密码"
    width="440px"
    draggable
    :close-on-click-modal="false"
    @open="reset"
  >
    <el-alert
      type="info"
      :closable="false"
      show-icon
      style="margin-bottom: 14px"
      title="密码须为 8 ~ 20 位，同时包含字母和数字，且不能包含空格。"
    />
    <el-form ref="formRef" :model="form" :rules="rules" label-width="96px" @submit.prevent>
      <el-form-item label="原密码" prop="oldPassword">
        <el-input v-model="form.oldPassword" type="password" show-password placeholder="请输入当前密码" />
      </el-form-item>
      <el-form-item label="新密码" prop="newPassword">
        <el-input v-model="form.newPassword" type="password" show-password placeholder="8 ~ 20 位，字母 + 数字" />
      </el-form-item>
      <el-form-item label="确认新密码" prop="confirm">
        <el-input v-model="form.confirm" type="password" show-password placeholder="再次输入新密码" />
      </el-form-item>
    </el-form>
    <template #footer>
      <el-button @click="visible = false">取消</el-button>
      <el-button type="primary" :loading="submitting" @click="submit">确认修改</el-button>
    </template>
  </el-dialog>
</template>
