// shadcn/ui Input (new-york style): 48px tall, 16px text so iOS does not zoom (AGENT_SKILLS section 4).
import * as React from 'react';
import { cn } from '@/lib/utils';

export function Input({ className, type = 'text', ...props }: React.ComponentProps<'input'>) {
  return (
    <input
      type={type}
      className={cn(
        'h-12 w-full rounded-lg border border-slate-300 bg-white px-3 text-base text-slate-900 placeholder:text-slate-400',
        'focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-slate-900',
        'aria-[invalid=true]:border-rose-600 disabled:cursor-not-allowed disabled:opacity-50',
        className,
      )}
      {...props}
    />
  );
}
