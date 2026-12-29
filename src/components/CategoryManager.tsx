import ExcelExportTable from './ExcelExportTable';
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode, type WheelEvent as ReactWheelEvent } from 'react';
import { useApp, type CategoryItem, type VehicleCategoryItem } from '../context/AppContext';
import { useAuth } from '../context/AuthContext';
import { saveDataStore } from '../services/supabaseDataService';
import { supabase } from '../services/supabaseClient';
import { formatVehicleExpiryDate as formatVehicleDate } from '../utils/vehicleExpiry';
import { recordVehicleMaintenance } from '../utils/vehicleMaintenance';
import { findClosestProductName, matchesProductNameSearch } from '../utils/productNameSearch';
import { compressProductImage, rotateProductImage180 } from '../utils/productImage';

const PRODUCT_IMAGE_BUCKET = 'catalog-images';
type CatalogCategoryTab = 'hanghoa' | 'nguyenvatlieu' | 'chiphi' | 'xe' | 'chikhac';
type DuplicateCategoryCode = {
  tab: Exclude<CatalogCategoryTab, 'xe'>;
  groupName: string;
  item: CategoryItem;
};

const getCategoryImageUrl = (item: CategoryItem) => item.image_url || item.imageUrl || '';
const normalizeCode = (value: string) => value.trim().replace(/\s+/g, '').toUpperCase();

const getCatalogImageObjectPath = (imageUrl: string) => {
  try {
    const url = new URL(imageUrl);
    const bucketPath = `/storage/v1/object/public/${PRODUCT_IMAGE_BUCKET}/`;
    const pathStart = url.pathname.indexOf(bucketPath);
    return pathStart < 0
      ? ''
      : decodeURIComponent(url.pathname.slice(pathStart + bucketPath.length));
  } catch {
    return '';
  }
};

const withCacheBuster = (url: string, version: number) =>
  `${url}${url.includes('?') ? '&' : '?'}v=${version}`;

const getProductStorageErrorMessage = (error: unknown) => {
  const message = error instanceof Error
    ? error.message
    : typeof error === 'object' && error !== null && 'message' in error
      ? String(error.message || '')
      : String(error);
  if (/bucket.*(not found|does not exist)|not found.*bucket/i.test(message)) {
    return `Chưa có bucket “${PRODUCT_IMAGE_BUCKET}”. Tạo bucket theo hướng dẫn trong SUPABASE_SETUP.md rồi thử lại.`;
  }
  if (/row-level security|policy/i.test(message)) {
    return `Storage chưa có policy phù hợp cho bucket “${PRODUCT_IMAGE_BUCKET}”. Xem SUPABASE_SETUP.md.`;
  }
  if (/exceed.*(file )?size|file size.*limit|maximum.*size/i.test(message)) {
    return `Bucket “${PRODUCT_IMAGE_BUCKET}” cần cho phép file tối đa 2 MB để lưu ảnh HD.`;
  }
  return message || 'Supabase Storage không thể hoàn tất thao tác ảnh.';
};

export interface ProductImageLightboxProps {
  imageUrl: string;
  itemCode: string;
  itemName: string;
  imageLabel?: string;
  initialRotation: number;
  preserveRotationAfterSave?: boolean;
  onSaveRotation?: (rotationDeg: number, cacheVersion: number) => Promise<void>;
  onClose: () => void;
}

export function ProductImageLightbox({ imageUrl, itemCode, itemName, imageLabel = 'hàng hóa', initialRotation, preserveRotationAfterSave = false, onSaveRotation, onClose }: ProductImageLightboxProps) {
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [rotationDeg, setRotationDeg] = useState(initialRotation);
  const [isSavingRotation, setIsSavingRotation] = useState(false);
  const [rotationMessage, setRotationMessage] = useState('');
  const viewportRef = useRef<HTMLDivElement>(null);
  const imageRef = useRef<HTMLImageElement>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pointerStarts = useRef(new Map<number, { x: number; y: number; moved: boolean }>());
  const gesture = useRef<{ distance: number; centerX: number; centerY: number; zoom: number; panX: number; panY: number } | null>(null);
  const lastTap = useRef<{ time: number; x: number; y: number } | null>(null);
  const multiTouchGesture = useRef(false);

  useEffect(() => {
    const scrollY = window.scrollY;
    const body = document.body;
    const previousBodyStyles = {
      position: body.style.position,
      top: body.style.top,
      left: body.style.left,
      right: body.style.right,
      width: body.style.width,
      overflow: body.style.overflow,
      touchAction: body.style.touchAction
    };
    body.style.position = 'fixed';
    body.style.top = `-${scrollY}px`;
    body.style.left = '0';
    body.style.right = '0';
    body.style.width = '100%';
    body.style.overflow = 'hidden';
    body.style.touchAction = 'none';
    return () => {
      body.style.position = previousBodyStyles.position;
      body.style.top = previousBodyStyles.top;
      body.style.left = previousBodyStyles.left;
      body.style.right = previousBodyStyles.right;
      body.style.width = previousBodyStyles.width;
      body.style.overflow = previousBodyStyles.overflow;
      body.style.touchAction = previousBodyStyles.touchAction;
      window.scrollTo(0, scrollY);
    };
  }, []);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  const clampPan = useCallback((nextPan: { x: number; y: number }, nextZoom: number) => {
    const viewport = viewportRef.current;
    const image = imageRef.current;
    if (!viewport || !image || !image.offsetWidth || !image.offsetHeight) return nextPan;
    const maxX = Math.max(0, (image.offsetWidth * nextZoom - viewport.clientWidth) / 2);
    const maxY = Math.max(0, (image.offsetHeight * nextZoom - viewport.clientHeight) / 2);
    return {
      x: Math.max(-maxX, Math.min(maxX, nextPan.x)),
      y: Math.max(-maxY, Math.min(maxY, nextPan.y))
    };
  }, []);

  useEffect(() => {
    const handleResize = () => setPan(current => clampPan(current, zoom));
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, [clampPan, zoom]);

  const zoomAroundPoint = (nextZoom: number, focalPoint = { x: 0, y: 0 }) => {
    const boundedZoom = Math.min(4, Math.max(1, nextZoom));
    if (boundedZoom === 1) {
      setPan({ x: 0, y: 0 });
      setZoom(1);
      return;
    }
    const nextPan = {
      x: focalPoint.x - ((focalPoint.x - pan.x) / zoom) * boundedZoom,
      y: focalPoint.y - ((focalPoint.y - pan.y) / zoom) * boundedZoom
    };
    setPan(clampPan(nextPan, boundedZoom));
    setZoom(boundedZoom);
  };

  const getViewportPoint = (clientX: number, clientY: number) => {
    const rect = viewportRef.current?.getBoundingClientRect();
    return rect
      ? { x: clientX - (rect.left + rect.width / 2), y: clientY - (rect.top + rect.height / 2) }
      : { x: 0, y: 0 };
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    pointerStarts.current.set(event.pointerId, { x: event.clientX, y: event.clientY, moved: false });
    if (pointers.current.size === 2) {
      multiTouchGesture.current = true;
      lastTap.current = null;
      const [first, second] = [...pointers.current.values()];
      const center = getViewportPoint((first.x + second.x) / 2, (first.y + second.y) / 2);
      gesture.current = {
        distance: Math.hypot(first.x - second.x, first.y - second.y),
        centerX: center.x,
        centerY: center.y,
        zoom,
        panX: pan.x,
        panY: pan.y
      };
    }
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const previous = pointers.current.get(event.pointerId);
    if (!previous) return;
    const start = pointerStarts.current.get(event.pointerId);
    if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 8) {
      pointerStarts.current.set(event.pointerId, { ...start, moved: true });
    }
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });

    if (pointers.current.size >= 2 && gesture.current) {
      const [first, second] = [...pointers.current.values()];
      const distance = Math.hypot(first.x - second.x, first.y - second.y);
      const center = getViewportPoint((first.x + second.x) / 2, (first.y + second.y) / 2);
      const baseline = gesture.current;
      const nextZoom = Math.min(4, Math.max(1, baseline.zoom * distance / Math.max(baseline.distance, 1)));
      const ratio = nextZoom / baseline.zoom;
      const nextPan = {
        x: center.x - (baseline.centerX - baseline.panX) * ratio,
        y: center.y - (baseline.centerY - baseline.panY) * ratio
      };
      setZoom(nextZoom);
      setPan(clampPan(nextPan, nextZoom));
      return;
    }

    if (zoom > 1) {
      setPan(clampPan({
        x: pan.x + event.clientX - previous.x,
        y: pan.y + event.clientY - previous.y
      }, zoom));
    }
  };

  const handlePointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const start = pointerStarts.current.get(event.pointerId);
    pointerStarts.current.delete(event.pointerId);
    pointers.current.delete(event.pointerId);
    if (pointers.current.size < 2) gesture.current = null;
    if (pointers.current.size > 0) return;
    const now = Date.now();
    const previousTap = lastTap.current;
    const isTap = start && !start.moved;
    if (isTap && !multiTouchGesture.current && previousTap && now - previousTap.time < 320 && Math.hypot(event.clientX - previousTap.x, event.clientY - previousTap.y) < 28) {
      const point = getViewportPoint(event.clientX, event.clientY);
      zoomAroundPoint(zoom > 1 ? 1 : 2.5, point);
      lastTap.current = null;
    } else if (isTap && !multiTouchGesture.current) {
      lastTap.current = { time: now, x: event.clientX, y: event.clientY };
    } else {
      lastTap.current = null;
    }
    multiTouchGesture.current = false;
  };

  const handlePointerCancel = (event: ReactPointerEvent<HTMLDivElement>) => {
    pointers.current.delete(event.pointerId);
    pointerStarts.current.delete(event.pointerId);
    gesture.current = null;
    lastTap.current = null;
    if (pointers.current.size === 0) multiTouchGesture.current = false;
  };

  const handleWheel = (event: ReactWheelEvent<HTMLDivElement>) => {
    event.preventDefault();
    const point = getViewportPoint(event.clientX, event.clientY);
    zoomAroundPoint(zoom * Math.exp(-event.deltaY * 0.0015), point);
  };

  const handleSaveRotation = async (event: React.MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    if (!onSaveRotation) return;
    setIsSavingRotation(true);
    setRotationMessage('');
    try {
      await onSaveRotation(rotationDeg, Date.now());
      if (!preserveRotationAfterSave) setRotationDeg(0);
      setRotationMessage('Đã lưu góc xoay và đồng bộ ảnh.');
    } catch (error) {
      console.error('Không thể lưu góc xoay ảnh hàng hóa:', error);
      setRotationMessage(error instanceof Error ? error.message : 'Không thể lưu góc xoay ảnh.');
    } finally {
      setIsSavingRotation(false);
    }
  };

  const zoomStep = (factor: number) => zoomAroundPoint(zoom * factor);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Ảnh ${imageLabel} phóng to`}
      onClick={onClose}
      style={{ position: 'fixed', inset: 0, zIndex: 1000, display: 'flex', flexDirection: 'column', background: 'rgba(2, 6, 23, .96)', color: '#fff', height: '100dvh', width: '100vw' }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', padding: '10px', flexWrap: 'wrap', flexShrink: 0 }}>
        <div style={{ display: 'grid', gap: '3px' }}>
          <strong>{itemCode}</strong>
          <span style={{ color: '#cbd5e1', fontSize: '13px' }}>{itemName}</span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: '6px', flexWrap: 'wrap' }}>
        <button type="button" aria-label="Thu nhỏ" title="Thu nhỏ" onClick={event => { event.stopPropagation(); zoomStep(1 / 1.25); }} style={{ border: 0, borderRadius: '6px', minWidth: '38px', padding: '8px 10px', background: '#334155', color: '#fff', fontSize: '18px', fontWeight: 700, cursor: 'pointer' }}>
          −
        </button>
        <button type="button" aria-label="Đặt lại vừa khung" title="Đặt lại vừa khung" onClick={event => { event.stopPropagation(); zoomAroundPoint(1); }} style={{ border: 0, borderRadius: '6px', padding: '8px 10px', background: '#334155', color: '#fff', fontWeight: 700, cursor: 'pointer' }}>
          1×
        </button>
        <button type="button" aria-label="Phóng to" title="Phóng to" onClick={event => { event.stopPropagation(); zoomStep(1.25); }} style={{ border: 0, borderRadius: '6px', minWidth: '38px', padding: '8px 10px', background: '#334155', color: '#fff', fontSize: '18px', fontWeight: 700, cursor: 'pointer' }}>
          +
        </button>
        <button type="button" disabled={isSavingRotation} onClick={event => { event.stopPropagation(); setRotationDeg(current => (current + 180) % 360); setRotationMessage(''); }} style={{ border: 0, borderRadius: '6px', padding: '8px 12px', background: '#2563eb', color: '#fff', fontWeight: 700, cursor: 'pointer' }}>Xoay 180°</button>
        {onSaveRotation && (
          <button type="button" disabled={isSavingRotation || rotationDeg === initialRotation} onClick={event => { void handleSaveRotation(event); }} style={{ border: 0, borderRadius: '6px', padding: '8px 12px', background: '#047857', color: '#fff', fontWeight: 700, cursor: isSavingRotation || rotationDeg === initialRotation ? 'not-allowed' : 'pointer', opacity: isSavingRotation || rotationDeg === initialRotation ? .6 : 1 }}>
            {isSavingRotation ? 'Đang lưu...' : 'Lưu góc xoay'}
          </button>
        )}
        <button type="button" aria-label="Đóng ảnh" title="Đóng" onClick={event => { event.stopPropagation(); onClose(); }} style={{ border: 0, borderRadius: '6px', minWidth: '38px', padding: '8px 10px', background: '#b91c1c', color: '#fff', fontSize: '18px', fontWeight: 700, cursor: 'pointer' }}>✕</button>
        </div>
      </div>
      <div
        ref={viewportRef}
        onClick={event => event.stopPropagation()}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
        onWheel={handleWheel}
        style={{ flex: 1, minHeight: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden', touchAction: 'none', cursor: zoom > 1 ? 'grab' : 'zoom-in', userSelect: 'none' }}
      >
        <img
          ref={imageRef}
          src={imageUrl}
          alt={`Ảnh ${imageLabel}`}
          draggable={false}
          onLoad={() => setPan(current => clampPan(current, zoom))}
          style={{ maxWidth: '90vw', maxHeight: '78vh', width: 'auto', height: 'auto', objectFit: 'contain', transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom}) rotate(${rotationDeg}deg)`, transformOrigin: 'center center', pointerEvents: 'none' }}
        />
      </div>
      {rotationMessage && <small role="status" style={{ textAlign: 'center', padding: '4px 8px', color: rotationMessage.startsWith('Đã lưu') ? '#86efac' : '#fca5a5' }}>{rotationMessage}</small>}
      <small style={{ textAlign: 'center', padding: '8px', color: '#cbd5e1', flexShrink: 0 }}>Chụm/mở hai ngón · chạm đúp · kéo ảnh khi đã phóng to · lăn chuột</small>
    </div>
  );
}

const formatVehicleDateInput = (value: string) => {
  const digits = value.replace(/\D/g, '').slice(0, 8);
  if (digits.length <= 2) return digits.length === 2 ? `${digits}/` : digits;
  const day = digits.slice(0, 2);
  if (digits.length <= 4) return `${day}/${digits.slice(2)}`;
  return `${day}/${digits.slice(2, 4)}/${digits.slice(4)}`;
};

const parseVehicleDate = (value: string) => {
  const trimmed = value.trim();
  if (!trimmed) return '';
  const match = trimmed.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!match) return null;
  const day = Number(match[1]);
  const month = Number(match[2]);
  const year = Number(match[3]);
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return null;
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
};

const getTodayISODate = () => {
  const today = new Date();
  return `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
};

export default function CategoryManager({
  initialProductCode = '',
  onInitialProductCodeHandled
}: {
  initialProductCode?: string;
  onInitialProductCodeHandled?: () => void;
} = {}) {
  const { user, hasPermission } = useAuth();
  const {
    products,
    materials,
    expensesCat,
    otherExpensesCat,
    vehicles,
    mileageLogs,
    addProduct,
    updateProduct,
    deleteProduct,
    addMaterial,
    updateMaterial,
    deleteMaterial,
    addExpenseCat,
    updateExpenseCat,
    deleteExpenseCat,
    addOtherExpenseCat,
    updateOtherExpenseCat,
    deleteOtherExpenseCat,
    addVehicle,
    updateVehicle,
    deleteVehicle,
    reloadDataInBackground
  } = useApp();

  const [activeTab, setActiveTab] = useState<CatalogCategoryTab>('hanghoa');
  const [catalogSearch, setCatalogSearch] = useState('');
  const catalogSearchInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!initialProductCode) return;
    setActiveTab('hanghoa');
    setCatalogSearch(initialProductCode);
    catalogSearchInputRef.current?.focus();
    onInitialProductCodeHandled?.();
  }, [initialProductCode, onInitialProductCodeHandled]);

  // Modal / Form States
  const [showModal, setShowModal] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const editFormRef = useRef<HTMLFormElement>(null);
  const [newProductId, setNewProductId] = useState<number | null>(null);
  const [productImageUrl, setProductImageUrl] = useState('');
  const [productImageHdUrl, setProductImageHdUrl] = useState('');
  const [productImagePath, setProductImagePath] = useState('');
  const [productImageHdPath, setProductImageHdPath] = useState('');
  const [productImagePreviewUrl, setProductImagePreviewUrl] = useState('');
  const [productImageRotation, setProductImageRotation] = useState(0);
  const [isUploadingProductImage, setIsUploadingProductImage] = useState(false);
  const [productImageMessage, setProductImageMessage] = useState('');
  const [lightboxProductId, setLightboxProductId] = useState<number | null>(null);

  useEffect(() => () => {
    if (productImagePreviewUrl.startsWith('blob:')) URL.revokeObjectURL(productImagePreviewUrl);
  }, [productImagePreviewUrl]);

  // Form chung (Hàng hóa, NVL, Chi phí)
  const [code, setCode] = useState('');
  const codeInputRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState('');
  const duplicateCodeMatches = useMemo<DuplicateCategoryCode[]>(() => {
    const normalizedCode = normalizeCode(code);
    if (!normalizedCode || editingId !== null || activeTab === 'xe' || activeTab === 'chikhac') return [];
    const groups: Array<{
      tab: Exclude<CatalogCategoryTab, 'xe'>;
      groupName: string;
      items: CategoryItem[];
    }> = [
      { tab: 'hanghoa', groupName: 'Hàng Hóa', items: products },
      { tab: 'nguyenvatlieu', groupName: 'Nguyên Vật Liệu', items: materials },
      { tab: 'chiphi', groupName: 'Chi Phí', items: expensesCat },
      { tab: 'chikhac', groupName: 'Chi Khác', items: otherExpensesCat }
    ];
    return groups
      .flatMap(group => group.items
        .filter(item => normalizeCode(item.code || '') === normalizedCode)
        .map(item => ({ tab: group.tab, groupName: group.groupName, item })))
      .sort((first, second) => Number(second.tab === activeTab) - Number(first.tab === activeTab));
  }, [activeTab, code, editingId, expensesCat, materials, otherExpensesCat, products]);
  const duplicateCodeMatch = duplicateCodeMatches[0];
  const productNameSuggestion = useMemo(() => {
    if (activeTab !== 'hanghoa') return null;
    return findClosestProductName(
      name,
      products.map(product => ({ name: product.name, code: product.code }))
    );
  }, [activeTab, name, products]);
  const [unit, setUnit] = useState('');
  const [note, setNote] = useState('');
  const [lowStockLimit, setLowStockLimit] = useState('');
  const [materialNormRows, setMaterialNormRows] = useState<Array<{
    materialId: number | null;
    materialCode: string;
    materialName: string;
    query: string;
    unit: string;
    normPerUnit: string;
  }>>([]);
  const materialNormOptions = useMemo(() => materials.slice().sort((a, b) =>
    a.name.localeCompare(b.name, 'vi', { sensitivity: 'base', numeric: true })
  ), [materials]);

  // Form Xe
  const [vehicleName, setVehicleName] = useState('');
  const [modelYear, setModelYear] = useState('');
  const [plateNo, setPlateNo] = useState('');
  const [insuranceExpiry, setInsuranceExpiry] = useState('');
  const [registrationExpiry, setRegistrationExpiry] = useState('');
  const [currentKm, setCurrentKm] = useState<number>(0);
  const [lastOilChangeKm, setLastOilChangeKm] = useState<number>(0);
  const [maintenanceIntervalKm, setMaintenanceIntervalKm] = useState('');
  const todayISODate = getTodayISODate();
  const parsedInsuranceExpiry = parseVehicleDate(insuranceExpiry);
  const parsedRegistrationExpiry = parseVehicleDate(registrationExpiry);
  const insuranceExpiryError = !insuranceExpiry.trim()
    ? 'Ngày hết hạn bảo hiểm là bắt buộc.'
    : parsedInsuranceExpiry === null
      ? 'Vui lòng nhập ngày bảo hiểm theo định dạng DD/MM/YYYY hợp lệ.'
      : parsedInsuranceExpiry < todayISODate
        ? 'Cảnh báo: Ngày hết hạn bảo hiểm không được nhỏ hơn ngày hiện tại!'
        : '';
  const registrationExpiryError = !registrationExpiry.trim()
    ? 'Ngày hết hạn đăng kiểm là bắt buộc.'
    : parsedRegistrationExpiry === null
      ? 'Vui lòng nhập ngày đăng kiểm theo định dạng DD/MM/YYYY hợp lệ.'
      : parsedRegistrationExpiry < todayISODate
        ? 'Cảnh báo: Ngày hết hạn đăng kiểm không được nhỏ hơn ngày hiện tại!'
        : '';
  const hasInvalidVehicleExpiry = Boolean(insuranceExpiryError || registrationExpiryError);

  const scrollToEditForm = () => {
    const form = editFormRef.current;
    if (!form) return;

    let scrollContainer = form.parentElement;
    while (scrollContainer && scrollContainer !== document.body) {
      const { overflowY } = window.getComputedStyle(scrollContainer);
      if (
        /(auto|scroll|overlay)/.test(overflowY) &&
        scrollContainer.scrollHeight > scrollContainer.clientHeight
      ) break;
      scrollContainer = scrollContainer.parentElement;
    }

    if (scrollContainer && scrollContainer !== document.body) {
      const scrollMarginTop = Number.parseFloat(window.getComputedStyle(form).scrollMarginTop) || 0;
      const top = scrollContainer.scrollTop +
        form.getBoundingClientRect().top -
        scrollContainer.getBoundingClientRect().top -
        scrollMarginTop;
      scrollContainer.scrollTo({ top, behavior: 'smooth' });
      return;
    }

    form.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const handleOpenForm = (item?: CategoryItem | VehicleCategoryItem, productId?: number, tabOverride?: CatalogCategoryTab) => {
    const formTab = tabOverride || activeTab;
    if (formTab !== activeTab) {
      setCatalogSearch('');
      setActiveTab(formTab);
    }
    if (item) {
      setEditingId(item.id);
      setNewProductId(null);
      if (formTab === 'xe') {
        const v = item as VehicleCategoryItem;
        setVehicleName(v.vehicleName);
        setModelYear(v.modelYear);
        setPlateNo(v.plateNo);
        setInsuranceExpiry(formatVehicleDate(v.insuranceExpiry));
        setRegistrationExpiry(formatVehicleDate(v.registrationExpiry));
        setCurrentKm(v.currentKm || 0);
        setLastOilChangeKm(v.lastOilChangeKm || 0);
        setMaintenanceIntervalKm(v.maintenanceIntervalKm ? String(v.maintenanceIntervalKm) : '');
      } else {
        const g = item as CategoryItem;
        setCode(g.code);
        setName(g.name);
        setProductImageUrl(formTab === 'hanghoa' ? getCategoryImageUrl(g) : '');
        setProductImageHdUrl(formTab === 'hanghoa' ? g.image_hd_url || '' : '');
        setProductImagePath(formTab === 'hanghoa' ? g.image_path || '' : '');
        setProductImageHdPath(formTab === 'hanghoa' ? g.image_hd_path || '' : '');
        setProductImagePreviewUrl('');
        setProductImageRotation(formTab === 'hanghoa' ? g.imageRotation || 0 : 0);
        setProductImageMessage('');
        setUnit(g.unit || '');
        setNote(g.note);
        setLowStockLimit(formTab === 'nguyenvatlieu' && Number.isFinite(Number(g.lowStockLimit))
          ? String(g.lowStockLimit ?? '')
          : '');
        setMaterialNormRows(formTab === 'hanghoa'
          ? (Array.isArray(g.materialNorms) ? g.materialNorms : []).map(norm => ({
            materialId: norm.materialId,
            materialCode: norm.materialCode,
            materialName: norm.materialName,
            query: `${norm.materialCode ? `${norm.materialCode} - ` : ''}${norm.materialName}`.trim(),
            unit: norm.unit || '',
            normPerUnit: String(norm.normPerUnit ?? '')
          }))
          : []);
      }
    } else {
      setEditingId(null);
      setNewProductId(productId || null);
      setProductImageUrl('');
      setProductImageHdUrl('');
      setProductImagePath('');
      setProductImageHdPath('');
      setProductImagePreviewUrl('');
      setProductImageRotation(0);
      setProductImageMessage('');
      setCode('');
      setName('');
      setUnit('');
      setNote('');
      setLowStockLimit('');
      setMaterialNormRows([]);
      setVehicleName('');
      setModelYear('');
      setPlateNo('');
      setInsuranceExpiry('');
      setRegistrationExpiry('');
      setCurrentKm(0);
      setLastOilChangeKm(0);
      setMaintenanceIntervalKm('');
    }
    setShowModal(true);
    if (item) window.requestAnimationFrame(scrollToEditForm);
  };

  const handleProductImageFile = async (file?: File) => {
    if (!file) return;
    if (!hasPermission('manage_settings')) {
      setProductImageMessage('Tài khoản hiện tại không có quyền cập nhật ảnh hàng hóa.');
      window.dispatchEvent(new CustomEvent('erp:permission-denied', {
        detail: 'Tài khoản hiện tại không có quyền thực hiện thao tác này.'
      }));
      return;
    }
    if (!supabase || !user?.id) {
      setProductImageMessage('Không thể tải ảnh: chưa có phiên Supabase đang đăng nhập.');
      return;
    }
    const productId = editingId || newProductId;
    if (!productId) {
      setProductImageMessage('Không xác định được mã hàng cần gắn ảnh. Vui lòng mở lại biểu mẫu.');
      return;
    }

    setIsUploadingProductImage(true);
    setProductImageMessage('Đang nén và tải ảnh lên...');
    try {
      const variants = await compressProductImage(file);
      setProductImagePreviewUrl(URL.createObjectURL(variants.thumbnail));
      const basePath = `${user.id}/products/${productId}-${crypto.randomUUID()}`;
      const thumbnailPath = `${basePath}-thumb.${variants.thumbnail.type === 'image/webp' ? 'webp' : 'jpg'}`;
      const highResolutionPath = `${basePath}-hd.${variants.highResolution.type === 'image/webp' ? 'webp' : 'jpg'}`;
      await uploadCatalogImage(thumbnailPath, variants.thumbnail);
      await uploadCatalogImage(highResolutionPath, variants.highResolution);

      const thumbnailUrl = supabase.storage.from(PRODUCT_IMAGE_BUCKET).getPublicUrl(thumbnailPath).data.publicUrl;
      const highResolutionUrl = supabase.storage.from(PRODUCT_IMAGE_BUCKET).getPublicUrl(highResolutionPath).data.publicUrl;
      setProductImageRotation(0);
      setProductImageUrl(thumbnailUrl);
      setProductImageHdUrl(highResolutionUrl);
      setProductImagePath(thumbnailPath);
      setProductImageHdPath(highResolutionPath);
      setProductImagePreviewUrl('');
      setProductImageMessage('Ảnh đã tải lên. Lưu biểu mẫu để cập nhật thông tin hàng hóa.');

      if (editingId) {
        const currentProduct = products.find(product => product.id === editingId);
        if (!currentProduct) throw new Error('Không tìm thấy hàng hóa đang sửa để lưu ảnh.');
        await updateProduct({
          ...currentProduct,
          image_url: thumbnailUrl,
          image_hd_url: highResolutionUrl,
          image_path: thumbnailPath,
          image_hd_path: highResolutionPath,
          imageUrl: undefined,
          imageRotation: 0
        });
        setProductImageMessage('Ảnh đã tải lên và đồng bộ hàng hóa.');
      }
    } catch (error) {
      console.error('Không thể nén hoặc tải ảnh hàng hóa lên Supabase Storage:', error);
      const message = error instanceof Error ? error.message : String(error);
      setProductImageMessage(message.startsWith('Chưa có bucket') || message.startsWith('Storage chưa có policy')
        ? message
        : `Không thể tải ảnh. ${message}`);
    } finally {
      setIsUploadingProductImage(false);
    }
  };

  const handleRemoveProductImage = async () => {
    if (!hasPermission('manage_settings')) {
      setProductImageMessage('Tài khoản hiện tại không có quyền cập nhật ảnh hàng hóa.');
      window.dispatchEvent(new CustomEvent('erp:permission-denied', {
        detail: 'Tài khoản hiện tại không có quyền thực hiện thao tác này.'
      }));
      return;
    }
    setProductImageUrl('');
    setProductImageHdUrl('');
    setProductImagePath('');
    setProductImageHdPath('');
    setProductImagePreviewUrl('');
    setProductImageRotation(0);
    setProductImageMessage('Đã gỡ ảnh khỏi biểu mẫu. Lưu biểu mẫu để đồng bộ thay đổi.');
    if (!editingId) return;
    const currentProduct = products.find(product => product.id === editingId);
    if (!currentProduct) return;
    try {
      await updateProduct({
        ...currentProduct,
        image_url: undefined,
        image_hd_url: undefined,
        image_path: undefined,
        image_hd_path: undefined,
        imageUrl: undefined,
        imageRotation: undefined
      });
      setProductImageMessage('Đã gỡ ảnh khỏi hàng hóa và đồng bộ. Tệp Storage cũ được giữ lại.');
    } catch (error) {
      console.error('Không thể gỡ URL ảnh hàng hóa:', error);
      setProductImageMessage('Không thể gỡ ảnh khỏi dữ liệu. Vui lòng thử lại.');
    }
  };

  const uploadCatalogImage = async (path: string, image: Blob, upsert = false) => {
    if (!supabase) throw new Error('Supabase chưa được cấu hình.');
    const { error } = await supabase.storage.from(PRODUCT_IMAGE_BUCKET).upload(path, image, {
      contentType: image.type,
      cacheControl: upsert ? '0' : '31536000',
      upsert
    });
    if (error) throw new Error(getProductStorageErrorMessage(error));
  };

  const downloadCatalogImage = async (path: string) => {
    if (!supabase) throw new Error('Supabase chưa được cấu hình.');
    const { data, error } = await supabase.storage.from(PRODUCT_IMAGE_BUCKET).download(path);
    if (error) throw new Error(getProductStorageErrorMessage(error));
    if (!data) throw new Error('Không tìm thấy ảnh trong Supabase Storage.');
    return data;
  };

  const handleSaveProductRotation = async (item: CategoryItem, rotationDeg: number, cacheVersion: number) => {
    if (!supabase || !user?.id) throw new Error('Không có phiên Supabase để lưu góc xoay.');
    if (!hasPermission('manage_settings')) {
      window.dispatchEvent(new CustomEvent('erp:permission-denied', {
        detail: 'Tài khoản hiện tại không có quyền thực hiện thao tác này.'
      }));
      throw new Error('Tài khoản hiện tại không có quyền lưu góc xoay ảnh.');
    }

    const imagePath = item.image_path || getCatalogImageObjectPath(getCategoryImageUrl(item));
    const highResolutionPath = item.image_hd_path ||
      (item.image_hd_url ? getCatalogImageObjectPath(item.image_hd_url) : imagePath);
    if (!imagePath || !highResolutionPath) {
      throw new Error(`Không xác định được đường dẫn ảnh trong bucket “${PRODUCT_IMAGE_BUCKET}”. Hãy tải ảnh lên lại.`);
    }
    const ownedPathPrefix = `${user.id}/products/`;
    if (!imagePath.startsWith(ownedPathPrefix) || !highResolutionPath.startsWith(ownedPathPrefix)) {
      throw new Error('Tài khoản hiện tại không sở hữu tệp ảnh này trong Storage.');
    }

    const highResolutionImage = await downloadCatalogImage(highResolutionPath);
    const nextHighResolution = rotationDeg === 180
      ? await rotateProductImage180(highResolutionImage, 1_600, 2 * 1024 * 1024)
      : highResolutionImage;
    await uploadCatalogImage(highResolutionPath, nextHighResolution, true);

    if (imagePath !== highResolutionPath) {
      const thumbnailImage = await downloadCatalogImage(imagePath);
      const nextThumbnail = rotationDeg === 180
        ? await rotateProductImage180(thumbnailImage, 600, 100 * 1024)
        : thumbnailImage;
      await uploadCatalogImage(imagePath, nextThumbnail, true);
    }

    const thumbnailUrl = withCacheBuster(
      supabase.storage.from(PRODUCT_IMAGE_BUCKET).getPublicUrl(imagePath).data.publicUrl,
      cacheVersion
    );
    const highResolutionUrl = withCacheBuster(
      supabase.storage.from(PRODUCT_IMAGE_BUCKET).getPublicUrl(highResolutionPath).data.publicUrl,
      cacheVersion
    );
    await updateProduct({
      ...item,
      image_url: thumbnailUrl,
      image_hd_url: highResolutionUrl,
      image_path: imagePath,
      image_hd_path: highResolutionPath,
      imageUrl: undefined,
      imageRotation: 0
    });

    if (editingId === item.id) {
      setProductImageUrl(thumbnailUrl);
      setProductImageHdUrl(highResolutionUrl);
      setProductImagePath(imagePath);
      setProductImageHdPath(highResolutionPath);
      setProductImageRotation(0);
    }
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();

    if (duplicateCodeMatch) {
      codeInputRef.current?.focus();
      return;
    }

    if (activeTab === 'xe') {
      if (!vehicleName || !plateNo) {
        alert('⚠️ Vui lòng nhập Tên xe và Biển số xe!');
        return;
      }
      const insuranceDate = parseVehicleDate(insuranceExpiry);
      const registrationDate = parseVehicleDate(registrationExpiry);
      if (!insuranceDate || !registrationDate) {
        alert(`⚠️ ${insuranceExpiryError || registrationExpiryError}`);
        return;
      }
      if (insuranceDate < todayISODate || registrationDate < todayISODate) {
        alert('⚠️ Ngày hết hạn bảo hiểm và đăng kiểm phải lớn hơn hoặc bằng ngày hiện tại!');
        return;
      }
      const intervalValue = maintenanceIntervalKm.trim() ? Number(maintenanceIntervalKm) : undefined;
      if (intervalValue !== undefined && (!Number.isFinite(intervalValue) || intervalValue <= 0)) {
        alert('⚠️ Định mức Km bảo dưỡng phải là số lớn hơn 0.');
        return;
      }
      const vehicleItem: VehicleCategoryItem = {
        id: editingId || Date.now(),
        vehicleName,
        modelYear,
        plateNo,
        insuranceExpiry: insuranceDate,
        registrationExpiry: registrationDate,
        currentKm,
        lastOilChangeKm,
        maintenanceIntervalKm: intervalValue,
        maintenanceHistory: (vehicles.find(vehicle => vehicle.id === editingId)?.maintenanceHistory || [])
          .filter(record =>
            record !== null &&
            typeof record === 'object' &&
            typeof record.date === 'string' &&
            Number.isFinite(Number(record.odometerKm))
          )
      };
      if (editingId) {
        updateVehicle(vehicleItem);
      } else {
        addVehicle(vehicleItem);
      }
    } else {
      if ((!code && activeTab !== 'chikhac') || !name) {
        alert(activeTab === 'chikhac'
          ? '⚠️ Vui lòng nhập Tên danh mục!'
          : '⚠️ Vui lòng nhập Mã và Tên danh mục!');
        return;
      }
      const minimumStock = lowStockLimit.trim() ? Number(lowStockLimit) : undefined;
      if (activeTab === 'nguyenvatlieu' &&
        minimumStock !== undefined &&
        (!Number.isFinite(minimumStock) || minimumStock < 0)) {
        alert('⚠️ Hạn mức tồn kho phải là số không âm hợp lệ.');
        return;
      }
      if (activeTab === 'hanghoa' && materialNormRows.some(row => {
        const hasInput = Boolean(row.query.trim() || row.materialName.trim() || row.normPerUnit.trim());
        const parsedNorm = Number(String(row.normPerUnit).trim().replace(',', '.'));
        return hasInput && (!row.materialName.trim() || !Number.isFinite(parsedNorm) || parsedNorm <= 0);
      })) {
        alert('⚠️ Vui lòng chọn nguyên vật liệu và nhập định mức hợp lệ cho từng dòng.');
        return;
      }
      const itemId = editingId || newProductId || Date.now();
      const materialNorms = activeTab === 'hanghoa'
        ? materialNormRows.flatMap(row => {
          const normPerUnit = Number(String(row.normPerUnit).trim().replace(',', '.'));
          const material = materialNormOptions.find(item => item.id === row.materialId);
          if (!row.materialName.trim() || !Number.isFinite(normPerUnit) || normPerUnit <= 0) return [];
          return [{
            materialId: material?.id ?? row.materialId ?? 0,
            materialCode: material?.code || row.materialCode,
            materialName: material?.name || row.materialName.trim(),
            unit: row.unit.trim() || material?.unit || '',
            normPerUnit
          }];
        })
        : undefined;
      const catItem: CategoryItem = {
        id: itemId,
        code: activeTab === 'chikhac' && !editingId ? `CHIKHAC-${itemId}` : code,
        name,
        unit: activeTab === 'chikhac' ? '' : unit.trim(),
        note,
        ...(activeTab === 'hanghoa' ? {
          image_url: productImageUrl || undefined,
          image_hd_url: productImageHdUrl || undefined,
          image_path: productImagePath || undefined,
          image_hd_path: productImageHdPath || undefined,
          imageUrl: undefined,
          imageRotation: productImageRotation || undefined
        } : {}),
        ...(activeTab === 'nguyenvatlieu' ? { lowStockLimit: minimumStock } : {}),
        ...(materialNorms ? { materialNorms } : {})
      };

      if (activeTab === 'hanghoa') {
        if (editingId) updateProduct(catItem);
        else addProduct(catItem);
      } else if (activeTab === 'nguyenvatlieu') {
        if (editingId) updateMaterial(catItem);
        else addMaterial(catItem);
      } else if (activeTab === 'chiphi') {
        if (editingId) updateExpenseCat(catItem);
        else addExpenseCat(catItem);
      } else if (activeTab === 'chikhac') {
        if (editingId) updateOtherExpenseCat(catItem);
        else addOtherExpenseCat(catItem);
      }
    }

    setShowModal(false);
  };

  const handleDelete = async (id: number | string) => {
    if (!window.confirm('❓ Bạn có chắc chắn muốn xóa mục này không?')) return;
    if (!hasPermission('manage_settings')) {
      window.dispatchEvent(new CustomEvent('erp:permission-denied', {
        detail: 'Tài khoản hiện tại không có quyền thực hiện thao tác này.'
      }));
      return;
    }
    if (!user?.id) {
      alert('Không thể xóa vì chưa xác định được tài khoản đang đăng nhập.');
      return;
    }

    let sheetName: string;
    let items: Array<CategoryItem | VehicleCategoryItem>;
    let deleteItem: () => void;
    switch (activeTab) {
      case 'hanghoa':
        sheetName = 'products';
        items = products;
        deleteItem = () => deleteProduct(id);
        break;
      case 'nguyenvatlieu':
        sheetName = 'materials';
        items = materials;
        deleteItem = () => deleteMaterial(id);
        break;
      case 'chiphi':
        sheetName = 'expensesCat';
        items = expensesCat;
        deleteItem = () => deleteExpenseCat(id);
        break;
      case 'xe':
        sheetName = 'vehicles';
        items = vehicles;
        deleteItem = () => deleteVehicle(id);
        break;
      case 'chikhac':
        sheetName = 'otherExpensesCat';
        items = otherExpensesCat;
        deleteItem = () => deleteOtherExpenseCat(id);
        break;
    }

    const nextItems = items.filter(item => String(item.id) !== String(id));
    if (nextItems.length === items.length) return;

    try {
      await saveDataStore(sheetName, user.id, nextItems);
      deleteItem();
      reloadDataInBackground();
      alert('✅ Đã xóa mục và lưu thành công lên cơ sở dữ liệu.');
    } catch (error) {
      console.error(`Không thể lưu trạng thái xóa (${sheetName}):`, error);
      const message = error instanceof Error ? error.message : String(error);
      alert(`❌ Không thể xóa mục. Dữ liệu chưa được cập nhật trong cơ sở dữ liệu.\nChi tiết: ${message}`);
    }
  };

  const handleRecordMaintenance = (vehicle: VehicleCategoryItem) => {
    const latestLogKm = (Array.isArray(mileageLogs) ? mileageLogs : [])
      .filter(log => log && log.plateNo === vehicle.plateNo)
      .reduce((latest, log) => Math.max(latest, Number(log.endKm) || 0), 0);
    const currentOdometerKm = Math.max(Number(vehicle.currentKm) || 0, latestLogKm);
    if (!window.confirm(`Xác nhận xe ${vehicle.plateNo} đã thay nhớt/bảo dưỡng tại ${currentOdometerKm} km?`)) return;
    updateVehicle(recordVehicleMaintenance(vehicle, currentOdometerKm));
  };

  const renderProductImage = (item: CategoryItem) => {
    const imageUrl = getCategoryImageUrl(item);
    return imageUrl ? (
      <button
        type="button"
        aria-label={`Phóng to ảnh ${item.name}`}
        onClick={() => setLightboxProductId(item.id)}
        style={{ display: 'block', width: '48px', height: '48px', padding: 0, border: '1px solid #cbd5e1', borderRadius: '6px', background: '#f1f5f9', overflow: 'hidden', cursor: 'zoom-in', flex: '0 0 auto' }}
      >
        <img src={imageUrl} alt={`Ảnh ${item.name}`} style={{ width: '100%', height: '100%', objectFit: 'cover', transform: `rotate(${item.imageRotation || 0}deg)` }} />
      </button>
    ) : (
      <div aria-label="Chưa có hình ảnh" style={{ width: '48px', height: '48px', display: 'grid', placeItems: 'center', border: '1px dashed #cbd5e1', borderRadius: '6px', background: '#f8fafc', color: '#94a3b8', fontSize: '10px' }}>Chưa có</div>
    );
  };

  const categoryColumns: Array<{
    key: string;
    label: string;
    render: (item: CategoryItem, index: number) => ReactNode;
  }> = [
    { key: 'stt', label: 'STT', render: (_item, index) => index + 1 },
    {
      key: 'code',
      label: 'Mã Danh Mục',
      render: item => (
        <div className="category-code-image-group">
          {activeTab === 'hanghoa' ? (
            <>
              <div className="category-code-details">
                <span>{item.code}</span>
                {item.note.trim() && <small className="category-code-note">{item.note}</small>}
              </div>
              <span className="category-image-mobile">{renderProductImage(item)}</span>
            </>
          ) : <span>{item.code}</span>}
        </div>
      )
    },
    ...(activeTab === 'hanghoa' ? [{
      key: 'image',
      label: 'Hình ảnh',
      render: renderProductImage
    }] : []),
    { key: 'name', label: 'Tên Danh Mục', render: item => item.name },
    ...(activeTab === 'hanghoa' ? [{
      key: 'materialNorms',
      label: 'Định Mức Nguyên Phụ Liệu',
      render: (item: CategoryItem) => {
        const norms = Array.isArray(item.materialNorms) ? item.materialNorms : [];
        return norms.length > 0
          ? <div style={{ display: 'grid', gap: '3px', minWidth: '220px' }}>{norms.map(norm => (
            <span key={`${norm.materialId}-${norm.materialCode}-${norm.materialName}`}>
              {norm.materialName}: <strong>{Number(norm.normPerUnit).toLocaleString('vi-VN')} {norm.unit}</strong> / sản phẩm
            </span>
          ))}</div>
          : <span style={{ color: '#64748b' }}>Chưa cấu hình</span>;
      }
    }] : []),
    { key: 'note', label: 'Ghi Chú', render: item => item.note },
    {
      key: 'actions',
      label: 'Thao tác',
      render: item => (
        <div style={{ textAlign: 'center' }}>
          <button onClick={() => handleOpenForm(item)} style={{ background: '#f59e0b', color: '#fff', border: 'none', padding: '4px 8px', borderRadius: '4px', fontSize: '11px', fontWeight: 'bold', cursor: 'pointer', marginRight: '4px' }}>Sửa</button>
          <button onClick={() => handleDelete(item.id)} style={{ background: '#ef4444', color: '#fff', border: 'none', padding: '4px 8px', borderRadius: '4px', fontSize: '11px', fontWeight: 'bold', cursor: 'pointer' }}>Xóa</button>
        </div>
      )
    }
  ];
  const visibleCategoryColumns = activeTab === 'chikhac'
    ? categoryColumns.filter(column => column.key !== 'code')
    : categoryColumns;
  const categoryList = useMemo(() => [...(
    activeTab === 'hanghoa' ? products
      : activeTab === 'nguyenvatlieu' ? materials
        : activeTab === 'chiphi' ? expensesCat
          : activeTab === 'xe' ? [] : otherExpensesCat
  )].sort((first, second) =>
    first.name.localeCompare(second.name, 'vi', { sensitivity: 'base', numeric: true }) ||
    first.code.localeCompare(second.code, 'vi', { sensitivity: 'base', numeric: true })
  ), [activeTab, products, materials, expensesCat, otherExpensesCat]);
  const filteredCategoryList = useMemo(() => {
    const query = catalogSearch.trim();
    if (!query) return categoryList;
    return categoryList.filter(item => {
      const normSearchParts = activeTab === 'hanghoa'
        ? (Array.isArray(item.materialNorms) ? item.materialNorms : []).flatMap(norm => [
          norm.materialCode,
          norm.materialName,
          norm.unit,
          norm.normPerUnit
        ])
        : [];
      const searchableText = [
        item.code,
        item.name,
        item.note,
        ...normSearchParts
      ].join(' ');
      return matchesProductNameSearch(searchableText, query);
    });
  }, [activeTab, catalogSearch, categoryList]);
  const filteredVehicles = useMemo(() => {
    const query = catalogSearch.trim();
    const sortedVehicles = [...vehicles].sort((first, second) =>
      first.vehicleName.localeCompare(second.vehicleName, 'vi', { sensitivity: 'base', numeric: true }) ||
      first.plateNo.localeCompare(second.plateNo, 'vi', { sensitivity: 'base', numeric: true })
    );
    if (!query) return sortedVehicles;
    return sortedVehicles.filter(vehicle =>
      matchesProductNameSearch([
        vehicle.vehicleName,
        vehicle.plateNo,
        vehicle.modelYear,
        vehicle.insuranceExpiry,
        vehicle.registrationExpiry
      ].join(' '), query)
    );
  }, [catalogSearch, vehicles]);
  const currentCategoryCount = activeTab === 'xe' ? vehicles.length : categoryList.length;
  const currentSearchResultCount = activeTab === 'xe' ? filteredVehicles.length : filteredCategoryList.length;
  const catalogSearchToolbar = (
    <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flex: '1 1 380px', minWidth: 0, flexWrap: 'wrap' }}>
      <div style={{ position: 'relative', display: 'flex', alignItems: 'center', flex: '1 1 260px', minWidth: 0 }}>
        <span aria-hidden="true" style={{ position: 'absolute', left: '11px', fontSize: '16px', lineHeight: 1 }}>🔍</span>
        <input
          ref={catalogSearchInputRef}
          type="text"
          aria-label="Tìm kiếm danh mục"
          placeholder="Tìm theo mã hoặc tên hàng hóa, danh mục..."
          value={catalogSearch}
          onChange={event => setCatalogSearch(event.target.value)}
          style={{ width: '100%', minWidth: 0, minHeight: '38px', boxSizing: 'border-box', padding: '8px 38px 8px 36px', border: '1px solid #cbd5e1', borderRadius: '7px', outlineColor: '#2563eb', fontSize: '13px' }}
        />
        {catalogSearch && (
          <button
            type="button"
            aria-label="Xóa tìm kiếm"
            title="Xóa từ khóa"
            onClick={() => {
              setCatalogSearch('');
              catalogSearchInputRef.current?.focus();
            }}
            style={{ position: 'absolute', right: '7px', display: 'grid', placeItems: 'center', width: '26px', height: '26px', padding: 0, border: 0, borderRadius: '50%', background: '#e2e8f0', color: '#334155', fontSize: '17px', lineHeight: 1, cursor: 'pointer' }}
          >
            ×
          </button>
        )}
      </div>
      <span aria-live="polite" style={{ color: '#475569', fontSize: '12px', whiteSpace: 'nowrap' }}>
        Tìm thấy <strong>{currentSearchResultCount}</strong> / {currentCategoryCount} mục
      </span>
    </div>
  );

  const switchCategoryTab = (tab: typeof activeTab) => {
    setShowModal(false);
    setEditingId(null);
    setCatalogSearch('');
    setActiveTab(tab);
  };

  return (
    <div style={{ background: '#fff', padding: '16px', borderRadius: '8px', boxShadow: '0 1px 3px rgba(0,0,0,0.1)' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', flexWrap: 'wrap', gap: '10px' }}>
        <h2 style={{ fontSize: '16px', fontWeight: 'bold', color: '#0f172a', margin: 0 }}>
          📑 Quản Lý Danh Mục (Hàng Hóa, NVL, Chi Phí, Xe 4 Bánh & Chi Khác)
        </h2>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          <button
            onClick={() => handleOpenForm(undefined, Date.now())}
            style={{ background: '#16a34a', color: '#fff', border: 'none', padding: '8px 14px', borderRadius: '6px', fontWeight: 'bold', fontSize: '12px', cursor: 'pointer' }}
          >
            + Thêm Mục Mới
          </button>
        </div>
      </div>

      {/* Tabs */}
      <div style={{ display: 'flex', gap: '8px', marginBottom: '16px', flexWrap: 'wrap' }}>
        <button
          role="tab"
          aria-selected={activeTab === 'hanghoa'}
          onClick={() => switchCategoryTab('hanghoa')}
          style={{ background: activeTab === 'hanghoa' ? '#2563eb' : '#f1f5f9', color: activeTab === 'hanghoa' ? '#fff' : '#334155', border: 'none', padding: '8px 14px', borderRadius: '6px', fontWeight: 'bold', fontSize: '12px', cursor: 'pointer' }}
        >
          📦 Hàng Hóa ({products?.length || 0})
        </button>
        <button
          role="tab"
          aria-selected={activeTab === 'nguyenvatlieu'}
          onClick={() => switchCategoryTab('nguyenvatlieu')}
          style={{ background: activeTab === 'nguyenvatlieu' ? '#2563eb' : '#f1f5f9', color: activeTab === 'nguyenvatlieu' ? '#fff' : '#334155', border: 'none', padding: '8px 14px', borderRadius: '6px', fontWeight: 'bold', fontSize: '12px', cursor: 'pointer' }}
        >
          🌾 Nguyên Vật Liệu ({materials?.length || 0})
        </button>
        <button
          role="tab"
          aria-selected={activeTab === 'chiphi'}
          onClick={() => switchCategoryTab('chiphi')}
          style={{ background: activeTab === 'chiphi' ? '#2563eb' : '#f1f5f9', color: activeTab === 'chiphi' ? '#fff' : '#334155', border: 'none', padding: '8px 14px', borderRadius: '6px', fontWeight: 'bold', fontSize: '12px', cursor: 'pointer' }}
        >
          💸 Chi Phí ({expensesCat?.length || 0})
        </button>
        <button
          role="tab"
          aria-selected={activeTab === 'xe'}
          onClick={() => switchCategoryTab('xe')}
          style={{ background: activeTab === 'xe' ? '#0284c7' : '#f1f5f9', color: activeTab === 'xe' ? '#fff' : '#334155', border: 'none', padding: '8px 14px', borderRadius: '6px', fontWeight: 'bold', fontSize: '12px', cursor: 'pointer' }}
        >
          🚗 Xe 4 Bánh ({vehicles?.length || 0})
        </button>
        <button
          role="tab"
          aria-selected={activeTab === 'chikhac'}
          onClick={() => switchCategoryTab('chikhac')}
          style={{ background: activeTab === 'chikhac' ? '#2563eb' : '#f1f5f9', color: activeTab === 'chikhac' ? '#fff' : '#334155', border: 'none', padding: '8px 14px', borderRadius: '6px', fontWeight: 'bold', fontSize: '12px', cursor: 'pointer' }}
        >
          🧾 Chi Khác ({otherExpensesCat?.length || 0})
        </button>
      </div>

      {/* Form Modal */}
      {showModal && (
        <form ref={editFormRef} onSubmit={handleSave} className="scroll-mt-24" style={{ background: '#f8fafc', padding: '16px', borderRadius: '8px', marginBottom: '16px', border: '1px solid #cbd5e1' }}>
          <h3 style={{ fontSize: '14px', fontWeight: 'bold', marginBottom: '12px', color: '#1e293b' }}>
            {editingId ? '✏️ Chỉnh Sửa' : '➕ Thêm Mới'} {activeTab === 'xe' ? 'Xe 4 Bánh' : 'Danh Mục'}
          </h3>
          {activeTab === 'xe' ? (
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '10px', marginBottom: '12px' }}>
              <div>
                <label style={{ display: 'block', fontSize: '12px', fontWeight: 'bold', marginBottom: '4px' }}>Tên Xe:</label>
                <input aria-label="Tên xe" type="text" required placeholder="VD: Xe Tải Isuzu..." value={vehicleName} onChange={e => setVehicleName(e.target.value)} style={{ width: '100%', padding: '8px', borderRadius: '4px', border: '1px solid #cbd5e1', fontSize: '12px' }} />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '12px', fontWeight: 'bold', marginBottom: '4px' }}>Đời Xe:</label>
                <input aria-label="Đời xe" type="text" placeholder="VD: 2022..." value={modelYear} onChange={e => setModelYear(e.target.value)} style={{ width: '100%', padding: '8px', borderRadius: '4px', border: '1px solid #cbd5e1', fontSize: '12px' }} />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '12px', fontWeight: 'bold', marginBottom: '4px' }}>Biển Số Xe:</label>
                <input aria-label="Biển số xe" type="text" required placeholder="VD: 66A-123.45..." value={plateNo} onChange={e => setPlateNo(e.target.value)} style={{ width: '100%', padding: '8px', borderRadius: '4px', border: '1px solid #cbd5e1', fontSize: '12px', fontWeight: 'bold' }} />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '12px', fontWeight: 'bold', marginBottom: '4px' }}>Hạn Bảo Hiểm:</label>
                <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', gap: '6px' }}>
                  <input aria-label="Hạn bảo hiểm" type="text" inputMode="numeric" required placeholder="DD/MM/YYYY" value={insuranceExpiry} onChange={e => setInsuranceExpiry(formatVehicleDateInput(e.target.value))} aria-invalid={Boolean(insuranceExpiryError)} style={{ width: '100%', minWidth: 0, padding: '8px', boxSizing: 'border-box', borderRadius: '4px', border: `1px solid ${insuranceExpiryError ? '#dc2626' : '#cbd5e1'}`, fontSize: '12px' }} />
                  <input type="date" aria-label="Chọn ngày hết hạn bảo hiểm" value={parsedInsuranceExpiry || ''} onChange={e => setInsuranceExpiry(formatVehicleDate(e.target.value))} style={{ width: '36px', padding: '5px', boxSizing: 'border-box', borderRadius: '4px', border: '1px solid #cbd5e1' }} />
                </div>
                <small style={{ display: 'block', marginTop: '4px', color: '#64748b' }}>Nhập DDMMYYYY, hệ thống tự thêm dấu /. Ngày phải từ hôm nay trở đi.</small>
                {insuranceExpiryError && <small role="alert" style={{ display: 'block', marginTop: '4px', color: '#b91c1c', fontWeight: 700 }}>{insuranceExpiryError}</small>}
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '12px', fontWeight: 'bold', marginBottom: '4px' }}>Hạn Đăng Kiểm:</label>
                <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', gap: '6px' }}>
                  <input aria-label="Hạn đăng kiểm" type="text" inputMode="numeric" required placeholder="DD/MM/YYYY" value={registrationExpiry} onChange={e => setRegistrationExpiry(formatVehicleDateInput(e.target.value))} aria-invalid={Boolean(registrationExpiryError)} style={{ width: '100%', minWidth: 0, padding: '8px', boxSizing: 'border-box', borderRadius: '4px', border: `1px solid ${registrationExpiryError ? '#dc2626' : '#cbd5e1'}`, fontSize: '12px' }} />
                  <input type="date" aria-label="Chọn ngày hết hạn đăng kiểm" value={parsedRegistrationExpiry || ''} onChange={e => setRegistrationExpiry(formatVehicleDate(e.target.value))} style={{ width: '36px', padding: '5px', boxSizing: 'border-box', borderRadius: '4px', border: '1px solid #cbd5e1' }} />
                </div>
                <small style={{ display: 'block', marginTop: '4px', color: '#64748b' }}>Nhập DDMMYYYY, hệ thống tự thêm dấu /. Ngày phải từ hôm nay trở đi.</small>
                {registrationExpiryError && <small role="alert" style={{ display: 'block', marginTop: '4px', color: '#b91c1c', fontWeight: 700 }}>{registrationExpiryError}</small>}
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '12px', fontWeight: 'bold', marginBottom: '4px' }}>Định Mức Km Thay Nhớt / Bảo Dưỡng:</label>
                <input aria-label="Định mức km bảo dưỡng" type="number" min="1" step="1" placeholder="Ví dụ: 5000" value={maintenanceIntervalKm} onChange={e => setMaintenanceIntervalKm(e.target.value)} style={{ width: '100%', padding: '8px', borderRadius: '4px', border: '1px solid #cbd5e1', fontSize: '12px' }} />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '12px', fontWeight: 'bold', marginBottom: '4px' }}>Số Km Lần Bảo Dưỡng Gần Nhất:</label>
                <input aria-label="Số km lần bảo dưỡng gần nhất" type="number" min="0" step="any" value={lastOilChangeKm} onChange={e => setLastOilChangeKm(Number(e.target.value) || 0)} style={{ width: '100%', padding: '8px', borderRadius: '4px', border: '1px solid #cbd5e1', fontSize: '12px' }} />
              </div>
            </div>
          ) : (
            <div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '10px', marginBottom: '12px' }}>
              {activeTab !== 'chikhac' && (
                <div>
                  <label style={{ display: 'block', fontSize: '12px', fontWeight: 'bold', marginBottom: '4px' }}>Mã Danh Mục:</label>
                  <input
                    ref={codeInputRef}
                    aria-label="Mã danh mục"
                    aria-invalid={Boolean(duplicateCodeMatch)}
                    aria-describedby={duplicateCodeMatch ? 'duplicate-category-code-warning' : undefined}
                    type="text"
                    required
                    placeholder="VD: HH-001..."
                    value={code}
                    onChange={event => setCode(event.target.value)}
                    onKeyDown={event => {
                      if (duplicateCodeMatch && event.key === 'Enter') {
                        event.preventDefault();
                        event.stopPropagation();
                      }
                    }}
                    autoCorrect="off"
                    autoCapitalize="off"
                    spellCheck={false}
                    style={{ width: '100%', padding: '8px', borderRadius: '4px', border: `1px solid ${duplicateCodeMatch ? '#dc2626' : '#cbd5e1'}`, fontSize: '12px' }}
                  />
                  {duplicateCodeMatch && (
                    <div id="duplicate-category-code-warning" role="alert" style={{ display: 'grid', gridTemplateColumns: '48px minmax(0, 1fr)', alignItems: 'center', gap: '8px', marginTop: '7px', padding: '8px', border: '1px solid #fca5a5', borderRadius: '6px', background: '#fef2f2', color: '#991b1b' }}>
                      {getCategoryImageUrl(duplicateCodeMatch.item) ? (
                        <img
                          src={getCategoryImageUrl(duplicateCodeMatch.item)}
                          alt={`Ảnh ${duplicateCodeMatch.item.name}`}
                          style={{ width: '48px', height: '48px', borderRadius: '5px', objectFit: 'cover' }}
                        />
                      ) : (
                        <div aria-label="Chưa có hình ảnh" style={{ width: '48px', height: '48px', display: 'grid', placeItems: 'center', border: '1px dashed #fca5a5', borderRadius: '5px', color: '#b91c1c', fontSize: '9px' }}>Chưa có ảnh</div>
                      )}
                      <div style={{ display: 'grid', gap: '4px', minWidth: 0 }}>
                        <strong style={{ fontSize: '12px' }}>Mã “{code}” đã tồn tại trong {duplicateCodeMatch.groupName}: {duplicateCodeMatch.item.name}</strong>
                        {duplicateCodeMatches.length > 1 && (
                          <small>Cũng trùng ở: {duplicateCodeMatches.slice(1).map(match => `${match.groupName} — ${match.item.name}`).join('; ')}</small>
                        )}
                        <button
                          type="button"
                          onClick={() => handleOpenForm(duplicateCodeMatch.item, undefined, duplicateCodeMatch.tab)}
                          style={{ justifySelf: 'start', border: 0, borderRadius: '4px', padding: '6px 9px', background: '#b91c1c', color: '#fff', fontSize: '11px', fontWeight: 700, cursor: 'pointer' }}
                        >
                          Mở sửa mục này
                        </button>
                      </div>
                    </div>
                  )}
                  {activeTab === 'hanghoa' && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '7px', marginTop: '8px' }}>
                      <input
                        id="product-camera-input"
                        type="file"
                        accept="image/*"
                        capture="environment"
                        aria-label="Chụp camera"
                        disabled={isUploadingProductImage}
                        onChange={event => { void handleProductImageFile(event.target.files?.[0]); event.currentTarget.value = ''; }}
                        style={{ display: 'none' }}
                      />
                      <input
                        id="product-file-input"
                        type="file"
                        accept="image/*"
                        aria-label="Lấy từ file"
                        disabled={isUploadingProductImage}
                        onChange={event => { void handleProductImageFile(event.target.files?.[0]); event.currentTarget.value = ''; }}
                        style={{ display: 'none' }}
                      />
                      <button type="button" disabled={isUploadingProductImage} onClick={() => {
                        try {
                          document.getElementById('product-camera-input')?.click();
                        } catch {
                          setProductImageMessage('Không mở được camera trên thiết bị này. Hãy dùng “Lấy từ file”.');
                        }
                      }} style={{ border: 0, borderRadius: '5px', padding: '7px 10px', background: '#2563eb', color: '#fff', fontSize: '11px', fontWeight: 700, cursor: isUploadingProductImage ? 'wait' : 'pointer' }}>Chụp camera</button>
                      <button type="button" disabled={isUploadingProductImage} onClick={() => {
                        try {
                          document.getElementById('product-file-input')?.click();
                        } catch {
                          setProductImageMessage('Không mở được trình chọn file. Hãy thử lại trên thiết bị này.');
                        }
                      }} style={{ border: 0, borderRadius: '5px', padding: '7px 10px', background: '#475569', color: '#fff', fontSize: '11px', fontWeight: 700, cursor: isUploadingProductImage ? 'wait' : 'pointer' }}>Lấy từ file</button>
                      {(productImagePreviewUrl || productImageUrl) && (
                        <>
                        <button type="button" aria-label="Phóng to ảnh hàng hóa" onClick={() => !productImagePreviewUrl && editingId && setLightboxProductId(editingId)} style={{ width: '40px', height: '40px', padding: 0, border: '1px solid #cbd5e1', borderRadius: '5px', overflow: 'hidden', background: '#fff', cursor: editingId && !productImagePreviewUrl ? 'zoom-in' : 'default' }}>
                          <img src={productImagePreviewUrl || productImageUrl} alt="Ảnh hàng hóa xem trước" style={{ width: '100%', height: '100%', objectFit: 'cover', transform: `rotate(${productImageRotation}deg)` }} />
                        </button>
                        <button type="button" disabled={isUploadingProductImage} onClick={() => { void handleRemoveProductImage(); }} style={{ border: 0, borderRadius: '5px', padding: '7px 10px', background: '#b91c1c', color: '#fff', fontSize: '11px', fontWeight: 700, cursor: isUploadingProductImage ? 'wait' : 'pointer' }}>Xóa ảnh</button>
                        </>
                      )}
                      <small style={{ flexBasis: '100%', color: '#64748b' }}>Nếu camera không mở hoặc thiết bị không hỗ trợ, hãy dùng “Lấy từ file”.</small>
                      {productImageMessage && <small role="status" style={{ flexBasis: '100%', color: ['Không thể', 'Không mở', 'Chưa có bucket', 'Storage chưa có policy', 'Tài khoản hiện tại'].some(prefix => productImageMessage.startsWith(prefix)) ? '#b91c1c' : '#166534' }}>{productImageMessage}</small>}
                    </div>
                  )}
                </div>
              )}
              <div>
                <label style={{ display: 'block', fontSize: '12px', fontWeight: 'bold', marginBottom: '4px' }}>Tên Danh Mục:</label>
                <input
                  aria-label="Tên danh mục"
                  aria-disabled={Boolean(duplicateCodeMatch)}
                  disabled={Boolean(duplicateCodeMatch)}
                  onFocus={event => {
                    if (duplicateCodeMatch) {
                      event.currentTarget.blur();
                      codeInputRef.current?.focus();
                    }
                  }}
                  type="text"
                  required
                  placeholder="Nhập tên..."
                  value={name}
                  onChange={event => setName(event.target.value)}
                  autoCorrect="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  style={{ width: '100%', padding: '8px', borderRadius: '4px', border: `1px solid ${duplicateCodeMatch ? '#fca5a5' : '#cbd5e1'}`, background: duplicateCodeMatch ? '#f1f5f9' : '#fff', fontSize: '12px', cursor: duplicateCodeMatch ? 'not-allowed' : 'text' }}
                />
                {productNameSuggestion && (
                  <p role="status" style={{ margin: '5px 0 0', color: '#92400e', fontSize: '12px' }}>
                    Tên gần giống hàng hóa đã có: <strong>{productNameSuggestion.name}</strong>
                    {productNameSuggestion.code ? ` · Mã hàng: ${productNameSuggestion.code}` : ''}. Vui lòng kiểm tra tên và dấu tiếng Việt.
                  </p>
                )}
              </div>
              {activeTab === 'nguyenvatlieu' && (
                <div>
                  <label style={{ display: 'block', fontSize: '12px', fontWeight: 'bold', marginBottom: '4px' }}>Hạn Mức Tồn Kho Tối Thiểu:</label>
                  <input
                    aria-label="Hạn mức tồn kho tối thiểu"
                    type="number"
                    min="0"
                    step="any"
                    placeholder="Nhập số lượng tối thiểu..."
                    value={lowStockLimit}
                    onChange={event => setLowStockLimit(event.target.value)}
                    style={{ width: '100%', padding: '8px', borderRadius: '4px', border: '1px solid #cbd5e1', fontSize: '12px' }}
                  />
                </div>
              )}
              {activeTab !== 'chikhac' && (
                <div>
                  <label style={{ display: 'block', fontSize: '12px', fontWeight: 'bold', marginBottom: '4px' }}>Đơn Vị Tính Mặc Định:</label>
                  <input
                    aria-label="Đơn vị tính mặc định"
                    type="text"
                    list="category-unit-options"
                    placeholder="VD: kg, cái, bộ..."
                    value={unit}
                    onChange={event => setUnit(event.target.value)}
                    style={{ width: '100%', padding: '8px', borderRadius: '4px', border: '1px solid #cbd5e1', fontSize: '12px' }}
                  />
                  <datalist id="category-unit-options">
                    {['cái', 'bộ', 'kg', 'lít', 'lọn', 'con', 'cuộn', 'chiếc', 'mét', 'tấm', 'thùng', 'bao', 'chai', 'hộp'].map(option => (
                      <option key={option} value={option} />
                    ))}
                  </datalist>
                </div>
              )}
              <div>
                <label style={{ display: 'block', fontSize: '12px', fontWeight: 'bold', marginBottom: '4px' }}>Ghi Chú:</label>
                <input aria-label="Ghi chú" type="text" placeholder="Nhập ghi chú..." value={note} onChange={e => setNote(e.target.value)} style={{ width: '100%', padding: '8px', borderRadius: '4px', border: '1px solid #cbd5e1', fontSize: '12px' }} />
              </div>
            </div>
            {activeTab === 'hanghoa' && (
              <section style={{ background: '#fff', border: '1px solid #bfdbfe', borderRadius: '8px', padding: '12px', marginBottom: '12px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                  <strong style={{ color: '#1d4ed8', fontSize: '13px' }}>Định mức nguyên phụ liệu / 1 sản phẩm</strong>
                  <button type="button" onClick={() => setMaterialNormRows(rows => [...rows, { materialId: null, materialCode: '', materialName: '', query: '', unit: 'kg', normPerUnit: '' }])} style={{ border: 0, borderRadius: '5px', background: '#2563eb', color: '#fff', padding: '7px 10px', fontWeight: 'bold', cursor: 'pointer' }}>+ Thêm nguyên vật liệu</button>
                </div>
                {materialNormRows.map((row, rowIndex) => {
                  const suggestions = materialNormOptions.filter(material =>
                    `${material.code} ${material.name}`.toLowerCase().includes(row.query.trim().toLowerCase())
                  ).slice(0, 12);
                  return (
                    <div key={`${rowIndex}-${row.materialCode}`} style={{ display: 'grid', gridTemplateColumns: 'minmax(220px, 2fr) minmax(100px, .7fr) minmax(140px, .8fr) 42px', gap: '8px', marginTop: '8px' }}>
                      <div style={{ position: 'relative' }}>
                        <input aria-label="Nguyên vật liệu" data-category-norm-row={rowIndex} type="search" list={`material-norm-options-${rowIndex}`} value={row.query} placeholder="Chọn hoặc nhập nguyên vật liệu..." onChange={event => setMaterialNormRows(rows => rows.map((item, index) => index === rowIndex ? { ...item, query: event.target.value, materialName: event.target.value, materialId: null, materialCode: '' } : item))} style={{ width: '100%', padding: '8px', border: '1px solid #94a3b8', borderRadius: '5px', boxSizing: 'border-box' }} />
                        {suggestions.length > 0 && (
                          <datalist id={`material-norm-options-${rowIndex}`}>
                            {suggestions.map(material => <option key={material.id} value={`${material.code ? `${material.code} - ` : ''}${material.name}`} />)}
                          </datalist>
                        )}
                        {row.query && suggestions.length > 0 && (
                          <div style={{ position: 'absolute', zIndex: 20, left: 0, right: 0, top: '100%', background: '#fff', border: '1px solid #94a3b8', borderRadius: '5px', maxHeight: '150px', overflowY: 'auto' }}>
                            {suggestions.map(material => (
                              <button type="button" key={material.id} onMouseDown={event => event.preventDefault()} onClick={() => setMaterialNormRows(rows => rows.map((item, index) => index === rowIndex ? { ...item, materialId: material.id, materialCode: material.code, materialName: material.name, query: `${material.code ? `${material.code} - ` : ''}${material.name}`, unit: material.unit || item.unit } : item))} style={{ width: '100%', display: 'block', border: 0, borderBottom: '1px solid #e2e8f0', background: '#fff', padding: '8px', textAlign: 'left', cursor: 'pointer' }}>{material.name}{material.unit ? ` · ${material.unit}` : ''}</button>
                            ))}
                          </div>
                        )}
                      </div>
                      <select aria-label="Đơn vị nguyên vật liệu" value={row.unit} onChange={event => setMaterialNormRows(rows => rows.map((item, index) => index === rowIndex ? { ...item, unit: event.target.value } : item))} style={{ width: '100%', padding: '8px', border: '1px solid #94a3b8', borderRadius: '5px' }}>
                        {[...new Set(['kg', 'lọn', 'bó', 'cái', 'mét', 'cuộn', 'tấm', 'thùng', 'bao', ...materialNormOptions.map(item => item.unit).filter(Boolean), row.unit].filter(Boolean))].map(option => <option key={String(option)} value={String(option)}>{String(option)}</option>)}
                      </select>
                      <input aria-label="Định mức nguyên vật liệu" type="text" inputMode="decimal" value={row.normPerUnit} onChange={event => setMaterialNormRows(rows => rows.map((item, index) => index === rowIndex ? { ...item, normPerUnit: event.target.value } : item))} placeholder="VD: 0.7" style={{ width: '100%', padding: '8px', border: '1px solid #94a3b8', borderRadius: '5px', boxSizing: 'border-box' }} />
                      <button type="button" aria-label="Xóa dòng nguyên vật liệu" onClick={() => setMaterialNormRows(rows => rows.filter((_item, index) => index !== rowIndex))} style={{ border: 0, borderRadius: '5px', background: '#fee2e2', color: '#b91c1c', fontSize: '17px', fontWeight: 'bold', cursor: 'pointer' }}>−</button>
                    </div>
                  );
                })}
                {materialNormRows.length === 0 && <small style={{ color: '#64748b' }}>Chưa cấu hình nguyên phụ liệu cho mã hàng này.</small>}
              </section>
            )}
            </div>
          )}

          <div style={{ display: 'flex', gap: '8px' }}>
            <button type="submit" disabled={Boolean(duplicateCodeMatch) || isUploadingProductImage || (activeTab === 'xe' && hasInvalidVehicleExpiry)} style={{ background: duplicateCodeMatch || isUploadingProductImage || (activeTab === 'xe' && hasInvalidVehicleExpiry) ? '#94a3b8' : '#16a34a', color: '#fff', border: 'none', padding: '8px 16px', borderRadius: '6px', fontWeight: 'bold', fontSize: '12px', cursor: duplicateCodeMatch || isUploadingProductImage || (activeTab === 'xe' && hasInvalidVehicleExpiry) ? 'not-allowed' : 'pointer' }}>💾 Lưu Lại</button>
            <button type="button" onClick={() => setShowModal(false)} style={{ background: '#64748b', color: '#fff', border: 'none', padding: '8px 14px', borderRadius: '6px', fontWeight: 'bold', fontSize: '12px', cursor: 'pointer' }}>Hủy</button>
          </div>
        </form>
      )}
      {activeTab === 'hanghoa' && lightboxProductId !== null && (() => {
        const item = products.find(product => product.id === lightboxProductId);
        const imageUrl = item ? item.image_hd_url || getCategoryImageUrl(item) : '';
        if (!item || !imageUrl) return null;
        return (
          <ProductImageLightbox
            key={item.id}
            imageUrl={imageUrl}
            itemCode={item.code}
            itemName={item.name}
            initialRotation={item.imageRotation || 0}
            onClose={() => setLightboxProductId(null)}
            onSaveRotation={(rotationDeg, cacheVersion) => handleSaveProductRotation(item, rotationDeg, cacheVersion)}
          />
        );
      })()}

      {/* Bảng hiển thị Xe 4 bánh */}
      {activeTab === 'xe' ? (
        <div className="w-full overflow-x-auto -webkit-overflow-scrolling-touch my-3 shadow-sm rounded-lg border border-gray-100 erp-table-scroll" style={{  }}>
          <ExcelExportTable toolbarContent={catalogSearchToolbar} style={{ borderCollapse: 'collapse', fontFamily: 'inherit' }} className="min-w-[800px] divide-y divide-gray-200 text-sm">
            <thead>
              <tr style={{ background: '#f1f5f9', textAlign: 'left', color: '#334155' }}>
                <th className="whitespace-nowrap" style={{ padding: '10px' }}>STT</th>
                <th className="whitespace-nowrap" style={{ padding: '10px' }}>Tên Xe</th>
                <th className="whitespace-nowrap" style={{ padding: '10px' }}>Đời Xe</th>
                <th className="whitespace-nowrap" style={{ padding: '10px' }}>Biển Số</th>
                <th className="whitespace-nowrap" style={{ padding: '10px' }}>Bảo Hiểm (Ngày Hết Hạn)</th>
                <th className="whitespace-nowrap" style={{ padding: '10px' }}>Giấy Đăng Kiểm (Ngày Hết Hạn)</th>
                <th className="whitespace-nowrap" style={{ padding: '10px', whiteSpace: 'nowrap' }}>Định Mức Bảo Dưỡng</th>
                <th className="whitespace-nowrap" style={{ padding: '10px' }}>Bảo Dưỡng</th>
                <th className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'center' }}>Thao tác</th>
              </tr>
            </thead>
            <tbody>
              {filteredVehicles.length > 0 ? (
                filteredVehicles.map((v, idx) => {
                  const insuranceExpiredDate = parseVehicleDate(formatVehicleDate(v.insuranceExpiry));
                  const registrationExpiredDate = parseVehicleDate(formatVehicleDate(v.registrationExpiry));
                  const maintenanceHistory = Array.isArray(v.maintenanceHistory)
                    ? v.maintenanceHistory.filter(record =>
                      record !== null &&
                      typeof record === 'object' &&
                      typeof record.date === 'string' &&
                      Number.isFinite(Number(record.odometerKm))
                    )
                    : [];
                  const hasExpiredDocument = Boolean(
                    (insuranceExpiredDate && insuranceExpiredDate < todayISODate) ||
                    (registrationExpiredDate && registrationExpiredDate < todayISODate)
                  );
                  return (
                  <tr key={v.id} style={{ borderBottom: '1px solid #f8fafc', background: hasExpiredDocument ? '#fef2f2' : idx % 2 === 0 ? '#fff' : '#fafafa' }}>
                    <td className="whitespace-nowrap" style={{ padding: '10px', fontWeight: 'bold' }}>{idx + 1}</td>
                    <td className="whitespace-nowrap" style={{ padding: '10px', fontWeight: 'bold', color: '#0f172a' }}>{v.vehicleName}</td>
                    <td className="whitespace-nowrap" style={{ padding: '10px' }}>{v.modelYear}</td>
                    <td className="whitespace-nowrap" style={{ padding: '10px', fontWeight: 'bold', color: '#2563eb' }}>{v.plateNo}</td>
                    <td className="whitespace-nowrap" style={{ padding: '10px', color: insuranceExpiredDate && insuranceExpiredDate < todayISODate ? '#b91c1c' : undefined, fontWeight: insuranceExpiredDate && insuranceExpiredDate < todayISODate ? 800 : undefined }}>
                      {formatVehicleDate(v.insuranceExpiry) || 'Chưa cập nhật'}
                      {insuranceExpiredDate && insuranceExpiredDate < todayISODate && <strong style={{ display: 'block' }}>Đã quá hạn</strong>}
                    </td>
                    <td className="whitespace-nowrap" style={{ padding: '10px', color: registrationExpiredDate && registrationExpiredDate < todayISODate ? '#b91c1c' : '#dc2626', fontWeight: 700 }}>
                      {formatVehicleDate(v.registrationExpiry) || 'Chưa cập nhật'}
                      {registrationExpiredDate && registrationExpiredDate < todayISODate && <strong style={{ display: 'block' }}>Đã quá hạn</strong>}
                    </td>
                    <td className="whitespace-nowrap" style={{ padding: '10px', fontWeight: 800, color: Number(v.maintenanceIntervalKm) > 0 ? '#1d4ed8' : '#64748b', whiteSpace: 'nowrap' }}>
                      {Number(v.maintenanceIntervalKm) > 0
                        ? `${Number(v.maintenanceIntervalKm).toLocaleString('vi-VN')} km`
                        : 'Chưa cấu hình'}
                    </td>
                    <td className="whitespace-nowrap" style={{ padding: '10px' }}>
                      <div>Hiện tại: {Number(v.currentKm || 0).toLocaleString('vi-VN')} km</div>
                      <div>Mốc: {Number(v.lastOilChangeKm || 0).toLocaleString('vi-VN')} + {Number(v.maintenanceIntervalKm || 0).toLocaleString('vi-VN')} km</div>
                      {maintenanceHistory.length ? (
                        <details style={{ marginTop: '4px', color: '#475569' }}>
                          <summary style={{ cursor: 'pointer' }}>
                            Lịch sử bảo dưỡng ({maintenanceHistory.length})
                          </summary>
                          <div style={{ display: 'grid', gap: '3px', marginTop: '4px' }}>
                            {maintenanceHistory.slice().reverse().map(record => (
                              <small key={record.id}>{record.date} · {Number(record.odometerKm).toLocaleString('vi-VN')} km</small>
                            ))}
                          </div>
                        </details>
                      ) : <small style={{ color: '#64748b' }}>Chưa có lịch sử</small>}
                      <button type="button" onClick={() => handleRecordMaintenance(v)} style={{ display: 'block', marginTop: '6px', padding: '5px 8px', border: 0, borderRadius: '5px', background: '#059669', color: '#fff', fontSize: '11px', fontWeight: 700, cursor: 'pointer' }}>
                        Đã thay & sửa chữa
                      </button>
                    </td>
                    <td className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'center' }}>
                      <button onClick={() => handleOpenForm(v)} style={{ background: '#f59e0b', color: '#fff', border: 'none', padding: '4px 8px', borderRadius: '4px', fontSize: '11px', fontWeight: 'bold', cursor: 'pointer', marginRight: '4px' }}>Sửa</button>
                      <button onClick={() => handleDelete(v.id)} style={{ background: '#ef4444', color: '#fff', border: 'none', padding: '4px 8px', borderRadius: '4px', fontSize: '11px', fontWeight: 'bold', cursor: 'pointer' }}>Xóa</button>
                    </td>
                  </tr>
                  );
                })
              ) : (
                <tr>
                  <td className="whitespace-nowrap" colSpan={9} style={{ padding: '12px', textAlign: 'center', color: '#64748b' }}>
                    {vehicles.length > 0 ? 'Không tìm thấy xe phù hợp' : 'Chưa có xe nào được thêm'}
                  </td>
                </tr>
              )}
            </tbody>
          </ExcelExportTable>
        </div>
      ) : (
        /* Bảng hiển thị Hàng hóa / NVL / Chi phí */
        <div className="w-full overflow-x-auto -webkit-overflow-scrolling-touch my-3 shadow-sm rounded-lg border border-gray-100 erp-table-scroll" style={{  }}>
          <ExcelExportTable toolbarContent={catalogSearchToolbar} style={{ borderCollapse: 'collapse', fontFamily: 'inherit' }} className="min-w-[800px] divide-y divide-gray-200 text-sm">
            <thead>
              <tr style={{ background: '#f1f5f9', textAlign: 'left', color: '#334155' }}>
                {activeTab === 'nguyenvatlieu' ? (
                  <>
                    <th className="whitespace-nowrap" style={{ padding: '10px', whiteSpace: 'nowrap' }}>STT</th>
                    <th className="whitespace-nowrap" style={{ padding: '10px', whiteSpace: 'nowrap' }}>Mã Danh Mục</th>
                    <th className="whitespace-nowrap" style={{ padding: '10px', whiteSpace: 'nowrap' }}>Tên Danh Mục</th>
                    <th className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'right', whiteSpace: 'nowrap' }}>Hạn Mức Tồn Kho</th>
                    <th className="whitespace-nowrap" style={{ padding: '10px', whiteSpace: 'nowrap' }}>Ghi Chú</th>
                    <th className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'center', whiteSpace: 'nowrap' }}>Thao tác</th>
                  </>
                ) : visibleCategoryColumns.map(column => (
                  <th className={`whitespace-nowrap${column.key === 'image' ? ' category-image-column' : ''}${activeTab === 'hanghoa' && column.key === 'note' ? ' category-note-column' : ''}`} key={column.key} style={{ padding: '10px', textAlign: column.key === 'actions' ? 'center' : 'left', whiteSpace: 'nowrap' }}>{column.label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {filteredCategoryList.length > 0 ? (
                filteredCategoryList.map((item, idx) => (
                  activeTab === 'nguyenvatlieu' ? (
                    <tr key={item.id} style={{ borderBottom: '1px solid #f8fafc', background: idx % 2 === 0 ? '#fff' : '#fafafa' }}>
                      <td className="whitespace-nowrap" style={{ padding: '10px', fontWeight: 'bold', verticalAlign: 'middle' }}>{idx + 1}</td>
                      <td className="whitespace-nowrap" style={{ padding: '10px', fontWeight: 'bold', color: '#2563eb', verticalAlign: 'middle', whiteSpace: 'nowrap' }}>{item.code}</td>
                      <td className="whitespace-nowrap" style={{ padding: '10px', fontWeight: 'bold', color: '#0f172a', verticalAlign: 'middle', whiteSpace: 'nowrap' }}>{item.name}</td>
                      <td className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'right', verticalAlign: 'middle' }}>
                        {Number(item.lowStockLimit) > 0
                          ? `${Number(item.lowStockLimit).toLocaleString('vi-VN')} ${item.unit || ''}`.trim()
                          : '—'}
                      </td>
                      <td className="whitespace-nowrap" style={{ padding: '10px', color: '#64748b', verticalAlign: 'middle' }}>{item.note}</td>
                      <td className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'center', verticalAlign: 'middle' }}>
                        <button onClick={() => handleOpenForm(item)} style={{ background: '#f59e0b', color: '#fff', border: 'none', padding: '4px 8px', borderRadius: '4px', fontSize: '11px', fontWeight: 'bold', cursor: 'pointer', marginRight: '4px' }}>Sửa</button>
                        <button onClick={() => handleDelete(item.id)} style={{ background: '#ef4444', color: '#fff', border: 'none', padding: '4px 8px', borderRadius: '4px', fontSize: '11px', fontWeight: 'bold', cursor: 'pointer' }}>Xóa</button>
                      </td>
                    </tr>
                  ) : (
                    <tr key={item.id} style={{ borderBottom: '1px solid #f8fafc', background: idx % 2 === 0 ? '#fff' : '#fafafa' }}>
                      {visibleCategoryColumns.map(column => (
                        <td className={`whitespace-nowrap${column.key === 'image' ? ' category-image-column' : ''}${activeTab === 'hanghoa' && column.key === 'note' ? ' category-note-column' : ''}`}
                          key={column.key}
                          style={{
                            padding: '10px',
                            verticalAlign: 'middle',
                            textAlign: column.key === 'actions' ? 'center' : column.key === 'lowStockLimit' ? 'right' : 'left',
                            fontWeight: column.key === 'stt' || column.key === 'code' || column.key === 'name' ? 'bold' : 'normal',
                            color: column.key === 'code' ? '#2563eb' : column.key === 'name' ? '#0f172a' : column.key === 'note' ? '#64748b' : undefined
                          }}
                        >
                          {column.render(item, idx)}
                        </td>
                      ))}
                    </tr>
                  )
                ))
              ) : (
                  <tr>
                    <td className="whitespace-nowrap" colSpan={activeTab === 'nguyenvatlieu' ? 6 : visibleCategoryColumns.length} style={{ padding: '12px', textAlign: 'center', color: '#64748b' }}>
                      {categoryList.length > 0 ? 'Không tìm thấy danh mục phù hợp' : 'Chưa có danh mục nào được thêm'}
                    </td>
                  </tr>
              )}
            </tbody>
          </ExcelExportTable>
        </div>
      )}
    </div>
  );
}