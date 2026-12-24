export interface Size {
  width: number;
  height: number;
}

/** Pixel size of a PNG, GIF, JPEG or WebP, read from its header; null for
 *  anything else or a file cut short. */
export function imageSize(body: ArrayBuffer): Size | null {
  try {
    const size = readSize(new DataView(body));
    return size && size.width > 0 && size.height > 0 ? size : null;
  } catch {
    return null; // a read past the end
  }
}

function readSize(view: DataView): Size | null {
  const text = (at: number) =>
    String.fromCharCode(...new Uint8Array(view.buffer, view.byteOffset + at, 4));

  if (view.getUint32(0) === 0x89504e47) {
    return { width: view.getUint32(16), height: view.getUint32(20) };
  }
  if (text(0) === 'GIF8') {
    return { width: view.getUint16(6, true), height: view.getUint16(8, true) };
  }
  if (view.getUint16(0) === 0xffd8) return jpegSize(view);
  if (text(0) === 'RIFF' && text(8) === 'WEBP') return webpSize(view, text(12));
  return null;
}

function jpegSize(view: DataView): Size | null {
  let at = 2;
  while (view.getUint8(at) === 0xff) {
    const marker = view.getUint8(at + 1);
    // SOF0–SOF15 carry the frame size; C4, C8 and CC share the range but don't.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { width: view.getUint16(at + 7), height: view.getUint16(at + 5) };
    }
    at += marker === 0xff ? 1 : 2 + view.getUint16(at + 2);
  }
  return null;
}

function webpSize(view: DataView, chunk: string): Size | null {
  if (chunk === 'VP8 ') {
    return {
      width: view.getUint16(26, true) & 0x3fff,
      height: view.getUint16(28, true) & 0x3fff,
    };
  }
  if (chunk === 'VP8L') {
    const bits = view.getUint32(21, true);
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  if (chunk === 'VP8X') {
    const uint24 = (at: number) => view.getUint16(at, true) | (view.getUint8(at + 2) << 16);
    return { width: uint24(24) + 1, height: uint24(27) + 1 };
  }
  return null;
}
