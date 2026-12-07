export function institutionLogoUrl(slug: string): string {
  return `/api/institution-logo/${encodeURIComponent(slug)}`;
}
