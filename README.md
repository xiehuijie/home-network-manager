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
   ADMIN_PASSWORD=your-strong-admin-password
   ```

   > `.gitignore` 已忽略除 `.env.example` 以外的所有 `.env*` 文件，本地密码不会被提交到 Git 仓库。

3. **启动开发服务器**

   ```bash
   vp run dev
   ```

   浏览器访问 `http://localhost:3000`，未登录状态下会自动拦截并跳转至 `/login`，输入 `ADMIN_PASSWORD` 解锁后即可进入 `/dashboard`。

---

## 环境变量说明

所有鉴权相关变量均为**纯服务端运行时变量**（无 `NEXT_PUBLIC_` 前缀），不会在构建阶段被内联进前端产物，确保同一份构建镜像可在不同部署环境中动态注入密码：

| 变量名               |  必填  |  默认值  | 说明                                                                                                                |
| :------------------- | :----: | :------: | :------------------------------------------------------------------------------------------------------------------ |
| `ADMIN_PASSWORD`     | **是** |    无    | 初始管理员登录密码。仅知晓该密码的用户可登入系统。修改该密码后，所有已签发的旧会话会自动失效。                      |
| `AUTH_SECRET`        |   否   | 自动派生 | 额外的会话 HMAC 签名密钥盐值。不设置时默认基于 `ADMIN_PASSWORD` 派生签名密钥。                                      |
| `AUTH_COOKIE_SECURE` |   否   | `false`  | 是否为会话 Cookie 开启 `Secure` 属性。局域网 HTTP IP 直连时保持 `false`；若部署在 HTTPS 反向代理后建议设为 `true`。 |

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

由于 `ADMIN_PASSWORD` 在服务端**请求运行时**动态读取（而非 `next build` 编译期写死），你可以通过以下任意方式注入密码：

### 1. Docker 容器部署

构建好的镜像在启动容器时通过 `-e` 或 `docker-compose.yml` 传入运行时环境变量即可：

```bash
docker run -d \
  -p 3000:3000 \
  -e ADMIN_PASSWORD="your-production-password" \
  home-network-configuration:latest
```

### 2. GitHub Actions CI/CD 一键部署

在 GitHub 仓库的 **Settings → Secrets and variables → Actions → Secrets** 中新增 Repository Secret：

- Name: `ADMIN_PASSWORD`
- Secret: `<你的管理员密码>`

在 GitHub Actions 工作流（`.github/workflows/deploy.yml`）中引用该 Secret 注入到目标云服务或容器运行环境：

```yaml
# 示例：在部署步骤中将 GitHub Secret 传递给云平台或远程容器
- name: Deploy Application
  env:
    ADMIN_PASSWORD: ${{ secrets.ADMIN_PASSWORD }}
  run: |
    # 例如传入 docker run / docker compose / 云平台 CLI 环境变量
    echo "Injecting ADMIN_PASSWORD at runtime..."
```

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
