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

2. **配置环境变量**

   将根目录下的 [`.env.example`](./.env.example) 复制为 `.env.local`，并设定你的初始管理员密码：

   ```bash
   cp .env.example .env.local
   ```

   编辑 `.env.local`：

   ```dotenv
   INITIAL_ADMIN_PASSWORD=your-strong-admin-password
   ```

   > 变量名为 `INITIAL_ADMIN_PASSWORD`（旧变量名 `ADMIN_PASSWORD` 仅作向后兼容读取，不建议新部署使用）。
   > 初始密码不得命中常见弱口令清单（如 `change-me-in-production`），否则登录会被直接拒绝；
   > 受信内网调试可临时设置 `ALLOW_WEAK_INITIAL_PASSWORD=true` 放行。
   > `.gitignore` 已忽略除 `.env.example` 以外的所有 `.env*` 文件，本地密码不会被提交到 Git 仓库。

3. **启动开发服务器**

   ```bash
   vp run dev
   ```

   浏览器访问 `http://localhost:3000`，未登录状态下会自动拦截并跳转至 `/login`，输入 `INITIAL_ADMIN_PASSWORD` 解锁后即可进入 `/dashboard`（首次使用初始密码登录会被强制引导修改管理员密码）。

---

## 环境变量说明

所有鉴权相关变量均为**纯服务端运行时变量**（无 `NEXT_PUBLIC_` 前缀），不会在构建阶段被内联进前端产物，确保同一份构建镜像可在不同部署环境中动态注入密码：

| 变量名                   |   必填   |  默认值  | 说明                                                                                                                                                                                                                                               |
| :----------------------- | :------: | :------: | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `INITIAL_ADMIN_PASSWORD` |  **是**  |    无    | 初始管理员登录密码（旧名 `ADMIN_PASSWORD` 仍兼容读取）。仅知晓该密码的用户可登入系统；命中弱口令清单会被登录拒绝，使用初始密码登录后会被强制要求先修改密码。                                                                                       |
| `AUTH_SECRET`            | 强烈建议 | 自动派生 | 额外的会话 HMAC 签名密钥盐值。不设置时签名密钥仅由管理员口令派生，弱口令下存在 Cookie 伪造风险。                                                                                                                                                   |
| `AUTH_COOKIE_SECURE`     |    否    | `false`  | 是否为会话 Cookie 开启 `Secure` 属性。局域网 HTTP IP 直连时保持 `false`；若部署在 HTTPS 反向代理后建议设为 `true`。                                                                                                                                |
| 其余安全开关             |    否    |  见模板  | `ALLOW_WEAK_INITIAL_PASSWORD` / `ALLOW_FORCED_CHANGE_SKIP` / `CLIENT_IP_TRUST_RULES` / `LOGIN_RATE_LIMIT_ENABLED` / `CSRF_PROTECTION_ENABLED` / `SECURITY_HEADERS_HSTS` / `AUDIT_LOG_MAX_BYTES` 等，详见 [`.env.example`](./.env.example) 内注释。 |

---

## 鉴权与路由拦截架构

1. **全局路由守卫 (`src/proxy.ts`)**：
   - 基于 Next.js 16 的 `proxy.ts` 规范拦截全站页面与 `/api/*` 接口。
   - 未登录访问任意业务页面（如 `/`、`/dashboard` 等）一律重定向至 `/login`（并携带安全的回跳参数 `next`）。
   - 未登录访问受保护的 `/api/*` 接口直接返回 `401 Unauthorized`。
   - 已登录状态下访问 `/login` 或 `/` 自动跳转至 `/dashboard`。
2. **服务端二次校验 (`src/lib/session.ts`)**：
   - 在受保护的 Server Component / Server Function 中通过 `requireServerSession()` 进行服务端二次校验，配合 Next.js 16 `cacheComponents` 的 `<Suspense>` 动态边界实现流式鉴权保护。
3. **无状态 HMAC 会话 (`src/lib/auth.ts`)**：
   - 采用 `crypto.timingSafeEqual` 常量时间比对管理员密码，防止计时攻击。
   - 登录成功后通过 `HttpOnly`、`SameSite=Lax` Cookie 写入 HMAC-SHA256 签名的会话令牌（默认有效期 7 天），无需额外数据库即可开箱部署。

---

## 部署与 CI/CD 环境变量注入指南

由于 `INITIAL_ADMIN_PASSWORD` 在服务端**请求运行时**动态读取（而非 `next build` 编译期写死），你可以通过以下任意方式注入密码：

### 1. Docker 容器部署

构建好的镜像在启动容器时通过 `-e` 或 `docker-compose.yml` 传入运行时环境变量即可：

```bash
docker run -d \
  -p 3000:3000 \
  -e INITIAL_ADMIN_PASSWORD="your-production-password" \
  home-network-configuration:latest
```

### 2. GitHub Actions CI/CD 一键部署

在 GitHub 仓库的 **Settings → Secrets and variables → Actions → Secrets** 中新增 Repository Secret：

- Name: `INITIAL_ADMIN_PASSWORD`
- Secret: `<你的管理员初始密码>`

在 GitHub Actions 工作流（`.github/workflows/deploy.yml`）中引用该 Secret 注入到目标云服务或容器运行环境：

```yaml
# 示例：在部署步骤中将 GitHub Secret 传递给云平台或远程容器
- name: Deploy Application
  env:
    INITIAL_ADMIN_PASSWORD: ${{ secrets.INITIAL_ADMIN_PASSWORD }}
  run: |
    # 例如传入 docker run / docker compose / 云平台 CLI 环境变量
    echo "Injecting INITIAL_ADMIN_PASSWORD at runtime..."
```

---

## 安全加固说明（v2 迭代）

- **登录限流与 429**：口令尝试按 IP / 共享主机 / 全局三层桶计数，触发后返回 `429` 并携带 `Retry-After`
  秒数，登录页会显示剩余等待时间。阈值是代码内常量（详见 `.env.example` 注释），
  `LOGIN_RATE_LIMIT_ENABLED=false` 可整体旁路（仅受信内网可接受）。
- **首登强制改密**：只要仍在用环境变量初始密码，登录后只签发受限的 `setup` 作用域会话，
  除改密页与登出以外的所有页面/API 均被引导或拒绝；改密完成后自动升级为完整会话。
  默认弱初始口令（如模板里的 `change-me-in-production`）会在哈希比对之前被直接拒绝。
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
