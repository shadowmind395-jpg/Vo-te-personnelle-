import JSZip from 'jszip';

export type CompressionMode = 'balanced' | 'eco' | 'off';

export const COMPRESSION_PRESETS: Record<
  Exclude<CompressionMode, 'off'>,
  { maxWidth: number; quality: number; label: string; hint: string }
> = {
  balanced: {
    maxWidth: 1200,
    quality: 0.78,
    label: 'Équilibré',
    hint: '-50 à -65 % · net sur mobile',
  },
  eco: {
    maxWidth: 900,
    quality: 0.62,
    label: 'Éco max',
    hint: '-65 à -80 % · espace maximum',
  },
};

const COMPRESSION_STORAGE_KEY = 'voute_compression_mode';

export function getSavedCompressionMode(): CompressionMode {
  try {
    const raw = localStorage.getItem(COMPRESSION_STORAGE_KEY);
    if (raw === 'off' || raw === 'balanced' || raw === 'eco') return raw;
  } catch {
    // Ignore storage errors
  }
  return 'balanced';
}

export function saveCompressionMode(mode: CompressionMode): void {
  try {
    localStorage.setItem(COMPRESSION_STORAGE_KEY, mode);
  } catch {
    // Ignore storage errors
  }
}

const IMAGE_EXT_RE = /\.(jpe?g|jfif|png|bmp|tiff?|webp)$/i;
const ARCHIVE_EXT_RE = /\.(cbz|zip)$/i;

export function isCompressibleImage(fileName: string, mimeType = ''): boolean {
  const mime = mimeType.toLowerCase();
  if (mime === 'image/gif' || mime === 'image/svg+xml') return false;
  if (/\.gif$|\.svg$/i.test(fileName)) return false;
  return IMAGE_EXT_RE.test(fileName) || mime.startsWith('image/');
}

export function isCompressibleArchive(fileName: string, mimeType = ''): boolean {
  const mime = mimeType.toLowerCase();
  return (
    ARCHIVE_EXT_RE.test(fileName) ||
    mime === 'application/vnd.comicbook+zip' ||
    mime === 'application/x-cbz' ||
    mime === 'application/zip' ||
    mime === 'application/x-zip-compressed'
  );
}

export function isCompressibleVaultFile(file: {
  originalName: string;
  mimeType: string;
  sourceType?: string;
}): boolean {
  if (file.sourceType === 'gdrive' || file.sourceType === 'external') return false;
  return (
    isCompressibleImage(file.originalName, file.mimeType) ||
    isCompressibleArchive(file.originalName, file.mimeType)
  );
}

// iOS Safari canvas limits: max 16,777,216 pixels area and max 4096-16384px edge
const MAX_CANVAS_AREA = 14_000_000;
const MAX_CANVAS_EDGE = 12_000;

async function decodeImageDimensionsAndDraw(
  blob: Blob,
  maxWidth: number,
  quality: number,
): Promise<{ blob: Blob; ext: string; mime: string } | null> {
  if (typeof document === 'undefined') return null;

  const objectUrl = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.decoding = 'async';
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Image decode failed'));
      el.src = objectUrl;
    });

    const natW = img.naturalWidth;
    const natH = img.naturalHeight;
    if (!natW || !natH) return null;

    let scale = natW > maxWidth ? maxWidth / natW : 1;
    let targetW = Math.max(1, Math.round(natW * scale));
    let targetH = Math.max(1, Math.round(natH * scale));

    if (targetH > MAX_CANVAS_EDGE) {
      const hScale = MAX_CANVAS_EDGE / targetH;
      scale *= hScale;
      targetW = Math.max(1, Math.round(natW * scale));
      targetH = Math.max(1, Math.round(natH * scale));
    }
    if (targetW * targetH > MAX_CANVAS_AREA) {
      const aScale = Math.sqrt(MAX_CANVAS_AREA / (targetW * targetH));
      targetW = Math.max(1, Math.round(targetW * aScale));
      targetH = Math.max(1, Math.round(targetH * aScale));
    }

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, targetW, targetH);

    const webpBlob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((b) => resolve(b), 'image/webp', quality),
    );
    if (webpBlob && webpBlob.type === 'image/webp' && webpBlob.size > 0) {
      return { blob: webpBlob, ext: '.webp', mime: 'image/webp' };
    }

    const jpegBlob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((b) => resolve(b), 'image/jpeg', quality),
    );
    if (jpegBlob && jpegBlob.size > 0) {
      return { blob: jpegBlob, ext: '.jpg', mime: 'image/jpeg' };
    }
    return null;
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export interface CompressionResult {
  file: File;
  originalSize: number;
  finalSize: number;
  savedBytes: number;
  compressed: boolean;
}

export async function compressFileForUpload(
  file: File,
  mode: CompressionMode,
  onProgress?: (label: string) => void,
  keepOriginalName = false,
): Promise<CompressionResult> {
  const originalSize = file.size;
  if (mode === 'off' || originalSize < 20 * 1024) {
    return { file, originalSize, finalSize: originalSize, savedBytes: 0, compressed: false };
  }

  const preset = COMPRESSION_PRESETS[mode];

  if (isCompressibleImage(file.name, file.type)) {
    onProgress?.(`Compression de ${file.name}...`);
    const result = await decodeImageDimensionsAndDraw(file, preset.maxWidth, preset.quality);
    if (result && result.blob.size < originalSize * 0.94) {
      const nextName = keepOriginalName
        ? file.name
        : `${file.name.replace(/\.[^.]+$/, '')}${result.ext}`;
      const outFile = new File([result.blob], nextName, { type: result.mime });
      return {
        file: outFile,
        originalSize,
        finalSize: outFile.size,
        savedBytes: originalSize - outFile.size,
        compressed: true,
      };
    }
    return { file, originalSize, finalSize: originalSize, savedBytes: 0, compressed: false };
  }

  if (isCompressibleArchive(file.name, file.type)) {
    try {
      onProgress?.(`Analyse de ${file.name}...`);
      const zip = await JSZip.loadAsync(file);
      const entries = Object.values(zip.files);
      const imageEntries = entries.filter(
        (e) => !e.dir && isCompressibleImage(e.name) && !e.name.startsWith('__MACOSX/'),
      );
      if (imageEntries.length === 0) {
        return { file, originalSize, finalSize: originalSize, savedBytes: 0, compressed: false };
      }

      const nextZip = new JSZip();
      let doneImages = 0;

      for (const entry of entries) {
        if (entry.dir) continue;
        if (isCompressibleImage(entry.name) && !entry.name.startsWith('__MACOSX/')) {
          doneImages += 1;
          onProgress?.(
            `Compression de ${file.name} (${doneImages}/${imageEntries.length})...`,
          );
          const rawBlob = await entry.async('blob');
          const compressedImg =
            rawBlob.size >= 15 * 1024
              ? await decodeImageDimensionsAndDraw(rawBlob, preset.maxWidth, preset.quality)
              : null;

          if (compressedImg && compressedImg.blob.size < rawBlob.size * 0.94) {
            const nextEntryName = `${entry.name.replace(/\.[^.]+$/, '')}${compressedImg.ext}`;
            const buf = await compressedImg.blob.arrayBuffer();
            nextZip.file(nextEntryName, buf, { compression: 'STORE' });
          } else {
            const buf = await rawBlob.arrayBuffer();
            nextZip.file(entry.name, buf, { compression: 'STORE' });
          }
        } else {
          const buf = await entry.async('arraybuffer');
          nextZip.file(entry.name, buf, { compression: 'DEFLATE' });
        }
      }

      onProgress?.(`Finalisation de ${file.name}...`);
      const outBlob = await nextZip.generateAsync({ type: 'blob', compression: 'STORE' });
      if (outBlob.size > 0 && outBlob.size < originalSize * 0.95) {
        const outFile = new File([outBlob], file.name, {
          type: file.type || 'application/vnd.comicbook+zip',
        });
        return {
          file: outFile,
          originalSize,
          finalSize: outFile.size,
          savedBytes: originalSize - outFile.size,
          compressed: true,
        };
      }
    } catch {
      // Corrupt or encrypted archive — keep original safely
    }
  }

  return { file, originalSize, finalSize: originalSize, savedBytes: 0, compressed: false };
}
