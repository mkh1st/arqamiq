import { defineRouting } from 'next-intl/routing';

export const routing = defineRouting({
  locales: ['bn', 'en'],
  defaultLocale: 'bn',
  localePrefix: 'always', // /bn/... and /en/...
  // Bangla-first product: "/" always goes to /bn, even for an English browser. Users switch with the toggle.
  localeDetection: false,
});

export type AppLocale = (typeof routing.locales)[number];
