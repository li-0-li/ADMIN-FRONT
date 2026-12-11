/**
 * Word 文档在线预览（管理端「资源预览」页专用）
 *
 * · .docx（OOXML，ZIP 容器）直接交给 docx-preview 渲染；
 * · .doc（OLE2 复合文档）不是 ZIP，docx-preview/jszip 只会抛
 *   "Can't find end of central directory : is this a zip file?"，
 *   这里先验魔数拦下，再请后端 POI 转成 docx 取回字节重渲染。
 *
 * 后端接口：GET /files/docx-preview?url=<相对路径>（StuPcFilePreviewController，permitAll）。
 * 只接受相对路径（防 SSRF 的绝对地址会被拒），因此先把 http(s) 地址折成 pathname。
 */
import { renderAsync } from 'docx-preview';

function isZip(buffer: ArrayBuffer): boolean {
  const head = new Uint8Array(buffer, 0, Math.min(2, buffer.byteLength));
  return head.length >= 2 && head[0] === 0x50 && head[1] === 0x4b; // 'PK'
}

/** 把 OOXML 渲染进 host；非 ZIP 抛 DOCX_NOT_ZIP，由上层决定是否走服务端转换 */
export async function renderDocx(buffer: ArrayBuffer, host: HTMLElement): Promise<void> {
  if (!isZip(buffer)) throw new Error('DOCX_NOT_ZIP');
  host.innerHTML = '';
  await renderAsync(buffer, host, undefined, {
    className: 'admin-docx',
    inWrapper: false,
    ignoreWidth: true,
    ignoreHeight: true,
    ignoreFonts: true,
    breakPages: false
  });
}

/** 请后端把 .doc 转成 docx 并取回字节；任何异常统一抛 DOC_CONVERT_FAIL */
export async function fetchDocxPreview(fileUrl: string): Promise<ArrayBuffer> {
  let rel = String(fileUrl || '').trim();
  if (!rel) throw new Error('DOC_CONVERT_FAIL 缺少文件地址');
  if (/^https?:\/\//i.test(rel)) {
    try {
      const u = new URL(rel);
      rel = u.pathname + u.search;
    } catch {
      /* 解析不了就原样交给后端，由后端拒绝 */
    }
  }
  const resp = await fetch('/files/docx-preview?url=' + encodeURIComponent(rel), {
    credentials: 'same-origin'
  });
  const ct = String(resp.headers.get('content-type') || '');
  if (/application\/json/i.test(ct)) throw new Error('DOC_CONVERT_FAIL 接口未就绪');
  if (!resp.ok) throw new Error('DOC_CONVERT_FAIL HTTP ' + resp.status);
  const buf = await resp.arrayBuffer();
  if (!buf.byteLength) throw new Error('DOC_CONVERT_FAIL 转换结果为空');
  // 生产环境若 nginx 未反代 /files/，请求会落到 SPA 兜底返回 index.html（200 + HTML）
  if (!isZip(buf)) throw new Error('DOC_CONVERT_FAIL 返回内容不是 DOCX');
  return buf;
}

/** 先按 OOXML 渲染，魔数不符时走后端转换再渲染一次 */
export async function renderDocxOrConvert(
  buffer: ArrayBuffer,
  host: HTMLElement,
  fileUrl: string
): Promise<void> {
  try {
    await renderDocx(buffer, host);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (!/DOCX_NOT_ZIP/.test(msg)) throw e;
    const converted = await fetchDocxPreview(fileUrl);
    await renderDocx(converted, host);
  }
}

/** 预览失败文案：区分「旧版 .doc 转换失败」与一般解析失败 */
export function docPreviewErrorText(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err || '');
  if (/DOC_CONVERT_FAIL/.test(msg)) return '旧版 Word（.doc）在线转换未成功，请下载后查看。';
  if (/DOCX_NOT_ZIP/.test(msg)) return '该文件不是标准 DOCX（扩展名与实际格式不符），请下载后查看。';
  if (/Failed to fetch|NetworkError|网络/i.test(msg)) return '网络异常，无法读取文件，请稍后重试。';
  return '文档解析失败，请下载后查看。';
}