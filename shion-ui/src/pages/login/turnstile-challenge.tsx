import { useEffect, useRef, useState } from 'react';
import { LoadingText } from '@/components/feedback/loading';
import { Button } from '@/components/ui/button';

type Turnstile = {
  render: (
    container: HTMLElement,
    options: {
      sitekey: string;
      action: string;
      theme: 'auto';
      size: 'flexible';
      'response-field': false;
      callback: (token: string) => void;
      'error-callback': () => void;
      'expired-callback': () => void;
      'timeout-callback': () => void;
    },
  ) => string | undefined;
  remove: (id: string) => void;
};

declare global {
  interface Window {
    turnstile?: Turnstile;
    shionTurnstileReady?: () => void;
  }
}

let loading: Promise<Turnstile> | undefined;

function loadTurnstile(): Promise<Turnstile> {
  if (loading) return loading;
  if (window.turnstile) return Promise.resolve(window.turnstile);
  loading = new Promise<Turnstile>((resolve, reject) => {
    const script = document.createElement('script');
    let settled = false;
    const fail = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      script.remove();
      delete window.shionTurnstileReady;
      reject(new Error('人机校验加载失败，请检查网络后重试。'));
    };
    const timer = window.setTimeout(fail, 15000);
    window.shionTurnstileReady = () => {
      if (settled) return;
      if (!window.turnstile) return fail();
      settled = true;
      clearTimeout(timer);
      delete window.shionTurnstileReady;
      resolve(window.turnstile);
    };
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=shionTurnstileReady';
    script.async = true;
    script.onerror = fail;
    document.head.append(script);
  }).catch((error: unknown) => {
    loading = undefined;
    throw error;
  });
  return loading;
}

export function TurnstileChallenge({
  siteKey,
  action,
  attempt,
  onToken,
}: {
  siteKey: string;
  action: string;
  attempt: number;
  onToken: (token: string) => void;
}) {
  const container = useRef<HTMLDivElement>(null);
  const [retry, setRetry] = useState(0);
  const [pending, setPending] = useState(true);
  const [message, setMessage] = useState('');

  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` / `retry` re-render the widget on demand.
  useEffect(() => {
    let disposed = false;
    let widget: string | undefined;
    let api: Turnstile | undefined;
    setPending(true);
    setMessage('');
    onToken('');
    const invalidate = (text: string) => {
      if (disposed) return;
      onToken('');
      setPending(false);
      setMessage(text);
    };
    void loadTurnstile()
      .then((loaded) => {
        if (disposed || !container.current) return;
        api = loaded;
        widget = loaded.render(container.current, {
          sitekey: siteKey,
          action,
          theme: 'auto',
          size: 'flexible',
          'response-field': false,
          callback: (token) => {
            if (disposed) return;
            onToken(token);
            setPending(false);
            setMessage('');
          },
          'error-callback': () => invalidate('人机校验未完成，请重试。'),
          'expired-callback': () => invalidate('人机校验已过期，请重新校验。'),
          'timeout-callback': () => invalidate('人机校验超时，请重试。'),
        });
        if (widget === undefined) throw new Error('Turnstile unavailable');
        setPending(false);
      })
      .catch(() => invalidate('人机校验加载失败，请检查网络后重试。'));
    return () => {
      disposed = true;
      onToken('');
      if (api && widget !== undefined) api.remove(widget);
    };
  }, [siteKey, action, attempt, retry, onToken]);

  return (
    <fieldset className="flex min-w-0 flex-col gap-2">
      <legend className="sr-only">人机校验</legend>
      {pending && <LoadingText>正在加载人机校验…</LoadingText>}
      <div ref={container} />
      {message && (
        <div role="alert" className="text-12 text-rose">
          {message}
          <Button type="button" variant="ghost" size="sm" onClick={() => setRetry((value) => value + 1)}>
            重新校验
          </Button>
        </div>
      )}
    </fieldset>
  );
}
