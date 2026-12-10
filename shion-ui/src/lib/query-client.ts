import { MutationCache, QueryClient } from '@tanstack/react-query';
import { toast } from '@/components/ui/toast';
import { errorMessage, isAbortError } from '@/utils/errors';

export const queryClient = new QueryClient({
  // Mutations without their own onError report failures here; aborted requests stay silent.
  mutationCache: new MutationCache({
    onError: (error, _variables, _context, mutation) => {
      if (mutation.options.onError || mutation.options.meta?.inlineError || isAbortError(error)) return;
      toast.error(errorMessage(error));
    },
  }),
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      retry: false,
      refetchOnWindowFocus: false,
    },
  },
});
