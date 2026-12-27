import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { useAuth } from '../context/AuthContext';
import { supabase } from '../services/supabaseClient';
import { compressProductImage } from '../utils/productImage';
import { ProductImageLightbox } from './CategoryManager';

const CONTRACT_IMAGE_BUCKET = 'catalog-images';

export interface ContractImageAsset {
  thumbnailUrl: string;
  highResolutionUrl: string;
  thumbnailPath: string;
  highResolutionPath: string;
  rotation: number;
}

interface ContractImageReference {
  imageUrl: string;
  highResolutionUrl: string;
  rotation?: number;
}

interface ImageCaptureProps {
  image: ContractImageAsset;
  referenceImage?: ContractImageReference;
  itemCode: string;
  itemName: string;
  isEditing: boolean;
  onImageCaptured: (image: ContractImageAsset) => Promise<void>;
  onImageRemoved: () => Promise<void>;
  onSaveRotation?: (rotationDeg: number, cacheVersion: number) => Promise<void>;
  onUploadingChange: (isUploading: boolean) => void;
}

const getStorageErrorMessage = (error: unknown) => {
  const message = error instanceof Error
    ? error.message
    : typeof error === 'object' && error !== null && 'message' in error
      ? String(error.message || '')
      : String(error);
  if (/bucket.*(not found|does not exist)|not found.*bucket/i.test(message)) {
    return `Chưa có bucket “${CONTRACT_IMAGE_BUCKET}”. Xem hướng dẫn trong SUPABASE_SETUP.md.`;
  }
  if (/row-level security|policy/i.test(message)) {
    return `Storage chưa có policy phù hợp cho bucket “${CONTRACT_IMAGE_BUCKET}”. Xem SUPABASE_SETUP.md.`;
  }
  if (/exceed.*(file )?size|file size.*limit|maximum.*size/i.test(message)) {
    return `Bucket “${CONTRACT_IMAGE_BUCKET}” cần cho phép file tối đa 2 MB để lưu ảnh HD.`;
  }
  return message || 'Supabase Storage không thể hoàn tất thao tác ảnh.';
};

export const ContractImageInput = ({
  image,
  referenceImage,
  itemCode,
  itemName,
  isEditing,
  onImageCaptured,
  onImageRemoved,
  onSaveRotation,
  onUploadingChange
}: ImageCaptureProps) => {
  const { user } = useAuth();
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [previewUrl, setPreviewUrl] = useState('');
  const [isUploading, setIsUploading] = useState(false);
  const [message, setMessage] = useState('');
  const [lightboxOpen, setLightboxOpen] = useState(false);

  useEffect(() => () => {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
  }, [previewUrl]);

  const uploadImage = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.currentTarget.value = '';
    if (!file) return;
    if (!supabase || !user?.id) {
      setMessage('Không thể tải ảnh: chưa có phiên Supabase đang đăng nhập.');
      return;
    }

    setIsUploading(true);
    onUploadingChange(true);
    setMessage('Đang nén và tải ảnh lên...');
    try {
      const variants = await compressProductImage(file);
      setPreviewUrl(URL.createObjectURL(variants.thumbnail));
      const basePath = `${user.id}/contracts/${crypto.randomUUID()}`;
      const thumbnailExtension = variants.thumbnail.type === 'image/webp' ? 'webp' : 'jpg';
      const highResolutionExtension = variants.highResolution.type === 'image/webp' ? 'webp' : 'jpg';
      const thumbnailPath = `${basePath}-thumb.${thumbnailExtension}`;
      const highResolutionPath = `${basePath}-hd.${highResolutionExtension}`;
      const storage = supabase.storage.from(CONTRACT_IMAGE_BUCKET);
      const [{ error: thumbnailError }, { error: highResolutionError }] = await Promise.all([
        storage.upload(thumbnailPath, variants.thumbnail, {
          contentType: variants.thumbnail.type,
          cacheControl: '31536000'
        }),
        storage.upload(highResolutionPath, variants.highResolution, {
          contentType: variants.highResolution.type,
          cacheControl: '31536000'
        })
      ]);
      if (thumbnailError) throw thumbnailError;
      if (highResolutionError) throw highResolutionError;

      const uploadedImage: ContractImageAsset = {
        thumbnailUrl: storage.getPublicUrl(thumbnailPath).data.publicUrl,
        highResolutionUrl: storage.getPublicUrl(highResolutionPath).data.publicUrl,
        thumbnailPath,
        highResolutionPath,
        rotation: 0
      };
      await onImageCaptured(uploadedImage);
      setPreviewUrl('');
      setMessage(isEditing
        ? 'Ảnh đã tải lên và đồng bộ hợp đồng.'
        : 'Ảnh đã tải lên. Bấm “Lưu HĐ CTY” để gắn ảnh vào hợp đồng.');
    } catch (error) {
      console.error('Không thể nén hoặc tải ảnh HĐ CTY lên Supabase Storage:', error);
      setMessage(`Không thể tải ảnh. ${getStorageErrorMessage(error)}`);
    } finally {
      setIsUploading(false);
      onUploadingChange(false);
    }
  };

  const removeImage = async () => {
    setIsUploading(true);
    onUploadingChange(true);
    setMessage('');
    try {
      await onImageRemoved();
      setMessage(referenceImage?.imageUrl
        ? 'Đã gỡ ảnh riêng; đang dùng ảnh tham chiếu từ Danh Mục Hàng Hóa.'
        : 'Đã gỡ ảnh riêng khỏi hợp đồng.');
    } catch (error) {
      console.error('Không thể gỡ ảnh HĐ CTY:', error);
      setMessage(error instanceof Error ? error.message : 'Không thể gỡ ảnh khỏi hợp đồng.');
    } finally {
      setIsUploading(false);
      onUploadingChange(false);
    }
  };

  const isReferenceImage = !image.thumbnailUrl && Boolean(referenceImage?.imageUrl);
  const thumbnailUrl = previewUrl || image.thumbnailUrl || referenceImage?.imageUrl || '';
  const fullImageUrl = image.highResolutionUrl || image.thumbnailUrl || referenceImage?.highResolutionUrl || thumbnailUrl;
  const initialRotation = isReferenceImage
    ? referenceImage?.rotation || 0
    : image.rotation || 0;

  return (
    <div style={{ display: 'grid', gap: '8px', padding: '12px', border: '1px solid #cbd5e1', borderRadius: '8px', backgroundColor: '#f8fafc' }}>
      <strong style={{ color: '#334155', fontSize: '13px' }}>📸 Chứng từ / hình ảnh HĐ CTY</strong>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '7px' }}>
        <input
          ref={cameraInputRef}
          type="file"
          accept="image/*"
          capture="environment"
          aria-label="Chụp camera ảnh HĐ CTY"
          disabled={isUploading}
          onChange={event => { void uploadImage(event); }}
          style={{ display: 'none' }}
        />
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          aria-label="Lấy ảnh HĐ CTY từ file"
          disabled={isUploading}
          onChange={event => { void uploadImage(event); }}
          style={{ display: 'none' }}
        />
        <button
          type="button"
          disabled={isUploading}
          onClick={() => {
            try {
              cameraInputRef.current?.click();
            } catch {
              setMessage('Không mở được camera trên thiết bị này. Hãy dùng “Lấy từ file”.');
            }
          }}
          style={{ padding: '7px 10px', border: 0, borderRadius: '5px', backgroundColor: '#2563eb', color: '#fff', fontSize: '11px', fontWeight: 700, cursor: isUploading ? 'wait' : 'pointer' }}
        >
          Chụp camera
        </button>
        <button
          type="button"
          disabled={isUploading}
          onClick={() => {
            try {
              fileInputRef.current?.click();
            } catch {
              setMessage('Không mở được trình chọn file. Hãy thử lại trên thiết bị này.');
            }
          }}
          style={{ padding: '7px 10px', border: 0, borderRadius: '5px', backgroundColor: '#475569', color: '#fff', fontSize: '11px', fontWeight: 700, cursor: isUploading ? 'wait' : 'pointer' }}
        >
          Lấy từ file
        </button>
        {thumbnailUrl && (
          <>
            <button
              type="button"
              aria-label="Phóng to ảnh HĐ CTY"
              disabled={Boolean(previewUrl)}
              onClick={() => setLightboxOpen(true)}
              style={{ width: '52px', height: '52px', padding: 0, overflow: 'hidden', border: '1px solid #cbd5e1', borderRadius: '5px', backgroundColor: '#fff', cursor: previewUrl ? 'wait' : 'zoom-in' }}
            >
              <img src={thumbnailUrl} alt="Ảnh xem trước HĐ CTY" style={{ width: '100%', height: '100%', objectFit: 'cover', transform: `rotate(${initialRotation}deg)` }} />
            </button>
            {!isReferenceImage && (
              <button
                type="button"
                disabled={isUploading}
                onClick={() => { void removeImage(); }}
                style={{ padding: '7px 10px', border: 0, borderRadius: '5px', backgroundColor: '#b91c1c', color: '#fff', fontSize: '11px', fontWeight: 700, cursor: isUploading ? 'wait' : 'pointer' }}
              >
                Xóa ảnh riêng
              </button>
            )}
          </>
        )}
      </div>
      {isReferenceImage && (
        <small style={{ color: '#1d4ed8', fontWeight: 700 }}>Ảnh tham chiếu từ Danh Mục Hàng Hóa · {itemCode || '—'}</small>
      )}
      {!thumbnailUrl && <small style={{ color: '#64748b' }}>Chưa có ảnh riêng hoặc ảnh tham chiếu cho mã hàng này.</small>}
      <small style={{ color: '#64748b' }}>Ảnh được nén và lưu HD trên Supabase Storage. Nếu camera không mở hoặc bị chặn quyền, hãy dùng “Lấy từ file”.</small>
      {isUploading && <small role="status" style={{ color: '#1d4ed8' }}>⏳ Đang xử lý ảnh...</small>}
      {message && <small role="status" style={{ color: message.startsWith('Không thể') || message.includes('chưa có') ? '#b91c1c' : '#166534' }}>{message}</small>}
      {lightboxOpen && fullImageUrl && (
        <ProductImageLightbox
          imageUrl={fullImageUrl}
          itemCode={itemCode}
          itemName={itemName}
          imageLabel="HĐ CTY"
          initialRotation={initialRotation}
          onSaveRotation={isReferenceImage ? undefined : onSaveRotation}
          onClose={() => setLightboxOpen(false)}
        />
      )}
    </div>
  );
};
