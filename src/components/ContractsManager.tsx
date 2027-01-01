import ExcelExportTable from './ExcelExportTable';
import React, { useCallback, useEffectEvent, useMemo, useState, useEffect, useRef } from 'react';
import { useApp, type CategoryItem, type ContractItem, type ContractSettlement, type InvestmentEntry } from '../context/AppContext';
import { filterPhoneDigits, isValidVietnamMobileNumber } from '../utils/vietnamPhone';
import { getHighestMaterialUnitPrice, getLatestMaterialUnitPrice, matchesMaterialIdentity, matchesMaterialNameSearch } from '../utils/materialSearch';
import { usePersistentFormDraft } from '../hooks/usePersistentFormDraft';
import { createUniqueId } from '../utils/uniqueId';
import { useAuth } from '../context/AuthContext';
import { logDailyAction } from '../utils/logger';
import { ContractImageInput } from './ContractImageInput';
import type { ContractImageAsset } from './ContractImageInput';
import { saveDataStore } from '../services/supabaseDataService';
import { ErrorBoundary } from './ErrorBoundary';
import { exportTableToExcel } from '../utils/exportExcel';
import { generateContractNumber } from '../utils/companyContractNumber';
import { matchesDateRange, normalizeFilterText } from '../utils/listFilters';
import { areProductNamesEqual, findClosestProductName } from '../utils/productNameSearch';
import { getKnittingDeadlineFromFirstFrameReceipt } from '../utils/knittingDeadline';
import ExcelImportPanel from './ExcelImportPanel';
import { supabase } from '../services/supabaseClient';
import { rotateProductImage180 } from '../utils/productImage';
import { ProductImageLightbox } from './CategoryManager';
import { ContractSettlementAttachments } from './ContractSettlementAttachments';

type MaterialUnit = string;

const parseDecimalInput = (value: unknown): number => {
  const normalized = String(value ?? '').trim().replace(',', '.');
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : 0;
};

const getReceivedDeposit = (contract: ContractItem) => {
  const depositLogs = Array.isArray(contract.depositLogs) ? contract.depositLogs : [];
  const loggedDeposits = depositLogs.reduce((sum, log) => sum + (Number(log.amount) || 0), 0);
  const initialDeposit = contract.initialRequiredDeposit !== undefined
    ? Number(contract.initialRequiredDeposit) || 0
    : Math.max(0, (Number(contract.requiredDeposit) || 0) - loggedDeposits);
  return Math.max(Number(contract.requiredDeposit) || 0, initialDeposit + loggedDeposits);
};

const getParentContractGrossAmount = (contract: ContractItem) => {
  const baseAmount = Number(contract.totalAmount) ||
    (Number(contract.quantity) || 0) * (Number(contract.unitPrice) || 0);
  return Math.round(baseAmount * (1 + Math.max(0, Number(contract.vatRatePercent) || 0) / 100));
};

const calculateParentSettlement = (
  contract: ContractItem,
  acceptedQuantity: number,
  settlementAmount: number
) => {
  const unitPrice = Number(contract.unitPrice) || 0;
  const taxRate = Math.min(100, Math.max(0, Number(contract.vatRatePercent) || 0));
  const baseContractValue = Number(contract.totalAmount) || (Number(contract.quantity) || 0) * unitPrice;
  const contractValue = Math.round(baseContractValue + baseContractValue * taxRate / 100);
  const acceptedBaseValue = Math.max(0, acceptedQuantity) * unitPrice;
  const vatAmount = Math.round(acceptedBaseValue * taxRate / 100);
  const acceptedGoodsValue = Math.round(acceptedBaseValue) + vatAmount;
  const depositAmount = getReceivedDeposit(contract);
  const roundedSettlementAmount = Math.max(0, Math.round(settlementAmount));
  const totalReceived = depositAmount + roundedSettlementAmount;

  return {
    contractValue,
    acceptedQuantity,
    acceptedGoodsValue,
    vatAmount,
    depositAmount,
    settlementAmount: roundedSettlementAmount,
    totalReceived,
    discrepancy: roundedSettlementAmount - contractValue
  };
};

type ContractNumberType = 'PARENT' | 'SUB';

const getContractYear2Digit = (contractDate: string) => {
  const year = /^(\d{4})-\d{2}-\d{2}$/u.exec(contractDate)?.[1] ||
    String(new Date().getFullYear());
  return year.slice(-2);
};

const getContractGroupKey = (contract: ContractItem) =>
  String(contract.contractGroupId || contract.id);

const getNextContractNumber = (
  contracts: ContractItem[],
  contractType: ContractNumberType,
  contractDate: string,
  excludedId?: string | number | null
) => {
  const year2Digit = getContractYear2Digit(contractDate);
  const typeLabel = contractType === 'PARENT' ? 'CTY' : 'ĐAN';
  const numberPattern = new RegExp(`^HĐ-(\\d+)-${typeLabel}-${year2Digit}$`, 'iu');
  const excludedContract = excludedId === null || excludedId === undefined
    ? undefined
    : contracts.find(contract => String(contract.id) === String(excludedId));
  const excludedGroupKey = excludedContract ? getContractGroupKey(excludedContract) : undefined;
  const maxSequence = contracts.reduce((max, contract) => {
    const matchesType = contractType === 'SUB'
      ? contract.contractType === 'SUB'
      : contract.contractType === 'PARENT' || !contract.contractType;
    if (!matchesType || (excludedGroupKey && getContractGroupKey(contract) === excludedGroupKey)) return max;
    const sequence = numberPattern.exec(String(contract.contractNo || '').trim())?.[1];
    return sequence ? Math.max(max, Number(sequence)) : max;
  }, 0);

  return generateContractNumber(contractType, maxSequence + 1, year2Digit);
};

const hasDuplicateContractNumber = (
  contracts: ContractItem[],
  contractNo: string,
  contractType: ContractNumberType,
  excludedId?: string | number | null
) => {
  const normalizedNumber = contractNo.trim().toLocaleLowerCase('vi');
  if (!normalizedNumber) return false;

  const excludedContract = excludedId === null || excludedId === undefined
    ? undefined
    : contracts.find(contract => String(contract.id) === String(excludedId));
  const excludedGroupKey = excludedContract ? getContractGroupKey(excludedContract) : undefined;

  return contracts.some(contract => {
    const matchesType = contractType === 'SUB'
      ? contract.contractType === 'SUB'
      : contract.contractType === 'PARENT' || !contract.contractType;
    return matchesType &&
      (!excludedGroupKey || getContractGroupKey(contract) !== excludedGroupKey) &&
      String(contract.contractNo || '').trim().toLocaleLowerCase('vi') === normalizedNumber;
  });
};

const normalizeProductSearch = (value: unknown) => String(value ?? '')
  .toLocaleLowerCase('vi')
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .replace(/đ/g, 'd')
  .replace(/[^a-z0-9]/g, '');

const getProductDisplayName = (item?: CategoryItem) => {
  if (!item) return '';
  const name = 'productName' in item ? item.productName : item.name;
  return typeof name === 'string' ? name : '';
};

interface AccompanyingMaterial {
  materialId: number;
  materialCode: string;
  materialName: string;
  quantity: number;
  normPerUnit?: number;
  unitPrice: number;
  amount: number;
  unit: MaterialUnit;
}

interface AccompanyingMaterialFormRow {
  id: string;
  materialId: number | null;
  materialCode: string;
  materialName: string;
  query: string;
  unit: MaterialUnit;
  normPerUnit: string;
  quantity: string;
  unitPrice: string;
  isDropdownOpen: boolean;
  quantityManuallyEdited: boolean;
  unitPriceManuallyEdited?: boolean;
}

interface AdditionalProductLineDraft {
  id: string;
  recordId?: number | string;
  productCode: string;
  productName: string;
  quantity: string;
  unitPrice: string;
}

const createAdditionalProductLine = (): AdditionalProductLineDraft => ({
  id: createUniqueId('contract-line-'),
  productCode: '',
  productName: '',
  quantity: '',
  unitPrice: ''
});

const ContractListImage = ({
  contract,
  product,
  onSaveRotation
}: {
  contract: ContractItem;
  product?: CategoryItem;
  onSaveRotation?: (contract: ContractItem, rotationDeg: number, cacheVersion: number) => Promise<void>;
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const hasContractImage = Boolean(contract.contractImage);
  const thumbnailUrl = contract.contractImage || product?.image_url || product?.imageUrl || '';
  const highResolutionUrl = hasContractImage
    ? contract.contractImageHdUrl || contract.contractImage || ''
    : product?.image_hd_url || product?.image_url || product?.imageUrl || '';
  const rotation = hasContractImage
    ? contract.contractImageRotation || 0
    : product?.imageRotation || 0;

  if (!thumbnailUrl) return <span style={{ color: '#94a3b8' }}>—</span>;

  return (
    <>
      <button
        type="button"
        aria-label={`Phóng to ${hasContractImage ? 'ảnh hợp đồng' : 'ảnh hàng hóa'} ${contract.productCode}`}
        onClick={() => setIsOpen(true)}
        style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', padding: 0, border: 0, background: 'transparent', cursor: 'zoom-in' }}
      >
        <img
          src={thumbnailUrl}
          alt={`Ảnh ${contract.productCode}`}
          style={{ width: '42px', height: '42px', border: '1px solid #cbd5e1', borderRadius: '5px', objectFit: 'cover', transform: `rotate(${rotation}deg)` }}
        />
        <small style={{ color: hasContractImage ? '#166534' : '#1d4ed8', fontWeight: 700, whiteSpace: 'nowrap' }}>
          {hasContractImage ? 'Ảnh HĐ' : 'Ảnh hàng'}
        </small>
      </button>
      {isOpen && (
        <ProductImageLightbox
          imageUrl={highResolutionUrl || thumbnailUrl}
          itemCode={contract.productCode}
          itemName={contract.productName || getProductDisplayName(product)}
          imageLabel={hasContractImage ? 'hợp đồng' : 'hàng hóa tham chiếu'}
          initialRotation={rotation}
          onSaveRotation={hasContractImage && onSaveRotation
            ? (rotationDeg, cacheVersion) => onSaveRotation(contract, rotationDeg, cacheVersion)
            : undefined}
          onClose={() => setIsOpen(false)}
        />
      )}
    </>
  );
};

const contractLineInputStyle: React.CSSProperties = {
  width: '100%',
  boxSizing: 'border-box',
  padding: '7px 8px',
  border: '1px solid #cbd5e1',
  borderRadius: '5px'
};

const createAccompanyingMaterialRow = (): AccompanyingMaterialFormRow => ({
  id: `contract-material-${Date.now()}-${Math.random()}`,
  materialId: null,
  materialCode: '',
  materialName: '',
  query: '',
  unit: 'kg',
  normPerUnit: '',
  quantity: '',
  unitPrice: '',
  isDropdownOpen: false,
  quantityManuallyEdited: false
});

interface ActualExportLog {
  id: string;
  exportDate: string;
  actualQty: number;
  note?: string;
}

interface DepositLog {
  id: string;
  depositDate: string;
  amount: number;
  method: 'TIEN_MAT' | 'CHUYEN_KHOAN';
}

interface SubContractSlipData {
  parentContractNo: string;
  productCode: string;
  productName: string;
  groupName: string;
  phone: string;
  zalo: string;
  quantity: number;
  receivedQuantity: number;
  remainingQuantity: number;
  quantityUnit: string;
  unitPrice: number;
  deposit: number;
  totalAmount: number;
  createdAt: Date;
}

export type ContractManagerTab =
  | 'PARENT'
  | 'SUB'
  | 'REVISION'
  | 'FRAME_MGMT'
  | 'DEPOSIT_TRACKING'
  | 'INVESTMENT';

interface ContractsManagerProps {
  requestedEditContractId?: string | number | null;
  onEditRequestHandled?: () => void;
  requestedSettlementContractId?: string | number | null;
  onSettlementRequestHandled?: () => void;
  requestedMobileTab?: ContractManagerTab | null;
  onMobileTabHandled?: () => void;
}

export const ContractsManager: React.FC<ContractsManagerProps> = ({
  requestedEditContractId,
  onEditRequestHandled,
  requestedSettlementContractId,
  onSettlementRequestHandled,
  requestedMobileTab,
  onMobileTabHandled
}) => {
  const { user, hasPermission } = useAuth();
  const isWarehouseUser = user?.role === 'kho_to_dan';
  const appContext = useApp();
  const legacyAppContext = appContext as any;
  const {
    products,
    materials,
    contracts,
    slips = [],
    inventoryLogs = [],
    knittingExportSlips = [],
    expenses = [],
    depositSlips = [],
    isDataLoaded,
    isRefreshing,
    dataLoadError,
    reloadData,
    reloadDataInBackground,
    updateContract,
    saveContractGroup,
    completeParentContract,
    deleteContract
  } = legacyAppContext;
  const { investmentEntries, saveInvestmentEntries } = appContext;
  const contractItems: ContractItem[] = useMemo(
    () => Array.isArray(contracts)
      ? contracts.filter((item: unknown): item is ContractItem => Boolean(item) && typeof item === 'object')
      : [],
    [contracts]
  );
  const productItems: CategoryItem[] = useMemo(
    () => Array.isArray(products)
      ? products.filter((item: unknown): item is CategoryItem => Boolean(item) && typeof item === 'object')
      : [],
    [products]
  );
  const materialItems: CategoryItem[] = useMemo(
    () => Array.isArray(materials)
      ? materials.filter((item: unknown): item is CategoryItem => Boolean(item) && typeof item === 'object')
      : [],
    [materials]
  );
  const purchaseSlipItems = useMemo(
    () => Array.isArray(inventoryLogs) && inventoryLogs.length > 0
      ? inventoryLogs
      : Array.isArray(slips) ? slips : [],
    [inventoryLogs, slips]
  );
  const parentMaterialSuggestions = useMemo<CategoryItem[]>(() => {
    const suggestions = new Map<string, CategoryItem>();
    const addSuggestion = (id: number | string | undefined, code: unknown, name: unknown, unit?: unknown) => {
      const cleanName = String(name || '').trim();
      if (!cleanName) return;
      const cleanCode = String(code || '').trim();
      const key = `${cleanCode.toLowerCase()}|${cleanName.toLowerCase()}`;
      if (suggestions.has(key)) return;
      const numericId = Number(id);
      suggestions.set(key, {
        id: Number.isFinite(numericId) && numericId > 0 ? numericId : 0,
        code: cleanCode,
        name: cleanName,
        note: '',
        unit: String(unit || '').trim() || undefined
      });
    };

    materialItems.forEach(material => addSuggestion(
      material.id,
      material.code,
      material.name,
      material.unit
    ));
    contractItems.forEach((contract: any) => {
      (Array.isArray(contract?.accompanyingMaterials) ? contract.accompanyingMaterials : []).forEach((material: any) =>
        addSuggestion(material?.materialId, material?.materialCode, material?.materialName, material?.unit)
      );
    });
    (Array.isArray(slips) ? slips : []).forEach((slip: any) => {
      (Array.isArray(slip?.accompanyingMaterials) ? slip.accompanyingMaterials : []).forEach((material: any) =>
        addSuggestion(material?.materialId, material?.materialCode, material?.materialName, material?.unit)
      );
    });
    (Array.isArray(expenses) ? expenses : []).forEach((expense: any) => {
      (Array.isArray(expense?.items) ? expense.items : []).forEach((item: any) =>
        addSuggestion(item?.sourceId, item?.sourceCode, item?.name, item?.unit)
      );
    });
    return Array.from(suggestions.values()).sort((first, second) =>
      first.name.localeCompare(second.name, 'vi', { sensitivity: 'base', numeric: true })
    );
  }, [materialItems, contractItems, slips, expenses]);
  
  const today = new Date();
  const minDateString = today.toISOString().split('T')[0];
  const localTodayString = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  const addDaysToLocalDate = (dateValue: string, days: number) => {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateValue);
    if (!match) return '';
    const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
    if (
      date.getFullYear() !== Number(match[1]) ||
      date.getMonth() !== Number(match[2]) - 1 ||
      date.getDate() !== Number(match[3])
    ) return '';
    date.setDate(date.getDate() + days);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  };
  const getSuggestedParentDueDate = (
    contractDate: string,
    depositDate: string,
    noDeposit: boolean
  ) => addDaysToLocalDate(
    contractDate || (!noDeposit && depositDate) || localTodayString,
    20
  );

  // Hàm chuyển đổi ngày an toàn cho thẻ input type="date" (luôn trả về YYYY-MM-DD)
  const formatInputDate = (dateVal: unknown) => {
    if (!dateVal) return minDateString;
    if (dateVal instanceof Date) {
      return !isNaN(dateVal.getTime()) ? dateVal.toISOString().split('T')[0] : minDateString;
    }
    let dateStr = String(dateVal || '').trim();
    if (!dateStr) return minDateString;
    if (dateStr.includes('T')) {
      dateStr = dateStr.split('T')[0];
    }
    const parts = dateStr.split('-');
    if (parts.length === 3 && parts[0].length === 4) {
      return dateStr; // Đã đúng định dạng YYYY-MM-DD
    }
    if (parts.length === 3 && parts[2].length === 4) {
      return `${parts[2]}-${parts[1].padStart(2, '0')}-${parts[0].padStart(2, '0')}`; // Đổi từ DD-MM-YYYY sang YYYY-MM-DD
    }
    const localDate = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(dateStr);
    if (localDate) {
      return `${localDate[3]}-${localDate[2].padStart(2, '0')}-${localDate[1].padStart(2, '0')}`;
    }
    return minDateString;
  };

  // Hàm hiển thị định dạng Việt Nam DD-MM-YYYY
  const formatDateVN = (dateVal: unknown) => {
    if (!dateVal) return '';
    let dateStr = String(dateVal || '').trim();
    if (!dateStr) return '';
    if (dateStr.includes('T')) {
      dateStr = dateStr.split('T')[0];
    }
    const parts = dateStr.split('-');
    if (parts.length === 3) {
      if (parts[0].length === 4) {
        return `${parts[2]}-${parts[1]}-${parts[0]}`;
      }
      return `${parts[0]}-${parts[1]}-${parts[2]}`;
    }
    return dateStr;
  };

  const subtractDaysFromDate = (dateVal: unknown, days: number) => {
    const dateStr = String(dateVal || '').trim();
    if (!dateStr) return '';
    const normalizedDate = dateStr.split('T')[0];
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(normalizedDate);
    if (!match) return '';

    const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
    if (isNaN(date.getTime())) return '';
    date.setDate(date.getDate() - days);
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  };

  const formatCurrency = (val: number | string) => {
    const num = Number(val) || 0;
    return num.toLocaleString('vi-VN');
  };

  const formatParentDepositDate = (value: unknown) => {
    if (value === null || value === undefined || value === '') return '';
    const rawDate = String(value).trim();
    const datePart = rawDate.split('T')[0];
    const isoDate = /^(\d{4})-(\d{2})-(\d{2})$/.exec(datePart);
    if (isoDate) return `${isoDate[3]}/${isoDate[2]}/${isoDate[1]}`;
    const localDate = /^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/.exec(datePart);
    if (localDate) return `${localDate[1].padStart(2, '0')}/${localDate[2].padStart(2, '0')}/${localDate[3]}`;
    const parsedDate = new Date(rawDate);
    return Number.isNaN(parsedDate.getTime()) ? '' : parsedDate.toLocaleDateString('vi-VN');
  };

  const getParentDepositDate = (item: any) => {
    const dateKeys = new Set([
      'depositdate',
      'dateofdeposit',
      'depositreceiveddate',
      'ngaynhancoc',
      'ngaycoc',
      'depositreceivedat',
      'datereceiveddeposit'
    ]);
    const candidates: unknown[] = [];
    const collectDates = (record: unknown, depth = 0, isDepositContext = false) => {
      if (!record || typeof record !== 'object' || depth > 2) return;
      Object.entries(record).forEach(([key, value]) => {
        const normalizedKey = key.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
          .replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
        const nestedDepositContext = isDepositContext ||
          normalizedKey.includes('deposit') ||
          normalizedKey.includes('coc');
        if (dateKeys.has(normalizedKey) || (isDepositContext && ['date', 'ngay'].includes(normalizedKey))) {
          candidates.push(value);
        } else if (value && typeof value === 'object') {
          collectDates(value, depth + 1, nestedDepositContext);
        }
      });
    };
    collectDates(item);
    (Array.isArray(item.depositLogs) ? item.depositLogs : [])
      .filter((log: any) => Number(log.amount) > 0)
      .forEach((log: any) => candidates.push(log.depositDate));

    const matchedDepositSlips = (Array.isArray(depositSlips) ? depositSlips : [])
      .filter((slip: any) =>
        String(slip.contractNo || '').trim().toLowerCase() ===
          String(item.contractNo || '').trim().toLowerCase() &&
        Number(slip.amount) > 0
      )
      .sort((first: any, second: any) =>
        String(first.date || '').localeCompare(String(second.date || ''))
      );
    matchedDepositSlips.forEach((slip: any) => candidates.push(slip.date));

    for (const candidate of candidates) {
      const formatted = formatParentDepositDate(candidate);
      if (formatted) return formatted;
    }
    return '';
  };

  const handleDepositChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const rawVal = e.target.value.replace(/\D/g, '');
    setRequiredDeposit(rawVal);
  };

  const [activeTab, setActiveTab] = useState<ContractManagerTab>(isWarehouseUser ? 'SUB' : 'PARENT');
  const contractsManagerRef = useRef<HTMLDivElement>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const submissionLock = useRef(false);
  const [investmentDate, setInvestmentDate] = useState(minDateString);
  const [investmentAmount, setInvestmentAmount] = useState('');
  const [investmentContributor, setInvestmentContributor] = useState('Huỳnh Minh Khánh');
  const [investmentNote, setInvestmentNote] = useState('');
  const [investmentFromDate, setInvestmentFromDate] = useState('');
  const [investmentToDate, setInvestmentToDate] = useState('');
  const [editingInvestmentId, setEditingInvestmentId] = useState<string | null>(null);
  const [investmentError, setInvestmentError] = useState('');
  const { formDraftProps, clearDraft } = usePersistentFormDraft(
    `contracts-${activeTab === 'SUB' ? 'sub' : 'parent'}`
  );
  const [listTab, setListTab] = useState<'PARENT_LIST' | 'SUB_LIST'>(isWarehouseUser ? 'SUB_LIST' : 'PARENT_LIST');
  const [editingId, setEditingId] = useState<string | number | null>(null);
  const [depositTrackingProductFilter, setDepositTrackingProductFilter] = useState('');
  const [depositTrackingSubContractFilter, setDepositTrackingSubContractFilter] = useState('');

  // Filter state
  const [frameSearchKw, setFrameSearchKw] = useState<string>('');
  const [frameStatusFilter, setFrameStatusFilter] = useState<'ALL' | 'INCOMPLETE' | 'COMPLETED'>('ALL');
  const [frameExportContract, setFrameExportContract] = useState<any | null>(null);
  const [frameExportDate, setFrameExportDate] = useState<string>(minDateString);
  const [frameExportQty, setFrameExportQty] = useState<string>('');
  const [frameContractQty, setFrameContractQty] = useState<string>('');
  const [frameDepositAmount, setFrameDepositAmount] = useState<string>('');
  const [frameDepositMethod, setFrameDepositMethod] = useState<'TIEN_MAT' | 'CHUYEN_KHOAN'>('CHUYEN_KHOAN');
  const [isProductCodeDropdownOpen, setIsProductCodeDropdownOpen] = useState(false);
  const [productCodeDropdownQuery, setProductCodeDropdownQuery] = useState('');

  // State HĐ CTY
  const [companyName, setCompanyName] = useState<string>('');
  const [parentContractNo, setParentContractNo] = useState<string>('');
  const [isParentContractNoManuallyEdited, setIsParentContractNoManuallyEdited] = useState(false);
  const [contractDateParent, setContractDateParent] = useState<string>('');
  const [depositDateParent, setDepositDateParent] = useState<string>(localTodayString);
  const [noDepositParent, setNoDepositParent] = useState(false);
  const [companyVatRatePercent, setCompanyVatRatePercent] = useState('');
  const [parentAdditionalLines, setParentAdditionalLines] = useState<AdditionalProductLineDraft[]>([]);
  const depositInputRef = useRef<HTMLInputElement>(null);
  const [settlementContract, setSettlementContract] = useState<ContractItem | null>(null);
  const [settlementAmount, setSettlementAmount] = useState('');
  const [settlementDate, setSettlementDate] = useState(minDateString);
  const [settlementNote, setSettlementNote] = useState('');
  const [isSettlementSaving, setIsSettlementSaving] = useState(false);
  const settlementSubmissionLock = useRef(false);

  // State HĐ TỔ ĐAN
  const [productCode, setProductCode] = useState<string>('');
  const [subContractNo, setSubContractNo] = useState<string>('');
  const [isSubContractNoManuallyEdited, setIsSubContractNoManuallyEdited] = useState(false);
  const [contractDateSub, setContractDateSub] = useState<string>('');
  const contractImageReferenceProduct = productItems.find(item =>
    String(item.code || item.id).trim().toLocaleLowerCase('vi') ===
    String(productCode).trim().toLocaleLowerCase('vi')
  );
  const contractImageReference = contractImageReferenceProduct
    ? {
      imageUrl: contractImageReferenceProduct.image_url || contractImageReferenceProduct.imageUrl || '',
      highResolutionUrl: contractImageReferenceProduct.image_hd_url ||
        contractImageReferenceProduct.image_url ||
        contractImageReferenceProduct.imageUrl ||
        '',
      rotation: contractImageReferenceProduct.imageRotation || 0
    }
    : undefined;
  const [selectedParentNo, setSelectedParentNo] = useState<string>('');
  const [productName, setProductName] = useState<string>('');
  const [subAdditionalLines, setSubAdditionalLines] = useState<AdditionalProductLineDraft[]>([]);
  const [craftGroupLeader, setCraftGroupLeader] = useState<string>('');
  const [houseNumber, setHouseNumber] = useState<string>('');
  const [ward, setWard] = useState<string>('');
  const [province, setProvince] = useState<string>('');
  const [phone, setPhone] = useState<string>('');
  const [zalo, setZalo] = useState<string>('');
  const [requiredDeposit, setRequiredDeposit] = useState<string>('');
  const [depositMethod, setDepositMethod] = useState<'TIEN_MAT' | 'CHUYEN_KHOAN'>('TIEN_MAT');

  // Cấu hình BỘ / CÁI THEO SIZE / CẢ HAI
  const [itemTypeOption, setItemTypeOption] = useState<'BO' | 'CAI' | 'CA_HAI'>('BO');
  const [sizeQuantities, setSizeQuantities] = useState<{ [key: string]: string }>({});
  const [sizePrices, setSizePrices] = useState<{ [key: string]: string }>({});
  const [boQuantity, setBoQuantity] = useState<string>('');
  const [subContractMaterials, setSubContractMaterials] = useState<AccompanyingMaterialFormRow[]>([
    createAccompanyingMaterialRow()
  ]);
  const [parentContractMaterials, setParentContractMaterials] = useState<AccompanyingMaterialFormRow[]>([
    createAccompanyingMaterialRow()
  ]);
  const safeSizeQuantities = sizeQuantities && typeof sizeQuantities === 'object' && !Array.isArray(sizeQuantities)
    ? sizeQuantities
    : {};
  const safeSizePrices = sizePrices && typeof sizePrices === 'object' && !Array.isArray(sizePrices)
    ? sizePrices
    : {};
  const safeSubContractMaterials = Array.isArray(subContractMaterials)
    ? subContractMaterials.filter((row): row is AccompanyingMaterialFormRow =>
      Boolean(row) && typeof row === 'object')
    : [];

  const [unit, setUnit] = useState<string>('Bộ');
  const [quantity, setQuantity] = useState<string>('');
  const [unitPrice, setUnitPrice] = useState<string>('');
  const [dueDate, setDueDate] = useState<string>(getSuggestedParentDueDate('', localTodayString, false));
  const [isDueDateManuallyEdited, setIsDueDateManuallyEdited] = useState(false);
  const [contractImage, setContractImage] = useState<string>('');
  const [contractImageHdUrl, setContractImageHdUrl] = useState('');
  const [contractImagePath, setContractImagePath] = useState('');
  const [contractImageHdPath, setContractImageHdPath] = useState('');
  const [contractImageRotation, setContractImageRotation] = useState(0);
  const [isUploadingContractImage, setIsUploadingContractImage] = useState(false);
  const [note, setNote] = useState<string>('');
  const [contractQty, setContractQty] = useState<string>('0');
  const [isContractQtyManuallyEdited, setIsContractQtyManuallyEdited] = useState(false);
  const [exportLogs, setExportLogs] = useState<ActualExportLog[]>([]);
  const [newDate, setNewDate] = useState<string>(minDateString);
  const [newQty, setNewQty] = useState<string>('');
  const [newNote, setNewNote] = useState<string>('');
  const subContractActualReceived = useMemo(() => {
    const loggedQuantity = (Array.isArray(exportLogs) ? exportLogs : [])
      .reduce((sum, log) => sum + (Number(log.actualQty) || 0), 0);
    return loggedQuantity + (Number(newQty) || 0);
  }, [exportLogs, newQty]);
  const parentMaterialNormsSignature = parentContractMaterials.map(row =>
    `${row.id}:${row.normPerUnit}`
  ).join('|');
  const subContractMaterialNormsSignature = subContractMaterials.map(row =>
    `${row.id}:${row.normPerUnit}`
  ).join('|');

  useEffect(() => {
    if (activeTab !== 'PARENT') return;
    const contractQuantity = Number(quantity) || 0;
    setParentContractMaterials(rows => {
      let changed = false;
      const nextRows = rows.map(row => {
      const normPerUnit = parseDecimalInput(row.normPerUnit);
      if (contractQuantity <= 0) {
        if (row.quantity === '') return row;
        changed = true;
        return { ...row, quantity: '' };
      }
      if (normPerUnit <= 0) return row;
      const calculatedQuantity = contractQuantity * normPerUnit;
      const nextQuantity = Number.isFinite(calculatedQuantity) && calculatedQuantity > 0
        ? String(Number(calculatedQuantity.toFixed(6)))
        : '';
      if (row.quantity === nextQuantity) return row;
      changed = true;
      return {
        ...row,
        quantity: nextQuantity,
        quantityManuallyEdited: false
      };
      });
      return changed ? nextRows : rows;
    });
  }, [activeTab, quantity, parentMaterialNormsSignature]);

  useEffect(() => {
    if (activeTab !== 'SUB') return;
    const contractQuantity = subContractActualReceived;
    setSubContractMaterials(rows => {
      let changed = false;
      const nextRows = rows.map(row => {
        const normPerUnit = parseDecimalInput(row.normPerUnit);
        if (contractQuantity <= 0) {
          if (row.quantity === '') return row;
          changed = true;
          return { ...row, quantity: '' };
        }
        if (normPerUnit <= 0) return row;
        const calculatedQuantity = contractQuantity * normPerUnit;
        const nextQuantity = Number.isFinite(calculatedQuantity) && calculatedQuantity > 0
          ? String(Number(calculatedQuantity.toFixed(6)))
          : '';
        if (row.quantity === nextQuantity) return row;
        changed = true;
        return { ...row, quantity: nextQuantity, quantityManuallyEdited: false };
      });
      return changed ? nextRows : rows;
    });
  }, [activeTab, subContractActualReceived, subContractMaterialNormsSignature]);

  useEffect(() => {
    if (activeTab !== 'SUB') return;
    setSubContractMaterials(rows => {
      let changed = false;
      const nextRows = rows.map(row => {
        if (row.unitPriceManuallyEdited || parseDecimalInput(row.unitPrice) > 0) return row;
        const material = materialItems.find(item => matchesMaterialIdentity(item, row));
        if (!material) return row;
        const highestPrice = getHighestMaterialUnitPrice(material, purchaseSlipItems, expenses);
        if (highestPrice <= 0 || row.unitPrice === String(highestPrice)) return row;
        changed = true;
        return { ...row, unitPrice: String(highestPrice) };
      });
      return changed ? nextRows : rows;
    });
  }, [activeTab, materialItems, purchaseSlipItems, expenses]);

  // Số lượng HĐ Tổ Đan & Tiến độ nhận khung

  const [searchKeyword, setSearchKeyword] = useState<string>('');
  const [productCodeFilter, setProductCodeFilter] = useState('');
  const [contractFromDate, setContractFromDate] = useState('');
  const [contractToDate, setContractToDate] = useState('');
  const contractTableRef = useRef<HTMLTableElement | null>(null);
  const [subContractSlipData, setSubContractSlipData] = useState<SubContractSlipData | null>(null);
  const [isProcessingSubContractSlipImage, setIsProcessingSubContractSlipImage] = useState(false);
  const subContractSlipImageRef = useRef<HTMLDivElement>(null);
  const isSubContractSlipOpen = subContractSlipData !== null;

  useEffect(() => {
    if (!isSubContractSlipOpen && !frameExportContract) return;

    const handleModalKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setSubContractSlipData(null);
      setFrameExportContract(null);
    };

    window.addEventListener('keydown', handleModalKeyDown);
    return () => window.removeEventListener('keydown', handleModalKeyDown);
  }, [isSubContractSlipOpen, frameExportContract]);

  const getMaxSizesFromCode = (codeStr: unknown): number => {
    if (!codeStr || typeof codeStr !== 'string') return 1;
    if (codeStr.includes('/')) {
      const parts = codeStr.trim().split('/');
      const lastPart = parts[parts.length - 1];
      const num = parseInt(lastPart, 10);
      if (!isNaN(num) && num > 1 && num <= 20) return num;
    }
    return 1;
  };

  const getUnitFromProductCode = (codeStr: unknown): string | undefined => {
    if (!codeStr || typeof codeStr !== 'string') return undefined;
    const suffix = /\/(\d+)\s*$/.exec(codeStr.trim())?.[1];
    if (!suffix) return undefined;

    const sizeCount = Number(suffix);
    if (sizeCount === 1) return 'Cái';
    if (sizeCount > 1) return 'Bộ';
    return undefined;
  };

  const maxAllowedSizes = Math.min(20, Math.max(1, Number(getMaxSizesFromCode(productCode)) || 1));
  const isSinglePieceProduct = /\/1\s*$/.test(String(productCode || '').trim())
    || (maxAllowedSizes === 1 && String(unit || '').toLowerCase() === 'cái');
  const isSetItem = !isSinglePieceProduct && (maxAllowedSizes > 1 || String(unit || '').toLowerCase() === 'bộ');

  // Tính toán Thành Tiền & Số tiền còn lại cho HĐ Cty
  const parentQtyNum = Number(quantity) || 0;
  const parentPriceNum = Number(unitPrice) || 0;
  const parentBaseAmount = parentQtyNum * parentPriceNum +
    parentAdditionalLines.reduce((sum, line) =>
      sum + (Number(line.quantity) || 0) * (Number(line.unitPrice) || 0), 0);
  const parentTotalAmount = Math.round(parentBaseAmount *
    (1 + Math.max(0, Number(companyVatRatePercent) || 0) / 100));
  const parentDepositNum = Number(requiredDeposit) || 0;
  const effectiveParentDeposit = noDepositParent ? 0 : parentDepositNum;
  const parentRemainingAmount = Math.max(0, parentTotalAmount - effectiveParentDeposit);
  const parentMaterialTotals = useMemo(() => {
    const totals = new Map<string, { name: string; unit: string; quantity: number; amount: number }>();
    const addMaterial = (name: string, unit: string, quantity: number, amount: number, identity: string) => {
      if (!name || quantity <= 0) return;
      const key = `${identity || name}-${unit}`.toLowerCase();
      const existing = totals.get(key);
      totals.set(key, {
        name,
        unit,
        quantity: (existing?.quantity || 0) + quantity,
        amount: (existing?.amount || 0) + amount
      });
    };
    parentContractMaterials.forEach(row => {
      const quantity = Number(row.quantity) || 0;
      const unitPrice = Number(row.unitPrice) || 0;
      addMaterial(
        row.materialName || row.materialCode,
        row.unit || 'kg',
        quantity,
        quantity * unitPrice,
        String(row.materialId ?? row.materialCode ?? row.materialName)
      );
    });
    parentAdditionalLines.forEach(line => {
      const product = productItems.find((item: CategoryItem) =>
        String(item.code || item.id).trim().toLowerCase() === line.productCode.trim().toLowerCase()
      );
      (Array.isArray(product?.materialNorms) ? product.materialNorms : []).forEach((norm: any) => {
        const material = materialItems.find((item: CategoryItem) =>
          item.id === norm.materialId || item.code === norm.materialCode || item.name === norm.materialName
        );
        const quantity = (Number(line.quantity) || 0) * (parseDecimalInput(norm.normPerUnit) || 0);
        const unitPrice = material ? getLatestMaterialUnitPrice(material, slips, expenses) : 0;
        addMaterial(
          material?.name || norm.materialName || norm.materialCode || '',
          norm.unit || material?.unit || 'kg',
          quantity,
          quantity * unitPrice,
          String(material?.id ?? norm.materialId ?? norm.materialCode ?? norm.materialName)
        );
      });
    });
    return Array.from(totals.values()).sort((first, second) => first.name.localeCompare(second.name, 'vi'));
  }, [parentContractMaterials, parentAdditionalLines, productItems, materialItems, slips, expenses]);

  // Danh sách hợp đồng
  const parentContractsList = useMemo(
    () => contractItems.filter((c: any) => c && (c.contractType === 'PARENT' || !c.contractType)),
    [contractItems]
  );
  const subContractsList = useMemo(
    () => contractItems.filter((c: any) => c && c.contractType === 'SUB'),
    [contractItems]
  );
  const parentContractExportSummaries = useMemo(() => {
    const summaries = new Map<string, { good: number; defective: number; total: number; exportCount: number }>();
    (Array.isArray(knittingExportSlips) ? knittingExportSlips : []).forEach((slip: any) => {
      if (!slip) return;
      const slipContractId = slip.companyBContractId !== undefined
        ? String(slip.companyBContractId)
        : '';
      const slipContractNo = String(slip.companyBContractNo || '').trim().toLowerCase();
      const slipProductCode = String(slip.productCode || '').trim().toLowerCase();
      const matchedParent = parentContractsList.find((contract: any) => {
        if (!contract) return false;
        const contractIdMatch = slipContractId &&
          String(contract.id) === slipContractId;
        const contractNoMatch = slipContractNo &&
          String(contract.contractNo || '').trim().toLowerCase() === slipContractNo;
        if (!contractIdMatch && !contractNoMatch) return false;
        if (slipProductCode) {
          const contractProductCode = String(contract.productCode || '').trim().toLowerCase();
          if (contractProductCode && contractProductCode !== slipProductCode) return false;
        }
        return true;
      });
      if (!matchedParent) return;
      const key = String(matchedParent.id);
      const current = summaries.get(key) || { good: 0, defective: 0, total: 0, exportCount: 0 };
      const good = Math.max(0, Number(slip.goodContractQuantity) || 0);
      const defective = Math.max(0, Number(slip.defectiveContractQuantity) || 0);
      summaries.set(key, {
        good: current.good + good,
        defective: current.defective + defective,
        total: current.total + good + defective,
        exportCount: current.exportCount + 1
      });
    });

    summaries.forEach((summary, contractId) => {
      const repairReExportQuantity = (Array.isArray(knittingExportSlips) ? knittingExportSlips : [])
        .filter((slip: any) => {
          const parent = parentContractsList.find((contract: any) =>
            contract && String(contract.id) === contractId
          );
          if (!parent) return false;
          const slipContractId = slip?.companyBContractId !== undefined
            ? String(slip.companyBContractId)
            : '';
          const slipContractNo = String(slip?.companyBContractNo || '').trim().toLowerCase();
          const idMatch = slipContractId && String(parent.id) === slipContractId;
          const noMatch = !idMatch && slipContractNo &&
            String(parent.contractNo || '').trim().toLowerCase() === slipContractNo;
          if (!idMatch && !noMatch) return false;
          const slipProductCode = String(slip?.productCode || '').trim().toLowerCase();
          return !slipProductCode ||
            String(parent.productCode || '').trim().toLowerCase() === slipProductCode;
        })
        .reduce((sum: number, slip: any) => {
          const repairSource =
            String(slip?.sourceReceiptId || '').trim().toLowerCase().startsWith('repair-') ||
            (Array.isArray(slip?.sourceAllocations) && slip.sourceAllocations.some((allocation: any) =>
              String(allocation?.sourceReceiptId || '').trim().toLowerCase().startsWith('repair-')
            ));
          return sum + (repairSource ? Math.max(0, Number(slip.goodContractQuantity) || 0) : 0);
        }, 0);

      const reclassifiedQuantity = Math.min(repairReExportQuantity, summary.defective);
      if (reclassifiedQuantity <= 0) return;
      summaries.set(contractId, {
        ...summary,
        defective: Math.max(0, summary.defective - reclassifiedQuantity),
        total: Math.max(0, summary.good + summary.defective - reclassifiedQuantity)
      });
    });
    return summaries;
  }, [parentContractsList, knittingExportSlips]);

  const parentContractMaterialSummaries = useMemo(() => {
    const summaries = new Map<string, Array<{ name: string; unit: string; quantity: number; unitPrice: number }>>();
    parentContractsList.forEach((contract: any) => {
      const materialsByContract = new Map<string, { name: string; unit: string; quantity: number; unitPrice: number }>();
      (Array.isArray(contract.accompanyingMaterials) ? contract.accompanyingMaterials : []).forEach((material: any) => {
        const quantity = Number(material?.quantity) || 0;
        if (quantity <= 0) return;
        const name = String(material?.materialName || material?.materialCode || '').trim();
        if (!name) return;
        const unit = String(material?.unit || 'cái').trim() || 'cái';
        const unitPrice = Number(material?.unitPrice) || 0;
        const key = `${name}-${unit}-${unitPrice}`.toLowerCase();
        const current = materialsByContract.get(key);
        materialsByContract.set(key, {
          name,
          unit,
          quantity: (current?.quantity || 0) + quantity,
          unitPrice
        });
      });
      summaries.set(String(contract.id), Array.from(materialsByContract.values())
        .sort((first, second) => first.name.localeCompare(second.name, 'vi')));
    });
    return summaries;
  }, [parentContractsList]);
  const selectedParentContract = parentContractsList.find(
    (contract: any) => contract &&
      String(contract.contractNo || '') === String(selectedParentNo) &&
      (!productCode || String(contract.productCode || '').trim().toLowerCase() === productCode.trim().toLowerCase())
  );
  const parentDueDate = selectedParentContract?.dueDate
    ? formatInputDate(selectedParentContract.dueDate)
    : '';
  const autoKnittingDueDate = useMemo(
    () => getKnittingDeadlineFromFirstFrameReceipt(selectedParentNo, slips),
    [selectedParentNo, slips]
  );
  useEffect(() => {
    if (activeTab === 'SUB' && autoKnittingDueDate) {
      setDueDate(autoKnittingDueDate);
    }
  }, [activeTab, autoKnittingDueDate]);
  const isSubDueDateInvalid = Boolean(
    !autoKnittingDueDate && parentDueDate && dueDate && dueDate >= parentDueDate
  );
  const isSubPhoneInvalid = !isValidVietnamMobileNumber(phone);
  const isSubZaloInvalid = !isValidVietnamMobileNumber(zalo);
  const parentProductCodeList = useMemo(
    () => Array.from(new Set<string>(
      contractItems
        .filter((contract: any) => contract && contract.contractType === 'PARENT')
        .map((contract: any) => String(contract?.productCode || '').trim())
        .filter(Boolean)
    )),
    [contractItems]
  );

  const uniqueProductCodeList = useMemo(() => Array.from(new Set<string>(
    [
      ...productItems.map((p: CategoryItem) => p?.code || p?.id),
      ...contractItems.map((c: any) => c?.productCode)
    ]
      .map(code => String(code || '').trim())
      .filter(Boolean)
  )), [productItems, contractItems]);
  const productNameByCode = useMemo(() => new Map(
    productItems.map(item => [
      normalizeProductSearch(item?.code || item?.id),
      getProductDisplayName(item)
    ])
  ), [productItems]);
  const productNameCandidates = useMemo(() => {
    const candidates = new Map<string, { name: string; code?: string }>();
    productItems.forEach(item => {
      const name = getProductDisplayName(item);
      if (name) candidates.set(`${normalizeProductSearch(name)}:${normalizeProductSearch(item.code || item.id)}`, {
        name,
        code: String(item.code || item.id || '')
      });
    });
    contractItems.forEach(contract => {
      const name = String(contract.productName || '');
      if (name) candidates.set(`${normalizeProductSearch(name)}:${normalizeProductSearch(contract.productCode)}`, {
        name,
        code: String(contract.productCode || '')
      });
    });
    return Array.from(candidates.values());
  }, [contractItems, productItems]);
  const productNameSuggestion = useMemo(() => {
    if (!productName.trim()) return null;
    const selectedProductName = productNameByCode.get(normalizeProductSearch(productCode));
    if (selectedProductName && !areProductNamesEqual(productName, selectedProductName)) {
      return { name: selectedProductName, code: productCode };
    }
    return findClosestProductName(productName, productNameCandidates);
  }, [productCode, productName, productNameByCode, productNameCandidates]);
  const applyProductMaterialNorms = useCallback((
    code: string,
    setRows: React.Dispatch<React.SetStateAction<AccompanyingMaterialFormRow[]>>,
    preserveExistingRows = false,
    contractQuantity = 0
  ) => {
    const matchedProduct = productItems.find(
      (item: CategoryItem) => String(item.code || '').trim().toLowerCase() === code.trim().toLowerCase()
    );
    const norms = Array.isArray(matchedProduct?.materialNorms) ? matchedProduct.materialNorms : [];
    if (!norms.length) {
      if (!preserveExistingRows) setRows([createAccompanyingMaterialRow()]);
      return;
    }
    setRows(norms.map(norm => {
      const material = materialItems.find(item =>
        item.id === norm.materialId ||
        item.code === norm.materialCode ||
        item.name === norm.materialName
      );
      const quantity = (Number(contractQuantity) || 0) * (parseDecimalInput(norm.normPerUnit) || 0);
      return {
        id: createUniqueId('inherited-material-'),
        materialId: material?.id ?? norm.materialId ?? 0,
        materialCode: material?.code || norm.materialCode,
        materialName: material?.name || norm.materialName,
        query: `${norm.materialCode ? `${norm.materialCode} - ` : ''}${norm.materialName}`.trim(),
        unit: norm.unit || material?.unit || 'kg',
        normPerUnit: String(norm.normPerUnit),
        quantity: Number.isFinite(quantity) && quantity > 0 ? String(Number(quantity.toFixed(6))) : '',
        unitPrice: String(getLatestMaterialUnitPrice(material || {
          id: norm.materialId,
          code: norm.materialCode,
          name: norm.materialName,
          note: '',
          unit: norm.unit
        }, slips, expenses) || ''),
        isDropdownOpen: false,
        quantityManuallyEdited: false
      };
    }));
  }, [productItems, materialItems, slips, expenses]);

  const handleProductCodeSelect = (codeStr: string) => {
    try {
      const safeCode = typeof codeStr === 'string' ? codeStr : String(codeStr || '');
      setProductCode(safeCode);
      setUnit(getUnitFromProductCode(safeCode) || 'Bộ');
      const cleanCode = safeCode.trim().toLowerCase();
      if (!cleanCode) {
        setProductName('');
        return;
      }

      const matchedProduct = productItems.find(
        (p: any) => p && String(p.code || p.id || '').trim().toLowerCase() === cleanCode
      );
      if (matchedProduct) {
        applyProductMaterialNorms(String(matchedProduct.code || safeCode), setParentContractMaterials, false, Number(quantity) || 0);
      } else {
        setParentContractMaterials([createAccompanyingMaterialRow()]);
      }
      const matchedContract = contractItems.find(
        (c: any) => c && c.contractType === 'PARENT' &&
          String(c.productCode || '').trim().toLowerCase() === cleanCode
      );

      const matchedProductName = matchedProduct && 'productName' in matchedProduct
        ? matchedProduct.name || matchedProduct.productName
        : matchedProduct?.name;
      if (typeof matchedProductName === 'string' && matchedProductName.trim()) {
        setProductName(matchedProductName);
      } else if (typeof matchedContract?.productName === 'string' && matchedContract?.productName) {
        setProductName(matchedContract.productName.split(' ')[0] || '');
      } else {
        setProductName('');
      }

      const matchedParent = parentContractsList.find((p: any) => p && String(p.productCode || '').trim().toLowerCase() === cleanCode);
      if (matchedParent) {
        setSelectedParentNo(String(matchedParent?.contractNo || ''));
        if (!isDueDateManuallyEdited) {
          setDueDate(getSuggestedParentDueDate(contractDateParent, depositDateParent, noDepositParent));
        }
        if (matchedParent?.unitPrice) setUnitPrice(String(matchedParent.unitPrice));
      }
    } catch (error) {
      console.error('Không thể đối chiếu mã hàng hợp đồng công ty:', error);
      window.alert('Không thể đối chiếu mã hàng. Vui lòng kiểm tra lại dữ liệu hợp đồng và thử lại.');
      setProductName('');
    }
  };

  const handleSubProductCodeSelect = (codeStr: string) => {
    try {
      const safeCode = typeof codeStr === 'string' ? codeStr : String(codeStr || '');
      const codeChanged = safeCode.trim().toLowerCase() !== productCode.trim().toLowerCase();
      setProductCode(safeCode);
      if (codeChanged) {
        setIsContractQtyManuallyEdited(false);
        setItemTypeOption('BO');
        setSizeQuantities({});
        setSizePrices({});
        setBoQuantity('');
      }
      const cleanCode = safeCode.trim().toLowerCase();
      applyProductMaterialNorms(safeCode, setSubContractMaterials, false, subContractActualReceived);
      const matchingParents = parentContractsList.filter((contract: any) =>
        contract &&
        String(contract.productCode || '').trim().toLowerCase() === cleanCode
      );
      const matchedParent = matchingParents.find((contract: any) =>
        String(contract.contractNo || '') === selectedParentNo
      ) || matchingParents.find((contract: any) =>
        getSubcontractFrameCapacity(String(contract.contractNo || ''), safeCode).available > 0
      ) || matchingParents[0];

      if (!cleanCode || !matchedParent) {
        setSelectedParentNo('');
        setProductName('');
        setDueDate(minDateString);
        setUnitPrice('');
        setUnit(getUnitFromProductCode(safeCode) || 'Bộ');
        return;
      }

      setSelectedParentNo(String(matchedParent?.contractNo || ''));
      setProductName(String(matchedParent?.productName || ''));
      setUnit(getUnitFromProductCode(safeCode) || (typeof matchedParent?.unit === 'string' && matchedParent.unit ? matchedParent.unit : 'Bộ'));
      const autoDeadline = getKnittingDeadlineFromFirstFrameReceipt(String(matchedParent.contractNo || ''), slips);
      if (autoDeadline) {
        setDueDate(autoDeadline);
      } else if (matchedParent?.dueDate) {
        setDueDate(subtractDaysFromDate(formatInputDate(matchedParent.dueDate), 4) || minDateString);
      } else {
        setDueDate(minDateString);
      }
      const companyUnitPrice = Number(matchedParent?.unitPrice);
      setUnitPrice(companyUnitPrice > 0 ? String(Math.round(companyUnitPrice * 0.8)) : '');
    } catch (error) {
      console.error('Không thể tính đơn giá hợp đồng tổ đan:', error);
      window.alert('Không thể tính đơn giá hoặc đối chiếu hợp đồng. Vui lòng kiểm tra dữ liệu mã hàng.');
      setSelectedParentNo('');
      setProductName('');
      setDueDate(minDateString);
      setUnitPrice('');
    }
  };

  const selectProductCodeOption = (code: string) => {
    try {
    if (typeof code !== 'string' || !code.trim()) return;
    if (activeTab === 'SUB') {
      setIsContractQtyManuallyEdited(false);
      handleSubProductCodeSelect(code);
    }
    else handleProductCodeSelect(code);
    setProductCodeDropdownQuery(code);
    setIsProductCodeDropdownOpen(false);
    } catch (error) {
      console.error('Không thể chọn mã hàng:', error);
      window.alert('Không thể chọn mã hàng. Vui lòng thử lại.');
    }
  };

  useEffect(() => {
    if (productCode && isSetItem) {
      const max = getMaxSizesFromCode(productCode);
      setSizeQuantities(current => {
        const currentQuantities = current && typeof current === 'object' ? current : {};
        const nextQuantities: { [key: string]: string } = {};
        for (let i = 1; i <= max; i++) {
          const sizeName = `Cái ${i}`;
          nextQuantities[sizeName] = currentQuantities[sizeName] || '';
        }
        return nextQuantities;
      });
      setSizePrices(current => {
        const currentPrices = current && typeof current === 'object' ? current : {};
        const nextPrices: { [key: string]: string } = {};
        for (let i = 1; i <= max; i++) {
          const sizeName = `Cái ${i}`;
          nextPrices[sizeName] = currentPrices[sizeName] || '';
        }
        return nextPrices;
      });
    }
  }, [productCode, isSetItem]);

  const calculateExactTotal = () => {
    try {
    const defaultUnitPrice = Number(unitPrice) || 0;
    const targetQty = Number(contractQty) || 0;

    if (!isSetItem || itemTypeOption === 'BO') {
      const unitText = isSetItem ? 'bộ' : 'cái';
      return { 
        summaryText: `${targetQty} ${unitText}`, 
        totalAmount: targetQty * defaultUnitPrice 
      };
    }

    const sizes = Object.keys(safeSizeQuantities);
    let totalCaiMoney = 0;
    const summaryParts: string[] = [];

    if (itemTypeOption === 'CA_HAI') {
      const baseBo = Number(boQuantity) || 0;
      if (baseBo > 0) summaryParts.push(`${baseBo} bộ`);
    }

    sizes.forEach(s => {
      const qty = Number(safeSizeQuantities[s]) || 0;
      if (qty > 0) {
        summaryParts.push(`${qty} ${s.toLowerCase()}`);
        const p = Number(safeSizePrices[s]) > 0 ? Number(safeSizePrices[s]) : defaultUnitPrice;
        totalCaiMoney += qty * p;
      }
    });

    const boMoney = (itemTypeOption === 'CA_HAI' ? (Number(boQuantity) || 0) : 0) * defaultUnitPrice;
    const totalAmount = boMoney + totalCaiMoney;
    const summaryText = summaryParts.length > 0 ? summaryParts.join(', ') : `${targetQty} bộ`;

    return { summaryText, totalAmount: totalAmount || (targetQty * defaultUnitPrice) };
    } catch (error) {
      console.error('Không thể tính thành tiền hợp đồng tổ đan:', error);
      window.alert('Dữ liệu số lượng hoặc đơn giá không hợp lệ. Vui lòng kiểm tra lại hợp đồng.');
      return { summaryText: '0 bộ', totalAmount: 0 };
    }
  };

  const { summaryText, totalAmount: calculatedTotalAmount } = calculateExactTotal();
  const accompanyingMaterialTotal = safeSubContractMaterials.reduce(
    (total, row) => total + (Number(row.quantity) || 0) * parseDecimalInput(row.unitPrice),
    0
  );
  const subAdditionalMaterialTotal = subAdditionalLines.reduce((total, line) => {
    const product = productItems.find((item: CategoryItem) =>
      String(item.code || item.id).trim().toLowerCase() === line.productCode.trim().toLowerCase()
    );
    const norms = Array.isArray(product?.materialNorms) ? product.materialNorms : [];
    return total + norms.reduce((lineTotal: number, norm: any) => {
      const material = materialItems.find((item: CategoryItem) =>
        item.id === norm.materialId || item.code === norm.materialCode || item.name === norm.materialName
      );
      const unitPrice = material ? getLatestMaterialUnitPrice(material, slips, expenses) : 0;
      return lineTotal + (Number(line.quantity) || 0) *
        (parseDecimalInput(norm.normPerUnit) || 0) * unitPrice;
    }, 0);
  }, 0);
  const subGroupMaterialTotal = accompanyingMaterialTotal + subAdditionalMaterialTotal;
  const subGroupTotalAmount = calculatedTotalAmount + subAdditionalLines.reduce(
    (total, line) => total + (Number(line.quantity) || 0) * (Number(line.unitPrice) || 0),
    0
  );

  const safeExportLogs = Array.isArray(exportLogs) ? exportLogs : [];
  const currentSubContract = activeTab === 'SUB' && editingId
    ? contractItems.find((contract: any) =>
      contract &&
      contract.contractType === 'SUB' &&
      String(contract.id) === String(editingId)
    )
    : null;
  const savedExportedTotal = Math.max(
    safeExportLogs.reduce((sum, item) => sum + (Number(item.actualQty) || 0), 0),
    Number(currentSubContract?.totalActualExported) || 0
  );
  const inputNewQtyNum = Number(newQty) || 0;
  const totalActualExported = savedExportedTotal + inputNewQtyNum;

  const targetContractQtyNum = Number(contractQty) || 0;
  const remainingQty = Math.max(0, targetContractQtyNum - totalActualExported);
  const isExceeded = totalActualExported > targetContractQtyNum;

  const depositNum = Number(requiredDeposit) || 0;
  const remainingPaymentAmount = Math.max(
    0,
    subGroupTotalAmount - depositNum - subGroupMaterialTotal
  );

  const handleOpenSubContractSlip = (contract: any) => {
    const logs = Array.isArray(contract.exportLogs) ? contract.exportLogs : [];
    const contractQuantity = Number(contract.quantity) || 0;
    const receivedQuantity = contract.totalActualExported !== undefined && contract.totalActualExported !== null
      ? Number(contract.totalActualExported) || 0
      : logs.reduce((sum: number, log: ActualExportLog) => sum + (Number(log.actualQty) || 0), 0);
    const contractUnitPrice = Number(contract.unitPrice) || 0;
    const contractTotalAmount = contract.totalAmount !== undefined && contract.totalAmount !== null
      ? Number(contract.totalAmount) || 0
      : contractQuantity * contractUnitPrice;
    const contractSummary = String(contract.summaryText || '');
    const storedProductName = String(contract.productName || '');
    const normalizedProductName = contractSummary && storedProductName.endsWith(` (${contractSummary})`)
      ? storedProductName.slice(0, -(contractSummary.length + 3))
      : storedProductName;
    const quantityUnit = String(contract.unit || (
      contract.itemTypeOption === 'CAI' && getMaxSizesFromCode(String(contract.productCode || '')) === 1
        ? 'Cái'
        : 'Bộ'
    )).toLowerCase() === 'cái' ? 'cái' : 'bộ';

    setSubContractSlipData({
      parentContractNo: String(contract.parentContractNo || ''),
      productCode: String(contract.productCode || ''),
      productName: normalizedProductName,
      groupName: String(contract.craftGroupLeader || ''),
      phone: String(contract.phone || ''),
      zalo: String(contract.zalo || ''),
      quantity: contractQuantity,
      receivedQuantity,
      remainingQuantity: Math.max(0, contractQuantity - receivedQuantity),
      quantityUnit,
      unitPrice: contractUnitPrice,
      deposit: Number(contract.requiredDeposit) || 0,
      totalAmount: contractTotalAmount,
      createdAt: new Date()
    });
  };

  const createSubContractSlipImageFile = async (): Promise<File> => {
    if (!subContractSlipData) throw new Error('Không tìm thấy dữ liệu phiếu để xuất ảnh.');

    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const slipContent = subContractSlipImageRef.current;
    if (!slipContent) throw new Error('Không tìm thấy nội dung phiếu để xuất ảnh.');

    const { default: html2canvas } = await import('html2canvas');
    const canvas = await html2canvas(slipContent, {
      scale: Math.min(2, Math.max(1, window.devicePixelRatio || 1)),
      backgroundColor: '#ffffff',
      logging: false,
      onclone: clonedDocument => {
        const clonedSlip = clonedDocument.querySelector<HTMLElement>('.sub-contract-slip-image-content');
        if (!clonedSlip) return;

        const clonedPaper = clonedSlip.closest<HTMLElement>('.sub-contract-slip-paper');
        if (clonedPaper) {
          clonedPaper.style.width = '794px';
          clonedPaper.style.maxWidth = 'none';
          clonedPaper.style.maxHeight = 'none';
          clonedPaper.style.height = 'auto';
          clonedPaper.style.overflow = 'visible';
          clonedPaper.style.padding = '0';
          clonedPaper.style.scrollbarWidth = 'none';
        }

        clonedSlip.style.width = '794px';
        clonedSlip.style.maxWidth = '794px';
        clonedSlip.style.maxHeight = 'none';
        clonedSlip.style.height = 'auto';
        clonedSlip.style.overflow = 'visible';
        clonedSlip.style.padding = '24px 32px';
        clonedSlip.style.scrollbarWidth = 'none';

        clonedSlip.querySelectorAll<HTMLElement>('.erp-table-scroll').forEach(tableWrapper => {
          tableWrapper.style.overflow = 'visible';
          tableWrapper.style.scrollbarWidth = 'none';
        });
        clonedSlip.querySelectorAll<HTMLTableElement>('table').forEach(table => {
          table.style.minWidth = '0';
          table.style.width = '100%';
          table.style.tableLayout = 'fixed';
        });

        const scrollbarStyles = clonedDocument.createElement('style');
        scrollbarStyles.textContent = '*::-webkit-scrollbar { display: none !important; }';
        clonedDocument.head.appendChild(scrollbarStyles);
      }
    });
    const imageBlob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(blob => blob
        ? resolve(blob)
        : reject(new Error('Trình duyệt không tạo được ảnh PNG từ phiếu.')), 'image/png');
    });

    const productCode = subContractSlipData.productCode.replace(/[^\w-]+/g, '_').replace(/^_+|_+$/g, '') || 'ma-hang';
    const createdAt = subContractSlipData.createdAt;
    const date = [
      createdAt.getFullYear(),
      String(createdAt.getMonth() + 1).padStart(2, '0'),
      String(createdAt.getDate()).padStart(2, '0')
    ].join('-');

    return new File([imageBlob], `Phieu_To_Dan_${productCode}_${date}.png`, { type: 'image/png' });
  };

  const downloadSubContractSlipImage = (imageFile: File) => {
    const imageUrl = URL.createObjectURL(imageFile);
    const downloadLink = document.createElement('a');
    downloadLink.href = imageUrl;
    downloadLink.download = imageFile.name;
    document.body.appendChild(downloadLink);
    downloadLink.click();
    downloadLink.remove();
    window.setTimeout(() => URL.revokeObjectURL(imageUrl), 1000);
  };

  const handleDownloadSubContractSlipImage = async () => {
    if (!subContractSlipData || isProcessingSubContractSlipImage) return;

    setIsProcessingSubContractSlipImage(true);
    try {
      downloadSubContractSlipImage(await createSubContractSlipImageFile());
    } catch (error) {
      console.error('Không thể tải ảnh phiếu hợp đồng tổ đan:', error);
      window.alert(error instanceof Error
        ? `Không thể tạo ảnh phiếu: ${error.message}`
        : 'Không thể tạo ảnh phiếu. Vui lòng thử lại.');
    } finally {
      setIsProcessingSubContractSlipImage(false);
    }
  };

  const handleShareSubContractSlipImage = async () => {
    if (!subContractSlipData || isProcessingSubContractSlipImage) return;

    setIsProcessingSubContractSlipImage(true);
    try {
      const imageFile = await createSubContractSlipImageFile();
      const canShareImage = typeof navigator.share === 'function'
        && typeof navigator.canShare === 'function'
        && navigator.canShare({ files: [imageFile] });

      if (!canShareImage) {
        downloadSubContractSlipImage(imageFile);
        window.alert('Trình duyệt không hỗ trợ chia sẻ ảnh trực tiếp. Ảnh phiếu đã được tải xuống.');
        return;
      }

      await navigator.share({
        files: [imageFile],
        title: 'Phiếu Hợp Đồng Tổ Đan',
        text: 'Gửi phiếu hợp đồng tổ đan'
      });
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') return;
      console.error('Không thể chia sẻ ảnh phiếu hợp đồng tổ đan:', error);
      window.alert(error instanceof Error
        ? `Không thể chia sẻ ảnh phiếu: ${error.message}`
        : 'Không thể chia sẻ ảnh phiếu. Vui lòng thử lại.');
    } finally {
      setIsProcessingSubContractSlipImage(false);
    }
  };

  const handleSizePriceChange = (sizeName: string, value: string) => {
    try {
    const enteredPrice = Number(value.replace(/\D/g, '')) || 0;
    const otherSizePrices = Object.entries(safeSizePrices)
      .filter(([size]) => size !== sizeName)
      .reduce((total, [, price]) => total + (Number(price) || 0), 0);
    const remainingPrice = Math.max(0, (Number(unitPrice) || 0) - otherSizePrices);
    const nextPrice = Math.min(enteredPrice, remainingPrice);
    if (nextPrice < enteredPrice) {
      alert('Tổng đơn giá chi tiết lẻ không được cao hơn đơn giá nguyên bộ tổ đan');
    }
    setSizePrices(current => ({ ...current, [sizeName]: String(nextPrice) }));
    } catch (error) {
      console.error('Không thể kiểm tra đơn giá đan lẻ:', error);
      window.alert('Không thể kiểm tra đơn giá đan lẻ. Vui lòng nhập lại đơn giá.');
    }
  };

  const isSizeUnitPriceOverBundlePrice = (() => {
    try {
      const totalSizeUnitPrice = Object.values(safeSizePrices).reduce(
        (total, price) => total + (Number(price) || 0),
        0
      );
      return totalSizeUnitPrice > (Number(unitPrice) || 0);
    } catch (error) {
      console.error('Không thể kiểm tra đơn giá đan lẻ:', error);
      window.alert('Không thể kiểm tra đơn giá đan lẻ. Vui lòng kiểm tra lại dữ liệu giá.');
      return false;
    }
  })();

  const existingCompanyNames = Array.from(
    new Set(contractItems
      .map((c: any) => c.companyName || c.company)
      .filter((name: unknown): name is string =>
        typeof name === 'string' && Boolean(name.trim()) && name !== 'Nội bộ Tổ Đan'))
  );

  const autoGenerateParentNo = useCallback((
    contractDate: string = contractDateParent,
    excludedId: string | number | null = editingId
  ): string => {
    return getNextContractNumber(contractItems, 'PARENT', contractDate, excludedId);
  }, [contractDateParent, contractItems, editingId]);

  const autoGenerateSubNo = useCallback((
    contractDate: string = contractDateSub,
    excludedId: string | number | null = editingId
  ): string => getNextContractNumber(contractItems, 'SUB', contractDate, excludedId), [
    contractDateSub,
    contractItems,
    editingId
  ]);

  const parentContractNoDuplicate = hasDuplicateContractNumber(
    contractItems,
    parentContractNo,
    'PARENT',
    editingId
  );
  const subContractNoDuplicate = hasDuplicateContractNumber(
    contractItems,
    subContractNo,
    'SUB',
    editingId
  );

  useEffect(() => {
    if (!editingId && !isParentContractNoManuallyEdited && activeTab === 'PARENT') {
      setParentContractNo(autoGenerateParentNo());
    }
  }, [activeTab, autoGenerateParentNo, editingId, isParentContractNoManuallyEdited]);

  useEffect(() => {
    if (!editingId && !isSubContractNoManuallyEdited && activeTab === 'SUB') {
      setSubContractNo(autoGenerateSubNo());
    }
  }, [activeTab, autoGenerateSubNo, editingId, isSubContractNoManuallyEdited]);

  const resetForm = () => {
    clearDraft();
    setIsProductCodeDropdownOpen(false);
    setProductCodeDropdownQuery('');
    setSubContractSlipData(null);
    setFrameExportContract(null);
    setCompanyName('');
    setParentContractNo(autoGenerateParentNo('', null));
    setIsParentContractNoManuallyEdited(false);
    setSubContractNo(autoGenerateSubNo('', null));
    setIsSubContractNoManuallyEdited(false);
    setContractDateSub('');
    setParentAdditionalLines([]);
    setSelectedParentNo('');
    setProductCode('');
    setProductName('');
    setSubAdditionalLines([]);
    setCraftGroupLeader('');
    setHouseNumber('');
    setWard('');
    setProvince('');
    setPhone('');
    setZalo('');
    setRequiredDeposit('');
    setNoDepositParent(false);
    setDepositMethod('TIEN_MAT');
    setContractDateParent('');
    setDepositDateParent(localTodayString);
    setCompanyVatRatePercent('');
    setItemTypeOption('BO');
    setSizeQuantities({});
    setSizePrices({});
    setBoQuantity('');
    setSubContractMaterials([createAccompanyingMaterialRow()]);
    setParentContractMaterials([createAccompanyingMaterialRow()]);
    setUnit('Bộ');
    setQuantity('');
    setUnitPrice('');
    setContractQty('0');
    setIsContractQtyManuallyEdited(false);
    setExportLogs([]);
    setNewQty('');
    setNewNote('');
    setDueDate(getSuggestedParentDueDate('', localTodayString, false));
    setIsDueDateManuallyEdited(false);
    setContractImage('');
    setContractImageHdUrl('');
    setContractImagePath('');
    setContractImageHdPath('');
    setContractImageRotation(0);
    setNote('');
    setEditingId(null);
  };

  const selectMobileTab = (tab: typeof activeTab) => {
    if (tab !== 'INVESTMENT') resetForm();
    setActiveTab(tab);
    requestAnimationFrame(() => {
      contractsManagerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  };

  const handleRequestedMobileTab = useEffectEvent(() => {
    if (!requestedMobileTab || isWarehouseUser) return;
    selectMobileTab(requestedMobileTab);
    onMobileTabHandled?.();
  });

  useEffect(() => {
    if (!requestedMobileTab) return;
    handleRequestedMobileTab();
  }, [requestedMobileTab]);

  const openFrameExportModal = (item: any) => {
    setFrameExportContract(item);
    setFrameExportDate(minDateString);
    setFrameExportQty('');
    setFrameContractQty(String(Number(item.quantity) || 0));
    setFrameDepositAmount('');
    setFrameDepositMethod('CHUYEN_KHOAN');
  };

  const getFrameReceiptTotal = (contract: any) => {
    const logs: ActualExportLog[] = Array.isArray(contract.exportLogs) ? contract.exportLogs : [];
    const loggedTotal = logs.reduce((sum, log) => sum + (Number(log.actualQty) || 0), 0);
    return Math.max(Number(contract.totalActualExported) || 0, loggedTotal);
  };

  const getReceiptQuantityInContractUnits = (slip: any, productCode: string) => {
    if (Number.isFinite(Number(slip.returnQuantityInContractUnits))) {
      return Number(slip.returnQuantityInContractUnits);
    }
    const quantity = Number(slip.quantity) || 0;
    const sizeQuantities = slip.sizeQuantities && typeof slip.sizeQuantities === 'object'
      ? slip.sizeQuantities
      : {};
    const entries = Object.entries(sizeQuantities);
    const bundles = entries
      .filter(([size]) => String(size).toLowerCase() === 'bộ')
      .reduce((sum, [, count]) => sum + (Number(count) || 0), 0);
    const loosePieces = entries
      .filter(([size]) => String(size).toLowerCase() !== 'bộ')
      .reduce((sum, [, count]) => sum + (Number(count) || 0), 0);
    const sizesPerSet = getMaxSizesFromCode(productCode) || 1;
    const unit = String(slip.unit || '').toLowerCase();
    if (bundles > 0 || unit.includes('bộ (')) return (bundles || quantity) + loosePieces / sizesPerSet;
    if (unit.includes('cái') || unit.includes('từng size')) {
      return (loosePieces || quantity) / sizesPerSet;
    }
    return quantity;
  };

  const getParentReturnedTotal = (contract: any) => {
    if (!contract) return 0;
    return (Array.isArray(slips) ? slips : [])
      .filter((slip: any) => slip && String(slip.type || '').toUpperCase() === 'XUAT_KS_TRA_CTY')
      .flatMap((slip: any) => Array.isArray(slip.companyReturnLines) ? slip.companyReturnLines : [])
      .reduce((sum: number, line: any) => {
        if (!line) return sum;
        const sameProduct = String(line.productCode || '').trim().toLowerCase() ===
          String(contract?.productCode || '').trim().toLowerCase();
        if (!sameProduct) return sum;
        const allocations = Array.isArray(line.allocations) ? line.allocations : [];
        const contractAllocations = allocations.filter((allocation: any) =>
          allocation && (
            String(allocation.contractId) === String(contract?.id) ||
            (
              !allocation.contractId &&
              String(allocation.contractNo || '').trim().toLowerCase() ===
                String(contract?.contractNo || '').trim().toLowerCase()
            )
          )
        );
        if (contractAllocations.length) {
          return sum + contractAllocations.reduce(
            (allocationSum: number, allocation: any) => allocationSum + (Number(allocation?.quantity) || 0),
            0
          );
        }
        return String(line.sourceContractNo || '').trim().toLowerCase() ===
          String(contract?.contractNo || '').trim().toLowerCase()
          ? sum + (Number(line.quantity) || 0)
          : sum;
      }, 0);
  };

  const getParentReceivedTotal = (contract: any) => {
    if (!contract) return 0;
    return Math.max(
      0,
      (Array.isArray(slips) ? slips : [])
        .filter((slip: any) => {
          if (!slip) return false;
          const type = String(slip.type || '').toUpperCase();
          const slipNo = String(slip.slipNo || '').toUpperCase();
          if (slip.sourceReturnSlipId || slip.sourceContractId || slip.craftGroupLeader) return false;
          if (type !== 'NK' && type !== 'NHAP' && !slipNo.startsWith('NK') && !slipNo.startsWith('KS')) return false;
          return String(slip.productCode || '').trim().toLowerCase() ===
              String(contract?.productCode || '').trim().toLowerCase() &&
            String(slip.contractNo || '').trim().toLowerCase() ===
              String(contract?.contractNo || '').trim().toLowerCase();
        })
        .reduce((sum: number, slip: any) =>
          sum + getReceiptQuantityInContractUnits(slip, String(contract?.productCode || '')), 0) -
        getParentReturnedTotal(contract)
    );
  };

  const getSubcontractFrameCapacity = (
    parentContractNo: string,
    code: string,
    excludedSubContractId?: string | number | null
  ) => {
    const normalizedParentNo = String(parentContractNo || '').trim().toLowerCase();
    const normalizedCode = String(code || '').trim().toLowerCase();
    const parentContract = parentContractsList.find((contract: any) =>
      contract &&
      String(contract.contractNo || '').trim().toLowerCase() === normalizedParentNo &&
      String(contract.productCode || '').trim().toLowerCase() === normalizedCode
    );
    const received = parentContract ? getParentReceivedTotal(parentContract) : 0;
    const companyContractQuantity = Math.max(0, Number(parentContract?.quantity) || 0);
    const otherSubContracts = subContractsList
      .filter((contract: any) =>
        contract &&
        String(contract.id) !== String(excludedSubContractId ?? '') &&
        String(contract.parentContractNo || '').trim().toLowerCase() === normalizedParentNo &&
        String(contract.productCode || '').trim().toLowerCase() === normalizedCode
      );
    const assignedToOtherContracts = otherSubContracts
      .reduce((sum: number, contract: any) => sum + (Number(contract?.quantity) || 0), 0);
    return {
      received,
      companyContractQuantity,
      assignedToOtherContracts,
      available: Math.max(0, companyContractQuantity - assignedToOtherContracts)
    };
  };

  const subContractFrameCapacity = getSubcontractFrameCapacity(selectedParentNo, productCode, editingId);
  const subContractParentOptions = (() => {
    const uniqueParents = new Map<string, ContractItem>();
    parentContractsList
      .filter((contract: ContractItem) =>
        String(contract.productCode || '').trim().toLowerCase() === productCode.trim().toLowerCase()
      )
      .forEach((contract: ContractItem) => {
        const contractNo = String(contract.contractNo || '').trim();
        if (!contractNo || uniqueParents.has(contractNo)) return;
        const capacity = getSubcontractFrameCapacity(contractNo, productCode, editingId);
        if (capacity.available > 0 || contractNo === selectedParentNo) {
          uniqueParents.set(contractNo, contract);
        }
      });
    return Array.from(uniqueParents.values());
  })();

  const handleSubParentContractChange = (contractNo: string) => {
    const parentContract = subContractParentOptions.find(item => String(item.contractNo) === contractNo);
    setSelectedParentNo(contractNo);
    if (!parentContract) return;
    const autoDeadline = getKnittingDeadlineFromFirstFrameReceipt(contractNo, slips);
    if (autoDeadline) {
      setDueDate(autoDeadline);
    } else if (parentContract.dueDate) {
      setDueDate(subtractDaysFromDate(formatInputDate(parentContract.dueDate), 4) || minDateString);
    } else {
      setDueDate(minDateString);
    }
    const companyUnitPrice = Number(parentContract.unitPrice);
    setUnitPrice(companyUnitPrice > 0 ? String(Math.round(companyUnitPrice * 0.8)) : '');
  };

  const availableSubContractProductCodes = (() => {
    const editingContract = editingId
      ? contractItems.find((contract: any) =>
        contract &&
        contract.contractType === 'SUB' &&
        String(contract.id) === String(editingId)
      )
      : null;
    const editingCode = String(editingContract?.productCode || '').trim();

    const availableCodes = parentProductCodeList.filter(code => {
      if (editingId && editingCode && code.toLowerCase() === editingCode.toLowerCase()) return true;
      if (!code) return false;
      return parentContractsList.some((parentContract: any) =>
        parentContract &&
        String(parentContract.productCode || '').trim().toLowerCase() === code.toLowerCase() &&
        getSubcontractFrameCapacity(
          String(parentContract.contractNo || ''),
          code,
          editingId
        ).available > 0
      );
    });
    if (editingId && editingCode && !availableCodes.some(code =>
      code.toLowerCase() === editingCode.toLowerCase()
    )) {
      availableCodes.push(editingCode);
    }
    return availableCodes;
  })();

  const normalizeContractUnit = (value: unknown): 'Bộ' | 'Cái' | null => {
    const normalized = String(value || '').trim().toLocaleLowerCase('vi');
    if (normalized === 'bộ') return 'Bộ';
    if (normalized === 'cái') return 'Cái';
    return null;
  };
  const companyContractQuantitySuggestion = (() => {
    const normalizedCode = String(productCode || '').trim().toLocaleLowerCase('vi');
    if (!normalizedCode) return null;

    const matchingParents = parentContractsList.filter((contract: any) =>
      contract &&
      String(contract.productCode || '').trim().toLocaleLowerCase('vi') === normalizedCode
    );
    const unit = normalizeContractUnit(getUnitFromProductCode(productCode)) ||
      normalizeContractUnit(matchingParents.find((contract: any) => normalizeContractUnit(contract.unit))?.unit);
    if (!unit) return null;

    const sameUnitParents = matchingParents.filter((contract: any) =>
      normalizeContractUnit(getUnitFromProductCode(contract.productCode) || contract.unit) === unit
    );
    const activeParents = sameUnitParents.filter((contract: any) => {
      if (contract.completionSettlement || contract.isLiquidated) return false;
      const quantity = Math.max(0, Number(contract.quantity) || 0);
      const receivedQuantity = getParentReceivedTotal(contract);
      const isQuantityComplete = quantity > 0 && receivedQuantity >= quantity;
      const isPaymentComplete = getParentContractGrossAmount(contract) -
        (Number(contract.requiredDeposit) || 0) <= 0;
      return !(isQuantityComplete && isPaymentComplete);
    });
    const contractsToSum = activeParents.length > 0 ? activeParents : sameUnitParents;

    return contractsToSum.length > 0
      ? {
        contractCount: contractsToSum.length,
        quantity: contractsToSum.reduce(
          (sum: number, contract: any) => sum + Math.max(0, Number(contract.quantity) || 0),
          0
        ),
        unit
      }
      : null;
  })();

  const productCodeOptions = activeTab === 'SUB' ? availableSubContractProductCodes : uniqueProductCodeList;
  const filteredProductCodeOptions = (() => {
    const query = normalizeProductSearch(productCodeDropdownQuery);
    if (!query) return productCodeOptions;
    return productCodeOptions.filter(code => {
      if (normalizeProductSearch(code).includes(query)) return true;
      return normalizeProductSearch(productNameByCode.get(normalizeProductSearch(code)) || '').includes(query);
    });
  })();
  const getProductCodeOptionLabel = (code: string) => {
    const name = productNameByCode.get(normalizeProductSearch(code));
    return name ? `${code} · ${name}` : code;
  };
  const selectedSubContractCodeIsExhausted = Boolean(
    activeTab === 'SUB' &&
    !editingId &&
    String(selectedParentNo || '').trim() &&
    String(productCode || '').trim() &&
    subContractFrameCapacity.available <= 0
  );

  useEffect(() => {
    if (activeTab !== 'SUB' || editingId || isContractQtyManuallyEdited) return;
    setContractQty(String(companyContractQuantitySuggestion?.quantity ?? subContractFrameCapacity.available));
  }, [
    activeTab,
    editingId,
    isContractQtyManuallyEdited,
    subContractFrameCapacity.available,
    companyContractQuantitySuggestion?.quantity
  ]);

  const proposedSubContractQuantity = Math.max(
    targetContractQtyNum,
    totalActualExported
  );
  const exceedsCompanyFrameCapacity =
    proposedSubContractQuantity > subContractFrameCapacity.available + Number.EPSILON;
  const enteredQuantityExcess = Math.max(0, targetContractQtyNum - subContractFrameCapacity.available);
  const receivedQuantityExcess = Math.max(0, totalActualExported - subContractFrameCapacity.available);

  const getReturnedFrameTotal = (contract: any) => {
    const receiptSlips = (Array.isArray(slips) ? slips : [])
      .filter((slip: any) => {
        const slipNo = String(slip.slipNo || '').toUpperCase();
        const type = String(slip.type || '').toUpperCase();
        const isCompanyReceipt = type === 'NK' || type === 'NHAP' || slipNo.startsWith('NK') ||
          ((type === 'NK_KHUNG' || type === 'KS' || slipNo.startsWith('KS')) &&
            !slip.sourceContractId && !slip.craftGroupLeader);
        const isFrameReceipt = !isCompanyReceipt &&
          (slipNo.startsWith('KS') || ['NK_KHUNG', 'KS'].includes(type));
        if (!isFrameReceipt) return false;
        if (slip.sourceContractId) return String(slip.sourceContractId) === String(contract.id);
        return (
          String(slip.contractNo || '').trim().toLowerCase() === String(contract.contractNo || '').trim().toLowerCase() &&
          String(slip.productCode || '').trim().toLowerCase() === String(contract.productCode || '').trim().toLowerCase()
        ) || (
          !slip.contractNo &&
          String(slip.craftGroupLeader || slip.partnerName || slip.partner || '').trim().toLowerCase() ===
            String(contract.craftGroupLeader || '').trim().toLowerCase() &&
          String(slip.productCode || '').trim().toLowerCase() === String(contract.productCode || '').trim().toLowerCase()
        );
      });
    const getReceiptQuantity = (slip: any) =>
      getReceiptQuantityInContractUnits(slip, String(contract.productCode || ''));
    const standaloneReceipts = receiptSlips
      .filter((slip: any) => !slip.sourceReturnSlipId)
      .reduce((sum: number, slip: any) => sum + getReceiptQuantity(slip), 0);
    const productKey = String(contract.productCode || '').trim().toLowerCase();
    const returnLineTotals = (Array.isArray(slips) ? slips : [])
      .filter((slip: any) => String(slip.type || '').toUpperCase() === 'XUAT_KS_TRA_CTY')
      .flatMap((slip: any) => (Array.isArray(slip.companyReturnLines) ? slip.companyReturnLines : [])
        .filter((line: any) =>
          String(line.sourceContractId) === String(contract.id) &&
          String(line.productCode || '').trim().toLowerCase() === productKey
        )
        .map((line: any) => {
          const linkedReceiptQuantity = receiptSlips
            .filter((receipt: any) =>
              String(receipt.sourceReturnSlipId) === String(slip.id) &&
              String(receipt.sourceReturnLineId || '') === String(line.id || '')
            )
            .reduce((sum: number, receipt: any) => sum + getReceiptQuantity(receipt), 0);
          return Math.max(Number(line.quantity) || 0, linkedReceiptQuantity);
        }))
      .reduce((sum: number, quantity: number) => sum + quantity, 0);
    return standaloneReceipts + returnLineTotals;
  };

  const getNetFrameAtGroupTotal = (contract: any) =>
    Math.max(0, getFrameReceiptTotal(contract) - getReturnedFrameTotal(contract));

  const saveFrameExportBatch = async () => {
    if (!frameExportContract) return;

    const priorLogs: ActualExportLog[] = Array.isArray(frameExportContract.exportLogs)
      ? frameExportContract.exportLogs
      : [];
    const priorGrossIssued = getFrameReceiptTotal(frameExportContract);
    const priorReceived = Math.max(0, priorGrossIssued - getReturnedFrameTotal(frameExportContract));
    const previousContractQty = Number(frameExportContract.quantity) || 0;
    const newContractQty = Math.max(previousContractQty, Number(frameContractQty) || 0, priorReceived);
    const batchQty = Number(frameExportQty) || 0;
    const remainingBeforeBatch = Math.max(0, newContractQty - priorReceived);
    const batchDeposit = Number(frameDepositAmount) || 0;
    const frameCapacity = getSubcontractFrameCapacity(
      String(frameExportContract.parentContractNo || ''),
      String(frameExportContract.productCode || ''),
      frameExportContract.id
    );

    if (batchQty < 0 || batchDeposit < 0) {
      alert('Số lượng xuất và tiền cọc không được âm.');
      return;
    }
    if (newContractQty > frameCapacity.available + Number.EPSILON &&
      (newContractQty > previousContractQty + Number.EPSILON || batchQty > 0)) {
      alert(
        `Tổng số lượng giao khoán không được vượt khung Công ty đã nhận còn khả dụng ` +
        `(${formatCurrency(frameCapacity.available)}). Đã nhận từ nguồn: ${formatCurrency(frameCapacity.received)}; ` +
        `đã giao khoán cho hợp đồng khác: ${formatCurrency(frameCapacity.assignedToOtherContracts)}.`
      );
      return;
    }
    if (batchQty > remainingBeforeBatch) {
      alert(`Số lượng xuất vượt phần còn lại (${formatCurrency(remainingBeforeBatch)}). Hãy tăng tổng số lượng hợp đồng nếu cần.`);
      return;
    }
    if (batchQty === 0 && batchDeposit === 0 && newContractQty === previousContractQty) {
      alert('Vui lòng nhập số lượng khung xuất hoặc tiền cọc của đợt này.');
      return;
    }

    const depositLogs: DepositLog[] = Array.isArray(frameExportContract.depositLogs)
      ? frameExportContract.depositLogs
      : [];
    const priorLaterDeposits = depositLogs.reduce((sum, log) => sum + (Number(log.amount) || 0), 0);
    const initialDeposit = frameExportContract.initialRequiredDeposit !== undefined
      ? Number(frameExportContract.initialRequiredDeposit) || 0
      : Math.max(0, (Number(frameExportContract.requiredDeposit) || 0) - priorLaterDeposits);
    const nextExportLogs = batchQty > 0
      ? [...priorLogs, {
          id: createUniqueId('deposit-'),
          exportDate: frameExportDate || minDateString,
          actualQty: batchQty,
          note: `Xuất khung lần ${priorLogs.length + 1}`
        }]
      : priorLogs;
    const nextDepositLogs = batchDeposit > 0
      ? [...depositLogs, {
          id: createUniqueId('deposit-'),
          depositDate: frameExportDate || minDateString,
          amount: batchDeposit,
          method: frameDepositMethod
        }]
      : depositLogs;
    const nextReceivedTotal = priorGrossIssued + batchQty;
    const nextDepositTotal = initialDeposit + nextDepositLogs.reduce((sum, log) => sum + (Number(log.amount) || 0), 0);

    await updateContract({
      ...frameExportContract,
      quantity: newContractQty,
      totalActualExported: nextReceivedTotal,
      exportLogs: nextExportLogs,
      initialRequiredDeposit: initialDeposit,
      requiredDeposit: nextDepositTotal,
      depositLogs: nextDepositLogs,
      depositMethod: batchDeposit > 0 ? frameDepositMethod : frameExportContract.depositMethod
    });
    setFrameExportContract(null);
    alert('Đã lưu đợt xuất khung và cập nhật tiền cọc thành công!');
  };

  const handleEdit = (item: any) => {
    try {
    setEditingId(item.id);
    setNewQty('');
    setNewNote('');
    const groupId = String(item.contractGroupId || item.id);
    const groupItems = contractItems.filter((contract: any) =>
      String(contract.contractGroupId || contract.id) === groupId
    );
    const additionalLines = groupItems
      .filter((contract: any) => String(contract.id) !== String(item.id))
      .map((contract: any) => ({
        id: createUniqueId('contract-line-'),
        recordId: contract.id,
        productCode: String(contract.productCode || ''),
        productName: String(contract.productName || ''),
        quantity: String(Number(contract.quantity) || 0),
        unitPrice: String(Number(contract.unitPrice) || 0)
      }));
    if (item.contractType === 'SUB') {
      setActiveTab('SUB');
      setNoDepositParent(false);
      setSelectedParentNo(item.parentContractNo || '');
      setCraftGroupLeader(item.craftGroupLeader || '');
      setProductCode(item.productCode || '');
      setProductName((item.productName || '').split(' (')[0]);
      setHouseNumber(item.houseNumber || '');
      setWard(item.ward || '');
      setProvince(item.province || '');
      setPhone(item.phone || '');
      setZalo(item.zalo || '');
      setSubContractNo(item.contractNo || '');
      setIsSubContractNoManuallyEdited(false);
      setContractDateSub(item.contractDate ? formatInputDate(item.contractDate) : '');
      setRequiredDeposit(String(groupItems.reduce((sum: number, contract: any) =>
        sum + (Number(contract.requiredDeposit) || 0), 0)));
      setSubAdditionalLines(additionalLines);
      setDepositMethod(item.depositMethod || 'TIEN_MAT');
      setItemTypeOption(item.itemTypeOption || 'BO');
      setSizeQuantities(item.sizeQuantities || {});
      setSizePrices(item.sizePrices || {});
      setBoQuantity(item.boQuantity || '');
      const savedMaterials = Array.isArray(item.accompanyingMaterials)
        ? item.accompanyingMaterials.filter((material: unknown): material is AccompanyingMaterial =>
          Boolean(material) && typeof material === 'object')
        : [];
      setSubContractMaterials(savedMaterials.length > 0
        ? savedMaterials.map((material: AccompanyingMaterial) => ({
          id: createUniqueId('contract-material-'),
          materialId: material.materialId,
          materialCode: material.materialCode,
          materialName: material.materialName,
          query: `${material.materialCode} - ${material.materialName}`,
          unit: material.unit,
          normPerUnit: String(Number(material.normPerUnit) || ''),
          quantity: String(material.quantity),
          unitPrice: String(Number(material.unitPrice) || 0),
          isDropdownOpen: false,
          quantityManuallyEdited: true,
          unitPriceManuallyEdited: false
        }))
        : [createAccompanyingMaterialRow()]);
      setContractQty(String(Number(item.quantity) || 0));
      setExportLogs(Array.isArray(item.exportLogs) ? item.exportLogs : []);
    } else {
      setActiveTab('PARENT');
      setIsParentContractNoManuallyEdited(false);
      setNoDepositParent(groupItems.some((contract: any) => contract.noDeposit === true));
      setContractDateParent(item.contractDate ? formatInputDate(item.contractDate) : '');
      setCompanyName(item.companyName || item.company || '');
      setParentContractNo(item.contractNo);
      setParentAdditionalLines(additionalLines);
      setProductCode(item.productCode || '');
      setProductName(item.productName || '');
      setCompanyVatRatePercent(String(Number(item.vatRatePercent) || 0));
      setRequiredDeposit(String(groupItems.reduce((sum: number, contract: any) =>
        sum + (Number(contract.requiredDeposit) || 0), 0)));
      setDepositMethod(item.depositMethod || 'TIEN_MAT');
      setDepositDateParent(formatInputDate(getParentDepositDate(item) || minDateString));
      const savedParentMaterials = Array.isArray(item.accompanyingMaterials)
        ? item.accompanyingMaterials.filter((material: unknown): material is AccompanyingMaterial =>
          Boolean(material) && typeof material === 'object')
        : [];
      setParentContractMaterials(savedParentMaterials.length > 0
        ? savedParentMaterials.map((material: AccompanyingMaterial) => ({
          id: createUniqueId('parent-material-'),
          materialId: material.materialId,
          materialCode: material.materialCode,
          materialName: material.materialName,
          query: `${material.materialCode} - ${material.materialName}`.replace(/^ - | - $/, '').trim(),
          unit: material.unit,
          normPerUnit: String(Number(material.normPerUnit) || ''),
          quantity: String(material.quantity),
          unitPrice: String(Number(material.unitPrice) || 0),
          isDropdownOpen: false,
          quantityManuallyEdited: true
        }))
        : [createAccompanyingMaterialRow()]);
    }
    setUnit(getUnitFromProductCode(String(item.productCode || '')) || item.unit || 'Bộ');
    setQuantity(String(item.quantity || 0));
    setUnitPrice(String(item.unitPrice || 0));
    setDueDate(formatInputDate(item.dueDate || minDateString));
    setIsDueDateManuallyEdited(item.dueDateManuallyEdited === true);
    setContractImage(item.contractImage || '');
    setContractImageHdUrl(item.contractImageHdUrl || '');
    setContractImagePath(item.contractImagePath || '');
    setContractImageHdPath(item.contractImageHdPath || '');
    setContractImageRotation(item.contractImageRotation || 0);
    setNote(item.note || '');
    window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (error) {
      console.error('Không thể tải hợp đồng để chỉnh sửa:', error);
      window.alert('Không thể mở hợp đồng để chỉnh sửa do dữ liệu không hợp lệ.');
    }
  };

  const updateContractImageState = (image: ContractImageAsset) => {
    setContractImage(image.thumbnailUrl);
    setContractImageHdUrl(image.highResolutionUrl);
    setContractImagePath(image.thumbnailPath);
    setContractImageHdPath(image.highResolutionPath);
    setContractImageRotation(image.rotation);
  };

  const persistContractImageToGroup = async (
    image: ContractImageAsset,
    contractId: string | number | null = editingId
  ) => {
    if (contractId === null) return;
    if (!hasPermission('manage_contracts')) {
      window.dispatchEvent(new CustomEvent('erp:permission-denied', {
        detail: 'Tài khoản hiện tại không có quyền thực hiện thao tác này.'
      }));
      throw new Error('Tài khoản hiện tại không có quyền cập nhật ảnh hợp đồng.');
    }
    const editedContract = contractItems.find(item => String(item.id) === String(contractId));
    if (!editedContract) throw new Error('Không tìm thấy hợp đồng đang sửa để lưu ảnh.');
    const groupId = String(editedContract.contractGroupId || editedContract.id);
    const groupItems = contractItems.filter(item =>
      String(item.contractGroupId || item.id) === groupId
    );
    const groupIds = new Set(groupItems.map(item => String(item.id)));
    await saveContractGroup(contractItems.map(item => groupIds.has(String(item.id))
      ? {
        ...item,
        contractImage: image.thumbnailUrl || undefined,
        contractImageHdUrl: image.highResolutionUrl || undefined,
        contractImagePath: image.thumbnailPath || undefined,
        contractImageHdPath: image.highResolutionPath || undefined,
        contractImageRotation: image.rotation || 0
      }
      : item
    ));
  };

  const rotateAndSaveContractImage = async (
    image: ContractImageAsset,
    contractId: string | number | null,
    rotationDeg: number,
    cacheVersion: number
  ) => {
    if (!supabase || !user?.id) throw new Error('Không có phiên Supabase để lưu góc xoay ảnh.');
    if (!hasPermission('manage_contracts')) {
      window.dispatchEvent(new CustomEvent('erp:permission-denied', {
        detail: 'Tài khoản hiện tại không có quyền thực hiện thao tác này.'
      }));
      throw new Error('Tài khoản hiện tại không có quyền lưu góc xoay ảnh.');
    }
    const ownedPathPrefix = `${user.id}/contracts/`;
    if (!image.thumbnailPath.startsWith(ownedPathPrefix) ||
      !image.highResolutionPath.startsWith(ownedPathPrefix)) {
      throw new Error('Không xác định được đường dẫn ảnh HĐ CTY trong Storage. Hãy tải ảnh lên lại.');
    }

    const storage = supabase.storage.from('catalog-images');
    const [thumbnailDownload, highResolutionDownload] = await Promise.all([
      storage.download(image.thumbnailPath),
      storage.download(image.highResolutionPath)
    ]);
    if (thumbnailDownload.error) throw new Error(thumbnailDownload.error.message);
    if (highResolutionDownload.error) throw new Error(highResolutionDownload.error.message);
    if (!thumbnailDownload.data || !highResolutionDownload.data) {
      throw new Error('Không tìm thấy ảnh HĐ CTY trong Supabase Storage.');
    }
    const nextThumbnail = rotationDeg === 180
      ? await rotateProductImage180(thumbnailDownload.data, 600, 100 * 1024)
      : thumbnailDownload.data;
    const nextHighResolution = rotationDeg === 180
      ? await rotateProductImage180(highResolutionDownload.data, 1_600, 2 * 1024 * 1024)
      : highResolutionDownload.data;
    const [{ error: thumbnailError }, { error: highResolutionError }] = await Promise.all([
      storage.upload(image.thumbnailPath, nextThumbnail, {
        contentType: nextThumbnail.type,
        cacheControl: '0',
        upsert: true
      }),
      storage.upload(image.highResolutionPath, nextHighResolution, {
        contentType: nextHighResolution.type,
        cacheControl: '0',
        upsert: true
      })
    ]);
    if (thumbnailError) throw new Error(thumbnailError.message);
    if (highResolutionError) throw new Error(highResolutionError.message);

    const nextImage: ContractImageAsset = {
      thumbnailUrl: `${storage.getPublicUrl(image.thumbnailPath).data.publicUrl}?v=${cacheVersion}`,
      highResolutionUrl: `${storage.getPublicUrl(image.highResolutionPath).data.publicUrl}?v=${cacheVersion}`,
      thumbnailPath: image.thumbnailPath,
      highResolutionPath: image.highResolutionPath,
      rotation: 0
    };
    await persistContractImageToGroup(nextImage, contractId);
    return nextImage;
  };

  const handleContractImageCaptured = async (image: ContractImageAsset) => {
    await persistContractImageToGroup(image);
    updateContractImageState(image);
  };

  const handleContractImageRemoved = async () => {
    const emptyImage: ContractImageAsset = {
      thumbnailUrl: '',
      highResolutionUrl: '',
      thumbnailPath: '',
      highResolutionPath: '',
      rotation: 0
    };
    await persistContractImageToGroup(emptyImage);
    updateContractImageState(emptyImage);
  };

  const handleSaveContractImageRotation = async (rotationDeg: number, cacheVersion: number) => {
    const nextImage = await rotateAndSaveContractImage({
      thumbnailUrl: contractImage,
      highResolutionUrl: contractImageHdUrl,
      thumbnailPath: contractImagePath,
      highResolutionPath: contractImageHdPath,
      rotation: contractImageRotation
    }, editingId, rotationDeg, cacheVersion);
    updateContractImageState(nextImage);
  };

  const handleSaveListContractImageRotation = async (
    contract: ContractItem,
    rotationDeg: number,
    cacheVersion: number
  ) => {
    const nextImage = await rotateAndSaveContractImage({
      thumbnailUrl: contract.contractImage || '',
      highResolutionUrl: contract.contractImageHdUrl || contract.contractImage || '',
      thumbnailPath: contract.contractImagePath || '',
      highResolutionPath: contract.contractImageHdPath || '',
      rotation: contract.contractImageRotation || 0
    }, contract.id, rotationDeg, cacheVersion);
    if (String(editingId) === String(contract.id)) updateContractImageState(nextImage);
  };

  const handleRequestedEdit = useEffectEvent((contract: ContractItem | undefined) => {
    if (!contract) {
      onEditRequestHandled?.();
      return;
    }
    handleEdit(contract);
    window.requestAnimationFrame(() => depositInputRef.current?.focus());
    onEditRequestHandled?.();
  });

  useEffect(() => {
    if (requestedEditContractId === undefined || requestedEditContractId === null) return;
    const contract = (Array.isArray(contracts) ? contracts : []).find(
      (item: any) => item && typeof item === 'object' &&
        String(item.id) === String(requestedEditContractId)
    );
    handleRequestedEdit(contract);
  }, [requestedEditContractId, contracts]);

  const handleDelete = async (item: ContractItem) => {
    if (!window.confirm(`Bạn có chắc chắn muốn xóa Hợp đồng [${item.contractNo}]?`)) return;
    if (!hasPermission('delete_contracts')) {
      window.dispatchEvent(new CustomEvent('erp:permission-denied', {
        detail: 'Tài khoản hiện tại không có quyền thực hiện thao tác này.'
      }));
      return;
    }
    if (!user?.id) {
      alert('Không thể xóa hợp đồng vì chưa xác định được tài khoản đang đăng nhập.');
      return;
    }

    const targetContractCode = String(item.contractCode || item.contractNo || '')
      .trim()
      .toLocaleLowerCase('vi');
    const targetGroupId = item.contractGroupId ? String(item.contractGroupId) : '';
    const currentContracts = contractItems;
    const nextContracts = currentContracts.filter(contract => {
      if (targetGroupId) {
        return String(contract.contractGroupId || contract.id) !== targetGroupId;
      }
      const matchesId = item.id !== undefined && item.id !== null &&
        String(contract.id) === String(item.id);
      const contractCode = String(contract.contractCode || contract.contractNo || '')
        .trim()
        .toLocaleLowerCase('vi');
      const matchesContractCode = Boolean(targetContractCode && contractCode === targetContractCode);
      return !matchesId && !matchesContractCode;
    });

    if (nextContracts.length === currentContracts.length) {
      alert('Không tìm thấy hợp đồng cần xóa trong danh sách hiện tại.');
      return;
    }

    try {
      await saveDataStore('contracts', user.id, nextContracts);
      deleteContract(item.id, item.contractCode || item.contractNo, nextContracts);
      reloadDataInBackground();
      alert('🗑️ Đã xóa hợp đồng và lưu thành công lên cơ sở dữ liệu!');
      if (currentContracts.some(contract =>
        String(contract.contractGroupId || contract.id) === String(item.contractGroupId || item.id) &&
        String(contract.id) === String(editingId)
      )) resetForm();
    } catch (error) {
      console.error('Không thể lưu trạng thái xóa hợp đồng:', error);
      const message = error instanceof Error ? error.message : String(error);
      alert(`❌ Không thể xóa hợp đồng. Dữ liệu chưa được cập nhật trong cơ sở dữ liệu.\nChi tiết: ${message}`);
    }
  };

  const filterList = (list: any[]) => {
    const kw = normalizeFilterText(searchKeyword);
    const productCode = normalizeFilterText(productCodeFilter);
    if (!kw && !productCode && !contractFromDate && !contractToDate) return list;
    return list.filter((item: any) => {
      const pCode = normalizeFilterText(item.productCode);
      const pName = normalizeFilterText(item.productName);
      const leader = normalizeFilterText(item.craftGroupLeader);
      const cNo = normalizeFilterText(item.contractNo);
      const parentNo = normalizeFilterText(item.parentContractNo);
      return pCode.includes(productCode) &&
        matchesDateRange(item.dueDate, contractFromDate, contractToDate) &&
        (!kw || pCode.includes(kw) || pName.includes(kw) || leader.includes(kw) || cNo.includes(kw) || parentNo.includes(kw));
    });
  };

  const filteredParentContracts = filterList(parentContractsList);
  const filteredSubContracts = filterList(subContractsList);
  const parentContractListTotals = filteredParentContracts.reduce((totals, item: any) => {
    const quantity = Number(item.quantity) || 0;
    const amount = getParentContractGrossAmount(item);
    const depositReceived = getReceivedDeposit(item);
    const received = item.completionSettlement
      ? Number(item.completionSettlement.totalReceived) || 0
      : depositReceived;
    return {
      quantity: totals.quantity + quantity,
      amount: totals.amount + amount,
      received: totals.received + received,
      remaining: totals.remaining + Math.max(0, amount - depositReceived)
    };
  }, { quantity: 0, amount: 0, received: 0, remaining: 0 });
  const subContractListTotals = filteredSubContracts.reduce((totals, item: any) => {
    const quantity = Number(item.quantity) || 0;
    const receivedQuantity = Math.max(0, getFrameReceiptTotal(item) - getReturnedFrameTotal(item));
    const completionRatio = quantity > 0 ? Math.min(1, receivedQuantity / quantity) : 0;
    const contractTotal = Number(item.totalAmount) > 0
      ? Number(item.totalAmount)
      : quantity * (Number(item.unitPrice) || 0);
    const depositLogs = Array.isArray(item.depositLogs) ? item.depositLogs : [];
    const laterDeposits = depositLogs.reduce((sum: number, log: DepositLog) => sum + (Number(log.amount) || 0), 0);
    const depositReceived = item.initialRequiredDeposit !== undefined
      ? (Number(item.initialRequiredDeposit) || 0) + laterDeposits
      : Math.max(Number(item.requiredDeposit) || 0, laterDeposits);
    const issuedMaterialTotal = (Array.isArray(item.accompanyingMaterials) ? item.accompanyingMaterials : [])
      .reduce((sum: number, material: AccompanyingMaterial) => {
        const materialQuantity = Number(material.quantity) || 0;
        const unitPrice = Number(material.unitPrice) || 0;
        return sum + (Number(material.amount) > 0 ? Number(material.amount) : materialQuantity * unitPrice);
      }, 0);
    const remainingPayment = Math.max(0, contractTotal * completionRatio - depositReceived - issuedMaterialTotal * completionRatio);
    return {
      quantity: totals.quantity + quantity,
      amount: totals.amount + contractTotal,
      received: totals.received + depositReceived,
      remaining: totals.remaining + remainingPayment,
      receivedQuantity: totals.receivedQuantity + receivedQuantity,
      issuedQuantity: totals.issuedQuantity + getFrameReceiptTotal(item),
      remainingQuantity: totals.remainingQuantity + Math.max(0, quantity - receivedQuantity)
    };
  }, { quantity: 0, amount: 0, received: 0, remaining: 0, receivedQuantity: 0, issuedQuantity: 0, remainingQuantity: 0 });
  const resetContractFilters = () => {
    setProductCodeFilter('');
    setSearchKeyword('');
    setContractFromDate('');
    setContractToDate('');
  };

  const filteredInvestmentEntries = useMemo(() => investmentEntries
    .filter(entry =>
      (!investmentFromDate || entry.date >= investmentFromDate) &&
      (!investmentToDate || entry.date <= investmentToDate)
    )
    .sort((first, second) => second.date.localeCompare(first.date)), [
      investmentEntries,
      investmentFromDate,
      investmentToDate
    ]);
  const filteredInvestmentTotal = filteredInvestmentEntries.reduce((sum, entry) => sum + entry.amount, 0);

  const resetInvestmentForm = () => {
    setInvestmentDate(minDateString);
    setInvestmentAmount('');
    setInvestmentContributor('Huỳnh Minh Khánh');
    setInvestmentNote('');
    setEditingInvestmentId(null);
    setInvestmentError('');
  };

  const handleSaveInvestment = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const amount = Number(investmentAmount);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(investmentDate) ||
      Number.isNaN(new Date(`${investmentDate}T00:00:00`).getTime())) {
      setInvestmentError('Vui lòng chọn ngày góp vốn hợp lệ.');
      return;
    }
    if (!Number.isFinite(amount) || amount <= 0) {
      setInvestmentError('Số tiền góp vốn phải lớn hơn 0.');
      return;
    }
    if (!investmentContributor.trim()) {
      setInvestmentError('Vui lòng nhập người góp vốn.');
      return;
    }

    const entry: InvestmentEntry = {
      id: editingInvestmentId || createUniqueId('investment-'),
      date: investmentDate,
      amount,
      contributor: investmentContributor.trim(),
      note: investmentNote.trim()
    };
    const nextEntries = editingInvestmentId
      ? investmentEntries.map(item => item.id === editingInvestmentId ? entry : item)
      : [entry, ...investmentEntries];
    try {
      await saveInvestmentEntries(nextEntries);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Lỗi không xác định.';
      setInvestmentError(`Không thể lưu vốn đầu tư lên hệ thống: ${message}`);
      setEditingInvestmentId(entry.id);
      return;
    }
    resetInvestmentForm();
  };

  const startEditInvestment = (entry: InvestmentEntry) => {
    setInvestmentDate(entry.date);
    setInvestmentAmount(String(entry.amount));
    setInvestmentContributor(entry.contributor);
    setInvestmentNote(entry.note);
    setEditingInvestmentId(entry.id);
    setInvestmentError('');
  };

  const deleteInvestmentEntry = async (entry: InvestmentEntry) => {
    if (!window.confirm(`Xóa bản ghi góp vốn ngày ${formatDateVN(entry.date)} của ${entry.contributor}?`)) return;
    try {
      await saveInvestmentEntries(investmentEntries.filter(item => item.id !== entry.id));
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Lỗi không xác định.';
      setInvestmentError(`Không thể xóa vốn đầu tư khỏi hệ thống: ${message}`);
      return;
    }
    if (editingInvestmentId === entry.id) resetInvestmentForm();
  };

  const handleExportInvestments = () => {
    const exportTable = document.createElement('table');
    const headers = ['Ngày góp vốn', 'Số tiền (VNĐ)', 'Người góp', 'Ghi chú'];
    const headerRow = exportTable.createTHead().insertRow();
    headers.forEach(header => {
      headerRow.insertCell().textContent = header;
    });

    const body = exportTable.createTBody();
    filteredInvestmentEntries.forEach(entry => {
      const row = body.insertRow();
      [
        formatDateVN(entry.date),
        formatCurrency(entry.amount),
        entry.contributor,
        entry.note || '—'
      ].forEach(value => {
        row.insertCell().textContent = value;
      });
    });

    const totalRow = exportTable.createTFoot().insertRow();
    totalRow.insertCell().textContent = 'Tổng vốn đầu tư';
    const totalCell = totalRow.insertCell();
    totalCell.textContent = `${formatCurrency(filteredInvestmentTotal)} VNĐ`;
    totalRow.insertCell();
    totalRow.insertCell();

    void exportTableToExcel({
      fileNamePrefix: 'Von_Dau_Tu',
      sheetName: 'Von_Dau_Tu',
      table: exportTable,
      filters: {
        TuNgay: investmentFromDate,
        DenNgay: investmentToDate
      }
    });
  };

  const handleExportContracts = () => {
    if (!contractTableRef.current) {
      window.alert('Không tìm thấy bảng hợp đồng để xuất Excel.');
      return;
    }

    const exportTable = contractTableRef.current.cloneNode(true) as HTMLTableElement;
    if (!isWarehouseUser) {
      Array.from(exportTable.rows).forEach(row => {
        if (row.cells.length > 1) row.deleteCell(row.cells.length - 1);
      });
    }

    void exportTableToExcel({
      fileNamePrefix: listTab === 'PARENT_LIST' ? 'Quan_Ly_HD_CTY' : 'Quan_Ly_HD_To_Dan',
      sheetName: listTab === 'PARENT_LIST' ? 'HD_CTY' : 'HD_To_Dan',
      table: exportTable,
      filters: {
        MaHang: productCodeFilter,
        TuKhoa: searchKeyword,
        TuNgay: contractFromDate,
        DenNgay: contractToDate
      }
    });
  };

  const openSettlementDialog = (contract: ContractItem) => {
    const savedSettlement = contract.completionSettlement;
    setSettlementContract(contract);
    setSettlementAmount(String(savedSettlement?.settlementAmount ?? '').replace(/\D/g, ''));
    setSettlementDate(savedSettlement?.settledAt || minDateString);
    setSettlementNote(savedSettlement?.note || '');
  };

  const handleRequestedSettlement = useEffectEvent(() => {
    if (requestedSettlementContractId === undefined || requestedSettlementContractId === null) return;
    const contract = contractItems.find(item =>
      String(item.id) === String(requestedSettlementContractId) &&
      (item.contractType === 'PARENT' || !item.contractType)
    );
    if (!contract) {
      window.alert(`Không tìm thấy HĐ Công ty (${requestedSettlementContractId}) để mở hoàn thành.`);
      onSettlementRequestHandled?.();
      return;
    }

    openSettlementDialog(contract);
    onSettlementRequestHandled?.();
  });

  useEffect(() => {
    if (requestedSettlementContractId === undefined || requestedSettlementContractId === null || !isDataLoaded) return;
    handleRequestedSettlement();
  }, [requestedSettlementContractId, isDataLoaded, contractItems]);

  const settlementAcceptedQuantity = settlementContract
    ? parentContractExportSummaries.get(String(settlementContract.id))?.good || 0
    : 0;
  const settlementPreview = settlementContract
    ? calculateParentSettlement(
      settlementContract,
      settlementAcceptedQuantity,
      Number(settlementAmount) || 0
    )
    : null;
  const displayedSettlement = settlementContract?.completionSettlement || settlementPreview;
  const settlementDifference = displayedSettlement
    ? Math.round(Number(settlementAmount) || 0) - displayedSettlement.contractValue
    : 0;
  const settlementDifferenceLabel = settlementDifference === 0
    ? '0 đ'
    : `${settlementDifference > 0 ? '+' : ''}${formatCurrency(settlementDifference)} đ`;

  const saveParentSettlement = async () => {
    if (!settlementContract || settlementSubmissionLock.current) return;
    if (!hasPermission('manage_contracts')) {
      window.alert('Tài khoản hiện tại không có quyền chốt hợp đồng.');
      return;
    }

    const amount = Number(settlementAmount);
    if (!Number.isFinite(amount) || amount < 0) {
      window.alert('Số tiền tất toán phải là số không âm.');
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(settlementDate) ||
      Number.isNaN(new Date(`${settlementDate}T00:00:00`).getTime())) {
      window.alert('Vui lòng chọn ngày tất toán hợp lệ.');
      return;
    }

    const calculated = calculateParentSettlement(
      settlementContract,
      settlementAcceptedQuantity,
      amount
    );
    const settlement: ContractSettlement = {
      ...calculated,
      settledAt: settlementDate,
      note: settlementNote.trim()
    };

    settlementSubmissionLock.current = true;
    setIsSettlementSaving(true);
    try {
      const saved = await completeParentContract(settlementContract.id, settlement);
      if (saved === undefined) {
        throw new Error('Không thể lưu đối soát với quyền hiện tại.');
      }
      setSettlementContract(null);
      window.alert(`Đã chốt đối soát hợp đồng ${settlementContract.contractNo}.`);
    } catch (error) {
      console.error('Không thể chốt đối soát hợp đồng công ty:', error);
      const message = error instanceof Error ? error.message : 'Lỗi không xác định.';
      window.alert(`Không thể chốt đối soát hợp đồng: ${message}`);
    } finally {
      settlementSubmissionLock.current = false;
      setIsSettlementSaving(false);
    }
  };

  const depositTrackingRows = (() => {
    const parentByContractNo = new Map<string, any>();
    subContractsList.forEach((subContract: any) => {
      const parentNo = String(subContract.parentContractNo || '').trim().toLowerCase();
      if (parentNo && !parentByContractNo.has(parentNo)) {
        const parent = parentContractsList.find(
          (item: any) => String(item.contractNo || '').trim().toLowerCase() === parentNo
        );
        if (parent) parentByContractNo.set(parentNo, parent);
      }
    });

    const rows: Array<{ parent: any | null; subContract: any | null; parentKey: string }> = [];
    const linkedSubContractIds = new Set<string>();

    parentContractsList.forEach((parent: any) => {
      const parentNo = String(parent.contractNo || '').trim().toLowerCase();
      const linkedSubContracts = subContractsList.filter(
        (subContract: any) => parentNo && String(subContract.parentContractNo || '').trim().toLowerCase() === parentNo
      );

      if (linkedSubContracts.length === 0) {
        rows.push({ parent, subContract: null, parentKey: String(parent.id) });
        return;
      }

      linkedSubContracts.forEach((subContract: any) => {
        linkedSubContractIds.add(String(subContract.id));
        rows.push({ parent, subContract, parentKey: String(parent.id) });
      });
    });

    subContractsList.forEach((subContract: any) => {
      if (linkedSubContractIds.has(String(subContract.id))) return;
      const parentNo = String(subContract.parentContractNo || '').trim().toLowerCase();
      const parent = parentNo ? parentByContractNo.get(parentNo) || null : null;
      rows.push({
        parent,
        subContract,
        parentKey: parent ? String(parent.id) : `unlinked-${subContract.id}`
      });
    });

    const productFilter = depositTrackingProductFilter.trim().toLowerCase();
    const subContractFilter = depositTrackingSubContractFilter.trim().toLowerCase();
    return rows.filter(({ parent, subContract }) => {
      const productCodeMatches = !productFilter || [
        parent?.productCode,
        subContract?.productCode
      ].some((value: unknown) => String(value || '').toLowerCase().includes(productFilter));
      const subContractNoMatches = !subContractFilter
        || String(subContract?.contractNo || '').toLowerCase().includes(subContractFilter);
      return productCodeMatches && subContractNoMatches;
    });
  })();

  const depositTrackingTotals = depositTrackingRows.reduce(
    (totals, { parent, subContract, parentKey }) => {
      if (parent && !totals.countedParents.has(parentKey)) {
        totals.income += Number(parent.requiredDeposit) || 0;
        totals.countedParents.add(parentKey);
      }

      if (subContract) {
        const depositLogs: DepositLog[] = Array.isArray(subContract.depositLogs) ? subContract.depositLogs : [];
        const initialDeposit = subContract.initialRequiredDeposit !== undefined
          ? Number(subContract.initialRequiredDeposit) || 0
          : Math.max(0, (Number(subContract.requiredDeposit) || 0) - depositLogs.reduce(
            (sum, log) => sum + (Number(log.amount) || 0),
            0
          ));
        const loggedTotal = initialDeposit + depositLogs.reduce(
          (sum, log) => sum + (Number(log.amount) || 0),
          0
        );
        totals.expense += Math.max(Number(subContract.requiredDeposit) || 0, loggedTotal);
      }

      return totals;
    },
    { income: 0, expense: 0, countedParents: new Set<string>() }
  );

  const exportedSubContracts = subContractsList.filter((item: any) => {
    const logs = Array.isArray(item.exportLogs) ? item.exportLogs : [];
    const totalRec = getNetFrameAtGroupTotal(item);
    const target = Number(item.quantity) || 0;
    
    if (logs.length === 0 && totalRec <= 0) return false;

    const isCompleted = totalRec >= target && target > 0;
    if (frameStatusFilter === 'INCOMPLETE' && isCompleted) return false;
    if (frameStatusFilter === 'COMPLETED' && !isCompleted) return false;

    const kw = normalizeFilterText(frameSearchKw);
    if (!kw) return true;

    const pCode = normalizeFilterText(item.productCode);
    const leader = normalizeFilterText(item.craftGroupLeader);
    return pCode.includes(kw) || leader.includes(kw);
  });

  const frameModalExportLogs: ActualExportLog[] = Array.isArray(frameExportContract?.exportLogs)
    ? frameExportContract.exportLogs
    : [];
  const frameModalDepositLogs: DepositLog[] = Array.isArray(frameExportContract?.depositLogs)
    ? frameExportContract.depositLogs
    : [];
  const frameModalReceived = frameExportContract ? getNetFrameAtGroupTotal(frameExportContract) : 0;
  const frameModalContractQty = frameExportContract ? Number(frameExportContract.quantity) || 0 : 0;
  const frameModalTotalQty = Math.max(frameModalContractQty, Number(frameContractQty) || 0, frameModalReceived);
  const frameModalCapacity = frameExportContract
    ? getSubcontractFrameCapacity(
      String(frameExportContract.parentContractNo || ''),
      String(frameExportContract.productCode || ''),
      frameExportContract.id
    )
    : { received: 0, assignedToOtherContracts: 0, available: 0 };
  const frameModalRemaining = Math.max(
    0,
    Math.min(frameModalTotalQty, frameModalCapacity.available) - frameModalReceived
  );
  const frameBatchExceedsCapacity = (Number(frameExportQty) || 0) > frameModalRemaining + Number.EPSILON;
  const remainingBeforeNewBatch = Math.max(0, targetContractQtyNum - savedExportedTotal);
  const frameModalLaterDeposits = frameModalDepositLogs.reduce((sum, log) => sum + (Number(log.amount) || 0), 0);
  const frameModalInitialDeposit = frameExportContract
    ? frameExportContract.initialRequiredDeposit !== undefined
      ? Number(frameExportContract.initialRequiredDeposit) || 0
      : Math.max(0, (Number(frameExportContract.requiredDeposit) || 0) - frameModalLaterDeposits)
    : 0;

  return (
    <div ref={contractsManagerRef} className="contracts-manager-root" style={{ padding: '16px', backgroundColor: '#ffffff', borderRadius: '12px', boxShadow: '0 1px 3px rgba(0,0,0,0.1)', border: '1px solid #e2e8f0', width: '100%', boxSizing: 'border-box' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', flexWrap: 'wrap', marginBottom: '16px' }}>
        <h2 style={{ fontSize: '20px', fontWeight: 'bold', color: '#1e293b', margin: 0 }}>
          {isWarehouseUser ? '🧺 Danh Sách Hợp Đồng Tổ Đan' : '📋 Quản Lý HĐ CTY & HĐ TỔ ĐAN (Truy Vết Theo Mã Hàng)'}
        </h2>
        <button
          type="button"
          onClick={reloadData}
          disabled={isRefreshing}
          style={{ padding: '8px 12px', border: '1px solid #cbd5e1', borderRadius: '6px', backgroundColor: isRefreshing ? '#e2e8f0' : '#fff', color: '#334155', fontWeight: 700, cursor: isRefreshing ? 'wait' : 'pointer' }}
        >
          {isRefreshing ? 'Đang tải...' : '🔄 Làm mới'}
        </button>
      </div>
      {dataLoadError && (
        <p role="alert" style={{ margin: '0 0 16px', padding: '10px 12px', borderRadius: '6px', backgroundColor: '#fef2f2', color: '#b91c1c' }}>
          Không thể đồng bộ dữ liệu hợp đồng với Supabase: {dataLoadError}
        </p>
      )}

      {!isWarehouseUser && <datalist id="companyList">
        {existingCompanyNames.map((comp: any) => <option key={comp} value={comp} />)}
      </datalist>}

      {/* Menu Tabs */}
      {!isWarehouseUser && <div className="contracts-desktop-tabs" style={{ display: 'flex', gap: '10px', borderBottom: '2px solid #e2e8f0', marginBottom: '20px', paddingBottom: '10px', flexWrap: 'wrap' }}>
        <button type="button" data-voice-active={activeTab === 'PARENT'} onClick={() => { resetForm(); setActiveTab('PARENT'); }} style={{ padding: '8px 16px', fontWeight: 'bold', fontSize: '13px', borderRadius: '6px', border: 'none', cursor: 'pointer', backgroundColor: activeTab === 'PARENT' ? '#2563eb' : '#f1f5f9', color: activeTab === 'PARENT' ? '#ffffff' : '#475569' }}>
          🏢 1. Tạo HĐ CTY
        </button>
        <button type="button" onClick={() => { resetForm(); setActiveTab('SUB'); }} style={{ padding: '8px 16px', fontWeight: 'bold', fontSize: '13px', borderRadius: '6px', border: 'none', cursor: 'pointer', backgroundColor: activeTab === 'SUB' ? '#7c3aed' : '#f1f5f9', color: activeTab === 'SUB' ? '#ffffff' : '#475569' }}>
          🧺 2. Tạo HĐ TỔ ĐAN (Chọn Mã Hàng)
        </button>
        <button type="button" onClick={() => { resetForm(); setActiveTab('REVISION'); }} style={{ padding: '8px 16px', fontWeight: 'bold', fontSize: '13px', borderRadius: '6px', border: 'none', cursor: 'pointer', backgroundColor: activeTab === 'REVISION' ? '#d97706' : '#f1f5f9', color: activeTab === 'REVISION' ? '#ffffff' : '#475569' }}>
          🔄 3. Phụ Lục Giá & SL
        </button>
        <button type="button" onClick={() => { resetForm(); setActiveTab('FRAME_MGMT'); }} style={{ padding: '8px 16px', fontWeight: 'bold', fontSize: '13px', borderRadius: '6px', border: 'none', cursor: 'pointer', backgroundColor: activeTab === 'FRAME_MGMT' ? '#0284c7' : '#f1f5f9', color: activeTab === 'FRAME_MGMT' ? '#ffffff' : '#475569' }}>
          📦 4. Quản Lý Khung Tổ Đan
        </button>
        <button type="button" onClick={() => { resetForm(); setActiveTab('DEPOSIT_TRACKING'); }} style={{ padding: '8px 16px', fontWeight: 'bold', fontSize: '13px', borderRadius: '6px', border: 'none', cursor: 'pointer', backgroundColor: activeTab === 'DEPOSIT_TRACKING' ? '#059669' : '#f1f5f9', color: activeTab === 'DEPOSIT_TRACKING' ? '#ffffff' : '#475569' }}>
          💰 5. Bảng Theo Dõi Nhận &amp; Chi Cọc
        </button>
        <button type="button" onClick={() => setActiveTab('INVESTMENT')} style={{ padding: '8px 16px', fontWeight: 'bold', fontSize: '13px', borderRadius: '6px', border: 'none', cursor: 'pointer', backgroundColor: activeTab === 'INVESTMENT' ? '#b45309' : '#f1f5f9', color: activeTab === 'INVESTMENT' ? '#ffffff' : '#475569' }}>
          💵 6. Vốn Đầu Tư
        </button>
      </div>}

      {/* FORM 1: HĐ CTY */}
      {activeTab === 'PARENT' && hasPermission('manage_contracts') && (
        <form {...formDraftProps} onSubmit={async (e) => {
          e.preventDefault();
          if (isUploadingContractImage) {
            alert('Vui lòng chờ ảnh tải lên xong trước khi lưu hợp đồng.');
            return;
          }
          if (submissionLock.current) return;
          submissionLock.current = true;
          setIsSubmitting(true);
          try {
          if (parentContractNoDuplicate) {
            alert(`Số HĐ ${parentContractNo} đã tồn tại trong HĐ CTY. Vui lòng nhập số khác.`);
            return;
          }
          const qty = Number(quantity) || 0;
          const price = Number(unitPrice) || 0;
          const parentLines = [
            { id: String(editingId || 'primary'), productCode, productName, quantity: qty, unitPrice: price, primary: true },
            ...parentAdditionalLines.map(line => ({
              ...line,
              quantity: Number(line.quantity) || 0,
              unitPrice: Number(line.unitPrice) || 0,
              primary: false
            }))
          ];
          if (parentLines.some(line => !line.productCode.trim() || line.quantity <= 0 || line.unitPrice < 0)) {
            alert('Vui lòng chọn mã hàng và nhập số lượng lớn hơn 0, đơn giá không âm cho từng dòng.');
            return;
          }
          const parentLineCodes = parentLines.map(line => line.productCode.trim().toLowerCase());
          if (new Set(parentLineCodes).size !== parentLineCodes.length) {
            alert('Mỗi mã hàng chỉ được xuất hiện một lần trong cùng hợp đồng.');
            return;
          }
          const existingParent = editingId
            ? contractItems.find((item: any) => item && String(item.id) === String(editingId))
            : null;
          const contractGroupId = String(existingParent?.contractGroupId || existingParent?.id || createUniqueId('CTR-P-GROUP-'));
          const previousGroupItems = contractItems.filter((item: any) =>
            String(item.contractGroupId || item.id) === contractGroupId
          );
          const totalDeposit = effectiveParentDeposit;
          const totalLineBase = parentLines.reduce((sum, line) => sum + line.quantity * line.unitPrice, 0);
          const previousDeposit = Number(existingParent?.requiredDeposit) || 0;
          const depositReceivedAt = effectiveParentDeposit > 0
            ? effectiveParentDeposit > previousDeposit || !existingParent?.depositReceivedAt
              ? new Date().toISOString()
              : existingParent.depositReceivedAt
            : undefined;
          const parentMaterialRows = parentContractMaterials.filter(row =>
            row &&
            (String(row.query ?? '').trim() ||
              String(row.quantity ?? '').trim() ||
              (row.materialId !== null && row.materialId !== undefined))
          );
          if (parentMaterialRows.some(row =>
            (!String(row.query ?? '').trim() && !String(row.materialName ?? '').trim()) ||
            !Number.isFinite(Number(row.quantity)) || Number(row.quantity) <= 0 ||
            !Number.isFinite(Number(row.unitPrice || 0)) || Number(row.unitPrice || 0) < 0
          )) {
            alert('Vui lòng chọn nguyên phụ liệu, nhập định mức hợp lệ và số lượng lớn hơn 0 cho từng dòng!');
            return;
          }
          const savedParentMaterials: AccompanyingMaterial[] = parentMaterialRows.flatMap(row => {
            const material = materialItems.find((item: CategoryItem) => item?.id === row.materialId);
            const quantity = Number(row.quantity) || 0;
            const unitPrice = Number(row.unitPrice) || 0;
            return [{
              materialId: row.materialId ?? 0,
              materialCode: material?.code || row.materialCode,
              materialName: material?.name || row.materialName,
              quantity,
              normPerUnit: parseDecimalInput(row.normPerUnit),
              unitPrice,
              amount: quantity * unitPrice,
              unit: row.unit
            }];
          });
          const savedGroup = parentLines.map(line => {
            const existingLine = previousGroupItems.find((item: any) =>
              String(item.productCode || '').trim().toLowerCase() === line.productCode.trim().toLowerCase()
            );
            const lineBaseAmount = line.quantity * line.unitPrice;
            const lineDeposit = totalLineBase > 0 ? totalDeposit * lineBaseAmount / totalLineBase : 0;
            const product = productItems.find((item: CategoryItem) =>
              String(item.code || item.id).trim().toLowerCase() === line.productCode.trim().toLowerCase()
            );
            const normMaterials: AccompanyingMaterial[] = line.primary ? savedParentMaterials :
              (Array.isArray(product?.materialNorms) ? product.materialNorms : []).map(norm => {
                const material = materialItems.find((item: CategoryItem) =>
                  item.id === norm.materialId || item.code === norm.materialCode || item.name === norm.materialName
                );
                const materialQuantity = line.quantity * (parseDecimalInput(norm.normPerUnit) || 0);
                const materialPrice = material
                  ? getLatestMaterialUnitPrice(material, slips, expenses)
                  : 0;
                return {
                  materialId: material?.id ?? norm.materialId ?? 0,
                  materialCode: material?.code || norm.materialCode || '',
                  materialName: material?.name || norm.materialName || '',
                  quantity: materialQuantity,
                  normPerUnit: parseDecimalInput(norm.normPerUnit),
                  unitPrice: materialPrice,
                  amount: materialQuantity * materialPrice,
                  unit: norm.unit || material?.unit || 'kg'
                };
              });
            return {
              ...(existingLine || {}),
              id: line.primary ? (editingId || createUniqueId('CTR-P-')) :
                line.recordId || existingLine?.id || createUniqueId('CTR-P-'),
              contractGroupId,
              contractType: 'PARENT',
              companyName,
              contractNo: parentContractNo || autoGenerateParentNo(),
              productCode: line.productCode,
              productName: line.primary ? line.productName : (line.productName || getProductDisplayName(product)),
              unit: getUnitFromProductCode(line.productCode) || (line.primary ? unit : 'Bộ'),
              quantity: line.quantity,
              unitPrice: line.unitPrice,
              totalAmount: lineBaseAmount,
              requiredDeposit: lineDeposit,
              noDeposit: noDepositParent,
              contractDate: contractDateParent || undefined,
              dueDateManuallyEdited: isDueDateManuallyEdited,
              depositReceivedAt,
              depositMethod,
              depositDate: noDepositParent ? undefined : depositDateParent,
              remainingPayment: Math.max(0, lineBaseAmount * (1 + (Number(companyVatRatePercent) || 0) / 100) - lineDeposit),
              dueDate,
              vatRatePercent: Number(companyVatRatePercent) || 0,
              contractImage,
              contractImageHdUrl: contractImageHdUrl || undefined,
              contractImagePath: contractImagePath || undefined,
              contractImageHdPath: contractImageHdPath || undefined,
              contractImageRotation,
              note,
              accompanyingMaterials: normMaterials
            };
          });
          const keptIds = new Set(savedGroup.map((item: any) => String(item.id)));
          await saveContractGroup(
            savedGroup,
            previousGroupItems.filter((item: any) => !keptIds.has(String(item.id))).map((item: any) => item.id)
          );
          if (!previousGroupItems.length && effectiveParentDeposit > 0) {
            void logDailyAction({
              actionType: 'CREATE_RECEIPT',
              title: `Thu tiền cọc hợp đồng ${parentContractNo}`,
              description: `Đã ghi nhận ${effectiveParentDeposit.toLocaleString('vi-VN')} đ tiền cọc${companyName ? ` từ ${companyName}` : ''}.`,
              referenceId: savedGroup[0].id
            }).catch(error => console.error('Đã lưu hợp đồng nhưng không thể ghi nhật ký phiếu thu:', error));
          }
          alert('💾 Lưu HĐ CTY thành công!');
          resetForm();
          } catch (saveError) {
            console.error('Không thể lưu hồ sơ hợp đồng công ty:', saveError);
            const message = saveError instanceof Error ? saveError.message : 'Lỗi không xác định.';
            window.alert(`Không thể lưu hồ sơ hợp đồng công ty: ${message}`);
          } finally {
            submissionLock.current = false;
            setIsSubmitting(false);
          }
        }} style={{ display: 'flex', flexDirection: 'column', gap: '16px', backgroundColor: '#f8fafc', padding: '20px', borderRadius: '8px', border: '1px solid #e2e8f0', marginBottom: '24px' }}>
          
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <h3 style={{ fontSize: '16px', fontWeight: 'bold', color: '#1d4ed8', margin: 0 }}>
              {editingId ? '✏️ Cập Nhật HĐ CTY' : '➕ Tạo HĐ CTY Mới'}
            </h3>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
              <button type="button" onClick={resetForm} style={{ padding: '6px 14px', backgroundColor: '#10b981', color: '#fff', fontWeight: 'bold', borderRadius: '6px', border: 'none', cursor: 'pointer', fontSize: '13px' }}>➕ Làm Mới</button>
            </div>
          </div>

          <ExcelImportPanel
            fields={[
              { key: 'companyName', label: 'Tên Công ty', aliases: ['Đối tác', 'Công ty', 'Khách hàng'], required: true },
              { key: 'productCode', label: 'Mã hàng', aliases: ['Mã sản phẩm', 'Product code'], required: true },
              { key: 'quantity', label: 'Số lượng', aliases: ['SL', 'Số lượng hợp đồng', 'Số lượng bộ'], type: 'number', required: true, min: 0.000001 },
              { key: 'unitPrice', label: 'Đơn giá', aliases: ['Giá', 'Đơn giá sản phẩm'], type: 'number', required: true, min: 0 },
              { key: 'dueDate', label: 'Hạn giao', aliases: ['Hạn giao hàng', 'Ngày giao', 'Ngày hạn'], type: 'date', required: true }
            ]}
            onApply={values => {
              setCompanyName(values.companyName);
              handleProductCodeSelect(values.productCode);
              setQuantity(values.quantity);
              setUnitPrice(values.unitPrice);
              setDueDate(values.dueDate);
              setIsDueDateManuallyEdited(true);
            }}
          />

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '16px' }}>
            <div>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: '600', marginBottom: '6px' }}>Tên Công Ty Đối Tác:</label>
              <input type="text" required list="companyList" placeholder="VD: CTY CP ARTEX ĐỒNG THÁP" value={companyName} onChange={e => setCompanyName(e.target.value)} style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #cbd5e1', boxSizing: 'border-box' }} />
            </div>
            <div>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: '600', marginBottom: '6px' }}>Số HĐ CTY:</label>
              <input type="text" required value={parentContractNo} onChange={e => {
                setParentContractNo(e.target.value);
                setIsParentContractNoManuallyEdited(true);
              }} style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #cbd5e1', fontWeight: 'bold', color: '#1e40af', boxSizing: 'border-box' }} />
              {parentContractNoDuplicate && (
                <div role="alert" style={{ marginTop: '5px', color: '#b91c1c', fontSize: '12px', fontWeight: 700 }}>
                  Số HĐ này đã được dùng cho một HĐ CTY khác.
                </div>
              )}
            </div>
            <div>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: '600', marginBottom: '6px' }}>Mã Hàng (Có sổ xuống) & Tên Hàng:</label>
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                <div style={{ width: '45%', position: 'relative' }}>
                  <input
                    type="text"
                    required
                    autoComplete="off"
                    aria-label="Mã hàng"
                    placeholder="Mã..."
                    value={productCode}
                    aria-expanded={isProductCodeDropdownOpen}
                    onFocus={() => {
                      setProductCodeDropdownQuery(productCode);
                      setIsProductCodeDropdownOpen(true);
                    }}
                    onBlur={() => window.setTimeout(() => setIsProductCodeDropdownOpen(false), 300)}
                    onChange={e => {
                      setProductCodeDropdownQuery(e.target.value);
                      handleProductCodeSelect(e.target.value);
                      setIsProductCodeDropdownOpen(true);
                    }}
                    style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '2px solid #2563eb', fontWeight: 'bold', boxSizing: 'border-box' }}
                  />
                  {isProductCodeDropdownOpen && (!isDataLoaded || filteredProductCodeOptions.length > 0) && (
                    <div data-voice-suggestions="product-code" role="listbox" aria-label="Gợi ý mã hàng" style={{ position: 'absolute', top: '100%', left: 0, right: 0, zIndex: 50, maxHeight: '200px', overflowY: 'auto', backgroundColor: '#fff', border: '1px solid #94a3b8', borderRadius: '6px', boxShadow: '0 4px 12px rgba(15, 23, 42, 0.12)' }}>
                      {!isDataLoaded ? <div style={{ padding: '9px 12px', color: '#64748b', fontSize: '12px' }}>Đang tải mã hàng...</div> : filteredProductCodeOptions.map(code => (
                        <button
                          key={code}
                          type="button"
                          role="option"
                          data-product-code={code}
                          data-product-name={productNameByCode.get(normalizeProductSearch(code)) || ''}
                          aria-selected={code.toLowerCase() === productCode.trim().toLowerCase()}
                          onMouseDown={e => e.preventDefault()}
                          onClick={() => selectProductCodeOption(code)}
                          style={{ display: 'block', width: '100%', padding: '9px 12px', border: 0, borderBottom: '1px solid #e2e8f0', backgroundColor: '#fff', color: '#1e293b', textAlign: 'left', cursor: 'pointer', fontWeight: '600' }}
                        >
                          {getProductCodeOptionLabel(code)}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                <input
                  type="text"
                  aria-label="Tên hàng"
                  placeholder="Tên sản phẩm tự nhảy..."
                  value={productName}
                  onChange={e => setProductName(e.target.value)}
                  style={{ width: '55%', padding: '8px', borderRadius: '6px', border: '1px solid #cbd5e1', boxSizing: 'border-box' }}
                />
                {productNameSuggestion && (
                  <p role="status" style={{ width: '100%', margin: '5px 0 0', color: '#92400e', fontSize: '12px' }}>
                    Tên chưa khớp tên hàng chuẩn: <strong>{productNameSuggestion.name}</strong>
                    {productNameSuggestion.code ? ` · Mã hàng: ${productNameSuggestion.code}` : ''}. Vui lòng kiểm tra tên và dấu tiếng Việt.
                  </p>
                )}
              </div>
            </div>
          </div>

          <section style={{ padding: '12px', border: '1px solid #bfdbfe', borderRadius: '8px', backgroundColor: '#fff' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
              <strong style={{ color: '#1d4ed8', fontSize: '13px' }}>Danh sách mã hàng trong hợp đồng</strong>
              <button type="button" onClick={() => setParentAdditionalLines(lines => [...lines, createAdditionalProductLine()])}
                style={{ padding: '7px 10px', border: 0, borderRadius: '5px', backgroundColor: '#2563eb', color: '#fff', fontWeight: 700, cursor: 'pointer' }}>
                + Thêm mã hàng
              </button>
            </div>
            {parentAdditionalLines.length > 0 && (
              <div style={{ display: 'grid', gap: '8px', marginTop: '10px' }}>
                {parentAdditionalLines.map((line, index) => (
                  <div key={line.id} style={{ display: 'grid', gridTemplateColumns: 'minmax(180px, 2fr) repeat(2, minmax(100px, 1fr)) minmax(130px, 1fr) 40px', gap: '8px', alignItems: 'center' }}>
                    <label style={{ fontSize: '11px', fontWeight: 700 }}>
                      Mã hàng {index + 2}
                      <select required value={line.productCode} onChange={event => {
                        const code = event.target.value;
                        const product = productItems.find((item: CategoryItem) =>
                          String(item.code || item.id).trim().toLowerCase() === code.trim().toLowerCase()
                        );
                        setParentAdditionalLines(lines => lines.map(item => item.id === line.id
                          ? { ...item, productCode: code, productName: getProductDisplayName(product) }
                          : item));
                      }} style={{ ...contractLineInputStyle, marginTop: '4px' }}>
                        <option value="">-- Chọn mã hàng --</option>
                        {productItems.map((item: CategoryItem) => {
                          const code = String(item.code || item.id);
                          return <option key={`${item.id}-${code}`} value={code}>{code} · {getProductDisplayName(item) || item.name}</option>;
                        })}
                      </select>
                      {line.productName && <small style={{ display: 'block', marginTop: '3px', color: '#64748b' }}>{line.productName}</small>}
                    </label>
                    <label style={{ fontSize: '11px', fontWeight: 700 }}>
                      Số lượng
                      <input required type="number" min="0" step="any" value={line.quantity}
                        onChange={event => setParentAdditionalLines(lines => lines.map(item =>
                          item.id === line.id ? { ...item, quantity: event.target.value } : item
                        ))} style={{ ...contractLineInputStyle, marginTop: '4px' }} />
                    </label>
                    <label style={{ fontSize: '11px', fontWeight: 700 }}>
                      Đơn giá (VNĐ)
                      <input required inputMode="numeric" value={line.unitPrice ? formatCurrency(line.unitPrice) : ''}
                        onChange={event => setParentAdditionalLines(lines => lines.map(item =>
                          item.id === line.id ? { ...item, unitPrice: event.target.value.replace(/\D/g, '') } : item
                        ))} style={{ ...contractLineInputStyle, marginTop: '4px' }} />
                    </label>
                    <div style={{ fontSize: '12px', fontWeight: 700, color: '#15803d', textAlign: 'right' }}>
                      Thành tiền dòng<br />{formatCurrency((Number(line.quantity) || 0) * (Number(line.unitPrice) || 0))} đ
                    </div>
                    <button type="button" aria-label={`Xóa mã hàng ${index + 2}`} onClick={() =>
                      setParentAdditionalLines(lines => lines.filter(item => item.id !== line.id))
                    } style={{ border: 0, borderRadius: '5px', padding: '8px', background: '#fee2e2', color: '#b91c1c', cursor: 'pointer' }}>×</button>
                  </div>
                ))}
              </div>
            )}
          </section>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '16px', alignItems: 'flex-end' }}>
            <div>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: '600', marginBottom: '6px' }}>
                Số lượng ({getUnitFromProductCode(productCode) || unit}) &amp; Đơn giá ({getUnitFromProductCode(productCode) || unit}):
              </label>
              <div style={{ display: 'flex', gap: '8px' }}>
                <input type="number" inputMode="numeric" pattern="[0-9]*" placeholder={`SL (${getUnitFromProductCode(productCode) || unit})`} value={quantity} onChange={e => setQuantity(e.target.value)} style={{ width: '50%', padding: '8px', border: '1px solid #cbd5e1', borderRadius: '6px' }} />
                <input type="text" inputMode="decimal" pattern="[0-9.,]*" placeholder="Đơn giá" value={unitPrice ? formatCurrency(unitPrice) : ''} onChange={e => setUnitPrice(e.target.value.replace(/\D/g, ''))} style={{ width: '50%', padding: '8px', border: '1px solid #cbd5e1', borderRadius: '6px' }} />
              </div>
              <small style={{ display: 'block', marginTop: '5px', color: '#15803d', fontWeight: 700 }}>
                Thành tiền dòng 1: {formatCurrency(parentQtyNum * parentPriceNum)} đ
              </small>
            </div>

            <div>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: 'bold', marginBottom: '6px', color: '#15803d' }}>📊 Thành Tiền Tổng (gồm VAT):</label>
              <input
                type="text"
                readOnly
                value={`${formatCurrency(parentTotalAmount)} VNĐ`}
                style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #86efac', fontSize: '14px', fontWeight: 'bold', color: '#15803d', backgroundColor: '#f0fdf4', boxSizing: 'border-box' }}
              />
            </div>

            <div>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: '600', marginBottom: '6px' }}>Thuế GTGT đầu ra (%):</label>
              <input
                type="number"
                min="0"
                max="100"
                step="any"
                value={companyVatRatePercent}
                onChange={event => setCompanyVatRatePercent(event.target.value)}
                placeholder="Nhập thuế suất nếu có"
                style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #cbd5e1', boxSizing: 'border-box' }}
              />
            </div>

            <div style={{ backgroundColor: '#fef2f2', padding: '10px', borderRadius: '6px', border: '1px solid #fca5a5' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginBottom: '6px' }}>
                <label style={{ fontSize: '13px', fontWeight: 'bold', color: '#dc2626' }}>💰 Tiền Cọc Cty (VNĐ):</label>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', color: '#7f1d1d', fontSize: '12px', fontWeight: 700, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={noDepositParent}
                    onChange={event => {
                      const noDeposit = event.target.checked;
                      setNoDepositParent(noDeposit);
                      setRequiredDeposit(noDeposit ? '0' : '');
                      if (!contractDateParent && !isDueDateManuallyEdited) {
                        setDueDate(getSuggestedParentDueDate('', depositDateParent, noDeposit));
                      }
                    }}
                  />
                  Không nhận cọc
                </label>
              </div>
              <input
                type="text"
                ref={depositInputRef}
                inputMode="decimal"
                pattern="[0-9.,]*"
                placeholder="VD: 500,000"
                value={noDepositParent ? '0' : depositNum > 0 ? depositNum.toLocaleString('vi-VN') : requiredDeposit}
                onChange={handleDepositChange}
                disabled={noDepositParent}
                style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #f87171', fontSize: '14px', fontWeight: 'bold', color: '#dc2626', backgroundColor: '#fff', boxSizing: 'border-box' }}
              />
              {!noDepositParent && <div style={{ display: 'flex', gap: '10px', marginTop: '6px', fontSize: '12px' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: '4px', cursor: 'pointer' }}>
                  <input type="radio" name="depositMethodParent" checked={depositMethod === 'TIEN_MAT'} onChange={() => setDepositMethod('TIEN_MAT')} /> Tiền mặt
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: '4px', cursor: 'pointer' }}>
                  <input type="radio" name="depositMethodParent" checked={depositMethod === 'CHUYEN_KHOAN'} onChange={() => setDepositMethod('CHUYEN_KHOAN')} /> Chuyển khoản
                </label>
              </div>}
            </div>

            <div>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: 'bold', marginBottom: '6px', color: '#1e40af' }}>💵 Số Tiền Còn Lại:</label>
              <input
                type="text"
                readOnly
                value={`${formatCurrency(parentRemainingAmount)} VNĐ`}
                style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #93c5fd', fontSize: '14px', fontWeight: 'bold', color: '#1e40af', backgroundColor: '#eff6ff', boxSizing: 'border-box' }}
              />
            </div>

            <div>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: '600', marginBottom: '6px', color: '#334155' }}>📅 Ngày Nhập HĐ CTY:</label>
              <input
                type="date"
                value={contractDateParent}
                onChange={event => {
                  const nextDate = event.target.value;
                  setContractDateParent(nextDate);
                  if (!isParentContractNoManuallyEdited) {
                    setParentContractNo(autoGenerateParentNo(nextDate));
                  }
                  if (!isDueDateManuallyEdited) {
                    setDueDate(getSuggestedParentDueDate(nextDate, depositDateParent, noDepositParent));
                  }
                }}
                style={{ width: '100%', padding: '8px', border: '1px solid #cbd5e1', borderRadius: '6px', fontWeight: 'bold', boxSizing: 'border-box' }}
              />
            </div>

            {!noDepositParent && <div>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: 'bold', marginBottom: '6px', color: '#047857' }}>📅 Ngày Nhận Cọc:</label>
              <input
                type="date"
                value={depositDateParent}
                onChange={event => {
                  const nextDate = event.target.value;
                  setDepositDateParent(nextDate);
                  if (!contractDateParent && !isDueDateManuallyEdited) {
                    setDueDate(getSuggestedParentDueDate('', nextDate, noDepositParent));
                  }
                }}
                style={{ width: '100%', padding: '8px', border: '1px solid #10b981', borderRadius: '6px', fontWeight: 'bold', color: '#047857', backgroundColor: '#fff', boxSizing: 'border-box' }}
              />
            </div>}

            <div>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: '600', marginBottom: '6px' }}>Hạn Đan ({formatDateVN(dueDate)}):</label>
              <input
                type="date"
                required
                value={dueDate}
                onChange={event => {
                  setDueDate(event.target.value);
                  setIsDueDateManuallyEdited(true);
                }}
                style={{ width: '100%', padding: '8px', border: '1px solid #cbd5e1', borderRadius: '6px', fontWeight: 'bold' }}
              />
              <small style={{ display: 'block', marginTop: '4px', color: '#64748b' }}>Mặc định là 20 ngày sau ngày nhập HĐ CTY; có thể chỉnh sửa.</small>
            </div>

            <div>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: '600', marginBottom: '6px' }}>Ghi chú HĐ:</label>
              <input type="text" placeholder="Ghi chú chi tiết..." value={note} onChange={e => setNote(e.target.value)} style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #cbd5e1', boxSizing: 'border-box' }} />
            </div>

            <div>
              <ContractImageInput
                image={{
                  thumbnailUrl: contractImage,
                  highResolutionUrl: contractImageHdUrl,
                  thumbnailPath: contractImagePath,
                  highResolutionPath: contractImageHdPath,
                  rotation: contractImageRotation
                }}
                referenceImage={contractImageReference}
                itemCode={productCode}
                itemName={productName || contractImageReferenceProduct?.name || ''}
                isEditing={Boolean(editingId)}
                onImageCaptured={handleContractImageCaptured}
                onImageRemoved={handleContractImageRemoved}
                onSaveRotation={handleSaveContractImageRotation}
                onUploadingChange={setIsUploadingContractImage}
              />
            </div>
          </div>

          <section style={{ backgroundColor: '#fff', padding: '16px', borderRadius: '8px', border: '2px solid #2563eb' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px', marginBottom: '12px' }}>
              <strong style={{ color: '#1d4ed8', fontSize: '14px' }}>Nguyên Phụ Liệu Kèm Theo</strong>
              <button
                type="button"
                onClick={() => setParentContractMaterials(rows => [...rows, createAccompanyingMaterialRow()])}
                style={{ padding: '7px 12px', border: 'none', borderRadius: '5px', backgroundColor: '#2563eb', color: '#fff', fontWeight: 'bold', cursor: 'pointer' }}
              >
                + Thêm dòng
              </button>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'minmax(210px, 2fr) minmax(80px, .6fr) minmax(110px, .8fr) minmax(100px, .8fr) minmax(120px, 1fr) minmax(140px, 1fr) 42px', gap: '8px', marginBottom: '6px', color: '#475569', fontSize: '12px', fontWeight: 'bold' }}>
              <span>Nguyên vật liệu</span>
              <span>Đơn vị</span>
              <span>Định mức / sản phẩm</span>
              <span>Số lượng</span>
              <span>Đơn giá (VNĐ)</span>
              <span>Thành tiền (VNĐ)</span>
              <span />
            </div>
            {parentContractMaterials.map(row => {
              const rowQuantity = Number(row.quantity) || 0;
              const rowUnitPrice = Number(row.unitPrice) || 0;
              const materialSuggestions = parentMaterialSuggestions.filter(material =>
                matchesMaterialNameSearch(material, String(row.query || ''))
              ).slice(0, 12);
              return (
                <div key={row.id} style={{ display: 'grid', gridTemplateColumns: 'minmax(210px, 2fr) minmax(80px, .6fr) minmax(110px, .8fr) minmax(100px, .8fr) minmax(120px, 1fr) minmax(140px, 1fr) 42px', gap: '8px', alignItems: 'start', marginTop: '8px' }}>
                  <div style={{ position: 'relative' }}>
                    <input
                      type="search"
                      autoComplete="off"
                      placeholder="Gõ tên nguyên vật liệu..."
                      value={row.query}
                      onFocus={() => setParentContractMaterials(rows => rows.map(item =>
                        item.id === row.id ? { ...item, isDropdownOpen: true } : item
                      ))}
                      onBlur={() => setParentContractMaterials(rows => rows.map(item =>
                        item.id === row.id ? { ...item, isDropdownOpen: false } : item
                      ))}
                      onChange={event => setParentContractMaterials(rows => rows.map(item => item.id === row.id
                        ? {
                          ...item,
                          query: event.target.value,
                          materialName: event.target.value,
                          materialCode: event.target.value,
                          materialId: null,
                          isDropdownOpen: true
                        }
                        : item))}
                      style={{ width: '100%', padding: '9px', border: '1px solid #94a3b8', borderRadius: '5px', boxSizing: 'border-box' }}
                    />
                    {row.isDropdownOpen && materialSuggestions.length > 0 && (
                      <div role="listbox" style={{ position: 'absolute', top: '100%', left: 0, right: 0, zIndex: 30, maxHeight: '180px', overflowY: 'auto', backgroundColor: '#fff', border: '1px solid #94a3b8', borderRadius: '5px', boxShadow: '0 4px 12px rgba(15,23,42,.15)' }}>
                        {materialSuggestions.map(material => (
                          <button
                            key={`${material.id}-${material.code}-${material.name}`}
                            type="button"
                            role="option"
                            onMouseDown={event => event.preventDefault()}
                            onClick={() => setParentContractMaterials(rows => rows.map(item => item.id === row.id
                              ? {
                                ...item,
                                materialId: material.id > 0 ? material.id : 0,
                                materialCode: material.code,
                                materialName: material.name,
                                query: material.name,
                                unit: material.unit || item.unit,
                                unitPrice: String(getLatestMaterialUnitPrice(material, slips, expenses) || ''),
                                isDropdownOpen: false
                              }
                              : item))}
                            style={{ display: 'block', width: '100%', padding: '9px 10px', border: 0, borderBottom: '1px solid #e2e8f0', backgroundColor: '#fff', color: '#1e293b', textAlign: 'left', cursor: 'pointer' }}
                          >
                            {material.name}{material.unit ? ` · ${material.unit}` : ''}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                  <select
                    value={row.unit}
                    onChange={event => setParentContractMaterials(rows => rows.map(item =>
                      item.id === row.id ? { ...item, unit: event.target.value as MaterialUnit } : item
                    ))}
                    style={{ width: '100%', padding: '9px', border: '1px solid #94a3b8', borderRadius: '5px', backgroundColor: '#fff' }}
                  >
                    {[...new Set(['kg', 'lọn', 'bó', 'cái', ...materialItems.map((material: CategoryItem) => material?.unit).filter(Boolean), row.unit].filter(Boolean))].map(option => (
                      <option key={String(option)} value={String(option)}>{String(option)}</option>
                    ))}
                  </select>
                  <input
                    type="text"
                    inputMode="decimal"
                    aria-label="Định mức nguyên phụ liệu"
                    placeholder="VD: 0.7"
                    value={row.normPerUnit}
                    onChange={event => setParentContractMaterials(rows => rows.map(item =>
                      item.id === row.id
                        ? { ...item, normPerUnit: event.target.value, quantityManuallyEdited: false }
                        : item
                    ))}
                    style={{ width: '100%', padding: '9px', border: '1px solid #94a3b8', borderRadius: '5px', boxSizing: 'border-box' }}
                  />
                  <input
                    type="number"
                    min="0.01"
                    step="any"
                    aria-label="Số lượng nguyên phụ liệu"
                    value={row.quantity}
                    onChange={event => setParentContractMaterials(rows => rows.map(item =>
                      item.id === row.id
                        ? { ...item, quantity: event.target.value, quantityManuallyEdited: true }
                        : item
                    ))}
                    style={{ width: '100%', padding: '9px', border: '1px solid #94a3b8', borderRadius: '5px', boxSizing: 'border-box' }}
                  />
                  <input
                    type="text"
                    inputMode="decimal"
                    value={row.unitPrice ? formatCurrency(row.unitPrice) : ''}
                    onChange={event => setParentContractMaterials(rows => rows.map(item =>
                      item.id === row.id ? { ...item, unitPrice: event.target.value.replace(/\D/g, '') } : item
                    ))}
                    style={{ width: '100%', padding: '9px', border: '1px solid #94a3b8', borderRadius: '5px', boxSizing: 'border-box' }}
                  />
                  <input
                    type="text"
                    readOnly
                    value={formatCurrency(rowQuantity * rowUnitPrice)}
                    style={{ width: '100%', padding: '9px', border: '1px solid #d1fae5', borderRadius: '5px', backgroundColor: '#f0fdf4', boxSizing: 'border-box' }}
                  />
                  <button
                    type="button"
                    onClick={() => setParentContractMaterials(rows => rows.filter(item => item.id !== row.id))}
                    style={{ width: '42px', height: '38px', border: '1px solid #fca5a5', borderRadius: '5px', backgroundColor: '#fff1f2', color: '#b91c1c', cursor: 'pointer', fontWeight: 'bold' }}
                    title="Xóa dòng"
                  >
                    ×
                  </button>
                </div>
              );
            })}
            <div style={{ marginTop: '12px', padding: '10px', borderRadius: '6px', backgroundColor: '#eff6ff', color: '#334155', fontSize: '12px' }}>
              <strong style={{ color: '#1d4ed8' }}>Tổng định mức NPL theo tất cả mã hàng:</strong>
              {parentMaterialTotals.length > 0
                ? parentMaterialTotals.map(material => (
                  <div key={`${material.name}-${material.unit}`} style={{ marginTop: '4px' }}>
                    {material.name}: <strong>{material.quantity.toLocaleString('vi-VN')} {material.unit}</strong>
                    {' · '}Đơn giá {formatCurrency(material.amount / material.quantity)} đ/{material.unit}
                    {' · '}Thành tiền {formatCurrency(material.amount)} đ
                  </div>
                ))
                : <div style={{ marginTop: '4px', color: '#64748b' }}>Chưa có định mức NPL cho các mã hàng đã chọn.</div>}
            </div>
          </section>

          <button type="submit" disabled={isSubmitting || isUploadingContractImage} style={{ padding: '12px', backgroundColor: isSubmitting || isUploadingContractImage ? '#94a3b8' : '#2563eb', color: '#fff', fontWeight: 'bold', fontSize: '14px', borderRadius: '6px', border: 'none', cursor: isSubmitting || isUploadingContractImage ? 'wait' : 'pointer' }}>
            {isUploadingContractImage ? '⏳ Đang tải ảnh...' : isSubmitting ? '⏳ Đang lưu...' : '💾 Lưu HĐ CTY'}
          </button>
        </form>
      )}
{/* 📋 Danh Sách Hợp Đồng CTY Đã Tạo ({contractItems.filter((c: any) => c.contractType === 'PARENT').length})
        </h3>

        <div style={{ overflowX: 'auto' }}>
  <ExcelExportTable style={{ width: '100%', minWidth: '800px', borderCollapse: 'collapse', fontSize: '13px', textAlign: 'left' }}>
            <thead>
              <tr style={{ background: '#f1f5f9', borderBottom: '2px solid #cbd5e1' }}>
                <th style={{ padding: '10px' }}>Số HĐ CTY</th>
                <th style={{ padding: '10px' }}>Tên Công Ty</th>
                <th style={{ padding: '10px' }}>Mã & Tên Hàng</th>
                <th style={{ padding: '10px', textAlign: 'right' }}>Số Lượng (ĐVT theo Mã Hàng)</th>
                <th style={{ padding: '10px', textAlign: 'right' }}>Đơn Giá</th>
                <th style={{ padding: '10px', textAlign: 'right' }}>Thành Tiền</th>
                <th style={{ padding: '10px', textAlign: 'right' }}>Tiền Cọc</th>
                <th style={{ padding: '10px' }}>Hạn Đan</th>
                <th style={{ padding: '10px', textAlign: 'center' }}>Thao tác</th>
              </tr>
            </thead>
            <tbody>
              {(() => {
                const parentList = contractItems.filter((c: any) => c.contractType === 'PARENT');

                if (parentList.length === 0) {
                  return (
                    <tr>
                      <td colSpan={9} style={{ padding: '24px', textAlign: 'center', color: '#64748b', fontStyle: 'italic' }}>
                        Chưa có hợp đồng CTY nào được tạo!
                      </td>
                    </tr>
                  );
                }

                return parentList.map((item: any, idx: number) => (
                  <tr key={item.id || idx} style={{ borderBottom: '1px solid #f1f5f9' }}>
                    <td style={{ padding: '10px', fontWeight: 'bold', color: '#2563eb' }}>{item.contractNo}</td>
                    <td style={{ padding: '10px', fontWeight: '600' }}>{item.companyName}</td>
                    <td style={{ padding: '10px' }}>
                      <span style={{ fontWeight: 'bold', color: '#7c3aed' }}>[{item.productCode}]</span> {item.productName}
                    </td>
                    <td style={{ padding: '10px', textAlign: 'right', fontWeight: 'bold' }}>
                      {Number(item.quantity || 0).toLocaleString()} {getUnitFromProductCode(String(item.productCode || '')) || item.unit || 'Bộ'}
                    </td>
                    <td style={{ padding: '10px', textAlign: 'right' }}>{Number(item.unitPrice || 0).toLocaleString()} đ</td>
                    <td style={{ padding: '10px', textAlign: 'right', fontWeight: 'bold', color: '#16a34a' }}>
                      {Number(item.totalAmount || 0).toLocaleString()} đ
                    </td>
                    <td style={{ padding: '10px', textAlign: 'right', color: '#d97706' }}>
                      {Number(item.requiredDeposit || 0).toLocaleString()} đ
                    </td>
                    <td style={{ padding: '10px' }}>{formatDateVN(item.dueDate)}</td>
                    <td style={{ padding: '10px', textAlign: 'center' }}>
                      <button
                        type="button"
                        onClick={() => {
                          if (typeof setEditingId === 'function') setEditingId(item.id);
                          // Điền lại dữ liệu vào form khi bấm sửa
                          if (typeof setCompanyName === 'function') setCompanyName(item.companyName || '');
                          if (typeof setParentContractNo === 'function') setParentContractNo(item.contractNo || '');
                          if (typeof setProductCode === 'function') setProductCode(item.productCode || '');
                          if (typeof setUnit === 'function') setUnit(getUnitFromProductCode(String(item.productCode || '')) || item.unit || 'Bộ');
                          if (typeof setProductName === 'function') setProductName(item.productName || '');
                          if (typeof setQuantity === 'function') setQuantity(item.quantity || '');
                          if (typeof setUnitPrice === 'function') setUnitPrice(item.unitPrice || '');
                          if (typeof setCompanyVatRatePercent === 'function') setCompanyVatRatePercent(String(Number(item.vatRatePercent) || 0));
                          if (typeof setDueDate === 'function') setDueDate(item.dueDate || '');
                        }}
                        style={{ padding: '4px 8px', background: '#f59e0b', color: '#fff', border: 'none', borderRadius: '4px', cursor: 'pointer', marginRight: '4px', fontSize: '12px' }}
                      >
                        Sửa
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          if (window.confirm('Bạn có chắc chắn muốn xóa hợp đồng này?')) {
                            if (typeof deleteContract === 'function') deleteContract(item.id);
                          }
                        }}
                        style={{ padding: '4px 8px', background: '#ef4444', color: '#fff', border: 'none', borderRadius: '4px', cursor: 'pointer', fontSize: '12px' }}
                      >
                        Xóa
                      </button>
                    </td>
                  </tr>
                ));
              })()}
            </tbody>
          </ExcelExportTable>
        </div>
      </div>
      {/* FORM 2: HĐ TỔ ĐAN */}
      {activeTab === 'SUB' && hasPermission('manage_contracts') && (
        <ErrorBoundary fallbackTitle="Lỗi hiển thị Form HĐ Tổ Đan" onReset={resetForm}>
        <form {...formDraftProps} translate="no" onSubmit={async (e) => {
          e.preventDefault();
          if (submissionLock.current) return;
          submissionLock.current = true;
          setIsSubmitting(true);
          try {
          if (subContractNoDuplicate) {
            alert(`Số HĐ ${subContractNo} đã tồn tại trong HĐ TỔ ĐAN. Vui lòng nhập số khác.`);
            return;
          }
          if (!productCode) { alert('Vui lòng nhập hoặc chọn Mã Hàng!'); return; }
          if (selectedSubContractCodeIsExhausted) {
            alert(`⛔ Mã hàng ${productCode} đã hết số lượng giao khoán. Không thể tạo hợp đồng mới với mã này.`);
            return;
          }
          if (!selectedParentNo) { alert('Mã hàng này chưa được gắn với HĐ Cty nào. Vui lòng tạo HĐ Cty trước!'); return; }
          if (exceedsCompanyFrameCapacity) {
            alert(
              `⛔ Mã hàng ${productCode} chỉ còn khả năng giao tối đa ` +
              `${subContractFrameCapacity.available.toLocaleString('vi-VN')}. ` +
              (enteredQuantityExcess > 0
                ? `Đang nhập ${targetContractQtyNum.toLocaleString('vi-VN')}, vượt ${enteredQuantityExcess.toLocaleString('vi-VN')}. `
                : `Số lượng đã nhận/đợt đang nhập là ${totalActualExported.toLocaleString('vi-VN')}, vượt ${receivedQuantityExcess.toLocaleString('vi-VN')}. `) +
              `Khung Công ty đã nhận ${subContractFrameCapacity.received.toLocaleString('vi-VN')}; ` +
              `đã giao cho HĐ khác ${subContractFrameCapacity.assignedToOtherContracts.toLocaleString('vi-VN')}.`
            );
            return;
          }
          if (isSubDueDateInvalid) return;
          if (isSizeUnitPriceOverBundlePrice) {
            alert('Tổng đơn giá chi tiết lẻ không được cao hơn đơn giá nguyên bộ tổ đan');
            return;
          }

          if (isSubPhoneInvalid || isSubZaloInvalid) {
            alert('⚠️ Số điện thoại và Zalo phải có đúng 10 chữ số, bắt đầu bằng đầu số di động hợp lệ tại Việt Nam!');
            return;
          }

          const cleanPhone = phone;
          const cleanZalo = zalo;

          const subLineDrafts = [
            { recordId: undefined, productCode, productName, quantity: targetContractQtyNum, unitPrice: Number(unitPrice) || 0, primary: true },
            ...subAdditionalLines.map(line => ({
              ...line,
              quantity: Number(line.quantity) || 0,
              unitPrice: Number(line.unitPrice) || 0,
              primary: false
            }))
          ];
          if (subLineDrafts.some(line => !line.productCode.trim() || line.quantity <= 0 || line.unitPrice < 0)) {
            alert('Vui lòng chọn mã hàng và nhập số lượng lớn hơn 0, đơn giá không âm cho từng dòng.');
            return;
          }
          const subLineCodes = subLineDrafts.map(line => line.productCode.trim().toLowerCase());
          if (new Set(subLineCodes).size !== subLineCodes.length) {
            alert('Mỗi mã hàng chỉ được xuất hiện một lần trong cùng hợp đồng.');
            return;
          }
          for (const line of subLineDrafts.slice(1)) {
            const parent = parentContractsList.find((contract: any) =>
              String(contract.contractNo || '').trim() === selectedParentNo &&
              String(contract.productCode || '').trim().toLowerCase() === line.productCode.trim().toLowerCase()
            );
            if (!parent) {
              alert(`Mã hàng ${line.productCode} chưa có HĐ Cty tương ứng.`);
              return;
            }
            const capacity = getSubcontractFrameCapacity(
              String(parent.contractNo || ''),
              line.productCode,
              line.recordId || editingId
            );
            if (line.quantity > capacity.available + Number.EPSILON) {
              alert(`Mã hàng ${line.productCode} chỉ còn khả năng giao tối đa ${capacity.available.toLocaleString('vi-VN')}.`);
              return;
            }
          }
          if (depositNum > subGroupTotalAmount) { alert('⚠️ Tiền cọc cao hơn tổng thành tiền!'); return; }

          if (isExceeded) {
            alert(`⛔ CHẶN LƯU VƯỢT SỐ LƯỢNG HỢP ĐỒNG ĐAN!\n\n- Tổng SL HĐ: ${targetContractQtyNum}\n- Đã nhận trước đó: ${savedExportedTotal}\n- Đang nhập hôm nay: ${inputNewQtyNum}\n- Vượt quá hạn mức hợp đồng!`);
            return;
          }

          const materialRowsWithInput = safeSubContractMaterials.filter(row => row &&
            (String(row.query ?? '').trim() ||
              String(row.quantity ?? '').trim() ||
              (row.materialId !== null && row.materialId !== undefined))
          );
          if (materialRowsWithInput.some(row =>
            row.materialId === null ||
            !Number.isFinite(Number(row.quantity)) || Number(row.quantity) <= 0 ||
            !Number.isFinite(parseDecimalInput(row.unitPrice)) || parseDecimalInput(row.unitPrice) < 0
          )) {
            alert('Vui lòng chọn nguyên phụ liệu, nhập số lượng lớn hơn 0 và đơn giá hợp lệ cho từng dòng!');
            return;
          }
          const savedSubContractMaterials: AccompanyingMaterial[] = materialRowsWithInput.flatMap(row => {
            if (row.materialId === null) return [];
            const material = (Array.isArray(materials) ? materials : []).find((item: CategoryItem) => item?.id === row.materialId);
            return [{
              materialId: row.materialId,
              materialCode: material?.code || row.materialCode,
              materialName: material?.name || row.materialName,
              quantity: Number(row.quantity),
              normPerUnit: parseDecimalInput(row.normPerUnit),
              unitPrice: parseDecimalInput(row.unitPrice),
              amount: Number(row.quantity) * parseDecimalInput(row.unitPrice),
              unit: row.unit
            }];
          });

          const updatedLogs = Array.isArray(exportLogs) ? [...exportLogs] : [];
          if (inputNewQtyNum > 0) {
            updatedLogs.push({
              id: createUniqueId('deposit-'),
              exportDate: newDate || minDateString,
              actualQty: inputNewQtyNum,
              note: newNote || `Nhận ngày ${formatDateVN(newDate)}`
            });
          }
          
          const existingSubContract = currentSubContract;
          const contractGroupId = String(existingSubContract?.contractGroupId || existingSubContract?.id || createUniqueId('CTR-S-GROUP-'));
          const previousGroupItems = contractItems.filter((contract: any) =>
            String(contract.contractGroupId || contract.id) === contractGroupId
          );
          const existingDepositLogs: DepositLog[] = Array.isArray(existingSubContract?.depositLogs)
            ? existingSubContract.depositLogs
            : [];
          const existingLaterDeposits = existingDepositLogs.reduce((sum, log) => sum + (Number(log.amount) || 0), 0);
          const preservedReceivedTotal = Math.max(
            totalActualExported,
            Number(existingSubContract?.totalActualExported) || 0,
            updatedLogs.reduce((sum, log) => sum + (Number(log.actualQty) || 0), 0)
          );
          const payload = {
            id: editingId || createUniqueId('CTR-S-'),
            contractGroupId,
            contractType: 'SUB',
            parentContractNo: selectedParentNo,
            companyName: 'Nội bộ Tổ Đan',
            productCode,
            productName: `${productName} (${summaryText})`,
            craftGroupLeader,
            houseNumber,
            ward,
            province,
            fullAddress: [houseNumber, ward, province].filter(Boolean).join(', '),
            phone: cleanPhone,
            zalo: cleanZalo,
            requiredDeposit: subGroupTotalAmount > 0
              ? depositNum * calculatedTotalAmount / subGroupTotalAmount
              : depositNum,
            depositMethod,
            itemTypeOption: !isSetItem ? 'CAI' : itemTypeOption,
            sizeQuantities: !isSetItem ? {} : sizeQuantities,
            sizePrices: !isSetItem ? {} : sizePrices,
            boQuantity: !isSetItem ? '' : boQuantity,
            contractNo: subContractNo || autoGenerateSubNo(),
            contractDate: contractDateSub || undefined,
            quantity: targetContractQtyNum,
            totalActualExported: preservedReceivedTotal,
            exportLogs: updatedLogs,
            initialRequiredDeposit: Math.max(0,
              (subGroupTotalAmount > 0 ? depositNum * calculatedTotalAmount / subGroupTotalAmount : depositNum) -
                existingLaterDeposits
            ),
            depositLogs: existingDepositLogs,
            summaryText,
            unitPrice: Number(unitPrice) || 0,
            unit: isSetItem ? 'Bộ' : 'Cái',
            totalAmount: calculatedTotalAmount,
            dueDate: autoKnittingDueDate || dueDate,
            contractImage,
            accompanyingMaterials: savedSubContractMaterials,
            accompanyingMaterialsIssuedDate: existingSubContract?.accompanyingMaterialsIssuedDate ||
              (editingId ? undefined : minDateString)
          };
          const savedGroup: any[] = [payload];
          for (const line of subLineDrafts.slice(1)) {
            const parent = parentContractsList.find((contract: any) =>
              String(contract.contractNo || '').trim() === selectedParentNo &&
              String(contract.productCode || '').trim().toLowerCase() === line.productCode.trim().toLowerCase()
            );
            const existingLine = previousGroupItems.find((contract: any) =>
              String(contract.productCode || '').trim().toLowerCase() === line.productCode.trim().toLowerCase()
            );
            const lineTotal = line.quantity * line.unitPrice;
            const lineDeposit = subGroupTotalAmount > 0 ? depositNum * lineTotal / subGroupTotalAmount : 0;
            const laterDeposits = existingLine && Array.isArray(existingLine.depositLogs) ? existingLine.depositLogs : [];
            const laterDepositTotal = laterDeposits.reduce((sum: number, log: DepositLog) => sum + (Number(log.amount) || 0), 0);
            const lineExportLogs = existingLine?.exportLogs || [];
            const lineReceived = Math.max(
              Number(existingLine?.totalActualExported) || 0,
              lineExportLogs.reduce((sum, log) => sum + (Number(log.actualQty) || 0), 0)
            );
            if (lineReceived > line.quantity + Number.EPSILON) {
              alert(
                `Số lượng HĐ tổ đan của mã hàng ${line.productCode} không được thấp hơn số lượng đã nhận ` +
                `(${lineReceived.toLocaleString('vi-VN')}).`
              );
              return;
            }
            const lineProduct = productItems.find((item: CategoryItem) =>
              String(item.code || item.id).trim().toLowerCase() === line.productCode.trim().toLowerCase()
            );
            const lineMaterials = (Array.isArray(lineProduct?.materialNorms) ? lineProduct.materialNorms : [])
              .map((norm: any) => {
                const material = materialItems.find((item: CategoryItem) =>
                  item.id === norm.materialId || item.code === norm.materialCode || item.name === norm.materialName
                );
                const materialQuantity = line.quantity * (parseDecimalInput(norm.normPerUnit) || 0);
                const materialPrice = material ? getLatestMaterialUnitPrice(material, slips, expenses) : 0;
                return {
                  materialId: material?.id ?? norm.materialId ?? 0,
                  materialCode: material?.code || norm.materialCode || '',
                  materialName: material?.name || norm.materialName || '',
                  quantity: materialQuantity,
                  normPerUnit: parseDecimalInput(norm.normPerUnit),
                  unitPrice: materialPrice,
                  amount: materialQuantity * materialPrice,
                  unit: norm.unit || material?.unit || 'kg'
                };
              });
            savedGroup.push({
              ...(existingLine || {}),
              id: line.recordId || existingLine?.id || createUniqueId('CTR-S-'),
              contractGroupId,
              contractType: 'SUB',
              parentContractNo: String(parent?.contractNo || ''),
              companyName: 'Nội bộ Tổ Đan',
              productCode: line.productCode,
              productName: line.productName,
              craftGroupLeader,
              houseNumber,
              ward,
              province,
              fullAddress: [houseNumber, ward, province].filter(Boolean).join(', '),
              phone: cleanPhone,
              zalo: cleanZalo,
              requiredDeposit: lineDeposit,
              depositMethod,
              itemTypeOption: 'BO',
              sizeQuantities: {},
              sizePrices: {},
              boQuantity: '',
              contractNo: payload.contractNo,
              contractDate: contractDateSub || undefined,
              quantity: line.quantity,
              totalActualExported: lineReceived,
              exportLogs: lineExportLogs,
              initialRequiredDeposit: Math.max(0, lineDeposit - laterDepositTotal),
              depositLogs: laterDeposits,
              summaryText: `${line.quantity} ${getUnitFromProductCode(line.productCode) || 'Bộ'}`,
              unitPrice: line.unitPrice,
              unit: getUnitFromProductCode(line.productCode) || 'Bộ',
              totalAmount: lineTotal,
              dueDate: autoKnittingDueDate || dueDate,
              contractImage,
              accompanyingMaterials: lineMaterials,
              accompanyingMaterialsIssuedDate: existingLine?.accompanyingMaterialsIssuedDate || minDateString
            });
          }
          const keptIds = new Set(savedGroup.map(item => String(item.id)));
          await saveContractGroup(
            savedGroup,
            previousGroupItems.filter((item: any) => !keptIds.has(String(item.id))).map((item: any) => item.id)
          );
          alert(`🧺 Lưu Hợp Đồng Tổ Đan thành công!`);
          resetForm();
          } catch (saveError) {
            console.error('Không thể lưu hồ sơ hợp đồng tổ đan:', saveError);
            const message = saveError instanceof Error ? saveError.message : 'Lỗi không xác định.';
            window.alert(`Không thể lưu hồ sơ hợp đồng tổ đan: ${message}`);
          } finally {
            submissionLock.current = false;
            setIsSubmitting(false);
          }
        }} style={{ display: 'flex', flexDirection: 'column', gap: '16px', backgroundColor: '#faf5ff', padding: '20px', borderRadius: '8px', border: '1px solid #e9d5ff', marginBottom: '24px' }}>
          
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
            <h3 style={{ fontSize: '18px', fontWeight: 'bold', color: '#6d28d9', margin: 0, textTransform: 'uppercase' }}>
              👜 HĐ TỔ ĐAN
            </h3>
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
              <button type="button" onClick={resetForm} style={{ padding: '6px 14px', backgroundColor: '#10b981', color: '#fff', fontWeight: 'bold', borderRadius: '6px', border: 'none', cursor: 'pointer', fontSize: '13px' }}>➕ Làm Mới</button>
            </div>
          </div>

          <ExcelImportPanel
            fields={[
              { key: 'craftGroupLeader', label: 'Tên Tổ Đan', aliases: ['Tổ đan', 'Hộ đan', 'Người nhận khoán'], required: true },
              { key: 'productCode', label: 'Mã hàng', aliases: ['Mã sản phẩm', 'Product code'], required: true },
              { key: 'quantity', label: 'Số lượng hợp đồng', aliases: ['SL', 'Số lượng', 'Số bộ'], type: 'number', required: true, min: 0.000001 },
              { key: 'unitPrice', label: 'Đơn giá', aliases: ['Giá khoán'], type: 'number', required: true, min: 0 },
              { key: 'dueDate', label: 'Hạn đan', aliases: ['Ngày giao', 'Hạn giao hàng', 'Ngày hạn'], type: 'date', required: true }
            ]}
            onApply={values => {
              setCraftGroupLeader(values.craftGroupLeader);
              handleSubProductCodeSelect(values.productCode);
              setContractQty(values.quantity);
              setIsContractQtyManuallyEdited(true);
              setUnitPrice(values.unitPrice);
              setDueDate(values.dueDate);
            }}
          />

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '16px' }}>
            <div>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: 'bold', marginBottom: '6px', color: '#7c3aed' }}>1. Mã Hàng (Có sổ xuống):</label>
              <div style={{ position: 'relative' }}>
                <input
                  type="text"
                  required
                  autoComplete="off"
                  aria-label="Mã hàng"
                  placeholder="Gõ hoặc chọn mã hàng..."
                  value={productCode}
                  aria-expanded={isProductCodeDropdownOpen}
                  onFocus={() => {
                    setProductCodeDropdownQuery(productCode);
                    setIsProductCodeDropdownOpen(true);
                  }}
                  onBlur={() => window.setTimeout(() => setIsProductCodeDropdownOpen(false), 300)}
                  onChange={e => {
                    setProductCodeDropdownQuery(e.target.value);
                    handleSubProductCodeSelect(e.target.value);
                    setIsProductCodeDropdownOpen(true);
                  }}
                  style={{ width: '100%', padding: '9px 12px', borderRadius: '6px', border: '2px solid #7c3aed', fontSize: '14px', fontWeight: 'bold', backgroundColor: '#fff', boxSizing: 'border-box' }}
                />
                {isProductCodeDropdownOpen && (!isDataLoaded || filteredProductCodeOptions.length > 0) && (
                  <div data-voice-suggestions="product-code" role="listbox" aria-label="Gợi ý mã hàng" style={{ position: 'absolute', top: '100%', left: 0, right: 0, zIndex: 50, maxHeight: '200px', overflowY: 'auto', backgroundColor: '#fff', border: '1px solid #94a3b8', borderRadius: '6px', boxShadow: '0 4px 12px rgba(15, 23, 42, 0.12)' }}>
                    {!isDataLoaded ? <div style={{ padding: '9px 12px', color: '#64748b', fontSize: '12px' }}>Đang tải mã hàng...</div> : filteredProductCodeOptions.map(code => (
                      <button
                        key={code}
                        type="button"
                        role="option"
                        data-product-code={code}
                        data-product-name={productNameByCode.get(normalizeProductSearch(code)) || ''}
                        aria-selected={code.toLowerCase() === productCode.trim().toLowerCase()}
                        onMouseDown={e => e.preventDefault()}
                        onClick={() => selectProductCodeOption(code)}
                        style={{ display: 'block', width: '100%', padding: '9px 12px', border: 0, borderBottom: '1px solid #e2e8f0', backgroundColor: '#fff', color: '#1e293b', textAlign: 'left', cursor: 'pointer', fontWeight: '600' }}
                      >
                        {getProductCodeOptionLabel(code)}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
            <div>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: 'bold', marginBottom: '6px', color: '#1e40af' }}>2. HĐ Công ty liên quan:</label>
              <select
                value={selectedParentNo}
                onChange={event => handleSubParentContractChange(event.target.value)}
                disabled={!productCode}
                style={{ width: '100%', padding: '9px 12px', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '14px', backgroundColor: selectedParentNo ? '#eff6ff' : '#fef2f2', fontWeight: 'bold', color: selectedParentNo ? '#1e40af' : '#dc2626', boxSizing: 'border-box' }}
              >
                <option value="">Chọn HĐ Công ty</option>
                {subContractParentOptions.map(parent => (
                  <option key={String(parent.id)} value={parent.contractNo}>
                    {parent.contractNo} · {parent.companyName || parent.company || 'Công ty'}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: '600', marginBottom: '6px' }}>Tên Hàng (Tự nhảy):</label>
              <input type="text" placeholder="Tên sản phẩm..." value={productName} onChange={e => setProductName(e.target.value)} style={{ width: '100%', padding: '9px 12px', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '14px', boxSizing: 'border-box' }} />
              {productNameSuggestion && (
                <p role="status" style={{ margin: '5px 0 0', color: '#92400e', fontSize: '12px' }}>
                  Tên chưa khớp tên hàng chuẩn: <strong>{productNameSuggestion.name}</strong>
                  {productNameSuggestion.code ? ` · Mã hàng: ${productNameSuggestion.code}` : ''}. Vui lòng kiểm tra tên và dấu tiếng Việt.
                </p>
              )}
            </div>
          </div>

          <section style={{ padding: '12px', border: '1px solid #d8b4fe', borderRadius: '8px', backgroundColor: '#fff' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
              <strong style={{ color: '#6d28d9', fontSize: '13px' }}>Danh sách mã hàng trong hợp đồng</strong>
              <button type="button" onClick={() => setSubAdditionalLines(lines => [...lines, createAdditionalProductLine()])}
                style={{ padding: '7px 10px', border: 0, borderRadius: '5px', backgroundColor: '#7c3aed', color: '#fff', fontWeight: 700, cursor: 'pointer' }}>
                + Thêm mã hàng
              </button>
            </div>
            {subAdditionalLines.length > 0 && (
              <div style={{ display: 'grid', gap: '8px', marginTop: '10px' }}>
                {subAdditionalLines.map((line, index) => (
                  <div key={line.id} style={{ display: 'grid', gridTemplateColumns: 'minmax(180px, 2fr) repeat(2, minmax(100px, 1fr)) minmax(130px, 1fr) 40px', gap: '8px', alignItems: 'center' }}>
                    <label style={{ fontSize: '11px', fontWeight: 700 }}>
                      Mã hàng {index + 2}
                      <select required value={line.productCode} onChange={event => {
                        const code = event.target.value;
                        const product = productItems.find((item: CategoryItem) =>
                          String(item.code || item.id).trim().toLowerCase() === code.trim().toLowerCase()
                        );
                        const parent = parentContractsList.find((contract: any) =>
                          String(contract.productCode || '').trim().toLowerCase() === code.trim().toLowerCase()
                        );
                        setSubAdditionalLines(lines => lines.map(item => item.id === line.id
                          ? {
                            ...item,
                            productCode: code,
                            productName: getProductDisplayName(product) || String(parent?.productName || ''),
                            unitPrice: Number(parent?.unitPrice) > 0
                              ? String(Math.round(Number(parent?.unitPrice) * 0.8))
                              : ''
                          }
                          : item));
                      }} style={{ ...contractLineInputStyle, marginTop: '4px' }}>
                        <option value="">-- Chọn mã hàng --</option>
                        {productItems.map((item: CategoryItem) => {
                          const code = String(item.code || item.id);
                          return <option key={`${item.id}-${code}`} value={code}>{code} · {getProductDisplayName(item) || item.name}</option>;
                        })}
                      </select>
                      {line.productName && <small style={{ display: 'block', marginTop: '3px', color: '#64748b' }}>{line.productName}</small>}
                      {line.productCode && !parentContractsList.some((contract: any) =>
                        String(contract.productCode || '').trim().toLowerCase() === line.productCode.trim().toLowerCase()
                      ) && <small style={{ color: '#b91c1c' }}>Chưa có HĐ Cty cho mã hàng này</small>}
                    </label>
                    <label style={{ fontSize: '11px', fontWeight: 700 }}>
                      Số lượng
                      <input required type="number" min="0" step="any" value={line.quantity}
                        onChange={event => setSubAdditionalLines(lines => lines.map(item =>
                          item.id === line.id ? { ...item, quantity: event.target.value } : item
                        ))} style={{ ...contractLineInputStyle, marginTop: '4px' }} />
                    </label>
                    <label style={{ fontSize: '11px', fontWeight: 700 }}>
                      Đơn giá (VNĐ)
                      <input required inputMode="numeric" value={line.unitPrice ? formatCurrency(line.unitPrice) : ''}
                        onChange={event => setSubAdditionalLines(lines => lines.map(item =>
                          item.id === line.id ? { ...item, unitPrice: event.target.value.replace(/\D/g, '') } : item
                        ))} style={{ ...contractLineInputStyle, marginTop: '4px' }} />
                    </label>
                    <div style={{ fontSize: '12px', fontWeight: 700, color: '#15803d', textAlign: 'right' }}>
                      Thành tiền dòng<br />{formatCurrency((Number(line.quantity) || 0) * (Number(line.unitPrice) || 0))} đ
                    </div>
                    <button type="button" aria-label={`Xóa mã hàng ${index + 2}`} onClick={() =>
                      setSubAdditionalLines(lines => lines.filter(item => item.id !== line.id))
                    } style={{ border: 0, borderRadius: '5px', padding: '8px', background: '#fee2e2', color: '#b91c1c', cursor: 'pointer' }}>×</button>
                  </div>
                ))}
              </div>
            )}
          </section>

          {isSetItem && maxAllowedSizes > 1 && (
            <div style={{ backgroundColor: '#ffffff', padding: '14px', borderRadius: '8px', border: '2px solid #7c3aed' }}>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: 'bold', color: '#6b21a8', marginBottom: '8px' }}>
                ⚙️ PHÂN LOẠI LỌC THEO CHỈ TIÊU (Mã hàng là BỘ gồm {maxAllowedSizes} Cái/Size):
              </label>
              
              <div style={{ display: 'flex', gap: '20px', marginBottom: '12px', flexWrap: 'wrap' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer', fontWeight: 'bold', color: '#1e293b' }}>
                  <input type="radio" name="itemTypeOpt" checked={itemTypeOption === 'BO'} onChange={() => setItemTypeOption('BO')} /> 📦 Chỉ Tính Theo BỘ
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer', fontWeight: 'bold', color: '#1e293b' }}>
                  <input type="radio" name="itemTypeOpt" checked={itemTypeOption === 'CAI'} onChange={() => setItemTypeOption('CAI')} /> 🧩 Tách Theo CÁI (Từng Size)
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer', fontWeight: 'bold', color: '#1e293b' }}>
                  <input type="radio" name="itemTypeOpt" checked={itemTypeOption === 'CA_HAI'} onChange={() => setItemTypeOption('CA_HAI')} /> 🔄 Cả BỘ & CÁI
                </label>
              </div>

              {(itemTypeOption === 'CAI' || itemTypeOption === 'CA_HAI') && (
                <div style={{ marginTop: '10px', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '12px', backgroundColor: '#faf5ff', padding: '12px', borderRadius: '6px', border: '1px dashed #d8b4fe' }}>
                  {itemTypeOption === 'CA_HAI' && (
                    <div style={{ gridColumn: '1 / -1', marginBottom: '6px' }}>
                      <label style={{ display: 'block', fontSize: '12px', fontWeight: 'bold', color: '#6b21a8' }}>Số Lượng Bộ Gốc:</label>
                      <input type="number" inputMode="numeric" pattern="[0-9]*" placeholder="Số lượng bộ..." value={boQuantity} onChange={e => setBoQuantity(e.target.value)} style={{ width: '100%', padding: '6px', borderRadius: '4px', border: '1px solid #cbd5e1' }} />
                    </div>
                  )}

                  {Array.from({ length: maxAllowedSizes }).map((_, idx) => {
                    const sName = `Cái ${idx + 1}`;
                    return (
                      <div key={sName} style={{ backgroundColor: '#fff', padding: '8px', borderRadius: '6px', border: '1px solid #e9d5ff' }}>
                        <span style={{ fontSize: '12px', fontWeight: 'bold', color: '#7c3aed', display: 'block', marginBottom: '4px' }}>{sName}:</span>
                        <div style={{ display: 'flex', gap: '4px' }}>
                          <input
                            type="number"
                            inputMode="numeric"
                            pattern="[0-9]*"
                            placeholder="SL cái..."
                            value={safeSizeQuantities[sName] || ''}
                            onChange={e => setSizeQuantities({ ...sizeQuantities, [sName]: e.target.value })}
                            style={{ width: '50%', padding: '6px', borderRadius: '4px', border: '1px solid #cbd5e1', fontSize: '12px' }}
                          />
                          <input
                            type="text"
                            inputMode="decimal"
                            pattern="[0-9.,]*"
                            placeholder="Đơn giá cái..."
                            value={safeSizePrices[sName] ? formatCurrency(safeSizePrices[sName]) : ''}
                            onChange={e => handleSizePriceChange(sName, e.target.value)}
                            style={{ width: '50%', padding: '6px', borderRadius: '4px', border: '1px solid #cbd5e1', fontSize: '12px' }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
          {isSizeUnitPriceOverBundlePrice && (
            <div role="alert" style={{ color: '#b91c1c', fontSize: '12px', fontWeight: 700 }}>
              Tổng đơn giá chi tiết lẻ không được cao hơn đơn giá nguyên bộ tổ đan.
            </div>
          )}

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '16px' }}>
            <div>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: '600', marginBottom: '6px' }}>Số HĐ Tổ Đan:</label>
              <input
                type="text"
                required
                value={subContractNo}
                onChange={event => {
                  setSubContractNo(event.target.value);
                  setIsSubContractNoManuallyEdited(true);
                }}
                style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #cbd5e1', fontWeight: 'bold', color: '#6d28d9', boxSizing: 'border-box' }}
              />
              {subContractNoDuplicate && (
                <div role="alert" style={{ marginTop: '5px', color: '#b91c1c', fontSize: '12px', fontWeight: 700 }}>
                  Số HĐ này đã được dùng cho một HĐ Tổ Đan khác.
                </div>
              )}
            </div>
            <div>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: '600', marginBottom: '6px' }}>Ngày Nhập HĐ Tổ Đan:</label>
              <input
                type="date"
                value={contractDateSub}
                onChange={event => {
                  const nextDate = event.target.value;
                  setContractDateSub(nextDate);
                  if (!isSubContractNoManuallyEdited) {
                    setSubContractNo(autoGenerateSubNo(nextDate));
                  }
                }}
                style={{ width: '100%', padding: '8px', border: '1px solid #cbd5e1', borderRadius: '6px', fontWeight: 'bold', boxSizing: 'border-box' }}
              />
            </div>
            <div>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: '600', marginBottom: '6px' }}>Tên Tổ Đan:</label>
              <input type="text" required placeholder="VD: TRANG" value={craftGroupLeader} onChange={e => setCraftGroupLeader(e.target.value)} style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #cbd5e1', fontWeight: 'bold', color: '#7c3aed' }} />
            </div>
            <div>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: '600', marginBottom: '6px' }}>Địa chỉ:</label>
              <div style={{ display: 'flex', gap: '4px' }}>
                <input type="text" placeholder="Số nhà" value={houseNumber} onChange={e => setHouseNumber(e.target.value)} style={{ width: '35%', padding: '8px 4px', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '12px' }} />
                <input type="text" placeholder="Xã" value={ward} onChange={e => setWard(e.target.value)} style={{ width: '30%', padding: '8px 4px', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '12px' }} />
                <input type="text" placeholder="Tỉnh" value={province} onChange={e => setProvince(e.target.value)} style={{ width: '35%', padding: '8px 4px', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '12px' }} />
              </div>
            </div>
            <div>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: '600', marginBottom: '6px' }}>SĐT / Zalo (Đúng 10 số):</label>
              <div style={{ display: 'flex', gap: '4px' }}>
                <input type="tel" inputMode="numeric" placeholder="SĐT 10 số" value={phone} onChange={e => setPhone(filterPhoneDigits(e.target.value))} aria-invalid={isSubPhoneInvalid} style={{ width: '50%', padding: '8px', border: `1px solid ${isSubPhoneInvalid ? '#dc2626' : '#cbd5e1'}`, borderRadius: '6px', fontSize: '12px' }} />
                <input type="tel" inputMode="numeric" placeholder="Zalo 10 số" value={zalo} onChange={e => setZalo(filterPhoneDigits(e.target.value))} aria-invalid={isSubZaloInvalid} style={{ width: '50%', padding: '8px', border: `1px solid ${isSubZaloInvalid ? '#dc2626' : '#cbd5e1'}`, borderRadius: '6px', fontSize: '12px' }} />
              </div>
              {(isSubPhoneInvalid || isSubZaloInvalid) && (
                <div role="alert" style={{ marginTop: '6px', color: '#dc2626', fontSize: '12px', fontWeight: 700 }}>
                  {isSubPhoneInvalid && 'Số điện thoại phải có đúng 10 chữ số hợp lệ.'}
                  {isSubPhoneInvalid && isSubZaloInvalid && ' '}
                  {isSubZaloInvalid && 'Số Zalo phải có đúng 10 chữ số hợp lệ.'}
                </div>
              )}
            </div>
            <div>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: '600', marginBottom: '6px' }}>
                Hạn Đan Tổ Đan{autoKnittingDueDate
                  ? ' (ngày nhận khung đầu tiên + 19 ngày)'
                  : parentDueDate ? ` (Hạn HĐ Cty: ${formatDateVN(parentDueDate)})` : ''}:
              </label>
              <input
                type="date"
                required
                value={dueDate}
                readOnly={Boolean(autoKnittingDueDate)}
                onChange={e => setDueDate(e.target.value)}
                style={{ width: '100%', padding: '8px', border: `1px solid ${isSubDueDateInvalid ? '#dc2626' : '#cbd5e1'}`, borderRadius: '6px', fontWeight: 'bold', boxSizing: 'border-box' }}
              />
              {isSubDueDateInvalid && (
                <div role="alert" style={{ color: '#dc2626', fontSize: '12px', fontWeight: '600', marginTop: '6px' }}>
                  Hạn đan Tổ Đan phải sớm hơn Hạn đan HĐ Cty để kịp tiến độ giao hàng!
                </div>
              )}
            </div>
            <div>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: '600', marginBottom: '6px' }}>Tiền Cọc (VNĐ):</label>
              <input
                type="text"
                inputMode="decimal"
                pattern="[0-9.,]*"
                placeholder="VD: 500,000"
                value={depositNum > 0 ? depositNum.toLocaleString('vi-VN') : requiredDeposit}
                onChange={handleDepositChange}
                style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '14px', fontWeight: 'bold', color: '#dc2626', backgroundColor: '#fff', boxSizing: 'border-box' }}
              />
              <div style={{ display: 'flex', gap: '10px', marginTop: '6px', fontSize: '12px' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: '4px', cursor: 'pointer' }}>
                  <input type="radio" name="depositMethodSub" checked={depositMethod === 'TIEN_MAT'} onChange={() => setDepositMethod('TIEN_MAT')} /> Tiền mặt
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: '4px', cursor: 'pointer' }}>
                  <input type="radio" name="depositMethodSub" checked={depositMethod === 'CHUYEN_KHOAN'} onChange={() => setDepositMethod('CHUYEN_KHOAN')} /> Chuyển khoản
                </label>
              </div>
            </div>
          </div>

          <div style={{ backgroundColor: '#fffbe3', padding: '14px', borderRadius: '8px', border: '1px solid #fde68a' }}>
            <label style={{ display: 'block', fontSize: '13px', fontWeight: 'bold', color: '#b45309', marginBottom: '6px' }}>
              🎯 TỔNG SỐ LƯỢNG HỢP ĐỒNG TỔ ĐAN ({isSetItem ? 'Số lượng Bộ' : 'Số lượng Cái'} giao đan):
            </label>
            <input
              type="number"
              inputMode="numeric"
              pattern="[0-9]*"
              required
              placeholder="Số lượng khung còn có thể giao..."
              value={contractQty}
              aria-invalid={exceedsCompanyFrameCapacity}
              onChange={e => {
                setContractQty(e.target.value);
                setIsContractQtyManuallyEdited(true);
              }}
              max={subContractFrameCapacity.available}
              style={{ width: '100%', padding: '10px', borderRadius: '6px', border: `2px solid ${exceedsCompanyFrameCapacity ? '#dc2626' : '#d97706'}`, fontSize: '16px', fontWeight: 'bold', color: exceedsCompanyFrameCapacity ? '#b91c1c' : '#b45309', backgroundColor: exceedsCompanyFrameCapacity ? '#fef2f2' : '#fff', boxSizing: 'border-box' }}
            />
            {companyContractQuantitySuggestion && (
              <small role="status" style={{ display: 'block', marginTop: '7px', color: '#92400e', fontSize: '12px', fontWeight: 700 }}>
                Tổng từ {companyContractQuantitySuggestion.contractCount} HĐ CTY: {companyContractQuantitySuggestion.quantity.toLocaleString('vi-VN')} {companyContractQuantitySuggestion.unit}
              </small>
            )}
            <div style={{ marginTop: '7px', fontSize: '12px', color: exceedsCompanyFrameCapacity ? '#b91c1c' : '#475569', fontWeight: 700 }}>
              SL HĐ Công ty: {formatCurrency(subContractFrameCapacity.companyContractQuantity)} · Khung đã nhận: {formatCurrency(subContractFrameCapacity.received)} · Đã giao khoán cho HĐ khác: {formatCurrency(subContractFrameCapacity.assignedToOtherContracts)} · Tối đa còn có thể giao khoán: {formatCurrency(subContractFrameCapacity.available)}
            </div>
            {selectedSubContractCodeIsExhausted && (
              <div role="alert" style={{ marginTop: '8px', padding: '9px 10px', border: '1px solid #fca5a5', borderRadius: '6px', backgroundColor: '#fef2f2', color: '#b91c1c', fontSize: '12px', fontWeight: 700 }}>
                ⛔ Mã hàng {productCode} đã hết số lượng giao khoán (còn lại 0). Không thể tạo HĐ Tổ Đan mới bằng mã này.
              </div>
            )}
            {exceedsCompanyFrameCapacity && (
              <div role="alert" style={{ marginTop: '8px', padding: '9px 10px', border: '1px solid #fca5a5', borderRadius: '6px', backgroundColor: '#fef2f2', color: '#b91c1c', fontSize: '12px', fontWeight: 700 }}>
                ⛔ Mã hàng {productCode || '(chưa chọn)'} chỉ còn tối đa {subContractFrameCapacity.available.toLocaleString('vi-VN')}.
                {enteredQuantityExcess > 0
                  ? ` Đang nhập ${targetContractQtyNum.toLocaleString('vi-VN')}, vượt ${enteredQuantityExcess.toLocaleString('vi-VN')}.`
                  : ` Số lượng đã nhận/đợt đang nhập ${totalActualExported.toLocaleString('vi-VN')} vượt ${receivedQuantityExcess.toLocaleString('vi-VN')}.`}
                <button
                  type="button"
                  onClick={() => {
                    setContractQty(String(subContractFrameCapacity.available));
                    setIsContractQtyManuallyEdited(true);
                  }}
                  style={{ display: 'block', marginTop: '7px', padding: '6px 9px', border: '1px solid #dc2626', borderRadius: '5px', backgroundColor: '#fff', color: '#b91c1c', fontWeight: 800, cursor: 'pointer' }}
                >
                  Điền tối đa ({subContractFrameCapacity.available.toLocaleString('vi-VN')})
                </button>
              </div>
            )}
          </div>

          <div style={{ color: '#15803d', fontSize: '12px', fontWeight: 700 }}>
            Thành tiền dòng 1: {formatCurrency(calculatedTotalAmount)} đ
          </div>

          {/* Cấu hình đợt nhận hàng */}
          <div style={{ backgroundColor: '#ffffff', padding: '14px', borderRadius: '8px', border: '1px solid #cbd5e1', display: 'flex', flexDirection: 'column', gap: '10px' }}>
            <span style={{ fontSize: '13px', fontWeight: 'bold', color: '#1e293b' }}>📦 TIẾN ĐỘ NHẬN KHUNG (Gõ số lượng nhận hôm nay):</span>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 2fr', gap: '10px', alignItems: 'flex-end' }}>
              <div>
                <label style={{ display: 'block', fontSize: '11px', fontWeight: 'bold', color: '#334155' }}>Ngày nhận ({formatDateVN(newDate)}):</label>
                <input type="date" value={newDate} onChange={e => setNewDate(e.target.value)} style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '12px' }} />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '11px', fontWeight: 'bold', color: '#334155' }}>SL nhận hôm nay:</label>
                <input type="number" inputMode="numeric" pattern="[0-9]*" min="0" max={remainingBeforeNewBatch} placeholder="SL..." value={newQty} onChange={e => setNewQty(e.target.value)} style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '2px solid #7c3aed', fontSize: '13px', fontWeight: 'bold', backgroundColor: '#fff' }} />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '11px', fontWeight: 'bold', color: '#334155' }}>Ghi chú đợt nhận:</label>
                <input type="text" placeholder="Ghi chú đợt..." value={newNote} onChange={e => setNewNote(e.target.value)} style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '12px' }} />
              </div>
            </div>

            <div style={{ padding: '12px', backgroundColor: '#f0fdf4', borderRadius: '6px', fontSize: '14px', fontWeight: 'bold', display: 'flex', justifyContent: 'space-between', alignItems: 'center', border: '1px solid #bbf7d0' }}>
              <div>
                <span>Tiến độ đã nhận: </span>
                <span style={{ color: '#059669', fontSize: '18px', fontWeight: '800' }}>{totalActualExported} / {targetContractQtyNum} = {targetContractQtyNum > 0 ? `${Math.min(100, Math.round(totalActualExported / targetContractQtyNum * 100))}%` : '—'}</span>
                <span style={{ fontSize: '13px', color: '#047857', fontWeight: '600', marginLeft: '4px' }}>{isSetItem ? 'bộ' : 'cái'}</span>
              </div>
              <div>
                <span>Còn lại chưa nhận: </span>
                <span style={{ color: remainingQty === 0 ? '#059669' : '#2563eb', fontSize: '18px', fontWeight: '800' }}>{remainingQty}</span>
                <span style={{ fontSize: '13px', color: '#1d4ed8', fontWeight: '600', marginLeft: '4px' }}>{isSetItem ? 'bộ' : 'cái'}</span>
              </div>
            </div>
          </div>

          <section style={{ backgroundColor: '#fff', padding: '16px', borderRadius: '8px', border: '2px solid #0f766e' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px', marginBottom: '12px' }}>
              <strong style={{ color: '#0f766e', fontSize: '14px' }}>Nguyên Phụ Liệu Kèm Theo</strong>
              <button
                type="button"
                onClick={() => setSubContractMaterials(rows => [...rows, createAccompanyingMaterialRow()])}
                style={{ padding: '7px 12px', border: 'none', borderRadius: '5px', backgroundColor: '#0f766e', color: '#fff', fontWeight: 'bold', cursor: 'pointer' }}
              >
                + Thêm dòng
              </button>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'minmax(220px, 2fr) minmax(90px, .7fr) minmax(110px, .8fr) minmax(100px, .8fr) minmax(120px, 1fr) minmax(140px, 1fr) 42px', gap: '8px', marginBottom: '6px', color: '#475569', fontSize: '12px', fontWeight: 'bold' }}>
              <span>Nguyên vật liệu</span>
              <span>Đơn vị tính</span>
              <span>Định mức / sản phẩm</span>
              <span>Số lượng</span>
              <span>Đơn giá (VNĐ)</span>
              <span>Thành tiền (VNĐ)</span>
              <span />
            </div>
            {safeSubContractMaterials.map(row => {
              if (!row) return null;
              const suggestions = materialItems.filter((material: CategoryItem) =>
                material && matchesMaterialNameSearch(material, String(row.query || ''))
              );
              return (
                <div key={row.id} style={{ display: 'grid', gridTemplateColumns: 'minmax(220px, 2fr) minmax(90px, .7fr) minmax(110px, .8fr) minmax(100px, .8fr) minmax(120px, 1fr) minmax(140px, 1fr) 42px', gap: '8px', alignItems: 'start', marginTop: '8px' }}>
                  <div style={{ position: 'relative' }}>
                    <input
                      type="search"
                      autoComplete="off"
                      aria-label="Tìm nguyên vật liệu"
                      placeholder="Gõ tên nguyên vật liệu..."
                      value={row.query}
                      onFocus={() => setSubContractMaterials(rows => rows.map(item =>
                        item.id === row.id ? { ...item, isDropdownOpen: true } : item
                      ))}
                      onBlur={() => setSubContractMaterials(rows => rows.map(item =>
                        item.id === row.id ? { ...item, isDropdownOpen: false } : item
                      ))}
                      onChange={event => setSubContractMaterials(rows => rows.map(item => item.id === row.id
                        ? { ...item, query: event.target.value, materialId: null, materialCode: '', materialName: '', unitPrice: '', isDropdownOpen: true }
                        : item))}
                      style={{ width: '100%', padding: '9px', border: '1px solid #94a3b8', borderRadius: '5px', boxSizing: 'border-box' }}
                    />
                    {row.isDropdownOpen && (
                      <div role="listbox" style={{ position: 'absolute', top: '100%', left: 0, right: 0, zIndex: 20, maxHeight: '180px', overflowY: 'auto', backgroundColor: '#fff', border: '1px solid #94a3b8', borderRadius: '5px', boxShadow: '0 4px 12px rgba(15, 23, 42, .15)' }}>
                        {suggestions.length ? suggestions.map((material: CategoryItem) => (
                          <button
                            key={material.id}
                            type="button"
                            role="option"
                            onMouseDown={event => event.preventDefault()}
                            onClick={() => {
                              if (material.id == null || typeof material.name !== 'string' || !material.name.trim()) return;
                              setSubContractMaterials(rows => rows.map(item => item.id === row.id
                                ? {
                                  ...item,
                                  materialId: material.id,
                                  materialCode: String(material.code || ''),
                                  materialName: material.name.trim(),
                                  query: material.name.trim(),
                                  unit: material.unit || item.unit,
                                  unitPrice: String(getHighestMaterialUnitPrice(material, purchaseSlipItems, expenses) || ''),
                                  unitPriceManuallyEdited: false,
                                  isDropdownOpen: false
                                }
                                : item));
                            }}
                            style={{ display: 'block', width: '100%', padding: '9px 10px', border: 0, borderBottom: '1px solid #e2e8f0', background: '#fff', color: '#1e293b', textAlign: 'left', cursor: 'pointer' }}
                          >
                            {material.name}
                          </button>
                        )) : <div style={{ padding: '9px 10px', color: '#64748b', fontSize: '12px' }}>Không tìm thấy nguyên vật liệu phù hợp.</div>}
                      </div>
                    )}
                  </div>
                  <select
                    aria-label="Đơn vị tính nguyên phụ liệu"
                    value={row.unit}
                    onChange={event => setSubContractMaterials(rows => rows.map(item =>
                      item.id === row.id ? { ...item, unit: event.target.value as MaterialUnit } : item
                    ))}
                    style={{ width: '100%', padding: '9px', border: '1px solid #94a3b8', borderRadius: '5px', backgroundColor: '#fff' }}
                  >
                    {[...new Set(['kg', 'lọn', 'bó', 'cái', ...materialItems.map((material: CategoryItem) => material?.unit).filter(Boolean), row.unit].filter(Boolean))].map(option => (
                      <option key={String(option)} value={String(option)}>{String(option)}</option>
                    ))}
                  </select>
                  <input
                    type="text"
                    inputMode="decimal"
                    aria-label="Định mức nguyên phụ liệu"
                    placeholder="VD: 0.7"
                    value={row.normPerUnit}
                    onChange={event => setSubContractMaterials(rows => rows.map(item =>
                      item.id === row.id
                        ? { ...item, normPerUnit: event.target.value, quantityManuallyEdited: false }
                        : item
                    ))}
                    style={{ width: '100%', padding: '9px', border: '1px solid #94a3b8', borderRadius: '5px', boxSizing: 'border-box' }}
                  />
                  <input
                    type="number"
                    min="0.01"
                    step="any"
                    aria-label="Số lượng nguyên phụ liệu"
                    placeholder="Nhập số lượng"
                    value={row.quantity}
                    onChange={event => setSubContractMaterials(rows => rows.map(item =>
                      item.id === row.id ? { ...item, quantity: event.target.value, quantityManuallyEdited: true } : item
                    ))}
                    style={{ width: '100%', padding: '9px', border: '1px solid #94a3b8', borderRadius: '5px', boxSizing: 'border-box' }}
                  />
                  <input
                    type="text"
                    inputMode="decimal"
                    aria-label="Đơn giá nguyên phụ liệu"
                    placeholder="Nhập đơn giá"
                    value={row.unitPrice}
                    onChange={event => setSubContractMaterials(rows => rows.map(item =>
                      item.id === row.id
                        ? {
                          ...item,
                          unitPrice: event.target.value.replace(',', '.').replace(/[^\d.]/g, ''),
                          unitPriceManuallyEdited: true
                        }
                        : item
                    ))}
                    style={{ width: '100%', padding: '9px', border: '1px solid #94a3b8', borderRadius: '5px', boxSizing: 'border-box' }}
                  />
                  <div aria-label="Thành tiền nguyên phụ liệu" style={{ minHeight: '37px', padding: '9px', border: '1px solid #e2e8f0', borderRadius: '5px', boxSizing: 'border-box', backgroundColor: '#f8fafc', textAlign: 'right', fontWeight: 700 }}>
                    {((Number(row.quantity) || 0) * parseDecimalInput(row.unitPrice)).toLocaleString('vi-VN')} đ
                  </div>
                  <button
                    type="button"
                    aria-label="Xóa dòng nguyên phụ liệu"
                    onClick={() => setSubContractMaterials(rows => {
                      const remainingRows = rows.filter(item => item.id !== row.id);
                      return remainingRows.length ? remainingRows : [createAccompanyingMaterialRow()];
                    })}
                    style={{ padding: '8px 10px', border: 'none', borderRadius: '5px', backgroundColor: '#fee2e2', color: '#b91c1c', fontSize: '17px', fontWeight: 'bold', cursor: 'pointer' }}
                  >
                    −
                  </button>
                </div>
              );
            })}
          </section>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '16px', alignItems: 'flex-end' }}>
            <div>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: '600', marginBottom: '6px' }}>Đơn Giá ({isSetItem ? 'Bộ' : 'Cái'}) (VNĐ):</label>
              <input type="text" inputMode="decimal" pattern="[0-9.,]*" placeholder="Đơn giá" value={unitPrice ? formatCurrency(unitPrice) : ''} onChange={e => setUnitPrice(e.target.value.replace(/\D/g, ''))} style={{ width: '100%', padding: '8px', border: '1px solid #cbd5e1', borderRadius: '6px', fontWeight: 'bold' }} />
            </div>
            <div>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: '600', marginBottom: '6px' }}>Thành Tiền Tổng:</label>
              <input type="text" readOnly value={`${formatCurrency(subGroupTotalAmount)} VNĐ`} style={{ width: '100%', padding: '8px', backgroundColor: '#f0fdf4', fontWeight: 'bold', color: '#15803d', border: '1px solid #cbd5e1', borderRadius: '6px' }} />
            </div>
            <div>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: '600', marginBottom: '6px' }}>Tổng nguyên phụ liệu:</label>
              <input type="text" readOnly value={`${formatCurrency(subGroupMaterialTotal)} VNĐ`} style={{ width: '100%', padding: '8px', backgroundColor: '#f0fdfa', fontWeight: 'bold', color: '#0f766e', border: '1px solid #cbd5e1', borderRadius: '6px' }} />
            </div>
            <div>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: '600', marginBottom: '6px' }}>Thanh toán sau cọc:</label>
              <input type="text" readOnly value={`${formatCurrency(remainingPaymentAmount)} VNĐ`} style={{ width: '100%', padding: '8px', backgroundColor: '#eff6ff', fontWeight: 'bold', color: '#1e40af', border: '1px solid #cbd5e1', borderRadius: '6px' }} />
              <small style={{ display: 'block', marginTop: '5px', color: '#475569' }}>
                {formatCurrency(subGroupTotalAmount)} − cọc {formatCurrency(depositNum)} − nguyên phụ liệu {formatCurrency(subGroupMaterialTotal)}
              </small>
            </div>
          </div>

          <button type="submit" disabled={isSubmitting || selectedSubContractCodeIsExhausted || exceedsCompanyFrameCapacity || isSizeUnitPriceOverBundlePrice || isSubDueDateInvalid || isSubPhoneInvalid || isSubZaloInvalid} style={{ padding: '14px', backgroundColor: isSubmitting || selectedSubContractCodeIsExhausted || exceedsCompanyFrameCapacity || isSizeUnitPriceOverBundlePrice || isSubDueDateInvalid || isSubPhoneInvalid || isSubZaloInvalid ? '#94a3b8' : '#7c3aed', color: '#fff', fontWeight: 'bold', fontSize: '15px', borderRadius: '8px', border: 'none', cursor: isSubmitting || selectedSubContractCodeIsExhausted || exceedsCompanyFrameCapacity || isSizeUnitPriceOverBundlePrice || isSubDueDateInvalid || isSubPhoneInvalid || isSubZaloInvalid ? 'not-allowed' : 'pointer' }}>
            {isSubmitting ? '⏳ Đang lưu...' : '💾 Lưu Hợp Đồng Tổ Đan'}
          </button>
        </form>
        </ErrorBoundary>
      )}

      {activeTab === 'SUB' && isSubContractSlipOpen && subContractSlipData && (
        <div
          className="sub-contract-slip-overlay"
          onClick={() => setSubContractSlipData(null)}
          style={{ position: 'fixed', inset: 0, zIndex: 1000, display: 'flex', justifyContent: 'center', alignItems: 'center', padding: '20px', backgroundColor: 'rgba(15, 23, 42, 0.65)' }}
        >
          <style>{`
            @page { size: A4 portrait; margin: 10mm; }
            .erp-content-shell .sub-contract-slip-finance-table-wrapper {
              box-sizing: border-box !important;
              width: 100% !important;
              min-width: 0 !important;
              max-width: 100% !important;
              overflow-x: hidden !important;
              overflow-y: visible !important;
            }
            .erp-content-shell .sub-contract-slip-finance-table {
              display: table !important;
              width: 100% !important;
              min-width: 0 !important;
              max-width: 100% !important;
              table-layout: fixed !important;
              border-collapse: collapse !important;
            }
            .erp-content-shell .sub-contract-slip-finance-table td {
              white-space: normal !important;
              overflow-wrap: anywhere !important;
            }
            @media print {
              body * { visibility: hidden !important; }
              .sub-contract-slip-overlay,
              .sub-contract-slip-overlay * { visibility: visible !important; }
              .sub-contract-slip-overlay {
                position: absolute !important;
                inset: 0 !important;
                display: block !important;
                padding: 0 !important;
                overflow: visible !important;
                background: #fff !important;
              }
              .sub-contract-slip-paper {
                width: 190mm !important;
                max-width: 190mm !important;
                min-height: 0 !important;
                max-height: none !important;
                height: auto !important;
                padding: 0 !important;
                border: 0 !important;
                border-radius: 0 !important;
                box-shadow: none !important;
                overflow: visible !important;
                break-inside: avoid !important;
                page-break-inside: avoid !important;
              }
              .sub-contract-slip-image-content {
                width: 100% !important;
                padding: 0 !important;
                font-size: 10pt !important;
                break-inside: avoid !important;
                page-break-inside: avoid !important;
              }
              .sub-contract-slip-image-content > header {
                padding-bottom: 4mm !important;
                margin-bottom: 5mm !important;
                break-inside: avoid !important;
              }
              .sub-contract-slip-image-content h2 {
                font-size: 18pt !important;
                margin: 3mm 0 2mm !important;
              }
              .sub-contract-slip-info-section,
              .sub-contract-slip-finance-section,
              .sub-contract-slip-signatures {
                break-inside: avoid !important;
                page-break-inside: avoid !important;
              }
              .sub-contract-slip-info-section {
                margin-bottom: 5mm !important;
              }
              .sub-contract-slip-info-section h3,
              .sub-contract-slip-finance-section h3 {
                padding-bottom: 2mm !important;
                margin-bottom: 3mm !important;
                font-size: 10pt !important;
              }
              .sub-contract-slip-info-grid {
                grid-template-columns: 1fr 1fr !important;
                gap: 2mm 5mm !important;
                font-size: 9pt !important;
              }
              .sub-contract-slip-finance-section {
                margin-bottom: 5mm !important;
              }
              .sub-contract-slip-finance-table {
                width: 100% !important;
                min-width: 0 !important;
                max-width: 100% !important;
                table-layout: fixed !important;
                border-collapse: collapse !important;
              }
              .sub-contract-slip-finance-table td {
                padding: 2mm 3mm !important;
                white-space: normal !important;
                overflow-wrap: anywhere !important;
              }
              .sub-contract-slip-signatures {
                margin-top: 8mm !important;
                gap: 8mm !important;
                font-size: 10pt !important;
              }
              .sub-contract-slip-signature-space {
                height: 18mm !important;
              }
              .sub-contract-slip-actions,
              .erp-excel-export-button { display: none !important; }
              .sub-contract-slip-overlay,
              .sub-contract-slip-paper,
              .sub-contract-slip-image-content {
                break-after: avoid !important;
                page-break-after: avoid !important;
              }
            }
            @media screen and (max-width: 600px) {
              .sub-contract-slip-overlay {
                align-items: flex-start !important;
                overflow-y: auto !important;
                padding: 8px !important;
              }
              .sub-contract-slip-paper {
                max-height: calc(100vh - 16px) !important;
                max-height: calc(100dvh - 16px) !important;
                padding: 20px 16px !important;
              }
              .sub-contract-slip-info-grid { grid-template-columns: 1fr !important; }
              .sub-contract-slip-actions { justify-content: stretch !important; }
              .sub-contract-slip-actions button { flex: 1 1 100%; }
            }
          `}</style>
          <section
            className="sub-contract-slip-paper"
            onClick={e => e.stopPropagation()}
            style={{ width: '100%', maxWidth: '820px', maxHeight: 'calc(100vh - 40px)', overflowY: 'auto', backgroundColor: '#fff', padding: '24px 28px', borderRadius: '8px', boxShadow: '0 20px 50px rgba(15, 23, 42, 0.3)', color: '#172033', boxSizing: 'border-box' }}
          >
            <div
              ref={subContractSlipImageRef}
              className="sub-contract-slip-image-content"
              style={{ width: '100%', backgroundColor: '#fff', boxSizing: 'border-box' }}
            >
            <header style={{ textAlign: 'center', borderBottom: '2px solid #1e293b', paddingBottom: '12px', marginBottom: '16px' }}>
              <div style={{ fontSize: '13px', fontWeight: '800', letterSpacing: '2px' }}>LỤC BÌNH CRAFTS</div>
              <h2 style={{ fontSize: '21px', fontWeight: '800', margin: '8px 0 5px', letterSpacing: '1px' }}>PHIẾU HỢP ĐỒNG TỔ ĐAN</h2>
              <div style={{ fontSize: '12px' }}>Ngày lập: {subContractSlipData.createdAt.toLocaleDateString('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric' })}</div>
            </header>

            <section className="sub-contract-slip-info-section" style={{ marginBottom: '16px' }}>
              <h3 style={{ fontSize: '13px', fontWeight: '800', borderBottom: '1px solid #cbd5e1', paddingBottom: '5px', marginBottom: '8px' }}>I. THÔNG TIN HỢP ĐỒNG</h3>
              <div className="sub-contract-slip-info-grid" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px 18px', fontSize: '12px' }}>
                <div><strong>Số hợp đồng công ty truy vết:</strong> {subContractSlipData.parentContractNo || '—'}</div>
                <div><strong>Mã hàng:</strong> {subContractSlipData.productCode || '—'}</div>
                <div><strong>Tên sản phẩm:</strong> {subContractSlipData.productName || '—'}</div>
                <div><strong>Tên tổ đan:</strong> {subContractSlipData.groupName || '—'}</div>
                <div><strong>Số điện thoại:</strong> {subContractSlipData.phone || '—'}</div>
                <div><strong>Zalo:</strong> {subContractSlipData.zalo || '—'}</div>
              </div>
            </section>

            <section className="sub-contract-slip-finance-section" style={{ marginBottom: '16px' }}>
              <h3 style={{ fontSize: '13px', fontWeight: '800', borderBottom: '1px solid #cbd5e1', paddingBottom: '5px', marginBottom: '8px' }}>II. SỐ LƯỢNG VÀ TÀI CHÍNH</h3>
              <div className="sub-contract-slip-finance-table-wrapper w-full my-2 border border-gray-200" style={{ width: '100%', minWidth: 0, overflowX: 'hidden' }}>
                <ExcelExportTable
                  showExportButton={false}
                  className="sub-contract-slip-finance-table text-sm"
                  style={{ width: '100%', minWidth: 0, tableLayout: 'fixed', borderCollapse: 'collapse' }}
                >
                <tbody>
                  {[
                    ['Tổng số lượng giao', `${formatCurrency(subContractSlipData.quantity)} ${subContractSlipData.quantityUnit}`],
                    ['Số lượng đã nhận', `${formatCurrency(subContractSlipData.receivedQuantity)} ${subContractSlipData.quantityUnit}`],
                    ['Số lượng còn lại', `${formatCurrency(subContractSlipData.remainingQuantity)} ${subContractSlipData.quantityUnit}`],
                    [`Đơn giá (${subContractSlipData.quantityUnit})`, `${formatCurrency(subContractSlipData.unitPrice)} VNĐ`],
                    ['Tiền cọc', `${formatCurrency(subContractSlipData.deposit)} VNĐ`],
                    ['Thành tiền tổng cộng', `${formatCurrency(subContractSlipData.totalAmount)} VNĐ`]
                  ].map(([label, value]) => (
                    <tr key={label}>
                      <td style={{ width: '58%', border: '1px solid #cbd5e1', padding: '7px 10px', fontWeight: label === 'Thành tiền tổng cộng' ? '800' : '500', backgroundColor: '#f8fafc', overflowWrap: 'anywhere' }}>{label}</td>
                      <td style={{ width: '42%', border: '1px solid #cbd5e1', padding: '7px 10px', textAlign: 'right', fontWeight: '700', color: label === 'Thành tiền tổng cộng' ? '#166534' : '#172033', overflowWrap: 'anywhere' }}>{value}</td>
                    </tr>
                  ))}
                </tbody>
                </ExcelExportTable>
              </div>
            </section>

            <section className="sub-contract-slip-signatures" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '18px', textAlign: 'center', marginTop: '24px', fontSize: '12px' }}>
              <div>
                <strong>Bên Giao</strong>
                <div style={{ fontSize: '12px', marginTop: '3px' }}>(Đại diện công ty)</div>
                <div className="sub-contract-slip-signature-space" style={{ height: '60px' }} />
                <div>............................</div>
              </div>
              <div>
                <strong>Bên Nhận</strong>
                <div style={{ fontSize: '12px', marginTop: '3px' }}>(Tổ đan)</div>
                <div className="sub-contract-slip-signature-space" style={{ height: '60px' }} />
                <div>{subContractSlipData.groupName || '............................'}</div>
              </div>
            </section>
            </div>

            <div className="sub-contract-slip-actions" style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', flexWrap: 'wrap', marginTop: '32px', paddingTop: '16px', borderTop: '1px solid #e2e8f0' }}>
              <button type="button" onClick={handleShareSubContractSlipImage} disabled={isProcessingSubContractSlipImage} style={{ padding: '9px 14px', backgroundColor: isProcessingSubContractSlipImage ? '#94a3b8' : '#2563eb', color: '#fff', fontWeight: 'bold', border: 'none', borderRadius: '6px', cursor: isProcessingSubContractSlipImage ? 'wait' : 'pointer' }}>
                {isProcessingSubContractSlipImage ? '⏳ Đang tạo ảnh...' : '📤 Chia sẻ Zalo'}
              </button>
              <button type="button" onClick={handleDownloadSubContractSlipImage} disabled={isProcessingSubContractSlipImage} style={{ padding: '9px 14px', backgroundColor: isProcessingSubContractSlipImage ? '#94a3b8' : '#15803d', color: '#fff', fontWeight: 'bold', border: 'none', borderRadius: '6px', cursor: isProcessingSubContractSlipImage ? 'wait' : 'pointer' }}>
                {isProcessingSubContractSlipImage ? '⏳ Đang tạo ảnh...' : '📥 Tải Ảnh Phiếu'}
              </button>
              <button type="button" onClick={() => window.print()} style={{ padding: '9px 14px', backgroundColor: '#475569', color: '#fff', fontWeight: 'bold', border: 'none', borderRadius: '6px', cursor: 'pointer' }}>🖨️ In Phiếu / Lưu PDF</button>
              <button type="button" onClick={() => setSubContractSlipData(null)} style={{ padding: '9px 14px', backgroundColor: '#dc2626', color: '#fff', fontWeight: 'bold', border: 'none', borderRadius: '6px', cursor: 'pointer' }}>❌ Đóng</button>
            </div>
          </section>
        </div>
      )}

      {/* TAB 4: QUẢN LÝ XUẤT KHUNG TỔ ĐAN */}
      {activeTab === 'FRAME_MGMT' && (
        <div style={{ backgroundColor: '#f0f9ff', padding: '20px', borderRadius: '8px', border: '1px solid #bae6fd', marginBottom: '24px' }}>
          <ExcelImportPanel
            fields={[
              { key: 'contractNo', label: 'Số HĐ Tổ Đan', aliases: ['Hợp đồng', 'HĐ', 'Số hợp đồng'] },
              { key: 'productCode', label: 'Mã hàng', aliases: ['Mã sản phẩm', 'Product code'], required: true },
              { key: 'craftGroupLeader', label: 'Tên Tổ Đan', aliases: ['Tổ đan', 'Hộ đan'] },
              { key: 'date', label: 'Ngày xuất', aliases: ['Ngày giao', 'Ngày'], type: 'date', required: true },
              { key: 'quantity', label: 'Số lượng khung', aliases: ['SL', 'Số lượng', 'SL xuất'], type: 'number', required: true, min: 0.000001 }
            ]}
            onApply={values => {
              const normalizedCode = values.productCode.trim().toLowerCase();
              const matches = contractItems.filter((contract: any) =>
                contract?.contractType === 'SUB' &&
                String(contract.productCode || '').trim().toLowerCase() === normalizedCode &&
                (!values.contractNo || String(contract.contractNo || '').trim().toLowerCase() === values.contractNo.trim().toLowerCase()) &&
                (!values.craftGroupLeader || String(contract.craftGroupLeader || '').trim().toLowerCase() === values.craftGroupLeader.trim().toLowerCase())
              );
              if (matches.length !== 1) {
                window.alert(matches.length
                  ? 'Có nhiều HĐ Tổ Đan khớp Mã hàng. Hãy bổ sung Số HĐ hoặc Tổ Đan trong bảng xem trước.'
                  : 'Không tìm thấy HĐ Tổ Đan khớp với Mã hàng / Số HĐ / Tổ Đan trong file.');
                return;
              }
              const item = matches[0];
              openFrameExportModal(item);
              setFrameExportDate(values.date);
              setFrameExportQty(values.quantity);
            }}
          />
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px', marginBottom: '16px' }}>
            <h3 style={{ fontSize: '16px', fontWeight: 'bold', color: '#0369a1', margin: 0 }}>
              📦 Danh Sách Hợp Đồng Tổ Đan Đã Xuất Khung
            </h3>
            
            <div style={{ display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' }}>
              <select
                value={frameStatusFilter}
                onChange={e => setFrameStatusFilter(e.target.value as any)}
                style={{ padding: '8px 12px', borderRadius: '6px', border: '1px solid #0284c7', fontSize: '13px', fontWeight: 'bold', color: '#0369a1', backgroundColor: '#fff' }}
              >
                <option value="INCOMPLETE">⚠️ Chưa Xuất Đủ Khung</option>
                <option value="COMPLETED">✅ Đã Xuất Đủ Khung</option>
                <option value="ALL">📋 Tất Cả Đã Xuất Khung</option>
              </select>

              <input
                type="text"
                placeholder="🔍 Tìm theo Mã Hàng hoặc Tên Tổ Đan..."
                value={frameSearchKw}
                onChange={e => setFrameSearchKw(e.target.value)}
                style={{ padding: '8px 12px', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '13px', width: '260px' }}
              />
              <button
                type="button"
                onClick={() => {
                  setFrameSearchKw('');
                  setFrameStatusFilter('ALL');
                }}
                style={{ padding: '8px 12px', border: '1px solid #cbd5e1', borderRadius: '6px', backgroundColor: '#fff', color: '#334155', fontWeight: 700, cursor: 'pointer' }}
              >
                Đặt lại
              </button>
            </div>
          </div>

          <div className="w-full overflow-x-auto -webkit-overflow-scrolling-touch my-3 shadow-sm rounded-lg border border-gray-100 erp-table-scroll" style={{ overflowX: 'auto' }}>
  <ExcelExportTable style={{ borderCollapse: 'collapse', textAlign: 'left' }} className="min-w-[800px] divide-y divide-gray-200 text-sm">
              <thead>
                <tr style={{ backgroundColor: '#e0f2fe', borderBottom: '2px solid #7dd3fc' }}>
                  <th className="whitespace-nowrap" style={{ padding: '10px' }}>Mã Hàng</th>
                  <th className="whitespace-nowrap" style={{ padding: '10px' }}>Tên Tổ Đan</th>
                  <th className="whitespace-nowrap" style={{ padding: '10px' }}>Lần Xuất Đầu (Lần 1)</th>
                  <th className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'right' }}>SL Hợp Đồng</th>
                  <th className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'right' }}>Tổng Khung Phát</th>
                  <th className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'right' }}>Đang Ở Tổ (Sau Thu Hồi)</th>
                  <th className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'right' }}>Còn Thiếu</th>
                  <th className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'right' }}>Đã Thu Hồi</th>
                  <th className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'center' }}>Trạng Thái Khung</th>
                  <th className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'center' }}>Thao tác</th>
                </tr>
              </thead>
              <tbody>
                {exportedSubContracts.length === 0 ? (
                  <tr>
                    <td className="whitespace-nowrap" colSpan={10} style={{ padding: '20px', textAlign: 'center', color: '#64748b', fontStyle: 'italic' }}>
                      Không tìm thấy hợp đồng nào phù hợp với bộ lọc!
                    </td>
                  </tr>
                ) : (
                  exportedSubContracts.map((item: any) => {
                    const logs = Array.isArray(item.exportLogs) ? item.exportLogs : [];
                    const firstLog = logs[0];
                    const grossIssued = getFrameReceiptTotal(item);
                    const returned = getReturnedFrameTotal(item);
                    const totalRec = Math.max(0, grossIssued - returned);
                    const target = Number(item.quantity) || 0;
                    const remain = Math.max(0, target - totalRec);
                    const isCompleted = totalRec >= target;

                    return (
                      <tr key={item.id} style={{ borderBottom: '1px solid #e2e8f0' }}>
                        <td className="whitespace-nowrap" style={{ padding: '10px', fontWeight: 'bold', color: '#7c3aed' }}>{item.productCode}</td>
                        <td className="whitespace-nowrap" style={{ padding: '10px', fontWeight: 'bold', color: '#1e293b' }}>{item.craftGroupLeader}</td>
                        <td className="whitespace-nowrap" style={{ padding: '10px', fontSize: '12px' }}>
                          {firstLog ? `${formatDateVN(firstLog.exportDate)} (${firstLog.actualQty} ${String(item.unit || 'Bộ').toLowerCase()})` : '—'}
                        </td>
                        <td className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'right', fontWeight: 'bold', color: '#b45309' }}>{target.toLocaleString()}</td>
                        <td className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'right', fontWeight: 'bold', color: '#64748b' }}>{grossIssued.toLocaleString()}</td>
                        <td className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'right', fontWeight: 'bold', color: '#059669' }}>{totalRec.toLocaleString()}</td>
                        <td className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'right', fontWeight: 'bold', color: remain > 0 ? '#dc2626' : '#059669' }}>
                          {remain.toLocaleString()}
                        </td>
                        <td className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'right', fontWeight: 'bold', color: '#0369a1' }}>{returned.toLocaleString()}</td>
                        <td className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'center' }}>
                          <span style={{ padding: '4px 8px', borderRadius: '4px', fontSize: '11px', fontWeight: 'bold', backgroundColor: isCompleted ? '#dcfce7' : '#fef3c7', color: isCompleted ? '#15803d' : '#b45309' }}>
                            {isCompleted ? '✅ Đã Đủ Khung' : `⚠️ Còn thiếu ${remain}`}
                          </span>
                        </td>
                        <td className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'center' }}>
                          <button type="button" onClick={() => openFrameExportModal(item)} style={{ padding: '4px 8px', backgroundColor: '#e0f2fe', color: '#0369a1', border: 'none', borderRadius: '4px', cursor: 'pointer', fontSize: '11px', fontWeight: 'bold' }}>✏️ Xuất thêm khung</button>
                        </td>
                      </tr>
                    );
                  })
                )}

              </tbody>
            </ExcelExportTable>
          </div>
        </div>
      )}

      {activeTab === 'DEPOSIT_TRACKING' && (
        <section style={{ padding: '20px', borderRadius: '8px', border: '1px solid #a7f3d0', backgroundColor: '#f0fdf4' }}>
          <div style={{ marginBottom: '16px' }}>
            <h3 style={{ margin: '0 0 6px', color: '#047857', fontSize: '18px', fontWeight: '800' }}>
              Bảng Theo Dõi Nhận &amp; Chi Cọc
            </h3>
            <p style={{ margin: 0, color: '#475569', fontSize: '13px' }}>
              Tiền thu lấy từ cọc HĐ Cty; tiền chi gồm cọc ban đầu và các đợt cọc bổ sung cho Tổ Đan.
            </p>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '12px', marginBottom: '16px' }}>
            <label style={{ display: 'flex', flexDirection: 'column', gap: '5px', fontSize: '13px', fontWeight: '700', color: '#334155' }}>
              Lọc theo Mã Hàng
              <input
                type="search"
                value={depositTrackingProductFilter}
                onChange={e => setDepositTrackingProductFilter(e.target.value)}
                placeholder="Nhập mã hàng..."
                style={{ padding: '9px 10px', border: '1px solid #cbd5e1', borderRadius: '6px', backgroundColor: '#fff' }}
              />
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: '5px', fontSize: '13px', fontWeight: '700', color: '#334155' }}>
              Lọc theo Số HĐ Đan
              <input
                type="search"
                value={depositTrackingSubContractFilter}
                onChange={e => setDepositTrackingSubContractFilter(e.target.value)}
                placeholder="Nhập số HĐ Đan..."
                style={{ padding: '9px 10px', border: '1px solid #cbd5e1', borderRadius: '6px', backgroundColor: '#fff' }}
              />
            </label>
          </div>

          <div className="w-full overflow-x-auto -webkit-overflow-scrolling-touch my-3 shadow-sm rounded-lg border border-gray-100 erp-table-scroll" style={{ overflowX: 'auto', backgroundColor: '#fff' }}>
            <ExcelExportTable style={{ borderCollapse: 'collapse', textAlign: 'left' }} className="min-w-[800px] divide-y divide-gray-200 text-sm">
              <thead style={{ backgroundColor: '#ecfdf5', color: '#065f46' }}>
                <tr>
                  <th className="whitespace-nowrap" style={{ padding: '11px' }}>Số HĐ Cty</th>
                  <th className="whitespace-nowrap" style={{ padding: '11px' }}>Số HĐ Đan &amp; Mã Hàng</th>
                  <th className="whitespace-nowrap" style={{ padding: '11px', textAlign: 'right' }}>Số Tiền Thu (Nhận từ Cty)</th>
                  <th className="whitespace-nowrap" style={{ padding: '11px', textAlign: 'right' }}>Số Tiền Chi (Tổ Đan)</th>
                  <th className="whitespace-nowrap" style={{ padding: '11px' }}>Ghi Chú</th>
                </tr>
              </thead>
              <tbody>
                {depositTrackingRows.map(({ parent, subContract, parentKey }, index) => {
                  const companyDeposit = parent
                    && depositTrackingRows.findIndex(row => row.parentKey === parentKey) === index
                    ? Number(parent.requiredDeposit) || 0
                    : 0;
                  const depositLogs: DepositLog[] = Array.isArray(subContract?.depositLogs) ? subContract.depositLogs : [];
                  const initialDeposit = subContract?.initialRequiredDeposit !== undefined
                    ? Number(subContract.initialRequiredDeposit) || 0
                    : Math.max(0, (Number(subContract?.requiredDeposit) || 0) - depositLogs.reduce(
                      (sum, log) => sum + (Number(log.amount) || 0),
                      0
                    ));
                  const loggedExpense = initialDeposit + depositLogs.reduce(
                    (sum, log) => sum + (Number(log.amount) || 0),
                    0
                  );
                  const subContractExpense = subContract
                    ? Math.max(Number(subContract.requiredDeposit) || 0, loggedExpense)
                    : 0;
                  const noteText = [parent?.note, subContract?.note].filter(Boolean).join(' · ');

                  return (
                    <tr key={`${parentKey}-${subContract?.id || 'company'}-${index}`} style={{ borderTop: '1px solid #e2e8f0' }}>
                      <td className="whitespace-nowrap" style={{ padding: '10px', fontWeight: '700', color: '#2563eb' }}>
                        {parent?.contractNo || subContract?.parentContractNo || '—'}
                      </td>
                      <td className="whitespace-nowrap" style={{ padding: '10px' }}>
                        <div style={{ fontWeight: '700', color: '#7c3aed' }}>{subContract?.contractNo || '—'}</div>
                        <div style={{ color: '#475569' }}>{subContract?.productCode || parent?.productCode || '—'}</div>
                      </td>
                      <td className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'right', fontWeight: '700', color: '#047857', whiteSpace: 'nowrap' }}>
                        {formatCurrency(companyDeposit)} VNĐ
                      </td>
                      <td className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'right', fontWeight: '700', color: '#b91c1c', whiteSpace: 'nowrap' }}>
                        {formatCurrency(subContractExpense)} VNĐ
                      </td>
                      <td className="whitespace-nowrap" style={{ padding: '10px', color: '#475569' }}>{noteText || '—'}</td>
                    </tr>
                  );
                })}
                {depositTrackingRows.length === 0 && (
                  <tr>
                    <td className="whitespace-nowrap" colSpan={5} style={{ padding: '24px', textAlign: 'center', color: '#64748b' }}>
                      Không có hợp đồng phù hợp với điều kiện lọc.
                    </td>
                  </tr>
                )}
              </tbody>
              <tfoot style={{ backgroundColor: '#f8fafc', fontWeight: '800' }}>
                <tr>
                  <td className="whitespace-nowrap" colSpan={2} style={{ padding: '12px', textAlign: 'right' }}>TỔNG CỘNG</td>
                  <td className="whitespace-nowrap" style={{ padding: '12px', textAlign: 'right', color: '#047857', whiteSpace: 'nowrap' }}>
                    {formatCurrency(depositTrackingTotals.income)} VNĐ
                  </td>
                  <td className="whitespace-nowrap" style={{ padding: '12px', textAlign: 'right', color: '#b91c1c', whiteSpace: 'nowrap' }}>
                    {formatCurrency(depositTrackingTotals.expense)} VNĐ
                  </td>
                  <td className="whitespace-nowrap" style={{ padding: '12px', color: depositTrackingTotals.income - depositTrackingTotals.expense < 0 ? '#b91c1c' : '#047857', whiteSpace: 'nowrap' }}>
                    Còn Lại: {formatCurrency(depositTrackingTotals.income - depositTrackingTotals.expense)} VNĐ
                  </td>
                </tr>
              </tfoot>
            </ExcelExportTable>
          </div>
        </section>
      )}

      {activeTab === 'INVESTMENT' && (
        <section style={{ padding: '20px', borderRadius: '8px', border: '1px solid #fcd34d', backgroundColor: '#fffbeb' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '12px', flexWrap: 'wrap', marginBottom: '16px' }}>
            <div>
              <h3 style={{ margin: '0 0 6px', color: '#92400e', fontSize: '18px', fontWeight: '800' }}>Vốn Đầu Tư</h3>
              <p style={{ margin: 0, color: '#57534e', fontSize: '13px' }}>Dữ liệu được lưu trên hệ thống và tự nạp lại khi mở phiên mới.</p>
            </div>
            <div style={{ color: '#78350f', fontSize: '14px', fontWeight: 800 }}>
              Tổng theo khoảng lọc: {formatCurrency(filteredInvestmentTotal)} VNĐ
              <span style={{ marginLeft: '10px', color: '#78716c', fontSize: '12px', fontWeight: 600 }}>
                {filteredInvestmentEntries.length} bản ghi
              </span>
            </div>
          </div>

          {hasPermission('manage_contracts') && (
            <form onSubmit={handleSaveInvestment} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: '12px', alignItems: 'end', padding: '14px', marginBottom: '16px', border: '1px solid #fde68a', borderRadius: '8px', backgroundColor: '#fff' }}>
              <label style={{ display: 'grid', gap: '5px', color: '#44403c', fontSize: '12px', fontWeight: 700 }}>
                Ngày tháng năm
                <input
                  type="date"
                  required
                  value={investmentDate}
                  onChange={event => setInvestmentDate(event.target.value)}
                  style={{ width: '100%', boxSizing: 'border-box', padding: '9px 10px', border: '1px solid #cbd5e1', borderRadius: '6px' }}
                />
              </label>
              <label style={{ display: 'grid', gap: '5px', color: '#44403c', fontSize: '12px', fontWeight: 700 }}>
                Số tiền góp (VNĐ)
                <input
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9.,]*"
                  required
                  value={investmentAmount ? formatCurrency(investmentAmount) : ''}
                  onChange={event => setInvestmentAmount(event.target.value.replace(/\D/g, ''))}
                  placeholder="Nhập số tiền..."
                  style={{ width: '100%', boxSizing: 'border-box', padding: '9px 10px', border: '1px solid #cbd5e1', borderRadius: '6px' }}
                />
              </label>
              <label style={{ display: 'grid', gap: '5px', color: '#44403c', fontSize: '12px', fontWeight: 700 }}>
                Người góp
                <input
                  type="text"
                  required
                  value={investmentContributor}
                  onChange={event => setInvestmentContributor(event.target.value)}
                  style={{ width: '100%', boxSizing: 'border-box', padding: '9px 10px', border: '1px solid #cbd5e1', borderRadius: '6px' }}
                />
              </label>
              <label style={{ display: 'grid', gap: '5px', color: '#44403c', fontSize: '12px', fontWeight: 700 }}>
                Ghi chú
                <input
                  type="text"
                  value={investmentNote}
                  onChange={event => setInvestmentNote(event.target.value)}
                  placeholder="Ghi chú (không bắt buộc)"
                  style={{ width: '100%', boxSizing: 'border-box', padding: '9px 10px', border: '1px solid #cbd5e1', borderRadius: '6px' }}
                />
              </label>
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', gridColumn: '1 / -1' }}>
                <button type="submit" style={{ padding: '9px 14px', border: 'none', borderRadius: '6px', backgroundColor: '#b45309', color: '#fff', fontWeight: 700, cursor: 'pointer' }}>
                  {editingInvestmentId ? 'Lưu thay đổi' : 'Thêm vốn đầu tư'}
                </button>
                {editingInvestmentId && (
                  <button type="button" onClick={resetInvestmentForm} style={{ padding: '9px 14px', border: '1px solid #cbd5e1', borderRadius: '6px', backgroundColor: '#fff', color: '#334155', fontWeight: 700, cursor: 'pointer' }}>
                    Hủy sửa
                  </button>
                )}
              </div>
              {investmentError && <p role="alert" style={{ gridColumn: '1 / -1', margin: 0, color: '#b91c1c', fontSize: '13px', fontWeight: 700 }}>{investmentError}</p>}
            </form>
          )}

          <div style={{ display: 'flex', alignItems: 'end', gap: '10px', flexWrap: 'wrap', marginBottom: '12px' }}>
            <label style={{ display: 'grid', gap: '4px', color: '#57534e', fontSize: '11px', fontWeight: 700 }}>
              Từ ngày
              <input type="date" value={investmentFromDate} onChange={event => setInvestmentFromDate(event.target.value)} style={{ padding: '7px 8px', border: '1px solid #cbd5e1', borderRadius: '6px', backgroundColor: '#fff' }} />
            </label>
            <label style={{ display: 'grid', gap: '4px', color: '#57534e', fontSize: '11px', fontWeight: 700 }}>
              Đến ngày
              <input type="date" value={investmentToDate} onChange={event => setInvestmentToDate(event.target.value)} style={{ padding: '7px 8px', border: '1px solid #cbd5e1', borderRadius: '6px', backgroundColor: '#fff' }} />
            </label>
            <button type="button" onClick={() => { setInvestmentFromDate(''); setInvestmentToDate(''); }} style={{ padding: '8px 12px', border: '1px solid #cbd5e1', borderRadius: '6px', backgroundColor: '#fff', color: '#334155', fontWeight: 700, cursor: 'pointer' }}>
              Xóa lọc ngày
            </button>
            <button type="button" className="erp-excel-export-button" onClick={handleExportInvestments}>
              Xuất Excel
            </button>
          </div>

          <div className="w-full overflow-x-auto -webkit-overflow-scrolling-touch shadow-sm rounded-lg border border-gray-100 erp-table-scroll" style={{ overflowX: 'auto', backgroundColor: '#fff' }}>
            <ExcelExportTable style={{ borderCollapse: 'collapse', textAlign: 'left', width: '100%' }} className="min-w-[700px] divide-y divide-gray-200 text-sm">
              <thead style={{ backgroundColor: '#fef3c7', color: '#78350f' }}>
                <tr>
                  <th className="whitespace-nowrap" style={{ padding: '10px' }}>Ngày góp</th>
                  <th className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'right' }}>Số tiền (VNĐ)</th>
                  <th className="whitespace-nowrap" style={{ padding: '10px' }}>Người góp</th>
                  <th className="whitespace-nowrap" style={{ padding: '10px' }}>Ghi chú</th>
                  {hasPermission('manage_contracts') && <th className="whitespace-nowrap" style={{ padding: '10px' }}>Thao tác</th>}
                </tr>
              </thead>
              <tbody>
                {filteredInvestmentEntries.length === 0 ? (
                  <tr>
                    <td className="whitespace-nowrap" colSpan={hasPermission('manage_contracts') ? 5 : 4} style={{ padding: '24px', textAlign: 'center', color: '#64748b' }}>
                      {investmentEntries.length ? 'Không có bản ghi vốn đầu tư trong khoảng ngày đã chọn.' : 'Chưa có bản ghi vốn đầu tư trong phiên này.'}
                    </td>
                  </tr>
                ) : filteredInvestmentEntries.map(entry => (
                  <tr key={entry.id} style={{ borderTop: '1px solid #e2e8f0' }}>
                    <td className="whitespace-nowrap" style={{ padding: '10px' }}>{formatDateVN(entry.date)}</td>
                    <td className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'right', color: '#047857', fontWeight: 800 }}>{formatCurrency(entry.amount)} VNĐ</td>
                    <td className="whitespace-nowrap" style={{ padding: '10px' }}>{entry.contributor}</td>
                    <td style={{ padding: '10px', whiteSpace: 'pre-wrap' }}>{entry.note || '—'}</td>
                    {hasPermission('manage_contracts') && (
                      <td className="whitespace-nowrap" style={{ padding: '10px' }}>
                        <div style={{ display: 'flex', gap: '6px' }}>
                          <button type="button" onClick={() => startEditInvestment(entry)} style={{ padding: '5px 8px', border: '1px solid #bfdbfe', borderRadius: '5px', backgroundColor: '#eff6ff', color: '#1d4ed8', fontWeight: 700, cursor: 'pointer' }}>Sửa</button>
                          <button type="button" onClick={() => deleteInvestmentEntry(entry)} style={{ padding: '5px 8px', border: '1px solid #fecaca', borderRadius: '5px', backgroundColor: '#fef2f2', color: '#b91c1c', fontWeight: 700, cursor: 'pointer' }}>Xóa</button>
                        </div>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
              <tfoot style={{ backgroundColor: '#fffbeb', fontWeight: 800 }}>
                <tr>
                  <td className="whitespace-nowrap" style={{ padding: '11px' }}>Tổng cộng</td>
                  <td className="whitespace-nowrap" style={{ padding: '11px', textAlign: 'right', color: '#047857' }}>{formatCurrency(filteredInvestmentTotal)} VNĐ</td>
                  <td colSpan={hasPermission('manage_contracts') ? 3 : 2} style={{ padding: '11px', color: '#78716c' }}>{filteredInvestmentEntries.length} bản ghi trong khoảng lọc</td>
                </tr>
              </tfoot>
            </ExcelExportTable>
          </div>
        </section>
      )}

      {activeTab === 'FRAME_MGMT' && frameExportContract && (
        <div
          onClick={() => setFrameExportContract(null)}
          style={{ position: 'fixed', inset: 0, zIndex: 1100, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '20px', backgroundColor: 'rgba(15, 23, 42, 0.65)' }}
        >
          <section
            onClick={e => e.stopPropagation()}
            style={{ width: '100%', maxWidth: '900px', maxHeight: 'calc(100vh - 40px)', overflowY: 'auto', padding: '24px', borderRadius: '10px', backgroundColor: '#fff', boxShadow: '0 20px 50px rgba(15, 23, 42, 0.3)' }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', marginBottom: '18px' }}>
              <h3 style={{ margin: 0, fontSize: '20px', fontWeight: 'bold', color: '#0369a1' }}>📦 Xuất thêm khung theo đợt</h3>
              <button type="button" onClick={() => setFrameExportContract(null)} style={{ padding: '6px 12px', border: 'none', borderRadius: '5px', backgroundColor: '#e2e8f0', cursor: 'pointer', fontWeight: 'bold' }}>Đóng</button>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: '12px', padding: '14px', marginBottom: '18px', borderRadius: '8px', backgroundColor: '#f0f9ff', border: '1px solid #bae6fd' }}>
              <div><strong>Tên Tổ Đan:</strong> {frameExportContract.craftGroupLeader || '—'}</div>
              <div><strong>Mã Hàng:</strong> {frameExportContract.productCode || '—'}</div>
              <div><strong>Tên Hàng:</strong> {String(frameExportContract.productName || '').replace(` (${frameExportContract.summaryText || ''})`, '') || '—'}</div>
              <div><strong>Số HĐ Cty truy vết:</strong> {frameExportContract.parentContractNo || '—'}</div>
            </div>

            <section style={{ marginBottom: '18px' }}>
              <h4 style={{ margin: '0 0 10px', color: '#334155' }}>💰 Quản lý tiền cọc</h4>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: '10px', alignItems: 'end' }}>
                <div style={{ padding: '10px', borderRadius: '6px', backgroundColor: '#fff7ed', border: '1px solid #fed7aa' }}>
                  <div style={{ fontSize: '12px', color: '#9a3412' }}>Đã cọc lần 1</div>
                  <strong style={{ color: '#c2410c' }}>{formatCurrency(frameModalInitialDeposit)} VNĐ</strong>
                </div>
                <div>
                  <label style={{ display: 'block', marginBottom: '5px', fontSize: '12px', fontWeight: 'bold' }}>Tiền cọc đợt này (lần {frameModalDepositLogs.length + 2}):</label>
                  <input
                    type="text"
                    inputMode="decimal"
                    pattern="[0-9.,]*"
                    value={frameDepositAmount ? formatCurrency(frameDepositAmount) : ''}
                    onChange={e => setFrameDepositAmount(e.target.value.replace(/\D/g, ''))}
                    placeholder="Nhập tiền cọc..."
                    style={{ width: '100%', padding: '9px', border: '1px solid #cbd5e1', borderRadius: '6px', boxSizing: 'border-box' }}
                  />
                </div>
                <div>
                  <label style={{ display: 'block', marginBottom: '5px', fontSize: '12px', fontWeight: 'bold' }}>Phương thức:</label>
                  <select value={frameDepositMethod} onChange={e => setFrameDepositMethod(e.target.value as 'TIEN_MAT' | 'CHUYEN_KHOAN')} style={{ width: '100%', padding: '9px', border: '1px solid #cbd5e1', borderRadius: '6px', backgroundColor: '#fff' }}>
                    <option value="CHUYEN_KHOAN">Chuyển khoản</option>
                    <option value="TIEN_MAT">Tiền mặt</option>
                  </select>
                </div>
              </div>
              <div style={{ marginTop: '10px', fontSize: '12px', color: '#475569' }}>
                Tổng tiền cọc: <strong>{formatCurrency(frameModalInitialDeposit + frameModalLaterDeposits + (Number(frameDepositAmount) || 0))} VNĐ</strong>
                {frameModalDepositLogs.map((log, index) => (
                  <div key={log.id}>Lần cọc {index + 2}: {formatCurrency(log.amount)} VNĐ ({formatDateVN(log.depositDate)})</div>
                ))}
              </div>
            </section>

            <section style={{ marginBottom: '18px' }}>
              <h4 style={{ margin: '0 0 10px', color: '#334155' }}>📋 Lịch sử xuất khung</h4>
              <div style={{ maxHeight: '150px', overflowY: 'auto', padding: '10px', border: '1px solid #e2e8f0', borderRadius: '6px', backgroundColor: '#f8fafc' }}>
                {frameModalExportLogs.length > 0 ? frameModalExportLogs.map((log, index) => (
                  <div key={log.id} style={{ padding: '4px 0' }}>
                    Lần {index + 1}: đã nhận <strong>{formatCurrency(log.actualQty)} {String(frameExportContract.unit || 'Bộ').toLowerCase()}</strong>
                    {log.exportDate ? ` — ${formatDateVN(log.exportDate)}` : ''}
                    {log.note ? ` (${log.note})` : ''}
                  </div>
                )) : frameModalReceived > 0 ? (
                  <div>Đã ghi nhận trước đây: <strong>{formatCurrency(frameModalReceived)} {String(frameExportContract.unit || 'Bộ').toLowerCase()}</strong></div>
                ) : (
                  <div style={{ color: '#64748b', fontStyle: 'italic' }}>Chưa có lần xuất khung nào.</div>
                )}
                <strong>Tổng số lần đã nhận: {frameModalExportLogs.length || (frameModalReceived > 0 ? 1 : 0)}; tổng đã xuất: {formatCurrency(frameModalReceived)} {String(frameExportContract.unit || 'Bộ').toLowerCase()}</strong>
              </div>
            </section>

            {frameModalTotalQty > frameModalCapacity.available && (
              <div role="alert" style={{ marginBottom: '12px', padding: '10px 12px', border: '1px solid #fecaca', borderRadius: '6px', backgroundColor: '#fef2f2', color: '#b91c1c', fontSize: '12px', fontWeight: 700 }}>
                ⛔ Tổng giao khoán không được vượt khung Công ty đã nhận còn khả dụng: {formatCurrency(frameModalCapacity.available)}. Công ty đã nhận {formatCurrency(frameModalCapacity.received)}, đã giao cho hợp đồng khác {formatCurrency(frameModalCapacity.assignedToOtherContracts)}.
              </div>
            )}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: '10px', alignItems: 'end' }}>
              <div>
                <label style={{ display: 'block', marginBottom: '5px', fontSize: '12px', fontWeight: 'bold' }}>Tổng số lượng hợp đồng:</label>
                <input type="number" inputMode="numeric" pattern="[0-9]*" min={Math.max(frameModalContractQty, frameModalReceived)} max={frameModalCapacity.available} value={frameContractQty} onChange={e => setFrameContractQty(e.target.value)} style={{ width: '100%', padding: '9px', border: '1px solid #cbd5e1', borderRadius: '6px', boxSizing: 'border-box' }} />
                <small style={{ color: '#64748b' }}>Đã nhận từ Công ty: {formatCurrency(frameModalCapacity.received)}; đã giao khoán cho HĐ khác: {formatCurrency(frameModalCapacity.assignedToOtherContracts)}; còn khả dụng cho HĐ này: {formatCurrency(frameModalCapacity.available)}.</small>
              </div>
              <div>
                <label style={{ display: 'block', marginBottom: '5px', fontSize: '12px', fontWeight: 'bold' }}>Ngày xuất đợt này:</label>
                <input type="date" value={frameExportDate} onChange={e => setFrameExportDate(e.target.value)} style={{ width: '100%', padding: '9px', border: '1px solid #cbd5e1', borderRadius: '6px', boxSizing: 'border-box' }} />
              </div>
              <div>
                <label style={{ display: 'block', marginBottom: '5px', fontSize: '12px', fontWeight: 'bold' }}>Số lượng khung đợt này:</label>
                <input type="number" inputMode="numeric" pattern="[0-9]*" min="0" max={frameModalRemaining} value={frameExportQty} onChange={e => setFrameExportQty(e.target.value)} placeholder="Nhập số lượng xuất..." style={{ width: '100%', padding: '9px', border: '1px solid #cbd5e1', borderRadius: '6px', boxSizing: 'border-box' }} />
              </div>
            </div>
            <div style={{ marginTop: '10px', padding: '10px', borderRadius: '6px', backgroundColor: '#f0fdf4', color: '#166534', fontWeight: 'bold' }}>
              Đợt nhận thứ {frameModalExportLogs.length + 1} · Tổng đã xuất sau đợt này: {formatCurrency(frameModalReceived + (Number(frameExportQty) || 0))} · Còn thiếu: {formatCurrency(Math.max(0, frameModalRemaining - (Number(frameExportQty) || 0)))}
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '20px' }}>
              <button type="button" onClick={() => setFrameExportContract(null)} style={{ padding: '9px 14px', border: '1px solid #cbd5e1', borderRadius: '6px', backgroundColor: '#fff', cursor: 'pointer' }}>Hủy</button>
              <button type="button" onClick={saveFrameExportBatch} disabled={frameBatchExceedsCapacity} style={{ padding: '9px 14px', border: 'none', borderRadius: '6px', backgroundColor: frameBatchExceedsCapacity ? '#94a3b8' : '#0284c7', color: '#fff', fontWeight: 'bold', cursor: frameBatchExceedsCapacity ? 'not-allowed' : 'pointer' }}>💾 Lưu đợt</button>
            </div>
          </section>
        </div>
      )}

      {/* DANH SÁCH BẢNG HỢP ĐỒNG BÊN DƯỚI */}
      <div style={{ marginTop: '30px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', flexWrap: 'wrap', gap: '10px' }}>
          <div style={{ display: 'flex', gap: '8px' }}>
            {!isWarehouseUser && <button type="button" onClick={() => { setListTab('PARENT_LIST'); resetContractFilters(); }} style={{ padding: '8px 16px', fontWeight: 'bold', borderRadius: '6px 6px 0 0', border: '1px solid #cbd5e1', borderBottom: listTab === 'PARENT_LIST' ? '3px solid #2563eb' : '1px solid #cbd5e1', backgroundColor: listTab === 'PARENT_LIST' ? '#dbeafe' : '#f8fafc', color: listTab === 'PARENT_LIST' ? '#1e40af' : '#64748b', cursor: 'pointer' }}>
              🏢 HĐ CTY ({filteredParentContracts.length})
            </button>}
            <button type="button" onClick={() => { setListTab('SUB_LIST'); resetContractFilters(); }} style={{ padding: '8px 16px', fontWeight: 'bold', borderRadius: '6px 6px 0 0', border: '1px solid #cbd5e1', borderBottom: listTab === 'SUB_LIST' ? '3px solid #7c3aed' : '1px solid #cbd5e1', backgroundColor: listTab === 'SUB_LIST' ? '#f3e8ff' : '#f8fafc', color: listTab === 'SUB_LIST' ? '#6b21a8' : '#64748b', cursor: 'pointer' }}>
              🧺 HĐ TỔ ĐAN ({filteredSubContracts.length})
            </button>
          </div>
          <div style={{ display: 'flex', gap: '8px', alignItems: 'end', flexWrap: 'wrap' }}>
            <input
              type="search"
              aria-label="Lọc mã hàng"
              placeholder="Mã hàng"
              value={productCodeFilter}
              onChange={event => setProductCodeFilter(event.target.value)}
              style={{ padding: '6px 12px', borderRadius: '6px', border: '1px solid #cbd5e1', width: '120px' }}
            />
            <input type="text" placeholder="Tìm theo Mã hàng / HĐ..." value={searchKeyword} onChange={e => setSearchKeyword(e.target.value)} style={{ padding: '6px 12px', borderRadius: '6px', border: '1px solid #cbd5e1', width: '200px' }} />
            <label style={{ display: 'grid', gap: '3px', color: '#475569', fontSize: '11px', fontWeight: 700 }}>
              Từ ngày
              <input type="date" value={contractFromDate} onChange={event => setContractFromDate(event.target.value)} style={{ padding: '6px 8px', borderRadius: '6px', border: '1px solid #cbd5e1' }} />
            </label>
            <label style={{ display: 'grid', gap: '3px', color: '#475569', fontSize: '11px', fontWeight: 700 }}>
              Đến ngày
              <input type="date" value={contractToDate} onChange={event => setContractToDate(event.target.value)} style={{ padding: '6px 8px', borderRadius: '6px', border: '1px solid #cbd5e1' }} />
            </label>
            <button
              type="button"
              onClick={resetContractFilters}
              style={{ padding: '7px 12px', border: '1px solid #cbd5e1', borderRadius: '6px', backgroundColor: '#fff', color: '#334155', fontWeight: 700, cursor: 'pointer', whiteSpace: 'nowrap' }}
            >
              Đặt lại
            </button>
            <button
              type="button"
              className="erp-excel-export-button"
              onClick={handleExportContracts}
              aria-label="Xuất bảng này ra Excel (.xlsx)"
            >
              Xuất Excel
            </button>
          </div>
        </div>

        {listTab === 'PARENT_LIST' && !isWarehouseUser && (
          <>
            {/* GIAO DIỆN DẠNG THẺ (CARD) - TỰ ĐỘNG VỪA KHÍT 100% MÀN HÌNH ĐIỆN THOẠI */}
            {false && <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {filteredParentContracts.map((item: any) => {
                const tAmt = getParentContractGrossAmount(item);
                const depAmt = Number(item.requiredDeposit) || 0;
                const remAmt = Math.max(0, tAmt - depAmt);
                const targetQty = Number(item.quantity) || 0;
                const receivedQty = getParentReceivedTotal(item);
                const isQuantityComplete = targetQty > 0 && receivedQty >= targetQty;
                const isPaymentComplete = remAmt <= 0;
                const isContractComplete = isQuantityComplete && isPaymentComplete;
                const dueDate = String(item.dueDate || '').slice(0, 10);
                const dueMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dueDate);
                const dueLabel = dueMatch ? `${dueMatch[3]}/${dueMatch[2]}/${dueMatch[1]}` : '—';
                const today = new Date();
                today.setHours(0, 0, 0, 0);
                const parsedDueDate = dueMatch
                  ? new Date(Number(dueMatch[1]), Number(dueMatch[2]) - 1, Number(dueMatch[3]))
                  : null;
                const daysUntilDue = parsedDueDate
                  ? Math.ceil((parsedDueDate.getTime() - today.getTime()) / 86400000)
                  : null;
                const isOverdue = !isQuantityComplete && daysUntilDue !== null && daysUntilDue < 0;
                const isNearDue = !isQuantityComplete && daysUntilDue !== null && daysUntilDue >= 0 && daysUntilDue <= 3;
                const exportSummary = parentContractExportSummaries.get(String(item.id)) || {
                  good: 0,
                  defective: 0,
                  total: 0,
                  exportCount: 0
                };
                const settlement = item.completionSettlement;
                const contractMaterials = parentContractMaterialSummaries.get(String(item.id)) || [];

                return (
                  <div key={item.id} data-voice-row="true" style={{ background: '#fff', borderRadius: '10px', border: '1px solid #cbd5e1', padding: '12px', boxShadow: '0 2px 4px rgba(0,0,0,0.05)' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', borderBottom: '1px solid #f1f5f9', paddingBottom: '8px', marginBottom: '8px' }}>
                      <div>
                        <span style={{ fontSize: '15px', fontWeight: 'bold', color: '#7c3aed' }}>{item.productCode}</span>
                        <span style={{ marginLeft: '8px', fontSize: '13px', fontWeight: 'bold', color: '#1e40af' }}>{item.contractNo}</span>
                        <div style={{ fontSize: '13px', color: '#334155', marginTop: '2px', fontWeight: 600 }}>🏢 {item.companyName}</div>
                      </div>
                      <span style={{
                        display: 'inline-block',
                        padding: '4px 8px',
                        borderRadius: '999px',
                        backgroundColor: settlement || isContractComplete ? '#dcfce7' : '#ffedd5',
                        color: settlement || isContractComplete ? '#15803d' : '#c2410c',
                        fontSize: '11px',
                        fontWeight: 800,
                        whiteSpace: 'nowrap'
                      }}>
                        {settlement ? 'Đã hoàn thành' : isContractComplete ? 'Đã hoàn thành' : 'Chưa hoàn thành'}
                      </span>
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '8px', fontSize: '12px', marginBottom: '10px' }}>
                      <div style={{ background: '#f8fafc', padding: '6px', borderRadius: '6px' }}>
                        <span style={{ color: '#64748b' }}>SL Hợp Đồng:</span>
                        <div style={{ fontWeight: 'bold', color: '#0f172a' }}>{targetQty.toLocaleString()} {getUnitFromProductCode(String(item.productCode || '')) || item.unit || 'Bộ'}</div>
                      </div>
                      <div style={{ background: '#f8fafc', padding: '6px', borderRadius: '6px' }}>
                        <span style={{ color: '#64748b' }}>Đơn Giá Mã Hàng:</span>
                        <div style={{ fontWeight: 'bold', color: '#1e40af' }}>{formatCurrency(Number(item.unitPrice) || 0)} VNĐ</div>
                      </div>
                      <div style={{ background: '#f8fafc', padding: '6px', borderRadius: '6px' }}>
                        <span style={{ color: '#64748b' }}>Thuế GTGT:</span>
                        <div style={{ fontWeight: 'bold', color: '#334155' }}>{Number(item.vatRatePercent) > 0 ? `${Number(item.vatRatePercent).toLocaleString('vi-VN')}%` : '—'}</div>
                      </div>
                      <div style={{ gridColumn: '1 / -1', background: '#f8fafc', padding: '6px', borderRadius: '6px' }}>
                        <span style={{ color: '#64748b' }}>Ghi Chú HĐ:</span>
                        <div style={{ fontWeight: 600, color: '#334155' }}>{item.note || '—'}</div>
                      </div>
                      <div style={{ background: '#f8fafc', padding: '6px', borderRadius: '6px' }}>
                        <span style={{ color: '#64748b' }}>Đã Nhận / Giao:</span>
                        <div style={{ fontWeight: 'bold', color: isQuantityComplete ? '#15803d' : '#c2410c' }}>
                          {receivedQty.toLocaleString()} / {targetQty.toLocaleString()} = {targetQty > 0 ? `${Math.min(100, Math.round(receivedQty / targetQty * 100))}%` : '—'}
                        </div>
                      </div>
                      <div style={{ gridColumn: '1 / -1', background: '#f0fdf4', padding: '8px', borderRadius: '6px', border: '1px solid #bbf7d0' }}>
                        <span style={{ color: '#166534', fontWeight: 700 }}>Tổng Xuất Giao Cty:</span>
                        <div style={{ marginTop: '3px', fontWeight: 800, color: '#0f172a' }}>
                          <span style={{ color: '#15803d' }}>{exportSummary.good.toLocaleString('vi-VN')} đạt</span>
                          {' / '}
                          <span style={{ color: '#b91c1c' }}>{exportSummary.defective.toLocaleString('vi-VN')} loại</span>
                          {' = '}
                          {exportSummary.total.toLocaleString('vi-VN')} {getUnitFromProductCode(String(item.productCode || '')) || item.unit || 'Cái'}
                        </div>
                        <div style={{ marginTop: '3px', fontSize: '12px' }}>
                          {exportSummary.exportCount > 0 && <small style={{ display: 'block', color: '#64748b', marginTop: '2px' }}>{exportSummary.exportCount} đợt xuất</small>}
                        </div>
                      </div>
                      <div style={{ background: '#f8fafc', padding: '6px', borderRadius: '6px' }}>
                        <span style={{ color: '#64748b' }}>Thành Tiền:</span>
                        <div style={{ fontWeight: 'bold', color: '#15803d' }}>{tAmt > 0 ? `${formatCurrency(tAmt)} đ` : '—'}</div>
                      </div>
                      <div style={{ background: '#f8fafc', padding: '6px', borderRadius: '6px' }}>
                        <span style={{ color: '#64748b' }}>Còn Lại:</span>
                        <div style={{ fontWeight: '800', color: remAmt > 0 ? '#b91c1c' : '#15803d' }}>{formatCurrency(remAmt)} đ</div>
                      </div>
                      <div style={{ background: '#f8fafc', padding: '6px', borderRadius: '6px' }}>
                        <span style={{ color: '#64748b' }}>Tiền Cọc:</span>
                        <div style={{ fontWeight: 'bold', color: depAmt > 0 ? '#15803d' : '#64748b' }}>{depAmt > 0 ? `${formatCurrency(depAmt)} đ` : '—'}</div>
                      </div>
                      <div style={{ background: '#f8fafc', padding: '6px', borderRadius: '6px' }}>
                        <span style={{ color: '#64748b' }}>Hạn Giao:</span>
                        <div style={{ fontWeight: isOverdue || isNearDue ? 800 : 600, color: isOverdue ? '#b91c1c' : isNearDue ? '#c2410c' : '#334155' }}>
                          {dueLabel}
                          {(isOverdue || isNearDue) && (
                            <span style={{ display: 'block', fontSize: '10px' }}>
                              {isOverdue ? `(Trễ ${Math.abs(daysUntilDue || 0)}d)` : `(Còn ${daysUntilDue}d)`}
                            </span>
                          )}
                        </div>
                      </div>
                      {settlement && (
                        <>
                          <div style={{ background: '#f0fdf4', padding: '6px', borderRadius: '6px' }}>
                            <span style={{ color: '#166534' }}>Tiền thanh lý HĐ:</span>
                            <div style={{ fontWeight: 800, color: '#15803d' }}>{formatCurrency(settlement.settlementAmount)} đ</div>
                          </div>
                          <div style={{ background: settlement.discrepancy < 0 ? '#fef2f2' : '#f0fdf4', padding: '6px', borderRadius: '6px' }}>
                            <span style={{ color: settlement.discrepancy < 0 ? '#b91c1c' : '#166534' }}>Chênh lệch tiền:</span>
                            <div style={{ fontWeight: 800, color: settlement.discrepancy < 0 ? '#b91c1c' : '#15803d' }}>
                              {formatCurrency(settlement.discrepancy)} đ
                            </div>
                          </div>
                        </>
                      )}
                    </div>

                    {contractMaterials.length > 0 && (
                      <div style={{ marginBottom: '10px', padding: '8px', borderRadius: '6px', border: '1px solid #bfdbfe', backgroundColor: '#eff6ff' }}>
                        <span style={{ color: '#1e40af', fontWeight: 800, fontSize: '12px' }}>Nguyên Phụ Liệu HĐ:</span>
                        <div style={{ marginTop: '4px', display: 'grid', gap: '3px', color: '#334155', fontSize: '12px' }}>
                          {contractMaterials.map(material => (
                            <div key={`${material.name}-${material.unit}-${material.unitPrice}`} style={{ display: 'flex', justifyContent: 'space-between', gap: '8px' }}>
                              <span>{material.name}</span>
                              <strong style={{ color: '#1d4ed8', textAlign: 'right' }}>{material.quantity.toLocaleString('vi-VN')} {material.unit} (Đơn giá: {formatCurrency(material.unitPrice)} đ/{material.unit})</strong>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    <div style={{ display: 'flex', gap: '6px', borderTop: '1px solid #f1f5f9', paddingTop: '8px' }}>
                      <button
                        type="button"
                        style={{ flex: 1, padding: '7px 4px', borderRadius: '6px', backgroundColor: '#0284c7', color: '#fff', border: 'none', fontWeight: 'bold', fontSize: '11px', cursor: 'pointer' }}
                        onClick={() => {
                          const phone = String(item.zalo || item.phone || '').replace(/\D/g, '');
                          if (!phone) {
                            alert('Hợp đồng chưa có số điện thoại/Zalo của công ty.');
                            return;
                          }
                          window.open(`https://zalo.me/${phone}`, '_blank', 'noopener,noreferrer');
                        }}
                      >
                        📲 Zalo
                      </button>
                      <button
                        type="button"
                        style={{ flex: 1, padding: '7px 4px', borderRadius: '6px', backgroundColor: '#2563eb', color: '#fff', border: 'none', fontWeight: 'bold', fontSize: '11px', cursor: 'pointer' }}
                        onClick={() => handleEdit(item)}
                      >
                        ✏️ Sửa
                      </button>
                      {(settlement || hasPermission('manage_contracts')) && (
                        <button
                          type="button"
                          aria-label={`${settlement ? 'Đã hoàn thành xem đối soát' : 'Hoàn thành HĐ'} ${item.contractNo}`}
                          data-voice-label={`${settlement ? 'Xem đối soát' : 'Hoàn thành HĐ'} ${item.contractNo}`}
                          style={{ flex: 1, minWidth: '110px', padding: '7px 4px', borderRadius: '6px', backgroundColor: '#16a34a', color: '#fff', border: 'none', fontWeight: 'bold', fontSize: '11px', cursor: 'pointer' }}
                          onClick={() => openSettlementDialog(item)}
                        >
                          {settlement ? 'Đã hoàn thành (Xem đối soát)' : 'Hoàn thành HĐ'}
                        </button>
                      )}
                      {hasPermission('delete_contracts') && (
                        <button
                          type="button"
                          style={{ flex: 1, padding: '7px 4px', borderRadius: '6px', backgroundColor: '#dc2626', color: '#fff', border: 'none', fontWeight: 'bold', fontSize: '11px', cursor: 'pointer' }}
                          onClick={() => handleDelete(item)}
                        >
                          🗑️ Xóa
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>}

            {/* GIAO DIỆN DẠNG BẢNG */}
            <div
              className="w-full overflow-x-auto -webkit-overflow-scrolling-touch my-3 shadow-sm rounded-lg border border-gray-100 erp-table-scroll"
              role="region"
              aria-label="Danh sách hợp đồng công ty, cuộn ngang để xem đầy đủ"
              tabIndex={0}
              style={{ display: 'block', overflowX: 'auto', WebkitOverflowScrolling: 'touch' }}
            >
          <ExcelExportTable ref={contractTableRef} className="min-w-[800px] divide-y divide-gray-200 text-sm" style={{ borderCollapse: 'collapse' }} showExportButton={false}>
              <thead>
                <tr style={{ backgroundColor: '#eff6ff', borderBottom: '2px solid #93c5fd' }}>
                  <th className="whitespace-nowrap" style={{ padding: '10px' }}>Mã Hàng</th>
                  <th className="whitespace-nowrap" style={{ padding: '10px' }}>Số HĐ CTY</th>
                  <th className="whitespace-nowrap" style={{ padding: '10px' }}>Công Ty</th>
                  <th className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'right' }}>SL Hợp Đồng</th>
                  <th className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'right' }}>Đơn Giá Mã Hàng (VNĐ)</th>
                  <th className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'right' }}>Thuế GTGT (%)</th>
                  <th className="whitespace-nowrap" style={{ padding: '10px' }}>Ghi Chú HĐ</th>
                  <th className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'right' }}>Đã Nhận / Đã Giao</th>
                  <th className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'right' }}>Tổng Xuất Cty (Đạt / Loại)</th>
                  <th className="whitespace-nowrap" style={{ padding: '10px' }}>Nguyên Phụ Liệu HĐ</th>
                  <th className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'right' }}>Tiền Cọc Đã Nhận</th>
                  <th className="whitespace-nowrap" style={{ padding: '10px' }}>Ngày Nhận Cọc</th>
                  <th className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'right' }}>Thành Tiền (gồm VAT)</th>
                  <th className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'right' }}>Còn Lại Thanh Toán</th>
                  <th className="whitespace-nowrap" style={{ padding: '10px' }}>Hạn Giao Hàng</th>
                  <th className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'right' }}>Tiền Thanh Lý HĐ</th>
                  <th className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'right' }}>Chênh Lệch Tiền</th>
                  <th className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'center' }}>Trạng Thái</th>
                  <th className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'center' }}>Ảnh HĐ / Hàng Hóa</th>
                  <th className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'center' }}>Thao tác</th>
                </tr>
              </thead>
              <tbody>
                {filteredParentContracts.map((item: any) => {
                  const tAmt = getParentContractGrossAmount(item);
                  const depAmt = Number(item.requiredDeposit) || 0;
                  const remAmt = Math.max(0, tAmt - depAmt);
                  const targetQty = Number(item.quantity) || 0;
                  const receivedQty = getParentReceivedTotal(item);
                  const isQuantityComplete = targetQty > 0 && receivedQty >= targetQty;
                  const isPaymentComplete = remAmt <= 0;
                  const isContractComplete = isQuantityComplete && isPaymentComplete;
                  const dueDate = String(item.dueDate || '').slice(0, 10);
                  const dueMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dueDate);
                  const dueLabel = dueMatch ? `${dueMatch[3]}/${dueMatch[2]}/${dueMatch[1]}` : '—';
                  const today = new Date();
                  today.setHours(0, 0, 0, 0);
                  const parsedDueDate = dueMatch
                    ? new Date(Number(dueMatch[1]), Number(dueMatch[2]) - 1, Number(dueMatch[3]))
                    : null;
                  const daysUntilDue = parsedDueDate
                    ? Math.ceil((parsedDueDate.getTime() - today.getTime()) / 86400000)
                    : null;
                  const isOverdue = !isQuantityComplete && daysUntilDue !== null && daysUntilDue < 0;
                  const isNearDue = !isQuantityComplete && daysUntilDue !== null && daysUntilDue >= 0 && daysUntilDue <= 3;

                  const exportSummary = parentContractExportSummaries.get(String(item.id)) || {
                    good: 0,
                    defective: 0,
                    total: 0,
                    exportCount: 0
                  };
                  const settlement = item.completionSettlement;
                  const contractMaterials = parentContractMaterialSummaries.get(String(item.id)) || [];
                  const contractProduct = productItems.find(product =>
                    String(product.code || product.id).trim().toLocaleLowerCase('vi') ===
                    String(item.productCode || '').trim().toLocaleLowerCase('vi')
                  );

                  return (
                    <tr key={item.id} data-voice-row="true" style={{ borderBottom: '1px solid #e2e8f0' }}>
                      <td className="whitespace-nowrap" style={{ padding: '10px', fontWeight: 'bold', color: '#7c3aed' }}>{item.productCode}</td>
                      <td className="whitespace-nowrap" style={{ padding: '10px', fontWeight: 'bold', color: '#1e40af' }}>{item.contractNo}</td>
                      <td className="whitespace-nowrap" style={{ padding: '10px', fontWeight: '600' }}>{item.companyName}</td>
                      <td className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'right', whiteSpace: 'nowrap' }}>{targetQty.toLocaleString()} {getUnitFromProductCode(String(item.productCode || '')) || item.unit || 'Bộ'}</td>
                      <td className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'right', whiteSpace: 'nowrap' }}>{formatCurrency(Number(item.unitPrice) || 0)} đ</td>
                      <td className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'right' }}>{Number(item.vatRatePercent) > 0 ? `${Number(item.vatRatePercent).toLocaleString('vi-VN')}%` : '—'}</td>
                      <td style={{ padding: '10px', minWidth: '140px' }}>{item.note || '—'}</td>
                      <td className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                        <strong style={{ color: isQuantityComplete ? '#15803d' : '#c2410c' }}>
                          {receivedQty.toLocaleString()} / {targetQty.toLocaleString()} = {targetQty > 0 ? `${Math.min(100, Math.round(receivedQty / targetQty * 100))}%` : '—'}
                        </strong>
                      </td>
                      <td className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                        <div style={{ marginTop: '3px', fontSize: '12px' }}>
                          <span style={{ color: '#15803d', fontWeight: 700 }}>{exportSummary.good.toLocaleString('vi-VN')} đạt</span>
                          {' / '}
                          <span style={{ color: '#b91c1c', fontWeight: 700 }}>{exportSummary.defective.toLocaleString('vi-VN')} loại</span>
                          {' = '}
                          <strong style={{ color: '#1e293b' }}>{exportSummary.total.toLocaleString('vi-VN')} {getUnitFromProductCode(String(item.productCode || '')) || item.unit || 'Cái'}</strong>
                        </div>
                        {exportSummary.exportCount > 0 && <small style={{ display: 'block', color: '#64748b', marginTop: '2px' }}>{exportSummary.exportCount} đợt xuất</small>}
                      </td>
                      <td className="whitespace-nowrap" style={{ padding: '10px' }}>
                        {contractMaterials.length > 0 ? contractMaterials.map(material => (
                          <div key={`${material.name}-${material.unit}-${material.unitPrice}`} style={{ color: '#334155', fontSize: '12px', lineHeight: 1.6 }}>
                            {material.name}: <strong style={{ color: '#1d4ed8' }}>{material.quantity.toLocaleString('vi-VN')} {material.unit} (Đơn giá: {formatCurrency(material.unitPrice)} đ/{material.unit})</strong>
                          </div>
                        )) : <span style={{ color: '#94a3b8' }}>—</span>}
                      </td>
                      <td className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'right', whiteSpace: 'nowrap', fontWeight: 700, color: depAmt > 0 ? '#15803d' : '#64748b' }}>
                        {depAmt > 0 ? `${formatCurrency(depAmt)} đ` : '—'}
                      </td>
                      <td className="whitespace-nowrap" style={{ padding: '10px', whiteSpace: 'nowrap', fontWeight: 600, color: '#047857' }}>
                        {getParentDepositDate(item) || '—'}
                      </td>
                      <td className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'right', fontWeight: 'bold', color: '#15803d' }}>
                        {tAmt > 0 ? `${formatCurrency(tAmt)} VNĐ` : '—'}
                      </td>
                      <td className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'right', whiteSpace: 'nowrap', fontWeight: 800, color: remAmt > 0 ? '#b91c1c' : '#15803d' }}>
                        {formatCurrency(remAmt)} đ
                      </td>
                      <td className="whitespace-nowrap" style={{ padding: '10px', whiteSpace: 'nowrap' }}>
                        <span style={{
                          color: isOverdue ? '#b91c1c' : isNearDue ? '#c2410c' : '#334155',
                          fontWeight: isOverdue || isNearDue ? 800 : 600
                        }}>
                          {dueLabel}
                        </span>
                        {(isOverdue || isNearDue) && (
                          <div style={{ marginTop: '3px', color: isOverdue ? '#b91c1c' : '#c2410c', fontSize: '11px', fontWeight: 700 }}>
                            {isOverdue ? `Trễ ${Math.abs(daysUntilDue || 0)} ngày` : daysUntilDue === 0 ? 'Đến hạn hôm nay' : `Còn ${daysUntilDue} ngày`}
                          </div>
                        )}
                      </td>
                      <td className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'right', whiteSpace: 'nowrap', fontWeight: 700, color: settlement ? '#15803d' : '#64748b' }}>
                      {settlement ? `${formatCurrency(settlement.settlementAmount)} đ` : '—'}
                      </td>
                      <td className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'right', whiteSpace: 'nowrap', fontWeight: 800, color: !settlement ? '#64748b' : settlement.discrepancy < 0 ? '#b91c1c' : '#15803d' }}>
                      {settlement ? `${formatCurrency(settlement.discrepancy)} đ` : '—'}
                      </td>
                      <td className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'center' }}>
                        <span style={{
                          display: 'inline-block',
                          padding: '5px 8px',
                          borderRadius: '999px',
                          backgroundColor: settlement || isContractComplete ? '#dcfce7' : '#ffedd5',
                          color: settlement || isContractComplete ? '#15803d' : '#c2410c',
                          fontSize: '11px',
                          fontWeight: 800,
                          whiteSpace: 'nowrap'
                        }}>
                          {settlement ? 'Đã hoàn thành' : isContractComplete ? 'Đã thanh toán đủ / Hoàn thành' : 'Chưa thanh toán đủ'}
                        </span>
                      </td>
                      <td className="whitespace-nowrap" style={{ padding: '6px 10px', textAlign: 'center' }}>
                        <ContractListImage
                          contract={item}
                          product={contractProduct}
                          onSaveRotation={handleSaveListContractImageRotation}
                        />
                      </td>
                      <td className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'center', whiteSpace: 'nowrap' }}>
                        <div className="slip-action-buttons" style={{ flexWrap: 'nowrap' }}>
                          <button
                            type="button"
                            className="slip-action-button slip-action-zalo"
                            onClick={() => {
                              const phone = String(item.zalo || item.phone || '').replace(/\D/g, '');
                              if (!phone) {
                                alert('Hợp đồng chưa có số điện thoại/Zalo của công ty.');
                                return;
                              }
                              window.open(`https://zalo.me/${phone}`, '_blank', 'noopener,noreferrer');
                            }}
                          >
                            📲 Gửi Zalo
                          </button>
                          {(settlement || hasPermission('manage_contracts')) && (
                            <button
                              type="button"
                              className="slip-action-button"
                              aria-label={`${settlement ? 'Đã hoàn thành xem đối soát' : 'Hoàn thành HĐ'} ${item.contractNo}`}
                              data-voice-label={`${settlement ? 'Xem đối soát' : 'Hoàn thành HĐ'} ${item.contractNo}`}
                              onClick={() => openSettlementDialog(item)}
                              style={{ backgroundColor: '#16a34a', color: '#fff' }}
                            >
                              {settlement ? 'Đã hoàn thành (Xem đối soát)' : 'Hoàn thành HĐ'}
                            </button>
                          )}
                          <button type="button" className="slip-action-button slip-action-edit" onClick={() => handleEdit(item)}>✏️ Sửa</button>
                          {hasPermission('delete_contracts') && <button type="button" className="slip-action-button slip-action-delete" onClick={() => handleDelete(item)}>🗑️ Xóa</button>}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr style={{ borderTop: '2px solid #93c5fd', backgroundColor: '#eff6ff', fontWeight: 800 }}>
                  <td style={{ padding: '10px' }}>Tổng cộng</td>
                  <td />
                  <td />
                  <td style={{ padding: '10px', textAlign: 'right' }}>{formatCurrency(parentContractListTotals.quantity)}</td>
                  <td />
                  <td />
                  <td />
                  <td />
                  <td />
                  <td />
                  <td style={{ padding: '10px', textAlign: 'right' }}>{formatCurrency(filteredParentContracts.reduce((sum: number, item: any) => sum + getReceivedDeposit(item), 0))} đ</td>
                  <td />
                  <td style={{ padding: '10px', textAlign: 'right' }}>{formatCurrency(parentContractListTotals.amount)} đ</td>
                  <td style={{ padding: '10px', textAlign: 'right' }}>{formatCurrency(parentContractListTotals.remaining)} đ</td>
                  <td />
                  <td style={{ padding: '10px', textAlign: 'right' }}>{formatCurrency(parentContractListTotals.received)} đ</td>
                  <td />
                  <td />
                  <td />
                  <td />
                </tr>
              </tfoot>
            </ExcelExportTable>
          </div>
        </>
        )}

        {listTab === 'SUB_LIST' && (
          <>
            {/* GIAO DIỆN DẠNG THẺ (CARD) - TỰ ĐỘNG VỪA KHÍT 100% MÀN HÌNH ĐIỆN THOẠI */}
            {false && <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {filteredSubContracts.map((item: any) => {
                const grossIssued = getFrameReceiptTotal(item);
                const returnedFrames = getReturnedFrameTotal(item);
                const itemRec = Math.max(0, grossIssued - returnedFrames);
                const itemTarget = Number(item.quantity) || 0;
                const itemRemain = Math.max(0, itemTarget - itemRec);
                const issueComplete = itemTarget > 0 && itemRec >= itemTarget;
                const depositLogs = Array.isArray(item.depositLogs) ? item.depositLogs : [];
                const laterDeposits = depositLogs.reduce(
                  (sum: number, log: DepositLog) => sum + (Number(log.amount) || 0),
                  0
                );
                const depositReceived = item.initialRequiredDeposit !== undefined
                  ? (Number(item.initialRequiredDeposit) || 0) + laterDeposits
                  : Math.max(Number(item.requiredDeposit) || 0, laterDeposits);
                const completionRatio = itemTarget > 0
                  ? Math.min(1, itemRec / itemTarget)
                  : 0;
                const contractTotal = Number(item.totalAmount) > 0
                  ? Number(item.totalAmount)
                  : itemTarget * (Number(item.unitPrice) || 0);
                const issuedMaterialTotal = (Array.isArray(item.accompanyingMaterials)
                  ? item.accompanyingMaterials
                  : []).reduce((sum: number, material: AccompanyingMaterial) => {
                  const quantity = Number(material.quantity) || 0;
                  const unitPrice = Number(material.unitPrice) || 0;
                  const amount = Number(material.amount) > 0
                    ? Number(material.amount)
                    : quantity * unitPrice;
                  return sum + amount;
                }, 0);
                const remainingPayment = Math.max(
                  0,
                  contractTotal * completionRatio -
                    depositReceived -
                    issuedMaterialTotal * completionRatio
                );
                const paymentComplete = issueComplete && remainingPayment <= 0;
                const dueDate = String(item.dueDate || '').slice(0, 10);
                const dueMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dueDate);
                const dueLabel = dueMatch ? `${dueMatch[3]}/${dueMatch[2]}/${dueMatch[1]}` : '—';
                const today = new Date();
                today.setHours(0, 0, 0, 0);
                const parsedDueDate = dueMatch
                  ? new Date(Number(dueMatch[1]), Number(dueMatch[2]) - 1, Number(dueMatch[3]))
                  : null;
                const daysUntilDue = parsedDueDate
                  ? Math.ceil((parsedDueDate.getTime() - today.getTime()) / 86400000)
                  : null;
                const isKnittingComplete = issueComplete;
                const deadlineWarning = !isKnittingComplete && daysUntilDue !== null && daysUntilDue <= 3;

                return (
                  <div key={item.id} style={{ background: '#fff', borderRadius: '10px', border: '1px solid #d8b4fe', padding: '12px', boxShadow: '0 2px 4px rgba(0,0,0,0.05)' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', borderBottom: '1px solid #f3e8ff', paddingBottom: '8px', marginBottom: '8px' }}>
                      <div>
                        <span style={{ fontSize: '15px', fontWeight: 'bold', color: '#7c3aed' }}>{item.productCode}</span>
                        {item.parentContractNo && <span style={{ marginLeft: '6px', fontSize: '12px', fontWeight: 'bold', color: '#1e40af' }}>({item.parentContractNo})</span>}
                        <div style={{ fontSize: '13px', color: '#6b21a8', marginTop: '2px', fontWeight: 700 }}>🧺 Tổ: {item.craftGroupLeader}</div>
                      </div>
                      {!isWarehouseUser && (
                        <span style={{
                          display: 'inline-block',
                          padding: '4px 8px',
                          borderRadius: '999px',
                          backgroundColor: paymentComplete ? '#dcfce7' : '#ffedd5',
                          color: paymentComplete ? '#15803d' : '#c2410c',
                          fontSize: '11px',
                          fontWeight: 800,
                          whiteSpace: 'nowrap'
                        }}>
                          {paymentComplete ? 'Đã thanh toán đủ' : 'Chưa thanh toán đủ'}
                        </span>
                      )}
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '8px', fontSize: '12px', marginBottom: '10px' }}>
                      <div style={{ background: '#faf5ff', padding: '6px', borderRadius: '6px' }}>
                        <span style={{ color: '#64748b' }}>SL Hợp Đồng:</span>
                        <div style={{ fontWeight: 'bold', color: '#b45309' }}>{itemTarget.toLocaleString()}</div>
                      </div>
                      {!isWarehouseUser && (
                        <>
                          <div style={{ background: '#faf5ff', padding: '6px', borderRadius: '6px' }}>
                            <span style={{ color: '#64748b' }}>Đơn Giá Mã Hàng:</span>
                            <div style={{ fontWeight: 'bold', color: '#1e40af' }}>{formatCurrency(Number(item.unitPrice) || 0)} VNĐ</div>
                          </div>
                          <div style={{ background: '#faf5ff', padding: '6px', borderRadius: '6px' }}>
                            <span style={{ color: '#64748b' }}>Thuế GTGT:</span>
                            <div style={{ fontWeight: 'bold', color: '#334155' }}>{Number(item.vatRatePercent) > 0 ? `${Number(item.vatRatePercent).toLocaleString('vi-VN')}%` : '—'}</div>
                          </div>
                          <div style={{ background: '#faf5ff', padding: '6px', borderRadius: '6px' }}>
                            <span style={{ color: '#64748b' }}>Thành Tiền:</span>
                            <div style={{ fontWeight: 'bold', color: '#15803d' }}>{formatCurrency(contractTotal)} VNĐ</div>
                          </div>
                          <div style={{ background: '#faf5ff', padding: '6px', borderRadius: '6px' }}>
                            <span style={{ color: '#64748b' }}>Ghi Chú HĐ:</span>
                            <div style={{ fontWeight: 600, color: '#334155' }}>{item.note || '—'}</div>
                          </div>
                          <div style={{ gridColumn: '1 / -1', background: '#faf5ff', padding: '6px', borderRadius: '6px' }}>
                            <span style={{ color: '#64748b' }}>Nguyên Phụ Liệu HĐ:</span>
                            <div style={{ marginTop: '3px', display: 'grid', gap: '3px' }}>
                              {(Array.isArray(item.accompanyingMaterials) ? item.accompanyingMaterials : []).map((material: AccompanyingMaterial, index: number) => (
                                <div key={`${material.materialId}-${index}`}>
                                  {material.materialName || material.materialCode}: {Number(material.quantity).toLocaleString('vi-VN')} {material.unit} (Đơn giá: {formatCurrency(Number(material.unitPrice) || 0)} đ/{material.unit})
                                </div>
                              ))}
                              {(!Array.isArray(item.accompanyingMaterials) || item.accompanyingMaterials.length === 0) && '—'}
                            </div>
                          </div>
                        </>
                      )}
                      <div style={{ background: '#faf5ff', padding: '6px', borderRadius: '6px' }}>
                        <span style={{ color: '#64748b' }}>Đang ở tổ / Khung phát:</span>
                        <div style={{ fontWeight: 'bold', color: issueComplete ? '#15803d' : '#c2410c' }}>
                          {itemRec.toLocaleString()} / {grossIssued.toLocaleString()} = {grossIssued > 0 ? `${Math.min(100, Math.round(itemRec / grossIssued * 100))}%` : '—'}
                        </div>
                      </div>
                      <div style={{ background: '#faf5ff', padding: '6px', borderRadius: '6px' }}>
                        <span style={{ color: '#64748b' }}>Còn lại:</span>
                        <div style={{ fontWeight: 'bold', color: '#2563eb' }}>{itemRemain.toLocaleString()}</div>
                      </div>
                      <div style={{ background: '#faf5ff', padding: '6px', borderRadius: '6px' }}>
                        <span style={{ color: '#64748b' }}>Hạn Đan:</span>
                        <div style={{ fontWeight: deadlineWarning ? 800 : 600, color: deadlineWarning ? '#b91c1c' : '#334155' }}>
                          {dueLabel}
                        </div>
                      </div>
                      {!isWarehouseUser && (
                        <>
                          <div style={{ background: '#faf5ff', padding: '6px', borderRadius: '6px' }}>
                            <span style={{ color: '#64748b' }}>Tiền Cọc:</span>
                            <div style={{ fontWeight: 'bold', color: depositReceived > 0 ? '#15803d' : '#64748b' }}>
                              {depositReceived > 0 ? `${formatCurrency(depositReceived)} đ` : '—'}
                            </div>
                          </div>
                          <div style={{ background: '#faf5ff', padding: '6px', borderRadius: '6px' }}>
                            <span style={{ color: '#64748b' }}>Còn lại thanh toán:</span>
                            <div style={{ fontWeight: '800', color: remainingPayment > 0 ? '#b91c1c' : '#15803d' }}>
                              {formatCurrency(remainingPayment)} đ
                            </div>
                          </div>
                        </>
                      )}
                    </div>

                    {!isWarehouseUser && (
                      <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', borderTop: '1px solid #f3e8ff', paddingTop: '8px' }}>
                        <button
                          type="button"
                          style={{ flex: 1, minWidth: '70px', padding: '7px 4px', borderRadius: '6px', backgroundColor: '#0284c7', color: '#fff', border: 'none', fontWeight: 'bold', fontSize: '11px', cursor: 'pointer' }}
                          onClick={() => handleOpenSubContractSlip(item)}
                        >
                          📲 Zalo
                        </button>
                        <button
                          type="button"
                          style={{ flex: 1, minWidth: '55px', padding: '7px 4px', borderRadius: '6px', backgroundColor: '#2563eb', color: '#fff', border: 'none', fontWeight: 'bold', fontSize: '11px', cursor: 'pointer' }}
                          onClick={() => handleEdit(item)}
                        >
                          ✏️ Sửa
                        </button>
                        {hasPermission('delete_contracts') && (
                          <button
                            type="button"
                            style={{ flex: 1, minWidth: '55px', padding: '7px 4px', borderRadius: '6px', backgroundColor: '#dc2626', color: '#fff', border: 'none', fontWeight: 'bold', fontSize: '11px', cursor: 'pointer' }}
                            onClick={() => handleDelete(item)}
                          >
                            🗑️ Xóa
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            setActiveTab('FRAME_MGMT');
                            openFrameExportModal(item);
                          }}
                          disabled={itemTarget > 0 && itemRec >= itemTarget}
                          style={{
                            width: '100%',
                            marginTop: '4px',
                            padding: '7px 6px',
                            border: 0,
                            borderRadius: '6px',
                            backgroundColor: itemTarget > 0 && itemRec >= itemTarget ? '#e2e8f0' : '#0284c7',
                            color: itemTarget > 0 && itemRec >= itemTarget ? '#94a3b8' : '#fff',
                            fontWeight: 700,
                            fontSize: '11px',
                            cursor: itemTarget > 0 && itemRec >= itemTarget ? 'not-allowed' : 'pointer'
                          }}
                        >
                          📦 Xuất Khung Tiếp Theo
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>}

            {/* GIAO DIỆN DẠNG BẢNG (TABLE) */}
            <div className="w-full overflow-x-auto -webkit-overflow-scrolling-touch my-3 shadow-sm rounded-lg border border-gray-100 erp-table-scroll" style={{ display: 'block', overflowX: 'auto', WebkitOverflowScrolling: 'touch' }}>
  <ExcelExportTable ref={contractTableRef} style={{ borderCollapse: 'collapse', textAlign: 'left' }} className="min-w-[800px] divide-y divide-gray-200 text-sm" showExportButton={false}>
              <thead>
                <tr style={{ backgroundColor: '#faf5ff', borderBottom: '2px solid #d8b4fe' }}>
                  <th className="whitespace-nowrap" style={{ padding: '10px' }}>Mã Hàng</th>
                  <th className="whitespace-nowrap" style={{ padding: '10px' }}>Truy Vết HĐ Cty</th>
                  <th className="whitespace-nowrap" style={{ padding: '10px' }}>Tổ Đan</th>
                  <th className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'right' }}>SL Hợp Đồng</th>
                  {!isWarehouseUser && <>
                    <th className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'right' }}>Đơn Giá Mã Hàng (VNĐ)</th>
                    <th className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'right' }}>Thuế GTGT (%)</th>
                    <th className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'right' }}>Thành Tiền (VNĐ)</th>
                    <th className="whitespace-nowrap" style={{ padding: '10px' }}>Ghi Chú HĐ</th>
                  </>}
                  <th className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'right' }}>Đang Ở Tổ</th>
                  <th className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'right' }}>Đang Ở Tổ / Tổng Khung Phát</th>
                  <th className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'right' }}>Còn Lại</th>
                  {!isWarehouseUser && <>
                    <th className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'right' }}>Tiền Cọc Đã Nhận</th>
                    <th className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'right' }}>Còn Lại Thanh Toán</th>
                    <th className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'center' }}>Trạng Thái Thanh Toán</th>
                  </>}
                  <th className="whitespace-nowrap" style={{ padding: '10px' }}>Hạn Đan</th>
                  <th className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'center' }}>Ảnh HĐ / Hàng Hóa</th>
                  {!isWarehouseUser && <th className="whitespace-nowrap" style={{ padding: '10px' }}>Nguyên Phụ Liệu Kèm Theo</th>}
                  {!isWarehouseUser && <th className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'center' }}>Thao tác</th>}
                </tr>
              </thead>
              <tbody>
                {filteredSubContracts.map((item: any) => {
                  const grossIssued = getFrameReceiptTotal(item);
                  const returnedFrames = getReturnedFrameTotal(item);
                  const itemRec = Math.max(0, grossIssued - returnedFrames);
                  const itemTarget = Number(item.quantity) || 0;
                  const itemRemain = Math.max(0, itemTarget - itemRec);
                  const issueComplete = itemTarget > 0 && itemRec >= itemTarget;
                  const depositLogs = Array.isArray(item.depositLogs) ? item.depositLogs : [];
                  const laterDeposits = depositLogs.reduce(
                    (sum: number, log: DepositLog) => sum + (Number(log.amount) || 0),
                    0
                  );
                  const depositReceived = item.initialRequiredDeposit !== undefined
                    ? (Number(item.initialRequiredDeposit) || 0) + laterDeposits
                    : Math.max(Number(item.requiredDeposit) || 0, laterDeposits);
                  const completionRatio = itemTarget > 0
                    ? Math.min(1, itemRec / itemTarget)
                    : 0;
                  const contractTotal = Number(item.totalAmount) > 0
                    ? Number(item.totalAmount)
                    : itemTarget * (Number(item.unitPrice) || 0);
                  const issuedMaterialTotal = (Array.isArray(item.accompanyingMaterials)
                    ? item.accompanyingMaterials
                    : []).reduce((sum: number, material: AccompanyingMaterial) => {
                    const quantity = Number(material.quantity) || 0;
                    const unitPrice = Number(material.unitPrice) || 0;
                    const amount = Number(material.amount) > 0
                      ? Number(material.amount)
                      : quantity * unitPrice;
                    return sum + amount;
                  }, 0);
                  const remainingPayment = Math.max(
                    0,
                    contractTotal * completionRatio -
                      depositReceived -
                      issuedMaterialTotal * completionRatio
                  );
                  const paymentComplete = issueComplete && remainingPayment <= 0;
                  const dueDate = String(item.dueDate || '').slice(0, 10);
                  const dueMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dueDate);
                  const dueLabel = dueMatch ? `${dueMatch[3]}/${dueMatch[2]}/${dueMatch[1]}` : '—';
                  const today = new Date();
                  today.setHours(0, 0, 0, 0);
                  const parsedDueDate = dueMatch
                    ? new Date(Number(dueMatch[1]), Number(dueMatch[2]) - 1, Number(dueMatch[3]))
                    : null;
                  const daysUntilDue = parsedDueDate
                    ? Math.ceil((parsedDueDate.getTime() - today.getTime()) / 86400000)
                    : null;
                  const isKnittingComplete = issueComplete;
                  const deadlineWarning = !isKnittingComplete && daysUntilDue !== null && daysUntilDue <= 3;
                  const contractProduct = productItems.find(product =>
                    String(product.code || product.id).trim().toLocaleLowerCase('vi') ===
                    String(item.productCode || '').trim().toLocaleLowerCase('vi')
                  );
                  return (
                    <tr key={item.id} style={{ borderBottom: '1px solid #e2e8f0' }}>
                      <td className="whitespace-nowrap" style={{ padding: '10px', fontWeight: 'bold', color: '#7c3aed' }}>{item.productCode}</td>
                      <td className="whitespace-nowrap" style={{ padding: '10px', fontWeight: 'bold', color: '#1e40af' }}>{item.parentContractNo || '—'}</td>
                      <td className="whitespace-nowrap" style={{ padding: '10px', fontWeight: 'bold' }}>{item.craftGroupLeader}</td>
                      <td className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'right', fontWeight: 'bold', color: '#b45309' }}>{itemTarget.toLocaleString()}</td>
                      {!isWarehouseUser && <>
                        <td className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'right' }}>{formatCurrency(Number(item.unitPrice) || 0)} đ</td>
                        <td className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'right' }}>{Number(item.vatRatePercent) > 0 ? `${Number(item.vatRatePercent).toLocaleString('vi-VN')}%` : '—'}</td>
                        <td className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'right', fontWeight: 700 }}>{formatCurrency(contractTotal)} đ</td>
                        <td style={{ padding: '10px', minWidth: '140px' }}>{item.note || '—'}</td>
                      </>}
                      <td className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'right', fontWeight: 'bold', color: '#059669' }}>{itemRec.toLocaleString()}</td>
                      <td className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'right' }}>
                        <strong style={{ color: issueComplete ? '#15803d' : '#c2410c' }}>
                          {itemRec.toLocaleString()} / {grossIssued.toLocaleString()} = {grossIssued > 0 ? `${Math.min(100, Math.round(itemRec / grossIssued * 100))}%` : '—'}
                        </strong>
                        <div style={{ marginTop: '3px', fontSize: '11px', color: '#64748b' }}>
                          Đã thu hồi: {returnedFrames.toLocaleString()}
                        </div>
                      </td>
                      <td className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'right', fontWeight: 'bold', color: '#2563eb' }}>{itemRemain.toLocaleString()}</td>
                      {!isWarehouseUser && <>
                      <td className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'right', whiteSpace: 'nowrap', fontWeight: 700, color: depositReceived > 0 ? '#15803d' : '#64748b' }}>
                        {depositReceived > 0 ? `${formatCurrency(depositReceived)} đ` : '—'}
                      </td>
                      <td className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'right', whiteSpace: 'nowrap', fontWeight: 800, color: remainingPayment > 0 ? '#b91c1c' : '#15803d' }}>
                        {formatCurrency(remainingPayment)} đ
                      </td>
                      <td className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'center', whiteSpace: 'nowrap' }}>
                        <span style={{
                          display: 'inline-block',
                          padding: '5px 8px',
                          borderRadius: '999px',
                          backgroundColor: paymentComplete ? '#dcfce7' : '#ffedd5',
                          color: paymentComplete ? '#15803d' : '#c2410c',
                          fontSize: '11px',
                          fontWeight: 800
                        }}>
                          {paymentComplete ? 'Đã Thanh Toán Đủ' : 'Chưa Thanh Toán Đủ'}
                        </span>
                      </td>
                      </>}
                      <td className="whitespace-nowrap" style={{ padding: '10px', whiteSpace: 'nowrap' }}>
                        <span style={{
                          color: deadlineWarning ? (daysUntilDue !== null && daysUntilDue < 0 ? '#b91c1c' : '#c2410c') : '#334155',
                          fontWeight: deadlineWarning ? 800 : 600
                        }}>
                          {dueLabel}
                        </span>
                        {deadlineWarning && (
                          <div style={{
                            marginTop: '3px',
                            color: daysUntilDue !== null && daysUntilDue < 0 ? '#b91c1c' : '#c2410c',
                            fontSize: '11px',
                            fontWeight: 700
                          }}>
                            {daysUntilDue !== null && daysUntilDue < 0
                              ? `Trễ ${Math.abs(daysUntilDue)} ngày`
                              : daysUntilDue === 0 ? 'Đến hạn hôm nay' : `Còn ${daysUntilDue} ngày`}
                          </div>
                        )}
                      </td>
                      <td className="whitespace-nowrap" style={{ padding: '6px 10px', textAlign: 'center' }}>
                        <ContractListImage
                          contract={item}
                          product={contractProduct}
                          onSaveRotation={handleSaveListContractImageRotation}
                        />
                      </td>
                      {!isWarehouseUser && <td className="whitespace-nowrap" style={{ padding: '10px' }}>
                        {Array.isArray(item.accompanyingMaterials) && item.accompanyingMaterials.length > 0
                          ? item.accompanyingMaterials.map((material: AccompanyingMaterial, index: number) => (
                            <div key={`${material.materialId}-${index}`} style={{ whiteSpace: 'nowrap' }}>
                              {material.materialName || material.materialCode}: {Number(material.quantity).toLocaleString()} {material.unit}
                              {' · '}{(Number(material.unitPrice) || 0).toLocaleString('vi-VN')} đ/{material.unit}
                              {' = '}<strong>{(Number(material.amount) || Number(material.quantity) * (Number(material.unitPrice) || 0)).toLocaleString('vi-VN')} đ</strong>
                            </div>
                          ))
                          : <span style={{ color: '#94a3b8' }}>—</span>}
                      </td>}
                      {!isWarehouseUser && <td className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'center' }}>
                        <div className="slip-action-buttons">
                          <button type="button" className="slip-action-button slip-action-zalo" onClick={() => handleOpenSubContractSlip(item)}>📲 Gửi Zalo</button>
                          <button type="button" className="slip-action-button slip-action-edit" onClick={() => handleEdit(item)}>✏️ Sửa</button>
                          {hasPermission('delete_contracts') && <button type="button" className="slip-action-button slip-action-delete" onClick={() => handleDelete(item)}>🗑️ Xóa</button>}
                          <button
                            type="button"
                            onClick={() => {
                              setActiveTab('FRAME_MGMT');
                              openFrameExportModal(item);
                            }}
                            disabled={itemTarget > 0 && itemRec >= itemTarget}
                            title={itemTarget > 0 && itemRec >= itemTarget ? 'Số khung đang ở tổ đã đủ theo hợp đồng.' : 'Mở nhanh form xuất khung tiếp theo.'}
                            style={{
                              padding: '6px 9px',
                              border: 0,
                              borderRadius: '5px',
                              backgroundColor: itemTarget > 0 && itemRec >= itemTarget ? '#e2e8f0' : '#0284c7',
                              color: itemTarget > 0 && itemRec >= itemTarget ? '#94a3b8' : '#fff',
                              fontWeight: 700,
                              cursor: itemTarget > 0 && itemRec >= itemTarget ? 'not-allowed' : 'pointer',
                              opacity: itemTarget > 0 && itemRec >= itemTarget ? 0.7 : 1
                            }}
                          >
                            📦 Xuất Khung Tiếp Theo
                          </button>
                        </div>
                      </td>}
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr style={{ borderTop: '2px solid #d8b4fe', backgroundColor: '#faf5ff', fontWeight: 800 }}>
                  <td style={{ padding: '10px' }}>Tổng cộng</td>
                  <td />
                  <td />
                  <td style={{ padding: '10px', textAlign: 'right' }}>{formatCurrency(subContractListTotals.quantity)}</td>
                  {!isWarehouseUser && <>
                    <td />
                    <td />
                    <td style={{ padding: '10px', textAlign: 'right' }}>{formatCurrency(subContractListTotals.amount)} đ</td>
                    <td />
                  </>}
                  <td style={{ padding: '10px', textAlign: 'right' }}>{formatCurrency(subContractListTotals.receivedQuantity)}</td>
                  <td style={{ padding: '10px', textAlign: 'right' }}>{formatCurrency(subContractListTotals.issuedQuantity)}</td>
                  <td style={{ padding: '10px', textAlign: 'right' }}>{formatCurrency(subContractListTotals.remainingQuantity)}</td>
                  {!isWarehouseUser && <>
                    <td style={{ padding: '10px', textAlign: 'right' }}>{formatCurrency(subContractListTotals.received)} đ</td>
                    <td style={{ padding: '10px', textAlign: 'right' }}>{formatCurrency(subContractListTotals.remaining)} đ</td>
                    <td />
                  </>}
                  <td />
                  <td />
                  {!isWarehouseUser && <>
                    <td />
                    <td />
                  </>}
                </tr>
              </tfoot>
            </ExcelExportTable>
          </div>
        </>
        )}
      </div>
      {settlementContract && displayedSettlement && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 1000,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '16px',
            backgroundColor: 'rgba(15, 23, 42, 0.55)'
          }}
        >
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="contract-settlement-title"
            style={{
              width: 'min(760px, 100%)',
              maxHeight: '90vh',
              overflowY: 'auto',
              padding: '20px',
              borderRadius: '12px',
              backgroundColor: '#fff',
              boxShadow: '0 20px 50px rgba(15, 23, 42, 0.25)'
            }}
          >
            <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '12px', marginBottom: '16px' }}>
              <div>
                <h3 id="contract-settlement-title" style={{ margin: 0, color: '#1e293b', fontSize: '19px' }}>
                  {settlementContract.completionSettlement ? 'Đối soát hoàn thành HĐ' : 'Hoàn thành HĐ'}
                </h3>
                <p style={{ margin: '5px 0 0', color: '#64748b', fontSize: '13px' }}>
                  {settlementContract.contractNo}
                </p>
              </div>
              <button
                type="button"
                aria-label="Đóng đối soát"
                onClick={() => setSettlementContract(null)}
                disabled={isSettlementSaving}
                style={{ border: 0, borderRadius: '6px', padding: '6px 10px', background: '#f1f5f9', color: '#334155', fontWeight: 700, cursor: 'pointer' }}
              >
                Đóng
              </button>
            </header>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(250px, 1fr))', gap: '14px' }}>
              <section style={{ padding: '14px', border: '1px solid #bfdbfe', borderRadius: '8px', backgroundColor: '#eff6ff' }}>
                <h4 style={{ margin: '0 0 10px', color: '#1e3a8a' }}>Bảng đối chiếu</h4>
                <dl style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: '8px 12px', margin: 0, fontSize: '13px' }}>
                  <dt>Giá trị HĐ ban đầu (gồm VAT)</dt>
                  <dd style={{ margin: 0, fontWeight: 800 }}>{formatCurrency(displayedSettlement.contractValue)} đ</dd>
                  <dt>Số lượng hàng Đạt đã xuất</dt>
                  <dd style={{ margin: 0, fontWeight: 700 }}>{formatCurrency(displayedSettlement.acceptedQuantity)} {settlementContract.unit || ''}</dd>
                  <dt>Giá trị hàng Đạt thực giao (gồm VAT)</dt>
                  <dd style={{ margin: 0, fontWeight: 800, color: '#166534' }}>{formatCurrency(displayedSettlement.acceptedGoodsValue)} đ</dd>
                  <dt>Thuế GTGT phần hàng Đạt</dt>
                  <dd style={{ margin: 0 }}>{formatCurrency(displayedSettlement.vatAmount)} đ</dd>
                  <dt>Tiền cọc đã nhận</dt>
                  <dd style={{ margin: 0, color: '#166534', fontWeight: 700 }}>{formatCurrency(displayedSettlement.depositAmount)} đ</dd>
                </dl>
              </section>

              <section style={{ display: 'grid', alignContent: 'start', gap: '12px', padding: '14px', border: '1px solid #e2e8f0', borderRadius: '8px' }}>
                <label style={{ display: 'grid', gap: '5px', color: '#334155', fontSize: '13px', fontWeight: 700 }}>
                  Số tiền thanh lý hợp đồng từ Cty
                  <input
                    type="text"
                    inputMode="numeric"
                    value={settlementAmount.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}
                    onChange={event => setSettlementAmount(event.target.value.replace(/\D/g, ''))}
                    onBlur={event => setSettlementAmount(event.currentTarget.value.replace(/\D/g, ''))}
                    disabled={Boolean(settlementContract.completionSettlement) || isSettlementSaving}
                    style={{ width: '100%', boxSizing: 'border-box', padding: '9px', border: '1px solid #cbd5e1', borderRadius: '6px' }}
                  />
                </label>
                <label style={{ display: 'grid', gap: '5px', color: '#334155', fontSize: '13px', fontWeight: 700 }}>
                  Số tiền chênh lệch
                  <input
                    type="text"
                    readOnly
                    aria-label="Số tiền chênh lệch"
                    value={settlementDifferenceLabel}
                    style={{
                      width: '100%',
                      boxSizing: 'border-box',
                      padding: '9px',
                      border: `1px solid ${settlementDifference < 0 ? '#fca5a5' : settlementDifference > 0 ? '#86efac' : '#cbd5e1'}`,
                      borderRadius: '6px',
                      backgroundColor: settlementDifference < 0 ? '#fef2f2' : settlementDifference > 0 ? '#f0fdf4' : '#f8fafc',
                      color: settlementDifference < 0 ? '#b91c1c' : settlementDifference > 0 ? '#15803d' : '#334155',
                      fontWeight: 800
                    }}
                  />
                </label>
                <label style={{ display: 'grid', gap: '5px', color: '#334155', fontSize: '13px', fontWeight: 700 }}>
                  Ngày tất toán
                  <input
                    type="date"
                    value={settlementDate}
                    onChange={event => setSettlementDate(event.target.value)}
                    disabled={Boolean(settlementContract.completionSettlement) || isSettlementSaving}
                    style={{ width: '100%', boxSizing: 'border-box', padding: '9px', border: '1px solid #cbd5e1', borderRadius: '6px' }}
                  />
                </label>
                <label style={{ display: 'grid', gap: '5px', color: '#334155', fontSize: '13px', fontWeight: 700 }}>
                  Ghi chú / Lý do chênh lệch
                  <textarea
                    value={settlementNote}
                    onChange={event => setSettlementNote(event.target.value)}
                    disabled={Boolean(settlementContract.completionSettlement) || isSettlementSaving}
                    rows={3}
                    placeholder="VD: Trừ hàng loại không sửa hết, giảm trừ nghiệm thu"
                    style={{ width: '100%', boxSizing: 'border-box', resize: 'vertical', padding: '9px', border: '1px solid #cbd5e1', borderRadius: '6px' }}
                  />
                </label>
                <div style={{ padding: '10px', borderRadius: '7px', backgroundColor: '#f8fafc', color: '#334155', fontSize: '13px' }}>
                  Tổng tiền thực nhận: <strong style={{ color: '#15803d' }}>{formatCurrency(displayedSettlement.totalReceived)} đ</strong>
                </div>
                {settlementContract.completionSettlement && (
                  <small style={{ color: '#64748b' }}>
                    Đã chốt ngày {settlementContract.completionSettlement.settledAt}
                  </small>
                )}
              </section>
            </div>

            <ContractSettlementAttachments
              contract={settlementContract}
              canEdit={hasPermission('manage_contracts') && !isSettlementSaving}
              updateContract={updateContract}
              onContractUpdated={updatedContract => setSettlementContract(updatedContract)}
            />

            <footer style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '16px' }}>
              <button
                type="button"
                onClick={() => setSettlementContract(null)}
                disabled={isSettlementSaving}
                style={{ padding: '9px 14px', border: '1px solid #cbd5e1', borderRadius: '6px', background: '#fff', color: '#334155', fontWeight: 700, cursor: 'pointer' }}
              >
                {settlementContract.completionSettlement ? 'Đóng' : 'Hủy'}
              </button>
              {!settlementContract.completionSettlement && (
                <button
                  type="button"
                  onClick={() => void saveParentSettlement()}
                  disabled={isSettlementSaving || !hasPermission('manage_contracts')}
                  style={{ padding: '9px 14px', border: 0, borderRadius: '6px', backgroundColor: isSettlementSaving ? '#86efac' : '#16a34a', color: '#fff', fontWeight: 800, cursor: isSettlementSaving ? 'wait' : 'pointer' }}
                >
                  {isSettlementSaving ? 'Đang lưu...' : 'Xác nhận hoàn thành HĐ'}
                </button>
              )}
            </footer>
          </section>
        </div>
      )}
    </div>
  );
};