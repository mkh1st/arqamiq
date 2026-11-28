'use client';

import { RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';

export function OfflineRetryButton({ label }: { label: string }) {
  return (
    <Button
      type="button"
      size="lg"
      data-testid="offline-retry-button"
      onClick={() => window.location.reload()}
      className="min-h-12 w-full text-base"
    >
      <RefreshCw aria-hidden="true" className="size-4 shrink-0" />
      <span>{label}</span>
    </Button>
  );
}
