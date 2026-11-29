'use client';

import { NextIntlClientProvider, type AbstractIntlMessages } from 'next-intl';
import { ImpersonationBanner } from './impersonation';

export default function AccessBanner({ locale, messages, target, mode }: {
  locale: string;
  messages: AbstractIntlMessages;
  target?: string;
  mode?: 'read' | 'write';
}) {
  return (
    <NextIntlClientProvider locale={locale} messages={messages} timeZone="Asia/Dhaka">
      <ImpersonationBanner target={target} mode={mode} />
    </NextIntlClientProvider>
  );
}
