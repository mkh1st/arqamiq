import localFont from 'next/font/local';

// Hind Siliguri (SIL OFL, src/fonts/LICENSE-OFL.txt), self-hosted so builds and pages never depend on
// Google. Two families with disjoint unicode-range: the browser downloads the Bengali files only when
// Bengali text is on the page, and the small Latin files otherwise. Weights 400/500/600 (AGENT_SKILLS section 2).
// Deliberately not preloaded: ~270 KB of woff2 would compete with CSS on a 4G phone. Revisit with the LCP budget (P13-S01).
// next/font requires literal options, so the file lists are written out.
export const hindBengali = localFont({
  src: [
    { path: '../fonts/hind-siliguri-bengali-400-normal.woff2', weight: '400', style: 'normal' },
    { path: '../fonts/hind-siliguri-bengali-500-normal.woff2', weight: '500', style: 'normal' },
    { path: '../fonts/hind-siliguri-bengali-600-normal.woff2', weight: '600', style: 'normal' },
  ],
  variable: '--font-hind-bn',
  display: 'swap',
  preload: false,
  declarations: [
    { prop: 'unicode-range', value: 'U+0964-0965,U+0980-09FE,U+1CD0,U+1CD2,U+1CD5-1CD6,U+1CD8,U+1CE1,U+1CEA,U+1CED,U+1CF2,U+1CF5-1CF7,U+200C-200D,U+20B9,U+25CC,U+A8F1' },
  ],
});

export const hindLatin = localFont({
  src: [
    { path: '../fonts/hind-siliguri-latin-400-normal.woff2', weight: '400', style: 'normal' },
    { path: '../fonts/hind-siliguri-latin-500-normal.woff2', weight: '500', style: 'normal' },
    { path: '../fonts/hind-siliguri-latin-600-normal.woff2', weight: '600', style: 'normal' },
  ],
  variable: '--font-hind-latin',
  display: 'swap',
  preload: false,
  declarations: [
    { prop: 'unicode-range', value: 'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD' },
  ],
});
