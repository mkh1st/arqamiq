import { AlertTriangle, Inbox, RefreshCw } from 'lucide-react';
import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

export function SkeletonLine({ className }: { className?: string }) {
  return <div aria-hidden="true" className={cn('h-4 skeleton-placeholder rounded-md bg-slate-200', className)} />;
}

export function SkeletonList({ count = 3, label }: { count?: number; label: string }) {
  return (
    <div role="status" aria-busy="true" aria-label={label} data-testid="skeleton-list" className="flex flex-col gap-3">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="flex items-center gap-3 rounded-xl border border-slate-200 bg-white p-4">
          <div aria-hidden="true" className="size-10 shrink-0 skeleton-placeholder rounded-full bg-slate-200" />
          <div className="flex flex-1 flex-col gap-2">
            <SkeletonLine className="w-2/3" />
            <SkeletonLine className="h-3 w-1/3" />
          </div>
          <SkeletonLine className="h-5 w-16 shrink-0" />
        </div>
      ))}
    </div>
  );
}

export interface EmptyStateProps {
  title: string;
  description?: string;
  icon?: ReactNode;
  action?: ReactNode;
  className?: string;
}

export function EmptyState({ title, description, icon, action, className }: EmptyStateProps) {
  return (
    <div
      data-testid="empty-state"
      className={cn(
        'flex flex-col items-center gap-3 rounded-2xl border border-dashed border-slate-300 bg-slate-50/70 px-6 py-8 text-center',
        className,
      )}
    >
      <div className="flex size-12 items-center justify-center rounded-full bg-brand-soft text-brand">
        {icon ?? <Inbox aria-hidden="true" className="size-6" />}
      </div>
      <div className="flex flex-col gap-1">
        <p className="text-base font-semibold text-slate-900">{title}</p>
        {description && <p className="text-sm text-slate-600">{description}</p>}
      </div>
      {action && <div className="mt-1">{action}</div>}
    </div>
  );
}

export interface ErrorStateProps {
  title: string;
  message?: string;
  retryLabel?: string;
  onRetry?: () => void;
  className?: string;
}

export function ErrorState({ title, message, retryLabel, onRetry, className }: ErrorStateProps) {
  return (
    <div
      role="alert"
      data-testid="error-state"
      className={cn('flex flex-col gap-3 rounded-2xl border border-rose-200 bg-rose-50 p-4 text-rose-900', className)}
    >
      <div className="flex items-start gap-3">
        <AlertTriangle aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-expense" />
        <div className="min-w-0 flex-1">
          <p className="text-base font-semibold">{title}</p>
          {message && <p className="mt-0.5 text-sm text-rose-800">{message}</p>}
        </div>
      </div>
      {onRetry && retryLabel && (
        <Button type="button" variant="outline" size="lg" onClick={onRetry} className="w-full border-rose-300 text-rose-900 hover:bg-rose-100 sm:w-auto">
          <RefreshCw aria-hidden="true" className="size-4" />
          <span>{retryLabel}</span>
        </Button>
      )}
    </div>
  );
}
