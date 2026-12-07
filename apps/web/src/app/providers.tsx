import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MotionConfig } from 'motion/react';
import { useEffect, useState, type ReactNode } from 'react';
import { Toaster } from '@/components/ui/sonner';
import { TooltipProvider } from '@/components/ui/tooltip';
import { meQueryKey } from '@/features/auth/api';
import { setUnauthorizedHandler } from '@/services/http';
import { resolveTheme, useUiStore } from '@/stores/ui';

export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: (failureCount, error) => {
          const status = (error as { response?: { status?: number } }).response?.status;
          // Client errors will not fix themselves; retry network and 5xx once.
          return (status === undefined || status >= 500) && failureCount < 1;
        },
        refetchOnWindowFocus: false,
      },
    },
  });
}

/** Keeps data-theme on <html> in step with the stored preference and the OS setting. */
function ThemeSync() {
  const theme = useUiStore((s) => s.theme);
  useEffect(() => {
    const apply = () => {
      document.documentElement.dataset.theme = resolveTheme(theme);
    };
    apply();
    if (theme !== 'system' || !window.matchMedia) return;
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    media.addEventListener('change', apply);
    return () => media.removeEventListener('change', apply);
  }, [theme]);
  return null;
}

export function Providers({
  children,
  queryClient: provided,
}: {
  children: ReactNode;
  queryClient?: QueryClient;
}) {
  const [queryClient] = useState(() => provided ?? createQueryClient());

  useEffect(() => {
    // A request that is still 401 after a refresh means the session is gone: forget the user,
    // and RequireAuth sends them to /login with the return URL.
    setUnauthorizedHandler(() => queryClient.setQueryData(meQueryKey, null));
    return () => setUnauthorizedHandler(null);
  }, [queryClient]);

  return (
    <QueryClientProvider client={queryClient}>
      <MotionConfig reducedMotion="user">
        <TooltipProvider delayDuration={300}>
          <ThemeSync />
          {children}
          <Toaster position="bottom-right" />
        </TooltipProvider>
      </MotionConfig>
    </QueryClientProvider>
  );
}
