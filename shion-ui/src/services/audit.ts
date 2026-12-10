/**
 * 审计操作与对象类型的中文映射。
 * 操作标识与主控 `app/services/identity/audit.py` 保持一致，另含后台自动写入的系统动作。
 */
export const actionLabels: Record<string, string> = {
  'auth.login': '登录账号',
  'auth.logout': '退出登录',
  'setup.initialize': '初始化系统',
  'setup.restore': '从备份恢复系统',

  'profile.update': '修改个人资料',
  'profile.password.update': '修改本人密码',

  'users.create': '创建账号',
  'users.update': '修改账号',
  'users.password.update': '重置账号密码',
  'users.delete': '删除账号',
  'users.portal_link.create': '生成门户链接',
  'users.portal_link.rotate': '轮转门户链接',

  'clients.create': '接入客户端',
  'clients.token.rotate': '轮转客户端接入凭据',
  'clients.machine.unbind': '解除或切换客户端机器绑定',
  'clients.token_conflict.clear': '清除客户端凭据冲突告警',
  'clients.tools.run': '执行客户端实用工具',
  'clients.tools.cancel': '取消客户端实用工具执行',
  'clients.update': '修改客户端',
  'clients.patch': '更新客户端标记',
  'clients.delete': '删除客户端',
  'clients.refresh.post': '刷新客户端状态',
  'clients.installation.create': '获取安装命令',
  'clients.uninstallation.create': '获取卸载命令',
  'clients.agent_upgrade.create': '在线更新 Agent',
  'clients.master_url.update': '迁移主控接入地址',
  'clients.logs.files.create': '清理客户端日志',
  'clients.metrics.display_reset.create': '重置网卡流量展示',
  'clients.xray.versions.create': '保存 Xray 配置',
  'clients.xray.publications.create': '发布 Xray 配置',
  'clients.xray.control.create': '控制 Xray 内核',
  'clients.xray.metrics.display_reset.create': '重置 Xray 流量展示',
  'clients.geodata.download': '立即更新客户端 GEO 数据',
  'clients.warp.draft.create': '生成 WARP 草稿',
  'clients.warp.operations.create': '执行 WARP 操作',
  'clients.warp.reconcile.create': '核对 WARP 状态',
  'clients.fake_site.operation': '执行伪装网站部署操作',
  'clients.fake_site.reconcile': '核对伪装网站状态',
  'clients.ledger_recovery.prepared': '下发账本恢复基线',
  'clients.ledger_recovery.confirmed': '确认账本恢复基线',

  'settings.fake_sites.update': '修改伪装站点仓库',
  'fake_sites.sync.create': '同步伪装站点仓库',

  'external_nodes.import.create': '导入外部入站',
  'external_nodes.patch': '修改外部入站',
  'external_nodes.delete': '删除外部入站',

  'shared_files.create': '创建共享配置文件',
  'shared_files.update': '修改共享配置文件',
  'shared_files.delete': '删除共享配置文件',
  'shared_files.directory.update': '批量切换共享目录可见性',

  'certificates.acme.create': '创建 ACME 证书',
  'certificates.manual.create': '上传手动证书',
  'certificates.self_signed.create': '创建自签名证书',
  'certificates.self_signed.update': '修改自签名证书',
  'certificates.update': '修改证书',
  'certificates.patch': '更新证书设置',
  'certificates.delete': '删除证书',
  'certificates.material.update': '替换证书材料',
  'certificates.issue.create': '签发 / 续期证书',
  'certificates.issue': '自动续期证书',
  'certificates.master.renew': '自动续期主控证书',
  'certificates.deploy.create': '部署证书',
  'certificates.deploy': '自动部署证书',
  'certificates.website_update': '更新伪装网站证书',
  'certificates.deployments.update': '修改证书部署目标',
  'certificates.download.read': '下载证书',
  'certificates.executions.reconcile.create': '核对证书部署结果',
  'certificates.executions.retry_command.create': '重试证书部署命令',
  'certificates.providers.create': '新增 DNS 凭据',
  'certificates.providers.update': '修改 DNS 凭据',
  'certificates.providers.delete': '删除 DNS 凭据',

  'plans.create': '创建套餐',
  'plans.update': '修改套餐',
  'plans.patch': '更新套餐标记',
  'plans.delete': '删除套餐',
  'plans.assign': '分配 / 调整用户套餐',
  'plans.assignments.enabled.update': '启停用户套餐',
  'plans.assignments.renew': '续期用户套餐',
  'plans.assignments.usage.reset': '重置套餐用量',
  'plans.assignments.delete': '移除用户套餐',
  'plans.users.inbounds.update': '配置用户直绑入站',
  'plans.users.inbounds.remove': '移除用户直绑入站',
  'plans.users.credentials.rotate': '轮转用户代理凭据',
  'plans.users.source_ips.release': '解绑用户来源 IP',
  'plans.users.subscription.reset_link': '重置用户订阅链接',
  'plans.users.subscription.renew_link': '续期用户订阅链接',

  'my_subscription.reset_link': '重置个人订阅链接',
  'my_subscription.renew_link': '续期个人订阅链接',

  'clash.settings.update': '修改 Clash 设置',
  'clash.templates.create': '创建 Clash 模板',
  'clash.templates.update': '修改 Clash 模板',
  'clash.templates.delete': '删除 Clash 模板',
  'clash.subscriptions.create': '创建 Clash 订阅',
  'clash.subscriptions.update': '修改 Clash 订阅',
  'clash.subscriptions.delete': '删除 Clash 订阅',
  'clash.subscriptions.refresh': '刷新 Clash 订阅',
  'clash.subscriptions.reset_link': '重置 Clash 订阅链接',
  'clash.auto_refresh': '自动刷新 Clash 订阅',

  'alerts.rules.create': '创建告警规则',
  'alerts.rules.update': '修改告警规则',
  'alerts.rules.delete': '删除告警规则',

  'settings.access.update': '修改公网与订阅域名',
  'settings.update': '修改通知渠道设置',
  'settings.notifications.test.create': '发送测试通知',
  'settings.security.update': '修改登录与外链安全',
  'settings.turnstile.update': '修改 Turnstile 验证',
  'settings.user_subscription.update': '修改用户订阅模板',
  'settings.xray_lease.update': '修改离线授权策略',
  'settings.storage.update': '修改 S3 存储设置',
  'settings.metrics.update': '修改监控采集设置',
  'settings.metrics.probes.update': '修改网络探测目标',
  'settings.metrics.storage.update': '修改监控保留策略',
  'settings.geodata.settings.update': '修改 GEO 数据库设置',
  'settings.geodata.sync.create': '同步 GEO 数据库',
  'settings.agent_updates.update': '修改 Agent 版本检查',
  'agent_releases.check.post': '检查 Agent 新版本',
  'settings.history.update': '修改历史清理策略',

  'backups.create': '创建系统备份',
  'backups.download.read': '下载系统备份',
  'backups.delete': '删除系统备份',
  'tasks.retry.create': '重试后台任务',
  'tasks.cancel': '取消后台任务等待',
};

const xrayControlLabels: Record<string, string> = {
  start: '启动 Xray 内核',
  stop: '停止 Xray 内核',
  restart: '重启 Xray 内核',
  sync: '强制同步 Xray 授权',
};

const certDownloadLabels: Record<string, string> = {
  bundle: '下载证书压缩包',
  fullchain: '下载完整证书链',
  'private-key': '下载证书私钥',
};

/** 操作显示名称；按 `details.action` / `details.kind` 细分具体子动作。 */
export function actionLabel(action: string, details?: Record<string, unknown> | null) {
  if (action === 'clients.xray.control.create' && typeof details?.action === 'string') {
    return xrayControlLabels[details.action] ?? actionLabels[action];
  }
  if (action === 'certificates.download.read' && typeof details?.kind === 'string') {
    return certDownloadLabels[details.kind] ?? actionLabels[action];
  }

  return actionLabels[action] ?? action;
}

export const resourceLabels: Record<string, string> = {
  setup: '系统初始化',
  sessions: '认证会话',
  users: '账号',
  clients: '客户端',
  'fake-sites': '伪装网站',
  'external-nodes': '外部入站',
  'shared-files': '共享配置',
  certificates: '证书',
  plans: '套餐与订阅',
  my: '个人订阅',
  clash: 'Clash 配置',
  clash_subscriptions: 'Clash 订阅',
  alerts: '告警规则',
  settings: '系统设置',
  monitoring: '监控与采集',
  geodata: 'GEO 数据库',
  'agent-releases': 'Agent 版本',
  backups: '系统备份',
  tasks: '后台任务',
};

export const resourceLabel = (resource: string) => resourceLabels[resource] ?? resource;

/** 操作人显示名称：将系统与未登录请求规范为中文标签。 */
export function actorLabel(name: string, actorId: string | null) {
  if (!actorId) {
    if (!name || name === 'system') return '系统';
    if (name === 'anonymous') return '未登录请求';
  }
  return name || '系统';
}

const actionGroupLabels: Record<string, string> = {
  auth: '认证会话',
  profile: '个人资料',
  users: '账号管理',
  clients: '客户端与 Xray',
  fake_sites: '伪装网站',
  external_nodes: '外部入站',
  shared_files: '共享配置',
  certificates: '证书管理',
  plans: '套餐与用户订阅',
  my_subscription: '个人订阅',
  clash: 'Clash 配置',
  alerts: '告警规则',
  settings: '系统设置',
  agent_releases: 'Agent 版本',
  backups: '系统备份',
  tasks: '后台任务',
};

/** 操作筛选项，按功能区域分组，组内保持登记顺序。 */
export const actionGroups = Object.entries(actionLabels).reduce<
  { key: string; label: string; options: { value: string; label: string }[] }[]
>((groups, [value, label]) => {
  const key = value.split('.')[0];
  let group = groups.find((g) => g.key === key);
  if (!group) {
    group = { key, label: actionGroupLabels[key] ?? resourceLabel(key), options: [] };
    groups.push(group);
  }
  group.options.push({ value, label });
  return groups;
}, []);
