import type { MetadataRoute } from 'next';

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'ArqamiQ — আরকামিক',
    short_name: 'ArqamiQ',
    description: 'আধুনিক প্রতিষ্ঠানের বুদ্ধিমান হিসাবখাতা · Intelligent Ledger for Modern Institutions',
    start_url: '/bn',
    scope: '/',
    display: 'standalone',
    lang: 'bn',
    theme_color: '#134e35',
    background_color: '#ffffff',
    icons: [
      {
        src: '/icons/icon-192.png',
        sizes: '192x192',
        type: 'image/png',
        purpose: 'any',
      },
      {
        src: '/icons/icon-512.png',
        sizes: '512x512',
        type: 'image/png',
        purpose: 'any',
      },
      {
        src: '/icons/maskable-192.png',
        sizes: '192x192',
        type: 'image/png',
        purpose: 'maskable',
      },
      {
        src: '/icons/maskable-512.png',
        sizes: '512x512',
        type: 'image/png',
        purpose: 'maskable',
      },
    ],
  };
}
