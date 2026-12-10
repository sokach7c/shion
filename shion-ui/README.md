# Shion UI

Shion 前端，采用 React、TypeScript、Vite、Tailwind CSS、Base UI 和 Hugeicons。服务端数据使用 React Query，客户端状态使用 Zustand。部署说明见 [根 README](../README.md)。

## 本地开发

使用与镜像一致的 Node.js 24、pnpm 10。在本目录执行：

```sh
pnpm install --frozen-lockfile
pnpm dev
```

开发服务默认监听 `http://localhost:5173`。先按 [后端说明](../shion-api/README.md) 配置并启动 API；前端直接读写真实后端，没有 Mock 或演示数据回退。

开发代理默认连接 `http://localhost:29880/api/v1`。需要修改时，复制 [`.env.example`](.env.example) 为 `.env.development` 并设置：

```dotenv
VITE_APP_BASE_API=http://localhost:29880/api/v1
VITE_APP_BASE_URL=/
```

| 变量                | 用途                                                                                      |
| ------------------- | ----------------------------------------------------------------------------------------- |
| `VITE_APP_BASE_API` | 仅用于开发代理，默认 `http://localhost:29880/api/v1`；自定义地址必须包含完整后端 API 路径 |
| `VITE_APP_BASE_URL` | 页面路由基础路径，默认 `/`；生产托管时由后端注入 `<meta name="shion-base">` 动态覆盖      |

浏览器固定请求同源 `/api/v1`。[Vite 配置](vite.config.ts) 移除该前缀后转发至完整目标地址，保留 Host 和 Cookie 路径。登录凭据由后端通过 HttpOnly Cookie 管理，CSRF 值只保存在内存中，不将 API 改为跨源直连。

分离开发使用 HTTP 后端；内置 HTTPS 的完整流程通过后端托管的构建页面验证。开发代理保持上游 TLS 证书校验。

## Clash 配置生成

在快捷配置的订阅源区域或高级模式的节点导入区域，点击「选择我的入站」。可以按名称、协议或地址筛选当前账号的套餐与直绑入站，勾选后一次导入。主控在导入时复核授权、发布状态和入口可用性，将所选入站当时的节点配置加入当前草稿。

## Clash 模板编辑

在「在线工具 → 模板管理」新建模板，或在「我的模板」中选择「编辑模板」。在「代理分组」中点击「新建分组」，填写名称并选择分流策略，添加后即可在「分流规则」中使用。可视化模式下，可以浏览和搜索 MetaCubeX/meta-rules-dat 的 GeoSite、GeoIP 规则集，多选后指定代理组。自定义规则支持域名、IP 网段等匹配条件，也可以批量导入。

「源文件」编辑当前模板的 JSON 配置，包括规则、代理组、测速参数和 DNS。切换回可视化模式时主控会校验配置，校验失败可继续修改原文。点击「保存模板」或「创建模板」后，再在 Clash 配置生成器中应用该模板。

## 检查与构建

```sh
node_modules/.bin/tsc -b
node_modules/.bin/biome check .
pnpm build
```

`pnpm build` 包含类型检查与生产构建，输出单一静态产物至 `dist/`（采用相对资源路径 `./`）。后端根据 `server.route_prefix` 在托管控制台时重写资源前缀并注入 `<meta name="shion-base">`；在托管 `/portal/` 订阅门户时重写为 `/portal/` 且不注入主控前缀，并要求有效门户会话才可访问门户页面与静态资源。主控根路径 `/` 的伪装 AI 接口服务站点由后端独立单文件 `shion-api/app/resources/camouflage.html` 直接提供，不参与前端构建。项目不提供独立预览服务；生产构建不使用开发代理。

生产构建读取 `.env.production`，可设置 `VITE_APP_TITLE=Shion` 和 `VITE_APP_BASE_URL=/`，无需设置 `VITE_APP_BASE_API`。环境文件按现有 Git 规则保留在本地；修改开发环境变量后需重启开发服务。

## 代码入口

- `src/pages/`：扁平的一级业务页面、单页 hooks 与页面专属组件（目录结构与导航分组解耦，最大深度 3 层）。
- `src/apis/`：与后端路由 1:1 对应的请求函数与自动生成的 `schema.d.ts`。
- `src/services/`、`src/stores/`：跨页面复用的业务层（`model.ts` 纯类型与函数、`queries.ts` 查询与缓存写操作；区别于只放请求函数的 `src/apis/`）与客户端状态（`stores/layout.ts` 为控制台布局的浮层开关）。
- `src/components/`：不认识业务的通用组件，按职责分 `ui/`、`form/`、`panels/`、`feedback/`、`display/`、`charts/`、`table/`、`motion/`、`code-editor/`。
- `src/features/`：被多个页面共用、需要调用接口或依赖业务层的界面（订阅链接、账号、GEO 选择、监控时间范围等）。
- `src/layout/`、`src/router/`：控制台布局与路由。

复用现有组件、主题与布局密度；查询键统一维护在 `src/services/query-keys.ts`。具体开发及验证边界见 [AGENTS.md](../AGENTS.md)。
