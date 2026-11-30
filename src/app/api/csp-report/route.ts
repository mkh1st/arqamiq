import { z } from 'zod';

const MAX_REPORT_BYTES = 16 * 1024;
const reportSchema = z.object({
  'csp-report': z.object({
    'effective-directive': z.enum([
      'default-src', 'script-src', 'script-src-elem', 'script-src-attr',
      'style-src', 'style-src-elem', 'style-src-attr', 'img-src', 'font-src',
      'worker-src', 'manifest-src', 'connect-src', 'object-src', 'base-uri',
      'form-action', 'frame-ancestors',
    ]),
    disposition: z.enum(['enforce', 'report']).optional(),
  }),
});

export async function POST(request: Request) {
  const type = request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase();
  if (type !== 'application/csp-report') return new Response(null, { status: 415 });
  const reader = request.body?.getReader();
  if (!reader) return new Response(null, { status: 400 });

  const bytes = new Uint8Array(MAX_REPORT_BYTES);
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (size + value.byteLength > bytes.length) {
        void reader.cancel().catch(() => {});
        return new Response(null, { status: 413 });
      }
      bytes.set(value, size);
      size += value.byteLength;
    }

    const parsed = reportSchema.safeParse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, size))));
    if (!parsed.success) return new Response(null, { status: 400 });

    const { 'effective-directive': directive, disposition } = parsed.data['csp-report'];
    // Browser reports may carry tenant URLs and script samples. Log only bounded categories.
    console.warn({ action: 'csp.violation', directive, disposition });
    return new Response(null, { status: 204 });
  } catch {
    return new Response(null, { status: 400 });
  } finally {
    reader.releaseLock();
  }
}
