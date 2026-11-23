// Fallback only: normal 404s are rendered by src/app/[locale]/not-found.tsx inside the locale layout.
export default function GlobalNotFound() {
  return (
    <html lang="bn">
      <body>
        <h1>404</h1>
      </body>
    </html>
  );
}
