import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { useAuth } from '../context/AuthContext';
import type { ContractItem, ContractSettlementAttachment } from '../context/AppContext';
import { supabase } from '../services/supabaseClient';
import { compressProductImage } from '../utils/productImage';
import { ProductImageLightbox } from './CategoryManager';

const SETTLEMENT_BUCKET = 'contract-settlements';
const MAX_PDF_SIZE_BYTES = 20 * 1024 * 1024;
const EMPTY_ATTACHMENTS: ContractSettlementAttachment[] = [];

interface ContractSettlementAttachmentsProps {
  contract: ContractItem;
  canEdit: boolean;
  updateContract: (contract: ContractItem) => Promise<unknown> | unknown;
  onContractUpdated: (contract: ContractItem) => void;
}

const getStorageErrorMessage = (error: unknown) => {
  const message = error instanceof Error
    ? error.message
    : typeof error === 'object' && error !== null && 'message' in error
      ? String(error.message || '')
      : String(error);
  if (/bucket.*(not found|does not exist)|not found.*bucket/i.test(message)) {
    return `Chưa có bucket riêng tư “${SETTLEMENT_BUCKET}”. Xem hướng dẫn trong SUPABASE_SETUP.md.`;
  }
  if (/row-level security|policy/i.test(message)) {
    return `Storage chưa có policy phù hợp cho bucket “${SETTLEMENT_BUCKET}”. Xem SUPABASE_SETUP.md.`;
  }
  if (/exceed.*(file )?size|file size.*limit|maximum.*size/i.test(message)) {
    return 'Tệp vượt giới hạn 20 MB của bucket thanh lý HĐ.';
  }
  return message || 'Supabase Storage không thể hoàn tất thao tác tệp thanh lý HĐ.';
};

const formatFileSize = (size: number) => {
  if (size < 1024 * 1024) return `${Math.max(1, Math.round(size / 1024))} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
};

export function ContractSettlementAttachments({
  contract,
  canEdit,
  updateContract,
  onContractUpdated
}: ContractSettlementAttachmentsProps) {
  const { user } = useAuth();
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [isBusy, setIsBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [thumbnailUrls, setThumbnailUrls] = useState<Record<string, string>>({});
  const [viewer, setViewer] = useState<{ attachment: ContractSettlementAttachment; url: string } | null>(null);
  const [pdfZoom, setPdfZoom] = useState(100);
  const [pdfRotation, setPdfRotation] = useState(0);
  const attachments = Array.isArray(contract.settlementAttachments)
    ? contract.settlementAttachments
    : EMPTY_ATTACHMENTS;

  useEffect(() => {
    let isActive = true;
    const storageClient = supabase;
    const imageAttachments = attachments.filter(attachment => attachment.mimeType.startsWith('image/'));
    if (!storageClient || imageAttachments.length === 0) {
      setThumbnailUrls({});
      return () => { isActive = false; };
    }

    void Promise.all(imageAttachments.map(async attachment => {
      const path = attachment.thumbnailPath || attachment.highResolutionPath || attachment.storagePath;
      const { data, error } = await storageClient.storage.from(SETTLEMENT_BUCKET).createSignedUrl(path, 60 * 60);
      if (error) {
        console.error(`Không thể tạo URL xem trước tệp ${attachment.name}:`, error);
        return [attachment.id, ''] as const;
      }
      return [attachment.id, data.signedUrl] as const;
    })).then(entries => {
      if (isActive) {
        setThumbnailUrls(Object.fromEntries(entries.filter(([, url]) => Boolean(url))));
        if (entries.some(([, url]) => !url)) {
          setMessage('Một số thumbnail chưa mở được; hãy dùng nút “Xem” để thử tải lại ảnh HD.');
        }
      }
    }).catch(error => {
      if (isActive) setMessage(`Không thể tải thumbnail tệp thanh lý. ${getStorageErrorMessage(error)}`);
    });

    return () => { isActive = false; };
  }, [contract.id, attachments]);

  const persistAttachments = async (nextAttachments: ContractSettlementAttachment[]) => {
    if (!canEdit) throw new Error('Tài khoản hiện tại không có quyền sửa tệp thanh lý HĐ.');
    const updatedContract = { ...contract, settlementAttachments: nextAttachments };
    const saved = await updateContract(updatedContract);
    if (saved === undefined) throw new Error('Không thể lưu danh sách tệp thanh lý HĐ.');
    onContractUpdated(updatedContract);
  };

  const uploadFiles = async (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.currentTarget.files || []);
    event.currentTarget.value = '';
    if (!files.length) return;
    if (!supabase || !user?.id) {
      setMessage('Không thể tải tệp: chưa có phiên Supabase đang đăng nhập.');
      return;
    }

    setIsBusy(true);
    setMessage('Đang xử lý và tải tệp lên Storage...');
    const storage = supabase.storage.from(SETTLEMENT_BUCKET);
    const uploadedPaths: string[] = [];
    try {
      const addedAttachments: ContractSettlementAttachment[] = [];
      for (const file of files) {
        const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
        if (!isPdf && !file.type.startsWith('image/')) {
          throw new Error(`Tệp “${file.name}” không phải ảnh hoặc PDF.`);
        }
        if (isPdf && file.size > MAX_PDF_SIZE_BYTES) {
          throw new Error(`Tệp PDF “${file.name}” vượt quá 20 MB.`);
        }

        const id = crypto.randomUUID();
        const contractFolder = String(contract.id).replace(/[^a-zA-Z0-9_-]/g, '_');
        const basePath = `${user.id}/settlement-files/${contractFolder}/${id}`;
        if (isPdf) {
          const storagePath = `${basePath}.pdf`;
          const { error } = await storage.upload(storagePath, file, {
            contentType: 'application/pdf',
            cacheControl: '3600'
          });
          if (error) throw error;
          uploadedPaths.push(storagePath);
          addedAttachments.push({
            id,
            name: file.name,
            mimeType: 'application/pdf',
            fileSizeBytes: file.size,
            storagePath,
            rotation: 0
          });
          continue;
        }

        const variants = await compressProductImage(file);
        const thumbnailExtension = variants.thumbnail.type === 'image/webp' ? 'webp' : 'jpg';
        const highResolutionExtension = variants.highResolution.type === 'image/webp' ? 'webp' : 'jpg';
        const thumbnailPath = `${basePath}-thumb.${thumbnailExtension}`;
        const highResolutionPath = `${basePath}-hd.${highResolutionExtension}`;
        const { error: thumbnailError } = await storage.upload(thumbnailPath, variants.thumbnail, {
          contentType: variants.thumbnail.type,
          cacheControl: '31536000'
        });
        if (thumbnailError) throw thumbnailError;
        uploadedPaths.push(thumbnailPath);
        const { error: imageError } = await storage.upload(highResolutionPath, variants.highResolution, {
          contentType: variants.highResolution.type,
          cacheControl: '31536000'
        });
        if (imageError) throw imageError;
        uploadedPaths.push(highResolutionPath);
        addedAttachments.push({
          id,
          name: file.name,
          mimeType: variants.highResolution.type,
          fileSizeBytes: file.size,
          storagePath: highResolutionPath,
          thumbnailPath,
          highResolutionPath,
          rotation: 0
        });
      }

      await persistAttachments([...attachments, ...addedAttachments]);
      setMessage(`Đã lưu ${addedAttachments.length} tệp vào HĐ CTY và đồng bộ Realtime.`);
    } catch (error) {
      let cleanupWarning = '';
      if (uploadedPaths.length) {
        const { error: cleanupError } = await storage.remove(uploadedPaths);
        if (cleanupError) {
          console.error('Không thể dọn tệp Storage tải lên chưa được gắn vào HĐ:', cleanupError);
          cleanupWarning = ' Một số tệp tải dở có thể còn trong Storage.';
        }
      }
      console.error('Không thể tải tệp thanh lý HĐ lên Supabase Storage:', error);
      setMessage(`Không thể tải tệp. ${getStorageErrorMessage(error)}${cleanupWarning}`);
    } finally {
      setIsBusy(false);
    }
  };

  const removeAttachment = async (attachment: ContractSettlementAttachment) => {
    if (!supabase || !canEdit || isBusy) return;
    if (!window.confirm(`Xóa tệp “${attachment.name}” khỏi thanh lý HĐ?`)) return;
    setIsBusy(true);
    setMessage('');
    try {
      const nextAttachments = attachments.filter(item => item.id !== attachment.id);
      await persistAttachments(nextAttachments);
      const paths = [attachment.storagePath, attachment.thumbnailPath, attachment.highResolutionPath]
        .filter((path): path is string => Boolean(path));
      const { error } = await supabase.storage.from(SETTLEMENT_BUCKET).remove([...new Set(paths)]);
      if (error) {
        console.error(`Không thể xóa tệp Storage ${attachment.name}:`, error);
        setMessage(`Đã gỡ tệp khỏi HĐ nhưng Storage chưa xóa được tệp. ${getStorageErrorMessage(error)}`);
        return;
      }
      setMessage(`Đã xóa tệp “${attachment.name}” và đồng bộ HĐ CTY.`);
    } catch (error) {
      console.error(`Không thể gỡ tệp ${attachment.name} khỏi HĐ CTY:`, error);
      setMessage(`Không thể xóa tệp. ${getStorageErrorMessage(error)}`);
    } finally {
      setIsBusy(false);
    }
  };

  const saveRotation = async (attachmentId: string, rotation: number) => {
    const nextAttachments = attachments.map(attachment =>
      attachment.id === attachmentId ? { ...attachment, rotation } : attachment
    );
    await persistAttachments(nextAttachments);
  };

  const openAttachment = async (attachment: ContractSettlementAttachment) => {
    if (!supabase) {
      setMessage('Không thể xem tệp: chưa kết nối Supabase.');
      return;
    }
    setIsBusy(true);
    setMessage('');
    try {
      const path = attachment.mimeType.startsWith('image/')
        ? attachment.highResolutionPath || attachment.storagePath
        : attachment.storagePath;
      const { data, error } = await supabase.storage.from(SETTLEMENT_BUCKET).createSignedUrl(path, 60 * 60);
      if (error) throw error;
      setPdfZoom(100);
      setPdfRotation(attachment.rotation || 0);
      setViewer({ attachment, url: data.signedUrl });
    } catch (error) {
      console.error(`Không thể mở tệp thanh lý ${attachment.name}:`, error);
      setMessage(`Không thể mở tệp. ${getStorageErrorMessage(error)}`);
    } finally {
      setIsBusy(false);
    }
  };

  const savePdfRotation = async () => {
    if (!viewer || isBusy) return;
    const nextRotation = (pdfRotation + 180) % 360;
    setIsBusy(true);
    try {
      await saveRotation(viewer.attachment.id, nextRotation);
      setPdfRotation(nextRotation);
      setViewer(current => current
        ? { ...current, attachment: { ...current.attachment, rotation: nextRotation } }
        : current);
      setMessage('Đã lưu góc xoay trang PDF.');
    } catch (error) {
      setMessage(`Không thể lưu góc xoay PDF. ${getStorageErrorMessage(error)}`);
    } finally {
      setIsBusy(false);
    }
  };

  return (
    <section style={{ display: 'grid', gap: '10px', marginTop: '14px', padding: '14px', border: '1px solid #cbd5e1', borderRadius: '8px', backgroundColor: '#f8fafc' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', flexWrap: 'wrap' }}>
        <div>
          <strong style={{ color: '#334155', fontSize: '14px' }}>Tệp / ảnh thanh lý HĐ</strong>
          <div style={{ color: '#64748b', fontSize: '12px', marginTop: '3px' }}>Ảnh được nén HD; PDF giữ nguyên và lưu riêng tư trong Supabase Storage. Nếu camera bị chặn, hãy dùng “Lấy từ file”.</div>
        </div>
        {canEdit && (
          <div style={{ display: 'flex', gap: '7px', flexWrap: 'wrap' }}>
            <input ref={cameraInputRef} type="file" accept="image/*" capture="environment" multiple disabled={isBusy} onChange={event => { void uploadFiles(event); }} style={{ display: 'none' }} />
            <input ref={fileInputRef} type="file" accept="image/*,application/pdf" multiple disabled={isBusy} onChange={event => { void uploadFiles(event); }} style={{ display: 'none' }} />
            <button type="button" disabled={isBusy} onClick={() => cameraInputRef.current?.click()} style={{ padding: '8px 10px', border: 0, borderRadius: '5px', background: '#2563eb', color: '#fff', fontSize: '12px', fontWeight: 700, cursor: isBusy ? 'wait' : 'pointer' }}>
              Chụp camera
            </button>
            <button type="button" disabled={isBusy} onClick={() => fileInputRef.current?.click()} style={{ padding: '8px 10px', border: 0, borderRadius: '5px', background: '#475569', color: '#fff', fontSize: '12px', fontWeight: 700, cursor: isBusy ? 'wait' : 'pointer' }}>
              Lấy từ file
            </button>
          </div>
        )}
      </div>

      {attachments.length > 0 ? (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: '8px' }}>
          {attachments.map(attachment => {
            const isImage = attachment.mimeType.startsWith('image/');
            return (
              <div key={attachment.id} style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0, padding: '7px', border: '1px solid #e2e8f0', borderRadius: '7px', background: '#fff' }}>
                <div style={{ width: '48px', height: '48px', flex: '0 0 48px', display: 'grid', placeItems: 'center', overflow: 'hidden', borderRadius: '5px', background: '#f1f5f9', color: '#334155' }}>
                  {isImage && thumbnailUrls[attachment.id]
                    ? <img src={thumbnailUrls[attachment.id]} alt={`Ảnh thu nhỏ ${attachment.name}`} style={{ width: '100%', height: '100%', objectFit: 'cover', transform: `rotate(${attachment.rotation || 0}deg)` }} />
                    : <span aria-label={isImage ? 'Ảnh' : 'PDF'} style={{ fontSize: isImage ? '20px' : '12px', fontWeight: 800 }}>{isImage ? '▧' : 'PDF'}</span>}
                </div>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div title={attachment.name} style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: '#1e293b', fontSize: '12px', fontWeight: 700 }}>{attachment.name}</div>
                  <small style={{ color: '#64748b' }}>{formatFileSize(attachment.fileSizeBytes)}</small>
                  <div style={{ display: 'flex', gap: '8px', marginTop: '3px' }}>
                    <button type="button" disabled={isBusy} onClick={() => { void openAttachment(attachment); }} style={{ padding: 0, border: 0, background: 'transparent', color: '#1d4ed8', fontSize: '11px', fontWeight: 700, cursor: 'pointer' }}>Xem</button>
                    {canEdit && <button type="button" disabled={isBusy} onClick={() => { void removeAttachment(attachment); }} style={{ padding: 0, border: 0, background: 'transparent', color: '#b91c1c', fontSize: '11px', fontWeight: 700, cursor: 'pointer' }}>Xóa</button>}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <small style={{ color: '#64748b' }}>Chưa có tệp thanh lý đính kèm.</small>
      )}
      {isBusy && <small role="status" style={{ color: '#1d4ed8' }}>Đang xử lý tệp...</small>}
      {message && <small role="status" style={{ color: message.startsWith('Không thể') || message.includes('chưa xóa') ? '#b91c1c' : '#166534' }}>{message}</small>}

      {viewer?.attachment.mimeType.startsWith('image/') && (
        <ProductImageLightbox
          imageUrl={viewer.url}
          itemCode={contract.contractNo}
          itemName={viewer.attachment.name}
          imageLabel="chứng từ thanh lý HĐ"
          initialRotation={viewer.attachment.rotation || 0}
          preserveRotationAfterSave
          onSaveRotation={canEdit ? async rotation => {
            await saveRotation(viewer.attachment.id, rotation);
            setViewer(current => current
              ? { ...current, attachment: { ...current.attachment, rotation } }
              : current);
          } : undefined}
          onClose={() => setViewer(null)}
        />
      )}

      {viewer?.attachment.mimeType === 'application/pdf' && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`PDF ${viewer.attachment.name}`}
          onClick={() => setViewer(null)}
          style={{ position: 'fixed', inset: 0, zIndex: 1010, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '10px', padding: '14px', background: 'rgba(2, 6, 23, .94)', color: '#fff' }}
        >
          <header onClick={event => event.stopPropagation()} style={{ width: 'min(1100px, 100%)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' }}>
            <strong style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{viewer.attachment.name}</strong>
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
              <button type="button" aria-label="Thu nhỏ PDF" onClick={() => setPdfZoom(current => Math.max(50, current - 25))} style={{ padding: '7px 10px', border: 0, borderRadius: '5px', background: '#334155', color: '#fff', fontWeight: 700 }}>−</button>
              <span style={{ minWidth: '45px', textAlign: 'center' }}>{pdfZoom}%</span>
              <button type="button" aria-label="Phóng to PDF" onClick={() => setPdfZoom(current => Math.min(250, current + 25))} style={{ padding: '7px 10px', border: 0, borderRadius: '5px', background: '#334155', color: '#fff', fontWeight: 700 }}>+</button>
              {canEdit && <button type="button" disabled={isBusy} onClick={() => { void savePdfRotation(); }} style={{ padding: '7px 10px', border: 0, borderRadius: '5px', background: '#2563eb', color: '#fff', fontWeight: 700 }}>Xoay 180°</button>}
              <a href={viewer.url} target="_blank" rel="noreferrer" onClick={event => event.stopPropagation()} style={{ padding: '7px 10px', borderRadius: '5px', background: '#475569', color: '#fff', fontSize: '12px', fontWeight: 700, textDecoration: 'none' }}>Mở tab mới</a>
              <button type="button" aria-label="Đóng PDF" onClick={() => setViewer(null)} style={{ padding: '7px 10px', border: 0, borderRadius: '5px', background: '#b91c1c', color: '#fff', fontWeight: 700 }}>Đóng</button>
            </div>
          </header>
          <div onClick={event => event.stopPropagation()} style={{ width: 'min(1100px, 100%)', height: 'min(78dvh, 900px)', overflow: 'auto', borderRadius: '6px', background: '#e2e8f0' }}>
            <iframe
              key={`${viewer.attachment.id}-${pdfZoom}`}
              title={`Xem PDF ${viewer.attachment.name}`}
              src={`${viewer.url}#page=1&view=FitH&zoom=${pdfZoom}`}
              style={{ display: 'block', width: '100%', height: '100%', border: 0, transform: `rotate(${pdfRotation}deg)` }}
            />
          </div>
          <small style={{ color: '#cbd5e1' }}>PDF giữ nguyên vector để chữ rõ khi phóng to; trình duyệt có thể dùng bộ điều khiển zoom riêng.</small>
        </div>
      )}
    </section>
  );
}
