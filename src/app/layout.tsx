import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  manifest: '/manifest.webmanifest',
  appleWebApp: {
    capable: true,
    title: 'ArqamiQ',
    statusBarStyle: 'default',
  },
  icons: {
    icon: [
      { url: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
      { url: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
    ],
    apple: [{ url: '/icons/apple-touch-icon.png', sizes: '180x180', type: 'image/png' }],
  },
};

// <html> and <body> live in src/app/[locale]/layout.tsx so lang can follow the locale.
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return children;
}
