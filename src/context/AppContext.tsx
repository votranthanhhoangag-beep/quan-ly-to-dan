import React, { createContext, useCallback, useContext, useMemo, useState, useEffect, useLayoutEffect, useRef } from 'react';
import {
  fetchDataStores,
  saveDataStore
} from '../services/supabaseDataService';
import { subscribeToAppDataStores } from '../services/appDataRealtime';
import { useAuth, type Permission } from './AuthContext';
import { logAction } from '../services/auditLog';
import { getKnittingDeadlineFromFirstFrameReceipt } from '../utils/knittingDeadline';

// === ĐỊNH NGHĨA & EXPORT ĐẦY ĐỦ CÁC INTERFACE ===
export interface CategoryItem {
  id: number;
  code: string;
  name: string;
  note: string;
  unit?: string;
  image_url?: string;
  image_hd_url?: string;
  image_path?: string;
  image_hd_path?: string;
  imageUrl?: string;
  imageRotation?: number;
  lowStockLimit?: number;
  materialNorms?: Array<{
    materialId: number;
    materialCode: string;
    materialName: string;
    unit: string;
    normPerUnit: number;
  }>;
}

export interface InvestmentEntry {
  id: string;
  date: string;
  amount: number;
  contributor: string;
  note: string;
}

export interface VoiceNote {
  id: string;
  occurredAt: string;
  text: string;
}

export interface VehicleCategoryItem {
  id: number;
  vehicleName: string;
  modelYear: string;
  plateNo: string;
  insuranceExpiry: string;
  registrationExpiry: string;
  currentKm: number;
  lastOilChangeKm: number;
  maintenanceIntervalKm?: number;
  maintenanceHistory?: Array<{
    id: number;
    date: string;
    odometerKm: number;
  }>;
}

export interface CompanyContractReceiptAllocation {
  contractId: number | string;
  contractNo: string;
  quantity: number;
}

export interface SlipItem {
  id: number | string;
  type: 'NHAP' | 'XUAT' | 'NK' | 'NK_KHUNG' | string;
  slipNo: string;
  date: string;
  contractNo: string;
  contractId?: number | string;
  contractIds?: Array<number | string>;
  contractAllocations?: CompanyContractReceiptAllocation[];
  sourceContractId?: number | string;
  sourceReturnSlipId?: number | string;
  sourceReturnLineId?: string;
  sourceReturnContractId?: number | string;
  craftGroupLeader?: string;
  returnQuantityInContractUnits?: number;
  productCode: string;
  productName: string;
  quantity: number;
  unit?: string;
  partner?: string;
  partnerName?: string;
  driverName?: string;
  note: string;
  imageProof?: string;
  image?: string;
  attachments?: ContractSettlementAttachment[];
  sizeQuantities?: { [key: string]: number | string };
  repairLines?: Array<{
    id: string;
    productCode: string;
    productName: string;
    sourceDefectiveGoodsImportSlipId?: number | string;
    sourceDefectiveStockSourceId?: string;
    sourceKnittingExportSlipId?: number | string;
    quantity: number;
    bundleQuantity: number;
    sizeQuantities: Record<string, number>;
    goodQuantity?: number;
    goodBundleQuantity?: number;
    goodSizeQuantities?: Record<string, number>;
    defectiveQuantity?: number;
    defectiveBundleQuantity?: number;
    defectiveSizeQuantities?: Record<string, number>;
    unitPrice: number;
    bundleUnitPrice?: number;
    sizeUnitPrices?: Record<string, number>;
    amount: number;
  }>;
  repairAdvance?: number;
  repairTotal?: number;
  repairDiscountPercent?: number;
  repairWorkerName?: string;
  repairWorkerZalo?: string;
  sourceRepairSlipId?: number | string;
  repairAdvanceApplied?: number;
  repairMaterialDeducted?: number;
  repairRemainingAmount?: number;
  repairDueDate?: string;
  repairPaymentNote?: string;
  accompanyingMaterials?: Array<{
    materialId: number;
    materialCode: string;
    materialName: string;
    quantity: number;
    normPerUnit?: number;
    unitPrice?: number;
    amount?: number;
    unit: string;
  }>;
  companyReturnLines?: Array<{
    id: string;
    productCode: string;
    productName: string;
    itemTypeOption?: 'CAI' | 'CA_HAI';
    bundleQuantity?: number;
    sizeQuantities?: Record<string, number>;
    quantity: number;
    sourceContractId: number | string;
    sourceContractNo: string;
    artisanName: string;
    artisanPhone: string;
    allocations: Array<{
      contractId: number | string;
      contractNo: string;
      companyName: string;
      quantity: number;
    }>;
  }>;
}

export interface ExpenseItem {
  id: number | string;
  expenseCode?: string;
  category?: string;
  expenseName?: string;
  amount: number;
  date: string;
  handler?: string;
  note: string;
  imageProof?: string;
  imageUrl?: string;
  supplierName?: string;
  supplierAddress?: string;
  supplierTaxCode?: string;
  supplierZalo?: string;
  vatRatePercent?: number;
  vatAmount?: number;
  paymentMethod?: 'Tiền mặt' | 'Chuyển khoản';
  paidAmount?: number;
  nextPaymentDate?: string;
  items?: Array<{
    id: string;
    name: string;
    quantity: number;
    unitPrice: number;
    amount: number;
    unit?: string;
    sourceCode?: string;
    sourceType?: 'Sản phẩm' | 'Nguyên liệu' | 'Khoản chi';
    sourceNote?: string;
  }>;
}

export interface ExpenseAllocation {
  id: string;
  sourceId: string;
  sourceLabel: string;
  date: string;
  totalAmount: number;
  allocations: Array<{
    contractId: number | string;
    amount: number;
  }>;
}

export interface MileageLog {
  id: number;
  plateNo: string;
  vehicleName?: string;
  date?: string;
  monthYear: string;
  trackingMethod: 'Công tơ mét (Ảnh)' | 'Định vị GPS / Google Maps';
  startKm: number;
  endKm: number;
  totalKmRun: number;
  images: string[];
  note: string;
}

export interface DepositSlip {
  id: number | string;
  depositSlipNo: string;
  contractNo: string;
  date: string;
  paymentMethod: 'Tiền mặt' | 'Chuyển khoản';
  amount: number;
  handler: string;
  note: string;
}

export interface ReceivedGoodsLog {
  id: string;
  receivedDate: string;
  quantity: number;
  itemTypeOption?: 'BO' | 'CAI' | 'CA_HAI';
  amount: number;
  deductedDeposit: number;
  deductedMaterialAmount?: number;
  paymentAmount: number;
  paidAmount?: number;
  debtDueDate?: string;
  sizeQuantities?: Record<string, number>;
  note?: string;
}

export interface ContractSettlementAttachment {
  id: string;
  name: string;
  mimeType: string;
  fileSizeBytes: number;
  storagePath: string;
  thumbnailPath?: string;
  highResolutionPath?: string;
  rotation: number;
}

export interface ContractSettlement {
  contractValue: number;
  acceptedQuantity: number;
  acceptedGoodsValue: number;
  vatAmount: number;
  depositAmount: number;
  settlementAmount: number;
  totalReceived: number;
  discrepancy: number;
  settledAt: string;
  note: string;
}

export interface ContractItem {
  id: number | string;
  stt: number;
  contractType?: 'PARENT' | 'SUB';
  contractGroupId?: string;
  parentContractNo?: string;
  company?: string;
  companyName?: string;
  partner?: string;
  craftGroupLeader?: string;
  contractCode?: string;
  contractNo: string;
  productCode: string;
  productName: string;
  unit: string;
  quantity: number;
  totalQty?: number;
  unitType?: 'Bộ' | 'Cái' | 'Cả Bộ lẫn Cái';
  unitPrice: number;
  totalAmount: number;
  requiredDeposit: number;
  noDeposit?: boolean;
  contractDate?: string;
  dueDateManuallyEdited?: boolean;
  depositDate?: string;
  depositReceivedAt?: string;
  dueDate?: string;
  vatRatePercent?: number;
  totalActualExported?: number;
  initialRequiredDeposit?: number;
  depositLogs?: Array<{
    id: string;
    depositDate: string;
    amount: number;
    method: 'TIEN_MAT' | 'CHUYEN_KHOAN';
  }>;
  receivedGoodsLogs?: ReceivedGoodsLog[];
  itemTypeOption?: 'BO' | 'CAI' | 'CA_HAI';
  boQuantity?: number | string;
  sizeQuantities?: Record<string, number | string>;
  sizePrices?: Record<string, number | string>;
  phone?: string;
  zalo?: string;
  houseNumber?: string;
  ward?: string;
  province?: string;
  fullAddress?: string;
  summaryText?: string;
  isLiquidated?: boolean;
  exportLogs?: Array<{
    id?: number | string;
    actualQty: number;
    exportDate?: string;
    note?: string;
  }>;
  accompanyingMaterials?: Array<{
    materialId: number;
    materialCode: string;
    materialName: string;
    quantity: number;
    unitPrice?: number;
    amount?: number;
    unit: string;
  }>;
  accompanyingMaterialsIssuedDate?: string;
  completionSettlement?: ContractSettlement;
  contractImage?: string;
  contractImageHdUrl?: string;
  contractImagePath?: string;
  contractImageHdPath?: string;
  contractImageRotation?: number;
  settlementAttachments?: ContractSettlementAttachment[];
  note?: string;
}

export interface SystemConfiguration {
  companyName: string;
  address: string;
  phone: string;
  taxCode: string;
  email: string;
  logo: string;
}

const normalizeSystemConfiguration = (value: unknown): SystemConfiguration | null => {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  const stringValue = (key: keyof SystemConfiguration) =>
    typeof record[key] === 'string' ? String(record[key]) : '';

  return {
    companyName: stringValue('companyName'),
    address: stringValue('address'),
    phone: stringValue('phone'),
    taxCode: stringValue('taxCode'),
    email: stringValue('email'),
    logo: stringValue('logo')
  };
};

const normalizeRecordArray = <T,>(value: unknown): T[] => {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is T =>
    item !== null && typeof item === 'object' && !Array.isArray(item)
  );
};

// Store events contain full snapshots, so replacing by id also removes records absent from the snapshot.
const reconcileStoreSnapshotById = (value: unknown[]): unknown[] => {
  const recordsById = new Map<string, unknown>();
  const recordsWithoutId: unknown[] = [];

  value.forEach(record => {
    if (record !== null && typeof record === 'object' && !Array.isArray(record)) {
      const id = (record as Record<string, unknown>).id;
      if ((typeof id === 'string' || typeof id === 'number') && String(id).length > 0) {
        recordsById.set(String(id), record);
        return;
      }
    }
    recordsWithoutId.push(record);
  });

  return [...recordsById.values(), ...recordsWithoutId];
};

const INVESTMENT_ENTRIES_STORAGE_KEY = 'lucbinh_erp_von_dau_tu_v1';
const INVESTMENT_ENTRIES_PENDING_KEY = `${INVESTMENT_ENTRIES_STORAGE_KEY}_pending`;

const readStoredInvestmentEntries = (): InvestmentEntry[] => {
  if (typeof window === 'undefined') return [];
  try {
    const storedEntries = window.localStorage.getItem(INVESTMENT_ENTRIES_STORAGE_KEY);
    return storedEntries
      ? normalizeRecordArray<InvestmentEntry>(JSON.parse(storedEntries))
      : [];
  } catch (error) {
    console.error('Không thể đọc vốn đầu tư đã lưu trên thiết bị:', error);
    return [];
  }
};

const writeStoredInvestmentEntries = (entries: InvestmentEntry[], pendingSync: boolean) => {
  if (typeof window === 'undefined') return;
  if (pendingSync) window.localStorage.setItem(INVESTMENT_ENTRIES_PENDING_KEY, 'true');
  window.localStorage.setItem(INVESTMENT_ENTRIES_STORAGE_KEY, JSON.stringify(entries));
  if (!pendingSync) window.localStorage.setItem(INVESTMENT_ENTRIES_PENDING_KEY, 'false');
};

const hasPendingStoredInvestmentEntries = () => {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(INVESTMENT_ENTRIES_PENDING_KEY) === 'true';
  } catch (error) {
    console.error('Không thể kiểm tra trạng thái đồng bộ vốn đầu tư trên thiết bị:', error);
    return false;
  }
};

const APP_DATA_SHEETS = [
  'products',
  'materials',
  'expensesCat',
  'otherExpensesCat',
  'vehicles',
  'slips',
  'expenses',
  'mileageLogs',
  'depositSlips',
  'contracts',
  'investmentEntries',
  'voiceNotes',
  'knittingExportSlips',
  'defectiveGoodsImportSlips',
  'systemConfig',
  'expenseAllocations'
] as const;

export interface FrameExportItem {
  id: number | string;
  contractNo: string;
  artisanName: string;
  productCode: string;
  exportQty: number;
}

export interface KnittingExportSlip {
  id: number | string;
  slipNo: string;
  date: string;
  sourceContractId: number | string;
  sourceContractNo: string;
  sourceReceiptId: string;
  sourceAllocations?: Array<{
    sourceContractId: number | string;
    sourceContractNo: string;
    sourceReceiptId: string;
    quantityPieces: number;
  }>;
  itemTypeOption?: 'BO' | 'CAI' | 'CA_HAI';
  parentContractNo: string;
  parentCompanyName: string;
  companyBContractId?: number | string;
  companyBContractNo: string;
  productCode: string;
  productName: string;
  unit: 'Bộ' | 'Cái';
  goodBundles: number;
  goodPieces: number;
  goodSizeQuantities?: Record<string, number>;
  defectiveBundles: number;
  defectivePieces: number;
  defectiveSizeQuantities?: Record<string, number>;
  piecesPerSet: number;
  goodContractQuantity: number;
  defectiveContractQuantity: number;
  is_graded?: boolean;
  totalExportedPieces?: number;
  totalExportedQuantity?: number;
  totalExportedUnit?: 'Bộ' | 'Cái';
  receivingDriver?: string;
  note: string;
  attachments?: Array<{
    id: string;
    name: string;
    mimeType: string;
    dataUrl: string;
  }>;
}

export interface DefectiveGoodsImportSlip {
  id: number | string;
  slipNo: string;
  date: string;
  sourceContractId: number | string;
  sourceContractNo: string;
  sourceReceiptId: string;
  parentContractNo: string;
  parentCompanyName: string;
  companyBContractId?: number | string;
  companyBContractNo: string;
  productCode: string;
  productName: string;
  unit: 'Bộ' | 'Cái';
  bundleQuantity: number;
  sizeQuantities: Record<string, number>;
  piecesPerSet: number;
  quantity: number;
  physicalQuantity: number;
  note: string;
}

// === INTERFACE CONTEXT NÂNG CẤP DÙNG CHUNG HỆ THỐNG ===
interface AppContextType {
  products: CategoryItem[];
  materials: CategoryItem[];
  expensesCat: CategoryItem[];
  otherExpensesCat: CategoryItem[];
  vehicles: VehicleCategoryItem[];
  slips: SlipItem[];
  inventoryLogs: SlipItem[]; // Alias cho đồng bộ quản lý kho
  expenses: ExpenseItem[];
  expenseAllocations: ExpenseAllocation[];
  mileageLogs: MileageLog[];
  depositSlips: DepositSlip[];
  contracts: ContractItem[];
  investmentEntries: InvestmentEntry[];
  saveInvestmentEntries: (entries: InvestmentEntry[]) => Promise<unknown> | void;
  voiceNotes: VoiceNote[];
  setVoiceNotes: React.Dispatch<React.SetStateAction<VoiceNote[]>>;
  frameExports: FrameExportItem[];
  knittingExportSlips: KnittingExportSlip[];
  defectiveGoodsImportSlips: DefectiveGoodsImportSlip[];
  systemConfiguration: SystemConfiguration | null;
  isDataLoaded: boolean;
  isRefreshing: boolean;
  dataLoadError: string;
  reloadData: () => void;
  reloadDataInBackground: () => void;
  isSystemConfigurationLoaded: boolean;

  addProduct: (item: CategoryItem) => Promise<unknown> | void;
  updateProduct: (item: CategoryItem) => Promise<unknown> | void;
  deleteProduct: (id: number | string) => Promise<unknown> | void;

  addMaterial: (item: CategoryItem) => Promise<unknown> | void;
  updateMaterial: (item: CategoryItem) => Promise<unknown> | void;
  deleteMaterial: (id: number | string) => Promise<unknown> | void;

  addExpenseCat: (item: CategoryItem) => Promise<unknown> | void;
  updateExpenseCat: (item: CategoryItem) => Promise<unknown> | void;
  deleteExpenseCat: (id: number | string) => Promise<unknown> | void;

  addOtherExpenseCat: (item: CategoryItem) => Promise<unknown> | void;
  updateOtherExpenseCat: (item: CategoryItem) => Promise<unknown> | void;
  deleteOtherExpenseCat: (id: number | string) => Promise<unknown> | void;

  addVehicle: (item: VehicleCategoryItem) => Promise<unknown> | void;
  updateVehicle: (item: VehicleCategoryItem) => Promise<unknown> | void;
  deleteVehicle: (id: number | string) => Promise<unknown> | void;

  // PHIẾU KHO
  addSlip: (slip: SlipItem) => Promise<unknown> | void;
  updateSlip: (slip: SlipItem) => Promise<unknown> | void;
  deleteSlip: (id: number | string) => Promise<unknown> | void;
  addInventoryLog: (slip: SlipItem) => Promise<unknown> | void;
  updateInventoryLog: (slip: SlipItem) => Promise<unknown> | void;
  deleteInventoryLog: (id: number | string) => Promise<unknown> | void;

  addExpense: (expense: ExpenseItem) => Promise<unknown> | void;
  updateExpense: (expense: ExpenseItem) => Promise<unknown> | void;
  deleteExpense: (id: number | string) => Promise<unknown> | void;
  saveExpenseAllocation: (allocation: ExpenseAllocation) => Promise<unknown> | void;

  addMileageLog: (log: MileageLog) => Promise<unknown> | void;
  updateMileageLog: (log: MileageLog) => Promise<unknown> | void;
  deleteMileageLog: (id: number) => Promise<unknown> | void;
  addDepositSlip: (slip: DepositSlip) => Promise<unknown> | void;

  addContract: (item: ContractItem) => Promise<unknown> | void;
  updateContract: (item: ContractItem) => Promise<unknown> | void;
  saveContractGroup: (items: ContractItem[], removeIds?: Array<number | string>) => Promise<unknown> | void;
  completeParentContract: (
    id: number | string,
    settlement: ContractSettlement
  ) => Promise<unknown> | void;
  deleteContract: (
    id: number | string,
    contractCode?: string,
    nextContracts?: ContractItem[]
  ) => Promise<unknown> | void;
  addKnittingExportSlip: (slip: KnittingExportSlip) => Promise<unknown> | void;
  addKnittingExportSlips: (slips: KnittingExportSlip[]) => Promise<unknown> | void;
  updateKnittingExportSlip: (slip: KnittingExportSlip) => Promise<unknown> | void;
  deleteKnittingExportSlip: (id: number | string) => Promise<unknown> | void;
  addDefectiveGoodsImportSlip: (slip: DefectiveGoodsImportSlip) => Promise<unknown> | void;
  updateDefectiveGoodsImportSlip: (slip: DefectiveGoodsImportSlip) => Promise<unknown> | void;
  deleteDefectiveGoodsImportSlip: (id: number | string) => Promise<unknown> | void;
  saveSystemConfiguration: (configuration: SystemConfiguration) => Promise<unknown> | void;
  deleteSystemConfiguration: () => Promise<unknown> | void;
}

const AppContext = createContext<AppContextType | undefined>(undefined);

const normalizeCategoryItem = (item: CategoryItem): CategoryItem => ({
  ...item,
  code: String(item.code || '').trim().toLocaleUpperCase('vi'),
  name: String(item.name || '').trim()
});

const sortCategoryItemsAZ = (items: CategoryItem[] = []) =>
  (Array.isArray(items) ? items : [])
    .filter((item): item is CategoryItem => Boolean(item) && typeof item === 'object')
    .map(normalizeCategoryItem)
    .sort((first, second) =>
      first.name.localeCompare(second.name, 'vi', { sensitivity: 'base', numeric: true }) ||
      first.code.localeCompare(second.code, 'vi', { sensitivity: 'base', numeric: true })
    );

export const AppProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user, hasPermission } = useAuth();
  const [products, setProducts] = useState<CategoryItem[]>([]);
  const [materials, setMaterials] = useState<CategoryItem[]>([]);
  const [expensesCat, setExpensesCat] = useState<CategoryItem[]>([]);
  const [otherExpensesCat, setOtherExpensesCat] = useState<CategoryItem[]>([]);
  const [vehicles, setVehicles] = useState<VehicleCategoryItem[]>([]);
  const [slips, setSlips] = useState<SlipItem[]>([]);
  const [expenses, setExpenses] = useState<ExpenseItem[]>([]);
  const [expenseAllocations, setExpenseAllocations] = useState<ExpenseAllocation[]>([]);
  const [mileageLogs, setMileageLogs] = useState<MileageLog[]>([]);
  const [depositSlips, setDepositSlips] = useState<DepositSlip[]>([]);
  const [contracts, setContracts] = useState<ContractItem[]>([]);
  const [investmentEntries, setInvestmentEntries] = useState<InvestmentEntry[]>(readStoredInvestmentEntries);
  const [voiceNotes, setVoiceNotes] = useState<VoiceNote[]>([]);
  const [knittingExportSlips, setKnittingExportSlips] = useState<KnittingExportSlip[]>([]);
  const [defectiveGoodsImportSlips, setDefectiveGoodsImportSlips] = useState<DefectiveGoodsImportSlip[]>([]);
  const [systemConfiguration, setSystemConfiguration] = useState<SystemConfiguration | null>(null);
  const [isDataLoaded, setIsDataLoaded] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [dataLoadError, setDataLoadError] = useState('');
  const [isSystemConfigurationLoaded, setIsSystemConfigurationLoaded] = useState(false);
  const contractsWithKnittingDeadlines = useMemo(() => contracts.map(contract => {
    if (contract.contractType !== 'SUB' || !contract.parentContractNo) return contract;
    const dueDate = getKnittingDeadlineFromFirstFrameReceipt(contract.parentContractNo, slips);
    return dueDate ? { ...contract, dueDate } : contract;
  }), [contracts, slips]);
  const frameExports: FrameExportItem[] = (Array.isArray(contracts) ? contracts : [])
    .filter((contract): contract is ContractItem =>
      contract !== null && typeof contract === 'object'
    )
    .flatMap(contract => (Array.isArray(contract.exportLogs) ? contract.exportLogs : [])
      .filter(log => log !== null && typeof log === 'object')
      .map((log, index) => ({
        id: log.id ?? `${contract.id}-${index}`,
        contractNo: contract.contractNo || '',
        artisanName: contract.craftGroupLeader || '',
        productCode: contract.productCode || '',
        exportQty: Number(log.actualQty) || 0
      }))
    );

  const isLoaded = useRef<boolean>(false);
  const loadedUserId = useRef<string | null>(null);
  const persistenceEffectsMounted = useRef(false);
  const suppressedSaveSnapshots = useRef(new Map<string, unknown>());
  const lastFetchedSnapshots = useRef(new Map<string, string>());
  const realtimeVersions = useRef(new Map<string, number>());
  const initDataRef = useRef<((isBackground?: boolean, isManual?: boolean) => Promise<void>) | null>(null);
  const pendingVoiceNotesSnapshot = useRef<VoiceNote[] | null>(null);
  const voiceNotesSaveTimer = useRef<number | null>(null);
  const flushVoiceNotesSaveRef = useRef<(() => void) | null>(null);

  const applySheetSnapshot = useCallback((sheetName: string, inputValue: unknown[]) => {
    if (!user?.id) return;
    const rawValue = reconcileStoreSnapshotById(inputValue);
    switch (sheetName) {
      case 'products': {
        const value = sortCategoryItemsAZ(normalizeRecordArray<CategoryItem>(rawValue));
        suppressedSaveSnapshots.current.set(sheetName, value);
        setProducts(value);
        break;
      }
      case 'materials': {
        const value = sortCategoryItemsAZ(normalizeRecordArray<CategoryItem>(rawValue));
        suppressedSaveSnapshots.current.set(sheetName, value);
        setMaterials(value);
        break;
      }
      case 'expensesCat': {
        const categories = normalizeRecordArray<CategoryItem>(rawValue);
        const value = sortCategoryItemsAZ(categories);
        suppressedSaveSnapshots.current.set(sheetName, value);
        setExpensesCat(value);
        break;
      }
      case 'otherExpensesCat': {
        const value = sortCategoryItemsAZ(normalizeRecordArray<CategoryItem>(rawValue));
        suppressedSaveSnapshots.current.set(sheetName, value);
        setOtherExpensesCat(value);
        break;
      }
      case 'vehicles': {
        const value = normalizeRecordArray<VehicleCategoryItem>(rawValue);
        suppressedSaveSnapshots.current.set(sheetName, value);
        setVehicles(value);
        break;
      }
      case 'slips': {
        const value = normalizeRecordArray<SlipItem>(rawValue);
        suppressedSaveSnapshots.current.set(sheetName, value);
        setSlips(value);
        break;
      }
      case 'expenses': {
        const value = normalizeRecordArray<ExpenseItem>(rawValue);
        suppressedSaveSnapshots.current.set(sheetName, value);
        setExpenses(value);
        break;
      }
      case 'mileageLogs': {
        const value = normalizeRecordArray<MileageLog>(rawValue);
        suppressedSaveSnapshots.current.set(sheetName, value);
        setMileageLogs(value);
        break;
      }
      case 'depositSlips': {
        const value = normalizeRecordArray<DepositSlip>(rawValue);
        suppressedSaveSnapshots.current.set(sheetName, value);
        setDepositSlips(value);
        break;
      }
      case 'contracts': {
        const value = normalizeRecordArray<ContractItem>(rawValue);
        suppressedSaveSnapshots.current.set(sheetName, value);
        setContracts(value);
        break;
      }
      case 'investmentEntries': {
        const remoteValue = normalizeRecordArray<InvestmentEntry>(rawValue);
        const storedValue = readStoredInvestmentEntries();
        const hasPendingLocalChanges = hasPendingStoredInvestmentEntries();
        const remoteMatchesStored = JSON.stringify(remoteValue) === JSON.stringify(storedValue);
        const useStoredValue = (hasPendingLocalChanges && !remoteMatchesStored) ||
          (remoteValue.length === 0 && storedValue.length > 0);
        const value = useStoredValue ? storedValue : remoteValue;
        try {
          writeStoredInvestmentEntries(value, useStoredValue);
        } catch (error) {
          console.error('Không thể cập nhật bản lưu vốn đầu tư trên thiết bị:', error);
        }
        suppressedSaveSnapshots.current.set(sheetName, value);
        setInvestmentEntries(value);
        break;
      }
      case 'voiceNotes': {
        const value = normalizeRecordArray<VoiceNote>(rawValue);
        suppressedSaveSnapshots.current.set(sheetName, value);
        setVoiceNotes(value);
        break;
      }
      case 'knittingExportSlips': {
        const value = normalizeRecordArray<KnittingExportSlip>(rawValue);
        suppressedSaveSnapshots.current.set(sheetName, value);
        setKnittingExportSlips(value);
        break;
      }
      case 'defectiveGoodsImportSlips': {
        const value = normalizeRecordArray<DefectiveGoodsImportSlip>(rawValue);
        suppressedSaveSnapshots.current.set(sheetName, value);
        setDefectiveGoodsImportSlips(value);
        break;
      }
      case 'systemConfig': {
        const value = normalizeSystemConfiguration(normalizeRecordArray<unknown>(rawValue)[0]);
        suppressedSaveSnapshots.current.set(sheetName, value);
        setSystemConfiguration(value);
        break;
      }
      case 'expenseAllocations': {
        const value = normalizeRecordArray<ExpenseAllocation>(rawValue);
        suppressedSaveSnapshots.current.set(sheetName, value);
        setExpenseAllocations(value);
        break;
      }
    }
  }, [user?.id]);

  const applyAvailableSnapshots = useCallback((
    snapshots: Map<string, unknown[]>,
    isBackground = false,
    versionsAtFetchStart?: Map<string, number>
  ) => {
    snapshots.forEach((snapshot, sheetName) => {
      if (versionsAtFetchStart &&
        realtimeVersions.current.get(sheetName) !== versionsAtFetchStart.get(sheetName)) {
        return;
      }
      const value = reconcileStoreSnapshotById(snapshot);
      const serialized = JSON.stringify(value);
      if (isBackground && lastFetchedSnapshots.current.get(sheetName) === serialized) {
        return;
      }
      lastFetchedSnapshots.current.set(sheetName, serialized);
      applySheetSnapshot(sheetName, value);
    });
  }, [applySheetSnapshot]);

  useEffect(() => {
    let active = true;
    let fetchInFlight = false;
    let resyncAfterFetch = false;
    let unsubscribeRealtime: (() => void) | null = null;
    let reconnectTimer: number | null = null;
    let realtimeGeneration = 0;
    let realtimeRetryAttempt = 0;
    let realtimeConnected = false;
    let realtimeWasInterrupted = false;
    const userId = user?.id;

    async function initData(isBackground = false, isManual = false) {
      if (fetchInFlight) return;
      fetchInFlight = true;
      flushVoiceNotesSaveRef.current?.();
      const versionsAtFetchStart = new Map(realtimeVersions.current);
      const wasLoaded = isLoaded.current && loadedUserId.current === userId;
      setIsRefreshing(true);
      if (!isBackground) {
        if (!wasLoaded) setIsDataLoaded(false);
        setDataLoadError('');
        setIsSystemConfigurationLoaded(false);
        suppressedSaveSnapshots.current.clear();
        lastFetchedSnapshots.current.clear();
        if (isManual) {
          window.dispatchEvent(new CustomEvent('erp:sync-status', {
            detail: { status: 'syncing', message: 'Đang làm mới dữ liệu...' }
          }));
        }
      }
      if (!userId) {
        isLoaded.current = false;
        loadedUserId.current = null;
        setIsRefreshing(false);
        fetchInFlight = false;
        return;
      }
      if (!wasLoaded) {
        isLoaded.current = false;
        loadedUserId.current = null;
        suppressedSaveSnapshots.current.clear();
        lastFetchedSnapshots.current.clear();
      }

      let failed = false;
      try {
        const snapshots = await fetchDataStores(APP_DATA_SHEETS);
        if (!active) return;
        applyAvailableSnapshots(snapshots, isBackground, versionsAtFetchStart);
        setDataLoadError('');
      } catch (e) {
        if (!active) return;
        failed = true;
        console.error('Lỗi khi tải dữ liệu ban đầu từ Supabase:', e);
        setDataLoadError(e instanceof Error ? e.message : 'Không thể tải dữ liệu từ hệ thống.');
        if (wasLoaded && isManual) {
          setIsSystemConfigurationLoaded(true);
          window.dispatchEvent(new CustomEvent('erp:sync-status', {
            detail: { status: 'error', message: 'Không thể làm mới dữ liệu từ Supabase.' }
          }));
        }
      } finally {
        fetchInFlight = false;
        if (active) setIsRefreshing(false);
        if (active && resyncAfterFetch) {
          resyncAfterFetch = false;
          void initData(true);
        }
      }

      if (!active || failed) return;
      isLoaded.current = true;
      loadedUserId.current = userId;
      setIsDataLoaded(true);
      setIsSystemConfigurationLoaded(true);
      if (isManual) {
        window.dispatchEvent(new CustomEvent('erp:sync-status', {
          detail: { status: 'synced', message: `Đã làm mới dữ liệu lúc ${new Date().toLocaleTimeString('vi-VN')}` }
        }));
      }
    }

    function scheduleRealtimeReconnect(status: string, error?: unknown) {
      if (!active || reconnectTimer !== null) return;

      const delay = Math.min(1000 * (2 ** realtimeRetryAttempt), 30000);
      realtimeRetryAttempt = Math.min(realtimeRetryAttempt + 1, 5);
      realtimeConnected = false;
      realtimeWasInterrupted = true;
      realtimeGeneration += 1;
      const removeChannel = unsubscribeRealtime;
      unsubscribeRealtime = null;
      reconnectTimer = window.setTimeout(() => {
        reconnectTimer = null;
        if (active && navigator.onLine) connectRealtime();
      }, delay);
      removeChannel?.();
      console.warn(`Supabase Realtime ${status}; retrying in ${delay}ms.`, error);
    }

    function connectRealtime() {
      if (!active || !userId || !navigator.onLine || unsubscribeRealtime) return;

      const generation = ++realtimeGeneration;
      const unsubscribe = subscribeToAppDataStores(userId, change => {
        if (!active) return;
        const sheetName = typeof change.key === 'string' ? change.key : '';
        if (!(APP_DATA_SHEETS as readonly string[]).includes(sheetName)) return;

        const value = change.eventType === 'DELETE' ? [] : change.data;
        if (!Array.isArray(value)) {
          const message = `Dữ liệu Realtime Supabase (${sheetName}) không đúng định dạng mảng.`;
          console.error(message, change);
          setDataLoadError(message);
          window.dispatchEvent(new CustomEvent('erp:sync-status', {
            detail: { status: 'error', message }
          }));
          return;
        }

        realtimeVersions.current.set(
          sheetName,
          (realtimeVersions.current.get(sheetName) || 0) + 1
        );
        const reconciledValue = reconcileStoreSnapshotById(value);
        const serialized = JSON.stringify(reconciledValue);
        lastFetchedSnapshots.current.set(sheetName, serialized);
        applySheetSnapshot(sheetName, reconciledValue);
        setDataLoadError('');
        window.dispatchEvent(new CustomEvent('erp:sync-status', {
          detail: {
            status: 'synced',
            message: `Đã đồng bộ ${sheetName} lúc ${new Date().toLocaleTimeString('vi-VN')}`
          }
        }));
      }, (status, error) => {
        if (!active || generation !== realtimeGeneration) return;
        if (status === 'SUBSCRIBED') {
          const wasInterrupted = realtimeWasInterrupted;
          const recovered = !realtimeConnected;
          realtimeConnected = true;
          realtimeRetryAttempt = 0;
          if (recovered) {
            window.dispatchEvent(new CustomEvent('erp:sync-status', {
              detail: {
                status: 'synced',
                message: realtimeWasInterrupted
                  ? 'Kết nối Realtime Supabase đã được khôi phục.'
                  : 'Kết nối Realtime Supabase đang hoạt động.'
              }
            }));
            realtimeWasInterrupted = false;
          }
          if (fetchInFlight) {
            if (!isLoaded.current || wasInterrupted) resyncAfterFetch = true;
          } else {
            void initData(true);
          }
        } else if (status === 'CHANNEL_ERROR' || status === 'CLOSED' || status === 'TIMED_OUT') {
          scheduleRealtimeReconnect(status, error);
        }
      });

      if (generation === realtimeGeneration) unsubscribeRealtime = unsubscribe;
    }

    function ensureRealtimeChannel() {
      if (!active || !userId) return;
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (!unsubscribeRealtime) connectRealtime();
    }

    initDataRef.current = initData;
    connectRealtime();
    void initData();

    const intervalId = userId
      ? window.setInterval(() => {
        if (document.visibilityState === 'visible' && navigator.onLine) void initData(true);
      }, 300000)
      : null;
    let lastLifecycleSyncAt = 0;
    const syncAfterLifecycle = () => {
      if (!navigator.onLine) return;
      ensureRealtimeChannel();
      const now = Date.now();
      if (now - lastLifecycleSyncAt < 1000) return;
      lastLifecycleSyncAt = now;
      if (!realtimeConnected && unsubscribeRealtime) return;
      if (fetchInFlight) {
        resyncAfterFetch = true;
      } else {
        void initData(true);
      }
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') syncAfterLifecycle();
    };
    const handleOnline = () => syncAfterLifecycle();
    const handlePageShow = () => syncAfterLifecycle();
    if (userId) {
      document.addEventListener('visibilitychange', handleVisibilityChange);
      window.addEventListener('online', handleOnline);
      window.addEventListener('pageshow', handlePageShow);
    }

    return () => {
      active = false;
      if (initDataRef.current === initData) initDataRef.current = null;
      if (intervalId !== null) window.clearInterval(intervalId);
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      realtimeGeneration += 1;
      unsubscribeRealtime?.();
      if (userId) {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
        window.removeEventListener('online', handleOnline);
        window.removeEventListener('pageshow', handlePageShow);
      }
    };
  }, [applyAvailableSnapshots, applySheetSnapshot, user?.id]);

  const reloadData = useCallback(() => {
    void initDataRef.current?.(false, true);
  }, []);
  const reloadDataInBackground = useCallback(() => {
    void initDataRef.current?.(true);
  }, []);
  const userId = user?.id;

  const persistDirectly = useCallback(async (sheetName: string, value: unknown[]) => {
    if (!userId) return value;
    const realtimeVersionAtSaveStart = realtimeVersions.current.get(sheetName);
    suppressedSaveSnapshots.current.set(sheetName, value);
    window.dispatchEvent(new CustomEvent('erp:sync-status', {
      detail: { status: 'syncing', message: `Đang lưu ${sheetName} lên Supabase...` }
    }));
    try {
      const remoteValue = await saveDataStore(sheetName, userId, value);
      if (realtimeVersions.current.get(sheetName) === realtimeVersionAtSaveStart) {
        applySheetSnapshot(sheetName, remoteValue);
        lastFetchedSnapshots.current.set(sheetName, JSON.stringify(remoteValue));
      }
      setDataLoadError('');
      window.dispatchEvent(new CustomEvent('erp:sync-status', {
        detail: { status: 'synced', message: `Đã lưu thành công lên Supabase lúc ${new Date().toLocaleTimeString('vi-VN')}` }
      }));
      return remoteValue;
    } catch (error) {
      console.error(`Không thể lưu dữ liệu Supabase (${sheetName}):`, error);
      const message = error instanceof Error ? error.message : 'Không thể lưu dữ liệu lên Supabase.';
      setDataLoadError(message);
      window.dispatchEvent(new CustomEvent('erp:sync-status', {
        detail: { status: 'error', message: `Không thể lưu dữ liệu ${sheetName} lên Supabase: ${message}` }
      }));
      throw error;
    }
  }, [applySheetSnapshot, userId]);

  const shouldPersistSnapshot = useCallback((sheetName: string, value: unknown) => {
    if (!user?.id || !isLoaded.current || !persistenceEffectsMounted.current) return false;
    if (suppressedSaveSnapshots.current.get(sheetName) !== value) return true;
    suppressedSaveSnapshots.current.delete(sheetName);
    return false;
  }, [user]);
  const persistDataStoreSnapshot = useCallback((sheetName: string, value: unknown[]) => {
    if (!user?.id) return;
    const realtimeVersionAtSaveStart = realtimeVersions.current.get(sheetName);
    window.dispatchEvent(new CustomEvent('erp:sync-status', {
      detail: { status: 'syncing', message: `Đang lưu ${sheetName} lên Supabase...` }
    }));
    void saveDataStore(sheetName, user.id, value).then(remoteValue => {
      if (realtimeVersions.current.get(sheetName) === realtimeVersionAtSaveStart) {
        applySheetSnapshot(sheetName, remoteValue);
        lastFetchedSnapshots.current.set(sheetName, JSON.stringify(remoteValue));
      }
      setDataLoadError('');
      window.dispatchEvent(new CustomEvent('erp:sync-status', {
        detail: { status: 'synced', message: `Đã lưu thành công lên Supabase lúc ${new Date().toLocaleTimeString('vi-VN')}` }
      }));
    }).catch(error => {
      console.error(`Không thể lưu dữ liệu Supabase (${sheetName}):`, error);
      const message = error instanceof Error ? error.message : 'Không thể lưu dữ liệu lên Supabase.';
      setDataLoadError(message);
      window.dispatchEvent(new CustomEvent('erp:sync-status', {
        detail: { status: 'error', message: `Không thể lưu dữ liệu ${sheetName} lên Supabase: ${message}` }
      }));
    });
  }, [applySheetSnapshot, user]);
  const flushVoiceNotesSave = useCallback(() => {
    if (voiceNotesSaveTimer.current !== null) {
      window.clearTimeout(voiceNotesSaveTimer.current);
      voiceNotesSaveTimer.current = null;
    }
    const snapshot = pendingVoiceNotesSnapshot.current;
    pendingVoiceNotesSnapshot.current = null;
    if (snapshot) persistDataStoreSnapshot('voiceNotes', snapshot);
  }, [persistDataStoreSnapshot]);
  useLayoutEffect(() => {
    flushVoiceNotesSaveRef.current = flushVoiceNotesSave;
    return () => {
      if (flushVoiceNotesSaveRef.current === flushVoiceNotesSave) {
        flushVoiceNotesSaveRef.current = null;
      }
    };
  }, [flushVoiceNotesSave]);
  const queueVoiceNotesSave = useCallback((snapshot: VoiceNote[]) => {
    pendingVoiceNotesSnapshot.current = snapshot;
    if (voiceNotesSaveTimer.current !== null) {
      window.clearTimeout(voiceNotesSaveTimer.current);
    }
    voiceNotesSaveTimer.current = window.setTimeout(flushVoiceNotesSave, 400);
  }, [flushVoiceNotesSave]);

  useEffect(() => { if (shouldPersistSnapshot('products', products)) persistDataStoreSnapshot('products', products); }, [products, shouldPersistSnapshot, persistDataStoreSnapshot]);
  useEffect(() => { if (shouldPersistSnapshot('materials', materials)) persistDataStoreSnapshot('materials', materials); }, [materials, shouldPersistSnapshot, persistDataStoreSnapshot]);
  useEffect(() => { if (shouldPersistSnapshot('expensesCat', expensesCat)) persistDataStoreSnapshot('expensesCat', expensesCat); }, [expensesCat, shouldPersistSnapshot, persistDataStoreSnapshot]);
  useEffect(() => { if (shouldPersistSnapshot('otherExpensesCat', otherExpensesCat)) persistDataStoreSnapshot('otherExpensesCat', otherExpensesCat); }, [otherExpensesCat, shouldPersistSnapshot, persistDataStoreSnapshot]);
  useEffect(() => { if (shouldPersistSnapshot('vehicles', vehicles)) persistDataStoreSnapshot('vehicles', vehicles); }, [vehicles, shouldPersistSnapshot, persistDataStoreSnapshot]);
  useEffect(() => { if (shouldPersistSnapshot('slips', slips)) persistDataStoreSnapshot('slips', slips); }, [slips, shouldPersistSnapshot, persistDataStoreSnapshot]);
  useEffect(() => {
    if (!shouldPersistSnapshot('expenses', expenses)) return;
    persistDataStoreSnapshot('expenses', expenses);
  }, [expenses, shouldPersistSnapshot, persistDataStoreSnapshot]);
  useEffect(() => { if (shouldPersistSnapshot('expenseAllocations', expenseAllocations)) persistDataStoreSnapshot('expenseAllocations', expenseAllocations); }, [expenseAllocations, shouldPersistSnapshot, persistDataStoreSnapshot]);
  useEffect(() => { if (shouldPersistSnapshot('mileageLogs', mileageLogs)) persistDataStoreSnapshot('mileageLogs', mileageLogs); }, [mileageLogs, shouldPersistSnapshot, persistDataStoreSnapshot]);
  useEffect(() => { if (shouldPersistSnapshot('depositSlips', depositSlips)) persistDataStoreSnapshot('depositSlips', depositSlips); }, [depositSlips, shouldPersistSnapshot, persistDataStoreSnapshot]);
  useEffect(() => { if (shouldPersistSnapshot('contracts', contracts)) persistDataStoreSnapshot('contracts', contracts); }, [contracts, shouldPersistSnapshot, persistDataStoreSnapshot]);
  useEffect(() => { if (shouldPersistSnapshot('voiceNotes', voiceNotes)) queueVoiceNotesSave(voiceNotes); }, [voiceNotes, shouldPersistSnapshot, queueVoiceNotesSave]);
  useEffect(() => {
    if (!shouldPersistSnapshot('knittingExportSlips', knittingExportSlips)) return;
    persistDataStoreSnapshot('knittingExportSlips', knittingExportSlips);
  }, [knittingExportSlips, shouldPersistSnapshot, persistDataStoreSnapshot]);
  useEffect(() => { if (shouldPersistSnapshot('defectiveGoodsImportSlips', defectiveGoodsImportSlips)) persistDataStoreSnapshot('defectiveGoodsImportSlips', defectiveGoodsImportSlips); }, [defectiveGoodsImportSlips, shouldPersistSnapshot, persistDataStoreSnapshot]);
  useEffect(() => {
    if (shouldPersistSnapshot('systemConfig', systemConfiguration)) {
      persistDataStoreSnapshot('systemConfig', systemConfiguration ? [systemConfiguration] : []);
    }
  }, [systemConfiguration, shouldPersistSnapshot, persistDataStoreSnapshot]);
  useEffect(() => {
    persistenceEffectsMounted.current = true;
  }, []);

  const sortAZ = <T extends object>(list: T[], key: keyof T): T[] => {
    return [...list].sort((a, b) => String(a[key]).localeCompare(String(b[key]), 'vi', { sensitivity: 'base' }));
  };

  const canWrite = (permission: Permission) => {
    if (hasPermission(permission)) return true;
    const message = 'Tài khoản hiện tại không có quyền thực hiện thao tác này.';
    console.warn(message, { permission, user: user?.username });
    window.dispatchEvent(new CustomEvent('erp:permission-denied', { detail: message }));
    return false;
  };

  const addProduct = async (item: CategoryItem) => {
    if (!canWrite('manage_settings')) return;
    const next = sortCategoryItemsAZ([...products, item]);
    setProducts(next);
    return await persistDirectly('products', next);
  };
  const updateProduct = async (item: CategoryItem) => {
    if (!canWrite('manage_settings')) return;
    const next = sortCategoryItemsAZ(products.map(p => String(p.id) === String(item.id) ? item : p));
    setProducts(next);
    return await persistDirectly('products', next);
  };
  const deleteProduct = async (id: number | string) => {
    if (!canWrite('manage_settings')) return;
    const next = products.filter(p => String(p.id) !== String(id));
    setProducts(next);
    return await persistDirectly('products', next);
  };

  const addMaterial = async (item: CategoryItem) => {
    if (!canWrite('manage_settings')) return;
    const next = sortCategoryItemsAZ([...materials, item]);
    setMaterials(next);
    return await persistDirectly('materials', next);
  };
  const updateMaterial = async (item: CategoryItem) => {
    if (!canWrite('manage_settings')) return;
    const next = sortCategoryItemsAZ(materials.map(m => String(m.id) === String(item.id) ? item : m));
    setMaterials(next);
    return await persistDirectly('materials', next);
  };
  const deleteMaterial = async (id: number | string) => {
    if (!canWrite('manage_settings')) return;
    const next = materials.filter(m => String(m.id) !== String(id));
    setMaterials(next);
    return await persistDirectly('materials', next);
  };

  const addExpenseCat = async (item: CategoryItem) => {
    if (!canWrite('manage_settings')) return;
    const next = sortCategoryItemsAZ([...expensesCat, item]);
    setExpensesCat(next);
    return await persistDirectly('expensesCat', next);
  };
  const updateExpenseCat = async (item: CategoryItem) => {
    if (!canWrite('manage_settings')) return;
    const next = sortCategoryItemsAZ(expensesCat.map(e => String(e.id) === String(item.id) ? item : e));
    setExpensesCat(next);
    return await persistDirectly('expensesCat', next);
  };
  const deleteExpenseCat = async (id: number | string) => {
    if (!canWrite('manage_settings')) return;
    const next = expensesCat.filter(e => String(e.id) !== String(id));
    setExpensesCat(next);
    return await persistDirectly('expensesCat', next);
  };

  const addOtherExpenseCat = async (item: CategoryItem) => {
    if (!canWrite('manage_settings')) return;
    const next = sortCategoryItemsAZ([...otherExpensesCat, item]);
    setOtherExpensesCat(next);
    return await persistDirectly('otherExpensesCat', next);
  };
  const updateOtherExpenseCat = async (item: CategoryItem) => {
    if (!canWrite('manage_settings')) return;
    const next = sortCategoryItemsAZ(otherExpensesCat.map(e => String(e.id) === String(item.id) ? item : e));
    setOtherExpensesCat(next);
    return await persistDirectly('otherExpensesCat', next);
  };
  const deleteOtherExpenseCat = async (id: number | string) => {
    if (!canWrite('manage_settings')) return;
    const next = otherExpensesCat.filter(e => String(e.id) !== String(id));
    setOtherExpensesCat(next);
    return await persistDirectly('otherExpensesCat', next);
  };

  const addVehicle = async (item: VehicleCategoryItem) => {
    if (!canWrite('manage_settings')) return;
    const next = sortAZ([...vehicles, item], 'vehicleName');
    setVehicles(next);
    return await persistDirectly('vehicles', next);
  };
  const updateVehicle = async (item: VehicleCategoryItem) => {
    if (!canWrite('manage_settings')) return;
    const next = sortAZ(vehicles.map(v => String(v.id) === String(item.id) ? item : v), 'vehicleName');
    setVehicles(next);
    return await persistDirectly('vehicles', next);
  };
  const deleteVehicle = async (id: number | string) => {
    if (!canWrite('manage_settings')) return;
    const next = vehicles.filter(v => String(v.id) !== String(id));
    setVehicles(next);
    return await persistDirectly('vehicles', next);
  };

  // XỬ LÝ PHIẾU KHO (ĐỒNG BỘ TRỰC TIẾP LÊN HỆ THỐNG & TỰ ĐỘNG LƯU SHEET)
  const getSlipWritePermission = (slip: SlipItem): Permission =>
    slip.type === 'XUAT_KS_TRA_CTY' ||
    (String(slip.type).includes('KS') && String(slip.type).includes('TRA'))
      ? 'manage_frame_returns'
      : 'manage_settings';
  const getSlipModuleName = (slip: SlipItem) =>
    String(slip.type).includes('KS') || String(slip.type).includes('KHUNG')
      ? 'Báo cáo NXT Khung Sơn'
      : String(slip.type).includes('SUA_KHOAN')
        ? 'Báo cáo NXT Hàng Đan & Sửa Khoán'
        : 'Phiếu Kho';
  const isMaterialExpense = (expense: ExpenseItem) =>
    Array.isArray(expense.items) && expense.items.some(item => item.sourceType === 'Nguyên liệu');
  const getExpenseModuleName = (expense: ExpenseItem) =>
    isMaterialExpense(expense) ? 'Báo cáo NXT Nguyên Phụ Liệu / Phiếu Chi' : 'Phiếu Chi';
  const changedFields = <T extends object>(before: T, after: T, fieldNames: Partial<Record<keyof T, string>>) =>
    (Object.keys(fieldNames) as Array<keyof T>)
      .filter(key => JSON.stringify(before[key]) !== JSON.stringify(after[key]))
      .map(key => fieldNames[key])
      .filter((name): name is string => Boolean(name));

  const addSlip = async (slip: SlipItem) => {
    if (!canWrite(getSlipWritePermission(slip))) return;
    const next = [slip, ...slips.filter(s => String(s.id) !== String(slip.id))];
    setSlips(next);
    if (user) logAction(user, 'CREATE', getSlipModuleName(slip), `Tạo phiếu ${slip.slipNo || slip.type}: ${slip.productCode}, SL ${slip.quantity}`, slip.id);
    return await persistDirectly('slips', next);
  };
  const updateSlip = async (slip: SlipItem) => {
    if (!canWrite(getSlipWritePermission(slip))) return;
    const existing = slips.find(item => String(item.id) === String(slip.id));
    const next = slips.map(s => String(s.id) === String(slip.id) ? slip : s);
    setSlips(next);
    if (existing && user) logAction(user, 'UPDATE', getSlipModuleName(slip), `Cập nhật phiếu ${slip.slipNo || slip.type}: ${slip.productCode}, SL ${slip.quantity}`, slip.id);
    return await persistDirectly('slips', next);
  };
  // HÀM XÓA PHIẾU CHUẨN XÁC (HỖ TRỢ XÓA THEO ID HOẶC SỐ PHIẾU)
  const deleteSlip = async (targetKey: number | string) => {
    const existing = slips.find(s => String(s.id) === String(targetKey) || String(s.slipNo) === String(targetKey));
    if (existing && !canWrite('manage_settings')) return;
    const next = slips.filter(s => 
      String(s.id) !== String(targetKey) && String(s.slipNo) !== String(targetKey)
    );
    setSlips(next);
    if (existing && user) logAction(user, 'DELETE', getSlipModuleName(existing), `Xóa phiếu ${existing.slipNo || existing.type}: ${existing.productCode}`, existing.id);
    return await persistDirectly('slips', next);
  };

  const addExpense = async (expense: ExpenseItem) => {
    if (!canWrite('manage_expenses')) return;
    if (!user?.id) return;
    const nextExpenses = [expense, ...expenses.filter(item => String(item.id) !== String(expense.id))];
    setExpenses(nextExpenses);
    if (user) {
      logAction(
        user,
        'CREATE',
        getExpenseModuleName(expense),
        `Tạo phiếu chi ${expense.expenseCode || expense.expenseName || expense.id}, số tiền ${Number(expense.amount) || 0}`,
        expense.id
      );
    }
    return await persistDirectly('expenses', nextExpenses);
  };
  const updateExpense = async (expense: ExpenseItem) => {
    if (!canWrite('manage_expenses')) return;
    if (!user?.id) return;
    const existing = expenses.find(item => String(item.id) === String(expense.id));
    const nextExpenses = existing
      ? expenses.map(item => String(item.id) === String(expense.id) ? expense : item)
      : [expense, ...expenses];
    setExpenses(nextExpenses);
    if (existing && user) {
      const changed = changedFields(existing, expense, {
        date: 'ngày', amount: 'số tiền', vatRatePercent: 'thuế suất VAT',
        vatAmount: 'tiền thuế', category: 'khoản mục', expenseName: 'tên khoản chi',
        items: 'danh sách mặt hàng', note: 'ghi chú'
      });
      logAction(user, 'UPDATE', getExpenseModuleName(expense), `Cập nhật phiếu chi ${expense.expenseCode || expense.expenseName || expense.id}; thay đổi: ${changed.join(', ') || 'không đổi trường theo dõi'}`, expense.id);
    }
    return await persistDirectly('expenses', nextExpenses);
  };
  const deleteExpense = async (id: number | string) => {
    if (!canWrite('delete_expenses')) return;
    if (!user?.id) return;
    const existing = expenses.find(item => String(item.id) === String(id));
    const nextExpenses = expenses.filter(item => String(item.id) !== String(id));
    setExpenses(nextExpenses);
    if (existing && user) logAction(user, 'DELETE', getExpenseModuleName(existing), `Xóa phiếu chi ${existing.expenseCode || existing.expenseName || id}, số tiền ${Number(existing.amount) || 0}`, id);
    return await persistDirectly('expenses', nextExpenses);
  };
  const saveExpenseAllocation = async (allocation: ExpenseAllocation) => {
    if (!canWrite('manage_expenses')) return;
    const exists = expenseAllocations.some(item => item.sourceId === allocation.sourceId);
    const next = exists
      ? expenseAllocations.map(item => item.sourceId === allocation.sourceId ? allocation : item)
      : [...expenseAllocations, allocation];
    setExpenseAllocations(next);
    return await persistDirectly('expenseAllocations', next);
  };

  const addMileageLog = async (log: MileageLog) => {
    const nextLogs = [log, ...mileageLogs];
    setMileageLogs(nextLogs);
    const nextVehicles = vehicles.map(v => v.plateNo === log.plateNo ? { ...v, currentKm: log.endKm } : v);
    setVehicles(nextVehicles);
    await Promise.all([
      persistDirectly('mileageLogs', nextLogs),
      persistDirectly('vehicles', nextVehicles)
    ]);
  };
  const updateMileageLog = async (log: MileageLog) => {
    const previousLog = mileageLogs.find(item => item.id === log.id);
    const nextLogs = mileageLogs.map(item => item.id === log.id ? log : item);
    setMileageLogs(nextLogs);
    const affectedPlates = new Set([previousLog?.plateNo, log.plateNo].filter(Boolean));
    const nextVehicles = vehicles.map(vehicle => {
      if (!affectedPlates.has(vehicle.plateNo)) return vehicle;
      const relatedLogs = nextLogs
        .filter(item => item.plateNo === vehicle.plateNo)
        .sort((first, second) => String(second.date || '').localeCompare(String(first.date || '')));
      return relatedLogs[0] ? { ...vehicle, currentKm: Number(relatedLogs[0].endKm) || 0 } : vehicle;
    });
    setVehicles(nextVehicles);
    await Promise.all([
      persistDirectly('mileageLogs', nextLogs),
      persistDirectly('vehicles', nextVehicles)
    ]);
  };
  const deleteMileageLog = async (id: number) => {
    const deletedLog = mileageLogs.find(item => item.id === id);
    const nextLogs = mileageLogs.filter(item => item.id !== id);
    setMileageLogs(nextLogs);
    if (!deletedLog) {
      return await persistDirectly('mileageLogs', nextLogs);
    }
    const nextVehicles = vehicles.map(vehicle => {
      if (vehicle.plateNo !== deletedLog.plateNo) return vehicle;
      const remainingLogs = nextLogs
        .filter(item => item.plateNo === vehicle.plateNo)
        .sort((first, second) => String(second.date || '').localeCompare(String(first.date || '')));
      return remainingLogs[0]
        ? { ...vehicle, currentKm: Number(remainingLogs[0].endKm) || 0 }
        : vehicle;
    });
    setVehicles(nextVehicles);
    await Promise.all([
      persistDirectly('mileageLogs', nextLogs),
      persistDirectly('vehicles', nextVehicles)
    ]);
  };

  const addDepositSlip = async (slip: DepositSlip) => {
    if (!canWrite('manage_contracts')) return;
    const next = [slip, ...depositSlips];
    setDepositSlips(next);
    if (user) logAction(user, 'CREATE', 'HĐ Cty', `Ghi nhận tiền cọc ${slip.amount} cho ${slip.contractNo}`, slip.id);
    return await persistDirectly('depositSlips', next);
  };

  const saveInvestmentEntries = async (entries: InvestmentEntry[]) => {
    if (!canWrite('manage_contracts')) return;
    writeStoredInvestmentEntries(entries, true);
    setInvestmentEntries(entries);
    return await persistDirectly('investmentEntries', entries);
  };

  const getContractModule = (item: ContractItem) =>
    item.contractType === 'SUB' ? 'HĐ Tổ Đan' : 'HĐ Cty';
  const addContract = async (item: ContractItem) => {
    if (!canWrite('manage_contracts')) return;
    const next = [item, ...contracts.filter(c => String(c.id) !== String(item.id))];
    setContracts(next);
    if (user) logAction(user, 'CREATE', getContractModule(item), `Tạo hợp đồng ${item.contractNo}: ${item.productCode}, SL ${item.quantity}`, item.id);
    return await persistDirectly('contracts', next);
  };
  const updateContract = async (item: ContractItem) => {
    const existing = contracts.find(contract => String(contract.id) === String(item.id));
    const updatedItem = existing?.completionSettlement && !item.completionSettlement
      ? { ...item, completionSettlement: existing.completionSettlement }
      : item;
    const { receivedGoodsLogs: previousReceipts, ...previousContract } = existing || {} as ContractItem;
    const { receivedGoodsLogs: nextReceipts, ...nextContract } = updatedItem;
    const onlyReceivedGoodsChanged = Boolean(existing) &&
      JSON.stringify(previousContract) === JSON.stringify(nextContract) &&
      JSON.stringify(previousReceipts) !== JSON.stringify(nextReceipts);
    if (!canWrite(onlyReceivedGoodsChanged ? 'manage_knitting_receipts' : 'manage_contracts')) return;
    const next = contracts.map(c => String(c.id) === String(updatedItem.id) ? updatedItem : c);
    setContracts(next);
    if (existing && user) {
      logAction(
        user,
        'UPDATE',
        getContractModule(updatedItem),
        onlyReceivedGoodsChanged
          ? `Cập nhật nhận hàng/công nợ tổ đan ${updatedItem.contractNo}`
          : `Cập nhật hợp đồng ${updatedItem.contractNo}; thay đổi: ${changedFields(existing, updatedItem, {
            quantity: 'số lượng', unitPrice: 'đơn giá', totalAmount: 'thành tiền',
            requiredDeposit: 'tiền cọc', dueDate: 'hạn giao', depositDate: 'ngày nhận cọc',
            companyName: 'công ty', craftGroupLeader: 'tổ đan', accompanyingMaterials: 'nguyên phụ liệu',
            settlementAttachments: 'tệp thanh lý HĐ'
          }).join(', ') || 'không đổi trường theo dõi'}`,
        updatedItem.id
      );
    }
    return await persistDirectly('contracts', next);
  };
  const saveContractGroup = async (
    items: ContractItem[],
    removeIds: Array<number | string> = []
  ) => {
    if (!canWrite('manage_contracts')) return;
    const removedIds = new Set(removeIds.map(String));
    const updatesById = new Map(items.map(item => [String(item.id), item]));
    const next = contracts
      .filter(item => !removedIds.has(String(item.id)) && !updatesById.has(String(item.id)))
      .concat(items.map(item => {
        const existing = contracts.find(current => String(current.id) === String(item.id));
        return existing?.completionSettlement && !item.completionSettlement
          ? { ...item, completionSettlement: existing.completionSettlement }
          : item;
      }));
    setContracts(next);
    if (user && items[0]) {
      const isExistingGroup = items.some(item =>
        contracts.some(current => String(current.id) === String(item.id))
      );
      logAction(
        user,
        isExistingGroup ? 'UPDATE' : 'CREATE',
        getContractModule(items[0]),
        `Lưu hợp đồng ${items[0].contractNo} gồm ${items.length} mã hàng`,
        items[0].id
      );
    }
    return await persistDirectly('contracts', next);
  };
  const completeParentContract = async (
    id: number | string,
    settlement: ContractSettlement
  ) => {
    if (!canWrite('manage_contracts')) return;
    const existing = contracts.find(contract => String(contract.id) === String(id));
    if (!existing || existing.contractType === 'SUB') {
      throw new Error('Không tìm thấy hợp đồng Công ty để chốt đối soát.');
    }
    if (existing.completionSettlement) {
      throw new Error('Hợp đồng này đã được chốt đối soát.');
    }

    const completedContract = {
      ...existing,
      isLiquidated: true,
      completionSettlement: settlement
    };
    const next = contracts.map(contract =>
      String(contract.id) === String(id) ? completedContract : contract
    );
    setContracts(next);
    const saved = await persistDirectly('contracts', next);
    if (user) {
      logAction(
        user,
        'UPDATE',
        'HĐ Cty',
        `Chốt hoàn thành hợp đồng ${existing.contractNo}; thực nhận ${settlement.totalReceived}`,
        existing.id
      );
    }
    return saved;
  };
  const deleteContract = async (
    id: number | string,
    contractCode?: string,
    nextContracts?: ContractItem[]
  ) => {
    if (!canWrite('delete_contracts')) return;
    const normalizedContractCode = String(contractCode || '').trim().toLocaleLowerCase('vi');
    const matchesContract = (item: ContractItem) => {
      const itemCode = String(item.contractCode || item.contractNo || '').trim().toLocaleLowerCase('vi');
      return String(item.id) === String(id) ||
        Boolean(normalizedContractCode && itemCode === normalizedContractCode);
    };
    const existing = contracts.find(matchesContract);
    const next = nextContracts ?? contracts.filter(item => !matchesContract(item));
    setContracts(next);
    if (existing && user) logAction(user, 'DELETE', getContractModule(existing), `Xóa hợp đồng ${existing.contractNo}`, id);
    return await persistDirectly('contracts', next);
  };
  const addKnittingExportSlips = async (newSlips: KnittingExportSlip[]) => {
    if (!canWrite('manage_knitting_exports')) return;
    if (newSlips.length === 0) return;
    const newIds = new Set(newSlips.map(slip => String(slip.id)));
    const next = [...newSlips, ...knittingExportSlips.filter(slip => !newIds.has(String(slip.id)))];
    setKnittingExportSlips(next);
    if (user) {
      const slipNo = newSlips[0].slipNo;
      const productCodes = Array.from(new Set(newSlips.map(slip => slip.productCode))).join(', ');
      logAction(
        user,
        'CREATE',
        'Xuất Hàng Đan',
        `Tạo phiếu ${slipNo} gồm ${newSlips.length} mã hàng: ${productCodes}`,
        newSlips[0].id
      );
    }
    return await persistDirectly('knittingExportSlips', next);
  };
  const addKnittingExportSlip = async (slip: KnittingExportSlip) =>
    addKnittingExportSlips([slip]);
  const updateKnittingExportSlip = async (slip: KnittingExportSlip) => {
    if (!canWrite('manage_knitting_exports')) return;
    const existing = knittingExportSlips.find(item => String(item.id) === String(slip.id));
    const next = knittingExportSlips.map(item => String(item.id) === String(slip.id) ? slip : item);
    setKnittingExportSlips(next);
    if (existing && user) logAction(user, 'UPDATE', 'Xuất Hàng Đan', `Cập nhật phiếu ${slip.slipNo}`, slip.id);
    return await persistDirectly('knittingExportSlips', next);
  };
  const deleteKnittingExportSlip = async (id: number | string) => {
    if (!canWrite('delete_knitting_exports')) return;
    const existing = knittingExportSlips.find(item => String(item.id) === String(id));
    const next = knittingExportSlips.filter(item => String(item.id) !== String(id));
    setKnittingExportSlips(next);
    if (existing && user) logAction(user, 'DELETE', 'Xuất Hàng Đan', `Xóa phiếu ${existing.slipNo}`, id);
    return await persistDirectly('knittingExportSlips', next);
  };
  const addDefectiveGoodsImportSlip = async (slip: DefectiveGoodsImportSlip) => {
    if (!canWrite('manage_contracts')) return;
    const next = [slip, ...defectiveGoodsImportSlips.filter(s => String(s.id) !== String(slip.id))];
    setDefectiveGoodsImportSlips(next);
    if (user) logAction(user, 'CREATE', 'Nhập Hàng Loại', `Tạo phiếu ${slip.slipNo}`, slip.id);
    return await persistDirectly('defectiveGoodsImportSlips', next);
  };
  const updateDefectiveGoodsImportSlip = async (slip: DefectiveGoodsImportSlip) => {
    if (!canWrite('manage_contracts')) return;
    const existing = defectiveGoodsImportSlips.find(item => String(item.id) === String(slip.id));
    const next = defectiveGoodsImportSlips.map(item => String(item.id) === String(slip.id) ? slip : item);
    setDefectiveGoodsImportSlips(next);
    if (existing && user) logAction(user, 'UPDATE', 'Nhập Hàng Loại', `Cập nhật phiếu ${slip.slipNo}`, slip.id);
    return await persistDirectly('defectiveGoodsImportSlips', next);
  };
  const deleteDefectiveGoodsImportSlip = async (id: number | string) => {
    if (!canWrite('manage_contracts')) return;
    const existing = defectiveGoodsImportSlips.find(item => String(item.id) === String(id));
    const next = defectiveGoodsImportSlips.filter(item => String(item.id) !== String(id));
    setDefectiveGoodsImportSlips(next);
    if (existing && user) logAction(user, 'DELETE', 'Nhập Hàng Loại', `Xóa phiếu ${existing.slipNo}`, id);
    return await persistDirectly('defectiveGoodsImportSlips', next);
  };
  const saveSystemConfiguration = async (configuration: SystemConfiguration) => {
    if (!canWrite('manage_settings')) return;
    setSystemConfiguration(configuration);
    return await persistDirectly('systemConfig', [configuration]);
  };
  const deleteSystemConfiguration = async () => {
    if (!canWrite('manage_settings')) return;
    setSystemConfiguration(null);
    return await persistDirectly('systemConfig', []);
  };

  return (
    <AppContext.Provider
      value={{
        products, materials, expensesCat, otherExpensesCat, vehicles,
        slips, 
        inventoryLogs: slips, // CHÍNH XÁC: Liên kết inventoryLogs với slips
        expenses, expenseAllocations, mileageLogs, depositSlips, contracts: contractsWithKnittingDeadlines, investmentEntries, saveInvestmentEntries, voiceNotes, setVoiceNotes, frameExports, knittingExportSlips, defectiveGoodsImportSlips, systemConfiguration, isDataLoaded, isRefreshing, dataLoadError, reloadData, reloadDataInBackground, isSystemConfigurationLoaded,
        addProduct, updateProduct, deleteProduct,
        addMaterial, updateMaterial, deleteMaterial,
        addExpenseCat, updateExpenseCat, deleteExpenseCat,
        addOtherExpenseCat, updateOtherExpenseCat, deleteOtherExpenseCat,
        addVehicle, updateVehicle, deleteVehicle,
        addSlip, updateSlip, deleteSlip,
        addInventoryLog: addSlip,          // CHÍNH XÁC: Liên kết addInventoryLog
        updateInventoryLog: updateSlip,   // CHÍNH XÁC: Liên kết updateInventoryLog
        deleteInventoryLog: deleteSlip,   // CHÍNH XÁC: Liên kết deleteInventoryLog
        addExpense, updateExpense, deleteExpense, saveExpenseAllocation, addMileageLog, updateMileageLog, deleteMileageLog, addDepositSlip,
        addContract, updateContract, saveContractGroup, completeParentContract, deleteContract, addKnittingExportSlip, updateKnittingExportSlip,
        deleteKnittingExportSlip, addKnittingExportSlips, addDefectiveGoodsImportSlip, updateDefectiveGoodsImportSlip,
        deleteDefectiveGoodsImportSlip, saveSystemConfiguration, deleteSystemConfiguration
      }}
    >
      {children}
    </AppContext.Provider>
  );
};

export const useApp = () => {
  const context = useContext(AppContext);
  if (!context) throw new Error('useApp phải được sử dụng trong AppProvider');
  return context;
};