export function attachmentUrl(slug: string, attachmentId: string): string {
  return `/api/upload/view?${new URLSearchParams({ slug, attachmentId })}`;
}
