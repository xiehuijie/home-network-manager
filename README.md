# Home Network Configuration

家庭网络集成化配置与运行状态监控系统。基于 **Next.js 16 (App Router)** 全栈架构开发，前端界面采用 [**Liquid Glass**](https://liquidglass.onemorethink.dev/docs) 液态玻璃组件库（WebGL2 折射 + 弹簧物理动效），后续将集成配置持久化与基于 `ssh2` 的多节点 SSH 远程连接能力。

---

## 技术栈

- **全栈框架**：Next.js 16.5 (App Router, Cache Components, Proxy 路由守卫)
- **UI 组件库**：[Liquid Glass](https://liquidglass.onemorethink.dev/docs) + React 19 + Tailwind CSS v4
- **工程化工具链**：Vite+ (`vp`) 统一包管理、格式化、静态检查与单元测试

---

## 快速开始（本地开发）

1. **安装依赖**

   ```bash
   vp install
   ```

2. **（可选）配置本地环境变量**

   管理员密码已改为首次访问 `/login` 时在页面中直接初始化设置并持久化至 `DATA_DIR/auth.json`，**无需通过环境变量配置密码**。如需自定义 `AUTH_SECRET`、`AUTH_COOKIE_SECURE` 或端口等可选项，可复制 [`.env.example`](./.env.example) 为 `.env.local` 按需调整。

   > `.gitignore` 已忽略除 `.env.example` 以外的所有 `.env*` 文件，本地配置不会被提交到 Git 仓库。

3. **启动开发服务器**

   ```bash
   vp run dev
   ```

   浏览器访问 `http://localhost:3000`，未登录状态下会自动跳转至 `/login`：首次启动时输入并确认密码点击「配置密码并登录」即可完成初始化；之后每次访问直接输入密码登录。

---

## 环境变量说明

所有环境变量均为**可选项**且仅在服务端运行时读取（无 `NEXT_PUBLIC_` 前缀）：

| 变量名               | 必填 |  默认值  | 说明                                                                                                                |
| :------------------- | :--: | :------: | :------------------------------------------------------------------------------------------------------------------ |
| `AUTH_SECRET`        |  否  | 自动派生 | 额外的会话 HMAC 签名密钥盐值。修改后所有已签发的旧会话会自动失效。                                                  |
| `AUTH_COOKIE_SECURE` |  否  | `false`  | 是否为会话 Cookie 开启 `Secure` 属性。局域网 HTTP IP 直连时保持 `false`；若部署在 HTTPS 反向代理后建议设为 `true`。 |
| `DATA_DIR`           |  否  | `./data` | 服务端持久化数据目录（保存 `auth.json`、SSH 主机、组网、代理、证书与流量库等数据）。                                |
| `PREVIEW_PROXY_PORT` |  否  |  `3001`  | 公网 HTTPS 部署时内网泛域名预览代理监听端口。                                                                       |

---

## 鉴权与路由拦截架构

1. **全局路由守卫 (`src/proxy.ts`)**：
   - 基于 Next.js 16 的 `proxy.ts` 规范拦截全站页面与 `/api/*` 接口。
   - 未登录访问任意业务页面（如 `/`、`/dashboard` 等）一律重定向至 `/login`（并携带安全的回跳参数 `next`）。
   - 未登录访问受保护的 `/api/*` 接口直接返回 `401 Unauthorized`。
   - 已登录状态下访问 `/login` 或 `/` 自动跳转至 `/dashboard`。
2. **首次初始化与密码管理 (`src/lib/auth.ts`)**：
   - 密码使用 `scrypt` 加盐哈希持久化存储于 `DATA_DIR/auth.json`，支持在「系统设置 → 账号与安全」中修改密码；若忘记密码，删除 `auth.json` 即可在登录页重新初始化。
3. **无状态 HMAC 会话 (`src/lib/auth.ts`)**：
   - 采用 `crypto.timingSafeEqual` 常量时间比对管理员密码，防止计时攻击。
   - 登录成功后通过 `HttpOnly`、`SameSite=Lax` Cookie 写入 HMAC-SHA256 签名的会话令牌（默认有效期 7 天）。

---

## Docker 容器部署

使用仓库根目录的 `docker-compose.yml` 即可直接拉取并启动容器（持久化目录挂载至 `/app/data`）：

```bash
docker compose up -d
```

启动后访问 `http://<服务器IP>:3000` 即可在登录页设置管理员密码并进入控制台。

---

## 安全加固说明（v2 迭代）

- **登录限流与 429**：口令尝试按 IP / 共享主机 / 全局三层桶计数，触发后返回 `429` 并携带 `Retry-After`
  秒数，登录页会显示剩余等待时间。阈值是代码内常量（详见 `.env.example` 注释），
  `LOGIN_RATE_LIMIT_ENABLED=false` 可整体旁路（仅受信内网可接受）。
- **弱口令拒绝**：首次初始化与后续改密都会校验长度上限、最短 8 位，并对照常见弱口令清单
  （如 `change-me-in-production`、`admin123` 之类）直接拒绝，命中即返回 `400` 而不落盘。
- **两步验证（TOTP）**：系统设置 → 账号与安全 中扫码启用，启用时一次性展示 10 个恢复码，
  请立即妥善保存。**丢失手机**时按序自救：① 登录页第二因素处输入恢复码；
  ② 恢复码也耗尽时，在服务器数据目录创建 `MFA_DISABLED` 文件临时跳过 2FA（处理完立即删除）。
  启用/关闭 2FA 都会轮换会话版本，其他设备需要重新登录（这是清除被窃会话的预期行为）。
- **HSTS 按需开启**：`SECURITY_HEADERS_HSTS=true` 才下发 `Strict-Transport-Security`。
  仅在**纯 HTTPS 入口**（TLS 由反代/CDN 终结）时开启；局域网 HTTP 或裸 IP 入口下开启会
  被浏览器永久升级 HTTPS 而导致面板彻底打不开。
- **限流归因的诚实边界**：当 3000/3001 端口可被客户端**直接访问**（局域网直连、公网直打 Origin）时，
  转发头与 Host 均由客户端可控，任何按 IP 的限流都无法可靠归因——既可能被绕过，也可能被人
  伪造头借刀锁死管理员自己。真正的爆破防线是 scrypt 成本 + 密码策略 + TOTP；
  按来源收口需要部署侧解决（防火墙把端口限制到 LAN/VPN/CDN 网段，TLS 终结在反代并设置
  `AUTH_COOKIE_SECURE=true`）。
- **审计日志**：登录、改密、2FA、登出等认证事件追加写入 `DATA_DIR/audit/auth.jsonl`
  （绝不记录口令/验证码/密钥），超过 `AUDIT_LOG_MAX_BYTES`（默认 2 MiB）自动轮转保留 1 代。

---

## 常用工程命令

```bash
vp install                  # 安装所有工作区依赖，并自动拉取液态玻璃组件源码至 packages/liquid-glass/src
vp run liquid-glass:upgrade # 强制从官方 registry 拉取最新版液态玻璃组件源码
vp run dev                  # 启动 Next.js 开发服务器
vp run build                # 构建 Next.js 生产产物
vp check                    # 运行格式化、Oxlint 静态检查与 TypeScript 类型检查（已排除液态玻璃第三方源码）
vp test                     # 运行单元测试
```
