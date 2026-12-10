import { APP_TITLE } from '@/constants/app';

/** Sets the browser tab title as "<page> · <app>". */
export function setDocumentTitle(title?: string) {
  document.title = title ? `${title} · ${APP_TITLE}` : APP_TITLE;
}
