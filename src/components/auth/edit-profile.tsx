'use client';

import { useTranslations } from 'next-intl';
import { useActionState, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { updateOwnProfileAction, type ProfileState } from '@/server/auth/actions';

export function EditProfile({ name }: { name: string }) {
  const t = useTranslations('me.edit');
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(name);
  const [result, action, pending] = useActionState(async (previous: ProfileState, form: FormData) => {
    const result = await updateOwnProfileAction(previous, form);
    if (result === 'saved') setOpen(false);
    return result;
  }, null);
  return (
    <div className="grid gap-2">
      {!open ? (
        <Button type="button" variant="outline" data-testid="me-edit-profile"
          onClick={() => { setDraft(name); setOpen(true); }}>{t('button')}</Button>
      ) : (
        <form action={action} className="grid gap-3">
          <label className="grid gap-1 text-sm font-medium">
            {t('name')}
            <Input name="name" autoComplete="name" data-testid="me-edit-name" value={draft}
              onChange={(event) => setDraft(event.target.value)} maxLength={100} required />
          </label>
          <div className="grid grid-cols-2 gap-2">
            <Button type="submit" data-testid="me-save-profile" disabled={pending}>{t('save')}</Button>
            <Button type="button" variant="outline" disabled={pending} onClick={() => setOpen(false)}>{t('cancel')}</Button>
          </div>
        </form>
      )}
      {result && (result === 'saved' || open) && (
        <p role={result === 'saved' ? 'status' : 'alert'} className="text-sm">{t(result)}</p>
      )}
    </div>
  );
}
