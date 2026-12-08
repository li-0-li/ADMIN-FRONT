import { execSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import vue from '@vitejs/plugin-vue';
import { defineConfig, loadEnv } from 'vite';
import type { Plugin } from 'vite';

/**
 * 构建信息落盘（2026-12-08 第二轮评审 P1 要求落地）
 * -----------------------------------------------------------------------------
 * 上一轮被判"高"的问题：现网 `index-HWOcBMeg.js` 在仓库全部 git 对象里零命中，
 * 导致无法回答"测试测的是哪一版"。根因是产物不是在 git 干净工作区、固定目录构建的
 * （Vite 的 scopeId 取自构建目录，换个目录 chunk 名全变，文件名再也对不上 commit）。
 *
 * 此后每次 build 自动写 `dist/version.json`，随产物一起发布：
 *   - 部署后可直接 `GET /admin/version.json` 核对线上是哪个 commit；
 *   - `worktreeDirty` 记录构建时工作区是否干净（true 表示产物含未提交改动，需重构建）。
 *
 * 注意：git 信息在 config 阶段采样（不是 closeBundle），否则 dist 已经变了，
 * `worktreeDirty` 会恒为 true，失去判据意义。
 */
function collectGitInfo() {
  const git = (cmd: string) => {
    try {
      return execSync(cmd, { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    } catch {
      return 'unknown';
    }
  };
  return {
    branch: git('git rev-parse --abbrev-ref HEAD'),
    commit: git('git rev-parse HEAD'),
    commitShort: git('git rev-parse --short HEAD'),
    commitTime: git('git log -1 --format=%cI'),
    commitSubject: git('git log -1 --format=%s')
  };
}

function buildVersionFile(vcs: ReturnType<typeof collectGitInfo>, dirty: boolean): Plugin {
  return {
    name: 'zk-build-version',
    apply: 'build',
    closeBundle() {
      const out = resolve(process.cwd(), 'dist', 'version.json');
      const info = {
        app: 'ADMIN-FRONT',
        base: '/admin/',
        ...vcs,
        buildTime: new Date().toISOString(),
        worktreeDirty: dirty,
        builder: 'vite/zk-build-version'
      };
      writeFileSync(out, JSON.stringify(info, null, 2) + '\n', 'utf-8');
      // eslint-disable-next-line no-console
      console.log(`[zk-build-version] ${vcs.commitShort}${dirty ? ' (dirty)' : ''} -> dist/version.json`);
    }
  };
}

/**
 * `/login` 既是前端路由、又是后端接口，两者路径同名。
 * 若不加区分地代理，浏览器直接访问 / 刷新页面（Accept: text/html 的 GET）
 * 会被转发到后端，拿到 `{"msg":"Request method 'GET' is not supported","code":500}`。
 * 所以：HTML 页面导航交给 Vite 的 SPA fallback，只代理 XHR/fetch。
 */
const bypassHtmlNavigation = (req: { method?: string; headers: Record<string, unknown> }) => {
  const accept = String(req.headers?.accept ?? '');
  if (req.method === 'GET' && accept.includes('text/html')) return '/index.html';
  return null;
};

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const proxyTarget = env.VITE_PROXY_TARGET || 'http://127.0.0.1:8080';
  // 构建前采样：此时 dist/ 尚未被覆盖，dirty 反映的是源码工作区状态
  // 必须排除 dist/：dist 是纳管产物，本流程会先把它移走再重构建，
  // 不排除的话 worktreeDirty 恒为 true，判据失效。
  const vcs = collectGitInfo();
  let dirty = false;
  try {
    dirty = execSync('git status --porcelain -- . ":(exclude)dist"', { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] }).trim().length > 0;
  } catch {
    dirty = true;
  }
  return {
    // 子路径部署：生产按 /admin/ 挂载（运维 10-21 实测口径）；BASE_URL 供 router 与登录跳转跟随
    base: '/admin/',
    plugins: [vue(), buildVersionFile(vcs, dirty)],
    resolve: {
      alias: {
        '@': fileURLToPath(new URL('./src', import.meta.url))
      }
    },
    server: {
      host: '127.0.0.1',
      port: Number(env.VITE_APP_PORT || 5180),
      strictPort: true,
      proxy: {
        // ① 项目模块：48 个管理端端点都在 /api/v1/** 下，直接转发，不改写路径
        '/api': {
          target: proxyTarget,
          changeOrigin: true,
          bypass: bypassHtmlNavigation
        },
        // ② 若依原生端点：**不带 /api 前缀**（实测确认），必须单独代理，
        //    否则请求会打到 Vite 自己身上（SPA fallback 对 POST 无效 → 404）
        '/login': { target: proxyTarget, changeOrigin: true, bypass: bypassHtmlNavigation },
        '/logout': { target: proxyTarget, changeOrigin: true, bypass: bypassHtmlNavigation },
        '/getInfo': { target: proxyTarget, changeOrigin: true, bypass: bypassHtmlNavigation },
        '/captchaImage': { target: proxyTarget, changeOrigin: true, bypass: bypassHtmlNavigation },
        '/register': { target: proxyTarget, changeOrigin: true, bypass: bypassHtmlNavigation },
        // ②+ 若依原生业务端点（/system/**：个人改密 /system/user/profile/updatePwd 等）
        '/system': { target: proxyTarget, changeOrigin: true, bypass: bypassHtmlNavigation },
        // ③ 上传文件的静态资源前缀。这几个**绝不能加 bypassHtmlNavigation**：
        //    浏览器加载 iframe / video 时会带 Accept: text/html，一旦 bypass 就会
        //    被交回 SPA fallback、拿到 index.html，文件反而打不开。
        //    /profile/** 是若依标准映射（= ruoyi.profile 目录），/files/** 是学生端的映射；
        //    /upload/** 当前后端**没有任何模块映射**，放进来是为了让错误暴露成后端真实响应，
        //    而不是被 SPA fallback 吞成一个"看起来正常"的页面（见资源预览页的排查表）。
        '/profile': { target: proxyTarget, changeOrigin: true },
        '/files': { target: proxyTarget, changeOrigin: true },
        '/upload': { target: proxyTarget, changeOrigin: true }
      }
    },
    build: {
      outDir: 'dist',
      sourcemap: false
    }
  };
});
