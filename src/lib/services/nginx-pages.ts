import type { DefaultSiteSettings } from "./types";

/**
 * 内置友好 403「禁止访问」页。纯静态无变量，落地为远端文件
 * `/etc/nginx/hnc-pages/hnc-403.html`，经 error_page 403 引用。
 */
export function buildForbiddenPageHtml(): string {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>403 · 禁止访问</title>
<style>
  :root { color-scheme: light dark; }
  * { margin: 0; padding: 0; box-sizing: border-box; }
  body {
    min-height: 100vh; display: flex; align-items: center; justify-content: center;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
    background: #f4f6fb; color: #1c2333; padding: 24px;
  }
  .card {
    max-width: 420px; width: 100%; text-align: center; padding: 48px 32px;
    background: rgba(255,255,255,.85); border: 1px solid rgba(28,35,51,.08);
    border-radius: 20px; box-shadow: 0 12px 40px rgba(28,35,51,.08);
  }
  .code { font-size: 56px; font-weight: 700; letter-spacing: 2px; color: #e11d48; }
  h1 { font-size: 20px; margin: 12px 0 8px; }
  p { font-size: 14px; line-height: 1.7; color: #5b6478; }
  @media (prefers-color-scheme: dark) {
    body { background: #0d1117; color: #e6e9f0; }
    .card { background: rgba(22,27,34,.85); border-color: rgba(230,233,240,.1); box-shadow: 0 12px 40px rgba(0,0,0,.4); }
    p { color: #9aa3b5; }
  }
</style>
</head>
<body>
  <div class="card">
    <div class="code">403</div>
    <h1>禁止访问</h1>
    <p>该服务仅限授权网络访问，您当前的来源地址不在允许范围内。<br>如需访问，请联系管理员调整访问控制策略。</p>
  </div>
</body>
</html>
`;
}

/**
 * 默认站点页面：mode=html 时原样返回用户自定义 HTML，否则返回内置简洁默认页。
 * 落地为远端文件 `/etc/nginx/hnc-pages/hnc-default.html`。
 */
export function buildDefaultPageHtml(settings: DefaultSiteSettings): string {
  if (settings.mode === "html" && settings.customHtml) {
    return settings.customHtml;
  }
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>默认站点 · Home Network Console</title>
<style>
  :root { color-scheme: light dark; }
  * { margin: 0; padding: 0; box-sizing: border-box; }
  body {
    min-height: 100vh; display: flex; align-items: center; justify-content: center;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
    background: linear-gradient(135deg, #eef2ff 0%, #f4f6fb 50%, #ecfeff 100%);
    color: #1c2333; padding: 24px;
  }
  .card {
    max-width: 460px; width: 100%; text-align: center; padding: 48px 32px;
    background: rgba(255,255,255,.85); border: 1px solid rgba(28,35,51,.08);
    border-radius: 20px; box-shadow: 0 12px 40px rgba(28,35,51,.08);
  }
  .badge {
    display: inline-block; font-size: 12px; letter-spacing: 1px; padding: 4px 12px;
    border-radius: 999px; background: rgba(79,70,229,.1); color: #4f46e5; margin-bottom: 16px;
  }
  h1 { font-size: 22px; margin-bottom: 10px; }
  p { font-size: 14px; line-height: 1.7; color: #5b6478; }
  @media (prefers-color-scheme: dark) {
    body { background: linear-gradient(135deg, #0d1117 0%, #101828 50%, #0d1117 100%); color: #e6e9f0; }
    .card { background: rgba(22,27,34,.85); border-color: rgba(230,233,240,.1); box-shadow: 0 12px 40px rgba(0,0,0,.4); }
    .badge { background: rgba(129,140,248,.15); color: #a5b4fc; }
    p { color: #9aa3b5; }
  }
</style>
</head>
<body>
  <div class="card">
    <span class="badge">HOME NETWORK CONSOLE</span>
    <h1>默认站点</h1>
    <p>请求已到达网关，但未匹配任何服务域名。<br>请通过已配置的服务域名访问对应内网服务。</p>
  </div>
</body>
</html>
`;
}
