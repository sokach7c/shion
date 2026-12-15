# Shion API

Shion 主控后端，采用 Python 3.12+、FastAPI、SQLAlchemy 2、Alembic 与 uv；默认使用 SQLite，同时支持 PostgreSQL 18。单进程、单副本运行。整体部署与协作规范见 [根 README](../README.md) 与 [AGENTS.md](../AGENTS.md)。

## 本地配置与启动

```sh
uv sync --locked
cp -n .env.example .env
chmod 600 .env
# 编辑 .env，填写至少 32 个随机字符的 SHION_SECRET_KEY（默认 SQLite；已有数据禁止更换密钥）
uv run python run.py
```

- **配置加载（`pydantic-settings` + `.env`）**：所有配置项由 `app/core/config.py` 中的 `EnvSettings` 定义；`--env-file` > `SHION_ENV_FILE` > 当前目录/上级目录/后端目录 `.env`（未找到文件时直接读取进程环境变量）。进程环境变量优先级高于 `.env`。普通相对路径以 `.env` 所在目录（纯环境变量模式下以当前工作目录）为基准，`SHION_SQLITE_PATH` 相对路径以 `SHION_DATA_DIR` 为基准。
- **核心环境变量**：`SHION_SECRET_KEY`（必填，≥32 字符）、`SHION_SERVER_LISTEN` / `SHION_SERVER_PORT`、`SHION_ROUTE_PREFIX`、`SHION_DATA_DIR`、`SHION_TRUSTED_PROXIES`（逗号分隔或 JSON 数组）、`SHION_DATABASE_TYPE`（`sqlite` / `postgresql`）、`SHION_SQLITE_PATH`、`POSTGRES_HOST/PORT/DB/USER/PASSWORD/SSLMODE/SSLROOTCERT`、`SHION_LOG_*`、`SHION_WORKER_ID`、`SHION_REQUIRE_UI=1`、`TZ`（默认 `Asia/Shanghai`，业务时间均存 UTC 毫秒文本）。未设置 `SHION_DATABASE_TYPE` 时，任意非空 `POSTGRES_*` 会自动切换为 PostgreSQL。
- **首次启动与重置**：完成迁移后，主控自动创建内置管理员 `admin`。初始随机密码仅在创建成功时输出到控制台（Docker 部署可运行 `docker compose logs shion`）和 `logs/shion.log`。登录后修改密码并在系统设置中配置公共地址。执行 `uv run python run.py --reset-admin` 可重置密码并撤销该账号的会话，重置密码仅写入受限日志文件。
- **前端与门户托管**：自动托管统一构建的 `../shion-ui/dist/`（控制台挂载在 `/<route_prefix>/`，免密订阅门户挂载在 `/portal/` 并由后端重写静态路径，不向订阅端暴露 `route_prefix`）；未构建时跳过，设置 `SHION_REQUIRE_UI=1` 时缺失将阻止启动。
- **主控伪装与单端口**：默认单端口 `server.port: 29880`（同端口复用 HTTP/HTTPS）；配置 `server.route_prefix` 后，根路径 `/` 直接返回独立单文件伪装页 `app/resources/camouflage.html`（OpenAI 兼容的 AI 接口服务站点，自包含、无外部资源），`/v1/*` 按 OpenAI 兼容接口应答（OPTIONS 预检 204，无 Key 或格式不符 401，未知路由 404，`sk-` Key 恒为 429 `insufficient_quota`），真实主控及 API 位于 `/<route_prefix>/`（12–64 位），其余未授权路径返回 404；根路径公共入口（`/s/`、`/portal/` 与门户接口）的错误与未认证响应统一替换为同一个 404（`app/core/portal.py` 的 `send_not_found`）。

## 核心能力与接口前缀

所有管理接口位于 `/api/v1`（配置 `server.route_prefix` 后为 `/<route_prefix>/api/v1`），健康检查为本机回环专用的 `GET /_shion_health`（外部请求返回 404）。成败由 HTTP 状态表达：成功响应为 `{data: ...}`，错误响应为 `{msg, error_code}`；单个请求体上限 32 MiB、读取超时 15 秒；雪花 ID 以十进制字符串传输。

| 领域 | 主要路由前缀 |
| --- | --- |
| 认证与用户 | `/auth/*`、`/profile/*`、`/users/*` |
| 客户端与 Agent | `/clients/*`、`/agent-releases/*`、`/remote/*`（安装脚本、WS/HTTP 加密通道、探针与 Xray 同步） |
| Xray 与资源 | `/clients/{client_id}/xray/*`、`/clients/{client_id}/warp/*`、`/external-nodes/*`、`/geodata/*` |
| 监控与告警 | `/monitoring/*`、`/alerts/*` |
| 证书与伪装站 | `/certificates/*`、`/fake-sites/*`、`/clients/{client_id}/fake-site` |
| 套餐、订阅与 Clash | `/plans/*`、`/my-subscription/*`、`/portal/*`、`/clash/*`、`/s/*`（短链） |
| 系统与运维 | `/settings/*`、`/backups/*`、`/logs/*`、`/tasks/*`、`/notifications/deliveries` |

## 安全与数据约定

- **会话与 CSRF**：浏览器使用 HttpOnly `shion_session` Cookie；登录/退出与写操作校验同源与 `X-Shion-Request: 1`，已登录写操作额外校验内存 `X-CSRF-Token`；门户会话与控制台完全隔离。
- **加密存储**：仅凭据类字段（接入/门户/订阅 Token、私钥与证书材料、DNS/存储/通知渠道凭据、节点与内核配置）经 ORM 按用途以 `shion:v1:` Vault 加密；设置中的密钥字段（schema 标记 `repr=False`）单独存入加密的 `settings.secret`，其余设置、审计、通知与回执明文保存（写入前已按白名单脱敏）。密码使用 scrypt，会话仅存 SHA-256 摘要。
- **数据库迁移**：当前已压缩为基线 `0001_initial_schema`（由 `uv run alembic -x baseline=true revision --sql --rev-id 0001_initial_schema` 从 ORM 生成），之后的结构变更按序追加迁移，无物理外键；写事务通过 `Database.session(write=True, lock_key=...)` 在 SQLite（`BEGIN IMMEDIATE`）与 PostgreSQL（事务级 advisory lock）上保持一致隔离。
- **备份恢复**：备份需提供独立口令（12–256 个字符，至少 6 种不同字符），离线命令交互读取。先停止主控，再离线恢复 SQLite 或 PostgreSQL。PostgreSQL 需另行配置连接密码并使用 `pg_restore` 将 `postgresql.dump` 导入空库。口令加密 `.shionbak`（AES-GCM + scrypt），恢复命令只解包到不存在的新目录：

```sh
uv run python -m app.services.system.backups backup.shionbak restored-dir
```

## 验证命令

```sh
uv run ruff check . && uv run ruff format --check .
uv run basedpyright
uv run pytest -q
uv run alembic upgrade head --sql > /dev/null
uv run alembic -x dialect=postgresql upgrade head --sql > /dev/null
```

### 订阅短链与独立域名

个人订阅与 Clash 工具订阅统一通过 `GET/HEAD /s/{token}` 直接返回配置。个人订阅默认按 User-Agent 识别 Clash/Mihomo/Stash/Meta 与 sing-box 官方客户端（SFA/SFI/SFM/SFT），其他客户端返回 Base64；可用 `?target=clash`、`?target=singbox` 或 `?target=base64` 指定格式，下载文件追加 `attachment=true`。sing-box 输出 1.14+ 完整 JSON 配置（由同一 Clash 模板翻译：REJECT 分组改为 `reject` 规则、MetaCubeX 规则集换成同名 `.srs`、DNS 与入站使用固定预设），xhttp、mKCP 等 sing-box 不支持的节点会被跳过。

系统设置可填写订阅独立地址；留空使用主控公共地址。独立域名仅提供短链、免密门户和所需静态资源及门户 API，主控域名不再提供短链和门户。两个域名共用单进程、单监听端口，通过 SNI 选择证书；HTTPS 模式须分别选择 SAN 覆盖对应域名的证书，可共用泛域名证书。

个人链接首次获取时生成，Clash 订阅首次读取时生成。个人链接过期后可续期保留地址，刷新外链会使旧凭据失效。


## 伪装站点仓库

在「系统设置 → 伪装站点仓库」配置公开 HTTPS Git 仓库地址及分支 / 标签（默认 `main`），然后点击「立即同步」。支持 GitHub、GitLab、Gitea / Forgejo、Gitee 和以 `.zip` 结尾的公开归档直链；不需要安装 Git，不调用 GitHub API，也不自动定时同步。

仓库根目录包含 `metadata.json`，站点目录包含 `index.html`：

```json
{
  "version": 1,
  "sites": [
    {
      "id": "blog",
      "name": "极简博客",
      "dir": "blog",
      "cover": "cover.webp",
      "category": "博客",
      "description": "个人技术博客静态站点"
    }
  ]
}
```

`id` 必填、唯一，匹配 `[a-z0-9][a-z0-9_-]{0,63}`；`name` 必填，最多 120 字符。`dir` 相对仓库根目录，`cover` 相对站点目录；均不允许绝对路径、`..` 或符号链接。封面可省略或留空，支持 JPEG、PNG、WebP，上限 5 MiB、2500 万像素。`category` 和 `description` 可省略，分别最多 60、500 字符；每个仓库最多 256 个站点。

同步仅下载公开网络地址，归档上限 200 MiB、20000 条目、解压总量 500 MiB。校验成功后切换 `<data_dir>/fake-sites/repo/`；失败保留上次成功的目录。系统设置展示同步时间、归档 SHA256 和失败原因。清空地址停用目录交付，不影响客户端已部署站点。

部署时从站点目录生成确定性 ZIP，排除封面，缓存为 `fake-sites/builds/<digest>.zip`（上限 100 MiB），供 Agent 按现有下载与回执协议安装。同站点的监听 / HTTPS 配置更新不读取仓库；点击「重新部署内容」才会打包当前内容。站点从仓库下架后，客户端保留名称快照和部署摘要，仍可更新配置、启停、移除及自动续签证书。备份包含当前仓库与部署包。

客户端绑定以文本 slug 引用仓库站点；新部署需先配置并同步仓库。
