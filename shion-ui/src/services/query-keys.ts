/**
 * React Query 键工厂：同一资源的查询、失效与缓存写入共用这里的键，页面不再手写数组。
 * 失效按前缀匹配，层级即语义：`clients.all` 覆盖全部客户端查询，`clients.detail(id)` 覆盖该客户端的
 * Xray、指标历史、日志等子查询。新增查询时在对应资源下登记。
 */
export const queryKeys = {
  loginOptions: ['login-options'] as const,
  userSubscriptions: {
    all: ['user-subscriptions'] as const,
    links: (uid: string) => ['user-subscriptions', 'links', uid] as const,
  },
  portalLink: (uid: string) => ['portal-link', uid] as const,
  monitoring: {
    all: ['monitoring'] as const,
    config: (id: string) => ['monitoring', 'config', id] as const,
    clientHistory: (client: string, range: string, group: string, object?: string) =>
      ['monitoring', 'client-history', client, range, group, object] as const,
    summary: (client: string, range: string) => ['monitoring', 'summary', client, range] as const,
    users: (query: unknown) => ['monitoring', 'users', query] as const,
    history: (client: string, inbound: string, user: string, range: string) =>
      ['monitoring', 'history', client, inbound, user, range] as const,
    userHistory: (user: string, range: string) => ['monitoring', 'user-history', user, range] as const,
    maintenance: ['monitoring', 'maintenance'] as const,
    storage: ['monitoring', 'storage'] as const,
    catalog: ['monitoring', 'catalog'] as const,
  },
  fakeSites: ['fake-sites'] as const,
  fakeSiteRepo: ['fake-site-repo'] as const,
  access: ['system-access'] as const,
  users: ['users'] as const,
  profile: ['profile'] as const,
  audit: (filters: unknown, page: number) => ['audit-logs', filters, page] as const,
  mySubscription: (userId: string | undefined) => ['my-subscription', userId] as const,

  tasks: {
    all: ['tasks'] as const,
    inbox: ['tasks', 'inbox'] as const,
    detail: (id: string | null) => ['tasks', 'detail', id] as const,
  },

  agentReleases: ['agent-releases'] as const,
  tools: ['tools'] as const,

  clients: {
    all: ['clients'] as const,
    toolInspect: (id: string, toolId: string) => ['clients', id, 'tools', 'inspect', toolId] as const,
    toolExecutions: (id: string, toolId?: string) =>
      toolId === undefined
        ? (['clients', id, 'tools', 'executions'] as const)
        : (['clients', id, 'tools', 'executions', toolId] as const),
    toolExecution: (id: string, execId: string) => ['clients', id, 'tools', 'execution', execId] as const,
    latest: (ids: string[]) => ['clients', 'latest', ids] as const,
    trafficAll: ['clients', 'traffic'] as const,
    traffic: (ids: string[]) => ['clients', 'traffic', ids] as const,
    detail: (id: string) => ['clients', id] as const,
    history: (id: string, range: string) => ['clients', id, 'history', range] as const,
    clientTraffic: (id: string) => ['clients', id, 'traffic'] as const,
    trafficRange: (id: string, range: string) => ['clients', id, 'traffic', range] as const,
    events: (id: string, page: number) => ['clients', id, 'events', page] as const,
    agentUpgrade: (id: string) => ['clients', id, 'agent-upgrade'] as const,
    agentUpgradeBatch: (ids: string[]) => ['clients', 'agent-upgrade-batch', ids] as const,
    xray: (id: string) => ['clients', id, 'xray'] as const,
    xrayResources: (id: string, revision = 0) => ['clients', id, 'xray-resources', revision] as const,
    xraySpeed: (id: string, range: string) => ['clients', id, 'xray-speed', range] as const,
    xrayVersions: (id: string, offset: number) => ['clients', id, 'xray-versions', offset] as const,
    xrayVersion: (id: string, version: unknown) => ['clients', id, 'xray-version', version] as const,
    fakeSite: (id: string) => ['clients', id, 'fake-site'] as const,
    warp: (id: string) => ['clients', id, 'warp'] as const,
    logs: (id: string, service?: string) =>
      service === undefined ? (['clients', id, 'logs'] as const) : (['clients', id, 'logs', service] as const),
    logFiles: (id: string) => ['clients', id, 'log-files'] as const,
  },

  xrayMetrics: {
    all: ['xray-metrics'] as const,
    summary: (clientId: string) => ['xray-metrics', clientId] as const,
    history: (clientId: string, inboundId: string, range: string) =>
      ['xray-metrics', clientId, 'history', inboundId, range] as const,
  },

  certificates: {
    all: ['certificates'] as const,
    executions: (certId: string, offset: number) => ['certificates', certId, 'executions', offset] as const,
  },

  sharedFiles: {
    all: ['shared-files'] as const,
    list: ['shared-files', 'list'] as const,
    detail: (id: string | null) => ['shared-files', 'detail', id] as const,
  },
  plans: {
    sourceIPs: (user: string, key: string, after?: string) =>
      ['plans', 'source-ips', user, key, ...(after === undefined ? [] : [after])] as const,
    all: ['plans'] as const,
    relayForwards: ['plans', 'relay-forwards'] as const,
    subscription: (assignmentId: string) => ['plans', 'subscription', assignmentId] as const,
    subscriptionLinks: (assignmentId: string) => ['plans', 'subscription-links', assignmentId] as const,
  },

  externalNodes: ['external-nodes'] as const,

  alerts: {
    metrics: ['alerts', 'metrics'] as const,
    templates: ['alerts', 'templates'] as const,
    rules: ['alerts', 'rules'] as const,
    events: ['alerts', 'events'] as const,
    firing: ['alerts', 'events', 'firing'] as const,
    event: (id: string | null) => ['alerts', 'events', 'detail', id] as const,
    eventList: (status: string, clientId: string, page: number) =>
      ['alerts', 'events', 'list', status, clientId, page] as const,
  },

  settings: {
    history: ['settings', 'history'] as const,
    notifications: ['settings', 'notifications'] as const,
    userSubscription: ['settings', 'user-subscription'] as const,
    metrics: ['settings', 'metrics'] as const,
    networkProbes: ['settings', 'network-probes'] as const,
    storage: ['settings', 'storage'] as const,
    cdn: ['settings', 'cdn'] as const,
    geodata: ['settings', 'geodata', 'settings'] as const,
    geoCatalogue: ['settings', 'geodata', 'catalogue'] as const,
    location: ['settings', 'geodata', 'location'] as const,
    authorization: ['settings', 'xray-authorization'] as const,
    security: ['settings', 'security'] as const,
    turnstile: ['settings', 'turnstile'] as const,
    backups: ['settings', 'backups'] as const,
  },

  clash: {
    myInbounds: (uid: string) => ['clash', 'editor-inbounds', uid] as const,
    meta: ['clash', 'meta'] as const,
    settings: ['clash', 'settings'] as const,
    subscriptions: ['clash', 'subscriptions'] as const,
    subscription: (id: string | null | undefined) => ['clash', 'subscription', id] as const,
    templatesAll: ['clash', 'templates'] as const,
    templates: (tab: 'builtin' | 'mine') => ['clash', 'templates', tab] as const,
    template: (id: string | null | undefined) => ['clash', 'template', id] as const,
    rulesTotal: ['clash', 'rules-total'] as const,
    rulesSearch: (needle: string, type: string) => ['clash', 'rules-search', needle, type] as const,
    editorRules: (query: unknown) => ['clash', 'editor-rules', query] as const,
    editorPreview: (session: unknown, revision: unknown, target: unknown) =>
      ['clash', 'editor-preview', session, revision, target] as const,
    listenerPorts: (dnsYaml: unknown, mixedPort: unknown) =>
      ['clash', 'base-listener-ports', dnsYaml, mixedPort] as const,
  },
};
