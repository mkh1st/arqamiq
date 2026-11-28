'use client';

import { useActionState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { setAdminTenantStatusAction, type TenantStatusResult } from '@/server/admin/actions';

export function TenantStatusForm({ id, status }: { id: string; status: 'active' | 'suspended' }) {
  const t = useTranslations('adminConsole');
  const [result, action, pending] = useActionState<TenantStatusResult | null, FormData>(setAdminTenantStatusAction, null);
  return (
    <form action={action} className="space-y-2">
      <input name="id" type="hidden" value={id} />
      <input name="expected" type="hidden" value={status} />
      <Button type="submit" variant={status === 'active' ? 'outline' : 'default'} disabled={pending} className="h-12">
        {t(status === 'active' ? 'suspend' : 'unsuspend')}
      </Button>
      <div aria-live="polite" className="text-sm text-red-800">{result && !result.ok && t(`errors.${result.code}`)}</div>
    </form>
  );
}
