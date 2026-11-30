export function get2dContext(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Failed to get canvas 2D context');
  return ctx;
}

export function canvasToImageData(canvas: HTMLCanvasElement): ImageData {
  return get2dContext(canvas).getImageData(0, 0, canvas.width, canvas.height);
}

/**
 * Give a canvas's memory back right away. iPhone Safari caps the TOTAL
 * memory of all canvases on a page (a full-size print canvas is ~120 MB of
 * it) and doesn't free a canvas until garbage collection gets round to it —
 * so a few leftover big canvases make the next one come out blank or crash
 * the page. Shrinking it to 0×0 frees it immediately.
 */
export function releaseCanvas(c: HTMLCanvasElement | null | undefined) {
  if (!c) return;
  c.width = 0;
  c.height = 0;
}

export function imageDataToCanvas(imageData: ImageData): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = imageData.width;
  canvas.height = imageData.height;
  get2dContext(canvas).putImageData(imageData, 0, 0);
  return canvas;
}

export function loadImageFile(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = e.target?.result as string;
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

export function drawImageToCanvas(img: HTMLImageElement): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = img.width;
  canvas.height = img.height;
  get2dContext(canvas).drawImage(img, 0, 0);
  return canvas;
}

export function resizeImage(
  imageData: ImageData,
  targetWidth: number,
  targetHeight: number
): ImageData {
  const canvas = imageDataToCanvas(imageData);
  const resizedCanvas = document.createElement('canvas');
  resizedCanvas.width = targetWidth;
  resizedCanvas.height = targetHeight;
  const ctx = get2dContext(resizedCanvas);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(canvas, 0, 0, targetWidth, targetHeight);
  return canvasToImageData(resizedCanvas);
}

export function centerImageOnCanvas(
  sourceImageData: ImageData,
  targetWidth: number,
  targetHeight: number
): ImageData {
  // Native canvas compositing — orders of magnitude faster than the manual
  // JS pixel loop and produces identical output.
  const target = document.createElement('canvas');
  target.width = targetWidth;
  target.height = targetHeight;
  const ctx = get2dContext(target);
  const src = imageDataToCanvas(sourceImageData);
  const offsetX = Math.floor((targetWidth - sourceImageData.width) / 2);
  const offsetY = Math.floor((targetHeight - sourceImageData.height) / 2);
  ctx.drawImage(src, offsetX, offsetY);
  return canvasToImageData(target);
}

export function cropImageData(
  imageData: ImageData,
  x: number,
  y: number,
  width: number,
  height: number
): ImageData {
  // Straight row copies: exact pixels, and no canvases (two full-size
  // canvases per crop used to eat iPhone Safari's canvas memory budget).
  x = Math.round(x); y = Math.round(y);
  width = Math.max(1, Math.round(width)); height = Math.max(1, Math.round(height));
  const out = new ImageData(width, height);
  const sw = imageData.width, sh = imageData.height;
  const x0 = Math.max(0, x), x1 = Math.min(sw, x + width);
  if (x1 <= x0) return out;
  for (let row = 0; row < height; row++) {
    const sy = y + row;
    if (sy < 0 || sy >= sh) continue;
    const s = (sy * sw + x0) * 4;
    out.data.set(imageData.data.subarray(s, s + (x1 - x0) * 4), (row * width + (x0 - x)) * 4);
  }
  return out;
}

export function detectBoundingBox(imageData: ImageData): { x: number; y: number; width: number; height: number } | null {
  const data = imageData.data;
  const w = imageData.width;
  const h = imageData.height;

  let minX = w, maxX = -1, minY = h, maxY = -1;
  let foundPixel = false;

  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] > 0) {
      const pixelIdx = i / 4;
      const x = pixelIdx % w;
      const y = Math.floor(pixelIdx / w);

      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
      foundPixel = true;
    }
  }

  if (!foundPixel) return null;

  return {
    x: minX,
    y: minY,
    width: maxX - minX + 1,
    height: maxY - minY + 1,
  };
}

export function cloneImageData(imageData: ImageData): ImageData {
  const cloned = new ImageData(imageData.width, imageData.height);
  cloned.data.set(imageData.data);
  return cloned;
}

// Detects and crops a thin, near-uniform light-or-dark band hugging an edge —
// the residue AI upscalers leave behind, which the colour-to-alpha step then
// misses because it is a slightly different shade than the real background.
// Deliberately conservative: only trims a band that is thin (<=2% of the
// dimension), internally uniform, a consistent colour distinct from whatever
// sits just inside it, and overall near-white or near-black.
export function autoTrimEdges(img: ImageData): ImageData {
  const { width: W, height: H, data } = img;
  const UNIFORM = 20; // max channel spread tolerated within one line
  const DRIFT = 24;   // max colour drift allowed across the band
  const capH = Math.max(2, Math.floor(H * 0.02));
  const capW = Math.max(2, Math.floor(W * 0.02));

  // Mean colour + spread of the opaque pixels along one row or column.
  const lineStat = (along: 'row' | 'col', idx: number) => {
    let rs = 0, gs = 0, bs = 0, n = 0;
    let rmin = 255, rmax = 0, gmin = 255, gmax = 0, bmin = 255, bmax = 0;
    const len = along === 'row' ? W : H;
    for (let k = 0; k < len; k++) {
      const x = along === 'row' ? k : idx;
      const y = along === 'row' ? idx : k;
      const p = (y * W + x) * 4;
      if (data[p + 3] < 200) continue;
      const r = data[p], g = data[p + 1], b = data[p + 2];
      rs += r; gs += g; bs += b; n++;
      if (r < rmin) rmin = r; if (r > rmax) rmax = r;
      if (g < gmin) gmin = g; if (g > gmax) gmax = g;
      if (b < bmin) bmin = b; if (b > bmax) bmax = b;
    }
    if (n < len * 0.6) return null; // mostly transparent — not an artifact band
    return {
      r: rs / n, g: gs / n, b: bs / n,
      spread: Math.max(rmax - rmin, gmax - gmin, bmax - bmin),
    };
  };

  const bandLen = (along: 'row' | 'col', fromStart: boolean, cap: number) => {
    const total = along === 'row' ? H : W;
    let count = 0, br = 0, bg = 0, bb = 0;
    for (let step = 0; step <= cap; step++) {
      const idx = fromStart ? step : total - 1 - step;
      const s = lineStat(along, idx);
      if (!s || s.spread > UNIFORM) break;
      if (count === 0) { br = s.r; bg = s.g; bb = s.b; }
      else if (Math.abs(s.r - br) + Math.abs(s.g - bg) + Math.abs(s.b - bb) > DRIFT) break;
      count++;
    }
    if (count === 0 || count > cap) return 0; // none, or band overflows the cap
    const lo = Math.min(br, bg, bb), hi = Math.max(br, bg, bb);
    if (lo < 190 && hi > 70) return 0; // not near-white and not near-black — leave it
    return count;
  };

  const top = bandLen('row', true, capH);
  const bottom = bandLen('row', false, capH);
  const left = bandLen('col', true, capW);
  const right = bandLen('col', false, capW);

  if (!top && !bottom && !left && !right) return img;
  const nw = W - left - right;
  const nh = H - top - bottom;
  if (nw < W * 0.5 || nh < H * 0.5) return img; // safety — never trim that aggressively
  return cropImageData(img, left, top, nw, nh);
}
// ---------------------------------------------------------------------------
// Lanczos-3 resampling.
//
// Replaces the browser's bilinear/bicubic drawImage scaling, which visibly
// softens edges and lettering when an image is scaled UP to platen resolution.
// Lanczos reconstructs a sharp result: it will not invent detail the way an AI
// upscaler (Gigapixel) does, but it keeps every edge that is already there
// crisp instead of blurring it — the right behaviour for graphic-tee art where
// logos and text must stay clean at 300 DPI.
//
// Alpha is premultiplied before resampling and divided back out afterwards, so
// the transparent cut-out edge of a background-removed image gets no dark or
// light colour fringe.
// ---------------------------------------------------------------------------
const LANCZOS_A = 3;

function lanczosKernel(x: number): number {
  if (x === 0) return 1;
  if (x <= -LANCZOS_A || x >= LANCZOS_A) return 0;
  const px = Math.PI * x;
  return (LANCZOS_A * Math.sin(px) * Math.sin(px / LANCZOS_A)) / (px * px);
}

function clampByte(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

// For each destination index, precompute which source samples feed it and
// with what (normalised) weights. When downscaling, the kernel footprint is
// widened so the result is a correct area average rather than point samples.
function buildContributions(
  srcLen: number,
  dstLen: number,
): { idx: Int32Array; wts: Float32Array }[] {
  const scale = dstLen / srcLen;
  const invScale = 1 / scale;
  const support = scale < 1 ? LANCZOS_A * invScale : LANCZOS_A;
  const out: { idx: Int32Array; wts: Float32Array }[] = [];
  for (let d = 0; d < dstLen; d++) {
    const center = (d + 0.5) * invScale - 0.5;
    const lo = Math.max(0, Math.ceil(center - support));
    const hi = Math.min(srcLen - 1, Math.floor(center + support));
    const n = Math.max(0, hi - lo + 1);
    const idx = new Int32Array(n);
    const wts = new Float32Array(n);
    let sum = 0;
    for (let s = lo; s <= hi; s++) {
      const t = scale < 1 ? (s - center) * scale : s - center;
      const w = lanczosKernel(t);
      idx[s - lo] = s;
      wts[s - lo] = w;
      sum += w;
    }
    if (sum !== 0) for (let k = 0; k < n; k++) wts[k] /= sum;
    out.push({ idx, wts });
  }
  return out;
}

export function lanczosResize(src: ImageData, dstW: number, dstH: number): ImageData {
  const { width: sw, height: sh, data: sd } = src;
  if (dstW === sw && dstH === sh) return cloneImageData(src);

  // Streaming, row-at-a-time version. The output is identical to a classic
  // two-pass resize, but instead of holding the whole premultiplied source
  // and the whole intermediate image in floating point (hundreds of MB at
  // print size — enough to crash an iPhone tab), it keeps only the handful
  // of horizontally-resampled rows the vertical filter currently needs.
  const colC = buildContributions(sw, dstW);
  const rowC = buildContributions(sh, dstH);

  const pmRow = new Float32Array(sw * 4);
  const cache = new Map<number, Float32Array>();
  const spare: Float32Array[] = [];
  const hRow = (y: number): Float32Array => {
    let r = cache.get(y);
    if (r) return r;
    // Premultiply this one source row.
    const base = y * sw * 4;
    for (let x = 0; x < sw; x++) {
      const i = base + x * 4;
      const a = sd[i + 3] / 255;
      const j = x * 4;
      pmRow[j] = sd[i] * a; pmRow[j + 1] = sd[i + 1] * a;
      pmRow[j + 2] = sd[i + 2] * a; pmRow[j + 3] = sd[i + 3];
    }
    r = spare.pop() ?? new Float32Array(dstW * 4);
    for (let x = 0; x < dstW; x++) {
      const c = colC[x];
      let rr = 0, g = 0, b = 0, a = 0;
      for (let k = 0; k < c.idx.length; k++) {
        const p = c.idx[k] * 4;
        const w = c.wts[k];
        rr += pmRow[p] * w; g += pmRow[p + 1] * w;
        b += pmRow[p + 2] * w; a += pmRow[p + 3] * w;
      }
      const tp = x * 4;
      r[tp] = rr; r[tp + 1] = g; r[tp + 2] = b; r[tp + 3] = a;
    }
    cache.set(y, r);
    return r;
  };

  const out = new ImageData(dstW, dstH);
  const od = out.data;
  const acc = new Float64Array(dstW * 4);
  for (let y = 0; y < dstH; y++) {
    const c = rowC[y];
    const lo = c.idx.length ? c.idx[0] : 0;
    // Recycle rows the filter has moved past.
    for (const k of Array.from(cache.keys())) {
      if (k < lo) { spare.push(cache.get(k)!); cache.delete(k); }
    }
    acc.fill(0);
    for (let k = 0; k < c.idx.length; k++) {
      const row = hRow(c.idx[k]);
      const w = c.wts[k];
      for (let i = 0; i < acc.length; i++) acc[i] += row[i] * w;
    }
    const ob = y * dstW * 4;
    for (let x = 0; x < dstW; x++) {
      const j = x * 4;
      const a = acc[j + 3];
      const af = a / 255;
      const op = ob + j;
      od[op]     = af > 0 ? clampByte(acc[j] / af) : 0;
      od[op + 1] = af > 0 ? clampByte(acc[j + 1] / af) : 0;
      od[op + 2] = af > 0 ? clampByte(acc[j + 2] / af) : 0;
      od[op + 3] = clampByte(a);
    }
  }
  return out;
}
