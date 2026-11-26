import QRCode from 'qrcode';

export interface QrSvgPaths {
  size: number;
  path: string;
}

/**
 * Builds a deterministic monochrome SVG `<path>` for a verification QR code.
 * Zero `dangerouslySetInnerHTML`, zero inline `style=`, works identically in RSC and browsers under strict CSP.
 */
export function buildQrSvgPath(text: string): QrSvgPaths {
  const qr = QRCode.create(text, { errorCorrectionLevel: 'M' });
  const size = qr.modules.size;
  const data = qr.modules.data;
  const parts: string[] = [];

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (data[y * size + x]) {
        parts.push(`M${x} ${y}h1v1h-1z`);
      }
    }
  }

  return { size, path: parts.join('') };
}
