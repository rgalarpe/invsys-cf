// Browser-side image preparation: center-crop to a square, shrink, compress.
// The server re-checks everything, so this is for convenience and small file sizes.

const MAX_INPUT_BYTES = 15 * 1024 * 1024;
const TARGET_BYTES = 100 * 1024; // the server accepts up to 120 KB
const MAX_SIDE = 600;
const MIN_SIDE = 200; // don't shrink below this while compressing
const SERVER_MIN_SIDE = 64;

const toBlob = (canvas, type, quality) =>
  new Promise((resolve) => canvas.toBlob(resolve, type, quality));

async function decode(file) {
  if (typeof createImageBitmap === 'function') {
    try {
      return await createImageBitmap(file, { imageOrientation: 'from-image' });
    } catch {
      /* fall back to an <img> element below */
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function processImage(file) {
  if (!file.type.startsWith('image/')) throw new Error('Choose an image file (JPG, PNG or WebP).');
  if (file.size > MAX_INPUT_BYTES) throw new Error('That image is too large (max 15 MB).');

  let src;
  try {
    src = await decode(file);
  } catch {
    throw new Error("Couldn't read that image. Try a JPG, PNG or WebP.");
  }

  const w = src.width || src.naturalWidth;
  const h = src.height || src.naturalHeight;
  const side = Math.min(w, h);
  if (!side || side < SERVER_MIN_SIDE) {
    src.close?.();
    throw new Error(`That image is too small (at least ${SERVER_MIN_SIDE} × ${SERVER_MIN_SIDE} pixels).`);
  }

  // Largest centered square
  const sx = Math.floor((w - side) / 2);
  const sy = Math.floor((h - side) / 2);

  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  const type = canvas.toDataURL('image/webp').startsWith('data:image/webp') ? 'image/webp' : 'image/jpeg';

  const first = Math.min(MAX_SIDE, side);
  const sizes = [first, Math.round(first * 0.75), Math.round(first * 0.55)].filter(
    (s, i) => i === 0 || s >= MIN_SIDE
  );

  try {
    for (const size of sizes) {
      canvas.width = size;
      canvas.height = size;
      ctx.fillStyle = '#ffffff'; // transparent areas become white
      ctx.fillRect(0, 0, size, size);
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(src, sx, sy, side, side, 0, 0, size, size);

      for (const quality of [0.82, 0.7, 0.58, 0.46]) {
        const blob = await toBlob(canvas, type, quality);
        if (blob && blob.type === type && blob.size <= TARGET_BYTES) return blob;
      }
    }
  } finally {
    src.close?.();
  }
  throw new Error("Couldn't shrink that image enough. Try a simpler picture.");
}