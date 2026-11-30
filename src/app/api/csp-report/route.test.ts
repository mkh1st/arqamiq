import { afterEach, describe, expect, it, vi } from 'vitest';
import { POST } from './route';

function report(body: string, type = 'application/csp-report') {
  return new Request('https://example.test/api/csp-report', {
    method: 'POST',
    headers: { 'content-type': type },
    body,
  });
}

describe('CSP report collector', () => {
  afterEach(() => vi.restoreAllMocks());

  it('retains only the known directive and disposition', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const res = await POST(report(JSON.stringify({
      'csp-report': {
        'effective-directive': 'script-src-elem',
        disposition: 'report',
        'document-uri': 'https://example.test/receipt/example?receipt=private',
        'blocked-uri': 'https://external.example/path?parameter=private',
        'script-sample': 'private example',
      },
    })));

    expect(res.status).toBe(204);
    expect(await res.text()).toBe('');
    expect(warn).toHaveBeenCalledExactlyOnceWith({
      action: 'csp.violation',
      directive: 'script-src-elem',
      disposition: 'report',
    });
  });

  it('rejects unsupported, malformed, and oversized reports without logging data', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    expect((await POST(report('{}', 'text/plain'))).status).toBe(415);
    expect((await POST(report('{'))).status).toBe(400);
    expect((await POST(report('{"csp-report":{"effective-directive":"private example"}}'))).status).toBe(400);
    expect((await POST(report(' '.repeat(16_385)))).status).toBe(413);
    expect(warn).not.toHaveBeenCalled();
  });
});
