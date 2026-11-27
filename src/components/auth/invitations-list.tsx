'use client';

import { Check, Mail, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { displayName } from '@/lib/display-name';
import { respondInvitationAction } from '@/server/auth/actions';
import type { PendingInvitationDto } from '@/server/auth/staff';

export function InvitationsList({
  locale,
  initialInvitations,
}: {
  locale: 'bn' | 'en';
  initialInvitations: PendingInvitationDto[];
}) {
  const t = useTranslations('me.invitations');
  const tt = useTranslations('tenant');
  const router = useRouter();
  const [items, setItems] = useState<PendingInvitationDto[]>(initialInvitations);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  if (items.length === 0 && !statusMsg) return null;

  const handleDecision = async (inv: PendingInvitationDto, decision: 'accept' | 'decline') => {
    if (busyId) return;
    setBusyId(inv.membershipId);
    setErrMsg(null);
    setStatusMsg(null);

    const res = await respondInvitationAction(inv.membershipId, decision);
    setBusyId(null);

    if (!res.ok) {
      setErrMsg(t('error'));
      return;
    }

    setItems((prev) => prev.filter((item) => item.membershipId !== inv.membershipId));
    setStatusMsg(decision === 'accept' ? t('accepted') : t('declined'));
    router.refresh();
  };

  return (
    <section data-testid="invitations-section" className="flex flex-col gap-3 rounded-2xl border border-brand/25 bg-brand-soft/40 p-4">
      <div className="flex items-start gap-2.5">
        <Mail aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-brand" />
        <div>
          <h2 className="text-base font-semibold text-slate-900">{t('title')}</h2>
          <p className="text-xs text-slate-600">{t('subtitle')}</p>
        </div>
      </div>

      {statusMsg && (
        <p role="status" data-testid="invitation-status" className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-900">
          {statusMsg}
        </p>
      )}
      {errMsg && (
        <p role="alert" className="rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-900">
          {errMsg}
        </p>
      )}

      {items.length > 0 && (
        <ul className="flex flex-col gap-2.5">
          {items.map((inv) => (
            <li
              key={inv.membershipId}
              data-testid={`invitation-card-${inv.membershipId}`}
              className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-3.5"
            >
              <div>
                <p className="font-semibold text-slate-900">{displayName({ name: inv.name, nameBn: inv.nameBn }, locale)}</p>
                <p className="text-sm text-slate-600">{t('roleLabel', { role: tt(`roles.${inv.role}`) })}</p>
              </div>
              <div className="flex gap-2">
                <Button
                  type="button"
                  size="default"
                  disabled={busyId === inv.membershipId}
                  data-testid={`accept-invite-${inv.membershipId}`}
                  onClick={() => handleDecision(inv, 'accept')}
                  className="flex-1"
                >
                  <Check aria-hidden="true" className="size-4" />
                  <span>{t('accept')}</span>
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="default"
                  disabled={busyId === inv.membershipId}
                  data-testid={`decline-invite-${inv.membershipId}`}
                  onClick={() => handleDecision(inv, 'decline')}
                  className="flex-1"
                >
                  <X aria-hidden="true" className="size-4" />
                  <span>{t('decline')}</span>
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
