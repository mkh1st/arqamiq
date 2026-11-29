import { NextIntlClientProvider } from 'next-intl';
import { WorkspaceLayout } from '@/components/layout/workspace-layout';

export default function AppLayout(props: Parameters<typeof WorkspaceLayout>[0]) {
  return <NextIntlClientProvider><WorkspaceLayout {...props} /></NextIntlClientProvider>;
}
