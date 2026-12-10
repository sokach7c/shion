import { Badge } from '@/components/ui/badge';

/** Proxy protocol name as a small uppercase pill. */
export function ProtocolBadge({ type, className }: { type: string | undefined; className?: string }) {
  return (
    <Badge variant="secondary" className={className ? `font-mono ${className}` : 'font-mono'}>
      {(type || 'unknown').toUpperCase()}
    </Badge>
  );
}
