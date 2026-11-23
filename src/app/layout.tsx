import './globals.css';

// <html> and <body> live in src/app/[locale]/layout.tsx so lang can follow the locale.
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return children;
}
