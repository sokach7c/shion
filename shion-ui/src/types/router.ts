import type { IconSvgElement } from '@hugeicons/react';
import type { RouteObject as ReactRouterRouteObject } from 'react-router';
import type { PermissionRequirement } from '@/constants/permissions';

export interface RouteMenu {
  /** Defaults to the route title; supply a label for pages with a dynamic tab title. */
  label?: string;
  icon: IconSvgElement;
  /** Explicit destination for routes with parameters, such as a new editor draft. */
  href?: string;
  keywords?: string;
  /** Short subtitle shown beside the entry in the command palette. */
  description?: string;
  order?: number;
  placement?: 'sidebar' | 'account';
}

export interface NavigationItem {
  href: string;
  label: string;
  icon: IconSvgElement;
  matchPath: string;
  end?: boolean;
  group?: string;
  description?: string;
  keywords: string;
  shortcut?: readonly string[];
  count?: number;
  placement?: 'sidebar' | 'account';
}

export interface NavigationGroup {
  id: string;
  label: string;
  children: NavigationNode[];
}

export type NavigationNode = NavigationItem | NavigationGroup;

export interface RouteHandle {
  /** Tab title; leave out for pages that set their own (e.g. from loaded data). */
  title?: string;
  icon?: IconSvgElement;
  hidden?: boolean;
  /** Visible business navigation is generated only for routes declaring menu metadata. */
  menu?: RouteMenu;
  scroll?: boolean;
  tabId?: string;
  /** Needed to open the page; others see a 403 view inside the console layout. */
  permission?: PermissionRequirement;
}

export type RouteObject = {
  handle?: RouteHandle;
} & ReactRouterRouteObject;
