import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import manifest from './manifest';

function readPngDimensions(filePath: string): { width: number; height: number } {
  const buf = readFileSync(filePath);
  // PNG signature (8 bytes) + IHDR chunk length (4) + 'IHDR' (4) + width (4 BE) + height (4 BE)
  expect(buf.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  expect(buf.subarray(12, 16).toString('ascii')).toBe('IHDR');
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
  };
}

describe('PWA manifest', () => {
  const m = manifest();

  it('uses Bangla-first metadata and brand theme colours', () => {
    expect(m.name).toBe('ArqamiQ — আরকামিক');
    expect(m.short_name).toBe('ArqamiQ');
    expect(m.start_url).toBe('/bn');
    expect(m.scope).toBe('/');
    expect(m.display).toBe('standalone');
    expect(m.theme_color).toBe('#134e35');
    expect(m.background_color).toBe('#ffffff');
  });

  it('declares valid any + maskable PNG icons that exist on disk with exact dimensions', () => {
    const icons = m.icons ?? [];
    expect(icons).toHaveLength(4);

    const expected = [
      { src: '/icons/icon-192.png', sizes: '192x192', purpose: 'any', dim: 192 },
      { src: '/icons/icon-512.png', sizes: '512x512', purpose: 'any', dim: 512 },
      { src: '/icons/maskable-192.png', sizes: '192x192', purpose: 'maskable', dim: 192 },
      { src: '/icons/maskable-512.png', sizes: '512x512', purpose: 'maskable', dim: 512 },
    ] as const;

    for (const item of expected) {
      const found = icons.find((i) => i.src === item.src);
      expect(found, item.src).toMatchObject({
        src: item.src,
        sizes: item.sizes,
        type: 'image/png',
        purpose: item.purpose,
      });

      const diskPath = path.join(process.cwd(), 'public', item.src.replace(/^\//, ''));
      expect(existsSync(diskPath), `${diskPath} exists`).toBe(true);
      expect(readPngDimensions(diskPath)).toEqual({ width: item.dim, height: item.dim });
    }

    const applePath = path.join(process.cwd(), 'public', 'icons', 'apple-touch-icon.png');
    expect(existsSync(applePath), 'apple-touch-icon.png exists').toBe(true);
    expect(readPngDimensions(applePath)).toEqual({ width: 180, height: 180 });
  });
});
