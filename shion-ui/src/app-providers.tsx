import { QueryClientProvider } from '@tanstack/react-query';
import { ThemeProvider } from 'next-themes';
import type { ReactNode } from 'react';
import { ConfirmDialogHost } from '@/components/feedback/confirmation-service';
import { ToastProvider } from '@/components/ui/toast';
import { queryClient } from '@/lib/query-client';

/** 控制台与订阅门户共用的全局 Provider：查询缓存、主题、提示与确认框宿主。 */
export function AppProviders({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider
        attribute="data-theme"
        defaultTheme="system"
        enableSystem
        storageKey="theme"
        disableTransitionOnChange
      >
        <ToastProvider>
          {children}
          <ConfirmDialogHost />
        </ToastProvider>
      </ThemeProvider>
    </QueryClientProvider>
  );
}
