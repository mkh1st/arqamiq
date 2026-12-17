/** Extracts a validated caller IP from proxy headers, falling back to 'unknown'. */
export function clientIp(h?: Headers | null): string {
  if (!h) return 'unknown';
  const first = (h.get('x-forwarded-for') ?? h.get('x-real-ip') ?? '').split(',')[0]?.trim() ?? '';
  return /^[0-9a-fA-F:.]{3,45}$/.test(first) ? first : 'unknown';
}
