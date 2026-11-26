import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

export interface StickyActionBarProps {
  children: ReactNode;
  /** Sits above BottomNav on small screens when inside `/t/[slug]`. Default true. */
  aboveBottomNav?: boolean;
  className?: string;
}

/** Sticky thumb-zone action container anchored to the bottom edge with safe-area padding. */
export function StickyActionBar({ children, aboveBottomNav = true, className }: StickyActionBarProps) {
  return (
    <div
      data-testid="sticky-action-bar"
      className={cn(
        'sticky z-20 -mx-4 border-t border-slate-200 bg-white/95 px-4 pt-3 backdrop-blur pb-[calc(0.75rem+env(safe-area-inset-bottom))] lg:bottom-0',
        aboveBottomNav ? 'bottom-16' : 'bottom-0',
        className,
      )}
    >
      <div className="mx-auto flex max-w-md items-center gap-3">{children}</div>
    </div>
  );
}
