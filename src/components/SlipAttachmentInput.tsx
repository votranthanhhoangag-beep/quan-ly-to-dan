import { useEffect, useRef, useState, type ChangeEvent } from 'react';

interface SlipAttachmentInputProps {
  file: File | null;
  disabled?: boolean;
  onFileChange: (file: File | null) => void;
}

export function SlipAttachmentInput({ file, disabled = false, onFileChange }: SlipAttachmentInputProps) {
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [previewUrl, setPreviewUrl] = useState('');

  useEffect(() => {
    if (!file || !file.type.startsWith('image/')) {
      setPreviewUrl('');
      return;
    }

    const url = URL.createObjectURL(file);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const selectedFile = event.currentTarget.files?.[0] || null;
    event.currentTarget.value = '';
    onFileChange(selectedFile);
  };

  return (
    <div style={{ display: 'grid', gap: '8px', padding: '12px', border: '1px solid #cbd5e1', borderRadius: '8px', backgroundColor: '#f8fafc' }}>
      <strong style={{ color: '#334155', fontSize: '13px' }}>📸 Chứng từ / hình ảnh</strong>
      <input
        ref={cameraInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        aria-label="Chụp camera chứng từ phiếu kho"
        disabled={disabled}
        onChange={handleFileChange}
        style={{ display: 'none' }}
      />
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*,application/pdf,.pdf"
        aria-label="Lấy chứng từ phiếu kho từ file"
        disabled={disabled}
        onChange={handleFileChange}
        style={{ display: 'none' }}
      />
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '7px' }}>
        <button
          type="button"
          disabled={disabled}
          onClick={() => cameraInputRef.current?.click()}
          style={{ padding: '7px 10px', border: 0, borderRadius: '5px', backgroundColor: '#2563eb', color: '#fff', fontSize: '12px', fontWeight: 700, cursor: disabled ? 'wait' : 'pointer' }}
        >
          Chụp camera
        </button>
        <button
          type="button"
          disabled={disabled}
          onClick={() => fileInputRef.current?.click()}
          style={{ padding: '7px 10px', border: 0, borderRadius: '5px', backgroundColor: '#475569', color: '#fff', fontSize: '12px', fontWeight: 700, cursor: disabled ? 'wait' : 'pointer' }}
        >
          Lấy từ file
        </button>
      </div>
      {file && (
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0 }}>
          {previewUrl ? (
            <img src={previewUrl} alt={`Xem trước ${file.name}`} style={{ width: '52px', height: '52px', flexShrink: 0, objectFit: 'cover', borderRadius: '5px', border: '1px solid #cbd5e1' }} />
          ) : (
            <span aria-hidden="true" style={{ display: 'grid', width: '52px', height: '52px', flexShrink: 0, placeItems: 'center', borderRadius: '5px', backgroundColor: '#e2e8f0', color: '#334155', fontWeight: 700 }}>PDF</span>
          )}
          <span title={file.name} style={{ overflow: 'hidden', color: '#334155', fontSize: '12px', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{file.name}</span>
          <button
            type="button"
            disabled={disabled}
            onClick={() => onFileChange(null)}
            style={{ padding: '6px 9px', flexShrink: 0, border: 0, borderRadius: '5px', backgroundColor: '#fee2e2', color: '#b91c1c', fontSize: '11px', fontWeight: 700, cursor: disabled ? 'wait' : 'pointer' }}
          >
            Gỡ tệp
          </button>
        </div>
      )}
      {!file && <small style={{ color: '#64748b' }}>Chưa chọn tệp đính kèm.</small>}
      <small style={{ color: '#64748b' }}>Ảnh được nén và lưu bản HD trên Supabase Storage. Nếu camera bị chặn quyền hoặc không mở được, hãy dùng “Lấy từ file”.</small>
    </div>
  );
}
