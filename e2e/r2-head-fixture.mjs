// Loaded only by the Playwright web server. Browser tests save intercepted
// PUT bytes in the fixture directory shared with this process.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

const realFetch = globalThis.fetch;
globalThis.fetch = async function (input, init) {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  const name = url.pathname.split('/').at(-1);
  const method = init?.method ?? 'GET';
  if (url.hostname !== 'e2e-only-account.r2.cloudflarestorage.com' || !['GET', 'HEAD'].includes(method) ||
      !/^[A-Z0-9]+(?:-[a-f0-9]{64})?\.webp$/.test(name)) {
    return realFetch(input, init);
  }
  try {
    const bytes = await readFile(join('node_modules', '.cache', 'arqamiq-e2e-r2', name));
    return new Response(method === 'HEAD' ? null : bytes, { headers: { 'content-type': 'image/webp', 'content-length': String(bytes.length) } });
  } catch (error) {
    if (error.code === 'ENOENT') return new Response(null, { status: 404 });
    throw error;
  }
};
