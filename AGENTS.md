# Shion 主控仓库协作规范

本文件是 Shion 主控仓库（`shion-api` + `shion-ui` + 部署脚本）的唯一协作规范（根 `CLAUDE.md` 通过 `@AGENTS.md` 引用，子目录不再单独维护 `AGENTS.md`）。节点代理 `shion-agent` 在同级独立仓库 `../shion-agent/` 中维护。

## 仓库结构

| 目录 | 技术栈与职责 |
| --- | --- |
| `shion-api/` | Python 3.12+、FastAPI、SQLAlchemy、Alembic（基线 `0001_initial_schema`，0.1.0 发布后的结构变更按序追加迁移，不再改写基线）、uv；默认 SQLite，生产 Compose 支持 PostgreSQL 18 / SQLite |
| `shion-ui/` | React 19、TypeScript、Vite 8、pnpm 10、Biome（Lint）+ Prettier（格式化）、Tailwind CSS、Base UI、React Query + Zustand；`pnpm build` 输出 `dist/` |
| `deploy/` / `scripts/` / `.github/` | 容器入口与健康探测；纯 bash 的检查（`check.sh`）、部署初始化（`setup.sh`）、发布包（`build-release.sh`）与本地镜像（`build-image.sh`）脚本；单一 Release 工作流（`v*.*.*` tag 触发发布） |

主控入口 `shion-api/run.py`（装配在 `app/lifecycle.py`、`app/main.py`）。

## 工作边界

- 先读实际代码、测试与工作区现有改动，再做最小必要修改；保留其他协作者未提交变更，不回滚或格式化无关文件。
- 参考仓库只读，禁止修改或带入其运行数据、凭据及嵌套 `.git`。
- 跨端协议改动须同时核对后端 DTO、前端 `src/apis/` 与 Agent 处理器；保持接口与错误码兼容，破坏性变更须说明迁移影响。
- 未获授权不执行 `git commit` / `push`、镜像登录推送或生产部署。
- 交付须明确列出改动、已执行验证与未验证项，不把静态检查表述为真实部署验证。

## 核心工程约定

### 后端（`shion-api`）

- 分层：`api/` 处理 HTTP/依赖/schemas，`services/` 按 9 个业务域组织（`identity`、`fleet`、`xray`、`certificates`、`plans`、`subscription`、`clash`、`observability`、`system`；首参通常 `state`/`db`，状态对象 `<Domain>State`），`parsers/` 为纯无状态代理协议解析库，`core/` 为基础设施，`common/` 为错误与权限，`models/` 与 `schemas/` 分离。
- 路由声明 `ApiResponse[...]`、tags 与权限依赖（集中在 `api/v1/deps.py`）；业务失败抛 `ServiceError`，日志用 `loguru.logger`，写操作接入稳定审计 action（严禁记录密码、Token 或解密正文）。
- 写事务统一 `Database.session(write=True, lock_key=...)`（客户端锁 `client:{cid}`）；SQLite 串行化 `BEGIN IMMEDIATE`，PG 使用事务级 advisory lock，不以 DB 锁替代跨 `await` 领域锁。
- 雪花 BIGINT ID 统一十进制字符串传输；业务时间存 UTC 毫秒文本；禁止物理外键；业务 DTO 用 `snake_case`；schema 变更须同步 ORM、迁移、DTO 与测试，兼容 SQLite 与 PostgreSQL。
- 主控单进程、单副本运行，禁止启用多 Uvicorn worker 或复制已有雪花 worker 状态。

### 前端（`shion-ui`）

- Biome 仅负责 Lint，禁用格式化功能；格式化强制统一使用 Prettier，仅检查或格式化本次修改涉及的文件。

- **目录分层**（依赖只能自上而下：`router`/`layout`/`App` → `pages` → `features` → `components` → `services` → `apis`/`utils`/`lib`）：`pages/<feature>/` 只被路由引用，页面之间不互相导入，跨页面共享的代码提升到 `services/`、`features/` 或 `components/`；只有一个页面使用的组件留在该页面目录内。**页面目录保持扁平**：`pages/<feature>/` 下直接放 `index.tsx` 与各组件、模型、hooks 文件，不再按文件类型建 `components/`、`hooks/`、`model/` 子目录；子目录只用于子路由或业务子区域，不按文件类型划分：目录超过约 12 个文件时按业务子区域收起，根目录保留页面框架与共用文件（约 10 个以内），例如 `clash/editor/{nodes,groups,rules,advanced,state}/`、`clients/agent/`、`clients/detail/{operations,xray}/`、`clients/detail/xray/{inbounds,outbounds,config}/`、`settings/{data,monitoring,operations}/`（与设置页导航分组一致）、`user-subscriptions/plans/`。只被一个文件使用的小模块（约 60 行以内）直接写在使用方文件中；文件名统一 kebab-case。`components/` 只放不认识业务的通用组件，按职责分 `ui/`（Base UI 原语与 `sortable-list`）、`form/`、`panels/`、`feedback/`、`display/`、`charts/`、`table/`、`motion/`、`code-editor/`，禁止导入 `@/features/**`、`@/apis/**` 与业务 `services`（确认框宿主依赖 `stores/confirmation` 除外）；调用接口或依赖业务层、且被多个页面共用的界面放 `features/<业务域>/`（如 `features/subscription/links`、`features/account`）。只在本文件使用的类型与函数不导出。基础层禁止导入 `@/pages/**`（Biome `noRestrictedImports` 强制，组合根懒加载页面需 `biome-ignore` 写明原因）。`services/<x>/` 是前端业务层（区别于只放请求函数的 `apis/`）：`model.ts` 只放类型与纯函数（禁止 React、React Query、`components`、`stores`），查询选项、hooks 与缓存写操作放同目录 `queries.ts`；`stores/` 按文件直接导入（`@/stores/auth` 等），不设 barrel。`lib/` 放框架级单例与第三方封装（`query-client`、`cn`），`utils/` 放无状态工具（部署路径见 `utils/base-path.ts`）。
- 复用现有 Base UI 组件、主题、布局密度与 `src/services/query-keys.ts`；API 固定同源 `/api/v1`。
- 凭据仅由后端 HttpOnly Cookie 管理，禁止写入 `localStorage`；CSRF 值只存内存。
- **接口层**：`src/apis/` 按后端路由模块一对一组织，只放薄请求函数与类型。DTO 优先 `Dto<'Name'>`（`src/apis/dto.ts`），来自 `pnpm gen:api` 生成的 `src/apis/schema.d.ts`（生成文件，禁止手改，已排除 Biome/Prettier）；后端 schema 变更后须重新生成并一并提交。仅在后端类型过松或 UI 需映射模型时保留手写类型，并注释原因。
- **服务端状态**：服务端数据只存 React Query；Zustand 只存本地 UI/草稿状态，禁止再缓存同一份服务端数据。query key 必须挂在所属分组前缀下（如 `['clients', id, ...]`），保证前缀失效能覆盖子查询。
- **写操作**：统一 `useMutation`，忙碌状态用 `isPending`，不再手写 `busy/saving` 标志；无需定制处理时依赖 `queryClient` 的全局 `onError` 提示，不重复 `toast.error`。
- **错误与格式化**：错误文案统一 `errorMessage(e, fallback)`，取消请求用 `isAbortError` 判断且不提示（`src/utils/errors.ts`）；字节/流量/速率统一 `src/utils/format.ts`（`formatBytes`、`formatGiB`、`formatByteRate`、`formatBitRate`，1024 进制），禁止在页面内另写格式化函数。未知值用 `null`，不用 `NaN` 哨兵。
- **组件与 Hooks**：`useExhaustiveDependencies` 已开启，确需省略依赖时用 `biome-ignore` 并写明原因；禁止用 `useEffect` 把 props 同步进 state（改为派生、key 重置或渲染期重置）；已启用 React Compiler，不新增无必要的 `useMemo`/`useCallback`（第三方库需要稳定引用时除外）。页面标题统一由路由 handle 提供，动态标题用 `useDocumentTitle`。单文件一个表单/弹窗，超过约 500 行应拆分；类型与实现同处，仅跨模块共享的类型放 `src/types/`。
- **兼容代码**：项目尚未发布，不保留旧版本兼容逻辑、过渡别名或转发 shim；重组时一次性改写导入。

### Agent（`shion-agent`）

- 遵循现有 manager、context 取消与并发锁规范，后台 goroutine 必须可停止；涉及并发逻辑须补充 `-race` 测试。
- 优雅重启（`restartAgent()`）须在 `syscall.Exec` 前有序停止服务、排空运维任务并 flush SQLite 账本。
- 标准运行路径：二进制 `/usr/local/bin/shion-agent`、配置 `/etc/shion-agent/config.yml`、状态 `/var/lib/shion-agent`、日志 `/var/log/shion-agent`、单元 `shion-agent.service`。

## 配置与安全契约

- **配置与数据库**：`--config` > `SHION_CONFIG`；普通相对路径相对配置目录，SQLite 相对路径相对 `server.data_dir`。`SHION_DATABASE_TYPE` 显式选型，`SHION_SQLITE_PATH` / `POSTGRES_*` 覆盖字段；仅在 YAML 未设 `database.type` 且未设 `SHION_DATABASE_TYPE` 时，存在 `POSTGRES_*` 才自动切到 PG。生产镜像开启 `SHION_REQUIRE_UI=1`。
- **加密与会话**：Vault 使用 `shion:v1:` 用途隔离格式，**已有数据的 `auth.secret_key` 禁止轮换或重新生成**；禁止在服务层重复加密 ORM 加密字段。浏览器使用 HttpOnly `shion_session` + 同源 + `X-Shion-Request: 1` + 写操作 `X-CSRF-Token`；保留 `X-Shion-Session` / `X-Shion-Session-Changed` 与门户会话隔离。
- **Agent 通信与发布**：使用 `securechan-v1` 与 `Authorization: Shion-Proof`。WebSocket 与 HTTP 推送握手须同时下发 v1 签名（旧版 Agent）与签名 v2（WS `signature_v2` 字段、HTTP `X-Key-Exchange-Signature` 头，内容为 `channel.handshake_message`），新版 Agent 只认 v2；HTTP 推送 `handshake: true` 的明文握手只含身份字段且不入库心跳。Agent 对主控文档严格解码，主控新增下发字段须同步 Agent 结构体。Pull 所有 `X-Encrypted: 1` 请求（含 GET 与空体 POST）必须加密信封（空正文加密 `b''`），拒绝同时携带 `X-Key-Exchange` 与 `X-Encrypted: 1`；`User-Agent` 不用于鉴权。发布验签固定公钥 `shion-agent/internal/selfupdate/public-key.txt`，清单域前缀 `"shion-agent-release\n"`。
- **运行态策略**：GEO 按实际配置与授权依赖按需下载和更新（无依赖不自动下载，管理员 force 仍可用）；授权 `offline_action` 支持 `stop` / `keep_running`（默认 `stop`），不绕过账本代次、序号和恢复确认；Xray `applying`/`unknown` 发布可在 `Load()` 与实时 `Notify()` 自愈并核验修订与摘要；WARP/FakeSite 允许重试收敛，不形成永久 `unknown` 锁，WARP license 仅在已注册且 `license_active is True` 时确认成功；证书/GEO 回执按 Snowflake ID 降序保留最新 50 条并持久化 `retired` 水位。
- **敏感文件**：禁止提交 `.env`、`config.yml`、私钥、Token、数据库、日志、`.shionbak` 与构建产物；Docker 上下文与发布包坚持白名单，镜像仓库由 `release` 环境的 `DOCKER_REPO` 指定。源码中的 `setup.sh`、`.env.example` 与 Compose 默认 `sokacho/shion:latest`；发布包由 `build-release.sh` 固定为当期版本 `REPO:X.Y.Z`。
- **CI/CD**：脚本只用 bash（兼容 macOS 自带 bash 3.2：不用 `mapfile`，非 ASCII 文字前的变量写成 `${var}`，空数组用 `${a[@]+"${a[@]}"}`），并须通过 `shellcheck --severity=style`；断言不用 `! cmd`（`set -e` 下不生效），改用 `if cmd; then fail; fi`。工作流保持简单：只有一个 `release.yml`，仅在推送 `vX.Y.Z` tag 时运行（tag 去掉 `v` 即版本号，镜像与发布包仍为 `X.Y.Z`），不在 CI 中运行检查，**打 tag 前须本地通过 `./scripts/check.sh`**；Action 使用主版本标签，不引入 Dependabot 等机器人；默认 `contents: read`，只有 `release` job 可写；发布包附 `.sha256`，同一输入逐字节可复现。只有 Release 工作流推送镜像，`build-image.sh` 仅本地 `--load`。

## 验证命令

按改动范围运行对应检查并清理临时文件（使用临时库与模拟远端，不连生产库、不启动未要求的常驻服务）：

```sh
# 一键本地检查（CI 不再运行检查，打 vX.Y.Z tag 前须通过）
./scripts/check.sh            # 依次执行 api / ui / scripts / deploy
./scripts/check.sh api        # 仅后端（ruff / basedpyright / pytest / SQLite+PG 迁移）
./scripts/check.sh ui         # 仅前端（Biome / Prettier / Vitest / Vite build）
./scripts/check.sh scripts    # 全部 Shell 脚本（含节点内置工具与 Agent 安装脚本）的语法与 shellcheck
./scripts/check.sh deploy     # Compose 模板、发布包与 setup.sh 多场景回归
./scripts/check.sh image      # 本地构建镜像并以 docker compose 冒烟测试（需 Docker）

# 其他常用命令
(cd shion-ui && pnpm gen:api) # 后端 schema 变更后重新生成 src/apis/schema.d.ts（需 uv）
./scripts/build-release.sh test       # 刷新 dev_test/ 测试部署模板（不清理已有数据）
./scripts/build-release.sh 0.0.0      # 生成 dist/shion-0.0.0.zip 与 .sha256（不覆盖已有文件）
./scripts/build-image.sh              # 本地构建 shion:dev 镜像（只 --load，不推送）
```
