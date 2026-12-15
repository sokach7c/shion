# Shion

Shion 是一套自托管客户端与代理服务管理平台，提供 Xray 配置发布、监控告警、证书、伪装站、WARP、套餐账本、用户订阅（Clash / sing-box / Base64，按客户端自动识别）和 Clash 配置管理。

## 仓库组成

- [shion-api](shion-api/README.md)：Python 3.12+ / FastAPI 主控，默认 SQLite，生产 Compose 支持 PostgreSQL 18 与 SQLite。
- [shion-ui](shion-ui/README.md)：React 19 控制台与独立会话订阅门户（`/my-subscription`、`/portal/?token=...`）。

节点代理 `shion-agent` 位于独立的同级仓库 `shion-agent` 中单独构建与发布；开发规范与验证约定见 [AGENTS.md](AGENTS.md)。

## Docker Compose 快速部署

需要 Docker Engine / Desktop、Compose v2 与 bash（部署机无需 Python）。

```sh
# 源码目录：先构建本地镜像再初始化并启动
scripts/build-image.sh                   # 构建本地镜像 shion:dev
scripts/setup.sh
sed -i 's|^SHION_IMAGE=.*|SHION_IMAGE=shion:dev|' .env
docker compose up -d
```

如使用发布包（`shion.zip`，不携带版本号），先用同一 Release 附带的 `shion.zip.sha256` 校验（`sha256sum -c`），解压进入 `shion/` 后执行 `./setup.sh` 交互式选择数据库（PostgreSQL 18 或 SQLite）、单端口映射与主控随机路由后缀（默认镜像为 `sokacho/shion:latest`），再运行 `./start.sh --pull`。日常启停使用 `./start.sh` / `./stop.sh`；安全升级直接执行 `./upgrade.sh`（先拉取镜像、自动创建数据库快照、等待健康检查并在失败时自动回滚；支持 `./upgrade.sh --version X.Y.Z` 固定版本与 `./upgrade.sh --rollback` 一键回滚）。

- **单端口映射**：默认宿主机 `29880 → 29880`；关闭内置 HTTPS 时监听 HTTP，开启后同一端口切换为 HTTPS。
- **主控伪装与随机路由后缀**：`setup.sh` 自动生成随机 `SHION_ROUTE_PREFIX` 写入 `.env`。根路径 `/` 伪装为 OpenAI 兼容的 AI 接口服务站点（介绍、模型价格、接入文档与仅限邀请的登录，页面内的 Key 检测直接请求下方的诱饵接口），`/v1/*` 按 OpenAI 兼容接口应答（无 Key 或 Key 格式不符 401、未知路由 404、`sk-` Key 恒为 429 额度耗尽），真实主控位于 `/<route_prefix>/`（12–64 位），其他未授权端点一律返回 404。订阅短链 `/s/` 与免密门户 `/portal/` 保留在根路径；伪装开启（或命中独立订阅域名）时，这些入口的任何错误、限流与未认证的门户接口响应都统一为与未知路径逐字节一致的 404。独立订阅域名须使用只覆盖自身的独立证书：与主控共用或互相覆盖（含泛域名）的证书会在保存时被拒绝，否则任何拿到订阅链接的人都能从证书读出主控域名；两者同属一个主域或订阅域未启用 HTTPS 时，系统设置会给出风险提示。
- **初始凭据**：`setup.sh` 生成 `0600` 权限的 `.env`（包含默认 `:latest` 镜像、随机 `SHION_SECRET_KEY`、`SHION_ROUTE_PREFIX` 与 `POSTGRES_PASSWORD`）；重复运行保留已有配置，已有数据却缺失 `.env` 时拒绝覆盖。首次启动时，主控自动创建内置管理员 `admin`，生成随机初始密码。通过控制台、`docker compose logs shion` 或 `logs/shion.log` 查看初始凭据，后续启动沿用已有账号。打开真实主控地址登录，修改密码并在系统设置中填写公共地址。
- **数据库**：Compose 显式通过 `SHION_DATABASE_TYPE=postgresql` 连接内部 PostgreSQL 18，持久化目录统一位于 `data/`（PostgreSQL 数据位于 `data/postgres/`）与 `logs/`。**已有加密数据禁止替换 `SHION_SECRET_KEY`。**

## 本地开发

```sh
# 1. 启动主控（默认 SQLite，无需 PostgreSQL）
cp -n .env.example .env && chmod 600 .env
# 在 .env 中设置 SHION_DATABASE_TYPE=sqlite 与至少 32 字符随机 SHION_SECRET_KEY，再启动：
cd shion-api && uv sync --locked && uv run python run.py

# 2. 启动前端（Node 24 / pnpm 10.28.2，代理 /api/v1 -> http://localhost:29880）
cd shion-ui && pnpm install --frozen-lockfile && pnpm dev
```

各端详细配置、接口与构建说明见对应子项目 README。

## 常用运维命令

### HTTPS 与健康检查

在控制台「系统设置 → 公共地址与 HTTPS」配置外部可达的公共地址并绑定域名匹配的受管证书即可启用内置 HTTPS（同一监听端口 `29880` 自动切换为 HTTPS）；容器健康检查仅通过本机回环探测 `/_shion_health`（外部访问 `/_shion_health` 恒返回 404）。

### 重置内置管理员密码

```sh
docker compose run --rm --no-deps shion python /app/shion-api/run.py --reset-admin
# 本地开发：cd shion-api && uv run python run.py --reset-admin
```

新密码写入 `logs/shion.log`，同时撤销原会话。

### 备份与恢复（`.shionbak`）

备份（`.shionbak`）需用户提供独立口令（12–256 个字符，至少 6 种不同字符），请与文件分开保存；旧明文包不能直接导入。SQLite 和 PostgreSQL 均使用离线命令恢复。CLI 交互读取口令，归档不含数据库连接密码，需在目标环境重新配置。

在控制台备份页创建并下载口令加密归档（SQLite 使用在线快照，PG 使用镜像内 `pg_dump` 18）。恢复前先停主控，将归档放入 `recovery/` 并解密到尚不存在的目标目录（默认沿用备份中的节点号，可用 `--worker-id` 指定 0–1023 范围内的节点号）：

```sh
docker compose stop shion
docker compose run --rm --no-deps -it -v "$PWD/recovery:/recovery" shion \
  python -m app.services.system.backups /recovery/archive.shionbak /recovery/restored
```

按恢复目录内容导入 `postgresql.dump`（`pg_restore --no-owner --no-acl`）或还原 SQLite 快照及 `data/`，核对恢复生成的 `.env`（尤其是 `SHION_SECRET_KEY`）后再启动。

## 构建镜像、发布包与 CI

```sh
scripts/build-image.sh [0.0.1] [--tag NAME] [--platform linux/arm64]   # 本地构建并 --load（不推送）
scripts/build-release.sh [--output DIR] [--image-repo REPO]            # dist/shion.zip 与 .sha256（无版本号，镜像 :latest，可复现）
scripts/build-release.sh test [--image-repo REPO]                      # 刷新 dev_test/ 测试部署模板（保留数据与 .env）
```

- **工作流（Docker 与 Release 拆分）**：
  - [docker.yml](.github/workflows/docker.yml)：推送版本 tag（形如 `v1.1.1`）时运行，tag 去掉前缀 `v` 后作为版本号，在 `release` 环境中构建并推送多架构镜像 `DOCKER_REPO:<版本>` 与 `DOCKER_REPO:latest`。**打 tag 前须在本地通过 `./scripts/check.sh`**（镜像冒烟测试另用 `./scripts/check.sh image`）。
  - [release.yml](.github/workflows/release.yml)：手动触发（`workflow_dispatch`），构建不带版本号的部署包 `shion.zip` 与 `shion.zip.sha256`（镜像固定为 `DOCKER_REPO:latest`），发布或更新滚动 `latest` GitHub Release。
- **需在 GitHub 设置的项**：Environment `release` 中配置变量 `DOCKER_REPO`（完整的 `命名空间/仓库名`）与密钥 `DOCKER_USERNAME`、`DOCKER_TOKEN`。
