import {
  BellIcon as Bell,
  ChartLineData01Icon as ChartLine,
  FolderTreeIcon as FolderTree,
  GlobeIcon as Globe,
  LayoutDashboardIcon as LayoutDashboard,
  NetworkIcon as Network,
  PackageIcon as Package,
  Route01Icon as Route,
  RssIcon as Rss,
  Settings02Icon as Settings2,
  ShapesIcon as Shapes,
  ShieldCheckIcon as ShieldCheck,
  UserCogIcon as UserCog,
} from '@hugeicons/core-free-icons';
import { lazy } from 'react';
import { PERMISSIONS } from '@/constants/permissions';
import type { RouteObject } from '@/types/router';
import { lazyLoad } from './components';
import { homeLoader } from './loaders';

const routes: RouteObject[] = [
  {
    // Sends the console root to the account's home page.
    index: true,
    loader: homeLoader,
  },
  {
    path: '/dashboard',
    element: lazyLoad(lazy(() => import('@/pages/dashboard'))),
    handle: {
      title: '仪表盘',
      permission: PERMISSIONS.systemManage,
      menu: {
        icon: LayoutDashboard,
        description: '全局流量、节点健康与续费',
        keywords: 'dashboard overview traffic map 仪表盘 概览 流量 地图',
      },
    },
  },
  {
    path: '/analytics',
    element: lazyLoad(lazy(() => import('@/pages/analytics'))),
    handle: {
      title: '数据分析',
      permission: PERMISSIONS.systemManage,
      menu: {
        icon: ChartLine,
        description: '客户端资源、网络与 Xray 用量',
        keywords: 'analytics monitoring traffic 数据分析 监控 用户 入站 流量 速度',
      },
    },
  },
  {
    id: 'proxy-management',
    handle: { title: '代理管理', permission: PERMISSIONS.systemManage },
    children: [
      {
        path: '/clients',
        element: lazyLoad(lazy(() => import('@/pages/clients'))),
        handle: {
          title: '客户端管理',
          menu: {
            icon: Network,
            description: '节点服务器、Xray 配置与 Agent',
            keywords: 'clients management 客户端 服务器 管理',
          },
        },
      },
      {
        path: '/plans',
        element: lazyLoad(lazy(() => import('@/pages/plans'))),
        handle: {
          title: '套餐管理',
          menu: {
            icon: Package,
            description: '套餐额度、限速与用户授权',
            keywords: 'plans pricing quota 套餐 用户套餐',
          },
        },
      },
      {
        path: '/user-subscriptions',
        element: lazyLoad(lazy(() => import('@/pages/user-subscriptions'))),
        handle: {
          title: '用户订阅',
          menu: {
            icon: UserCog,
            description: '用户套餐、入站授权、出口与凭据',
            keywords: 'user subscriptions traffic 用户订阅 直绑 凭据 用户流量',
          },
        },
      },
      {
        path: '/nodes',
        element: lazyLoad(lazy(() => import('@/pages/nodes'))),
        handle: {
          title: '外部入站',
          menu: {
            icon: Globe,
            description: '导入、查看与管理外部入站快照',
            keywords: 'nodes inbounds proxies external 外部入站 节点 导入 订阅',
          },
        },
      },
      {
        path: '/certs',
        element: lazyLoad(lazy(() => import('@/pages/certs'))),
        handle: {
          title: '证书管理',
          menu: {
            icon: ShieldCheck,
            description: 'TLS 证书签发与续期',
            keywords: 'certs certificates tls acme ssl 证书',
          },
        },
      },
      {
        // Sets its own title from the server name.
        path: '/clients/:id',
        element: lazyLoad(lazy(() => import('@/pages/clients/detail'))),
      },
    ],
  },
  {
    id: 'online-tools',
    handle: { title: '在线工具', permission: PERMISSIONS.systemManage },
    children: [
      {
        // New and edit share one route; the page decides whether to reload the draft.
        // Sets its own title from the subscription name.
        path: '/clash/editor/:id?',
        element: lazyLoad(lazy(() => import('@/pages/clash/editor'))),
        handle: {
          menu: {
            label: 'Clash 配置生成',
            icon: Route,
            href: '/clash/editor',
            description: '编辑并生成 Clash 配置',
            keywords: 'clash editor config generate 配置 生成',
          },
        },
      },
      {
        path: '/clash',
        element: lazyLoad(lazy(() => import('@/pages/clash/subscriptions'))),
        handle: {
          title: '配置管理',
          menu: {
            icon: Rss,
            description: '已保存的 Clash 配置与订阅发布',
            keywords: 'clash subscriptions configs 配置管理 我的订阅',
          },
        },
      },
      {
        path: '/clash/templates',
        element: lazyLoad(lazy(() => import('@/pages/clash/templates'))),
        handle: {
          title: '模板管理',
          menu: { icon: Shapes, description: 'Clash 配置模板', keywords: 'clash templates 模板' },
        },
      },
      {
        path: '/shared-files',
        element: lazyLoad(lazy(() => import('@/pages/shared-files'))),
        handle: {
          title: '共享配置',
          menu: {
            icon: FolderTree,
            description: '多级目录托管与分享纯文本配置文件',
            keywords: 'shared files config rules 共享 配置 文件 目录',
          },
        },
      },
    ],
  },
  {
    id: 'system-management',
    handle: { title: '系统管理' },
    children: [
      {
        path: '/system/alerts',
        element: lazyLoad(lazy(() => import('@/pages/alerts'))),
        handle: {
          title: '告警配置',
          permission: PERMISSIONS.systemManage,
          menu: { icon: Bell, description: '告警规则与进行中的告警', keywords: 'alerts rules 告警 规则 通知' },
        },
      },

      {
        path: '/users',
        element: lazyLoad(lazy(() => import('@/pages/users'))),
        handle: {
          title: '用户管理',
          permission: PERMISSIONS.usersManage,
          menu: {
            icon: UserCog,
            description: '账号、权限与套餐分配',
            keywords: 'users accounts admin 用户 账号 管理员',
          },
        },
      },
      {
        path: '/system/audit',
        element: lazyLoad(lazy(() => import('@/pages/audit'))),
        handle: {
          title: '操作审计',
          permission: PERMISSIONS.systemManage,
          menu: { icon: ShieldCheck, description: '管理操作记录', keywords: 'audit 操作 审计 日志' },
        },
      },
      {
        path: '/system/settings',
        element: lazyLoad(lazy(() => import('@/pages/settings'))),
        handle: {
          title: '系统设置',
          permission: PERMISSIONS.systemManage,
          menu: {
            icon: Settings2,
            description: '公网地址、通知与存储',
            keywords: 'settings system geo s3 storage 系统 设置 存储',
          },
        },
      },
    ],
  },
];
/** Account pages render outside the console layout but share navigation metadata. */
export const userRoutes: RouteObject[] = [
  {
    path: '/my-subscription',
    element: lazyLoad(lazy(() => import('@/pages/my-subscription'))),
    handle: { title: '我的订阅', permission: PERMISSIONS.profileView },
  },
  {
    path: '/profile',
    element: lazyLoad(
      lazy(() => import('@/pages/profile')),
      'screen',
    ),
    handle: { title: '个人资料', permission: PERMISSIONS.profileView },
  },
];
export default routes;
