'use client';

import { lazy, Suspense, type ComponentProps } from 'react';

const AccessBanner = lazy(() => import('./access-banner'));

export function LocalizedImpersonationBanner(props: ComponentProps<typeof AccessBanner>) {
  return <Suspense><AccessBanner {...props} /></Suspense>;
}
