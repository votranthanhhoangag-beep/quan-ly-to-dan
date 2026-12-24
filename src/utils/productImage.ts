const MAX_SOURCE_SIZE_BYTES = 15 * 1024 * 1024;
const MAX_IMAGE_DIMENSION = 20_000;
const MAX_IMAGE_PIXELS = 50_000_000;
const MAX_THUMBNAIL_SIZE_BYTES = 100 * 1024;
const MAX_THUMBNAIL_DIMENSION = 600;
const MAX_HIGH_RESOLUTION_SIZE_BYTES = 2 * 1024 * 1024;
const MAX_HIGH_RESOLUTION_DIMENSION = 1_600;

interface DecodedProductImage {
  source: CanvasImageSource;
  width: number;
  height: number;
  dispose: () => void;
}

export interface ProductImageVariants {
  thumbnail: Blob;
  highResolution: Blob;
}

const decodeProductImage = async (file: Blob): Promise<DecodedProductImage> => {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file);
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        dispose: () => bitmap.close()
      };
    } catch {
      // Some browsers decode formats through HTMLImageElement but not ImageBitmap.
    }
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const image = new Image();
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error('Trình duyệt không đọc được ảnh này.'));
      image.src = objectUrl;
    });
    return {
      source: image,
      width: image.naturalWidth,
      height: image.naturalHeight,
      dispose: () => URL.revokeObjectURL(objectUrl)
    };
  } catch (error) {
    URL.revokeObjectURL(objectUrl);
    throw error;
  }
};

const canvasToBlob = (canvas: HTMLCanvasElement, type: string, quality: number) =>
  new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(blob => {
      if (blob) resolve(blob);
      else reject(new Error('Không thể nén ảnh trên thiết bị này.'));
    }, type, quality);
  });

const encodeImageWithinLimit = async (
  source: CanvasImageSource,
  width: number,
  height: number,
  maxDimension: number,
  maxSizeBytes: number,
  rotationDegrees = 0,
  preferredType?: string
): Promise<Blob> => {
  const canvas = document.createElement('canvas');
  let scale = Math.min(1, maxDimension / Math.max(width, height));
  const types = [...new Set([preferredType, 'image/webp', 'image/jpeg'].filter((type): type is string => Boolean(type)))]
    .filter(type => type === 'image/webp' || type === 'image/jpeg');

  for (let sizeAttempt = 0; sizeAttempt < 4; sizeAttempt += 1) {
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Thiết bị không hỗ trợ xử lý ảnh.');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.translate(canvas.width / 2, canvas.height / 2);
    context.rotate(rotationDegrees * Math.PI / 180);
    context.drawImage(source, -canvas.width / 2, -canvas.height / 2, canvas.width, canvas.height);

    for (const type of types) {
      for (const quality of [0.84, 0.72, 0.6, 0.48, 0.36]) {
        const result = await canvasToBlob(canvas, type, quality);
        if (result.type === type && result.size <= maxSizeBytes) return result;
      }
    }
    scale *= 0.78;
  }
  throw new Error(`Không thể xử lý ảnh trong giới hạn ${Math.round(maxSizeBytes / 1024)} KB.`);
};

const validateDecodedImage = (decoded: DecodedProductImage) => {
  if (
    !decoded.width ||
    !decoded.height ||
    decoded.width > MAX_IMAGE_DIMENSION ||
    decoded.height > MAX_IMAGE_DIMENSION ||
    decoded.width * decoded.height > MAX_IMAGE_PIXELS
  ) {
    throw new Error('Kích thước ảnh quá lớn để xử lý an toàn trên thiết bị này.');
  }
};

export async function compressProductImage(file: File): Promise<ProductImageVariants> {
  if (!file.type.startsWith('image/') || file.type === 'image/svg+xml') {
    throw new Error('Vui lòng chọn ảnh raster như JPG, PNG hoặc WebP.');
  }
  if (file.size > MAX_SOURCE_SIZE_BYTES) {
    throw new Error('Ảnh gốc vượt quá 15 MB.');
  }

  let decoded: DecodedProductImage;
  try {
    decoded = await decodeProductImage(file);
  } catch {
    throw new Error('Trình duyệt không đọc được ảnh. Hãy chọn ảnh JPG, PNG hoặc WebP khác.');
  }

  try {
    validateDecodedImage(decoded);
    const thumbnail = await encodeImageWithinLimit(
      decoded.source,
      decoded.width,
      decoded.height,
      MAX_THUMBNAIL_DIMENSION,
      MAX_THUMBNAIL_SIZE_BYTES
    );
    const highResolution = await encodeImageWithinLimit(
      decoded.source,
      decoded.width,
      decoded.height,
      MAX_HIGH_RESOLUTION_DIMENSION,
      MAX_HIGH_RESOLUTION_SIZE_BYTES
    );
    return { thumbnail, highResolution };
  } finally {
    decoded.dispose();
  }
}

export async function rotateProductImage180(
  image: Blob,
  maxDimension: number,
  maxSizeBytes: number
): Promise<Blob> {
  const decoded = await decodeProductImage(image);
  try {
    validateDecodedImage(decoded);
    return await encodeImageWithinLimit(
      decoded.source,
      decoded.width,
      decoded.height,
      maxDimension,
      maxSizeBytes,
      180,
      image.type
    );
  } finally {
    decoded.dispose();
  }
}
