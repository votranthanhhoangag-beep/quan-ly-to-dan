import ExcelExportTable from './ExcelExportTable';
import { useCallback, useMemo, useRef, useState, type FormEvent } from 'react';
import type { CategoryItem, ContractItem, KnittingExportSlip, SlipItem } from '../context/AppContext';
import { useApp } from '../context/AppContext';
import { usePersistentFormDraft } from '../hooks/usePersistentFormDraft';
import { getLatestMaterialUnitPrice, normalizeMaterialSearch } from '../utils/materialSearch';
import { exportTableToExcel } from '../utils/exportExcel';
import { normalizeFilterDate, normalizeFilterText } from '../utils/listFilters';

interface RepairFormLine {
  id: string;
  productCode: string;
  productName: string;
  quantity: string;
  bundleQuantity: string;
  sizeQuantities: Record<string, string>;
  goodQuantity?: string;
  goodBundleQuantity?: string;
  goodSizeQuantities?: Record<string, string>;
  defectiveQuantity?: string;
  defectiveBundleQuantity?: string;
  defectiveSizeQuantities?: Record<string, string>;
  bundleUnitPrice: string;
  sizeUnitPrices: Record<string, string>;
  itemTypeOption: 'CAI' | 'CA_HAI';
  sourceDefectiveGoodsImportSlipId?: number | string;
  sourceDefectiveStockSourceId?: string;
  sourceKnittingExportSlipId?: number | string;
}

interface RepairStockLine {
  id: string;
  productCode: string;
  productName: string;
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
  sourceDefectiveGoodsImportSlipId?: number | string;
  sourceDefectiveStockSourceId?: string;
  sourceKnittingExportSlipId?: number | string;
}

interface DefectiveRepairSource {
  id: string;
  productCode: string;
  productName: string;
  label: string;
  date: string;
  bundles: number;
  sizes: Record<string, number>;
  sourceContractId?: number | string;
  sourceReceiptId?: string;
  defectiveGoodsImportSlipId?: number | string;
  knittingExportSlipId?: number | string;
}

type MaterialUnit = string;

interface AccompanyingMaterial {
  materialId: number;
  materialCode: string;
  materialName: string;
  quantity: number;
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
  quantity: string;
  unitPrice: string;
  isDropdownOpen: boolean;
}

interface StockCounts {
  productCode: string;
  productName: string;
  sizeCount: number;
  sizes: Record<string, number>;
}

type StockQuality = 'qualified' | 'defective';

type QualityStockBucket = Record<StockQuality, Map<string, StockCounts>>;

type InventoryReportTab = 'stock' | 'repair-export' | 'repair-receipt';

const normalizeProductSearch = (value: unknown) => String(value ?? '')
  .toLocaleLowerCase('vi')
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .replace(/đ/g, 'd')
  .replace(/[^a-z0-9]/g, '');

const getExplicitStockQuality = (value: unknown): StockQuality | null => {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  const qualifiedFlag = record.is_qualified ?? record.isQualified;
  if (typeof qualifiedFlag === 'boolean') return qualifiedFlag ? 'qualified' : 'defective';
  if (qualifiedFlag === 1 || qualifiedFlag === 0) return qualifiedFlag === 1 ? 'qualified' : 'defective';
  if (typeof qualifiedFlag === 'string') {
    const normalizedFlag = qualifiedFlag.trim().toLocaleLowerCase('vi');
    if (['true', '1', 'yes'].includes(normalizedFlag)) return 'qualified';
    if (['false', '0', 'no'].includes(normalizedFlag)) return 'defective';
  }
  const status = String(record.quality || record.qualityStatus || record.quality_status || record.status || '')
    .trim()
    .toLocaleLowerCase('vi');
  if (['đạt', 'dat', 'hàng đạt', 'hang dat', 'qualified', 'good'].includes(status)) return 'qualified';
  if (['loại', 'loai', 'hàng loại', 'hang loai', 'lỗi', 'loi', 'defective', 'rejected', 'không đạt', 'khong dat'].includes(status)) {
    return 'defective';
  }
  return null;
};

const getStockQuality = (value: unknown, fallback: StockQuality): StockQuality =>
  getExplicitStockQuality(value) || fallback;

const getReceiptQuantityInContractUnits = (
  contract: ContractItem,
  receipt: NonNullable<ContractItem['receivedGoodsLogs']>[number]
) => {
  const quantity = Number(receipt.quantity) || 0;
  const sizeCounts = Object.entries(receipt.sizeQuantities || {})
    .filter(([size]) => size !== 'Bộ')
    .map(([, count]) => Number(count) || 0);
  const completeSets = sizeCounts.length ? Math.min(...sizeCounts) : 0;
  const hasExplicitBundles = Object.prototype.hasOwnProperty.call(receipt.sizeQuantities || {}, 'Bộ');
  const bundles = hasExplicitBundles
    ? Number(receipt.sizeQuantities?.['Bộ']) || 0
    : quantity;
  const itemTypeOption = receipt.itemTypeOption || contract.itemTypeOption;
  if (itemTypeOption === 'CAI') return completeSets || quantity;
  if (itemTypeOption === 'CA_HAI') return bundles + completeSets;
  return bundles;
};

const getToday = () => {
  const today = new Date();
  return `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
};

const getDefaultDueDate = () => {
  const dueDate = new Date();
  dueDate.setDate(dueDate.getDate() + 2);
  return `${dueDate.getFullYear()}-${String(dueDate.getMonth() + 1).padStart(2, '0')}-${String(dueDate.getDate()).padStart(2, '0')}`;
};

const getPiecesPerSet = (productCode: string) => {
  const count = Number(/\/(\d+)\s*$/.exec(String(productCode || '').trim())?.[1]);
  return Number.isInteger(count) && count > 1 && count <= 20 ? count : 1;
};

const getSizeKeys = (contract: ContractItem | undefined, sizeCount: number) => {
  const configuredSizes = contract?.sizeQuantities;
  const configured = Object.keys(
    configuredSizes && typeof configuredSizes === 'object' ? configuredSizes : {}
  )
    .filter(size => size !== 'Bộ')
    .sort((first, second) => first.localeCompare(second, 'vi', { numeric: true }));
  return Array.from({ length: sizeCount }, (_, index) => configured[index] || `Cái ${index + 1}`);
};

const normalizeSizeCounts = (
  quantities: Record<string, number | string> | undefined,
  sizeKeys: string[]
) => {
  const normalized = Object.fromEntries(sizeKeys.map((_, index) => [`Cái ${index + 1}`, 0]));
  const safeQuantities = quantities && typeof quantities === 'object' ? quantities : {};
  Object.entries(safeQuantities).forEach(([key, value]) => {
    if (key === 'Bộ') return;
    const exactIndex = sizeKeys.indexOf(key);
    const suffixIndex = /(?:Cái|Size)\s*(\d+)$/i.exec(key)?.[1];
    const numericIndex = /^\d+$/.test(key) ? key : undefined;
    const index = exactIndex >= 0
      ? exactIndex
      : /^cái$/i.test(key) ? 0
      : numericIndex !== undefined
        ? Number(numericIndex) === 0 ? 0 : Number(numericIndex) - 1
        : suffixIndex ? Number(suffixIndex) - 1 : -1;
    const targetKey = `Cái ${index + 1}`;
    if (index >= 0 && index < sizeKeys.length) {
      normalized[targetKey] += Number(value) || 0;
    }
  });
  return normalized;
};

const getWholeSetBreakdown = (
  sizes: Record<string, number> | undefined,
  sizeCount: number
) => {
  const toWholePieceCount = (count: number) => {
    const nonnegativeCount = Math.max(0, Number(count) || 0);
    const precisionTolerance = Number.EPSILON * Math.max(1, nonnegativeCount) * 4;
    return Math.floor(nonnegativeCount + precisionTolerance);
  };
  if (sizeCount <= 1) {
    const pieces = Object.values(sizes || {})
      .reduce((sum, count) => sum + toWholePieceCount(count), 0);
    return { completeSets: pieces, looseSizes: {} as Record<string, number>, looseCount: 0 };
  }

  const normalizedSizes = Object.fromEntries(
    Object.entries(sizes || {}).map(([size, count]) => [
      size,
      toWholePieceCount(count)
    ])
  );
  const sizeValues = Array.from({ length: sizeCount }, (_, index) => (
    normalizedSizes[`Cái ${index + 1}`] || 0
  ));
  const completeSets = sizeValues.length > 0 ? Math.max(0, Math.floor(Math.min(...sizeValues))) : 0;
  const looseSizes = Object.fromEntries(
    Object.entries(normalizedSizes).map(([size, count]) => [
      size,
      Math.max(0, count - completeSets)
    ])
  );
  const looseCount = Object.values(looseSizes)
    .reduce((sum, count) => sum + count, 0);
  return { completeSets, looseSizes, looseCount };
};

const getRepairLines = (slip: SlipItem): RepairStockLine[] => {
  if (!slip || typeof slip !== 'object') return [];
  if (Array.isArray(slip.repairLines)) {
    return slip.repairLines.filter(line => line && typeof line === 'object').map((line, index) => {
      const sizeQuantities = line.sizeQuantities && typeof line.sizeQuantities === 'object'
        ? line.sizeQuantities
        : {};
      const sizeUnitPrices = line.sizeUnitPrices && typeof line.sizeUnitPrices === 'object'
        ? line.sizeUnitPrices
        : undefined;
      return {
        id: String(line.id || `repair-line-${slip.id}-${index}`),
        productCode: String(line.productCode || ''),
        productName: String(line.productName || ''),
        sourceDefectiveGoodsImportSlipId: line.sourceDefectiveGoodsImportSlipId,
        sourceDefectiveStockSourceId: line.sourceDefectiveStockSourceId,
        sourceKnittingExportSlipId: line.sourceKnittingExportSlipId,
        quantity: Number(line.quantity) || 0,
        bundleQuantity: Number(line.bundleQuantity) || 0,
        sizeQuantities: normalizeSizeCounts(
          sizeQuantities,
          Array.from({ length: getPiecesPerSet(String(line.productCode || '')) }, (_, sizeIndex) => `Cái ${sizeIndex + 1}`)
        ),
        goodQuantity: line.goodQuantity === undefined ? undefined : Number(line.goodQuantity) || 0,
        goodBundleQuantity: line.goodBundleQuantity === undefined ? undefined : Number(line.goodBundleQuantity) || 0,
        goodSizeQuantities: line.goodSizeQuantities
          ? normalizeSizeCounts(
            line.goodSizeQuantities,
            Array.from({ length: getPiecesPerSet(String(line.productCode || '')) }, (_, sizeIndex) => `Cái ${sizeIndex + 1}`)
          )
          : undefined,
        defectiveQuantity: line.defectiveQuantity === undefined ? undefined : Number(line.defectiveQuantity) || 0,
        defectiveBundleQuantity: line.defectiveBundleQuantity === undefined ? undefined : Number(line.defectiveBundleQuantity) || 0,
        defectiveSizeQuantities: line.defectiveSizeQuantities
          ? normalizeSizeCounts(
            line.defectiveSizeQuantities,
            Array.from({ length: getPiecesPerSet(String(line.productCode || '')) }, (_, sizeIndex) => `Cái ${sizeIndex + 1}`)
          )
          : undefined,
        unitPrice: Number(line.unitPrice) || 0,
        bundleUnitPrice: line.bundleUnitPrice === undefined ? undefined : Number(line.bundleUnitPrice) || 0,
        sizeUnitPrices: sizeUnitPrices
          ? Object.fromEntries(Object.entries(sizeUnitPrices).map(([size, price]) => [size, Number(price) || 0]))
          : undefined,
        amount: Number(line.amount) || 0
      };
    });
  }
  return [{
    id: String(slip.id),
    productCode: slip.productCode,
    productName: slip.productName,
    sourceDefectiveGoodsImportSlipId: undefined,
    quantity: Number(slip.quantity) || 0,
    bundleQuantity: 0,
    sizeQuantities: normalizeSizeCounts(slip.sizeQuantities, Array.from(
      { length: getPiecesPerSet(slip.productCode) },
      (_, index) => `Cái ${index + 1}`
    )),
    unitPrice: 0,
    amount: Number(slip.repairTotal) || 0
  }];
};

const getKnittingDefectiveQuantities = (slip: KnittingExportSlip, sizeCount: number) => {
  const sizeKeys = Array.from({ length: sizeCount }, (_, index) => `Cái ${index + 1}`);
  const sizes = normalizeSizeCounts(slip.defectiveSizeQuantities, sizeKeys);
  const defectivePieces = Number(slip.defectivePieces) || 0;
  const legacyQuantity = !slip.defectiveSizeQuantities && defectivePieces <= 0 &&
    (Number(slip.defectiveBundles) || 0) <= 0
    ? Number(slip.defectiveContractQuantity) || 0
    : 0;
  const bundles = (Number(slip.defectiveBundles) || 0) || (sizeCount > 1 ? legacyQuantity : 0);
  if (sizeCount > 1 && !Object.values(sizes).some(quantity => quantity > 0) && defectivePieces > 0) {
    Object.keys(sizes).forEach(size => { sizes[size] += defectivePieces / sizeCount; });
  }
  const ordinaryQuantity = sizeCount === 1
    ? Object.values(sizes).reduce((sum, quantity) => sum + quantity, 0) || defectivePieces || legacyQuantity
    : 0;
  if (sizeCount === 1) sizes['Cái 1'] = ordinaryQuantity;
  return { bundles, sizes, ordinaryQuantity };
};

const getDefectiveReceiptSourceKey = (contractId: number | string, receiptId: string) =>
  `${String(contractId)}::${String(receiptId)}`;

const hasKnittingDefectiveQuantity = (slip: KnittingExportSlip) =>
  slip.is_graded !== false &&
  ((Number(slip.defectiveBundles) || 0) > 0 ||
    (Number(slip.defectivePieces) || 0) > 0 ||
    (Number(slip.defectiveContractQuantity) || 0) > 0 ||
    Object.values(slip.defectiveSizeQuantities || {}).some(quantity => Number(quantity) > 0));

const getGradedDefectiveSourceKeys = (slips: KnittingExportSlip[]) => new Set(
  slips
    .filter(hasKnittingDefectiveQuantity)
    .flatMap(slip => {
      const allocations = Array.isArray(slip.sourceAllocations) && slip.sourceAllocations.length > 0
        ? slip.sourceAllocations
        : [{ sourceContractId: slip.sourceContractId, sourceReceiptId: slip.sourceReceiptId }];
      return allocations.map(allocation =>
        getDefectiveReceiptSourceKey(allocation.sourceContractId, allocation.sourceReceiptId)
      );
    })
);

const createRepairLine = (): RepairFormLine => ({
  id: `repair-line-${crypto.randomUUID()}`,
  productCode: '',
  productName: '',
  quantity: '',
  bundleQuantity: '',
  sizeQuantities: {},
  bundleUnitPrice: '',
  sizeUnitPrices: {},
  itemTypeOption: 'CAI'
});

const createAccompanyingMaterialRow = (): AccompanyingMaterialFormRow => ({
  id: `repair-material-${crypto.randomUUID()}`,
  materialId: null,
  materialCode: '',
  materialName: '',
  query: '',
  unit: 'kg',
  quantity: '',
  unitPrice: '',
  isDropdownOpen: false
});

const formatNumber = (value: number) =>
  value.toLocaleString('vi-VN', { maximumFractionDigits: 2 });
const formatCurrency = (value: number) => `${value.toLocaleString('en-US', { maximumFractionDigits: 2 })} đ`;
const getAccompanyingMaterialAmount = (materials: SlipItem['accompanyingMaterials']) =>
  (Array.isArray(materials) ? materials : []).reduce((sum, material) => {
    const savedAmount = Number(material.amount);
    const amount = material.amount !== undefined && Number.isFinite(savedAmount)
      ? savedAmount
      : (Number(material.quantity) || 0) * (Number(material.unitPrice) || 0);
    return sum + amount;
  }, 0);
const parseFormattedNumber = (value: string) => Number(value.replace(/,/g, ''));
const formatNumberInput = (value: string) => {
  const cleaned = value.replace(/[^\d.]/g, '');
  const [whole, ...decimalParts] = cleaned.split('.');
  const formattedWhole = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return decimalParts.length ? `${formattedWhole}.${decimalParts.join('')}` : formattedWhole;
};
const getRepairLineAmount = (line: RepairStockLine) => {
  if (!line || typeof line !== 'object') return 0;
  if (line.bundleUnitPrice === undefined && line.sizeUnitPrices === undefined) {
    return Number(line.amount) || 0;
  }
  const legacyUnitPrice = Number(line.unitPrice) || 0;
  const bundleUnitPrice = Number(line.bundleUnitPrice ?? legacyUnitPrice);
  const sizeUnitPrices = line.sizeUnitPrices && typeof line.sizeUnitPrices === 'object'
    ? line.sizeUnitPrices
    : {};
  const bundleAmount = (Number(line.bundleQuantity) || 0) * bundleUnitPrice;
  const sizeAmount = Object.entries(line.sizeQuantities || {}).reduce((sum, [size, quantity]) => (
    sum + (Number(quantity) || 0) * (Number(sizeUnitPrices[size] ?? legacyUnitPrice) || 0)
  ), 0);
  const singleSizeAmount = getPiecesPerSet(line.productCode) === 1 && !Object.values(line.sizeQuantities || {}).some(value => Number(value) > 0)
    ? (Number(line.quantity) || 0) * (Number(sizeUnitPrices['Cái 1'] ?? legacyUnitPrice) || 0)
    : 0;
  return bundleAmount + sizeAmount + singleSizeAmount;
};
const getRepairFormLineAmount = (line: RepairFormLine) => {
  const piecesPerSet = getPiecesPerSet(line.productCode);
  const bundleAmount = (line.itemTypeOption === 'CA_HAI' ? Number(line.bundleQuantity) || 0 : 0) *
    (parseFormattedNumber(line.bundleUnitPrice) || 0);
  const sizeAmount = piecesPerSet === 1
    ? (Number(line.quantity) || 0) * (parseFormattedNumber(line.sizeUnitPrices['Cái 1'] || '') || 0)
    : Object.entries(line.sizeQuantities).reduce((sum, [size, quantity]) =>
      sum + (Number(quantity) || 0) * (parseFormattedNumber(line.sizeUnitPrices[size] || '') || 0), 0);
  return bundleAmount + sizeAmount;
};
const inputStyle = {
  width: '100%',
  boxSizing: 'border-box' as const,
  padding: '8px 9px',
  border: '1px solid #cbd5e1',
  borderRadius: '6px',
  backgroundColor: '#fff',
  color: '#1e293b'
};

export default function InventoryStockReport() {
  const repairDraft = usePersistentFormDraft('repair-export-slip');
  const repairReceiptDraft = usePersistentFormDraft('repair-receipt-slip');
  const {
    products: productsData,
    materials: materialsData,
    contracts: contractsData,
    slips: slipsData,
    knittingExportSlips: knittingExportSlipsData,
    defectiveGoodsImportSlips: defectiveGoodsImportSlipsData,
    expenses: expensesData,
    systemConfiguration,
    addSlip,
    updateSlip,
    deleteSlip
  } = useApp();
  const products = useMemo(() => Array.isArray(productsData) ? productsData.filter(Boolean) : [], [productsData]);
  const materials = useMemo(() => Array.isArray(materialsData) ? materialsData.filter(Boolean) : [], [materialsData]);
  const contracts = useMemo(() => Array.isArray(contractsData) ? contractsData.filter(Boolean) : [], [contractsData]);
  const slips = useMemo(() => Array.isArray(slipsData) ? slipsData.filter(Boolean) : [], [slipsData]);
  const knittingExportSlips = useMemo(
    () => Array.isArray(knittingExportSlipsData) ? knittingExportSlipsData.filter(Boolean) : [],
    [knittingExportSlipsData]
  );
  const defectiveGoodsImportSlips = useMemo(
    () => Array.isArray(defectiveGoodsImportSlipsData) ? defectiveGoodsImportSlipsData.filter(Boolean) : [],
    [defectiveGoodsImportSlipsData]
  );
  const expenses = useMemo(() => Array.isArray(expensesData) ? expensesData.filter(Boolean) : [], [expensesData]);
  const [reportStartDate, setReportStartDate] = useState('');
  const [reportEndDate, setReportEndDate] = useState('');
  const [productCodeFilter, setProductCodeFilter] = useState('');
  const stockTableRef = useRef<HTMLTableElement | null>(null);
  const [activeReportTab, setActiveReportTab] = useState<InventoryReportTab>('stock');
  const [date, setDate] = useState(getToday());
  const [discountPercent, setDiscountPercent] = useState('20');
  const [advance, setAdvance] = useState('');
  const [reason, setReason] = useState('');
  const [repairWorkerName, setRepairWorkerName] = useState('');
  const [repairWorkerZalo, setRepairWorkerZalo] = useState('');
  const [lines, setLines] = useState<RepairFormLine[]>([createRepairLine()]);
  const [repairProductCodeDropdownLineId, setRepairProductCodeDropdownLineId] = useState<string | null>(null);
  const [repairProductCodeDropdownQuery, setRepairProductCodeDropdownQuery] = useState('');
  const [accompanyingMaterials, setAccompanyingMaterials] = useState<AccompanyingMaterialFormRow[]>([
    createAccompanyingMaterialRow()
  ]);
  const [editingSlipId, setEditingSlipId] = useState<number | string | null>(null);
  const [error, setError] = useState('');
  const [shareSlip, setShareSlip] = useState<SlipItem | null>(null);
  const [exportingRepairImage, setExportingRepairImage] = useState(false);
  const sharePrintRef = useRef<HTMLDivElement>(null);
  const [receiptSourceSlipId, setReceiptSourceSlipId] = useState('');
  const [receiptDate, setReceiptDate] = useState(getToday());
  const [receiptDueDate, setReceiptDueDate] = useState('');
  const [receiptPaymentNote, setReceiptPaymentNote] = useState('');
  const [receiptLines, setReceiptLines] = useState<RepairFormLine[]>([]);
  const [receiptError, setReceiptError] = useState('');
  const [editingReceiptId, setEditingReceiptId] = useState<number | string | null>(null);

  const parsedDiscountPercent = Number(discountPercent);
  const isDiscountPercentValid = discountPercent.trim() !== '' &&
    Number.isFinite(parsedDiscountPercent) &&
    parsedDiscountPercent >= 0 &&
    parsedDiscountPercent <= 100;
  const getCompanyRepairPriceInfo = (productCode: string) => {
    const normalizedCode = productCode.trim().toLowerCase();
    if (!normalizedCode) return null;
    const companyContract = contracts.find(contract =>
      (contract.contractType === 'PARENT' || !contract.contractType) &&
      String(contract.productCode || '').trim().toLowerCase() === normalizedCode
    );
    if (!companyContract) return null;
    const companyUnitPrice = Number(companyContract.unitPrice);
    if (!Number.isFinite(companyUnitPrice) || companyUnitPrice < 0) return null;
    return {
      companyUnitPrice,
      maxRepairUnitPrice: isDiscountPercentValid
        ? companyUnitPrice * (1 - parsedDiscountPercent / 100)
        : null
    };
  };
  const isPriceAboveMaximum = (price: number, maximum: number) =>
    price > maximum + Math.max(1, Math.abs(maximum)) * Number.EPSILON * 10;
  const isRepairPriceOverLimit = (productCode: string, value: string) => {
    if (!value.trim()) return false;
    const maxRepairUnitPrice = getCompanyRepairPriceInfo(productCode)?.maxRepairUnitPrice;
    const repairUnitPrice = parseFormattedNumber(value);
    return maxRepairUnitPrice !== null && maxRepairUnitPrice !== undefined &&
      Number.isFinite(repairUnitPrice) &&
      isPriceAboveMaximum(repairUnitPrice, maxRepairUnitPrice);
  };
  const getPricedRepairUnits = (line: RepairFormLine) => {
    const piecesPerSet = getPiecesPerSet(line.productCode);
    const units: Array<{ label: string; price: string }> = [];
    if (piecesPerSet === 1 && Number(line.quantity) > 0) {
      units.push({ label: 'Cái lẻ Size 1', price: line.sizeUnitPrices['Cái 1'] || '' });
    }
    if (piecesPerSet > 1 && line.itemTypeOption === 'CA_HAI' && Number(line.bundleQuantity) > 0) {
      units.push({ label: 'Bộ nguyên', price: line.bundleUnitPrice });
    }
    Object.entries(line.sizeQuantities).forEach(([size, quantity]) => {
      if (Number(quantity) > 0) {
        units.push({ label: `Cái lẻ ${size}`, price: line.sizeUnitPrices[size] || '' });
      }
    });
    return units;
  };

  const repairSlips = useMemo(() => slips.filter(slip => slip?.type === 'XUAT_SUA_KHOAN'), [slips]);
  const repairReceiptSlips = useMemo(() => slips.filter(slip => slip?.type === 'NHAN_SUA_KHOAN'), [slips]);
  const hasRepairReceipt = (repairSlip: SlipItem) => repairReceiptSlips.some(receipt =>
    String(receipt.sourceRepairSlipId || '') === String(repairSlip.id) ||
    (Boolean(receipt.contractNo) && receipt.contractNo === repairSlip.slipNo)
  );
  const editingRepairReceipt = repairReceiptSlips.find(
    slip => String(slip.id) === String(editingReceiptId ?? '')
  );
  const editingRepairSource = editingRepairReceipt
    ? repairSlips.find(slip =>
      String(slip.id) === String(editingRepairReceipt.sourceRepairSlipId || '') ||
      slip.slipNo === editingRepairReceipt.contractNo
    )
    : undefined;
  const availableRepairSlips = repairSlips.filter(slip =>
    !hasRepairReceipt(slip) || String(slip.id) === String(editingRepairSource?.id || '')
  );
  const companyFrameReturnSlips = useMemo(() => slips.filter(slip =>
    slip?.type === 'XUAT_KS_TRA_CTY' && Array.isArray(slip.companyReturnLines)
  ), [slips]);
  const repairWorkerOptions = Array.from(new Map(
    contracts
      .filter(contract => contract.contractType === 'SUB' && contract.craftGroupLeader?.trim())
      .map(contract => {
        const name = String(contract.craftGroupLeader).trim();
        return [name.toLowerCase(), {
          name,
          phone: String(contract.zalo || contract.phone || '').trim()
        }] as const;
      })
  ).values());
  const productNames = useMemo(() => {
    const names = new Map<string, string>();
    products.forEach(product => {
      if (product.code) names.set(product.code.trim().toLowerCase(), product.name);
    });
    contracts.forEach(contract => {
      if (contract.productCode) names.set(contract.productCode.trim().toLowerCase(), contract.productName || '');
    });
    slips.forEach(slip => {
      if (slip.productCode) names.set(slip.productCode.trim().toLowerCase(), slip.productName || '');
    });
    defectiveGoodsImportSlips.forEach(slip => {
      if (slip.productCode) names.set(slip.productCode.trim().toLowerCase(), slip.productName || '');
    });
    return names;
  }, [products, contracts, slips, defectiveGoodsImportSlips]);
  const repairProductCodeOptions = useMemo(() => {
    const options = new Map<string, { code: string; name: string }>();
    const addOption = (codeValue: unknown, nameValue: unknown) => {
      const code = String(codeValue || '').trim();
      if (!code) return;
      const key = code.toLocaleLowerCase('vi');
      const current = options.get(key);
      const name = String(nameValue || '').trim();
      options.set(key, { code, name: current?.name || name });
    };
    products.forEach(product => addOption(product.code, product.name));
    contracts.forEach(contract => addOption(contract.productCode, contract.productName));
    slips.forEach(slip => addOption(slip.productCode, slip.productName));
    defectiveGoodsImportSlips.forEach(slip => addOption(slip.productCode, slip.productName));
    return Array.from(options.values());
  }, [products, contracts, slips, defectiveGoodsImportSlips]);
  const filteredRepairProductCodeOptions = useMemo(() => {
    const query = normalizeProductSearch(repairProductCodeDropdownQuery);
    if (!query) return repairProductCodeOptions;
    return repairProductCodeOptions.filter(option =>
      normalizeProductSearch(option.code).includes(query) ||
      normalizeProductSearch(option.name).includes(query)
    );
  }, [repairProductCodeDropdownQuery, repairProductCodeOptions]);
  const defectiveRepairSources = useMemo(() => {
    const gradedSourceKeys = getGradedDefectiveSourceKeys(knittingExportSlips);
    const receiptSources = new Map<string, DefectiveRepairSource>();
    knittingExportSlips
      .filter(slip => slip.is_graded !== false)
      .forEach(slip => {
        const sourceContractId = slip.sourceContractId;
        const sourceReceiptId = String(slip.sourceReceiptId || '');
        if (!sourceReceiptId) return;
        const sourceKey = getDefectiveReceiptSourceKey(sourceContractId, sourceReceiptId);
        const sourceId = `receipt:${JSON.stringify([String(sourceContractId), sourceReceiptId])}`;
        const contract = contracts.find(item => String(item.id) === String(sourceContractId));
        const sizeCount = getPiecesPerSet(slip.productCode);
        const defective = getKnittingDefectiveQuantities(slip, sizeCount);
        const current = receiptSources.get(sourceId) || {
          id: sourceId,
          productCode: slip.productCode,
          productName: slip.productName || productNames.get(slip.productCode.trim().toLowerCase()) || '',
          label: '',
          date: '',
          bundles: 0,
          sizes: Object.fromEntries(Array.from({ length: sizeCount }, (_, index) => [`Cái ${index + 1}`, 0])),
          sourceContractId,
          sourceReceiptId,
          knittingExportSlipId: slip.id,
          defectiveGoodsImportSlipId: defectiveGoodsImportSlips.find(importSlip =>
            getDefectiveReceiptSourceKey(importSlip.sourceContractId, importSlip.sourceReceiptId) === sourceKey
          )?.id
        };
        current.bundles += defective.bundles;
        Object.keys(current.sizes).forEach(size => {
          current.sizes[size] = (current.sizes[size] || 0) + (defective.sizes[size] || 0);
        });
        const receipt = contract?.receivedGoodsLogs?.find(log => String(log.id) === sourceReceiptId);
        current.date = String(receipt?.receivedDate || slip.date || '');
        current.label = `Phiếu nhận ${sourceReceiptId} · ${contract?.craftGroupLeader || 'Tổ Đan'} · HĐ ${contract?.contractNo || slip.sourceContractNo} · ${current.date || '—'}`;
        receiptSources.set(sourceId, current);
      });

    const importedSources: DefectiveRepairSource[] = defectiveGoodsImportSlips.flatMap(source => {
      const sourceKey = getDefectiveReceiptSourceKey(source.sourceContractId, source.sourceReceiptId);
      if (gradedSourceKeys.has(sourceKey)) return [];
      const sizeCount = getPiecesPerSet(source.productCode);
      const sizes = normalizeSizeCounts(
        source.sizeQuantities,
        Array.from({ length: sizeCount }, (_, index) => `Cái ${index + 1}`)
      );
      if (sizeCount === 1 && sizes['Cái 1'] === 0) sizes['Cái 1'] = Number(source.quantity) || 0;
      return [{
        id: `import:${String(source.id)}`,
        productCode: source.productCode,
        productName: source.productName,
        label: `${source.slipNo} · ${source.date} · Nhập hàng loại`,
        date: source.date,
        bundles: Number(source.bundleQuantity) || 0,
        sizes,
        sourceContractId: source.sourceContractId,
        sourceReceiptId: source.sourceReceiptId,
        defectiveGoodsImportSlipId: source.id
      }];
    });

    return [...receiptSources.values(), ...importedSources]
      .filter(source => source.bundles > 0 || Object.values(source.sizes).some(quantity => quantity > 0))
      .sort((first, second) => second.date.localeCompare(first.date) || first.label.localeCompare(second.label, 'vi'));
  }, [knittingExportSlips, contracts, defectiveGoodsImportSlips, productNames]);

  const newSlipNo = (() => {
    const year = date.slice(0, 4);
    const sequence = repairSlips.reduce((max, slip) => {
      const match = new RegExp(`^(\\d+)/${year}/SK$`).exec(slip.slipNo);
      return Math.max(max, Number(match?.[1]) || 0);
    }, 0) + 1;
    return `${String(sequence).padStart(2, '0')}/${year}/SK`;
  })();

  const updateLine = (id: string, updates: Partial<RepairFormLine>) => {
    setLines(current => current.map(line => line.id === id ? { ...line, ...updates } : line));
  };

  const isRepairLineFromSource = (line: RepairStockLine | RepairFormLine, source: DefectiveRepairSource) =>
    String(line.sourceDefectiveStockSourceId || '') === source.id ||
    (source.defectiveGoodsImportSlipId !== undefined &&
      String(line.sourceDefectiveGoodsImportSlipId || '') === String(source.defectiveGoodsImportSlipId)) ||
    (source.knittingExportSlipId !== undefined &&
      String(line.sourceKnittingExportSlipId || '') === String(source.knittingExportSlipId));

  const getRepairLineSourceBreakdown = (line: RepairStockLine) => {
    const sizeCount = getPiecesPerSet(line.productCode);
    const sizeKeys = Array.from({ length: sizeCount }, (_, index) => `Cái ${index + 1}`);
    const sizes = normalizeSizeCounts(line.sizeQuantities, sizeKeys);
    if (sizeCount === 1) sizes['Cái 1'] = Number(line.quantity) || 0;
    return { bundles: sizeCount > 1 ? Number(line.bundleQuantity) || 0 : 0, sizes };
  };

  const getDraftLineSourceBreakdown = (line: RepairFormLine) => {
    const sizeCount = getPiecesPerSet(line.productCode);
    const sizeKeys = Array.from({ length: sizeCount }, (_, index) => `Cái ${index + 1}`);
    const sizes = normalizeSizeCounts(
      Object.fromEntries(Object.entries(line.sizeQuantities).map(([size, quantity]) => [size, Number(quantity) || 0])),
      sizeKeys
    );
    if (sizeCount === 1) sizes['Cái 1'] = Number(line.quantity) || 0;
    return {
      bundles: sizeCount > 1 && line.itemTypeOption === 'CA_HAI' ? Number(line.bundleQuantity) || 0 : 0,
      sizes
    };
  };

  const getDraftLineRequiredSizes = (line: RepairFormLine) => {
    const sizeCount = getPiecesPerSet(line.productCode);
    const sizeKeys = Array.from({ length: sizeCount }, (_, index) => `Cái ${index + 1}`);
    const sizes = normalizeSizeCounts(
      Object.fromEntries(Object.entries(line.sizeQuantities).map(([size, quantity]) => [size, Number(quantity) || 0])),
      sizeKeys
    );
    const bundles = sizeCount > 1 && line.itemTypeOption === 'CA_HAI'
      ? Number(line.bundleQuantity) || 0
      : 0;
    if (sizeCount > 1) {
      sizeKeys.forEach(size => { sizes[size] += bundles; });
    } else {
      sizes['Cái 1'] = Number(line.quantity) || 0;
    }
    return { bundles, sizes };
  };

  const getDefectiveSourceAvailability = (
    source: DefectiveRepairSource,
    excludingRepairId?: number | string
  ) => {
    const used = { bundles: 0, sizes: Object.fromEntries(Object.keys(source.sizes).map(size => [size, 0])) };
    repairSlips
      .filter(slip => String(slip.id) !== String(excludingRepairId ?? ''))
      .flatMap(getRepairLines)
      .filter(line =>
        line.productCode.trim().toLowerCase() === source.productCode.trim().toLowerCase() &&
        isRepairLineFromSource(line, source)
      )
      .forEach(line => {
        const required = getRepairLineSourceBreakdown(line);
        used.bundles += required.bundles;
        Object.keys(used.sizes).forEach(size => {
          used.sizes[size] += required.sizes[size] || 0;
        });
      });
    return {
      bundles: Math.max(0, source.bundles - used.bundles),
      sizes: Object.fromEntries(Object.keys(source.sizes).map(size => [
        size,
        Math.max(0, (source.sizes[size] || 0) - (used.sizes[size] || 0))
      ]))
    };
  };

  const getDraftAwareDefectiveSourceAvailability = (
    source: DefectiveRepairSource,
    excludingLineId: string
  ) => {
    const availability = getDefectiveSourceAvailability(source, editingSlipId ?? undefined);
    lines
      .filter(line =>
        line.id !== excludingLineId &&
        line.productCode.trim().toLowerCase() === source.productCode.trim().toLowerCase() &&
        isRepairLineFromSource(line, source)
      )
      .forEach(line => {
        const required = getDraftLineSourceBreakdown(line);
        availability.bundles = Math.max(0, availability.bundles - required.bundles);
        Object.keys(availability.sizes).forEach(size => {
          availability.sizes[size] = Math.max(0, availability.sizes[size] - (required.sizes[size] || 0));
        });
      });
    return availability;
  };

  const getRepairSourceForLine = (line: RepairFormLine | RepairStockLine) =>
    defectiveRepairSources.find(source =>
      source.id === line.sourceDefectiveStockSourceId ||
      (source.defectiveGoodsImportSlipId !== undefined &&
        String(source.defectiveGoodsImportSlipId) === String(line.sourceDefectiveGoodsImportSlipId || '')) ||
      (source.knittingExportSlipId !== undefined &&
        String(source.knittingExportSlipId) === String(line.sourceKnittingExportSlipId || ''))
    );

  const selectDefectiveSource = (line: RepairFormLine, sourceId: string) => {
    const source = defectiveRepairSources.find(item => item.id === sourceId);
    if (!source) {
      updateLine(line.id, {
        sourceDefectiveStockSourceId: undefined,
        sourceDefectiveGoodsImportSlipId: undefined,
        sourceKnittingExportSlipId: undefined
      });
      return;
    }
    const availability = getDraftAwareDefectiveSourceAvailability(source, line.id);
    const sizeCount = getPiecesPerSet(source.productCode);
    updateLine(line.id, {
      sourceDefectiveStockSourceId: source.id,
      sourceDefectiveGoodsImportSlipId: source.defectiveGoodsImportSlipId === undefined
        ? undefined
        : String(source.defectiveGoodsImportSlipId),
      sourceKnittingExportSlipId: source.knittingExportSlipId === undefined
        ? undefined
        : String(source.knittingExportSlipId),
      productCode: source.productCode,
      productName: source.productName,
      quantity: sizeCount === 1 ? String(availability.sizes['Cái 1'] || 0) : '0',
      bundleQuantity: String(availability.bundles || 0),
      sizeQuantities: sizeCount === 1
        ? {}
        : Object.fromEntries(Object.entries(availability.sizes).map(([size, quantity]) => [size, String(quantity)])),
      itemTypeOption: sizeCount > 1 ? 'CA_HAI' : 'CAI'
    });
  };

  const getRepairReceiptProgress = (sourceSlipId: number | string, excludingReceiptId?: number | string | null) => {
    const progress = new Map<string, { bundles: number; sizes: Record<string, number> }>();
    let advanceApplied = 0;
    let materialApplied = 0;
    repairReceiptSlips
      .filter(receipt =>
        String(receipt.sourceRepairSlipId || '') === String(sourceSlipId) &&
        String(receipt.id) !== String(excludingReceiptId ?? '')
      )
      .forEach(receipt => {
        advanceApplied += Number(receipt.repairAdvanceApplied) || 0;
        materialApplied += Number(receipt.repairMaterialDeducted) || 0;
        getRepairLines(receipt).forEach(line => {
          const code = line.productCode.trim().toLowerCase();
          const current = progress.get(code) || { bundles: 0, sizes: {} };
          current.bundles += Number(line.bundleQuantity) || 0;
          const lineSizes = line.sizeQuantities || {};
          Object.entries(lineSizes).forEach(([size, quantity]) => {
            current.sizes[size] = (current.sizes[size] || 0) + (Number(quantity) || 0);
          });
          if (
            getPiecesPerSet(line.productCode) === 1 &&
            Object.values(lineSizes).every(quantity => Number(quantity) === 0)
          ) {
            current.sizes['Cái 1'] = (current.sizes['Cái 1'] || 0) + (Number(line.quantity) || 0);
          }
          progress.set(code, current);
        });
      });
    return { progress, advanceApplied, materialApplied };
  };

  const getRepairSourceLines = (slip: SlipItem) => {
    const byCode = new Map<string, RepairStockLine>();
    const priceTotals = new Map<string, {
      bundleQuantity: number;
      bundleAmount: number;
      sizeQuantities: Record<string, number>;
      sizeAmounts: Record<string, number>;
    }>();
    getRepairLines(slip).forEach(line => {
      const code = line.productCode.trim().toLowerCase();
      const sizeCount = getPiecesPerSet(line.productCode);
      const current = byCode.get(code) || {
        id: line.id,
        productCode: line.productCode,
        productName: line.productName,
        sourceDefectiveGoodsImportSlipId: line.sourceDefectiveGoodsImportSlipId,
        sourceDefectiveStockSourceId: line.sourceDefectiveStockSourceId,
        sourceKnittingExportSlipId: line.sourceKnittingExportSlipId,
        quantity: 0,
        bundleQuantity: 0,
        sizeQuantities: Object.fromEntries(Array.from({ length: sizeCount }, (_, index) => [`Cái ${index + 1}`, 0])),
        unitPrice: 0,
        bundleUnitPrice: 0,
        sizeUnitPrices: Object.fromEntries(Array.from({ length: sizeCount }, (_, index) => [`Cái ${index + 1}`, 0])),
        amount: 0
      };
      const totals = priceTotals.get(code) || {
        bundleQuantity: 0,
        bundleAmount: 0,
        sizeQuantities: {},
        sizeAmounts: {}
      };
      const sourceBundlePrice = Number(line.bundleUnitPrice ??
        ((Number(line.unitPrice) || 0) * (line.bundleUnitPrice === undefined ? sizeCount : 1))) || 0;
      totals.bundleQuantity += Number(line.bundleQuantity) || 0;
      totals.bundleAmount += (Number(line.bundleQuantity) || 0) * sourceBundlePrice;
      current.bundleQuantity += Number(line.bundleQuantity) || 0;
      Object.entries(line.sizeQuantities || {}).forEach(([size, quantity]) => {
        current.sizeQuantities[size] = (current.sizeQuantities[size] || 0) + (Number(quantity) || 0);
        const sizeQuantity = Number(quantity) || 0;
        const sizePrice = Number(line.sizeUnitPrices?.[size] ?? line.unitPrice) || 0;
        totals.sizeQuantities[size] = (totals.sizeQuantities[size] || 0) + sizeQuantity;
        totals.sizeAmounts[size] = (totals.sizeAmounts[size] || 0) + sizeQuantity * sizePrice;
      });
      if (sizeCount === 1 && Object.values(line.sizeQuantities || {}).every(quantity => Number(quantity) === 0)) {
        const sizeQuantity = Number(line.quantity) || 0;
        const sizePrice = Number(line.sizeUnitPrices?.['Cái 1'] ?? line.unitPrice) || 0;
        current.quantity += sizeQuantity;
        current.sizeQuantities['Cái 1'] = (current.sizeQuantities['Cái 1'] || 0) + sizeQuantity;
        totals.sizeQuantities['Cái 1'] = (totals.sizeQuantities['Cái 1'] || 0) + sizeQuantity;
        totals.sizeAmounts['Cái 1'] = (totals.sizeAmounts['Cái 1'] || 0) + sizeQuantity * sizePrice;
      }
      if (!current.productName && line.productName) current.productName = line.productName;
      byCode.set(code, current);
      priceTotals.set(code, totals);
    });
    return Array.from(byCode.entries()).map(([code, line]) => {
      const totals = priceTotals.get(code) || {
        bundleQuantity: 0,
        bundleAmount: 0,
        sizeQuantities: {},
        sizeAmounts: {}
      };
      const bundleUnitPrice = totals.bundleQuantity > 0
        ? totals.bundleAmount / totals.bundleQuantity
        : 0;
      const sizeUnitPrices = Object.fromEntries(Object.keys(line.sizeQuantities).map(size => [
        size,
        (totals.sizeQuantities[size] || 0) > 0
          ? (totals.sizeAmounts[size] || 0) / totals.sizeQuantities[size]
          : 0
      ]));
      return {
        ...line,
        bundleUnitPrice,
        sizeUnitPrices,
        unitPrice: sizeUnitPrices['Cái 1'] || 0
      };
    });
  };

  const getReceiptQualityBreakdown = (line: RepairFormLine, quality: 'good' | 'defective') => {
    const sizeCount = getPiecesPerSet(line.productCode);
    const hasQualitySplit = line.goodQuantity !== undefined ||
      line.goodBundleQuantity !== undefined ||
      line.goodSizeQuantities !== undefined ||
      line.defectiveQuantity !== undefined ||
      line.defectiveBundleQuantity !== undefined ||
      line.defectiveSizeQuantities !== undefined;
    const isGood = quality === 'good';
    if (sizeCount === 1) {
      const quantity = hasQualitySplit
        ? Number(isGood ? line.goodQuantity : line.defectiveQuantity) || 0
        : isGood ? Number(line.quantity) || 0 : 0;
      return {
        bundleQuantity: 0,
        sizeQuantities: { 'Cái 1': quantity },
        quantity
      };
    }
    const sizeKeys = Array.from({ length: sizeCount }, (_, index) => `Cái ${index + 1}`);
    const qualitySizes = isGood
      ? line.goodSizeQuantities || (hasQualitySplit ? {} : line.sizeQuantities)
      : line.defectiveSizeQuantities || {};
    const looseSizes = Object.fromEntries(sizeKeys.map(size => [size, Math.max(0, Number(qualitySizes?.[size]) || 0)]));
    const groupedBundles = Math.min(...Object.values(looseSizes));
    const savedBundles = isGood
      ? line.goodBundleQuantity
      : line.defectiveBundleQuantity;
    const directBundles = line.itemTypeOption === 'CA_HAI'
      ? Math.max(0, Number(savedBundles ?? (!hasQualitySplit && isGood ? line.bundleQuantity : 0)) || 0)
      : 0;
    const sizeQuantities = Object.fromEntries(sizeKeys.map(size => [
      size,
      Math.max(0, looseSizes[size] - groupedBundles)
    ]));
    const bundleQuantity = directBundles + groupedBundles;
    return {
      bundleQuantity,
      sizeQuantities,
      quantity: bundleQuantity * sizeCount + Object.values(sizeQuantities).reduce((sum, value) => sum + value, 0)
    };
  };

  const getReceiptLineBreakdown = (line: RepairFormLine) => {
    const good = getReceiptQualityBreakdown(line, 'good');
    const defective = getReceiptQualityBreakdown(line, 'defective');
    const sizeKeys = Array.from({ length: getPiecesPerSet(line.productCode) }, (_, index) => `Cái ${index + 1}`);
    const sizeQuantities = Object.fromEntries(sizeKeys.map(size => [
      size,
      (good.sizeQuantities[size] || 0) + (defective.sizeQuantities[size] || 0)
    ]));
    return {
      bundleQuantity: good.bundleQuantity + defective.bundleQuantity,
      sizeQuantities,
      quantity: good.quantity + defective.quantity
    };
  };

  const getReceiptLineAmount = (line: RepairFormLine) => {
    const breakdown = getReceiptLineBreakdown(line);
    const bundleAmount = breakdown.bundleQuantity * (parseFormattedNumber(line.bundleUnitPrice) || 0);
    const sizeAmount = Object.entries(breakdown.sizeQuantities).reduce((sum, [size, quantity]) => (
      sum + quantity * (parseFormattedNumber(line.sizeUnitPrices?.[size] || '') || 0)
    ), 0);
    return bundleAmount + sizeAmount;
  };

  const buildStock = useCallback((
    excludeRepairId?: number | string,
    periodStart = reportStartDate,
    periodEnd = reportEndDate
  ) => {
    const stock = new Map<string, StockCounts>();
    const getEntry = (productCode: string, productName = '', contract?: ContractItem) => {
      const code = String(productCode || '').trim();
      if (!code) return undefined;
      const key = code.toLowerCase();
      const sizeCount = getPiecesPerSet(code);
      let entry = stock.get(key);
      if (!entry) {
        entry = {
          productCode: code,
          productName: productName || productNames.get(key) || '',
          sizeCount,
          sizes: Object.fromEntries(Array.from({ length: sizeCount }, (_, index) => [`Cái ${index + 1}`, 0]))
        };
        stock.set(key, entry);
      } else if (!entry.productName && productName) {
        entry.productName = productName;
      }
      if (contract && sizeCount > 1) {
        getSizeKeys(contract, sizeCount).forEach((sizeKey, index) => {
          const canonical = `Cái ${index + 1}`;
          if (entry && sizeKey !== canonical && entry.sizes[canonical] === undefined) {
            entry.sizes[canonical] = 0;
          }
        });
      }
      return entry;
    };
    const addSizes = (entry: StockCounts | undefined, quantities: Record<string, number>, factor: number) => {
      if (!entry) return;
      Object.entries(quantities).forEach(([key, count]) => {
        entry.sizes[key] = (entry.sizes[key] || 0) + count * factor;
      });
    };
    const addBundles = (entry: StockCounts | undefined, count: number, factor: number) => {
      if (!entry || count <= 0) return;
      Object.keys(entry.sizes).forEach(size => {
        entry.sizes[size] += count * factor;
      });
    };
    const createQualityBucket = (): QualityStockBucket => ({
      qualified: new Map<string, StockCounts>(),
      defective: new Map<string, StockCounts>()
    });
    const buckets = {
      opening: createQualityBucket(),
      incoming: createQualityBucket(),
      outgoing: createQualityBucket()
    };
    products.forEach(product => getEntry(product.code, product.name));
    contracts.forEach(contract => getEntry(contract.productCode, contract.productName, contract));
    slips.filter(slip => slip.type !== 'XUAT_SUA_KHOAN')
      .forEach(slip => getEntry(slip.productCode, slip.productName));
    knittingExportSlips.forEach(slip => getEntry(slip.productCode, slip.productName));
    defectiveGoodsImportSlips.forEach(slip => getEntry(slip.productCode, slip.productName));

    const addMovement = (
      bucket: QualityStockBucket,
      code: string,
      name: string,
      contract: ContractItem | undefined,
      quantities: Record<string, number>,
      bundles: number,
      ordinaryQuantity: number,
      direction: number,
      quality: StockQuality
    ) => {
      const entry = getEntry(code, name, contract);
      if (!entry) return;
      const qualityBucket = bucket[quality];
      const target = qualityBucket.get(code.toLowerCase()) || {
        ...entry,
        sizes: Object.fromEntries(Object.keys(entry.sizes).map(size => [size, 0]))
      };
      if (entry.sizeCount > 1) {
        addBundles(target, bundles, direction);
        addSizes(target, quantities, direction);
      } else {
        target.sizes['Cái 1'] = (target.sizes['Cái 1'] || 0) + ordinaryQuantity * direction;
      }
      qualityBucket.set(code.toLowerCase(), target);
    };

    contracts.forEach(contract => {
      const sizeCount = getPiecesPerSet(contract.productCode);
      (Array.isArray(contract.receivedGoodsLogs) ? contract.receivedGoodsLogs : []).filter(Boolean).forEach(log => {
        const quality = getExplicitStockQuality(log);
        if (!quality) return;
        const date = normalizeFilterDate(log.receivedDate);
        const beforePeriod = Boolean(periodStart && (!date || date < periodStart));
        if (periodEnd && date && date > periodEnd) return;
        const bucket = beforePeriod ? buckets.opening : buckets.incoming;
        const sizes = normalizeSizeCounts(log.sizeQuantities, getSizeKeys(contract, sizeCount));
        const detailCount = Object.values(sizes).reduce((sum, count) => sum + count, 0);
        const explicitBundles = Number(log.sizeQuantities?.['Bộ']) || 0;
        const itemTypeOption = log.itemTypeOption || contract.itemTypeOption;
        const bundles = sizeCount > 1
          ? explicitBundles || (itemTypeOption === 'CA_HAI' || itemTypeOption === 'BO'
            ? Number(log.quantity) || 0
            : detailCount > 0 ? 0 : Number(log.quantity) || 0)
          : 0;
        addMovement(
          bucket,
          contract.productCode,
          contract.productName,
          contract,
          sizes,
          bundles,
          Number(log.quantity) || 0,
          1,
          quality
        );
      });
    });

    const sourceContracts = new Map(contracts.map(contract => [String(contract.id), contract]));
    const activeContractReceiptKeys = new Set(contracts.flatMap(contract =>
      (Array.isArray(contract.receivedGoodsLogs) ? contract.receivedGoodsLogs : [])
        .map(log => getDefectiveReceiptSourceKey(contract.id, String(log.id)))
    ));
    const activeRepairReceiptIds = new Set(repairReceiptSlips.flatMap(repairSlip =>
      getRepairLines(repairSlip).map(line => `repair-${repairSlip.id}-${line.id}`)
    ));
    const hasCurrentReceiptSource = (sourceContractId: number | string, sourceReceiptId: string) => {
      if (!sourceContracts.has(String(sourceContractId)) || !sourceReceiptId) return false;
      return activeContractReceiptKeys.has(
        getDefectiveReceiptSourceKey(sourceContractId, sourceReceiptId)
      ) || activeRepairReceiptIds.has(sourceReceiptId);
    };
    // Ignore grade slips whose source receipt was deleted so orphaned quantities cannot remain in NXT.
    const activeKnittingExportSlips = knittingExportSlips.filter(slip => {
      const sourceReferences = Array.isArray(slip.sourceAllocations) && slip.sourceAllocations.length > 0
        ? slip.sourceAllocations
        : [{ sourceContractId: slip.sourceContractId, sourceReceiptId: slip.sourceReceiptId }];
      return sourceReferences.some(reference =>
        hasCurrentReceiptSource(reference.sourceContractId, reference.sourceReceiptId)
      );
    });
    const activeDefectiveGoodsImportSlips = defectiveGoodsImportSlips.filter(slip =>
      hasCurrentReceiptSource(slip.sourceContractId, slip.sourceReceiptId)
    );
    const gradedSourceKeys = getGradedDefectiveSourceKeys(activeKnittingExportSlips);
    type RepairQuantityBreakdown = { bundles: number; sizes: Record<string, number> };
    const repairedQuantitiesByKnittingExport = new Map<string, RepairQuantityBreakdown>();
    const repairedQuantitiesByDefectiveImport = new Map<string, RepairQuantityBreakdown>();
    const repairExportLineKeys = new Set<string>();
    const repairLineKey = (repairSlipId: number | string, lineId: string) =>
      JSON.stringify([String(repairSlipId), String(lineId)]);
    const addBreakdown = (
      map: Map<string, RepairQuantityBreakdown>,
      key: string,
      breakdown: RepairQuantityBreakdown
    ) => {
      const current = map.get(key) || {
        bundles: 0,
        sizes: Object.fromEntries(Object.keys(breakdown.sizes).map(size => [size, 0]))
      };
      current.bundles += breakdown.bundles;
      Object.keys(current.sizes).forEach(size => {
        current.sizes[size] = (current.sizes[size] || 0) + (breakdown.sizes[size] || 0);
      });
      map.set(key, current);
    };
    // Repair exports consume the referenced defective intake instead of counting as a second defective outflow.
    repairSlips
      .filter(slip => {
        if (String(slip.id) === String(excludeRepairId ?? '')) return false;
        const repairDate = normalizeFilterDate(slip.date);
        return !periodEnd || !repairDate || repairDate <= periodEnd;
      })
      .forEach(slip => {
        getRepairLines(slip).forEach(line => {
          const sourceKnittingExportSlipId = line.sourceKnittingExportSlipId;
          const sourceDefectiveGoodsImportSlipId = line.sourceDefectiveGoodsImportSlipId;
          const sourceDefectiveStockSourceId = String(line.sourceDefectiveStockSourceId || '');
          const productKey = line.productCode.trim().toLowerCase();
          const sourceMatchesProduct = (code: string) => code.trim().toLowerCase() === productKey;
          let matchingKnittingExport = activeKnittingExportSlips.find(item =>
            String(item.id) === String(sourceKnittingExportSlipId || '') &&
            sourceMatchesProduct(item.productCode)
          );
          let matchingDefectiveImport = activeDefectiveGoodsImportSlips.find(item =>
            String(item.id) === String(sourceDefectiveGoodsImportSlipId || '') &&
            sourceMatchesProduct(item.productCode)
          );
          if (!matchingDefectiveImport && sourceDefectiveStockSourceId.startsWith('import:')) {
            const fallbackImportId = sourceDefectiveStockSourceId.slice('import:'.length);
            matchingDefectiveImport = activeDefectiveGoodsImportSlips.find(item =>
              String(item.id) === fallbackImportId &&
              sourceMatchesProduct(item.productCode)
            );
          }
          if (!matchingKnittingExport && sourceDefectiveStockSourceId.startsWith('receipt:')) {
            try {
              const parsedSource = JSON.parse(sourceDefectiveStockSourceId.slice('receipt:'.length)) as unknown[];
              const sourceContractId = String(parsedSource[0] || '');
              const sourceReceiptId = String(parsedSource[1] || '');
              matchingKnittingExport = activeKnittingExportSlips.find(item =>
                sourceMatchesProduct(item.productCode) &&
                String(item.sourceContractId || '') === sourceContractId &&
                (String(item.sourceReceiptId || '') === sourceReceiptId ||
                  (Array.isArray(item.sourceAllocations) &&
                    item.sourceAllocations.some(allocation =>
                      String(allocation.sourceContractId || '') === sourceContractId &&
                      String(allocation.sourceReceiptId || '') === sourceReceiptId)))
              );
            } catch {
              // Legacy slips may not contain a parseable source marker.
            }
          }
          if (!matchingKnittingExport && !matchingDefectiveImport) return;
          repairExportLineKeys.add(repairLineKey(slip.id, line.id));
          const sizeCount = getPiecesPerSet(line.productCode);
          const sizes = normalizeSizeCounts(
            line.sizeQuantities,
            Array.from({ length: sizeCount }, (_, index) => `Cái ${index + 1}`)
          );
          if (sizeCount === 1) sizes['Cái 1'] = Number(line.quantity) || 0;
          const exportedForRepair: RepairQuantityBreakdown = {
            bundles: Number(line.bundleQuantity) || 0,
            sizes
          };
          if (matchingKnittingExport) {
            addBreakdown(
              repairedQuantitiesByKnittingExport,
              String(matchingKnittingExport.id),
              exportedForRepair
            );
          }
          if (matchingDefectiveImport) {
            addBreakdown(
              repairedQuantitiesByDefectiveImport,
              String(matchingDefectiveImport.id),
              exportedForRepair
            );
          }
        });
      });
    const subtractBreakdown = (
      bundles: number,
      sizes: Record<string, number>,
      deduction: RepairQuantityBreakdown | undefined
    ): RepairQuantityBreakdown => ({
      bundles: Math.max(0, bundles - (deduction?.bundles || 0)),
      sizes: Object.fromEntries(Object.keys(sizes).map(size => [
        size,
        Math.max(0, (sizes[size] || 0) - (deduction?.sizes[size] || 0))
      ]))
    });
    const gradedDefectiveMovements: Array<{
      slip: KnittingExportSlip;
      contract: ContractItem | undefined;
      quantities: Record<string, number>;
      bundles: number;
      ordinaryQuantity: number;
    }> = [];
    activeKnittingExportSlips.forEach(slip => {
      const date = normalizeFilterDate(slip.date);
      const beforePeriod = Boolean(periodStart && (!date || date < periodStart));
      if (periodEnd && date && date > periodEnd) return;
      const bucket = beforePeriod ? buckets.opening : buckets.outgoing;
      const contract = sourceContracts.get(String(slip.sourceContractId));
      const sizeCount = getPiecesPerSet(slip.productCode);
      const sizeKeys = getSizeKeys(contract, sizeCount);
      const goodSizes = normalizeSizeCounts(slip.goodSizeQuantities, sizeKeys);
      const defectiveSizes = normalizeSizeCounts(slip.defectiveSizeQuantities, sizeKeys);
      const goodPieces = Number(slip.goodPieces) || 0;
      const defectivePieces = Number(slip.defectivePieces) || 0;
      const goodLegacyQuantity = !slip.goodSizeQuantities && goodPieces <= 0 && (Number(slip.goodBundles) || 0) <= 0
        ? Number(slip.goodContractQuantity) || 0
        : 0;
      const defectiveLegacyQuantity = !slip.defectiveSizeQuantities && defectivePieces <= 0 && (Number(slip.defectiveBundles) || 0) <= 0
        ? Number(slip.defectiveContractQuantity) || 0
        : 0;
      const goodBundleQuantity = (Number(slip.goodBundles) || 0) ||
        (sizeCount > 1 ? goodLegacyQuantity : 0);
      const defectiveBundleQuantity = (Number(slip.defectiveBundles) || 0) ||
        (sizeCount > 1 ? defectiveLegacyQuantity : 0);
      if (sizeCount > 1) {
        if (!Object.values(goodSizes).some(count => count > 0) && goodPieces > 0) {
          Object.keys(goodSizes).forEach(size => { goodSizes[size] += goodPieces / sizeCount; });
        }
        if (!Object.values(defectiveSizes).some(count => count > 0) && defectivePieces > 0) {
          Object.keys(defectiveSizes).forEach(size => { defectiveSizes[size] += defectivePieces / sizeCount; });
        }
      }
      const goodOrdinary = sizeCount === 1
        ? Object.values(goodSizes).reduce((sum, count) => sum + count, 0) || goodPieces || goodLegacyQuantity
        : 0;
      const defectiveOrdinary = sizeCount === 1
        ? Object.values(defectiveSizes).reduce((sum, count) => sum + count, 0) || defectivePieces || defectiveLegacyQuantity
        : 0;
      if (slip.is_graded !== false) {
        addMovement(
          bucket,
          slip.productCode,
          slip.productName,
          contract,
          goodSizes,
          goodBundleQuantity,
          goodOrdinary,
          1,
          'qualified'
        );
        gradedDefectiveMovements.push({
          slip,
          contract,
          quantities: defectiveSizes,
          bundles: defectiveBundleQuantity,
          ordinaryQuantity: defectiveOrdinary
        });
      }
    });

    activeDefectiveGoodsImportSlips.forEach(slip => {
      const sourceKey = `${String(slip.sourceContractId)}::${String(slip.sourceReceiptId)}`;
      // The inspection already moves this quantity into defective stock; this slip only tracks its repair flow.
      if (gradedSourceKeys.has(sourceKey)) return;
      const date = normalizeFilterDate(slip.date);
      const beforePeriod = Boolean(periodStart && (!date || date < periodStart));
      if (periodEnd && date && date > periodEnd) return;
      const bucket = beforePeriod ? buckets.opening : buckets.incoming;
      const contract = sourceContracts.get(String(slip.sourceContractId));
      const sizeCount = getPiecesPerSet(slip.productCode);
      const sizeKeys = getSizeKeys(contract, sizeCount);
      const sizes = normalizeSizeCounts(slip.sizeQuantities, sizeKeys);
      if (sizeCount === 1) sizes['Cái 1'] = Number(slip.quantity) || sizes['Cái 1'] || 0;
      const remainingDefective = subtractBreakdown(
        Number(slip.bundleQuantity) || 0,
        sizes,
        repairedQuantitiesByDefectiveImport.get(String(slip.id))
      );
      if (remainingDefective.bundles <= 0 &&
        !Object.values(remainingDefective.sizes).some(quantity => quantity > 0)) return;
      addMovement(
        bucket,
        slip.productCode,
        slip.productName,
        contract,
        remainingDefective.sizes,
        remainingDefective.bundles,
        sizeCount === 1 ? remainingDefective.sizes['Cái 1'] || 0 : 0,
        1,
        'defective'
      );
    });

    companyFrameReturnSlips.forEach(slip => {
      const date = normalizeFilterDate(slip.date);
      const beforePeriod = Boolean(periodStart && (!date || date < periodStart));
      if (periodEnd && date && date > periodEnd) return;
      const bucket = beforePeriod ? buckets.opening : buckets.outgoing;
      (slip.companyReturnLines || []).forEach(line => {
        const sizeCount = getPiecesPerSet(line.productCode);
        const rawSizes = line.sizeQuantities && typeof line.sizeQuantities === 'object'
          ? line.sizeQuantities
          : {};
        const hasSavedSizes = Object.values(rawSizes).some(quantity => Number(quantity) > 0);
        const legacyBundles = sizeCount > 1 && !hasSavedSizes
          ? Number(line.quantity) || 0
          : 0;
        const bundles = Number(line.bundleQuantity) || legacyBundles;
        const sizes = normalizeSizeCounts(rawSizes, getSizeKeys(
          contracts.find(contract =>
            String(contract.productCode || '').trim().toLowerCase() === line.productCode.trim().toLowerCase()
          ),
          sizeCount
        ));
        const looseQuantity = Object.values(sizes).reduce((sum, count) => sum + count, 0);
        const ordinaryQuantity = sizeCount === 1
          ? bundles + (hasSavedSizes ? looseQuantity : legacyBundles ? 0 : Number(line.quantity) || 0)
          : 0;
        addMovement(
          bucket,
          line.productCode,
          line.productName,
          contracts.find(contract =>
            String(contract.productCode || '').trim().toLowerCase() === line.productCode.trim().toLowerCase()
          ),
          sizes,
          bundles,
          ordinaryQuantity,
          1,
          getStockQuality(line, getStockQuality(slip, 'qualified'))
        );
      });
    });

    repairSlips.filter(slip => String(slip.id) !== String(excludeRepairId ?? '')).forEach(slip => {
      const date = normalizeFilterDate(slip.date);
      const beforePeriod = Boolean(periodStart && (!date || date < periodStart));
      if (periodEnd && date && date > periodEnd) return;
      const bucket = beforePeriod ? buckets.opening : buckets.outgoing;
      getRepairLines(slip).forEach(line => {
        if (repairExportLineKeys.has(repairLineKey(slip.id, line.id))) return;
        const sizeCount = getPiecesPerSet(line.productCode);
        const sizes = normalizeSizeCounts(line.sizeQuantities, Array.from(
          { length: sizeCount },
          (_, index) => `Cái ${index + 1}`
        ));
        if (sizeCount === 1) sizes['Cái 1'] = Number(line.quantity) || 0;
        const contract = contracts.find(item =>
          String(item.productCode || '').trim().toLowerCase() === line.productCode.trim().toLowerCase()
        );
        addMovement(
          bucket,
          line.productCode,
          line.productName,
          contract,
          sizes,
          Number(line.bundleQuantity) || 0,
          sizeCount === 1 ? sizes['Cái 1'] || 0 : 0,
          1,
          'defective'
        );
      });
    });

    repairReceiptSlips.forEach(slip => {
      const date = normalizeFilterDate(slip.date);
      const beforePeriod = Boolean(periodStart && (!date || date < periodStart));
      if (periodEnd && date && date > periodEnd) return;
      const bucket = beforePeriod ? buckets.opening : buckets.incoming;
      getRepairLines(slip).forEach(line => {
        const contract = contracts.find(item =>
          String(item.productCode || '').trim().toLowerCase() === line.productCode.trim().toLowerCase()
        );
        const sizeCount = getPiecesPerSet(line.productCode);
        const sizeKeys = getSizeKeys(contract, sizeCount);
        const hasQualitySplit = line.goodQuantity !== undefined ||
          line.goodBundleQuantity !== undefined ||
          line.goodSizeQuantities !== undefined ||
          line.defectiveQuantity !== undefined ||
          line.defectiveBundleQuantity !== undefined ||
          line.defectiveSizeQuantities !== undefined;
        const goodSizes = normalizeSizeCounts(
          hasQualitySplit ? line.goodSizeQuantities : line.sizeQuantities,
          sizeKeys
        );
        if (sizeCount === 1) {
          goodSizes['Cái 1'] = Number(line.goodQuantity ?? (!hasQualitySplit ? line.quantity : 0)) || 0;
        }
        const defectiveSizes = normalizeSizeCounts(line.defectiveSizeQuantities, sizeKeys);
        addMovement(
          bucket,
          line.productCode,
          line.productName,
          contract,
          goodSizes,
          Number(line.goodBundleQuantity ?? (!hasQualitySplit ? line.bundleQuantity : 0)) || 0,
          sizeCount === 1
            ? goodSizes['Cái 1'] || 0
            : 0,
          1,
          'qualified'
        );
        addMovement(
          bucket,
          line.productCode,
          line.productName,
          contract,
          defectiveSizes,
          Number(line.defectiveBundleQuantity) || 0,
          sizeCount === 1 ? Number(line.defectiveQuantity) || 0 : 0,
          1,
          'defective'
        );
      });
    });

    const getInspectionSourceBucket = (slip: KnittingExportSlip) => {
      if (!periodStart) return buckets.incoming;
      const references = Array.isArray(slip.sourceAllocations) && slip.sourceAllocations.length > 0
        ? slip.sourceAllocations
        : [{
          sourceContractId: slip.sourceContractId,
          sourceReceiptId: slip.sourceReceiptId
        }];
      const sourceDates = references.flatMap(reference => {
        const sourceContract = sourceContracts.get(String(reference.sourceContractId));
        const receipt = sourceContract?.receivedGoodsLogs?.find(
          log => String(log.id) === String(reference.sourceReceiptId)
        );
        if (receipt?.receivedDate) return [String(receipt.receivedDate)];
        const repairReceipt = repairReceiptSlips.find(repairSlip =>
          getRepairLines(repairSlip).some(line =>
            `repair-${repairSlip.id}-${line.id}` === String(reference.sourceReceiptId)
          )
        );
        return repairReceipt?.date ? [String(repairReceipt.date)] : [];
      });
      const sourceDate = sourceDates.length > 0
        ? normalizeFilterDate(sourceDates[0])
        : normalizeFilterDate(slip.date);
      return sourceDate && sourceDate < periodStart ? buckets.opening : buckets.incoming;
    };

    gradedDefectiveMovements.forEach(({ slip, contract, quantities, bundles, ordinaryQuantity }) => {
      const bucket = getInspectionSourceBucket(slip);
      const remainingDefective = subtractBreakdown(
        bundles,
        quantities,
        repairedQuantitiesByKnittingExport.get(String(slip.id))
      );
      addMovement(
        bucket,
        slip.productCode,
        slip.productName,
        contract,
        quantities,
        bundles,
        ordinaryQuantity,
        -1,
        'qualified'
      );
      if (remainingDefective.bundles > 0 ||
        Object.values(remainingDefective.sizes).some(quantity => quantity > 0)) {
        addMovement(
          bucket,
          slip.productCode,
          slip.productName,
          contract,
          remainingDefective.sizes,
          remainingDefective.bundles,
          getPiecesPerSet(slip.productCode) === 1
            ? remainingDefective.sizes['Cái 1'] || 0
            : ordinaryQuantity,
          1,
          'defective'
        );
      }
    });

    const contractsExceedingFrameExport = new Set<string>();
    contracts.forEach(contract => {
      if (contract.contractType !== 'SUB' && !contract.craftGroupLeader) return;
      const receivedQualified = (Array.isArray(contract.receivedGoodsLogs) ? contract.receivedGoodsLogs : [])
        .filter(log => getExplicitStockQuality(log) === 'qualified')
        .reduce((sum, log) => sum + getReceiptQuantityInContractUnits(contract, log), 0);
      const loggedExports = (Array.isArray(contract.exportLogs) ? contract.exportLogs : [])
        .reduce((sum, log) => sum + (Number(log.actualQty) || 0), 0);
      const exportedFrames = Math.max(Number(contract.totalActualExported) || 0, loggedExports);
      if (receivedQualified > exportedFrames) {
        contractsExceedingFrameExport.add(contract.productCode.trim().toLowerCase());
      }
    });

    const result = Array.from(stock.values()).map(entry => {
      const key = entry.productCode.toLowerCase();
      const openingQualifiedSizes = buckets.opening.qualified.get(key)?.sizes || {};
      const openingDefectiveSizes = buckets.opening.defective.get(key)?.sizes || {};
      const incomingQualifiedSizes = buckets.incoming.qualified.get(key)?.sizes || {};
      const incomingDefectiveSizes = buckets.incoming.defective.get(key)?.sizes || {};
      const outgoingQualifiedSizes = buckets.outgoing.qualified.get(key)?.sizes || {};
      const outgoingDefectiveSizes = buckets.outgoing.defective.get(key)?.sizes || {};
      const allSizeKeys = new Set([
        ...Object.keys(entry.sizes),
        ...Object.keys(openingQualifiedSizes),
        ...Object.keys(openingDefectiveSizes),
        ...Object.keys(incomingQualifiedSizes),
        ...Object.keys(incomingDefectiveSizes),
        ...Object.keys(outgoingQualifiedSizes),
        ...Object.keys(outgoingDefectiveSizes)
      ]);
      const getEndingSizeCounts = (
        opening: Record<string, number>,
        incoming: Record<string, number>,
        outgoing: Record<string, number>
      ) => Object.fromEntries(Array.from(allSizeKeys).map(size => [
        size,
        Math.max(0, (opening[size] || 0) + (incoming[size] || 0) - (outgoing[size] || 0))
      ]));
      const endingQualifiedSizes = getEndingSizeCounts(
        openingQualifiedSizes,
        incomingQualifiedSizes,
        outgoingQualifiedSizes
      );
      const endingDefectiveSizes = getEndingSizeCounts(
        openingDefectiveSizes,
        incomingDefectiveSizes,
        outgoingDefectiveSizes
      );
      const endingSizes = Object.fromEntries(Array.from(allSizeKeys).map(size => [
        size,
        (endingQualifiedSizes[size] || 0) + (endingDefectiveSizes[size] || 0)
      ]));
      const total = (sizes: Record<string, number>) =>
        Object.values(sizes).reduce((sum, count) => sum + count, 0);
      const openingQualifiedBreakdown = getWholeSetBreakdown(openingQualifiedSizes, entry.sizeCount);
      const openingDefectiveBreakdown = getWholeSetBreakdown(openingDefectiveSizes, entry.sizeCount);
      const incomingQualifiedBreakdown = getWholeSetBreakdown(incomingQualifiedSizes, entry.sizeCount);
      const incomingDefectiveBreakdown = getWholeSetBreakdown(incomingDefectiveSizes, entry.sizeCount);
      const outgoingQualifiedBreakdown = getWholeSetBreakdown(outgoingQualifiedSizes, entry.sizeCount);
      const outgoingDefectiveBreakdown = getWholeSetBreakdown(outgoingDefectiveSizes, entry.sizeCount);
      const endingQualifiedBreakdown = getWholeSetBreakdown(endingQualifiedSizes, entry.sizeCount);
      const endingDefectiveBreakdown = getWholeSetBreakdown(endingDefectiveSizes, entry.sizeCount);
      const accumulateExportLooseBranch = (quality: 'qualified' | 'defective') => {
        const sizeKeys = getSizeKeys(undefined, entry.sizeCount);
        const accumulated = Object.fromEntries(sizeKeys.map(size => [size, 0]));
        activeKnittingExportSlips
          .filter(slip => {
            if (slip.is_graded === false) return false;
            if (normalizeFilterText(slip.productCode) !== normalizeFilterText(entry.productCode)) return false;
            const date = normalizeFilterDate(slip.date);
            if (!date) return false;
            if (periodStart && date < periodStart) return false;
            if (periodEnd && date > periodEnd) return false;
            return true;
          })
          .forEach(slip => {
            const sizeCount = getPiecesPerSet(slip.productCode);
            const slipSizeKeys = sizeCount > 1
              ? getSizeKeys(sourceContracts.get(String(slip.sourceContractId)), sizeCount)
              : sizeKeys;
            const savedSizes = quality === 'qualified'
              ? normalizeSizeCounts(slip.goodSizeQuantities, slipSizeKeys)
              : normalizeSizeCounts(slip.defectiveSizeQuantities, slipSizeKeys);
            const pieces = quality === 'qualified'
              ? Number(slip.goodPieces) || 0
              : Number(slip.defectivePieces) || 0;
            const bundles = quality === 'qualified'
              ? Number(slip.goodBundles) || 0
              : Number(slip.defectiveBundles) || 0;
            const legacyQuantity = quality === 'qualified'
              ? Number(slip.goodContractQuantity) || 0
              : Number(slip.defectiveContractQuantity) || 0;
            const completeBundleCount = bundles ||
              (sizeCount > 1 && !Object.values(savedSizes).some(quantity => quantity > 0) ? legacyQuantity : 0);

            if (sizeCount > 1) {
              slipSizeKeys.forEach((size, index) => {
                const targetSize = sizeKeys[index] || size;
                accumulated[targetSize] = (accumulated[targetSize] || 0) +
                  completeBundleCount +
                  (savedSizes[size] || 0);
              });
              if (!Object.values(savedSizes).some(quantity => quantity > 0) && pieces > 0) {
                slipSizeKeys.forEach((size, index) => {
                  const targetSize = sizeKeys[index] || size;
                  accumulated[targetSize] = (accumulated[targetSize] || 0) + pieces / sizeCount;
                });
              }
            } else {
              accumulated[sizeKeys[0] || 'Cái 1'] =
                (accumulated[sizeKeys[0] || 'Cái 1'] || 0) +
                Object.values(savedSizes).reduce((sum, quantity) => sum + quantity, 0) +
                pieces +
                legacyQuantity;
            }
          });
        return getWholeSetBreakdown(accumulated, entry.sizeCount);
      };
      const periodQualifiedExportBreakdown = accumulateExportLooseBranch('qualified');
      const periodDefectiveExportBreakdown = accumulateExportLooseBranch('defective');
      return {
        ...entry,
        openingQualified: total(openingQualifiedSizes),
        openingDefective: total(openingDefectiveSizes),
        incomingQualified: total(incomingQualifiedSizes),
        incomingDefective: total(incomingDefectiveSizes),
        outgoingQualified: total(outgoingQualifiedSizes),
        outgoingDefective: total(outgoingDefectiveSizes),
        endingQualifiedSizes,
        endingDefectiveSizes,
        endingSizes,
        openingQualifiedBreakdown,
        openingDefectiveBreakdown,
        incomingQualifiedBreakdown,
        incomingDefectiveBreakdown,
        outgoingQualifiedBreakdown,
        outgoingDefectiveBreakdown,
        endingQualifiedBreakdown,
        endingDefectiveBreakdown,
        periodQualifiedExportBreakdown,
        periodDefectiveExportBreakdown,
        exceedsFrameExport: contractsExceedingFrameExport.has(key)
      };
    }).sort((first, second) => first.productCode.localeCompare(second.productCode, 'vi', { numeric: true }));

    const current = new Map(result.map(row => [
      row.productCode.toLowerCase(),
      { ...row, sizes: row.endingSizes }
    ]));
    const currentDefective = new Map(result.map(row => [
      row.productCode.toLowerCase(),
      { ...row, sizes: row.endingDefectiveSizes }
    ]));
    return { rows: result, current, currentDefective };
  }, [
    products,
    contracts,
    slips,
    knittingExportSlips,
    defectiveGoodsImportSlips,
    reportEndDate,
    reportStartDate,
    productNames,
    repairSlips,
    repairReceiptSlips,
    companyFrameReturnSlips
  ]);

  const report = useMemo(() => buildStock(), [buildStock]);
  const allTimeStock = useMemo(
    () => buildStock(editingSlipId ?? undefined, '', ''),
    [buildStock, editingSlipId]
  );
  const normalizedProductCode = normalizeFilterText(productCodeFilter);
  const displayedReportRows = report.rows.filter(row => {
    if (!normalizeFilterText(row.productCode).includes(normalizedProductCode)) return false;
    const endingQualified = Object.values(row.endingQualifiedSizes)
      .reduce((sum, quantity) => sum + quantity, 0);
    const endingDefective = Object.values(row.endingDefectiveSizes)
      .reduce((sum, quantity) => sum + quantity, 0);
    return [
      row.openingQualified,
      row.openingDefective,
      row.incomingQualified,
      row.incomingDefective,
      row.outgoingQualified,
      row.outgoingDefective,
      endingQualified,
      endingDefective
    ].some(quantity => quantity > 0);
  });
  const handleExportStockReport = () => {
    if (!stockTableRef.current) {
      window.alert('Không tìm thấy bảng báo cáo để xuất Excel.');
      return;
    }
    void exportTableToExcel({
      fileNamePrefix: 'Bao_Cao_NXT_Hang_Dan',
      sheetName: 'NXT_Hang_Dan',
      table: stockTableRef.current,
      filters: {
        MaHang: productCodeFilter,
        TuNgay: reportStartDate,
        DenNgay: reportEndDate
      }
    });
  };

  const selectedRepairSource = repairSlips.find(slip => String(slip.id) === receiptSourceSlipId);
  const sourceRepairLines = selectedRepairSource ? getRepairSourceLines(selectedRepairSource) : [];
  const {
    progress: receiptProgress,
    advanceApplied: priorAdvanceApplied,
    materialApplied: priorMaterialApplied
  } = selectedRepairSource
    ? getRepairReceiptProgress(selectedRepairSource.id, editingReceiptId)
    : {
      progress: new Map<string, { bundles: number; sizes: Record<string, number> }>(),
      advanceApplied: 0,
      materialApplied: 0
    };
  const receiptAdvanceAvailable = Math.max(
    0,
    (Number(selectedRepairSource?.repairAdvance) || 0) - priorAdvanceApplied
  );
  const receiptMaterialTotal = getAccompanyingMaterialAmount(selectedRepairSource?.accompanyingMaterials);
  const receiptMaterialAvailable = Math.max(0, receiptMaterialTotal - priorMaterialApplied);
  const receiptTotal = receiptLines.reduce((sum, line) => sum + getReceiptLineAmount(line), 0);
  const receiptMaterialDeducted = Math.min(receiptTotal, receiptMaterialAvailable);
  const receiptAdvanceDeducted = Math.min(
    Math.max(0, receiptTotal - receiptMaterialDeducted),
    receiptAdvanceAvailable
  );
  const receiptRemainingAmount = Math.max(0, receiptTotal - receiptMaterialDeducted - receiptAdvanceDeducted);
  const receiptSlipNo = (() => {
    const editingSlip = repairReceiptSlips.find(slip => String(slip.id) === String(editingReceiptId ?? ''));
    if (editingSlip) return editingSlip.slipNo;
    const year = receiptDate.slice(0, 4);
    const sequence = repairReceiptSlips.reduce((max, slip) => {
      const match = new RegExp(`^(\\d+)/${year}/NSK$`).exec(String(slip.slipNo || ''));
      return Math.max(max, Number(match?.[1]) || 0);
    }, 0) + 1;
    return `${String(sequence).padStart(2, '0')}/${year}/NSK`;
  })();

  const receiptOverageWarnings = receiptLines.flatMap(line => {
    if (!selectedRepairSource) return [];
    const code = line.productCode.trim().toLowerCase();
    const sourceLine = sourceRepairLines.find(item => item.productCode.trim().toLowerCase() === code);
    if (!sourceLine) return [`${line.productCode || 'Mã hàng'} không thuộc phiếu xuất sửa khoán đã chọn.`];
    const sizeCount = getPiecesPerSet(line.productCode);
    const prior = receiptProgress.get(code) || { bundles: 0, sizes: {} };
    const current = getReceiptLineBreakdown(line);
    const warnings: string[] = [];

    if (sizeCount === 1) {
      if (current.quantity + (prior.sizes['Cái 1'] || 0) > sourceLine.quantity + Number.EPSILON) {
        warnings.push(`Cảnh báo: Số lượng nhập lại ${line.productCode} lớn hơn số lượng đã xuất!`);
      }
      return warnings;
    }

    const sourceLooseCounts = Object.values(sourceLine.sizeQuantities || {});
    const bundlesPossibleFromLoose = sourceLooseCounts.length > 0 ? Math.min(...sourceLooseCounts) : 0;
    const maximumBundles = sourceLine.bundleQuantity + bundlesPossibleFromLoose;
    if (current.bundleQuantity + prior.bundles > maximumBundles + Number.EPSILON) {
      warnings.push(`Cảnh báo: Số bộ nhập lại của ${line.productCode} lớn hơn số bộ đã xuất hoặc có thể ghép từ hàng lẻ!`);
    }
    let totalExported = sourceLine.bundleQuantity * sizeCount;
    let totalAlreadyReceived = prior.bundles * sizeCount;
    let totalReceivedNow = current.bundleQuantity * sizeCount;
    for (let index = 0; index < sizeCount; index += 1) {
      const size = `Cái ${index + 1}`;
      const looseExported = sourceLine.sizeQuantities[size] || 0;
      const maximum = sourceLine.bundleQuantity + looseExported;
      const alreadyReceived = prior.bundles + (prior.sizes[size] || 0);
      const receivedNow = current.bundleQuantity + (current.sizeQuantities[size] || 0);
      totalExported += looseExported;
      totalAlreadyReceived += prior.sizes[size] || 0;
      totalReceivedNow += current.sizeQuantities[size] || 0;
      if (alreadyReceived + receivedNow > maximum + Number.EPSILON) {
        warnings.push(`Cảnh báo: Số lượng nhập lại của ${line.productCode} ${size} lớn hơn số lượng đã xuất!`);
      }
    }
    if (
      totalAlreadyReceived + totalReceivedNow > totalExported + Number.EPSILON &&
      warnings.length === 0
    ) {
      warnings.push(`Cảnh báo: Tổng số lượng nhập lại của ${line.productCode} lớn hơn tổng số lượng đã xuất!`);
    }
    return warnings;
  });

  const displayedReceiptDueDate = receiptRemainingAmount > 0
    ? receiptDueDate || getDefaultDueDate()
    : '';

  const handleReceiptSourceChange = (sourceId: string) => {
    repairReceiptDraft.clearDraft();
    setEditingReceiptId(null);
    setReceiptSourceSlipId(sourceId);
    setReceiptDate(getToday());
    setReceiptDueDate('');
    setReceiptPaymentNote('');
    setReceiptError('');
    const source = repairSlips.find(slip => String(slip.id) === sourceId);
    const sourceLines = source ? getRepairSourceLines(source) : [];
    setReceiptLines(sourceLines.map(line => {
      const sizeCount = getPiecesPerSet(line.productCode);
      return {
        id: `repair-receipt-line-${crypto.randomUUID()}`,
        productCode: line.productCode,
        productName: line.productName,
        sourceDefectiveGoodsImportSlipId: line.sourceDefectiveGoodsImportSlipId,
        sourceDefectiveStockSourceId: line.sourceDefectiveStockSourceId,
        sourceKnittingExportSlipId: line.sourceKnittingExportSlipId,
        quantity: '',
        bundleQuantity: '',
        sizeQuantities: Object.fromEntries(Array.from({ length: sizeCount }, (_, index) => [`Cái ${index + 1}`, ''])),
        goodQuantity: '',
        goodBundleQuantity: '',
        goodSizeQuantities: Object.fromEntries(Array.from({ length: sizeCount }, (_, index) => [`Cái ${index + 1}`, ''])),
        defectiveQuantity: '',
        defectiveBundleQuantity: '',
        defectiveSizeQuantities: Object.fromEntries(Array.from({ length: sizeCount }, (_, index) => [`Cái ${index + 1}`, ''])),
        bundleUnitPrice: formatNumberInput(String(line.bundleUnitPrice || 0)),
        sizeUnitPrices: Object.fromEntries(Array.from({ length: sizeCount }, (_, index) => {
          const size = `Cái ${index + 1}`;
          return [size, formatNumberInput(String(line.sizeUnitPrices?.[size] || 0))];
        })),
        itemTypeOption: line.bundleQuantity > 0 ? 'CA_HAI' : 'CAI'
      };
    }));
  };

  const startEditRepairReceipt = (slip: SlipItem) => {
    const sourceSlipId = String(slip.sourceRepairSlipId || '');
    const source = repairSlips.find(item => String(item.id) === sourceSlipId);
    if (!source) {
      setReceiptError('Không tìm thấy phiếu xuất sửa khoán đối ứng để sửa phiếu nhận này.');
      return;
    }
    setEditingReceiptId(slip.id);
    setReceiptSourceSlipId(sourceSlipId);
    setReceiptDate(slip.date || getToday());
    setReceiptDueDate(slip.repairDueDate || '');
    setReceiptPaymentNote(slip.repairPaymentNote || slip.note || '');
    setReceiptLines(getRepairLines(slip).map(line => {
      const sizeCount = getPiecesPerSet(line.productCode);
      const hasQualitySplit = line.goodQuantity !== undefined ||
        line.goodBundleQuantity !== undefined ||
        line.goodSizeQuantities !== undefined ||
        line.defectiveQuantity !== undefined ||
        line.defectiveBundleQuantity !== undefined ||
        line.defectiveSizeQuantities !== undefined;
      return {
      id: line.id,
      productCode: line.productCode,
      productName: line.productName,
      sourceDefectiveGoodsImportSlipId: line.sourceDefectiveGoodsImportSlipId,
      sourceDefectiveStockSourceId: line.sourceDefectiveStockSourceId,
      sourceKnittingExportSlipId: line.sourceKnittingExportSlipId,
      quantity: String(sizeCount === 1 ? line.quantity : 0),
      bundleQuantity: String(line.bundleQuantity || 0),
      sizeQuantities: Object.fromEntries(
        Object.entries(line.sizeQuantities || {}).map(([size, quantity]) => [size, String(quantity)])
      ),
      goodQuantity: String(line.goodQuantity ?? (!hasQualitySplit && sizeCount === 1 ? line.quantity : 0)),
      goodBundleQuantity: String(line.goodBundleQuantity ?? (!hasQualitySplit ? line.bundleQuantity : 0)),
      goodSizeQuantities: Object.fromEntries(Array.from({ length: sizeCount }, (_, index) => {
        const size = `Cái ${index + 1}`;
        const values = hasQualitySplit ? line.goodSizeQuantities : line.sizeQuantities;
        return [size, String(values?.[size] || 0)];
      })),
      defectiveQuantity: String(line.defectiveQuantity || 0),
      defectiveBundleQuantity: String(line.defectiveBundleQuantity || 0),
      defectiveSizeQuantities: Object.fromEntries(Array.from({ length: sizeCount }, (_, index) => {
        const size = `Cái ${index + 1}`;
        return [size, String(line.defectiveSizeQuantities?.[size] || 0)];
      })),
      bundleUnitPrice: formatNumberInput(String(
        line.bundleUnitPrice ?? (Number(line.unitPrice) || 0) * getPiecesPerSet(line.productCode)
      )),
      sizeUnitPrices: Object.fromEntries(Array.from(
        { length: getPiecesPerSet(line.productCode) },
        (_, index) => {
          const size = `Cái ${index + 1}`;
          return [size, formatNumberInput(String(line.sizeUnitPrices?.[size] ?? line.unitPrice ?? 0))];
        }
      )),
      itemTypeOption: line.bundleQuantity > 0 ? 'CA_HAI' : 'CAI'
      };
    }));
    setReceiptError('');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleDeleteRepairReceipt = (slip: SlipItem) => {
    if (!window.confirm(`Xóa phiếu nhận hàng sửa khoán ${slip.slipNo}? Số liệu tồn kho và lũy kế liên quan sẽ được cập nhật lại.`)) return;
    deleteSlip(slip.id);
    if (String(editingReceiptId) === String(slip.id)) handleReceiptSourceChange('');
  };

  const updateReceiptLine = (id: string, updates: Partial<RepairFormLine>) => {
    setReceiptLines(current => current.map(line => line.id === id ? { ...line, ...updates } : line));
  };

  const handleSaveRepairReceipt = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!selectedRepairSource || !receiptDate || receiptLines.length === 0) {
      setReceiptError('Vui lòng chọn phiếu xuất sửa khoán và nhập ngày nhận hàng.');
      return;
    }
    if (editingReceiptId === null && hasRepairReceipt(selectedRepairSource)) {
      setReceiptError('Phiếu xuất sửa khoán này đã có trong lịch sử nhận hàng. Vui lòng chọn phiếu xuất khác.');
      return;
    }
    if (receiptOverageWarnings.length > 0) {
      setReceiptError(receiptOverageWarnings[0]);
      return;
    }
    const parsedLines = receiptLines.map(line => {
      const sizeCount = getPiecesPerSet(line.productCode);
      const breakdown = getReceiptLineBreakdown(line);
      const goodBreakdown = getReceiptQualityBreakdown(line, 'good');
      const defectiveBreakdown = getReceiptQualityBreakdown(line, 'defective');
      const { bundleQuantity, sizeQuantities, quantity } = breakdown;
      const sizeUnitPrices = Object.fromEntries(Array.from({ length: sizeCount }, (_, index) => {
        const size = `Cái ${index + 1}`;
        return [size, parseFormattedNumber(line.sizeUnitPrices[size] || '') || 0];
      }));
      const bundleUnitPrice = parseFormattedNumber(line.bundleUnitPrice || '') || 0;
      const amount = getReceiptLineAmount(line);
      return {
        ...line,
        sizeCount,
        quantity,
        bundleQuantity,
        sizeQuantities,
        goodQuantity: goodBreakdown.quantity,
        goodBundleQuantity: goodBreakdown.bundleQuantity,
        goodSizeQuantities: goodBreakdown.sizeQuantities,
        defectiveQuantity: defectiveBreakdown.quantity,
        defectiveBundleQuantity: defectiveBreakdown.bundleQuantity,
        defectiveSizeQuantities: defectiveBreakdown.sizeQuantities,
        sizeUnitPrices,
        bundleUnitPrice,
        unitPrice: sizeUnitPrices['Cái 1'] || 0,
        amount
      };
    });
    const invalidQualityQuantities = receiptLines.some(line => [
      line.goodQuantity,
      line.goodBundleQuantity,
      ...Object.values(line.goodSizeQuantities || {}),
      line.defectiveQuantity,
      line.defectiveBundleQuantity,
      ...Object.values(line.defectiveSizeQuantities || {})
    ].some(value => value !== undefined && value.trim() !== '' &&
      (!Number.isFinite(Number(value)) || Number(value) < 0)));
    if (invalidQualityQuantities) {
      setReceiptError('Số lượng Đạt/Loại phải là số hợp lệ và không được âm.');
      return;
    }
    if (parsedLines.some(line =>
      line.quantity < 0 ||
      line.bundleQuantity < 0 ||
      Object.values(line.sizeQuantities).some(value => !Number.isFinite(value) || value < 0) ||
      line.quantity <= 0
    )) {
      setReceiptError('Vui lòng nhập số lượng nhận và đơn giá hợp lệ cho từng bộ/size có phát sinh.');
      return;
    }
    const sourceLinesByCode = new Map(sourceRepairLines.map(line => [line.productCode.trim().toLowerCase(), line]));
    const overReceived = parsedLines.some(line => {
      const code = line.productCode.trim().toLowerCase();
      const sourceLine = sourceLinesByCode.get(code);
      if (!sourceLine) return true;
      const previous = receiptProgress.get(code) || { bundles: 0, sizes: {} };
      if (line.sizeCount === 1) return line.quantity + previous.sizes['Cái 1'] > sourceLine.quantity + Number.EPSILON;
      return Array.from({ length: line.sizeCount }, (_, index) => {
        const size = `Cái ${index + 1}`;
        const exported = sourceLine.bundleQuantity + (sourceLine.sizeQuantities[size] || 0);
        const alreadyReceived = previous.bundles + (previous.sizes[size] || 0);
        const receivedNow = line.bundleQuantity + (line.sizeQuantities[size] || 0);
        return alreadyReceived + receivedNow > exported + Number.EPSILON;
      }).some(Boolean);
    });
    if (overReceived) {
      setReceiptError('Số lượng nhận vượt quá số lượng đã xuất sửa còn thiếu theo bộ hoặc size.');
      return;
    }

    const total = parsedLines.reduce((sum, line) => sum + line.amount, 0);
    const materialToApply = Math.min(total, receiptMaterialAvailable);
    const advanceToApply = Math.min(Math.max(0, total - materialToApply), receiptAdvanceAvailable);
    const remaining = Math.max(0, total - materialToApply - advanceToApply);
    const repairLines: RepairStockLine[] = parsedLines.map(line => ({
      id: line.id,
      productCode: line.productCode,
      productName: line.productName,
      sourceDefectiveGoodsImportSlipId: line.sourceDefectiveGoodsImportSlipId,
      sourceDefectiveStockSourceId: line.sourceDefectiveStockSourceId,
      sourceKnittingExportSlipId: line.sourceKnittingExportSlipId,
      quantity: line.quantity,
      bundleQuantity: line.bundleQuantity,
      sizeQuantities: line.sizeQuantities,
      goodQuantity: line.goodQuantity,
      goodBundleQuantity: line.goodBundleQuantity,
      goodSizeQuantities: line.goodSizeQuantities,
      defectiveQuantity: line.defectiveQuantity,
      defectiveBundleQuantity: line.defectiveBundleQuantity,
      defectiveSizeQuantities: line.defectiveSizeQuantities,
      unitPrice: line.unitPrice,
      bundleUnitPrice: line.bundleUnitPrice,
      sizeUnitPrices: line.sizeUnitPrices,
      amount: line.amount
    }));
    const workerName = selectedRepairSource.repairWorkerName || selectedRepairSource.partnerName || selectedRepairSource.partner || '';
    const slip: SlipItem = {
      id: editingReceiptId ?? `NSK-${crypto.randomUUID()}`,
      type: 'NHAN_SUA_KHOAN',
      slipNo: receiptSlipNo,
      date: receiptDate,
      contractNo: selectedRepairSource.slipNo,
      sourceRepairSlipId: selectedRepairSource.id,
      productCode: repairLines.length === 1 ? repairLines[0].productCode : 'Nhiều mã hàng',
      productName: repairLines.length === 1 ? repairLines[0].productName : `${repairLines.length} mã hàng`,
      quantity: repairLines.reduce((sum, line) => sum + line.quantity, 0),
      unit: 'Cái',
      partnerName: workerName,
      partner: workerName,
      repairWorkerName: workerName,
      repairWorkerZalo: selectedRepairSource.repairWorkerZalo || '',
      note: receiptPaymentNote.trim(),
      repairLines,
      repairTotal: total,
      repairMaterialDeducted: materialToApply,
      repairAdvanceApplied: advanceToApply,
      repairRemainingAmount: remaining,
      repairDueDate: remaining > 0 ? displayedReceiptDueDate : '',
      repairPaymentNote: receiptPaymentNote.trim()
    };
    if (editingReceiptId !== null) updateSlip(slip);
    else addSlip(slip);
    repairReceiptDraft.clearDraft();
    handleReceiptSourceChange('');
    setReceiptDate(getToday());
  };

  const currentStockForCode = (code: string) => {
    const key = code.trim().toLowerCase();
    const availableStock = allTimeStock.currentDefective.get(key);
    return Object.fromEntries(Object.entries(availableStock?.sizes || {}).map(([size, quantity]) => [
      size,
      Math.max(0, quantity)
    ]));
  };

  const getDraftAwareCurrentStockForCode = (code: string, excludingLineId: string) => {
    const available = { ...currentStockForCode(code) };
    lines
      .filter(line =>
        line.id !== excludingLineId &&
        line.productCode.trim().toLowerCase() === code.trim().toLowerCase()
      )
      .forEach(line => {
        const required = getDraftLineRequiredSizes(line);
        Object.keys(available).forEach(size => {
          available[size] = Math.max(0, available[size] - (required.sizes[size] || 0));
        });
      });
    return available;
  };

  const updateRepairLineCode = (line: RepairFormLine, productCode: string) => {
    const productName = productNames.get(productCode.trim().toLowerCase()) || '';
    const sizeCount = getPiecesPerSet(productCode);
    const linkedSource = getRepairSourceForLine(line);
    const sourceMatchesCode = linkedSource &&
      linkedSource.productCode.trim().toLowerCase() === productCode.trim().toLowerCase();
    updateLine(line.id, {
      productCode,
      productName,
      sourceDefectiveGoodsImportSlipId: sourceMatchesCode ? line.sourceDefectiveGoodsImportSlipId : undefined,
      sourceDefectiveStockSourceId: sourceMatchesCode && linkedSource ? linkedSource.id : undefined,
      sourceKnittingExportSlipId: sourceMatchesCode && linkedSource && linkedSource.knittingExportSlipId !== undefined
        ? String(linkedSource.knittingExportSlipId)
        : undefined,
      sizeQuantities: Object.fromEntries(Array.from({ length: sizeCount }, (_, index) => [
        `Cái ${index + 1}`,
        line.sizeQuantities[`Cái ${index + 1}`] || ''
      ])),
      sizeUnitPrices: Object.fromEntries(Array.from({ length: sizeCount }, (_, index) => [
        `Cái ${index + 1}`,
        line.sizeUnitPrices[`Cái ${index + 1}`] || ''
      ]))
    });
  };

  const resetForm = () => {
    repairDraft.clearDraft();
    setDate(getToday());
    setDiscountPercent('20');
    setAdvance('');
    setReason('');
    setRepairWorkerName('');
    setRepairWorkerZalo('');
    setLines([createRepairLine()]);
    setRepairProductCodeDropdownLineId(null);
    setRepairProductCodeDropdownQuery('');
    setAccompanyingMaterials([createAccompanyingMaterialRow()]);
    setEditingSlipId(null);
    setError('');
  };

  const handleSave = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const activeLines = lines.filter(line => line.productCode.trim());
    if (!date || !repairWorkerName.trim() || activeLines.length === 0) {
      setError('Vui lòng nhập ngày, tên thợ sửa khoán và thêm ít nhất một mã hàng.');
      return;
    }
    const zaloDigits = repairWorkerZalo.replace(/\D/g, '');
    if (zaloDigits && !/^0\d{9}$/.test(zaloDigits)) {
      setError('Số điện thoại Zalo không hợp lệ. Vui lòng nhập đủ 10 chữ số và bắt đầu bằng số 0.');
      return;
    }
    const materialRowsWithInput = accompanyingMaterials.filter(row =>
      row.query.trim() || row.quantity.trim() || row.unitPrice.trim() || row.materialId !== null
    );
    if (materialRowsWithInput.some(row =>
      row.materialId === null ||
      !Number.isFinite(Number(row.quantity)) || Number(row.quantity) <= 0 ||
      !row.unitPrice.trim() ||
      !Number.isFinite(parseFormattedNumber(row.unitPrice)) ||
      parseFormattedNumber(row.unitPrice) < 0
    )) {
      setError('Vui lòng chọn nguyên phụ liệu, nhập số lượng lớn hơn 0 và đơn giá hợp lệ cho từng dòng.');
      return;
    }
    const savedAccompanyingMaterials: AccompanyingMaterial[] = materialRowsWithInput.flatMap(row => {
      if (row.materialId === null) return [];
      const material = materials.find((item: CategoryItem) => item.id === row.materialId);
      const quantity = Number(row.quantity);
      const unitPrice = parseFormattedNumber(row.unitPrice);
      return [{
        materialId: row.materialId,
        materialCode: material?.code || row.materialCode,
        materialName: material?.name || row.materialName,
        quantity,
        unitPrice,
        amount: quantity * unitPrice,
        unit: row.unit
      }];
    });
    const invalidPrices = activeLines.some(line => {
      const piecesPerSet = getPiecesPerSet(line.productCode);
      const hasBundle = piecesPerSet > 1 && line.itemTypeOption === 'CA_HAI' && Number(line.bundleQuantity) > 0;
      const hasSingleSizeQuantity = piecesPerSet === 1 && Number(line.quantity) > 0;
      const hasUnpricedSize = piecesPerSet > 1 && Object.entries(line.sizeQuantities).some(
        ([size, quantity]) => Number(quantity) > 0 &&
          (!line.sizeUnitPrices[size]?.trim() ||
            !Number.isFinite(parseFormattedNumber(line.sizeUnitPrices[size])) ||
            parseFormattedNumber(line.sizeUnitPrices[size]) < 0)
      );
      const singleSizePrice = parseFormattedNumber(line.sizeUnitPrices['Cái 1'] || '');
      const bundlePrice = parseFormattedNumber(line.bundleUnitPrice || '');
      return hasUnpricedSize ||
        (hasSingleSizeQuantity && (!line.sizeUnitPrices['Cái 1']?.trim() || !Number.isFinite(singleSizePrice) || singleSizePrice < 0)) ||
        (hasBundle && (!line.bundleUnitPrice.trim() || !Number.isFinite(bundlePrice) || bundlePrice < 0));
    });
    if (invalidPrices) {
      setError('Vui lòng nhập đơn giá hợp lệ cho từng bộ nguyên và size có số lượng xuất.');
      return;
    }
    const parsedLines: RepairStockLine[] = activeLines.map(line => {
      const piecesPerSet = getPiecesPerSet(line.productCode);
      const quantity = Number(line.quantity) || 0;
      const bundleQuantity = piecesPerSet > 1 && line.itemTypeOption === 'CA_HAI'
        ? Number(line.bundleQuantity) || 0
        : 0;
      const sizeQuantities = Object.fromEntries(Object.entries(line.sizeQuantities)
        .map(([size, value]) => [size, Number(value) || 0]));
      const physicalQuantity = piecesPerSet > 1
        ? bundleQuantity * piecesPerSet + Object.values(sizeQuantities).reduce((sum, value) => sum + value, 0)
        : quantity;
      const bundleUnitPrice = parseFormattedNumber(line.bundleUnitPrice) || 0;
      const sizeUnitPrices = Object.fromEntries(Array.from({ length: piecesPerSet }, (_, index) => {
        const size = `Cái ${index + 1}`;
        return [size, parseFormattedNumber(line.sizeUnitPrices[size] || '') || 0];
      }));
      const unitPrice = sizeUnitPrices['Cái 1'] || 0;
      const amount = (bundleQuantity * bundleUnitPrice) +
        (piecesPerSet === 1
          ? quantity * unitPrice
          : Object.entries(sizeQuantities).reduce((sum, [size, sizeQuantity]) => (
            sum + sizeQuantity * (sizeUnitPrices[size] || 0)
          ), 0));
      return {
        id: line.id,
        productCode: line.productCode.trim(),
        productName: productNames.get(line.productCode.trim().toLowerCase()) || line.productName,
        sourceDefectiveGoodsImportSlipId: line.sourceDefectiveGoodsImportSlipId || undefined,
        sourceDefectiveStockSourceId: line.sourceDefectiveStockSourceId ||
          getRepairSourceForLine(line)?.id,
        sourceKnittingExportSlipId: line.sourceKnittingExportSlipId ||
          getRepairSourceForLine(line)?.knittingExportSlipId,
        quantity: piecesPerSet === 1 ? quantity : physicalQuantity,
        bundleQuantity,
        sizeQuantities,
        unitPrice,
        bundleUnitPrice,
        sizeUnitPrices,
        amount
      };
    });
    if (parsedLines.some(line =>
      !Number.isFinite(line.unitPrice) || line.unitPrice < 0 ||
      !Number.isFinite(line.bundleUnitPrice) || (line.bundleUnitPrice || 0) < 0 ||
      Object.values(line.sizeUnitPrices || {}).some(value => !Number.isFinite(value) || value < 0) ||
      line.quantity < 0 || line.bundleQuantity < 0 ||
      Object.values(line.sizeQuantities).some(value => !Number.isFinite(value) || value < 0) ||
      (line.quantity <= 0 && line.bundleQuantity <= 0 &&
        Object.values(line.sizeQuantities).every(value => value <= 0))
    )) {
      setError('Số lượng và đơn giá sửa phải là số hợp lệ, số lượng cần lớn hơn 0.');
      return;
    }
    if (parsedLines.some(line =>
      line.sourceDefectiveStockSourceId &&
      !defectiveRepairSources.some(source =>
        source.id === line.sourceDefectiveStockSourceId &&
        source.productCode.trim().toLowerCase() === line.productCode.trim().toLowerCase()
      )
    )) {
      setError('Nguồn hàng loại không còn tồn tại hoặc không khớp mã hàng. Vui lòng chọn lại nguồn.');
      return;
    }

    const requiredByCode = new Map<string, Record<string, number>>();
    parsedLines.forEach(line => {
      const code = line.productCode.toLowerCase();
      const sizeCount = getPiecesPerSet(line.productCode);
      const required = requiredByCode.get(code) || Object.fromEntries(
        Array.from({ length: sizeCount }, (_, index) => [`Cái ${index + 1}`, 0])
      );
      if (sizeCount > 1) {
        Object.keys(required).forEach(size => { required[size] += line.bundleQuantity; });
        Object.entries(line.sizeQuantities).forEach(([size, quantity]) => {
          required[size] = (required[size] || 0) + quantity;
        });
      } else {
        required['Cái 1'] = (required['Cái 1'] || 0) + line.quantity;
      }
      requiredByCode.set(code, required);
    });
    for (const [code, required] of requiredByCode) {
      const available = currentStockForCode(code);
      if (Object.entries(required).some(([size, quantity]) => quantity > (available[size] || 0) + Number.EPSILON)) {
        const totalAvailable = Object.values(available).reduce((sum, quantity) => sum + quantity, 0);
        const totalRequired = Object.values(required).reduce((sum, quantity) => sum + quantity, 0);
        const excess = Math.max(0, totalRequired - totalAvailable);
        const stockDetail = excess > 0
          ? `: còn ${formatNumber(totalAvailable)} cái, đang xuất ${formatNumber(totalRequired)} cái (vượt ${formatNumber(excess)} cái)`
          : ' theo size';
        setError(`Mã hàng ${code.toUpperCase()} không đủ tồn hàng loại${stockDetail}.`);
        return;
      }
    }
    const requiredBySource = new Map<string, {
      bundles: number;
      sizes: Record<string, number>;
      source: DefectiveRepairSource;
    }>();
    parsedLines.forEach(line => {
      const source = defectiveRepairSources.find(item => item.id === line.sourceDefectiveStockSourceId);
      if (!source || source.productCode.trim().toLowerCase() !== line.productCode.trim().toLowerCase()) return;
      const sizeCount = getPiecesPerSet(line.productCode);
      const required = requiredBySource.get(source.id) || {
        bundles: 0,
        sizes: Object.fromEntries(Array.from({ length: sizeCount }, (_, index) => [`Cái ${index + 1}`, 0])),
        source
      };
      required.bundles += Number(line.bundleQuantity) || 0;
      if (sizeCount === 1) {
        required.sizes['Cái 1'] += Number(line.quantity) || 0;
      } else {
        const lineSizes = normalizeSizeCounts(line.sizeQuantities, Object.keys(required.sizes));
        Object.keys(required.sizes).forEach(size => {
          required.sizes[size] += lineSizes[size] || 0;
        });
      }
      requiredBySource.set(source.id, required);
    });
    for (const { source, bundles, sizes } of requiredBySource.values()) {
      const available = getDefectiveSourceAvailability(source, editingSlipId ?? undefined);
      if (bundles > available.bundles + Number.EPSILON ||
        Object.entries(sizes).some(([size, quantity]) => quantity > (available.sizes[size] || 0) + Number.EPSILON)) {
        setError(`Nguồn ${source.label} không đủ tồn hàng loại theo bộ/size đã chọn.`);
        return;
      }
    }
    const parsedAdvance = parseFormattedNumber(advance) || 0;
    if (!isDiscountPercentValid) {
      setError('Tỷ lệ giảm so với giá Cty phải là số từ 0 đến 100%.');
      return;
    }
    const overLimitPrice = activeLines.flatMap(line => {
      const priceInfo = getCompanyRepairPriceInfo(line.productCode);
      const maxRepairUnitPrice = priceInfo?.maxRepairUnitPrice;
      if (!priceInfo || maxRepairUnitPrice === null || maxRepairUnitPrice === undefined) return [];
      return getPricedRepairUnits(line)
        .map(unit => ({
          productCode: line.productCode.trim(),
          unit,
          priceInfo,
          maxRepairUnitPrice,
          enteredPrice: parseFormattedNumber(unit.price)
        }))
        .filter(item => Number.isFinite(item.enteredPrice) &&
          isPriceAboveMaximum(item.enteredPrice, item.maxRepairUnitPrice));
    })[0];
    if (overLimitPrice) {
      setError(
        `Mã hàng ${overLimitPrice.productCode}: ${overLimitPrice.unit.label} ` +
        `${formatCurrency(overLimitPrice.enteredPrice)} vượt mức tối đa ` +
        `${formatCurrency(overLimitPrice.maxRepairUnitPrice)} ` +
        `(${formatCurrency(overLimitPrice.priceInfo.companyUnitPrice)} giá Cty, giảm ${parsedDiscountPercent}%).`
      );
      return;
    }
    if (!Number.isFinite(parsedAdvance) || parsedAdvance < 0) {
      setError('Tạm ứng phải là số hợp lệ, không được âm.');
      return;
    }
    const total = parsedLines.reduce((sum, line) => sum + line.amount, 0);
    const slip: SlipItem = {
      id: editingSlipId ?? `SK-${crypto.randomUUID()}`,
      type: 'XUAT_SUA_KHOAN',
      slipNo: editingSlipId
        ? repairSlips.find(item => String(item.id) === String(editingSlipId))?.slipNo || newSlipNo
        : newSlipNo,
      date,
      contractNo: '',
      productCode: parsedLines.length === 1 ? parsedLines[0].productCode : 'Nhiều mã hàng',
      productName: parsedLines.length === 1 ? parsedLines[0].productName : `${parsedLines.length} mã hàng`,
      quantity: parsedLines.reduce((sum, line) => sum + line.quantity, 0),
      unit: 'Cái',
      partnerName: repairWorkerName.trim(),
      partner: repairWorkerName.trim(),
      repairWorkerName: repairWorkerName.trim(),
      repairWorkerZalo: repairWorkerZalo.trim(),
      note: reason.trim(),
      repairLines: parsedLines,
      repairTotal: total,
      repairDiscountPercent: parsedDiscountPercent,
      repairAdvance: parsedAdvance,
      accompanyingMaterials: savedAccompanyingMaterials
    };
    if (editingSlipId !== null) updateSlip(slip);
    else addSlip(slip);
    resetForm();
  };

  const startEdit = (slip: SlipItem) => {
    const savedLines = getRepairLines(slip);
    setLines(savedLines.map(line => ({
      id: line.id,
      productCode: line.productCode,
      productName: line.productName,
      quantity: String(getPiecesPerSet(line.productCode) === 1 ? line.quantity : 0),
      bundleQuantity: String(line.bundleQuantity || 0),
      sizeQuantities: Object.fromEntries(Object.entries(line.sizeQuantities || {}).map(([size, quantity]) => [size, String(quantity)])),
      bundleUnitPrice: formatNumberInput(String(
        line.bundleUnitPrice ??
        (Number(line.unitPrice || 0) * (line.bundleQuantity > 0 ? getPiecesPerSet(line.productCode) : 1))
      )),
      sizeUnitPrices: Object.fromEntries(Array.from(
        { length: getPiecesPerSet(line.productCode) },
        (_, index) => {
          const size = `Cái ${index + 1}`;
          return [size, formatNumberInput(String(line.sizeUnitPrices?.[size] ?? line.unitPrice ?? 0))];
        }
      )),
      itemTypeOption: line.bundleQuantity > 0 ? 'CA_HAI' : 'CAI',
      sourceDefectiveGoodsImportSlipId: line.sourceDefectiveGoodsImportSlipId === undefined
        ? undefined
        : String(line.sourceDefectiveGoodsImportSlipId),
      sourceDefectiveStockSourceId: line.sourceDefectiveStockSourceId,
      sourceKnittingExportSlipId: line.sourceKnittingExportSlipId === undefined
        ? undefined
        : String(line.sourceKnittingExportSlipId)
    })));
    setDate(slip.date || getToday());
    setDiscountPercent(
      slip.repairDiscountPercent !== undefined &&
        Number.isFinite(Number(slip.repairDiscountPercent)) &&
        Number(slip.repairDiscountPercent) >= 0 &&
        Number(slip.repairDiscountPercent) <= 100
        ? String(slip.repairDiscountPercent)
        : '20'
    );
    setAdvance(formatNumberInput(String(slip.repairAdvance || 0)));
    setRepairWorkerName(slip.repairWorkerName || slip.partnerName || slip.partner || '');
    setRepairWorkerZalo(slip.repairWorkerZalo || '');
    setReason(slip.note || '');
    setAccompanyingMaterials(Array.isArray(slip.accompanyingMaterials) && slip.accompanyingMaterials.length
      ? slip.accompanyingMaterials.map((material, index) => ({
        id: `${slip.id}-material-${index}`,
        materialId: material.materialId,
        materialCode: material.materialCode,
        materialName: material.materialName,
        query: `${material.materialCode} - ${material.materialName}`,
        unit: material.unit,
        quantity: String(material.quantity),
        unitPrice: formatNumberInput(String(material.unitPrice ?? 0)),
        isDropdownOpen: false
      }))
      : [createAccompanyingMaterialRow()]);
    setEditingSlipId(slip.id);
    setError('');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleDelete = (slip: SlipItem) => {
    if (!window.confirm(`Xóa phiếu sửa khoán ${slip.slipNo}?`)) return;
    deleteSlip(slip.id);
    if (String(editingSlipId) === String(slip.id)) resetForm();
  };

  const handleSendToZalo = async (slip: SlipItem) => {
    setShareSlip(slip);
    const sourceSlip = repairSlips.find(item => String(item.id) === String(slip.sourceRepairSlipId || ''));
    const phone = String(slip.repairWorkerZalo || sourceSlip?.repairWorkerZalo || '').replace(/\D/g, '');
    const zaloUrl = phone ? `https://zalo.me/${phone}` : 'https://chat.zalo.me/';
    window.open(zaloUrl, '_blank', 'noopener,noreferrer');
    let messageCopied = false;
    try {
      await navigator.clipboard.writeText(getRepairSlipMessage(slip));
      messageCopied = true;
    } catch (clipboardError) {
      console.error('Không thể sao chép nội dung phiếu sửa khoán:', clipboardError);
    }
    try {
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      if (!sharePrintRef.current) throw new Error('Không tìm thấy nội dung phiếu để xuất ảnh.');
      const { default: html2canvas } = await import('html2canvas');
      const canvas = await html2canvas(sharePrintRef.current, {
        scale: Math.max(2, window.devicePixelRatio || 1),
        backgroundColor: '#ffffff',
        logging: false
      });
      const imageBlob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(blob => blob
          ? resolve(blob)
          : reject(new Error('Trình duyệt không tạo được ảnh PNG từ phiếu.')), 'image/png');
      });
      const imageUrl = URL.createObjectURL(imageBlob);
      const link = document.createElement('a');
      link.href = imageUrl;
      link.download = `${slip.slipNo.replace(/[^\w-]+/g, '_')}.png`;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(imageUrl), 1000);
      window.alert(messageCopied
        ? 'Đã mở Zalo, sao chép nội dung phiếu và tải ảnh PNG xuống. Hãy dán nội dung, sau đó đính kèm ảnh để gửi.'
        : 'Đã mở Zalo và tải ảnh phiếu PNG xuống. Không thể tự sao chép nội dung; vui lòng sao chép nội dung phiếu từ bản in/lịch sử.');
    } catch (shareError) {
      console.error('Không thể tạo ảnh phiếu sửa khoán:', shareError);
      window.alert(shareError instanceof Error ? shareError.message : 'Không thể tạo ảnh phiếu sửa khoán.');
    }
  };

  const getRepairSlipMessage = (slip: SlipItem) => {
    if (slip.type === 'NHAN_SUA_KHOAN') {
      const sourceSlip = repairSlips.find(item => String(item.id) === String(slip.sourceRepairSlipId || ''));
      const workerName = slip.repairWorkerName || slip.partnerName || slip.partner || sourceSlip?.repairWorkerName || '—';
      const workerPhone = slip.repairWorkerZalo || sourceSlip?.repairWorkerZalo || '—';
      const receiptDetails = getRepairLines(slip).map(line => {
        const piecesPerSet = getPiecesPerSet(line.productCode);
        const quantities = [
          ...(piecesPerSet > 1 && Number(line.bundleQuantity) > 0
            ? [`${formatNumber(Number(line.bundleQuantity))} bộ`]
            : []),
          ...Object.entries(line.sizeQuantities || {})
            .filter(([, quantity]) => Number(quantity) > 0)
            .map(([size, quantity]) => `${formatNumber(Number(quantity))} cái ${size.replace('Cái ', 'Size ')}`),
          ...(piecesPerSet === 1 && !Object.values(line.sizeQuantities || {}).some(value => Number(value) > 0)
            ? [`${formatNumber(Number(line.quantity) || 0)} cái Size 1`]
            : [])
        ];
        return `${line.productCode}${line.productName ? ` - ${line.productName}` : ''}: ${quantities.join(' + ') || '—'} · ${formatCurrency(getRepairLineAmount(line))}`;
      });
      const sourceMaterialTotal = getAccompanyingMaterialAmount(sourceSlip?.accompanyingMaterials);
      return [
        'PHIẾU NHẬN HÀNG SỬA KHOÁN',
        `Số phiếu: ${slip.slipNo}`,
        `Ngày nhận: ${slip.date}`,
        `Phiếu xuất đối ứng: ${sourceSlip?.slipNo || slip.contractNo || '—'}`,
        `Thợ sửa: ${workerName}`,
        `Zalo: ${workerPhone}`,
        'Số lượng nhận:',
        ...receiptDetails,
        `Tiền công: ${formatCurrency(Number(slip.repairTotal) || 0)}`,
        `Tổng nguyên phụ liệu theo phiếu xuất: ${formatCurrency(sourceMaterialTotal)}`,
        `Nguyên phụ liệu đã trừ: ${formatCurrency(Number(slip.repairMaterialDeducted) || 0)} / ${formatCurrency(sourceMaterialTotal)}`,
        `Tạm ứng đã trừ: ${formatCurrency(Number(slip.repairAdvanceApplied) || 0)}`,
        `Còn phải thanh toán: ${formatCurrency(Number(slip.repairRemainingAmount) || 0)}`,
        `Hạn trả nợ: ${slip.repairDueDate || '—'}`,
        `Ghi chú: ${slip.repairPaymentNote || slip.note || '—'}`
      ].join('\n');
    }

    const details = getRepairLines(slip).map(line => {
      const piecesPerSet = getPiecesPerSet(line.productCode);
      const sizeDetails = Object.entries(line.sizeQuantities || {})
        .filter(([, quantity]) => Number(quantity) > 0)
        .map(([size, quantity]) => `${formatNumber(Number(quantity))} cái ${size}`)
        .join(', ');
      const bundles = Number(line.bundleQuantity) > 0
        ? `${formatNumber(Number(line.bundleQuantity))} bộ`
        : '';
      const priceDetails = [
        Number(line.bundleQuantity) > 0
          ? `Giá bộ: ${formatCurrency(Number(line.bundleUnitPrice ?? line.unitPrice) || 0)}`
          : '',
        ...Object.entries(line.sizeQuantities || {})
          .filter(([, quantity]) => Number(quantity) > 0)
          .map(([size]) => `${size}: ${formatCurrency(Number(line.sizeUnitPrices?.[size] ?? line.unitPrice) || 0)}/cái`)
      ].filter(Boolean);
      return [
        `${line.productCode}${line.productName ? ` - ${line.productName}` : ''}`,
        [bundles, sizeDetails || (piecesPerSet === 1 ? `${formatNumber(line.quantity)} cái` : '')]
          .filter(Boolean)
          .join(' + '),
        `Đơn giá: ${priceDetails.join(' · ') || `${formatCurrency(Number(line.unitPrice) || 0)}/cái`}`,
        `Tiền công: ${formatCurrency(getRepairLineAmount(line))}`
      ].join('\n');
    });
    const materialDetails = (Array.isArray(slip.accompanyingMaterials) ? slip.accompanyingMaterials : [])
      .map(material =>
        `${material.materialName || material.materialCode}: ${formatNumber(Number(material.quantity) || 0)} ${material.unit} × ${formatCurrency(Number(material.unitPrice) || 0)} = ${formatCurrency(getAccompanyingMaterialAmount([material]))}`
      );
    return [
      'PHIẾU XUẤT SỬA KHOÁN BÊN NGOÀI',
      `Số phiếu: ${slip.slipNo}`,
      `Ngày: ${slip.date}`,
      `Người nhận sửa: ${slip.repairWorkerName || slip.partnerName || slip.partner || '—'}`,
      `Zalo: ${slip.repairWorkerZalo || '—'}`,
      'Chi tiết:',
      ...details,
      'Nguyên phụ liệu kèm theo:',
      ...(materialDetails.length ? materialDetails : ['Không có']),
      `Tổng tiền công: ${formatCurrency(Number(slip.repairTotal) || 0)}`,
      `Tổng nguyên phụ liệu: ${formatCurrency(getAccompanyingMaterialAmount(slip.accompanyingMaterials))}`,
      `Tạm ứng: ${formatCurrency(Number(slip.repairAdvance) || 0)}`,
      `Ghi chú: ${slip.note || '—'}`
    ].join('\n');
  };

  const handlePrintSlip = (slip: SlipItem) => {
    setError('');
    setShareSlip(slip);
  };

  const handlePrintPreview = () => {
    if (!sharePrintRef.current) {
      setError('Không tìm thấy nội dung phiếu để in.');
      return;
    }
    window.print();
  };

  const handleExportRepairPng = async () => {
    if (!shareSlip || !sharePrintRef.current) {
      setError('Không tìm thấy nội dung phiếu để xuất ảnh.');
      return;
    }
    setExportingRepairImage(true);
    setError('');
    try {
      const { default: html2canvas } = await import('html2canvas');
      const canvas = await html2canvas(sharePrintRef.current, {
        scale: Math.max(2, window.devicePixelRatio || 1),
        backgroundColor: '#ffffff',
        logging: false
      });
      const imageBlob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(blob => blob
          ? resolve(blob)
          : reject(new Error('Trình duyệt không tạo được ảnh PNG từ phiếu.')), 'image/png');
      });
      const imageUrl = URL.createObjectURL(imageBlob);
      const link = document.createElement('a');
      link.href = imageUrl;
      link.download = `${String(shareSlip.slipNo || 'phieu-sua-khoan').replace(/[^\w-]+/g, '_')}.png`;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(imageUrl), 1000);
    } catch (exportError) {
      console.error('Không thể xuất ảnh phiếu sửa khoán:', exportError);
      setError(exportError instanceof Error ? exportError.message : 'Không thể tạo ảnh PNG phiếu sửa khoán.');
    } finally {
      setExportingRepairImage(false);
    }
  };

  const tableHeaderStyle = {
    padding: '9px',
    backgroundColor: '#f1f5f9',
    color: '#334155',
    textAlign: 'left' as const,
    whiteSpace: 'nowrap' as const
  };
  const repairLabourTotal = lines.reduce((sum, line) => sum + getRepairFormLineAmount(line), 0);
  const repairMaterialTotal = accompanyingMaterials.reduce(
    (sum, row) => sum + (Number(row.quantity) || 0) * (parseFormattedNumber(row.unitPrice) || 0),
    0
  );
  const repairAdvanceTotal = parseFormattedNumber(advance) || 0;
  const repairSettlementPreview = Math.max(0, repairLabourTotal - repairMaterialTotal - repairAdvanceTotal);
  return (
    <div style={{ display: 'grid', gap: '18px' }}>
      <nav aria-label="Điều hướng Báo cáo NXT Hàng Đan và sửa khoán" style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', padding: '8px', border: '1px solid #cbd5e1', borderRadius: '9px', backgroundColor: '#f8fafc' }}>
        {([
          ['stock', 'Báo Cáo NXT Hàng Đan'],
          ['repair-export', 'Phiếu Xuất Sửa Khoán'],
          ['repair-receipt', 'Phiếu Nhập Hàng Sửa']
        ] as const).map(([tab, label]) => (
          <button
            key={tab}
            type="button"
            role="tab"
            aria-selected={activeReportTab === tab}
            onClick={() => {
              setActiveReportTab(tab);
              setReportStartDate('');
              setReportEndDate('');
              setProductCodeFilter('');
            }}
            style={{
              padding: '9px 14px',
              border: 0,
              borderRadius: '6px',
              backgroundColor: activeReportTab === tab ? '#0f766e' : 'transparent',
              color: activeReportTab === tab ? '#fff' : '#334155',
              fontWeight: 700,
              cursor: 'pointer'
            }}
          >
            {label}
          </button>
        ))}
      </nav>
      {activeReportTab === 'stock' && (
      <section className="report-panel" style={{ padding: '16px', border: '1px solid #cbd5e1', borderRadius: '9px', backgroundColor: '#fff' }}>
        <div className="report-toolbar" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px', marginBottom: '12px' }}>
          <div>
            <h3 style={{ margin: 0, color: '#1e293b', fontSize: '16px' }}>📊 Báo Cáo NXT Hàng Đan</h3>
            <small style={{ color: '#64748b' }}>Lọc theo mã hàng và khoảng ngày; tồn đầu là số dư trước ngày bắt đầu.</small>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px', fontWeight: 700 }}>
              Mã hàng
              <input type="search" aria-label="Lọc mã hàng" placeholder="Mã hàng" value={productCodeFilter} onChange={event => setProductCodeFilter(event.target.value)} style={{ ...inputStyle, width: '120px' }} />
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px', fontWeight: 700 }}>
              Từ ngày
              <input
                type="date"
                value={reportStartDate}
                onChange={event => {
                  setReportStartDate(event.target.value);
                }}
                style={inputStyle}
              />
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px', fontWeight: 700 }}>
              Đến ngày
              <input
                type="date"
                value={reportEndDate}
                onChange={event => {
                  setReportEndDate(event.target.value);
                }}
                style={inputStyle}
              />
            </label>
            <button
              type="button"
              onClick={() => {
                setReportStartDate('');
                setReportEndDate('');
                setProductCodeFilter('');
              }}
              style={{ padding: '8px 12px', border: '1px solid #cbd5e1', borderRadius: '6px', backgroundColor: '#fff', color: '#334155', fontWeight: 700, cursor: 'pointer', whiteSpace: 'nowrap' }}
            >
              Đặt lại
            </button>
            <button
              type="button"
              className="erp-excel-export-button"
              aria-label="Xuất bảng này ra Excel (.xlsx)"
              onClick={handleExportStockReport}
            >
              Xuất Excel
            </button>
          </div>
        </div>
        <div className="w-full overflow-x-auto -webkit-overflow-scrolling-touch my-3 shadow-sm rounded-lg border border-gray-100 erp-table-scroll">
          <ExcelExportTable ref={stockTableRef} className="min-w-[800px] divide-y divide-gray-200 text-sm" style={{ borderCollapse: 'collapse' }} showExportButton={false}>
            <colgroup>
              <col style={{ width: '10%' }} />
              <col style={{ width: '16%' }} />
              {Array.from({ length: 8 }).map((_, index) => <col key={`quantity-${index}`} style={{ width: '6.5%' }} />)}
              <col style={{ width: '8%' }} />
              <col style={{ width: '14%' }} />
            </colgroup>
            <thead>
              <tr>
                <th rowSpan={2} className="report-sticky-column whitespace-nowrap" scope="col" style={{ ...tableHeaderStyle, backgroundColor: '#f1f5f9' }}>Mã Hàng</th>
                <th className="whitespace-nowrap" rowSpan={2} scope="col" style={tableHeaderStyle}>Tên Hàng</th>
                <th className="whitespace-nowrap" colSpan={2} scope="colgroup" style={{ ...tableHeaderStyle, textAlign: 'center' }}>Tồn Đầu</th>
                <th className="whitespace-nowrap" colSpan={2} scope="colgroup" style={{ ...tableHeaderStyle, textAlign: 'center' }}>Nhập</th>
                <th className="whitespace-nowrap" colSpan={2} scope="colgroup" style={{ ...tableHeaderStyle, textAlign: 'center' }}>Xuất</th>
                <th className="whitespace-nowrap" colSpan={2} scope="colgroup" style={{ ...tableHeaderStyle, textAlign: 'center' }}>Tồn Cuối (Bộ)</th>
                <th className="whitespace-nowrap" rowSpan={2} scope="col" style={{ ...tableHeaderStyle, textAlign: 'right' }}>Lẻ (Cái)</th>
                <th className="whitespace-nowrap" rowSpan={2} scope="col" style={tableHeaderStyle}>Ghi Chú</th>
              </tr>
              <tr>
                {['Đạt', 'Loại', 'Đạt', 'Loại', 'Đạt', 'Loại', 'Đạt', 'Loại'].map((label, index) => (
                  <th className="whitespace-nowrap"
                    key={`${label}-${index}`}
                    scope="col"
                    style={{
                      ...tableHeaderStyle,
                      textAlign: 'right',
                      color: index % 2 === 0 ? '#166534' : '#b91c1c',
                      backgroundColor: index % 2 === 0 ? '#f0fdf4' : '#fef2f2'
                    }}
                  >
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {displayedReportRows.length === 0 ? (
                <tr><td className="whitespace-nowrap" colSpan={12} style={{ padding: '18px', textAlign: 'center', color: '#64748b' }}>Chưa có dữ liệu nhập, xuất hoặc tồn.</td></tr>
              ) : displayedReportRows.map(row => {
                const hasSet = row.sizeCount > 1;
                const qualifiedCompleteSets = row.endingQualifiedBreakdown.completeSets;
                const defectiveCompleteSets = row.endingDefectiveBreakdown.completeSets;
                const qualifiedLoose = row.periodQualifiedExportBreakdown.looseSizes;
                const defectiveLoose = row.periodDefectiveExportBreakdown.looseSizes;
                const getLooseDescription = (looseSizes: Record<string, number>) => Object.entries(looseSizes)
                  .filter(([, count]) => count > 0)
                  .map(([size, count]) => `${formatNumber(count)}c${size.replace('Cái ', '')}`)
                  .join(', ');
                const qualifiedLooseDescription = getLooseDescription(qualifiedLoose);
                const defectiveLooseDescription = getLooseDescription(defectiveLoose);
                const qualifiedEndingLooseCount = Object.values(qualifiedLoose)
                  .reduce((sum, count) => sum + count, 0);
                const defectiveEndingLooseCount = Object.values(defectiveLoose)
                  .reduce((sum, count) => sum + count, 0);
                const looseDescription = [
                  qualifiedLooseDescription ? `Đạt: ${qualifiedLooseDescription}` : '',
                  defectiveLooseDescription ? `Loại: ${defectiveLooseDescription}` : ''
                ].filter(Boolean).join(' · ') || '—';
                const hasLooseItems = Boolean(qualifiedLooseDescription || defectiveLooseDescription);
                const looseColumnDescription = hasSet
                  ? `Đạt ${formatNumber(qualifiedEndingLooseCount)} · Loại ${formatNumber(defectiveEndingLooseCount)}`
                  : '—';
                const unit = hasSet ? 'Bộ' : 'Cái';
                return (
                  <tr key={row.productCode} style={{ borderTop: '1px solid #e2e8f0' }}>
                    <td className="report-sticky-column whitespace-nowrap" style={{ padding: '9px', fontWeight: 700 }}>{row.productCode}</td>
                    <td className="whitespace-nowrap" style={{ padding: '9px' }}>{row.productName || '—'}</td>
                    <td className="whitespace-nowrap" style={{ padding: '9px', textAlign: 'right', color: '#166534', fontVariantNumeric: 'tabular-nums' }}>{formatNumber(row.openingQualifiedBreakdown.completeSets)} {unit}</td>
                    <td className="whitespace-nowrap" style={{ padding: '9px', textAlign: 'right', color: '#b91c1c', fontVariantNumeric: 'tabular-nums' }}>{formatNumber(row.openingDefectiveBreakdown.completeSets)} {unit}</td>
                    <td className="whitespace-nowrap" style={{ padding: '9px', textAlign: 'right', color: '#166534', fontVariantNumeric: 'tabular-nums' }}>{formatNumber(row.incomingQualifiedBreakdown.completeSets)} {unit}</td>
                    <td className="whitespace-nowrap" style={{ padding: '9px', textAlign: 'right', color: '#b91c1c', fontVariantNumeric: 'tabular-nums' }}>{formatNumber(row.incomingDefectiveBreakdown.completeSets)} {unit}</td>
                    <td className="whitespace-nowrap" style={{ padding: '9px', textAlign: 'right', color: '#166534', fontVariantNumeric: 'tabular-nums' }}>{formatNumber(row.outgoingQualifiedBreakdown.completeSets)} {unit}</td>
                    <td className="whitespace-nowrap" style={{ padding: '9px', textAlign: 'right', color: '#b91c1c', fontVariantNumeric: 'tabular-nums' }}>{formatNumber(row.outgoingDefectiveBreakdown.completeSets)} {unit}</td>
                    <td className="whitespace-nowrap" style={{ padding: '9px', textAlign: 'right', color: '#166534', fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>{formatNumber(qualifiedCompleteSets)} {unit}</td>
                    <td className="whitespace-nowrap" style={{ padding: '9px', textAlign: 'right', color: '#b91c1c', fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>{formatNumber(defectiveCompleteSets)} {unit}</td>
                    <td className="whitespace-nowrap" style={{ padding: '9px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{looseColumnDescription}</td>
                    <td className="whitespace-nowrap" style={{ padding: '9px', textAlign: 'left', overflowWrap: 'anywhere' }}>
                      {row.exceedsFrameExport && (
                        <strong style={{ display: 'block', marginBottom: hasLooseItems ? '4px' : 0, color: '#b91c1c' }}>
                          ⚠️ Nhập (Đạt) vượt số khung xuất theo hợp đồng
                        </strong>
                      )}
                      {hasSet || hasLooseItems
                        ? <span style={{ color: '#b45309' }}>{looseDescription}</span>
                        : !row.exceedsFrameExport ? '—' : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </ExcelExportTable>
        </div>
      </section>
      )}

      {(activeReportTab === 'repair-export' || activeReportTab === 'repair-receipt') && (
      <section style={{ padding: '16px', border: '1px solid #cbd5e1', borderRadius: '9px', backgroundColor: '#fff' }}>
        {activeReportTab === 'repair-export' && <>
        <h3 style={{ margin: '0 0 12px', color: '#1e293b', fontSize: '16px' }}>🧾 Phiếu Xuất Sửa Khoán Bên Ngoài</h3>
        <form {...repairDraft.formDraftProps} onSubmit={handleSave} style={{ display: 'grid', gap: '12px', padding: '14px', border: editingSlipId ? '2px solid #f59e0b' : '1px solid #e2e8f0', borderRadius: '8px', backgroundColor: '#f8fafc' }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '10px' }}>
            <label style={{ display: 'grid', gap: '5px', fontSize: '12px', fontWeight: 700 }}>Tên thợ / Người sửa khoán
              <input
                list="repair-worker-options"
                required
                value={repairWorkerName}
                onChange={event => {
                  const name = event.target.value;
                  setRepairWorkerName(name);
                  const matchingWorker = repairWorkerOptions.find(worker => worker.name.toLowerCase() === name.trim().toLowerCase());
                  setRepairWorkerZalo(matchingWorker?.phone || '');
                }}
                placeholder="Chọn thợ cũ hoặc nhập tên mới"
                style={inputStyle}
              />
            </label>
            <label style={{ display: 'grid', gap: '5px', fontSize: '12px', fontWeight: 700 }}>Số điện thoại Zalo
              <input
                type="tel"
                inputMode="tel"
                value={repairWorkerZalo}
                onChange={event => setRepairWorkerZalo(event.target.value)}
                placeholder="Nhập số điện thoại Zalo"
                style={inputStyle}
              />
              {repairWorkerZalo.trim() && !/^0\d{9}$/.test(repairWorkerZalo.replace(/\D/g, '')) && (
                <small role="alert" style={{ color: '#b91c1c', fontSize: '11px', fontWeight: 600 }}>
                  Số điện thoại chưa hợp lệ. Vui lòng nhập đủ 10 chữ số và bắt đầu bằng số 0.
                </small>
              )}
            </label>
            <datalist id="repair-worker-options">
              {repairWorkerOptions.map(worker => (
                <option key={worker.name} value={worker.name}>{worker.phone}</option>
              ))}
            </datalist>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '10px' }}>
            <label style={{ display: 'grid', gap: '5px', fontSize: '12px', fontWeight: 700 }}>Số phiếu
              <input readOnly value={editingSlipId ? repairSlips.find(slip => String(slip.id) === String(editingSlipId))?.slipNo || newSlipNo : newSlipNo} style={inputStyle} />
            </label>
            <label style={{ display: 'grid', gap: '5px', fontSize: '12px', fontWeight: 700 }}>Ngày tháng
              <input required type="date" value={date} onChange={event => setDate(event.target.value)} style={inputStyle} />
            </label>
            <label style={{ display: 'grid', gap: '5px', fontSize: '12px', fontWeight: 700 }}>Tạm ứng
              <input type="text" inputMode="decimal" value={advance} onChange={event => setAdvance(formatNumberInput(event.target.value))} style={inputStyle} />
            </label>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '10px', alignItems: 'start', padding: '12px', border: '1px solid #bfdbfe', borderRadius: '7px', backgroundColor: '#eff6ff' }}>
            <label style={{ display: 'grid', gap: '5px', fontSize: '12px', fontWeight: 700 }}>
              % Giảm so với giá Cty
              <input
                type="number"
                min="0"
                max="100"
                step="any"
                value={discountPercent}
                aria-invalid={!isDiscountPercentValid}
                onChange={event => {
                  setDiscountPercent(event.target.value);
                  setError('');
                }}
                style={{
                  ...inputStyle,
                  border: `1px solid ${isDiscountPercentValid ? '#93c5fd' : '#dc2626'}`,
                  backgroundColor: isDiscountPercentValid ? '#fff' : '#fef2f2'
                }}
              />
              {!isDiscountPercentValid && (
                <small role="alert" style={{ color: '#b91c1c', fontWeight: 600 }}>
                  Nhập tỷ lệ từ 0 đến 100%.
                </small>
              )}
            </label>
            <small style={{ alignSelf: 'center', color: '#1e40af', fontSize: '12px' }}>
              Mặc định giảm 20%. Đơn giá sửa khoán tối đa = đơn giá Cty × (1 − tỷ lệ giảm).
            </small>
          </div>

          <section style={{ padding: '14px', border: '2px solid #0f766e', borderRadius: '8px', backgroundColor: '#fff' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px', marginBottom: '10px' }}>
              <strong style={{ color: '#0f766e', fontSize: '14px' }}>Nguyên Phụ Liệu Kèm Theo</strong>
              <button
                type="button"
                onClick={() => setAccompanyingMaterials(rows => [...rows, createAccompanyingMaterialRow()])}
                style={{ padding: '7px 12px', border: 0, borderRadius: '5px', backgroundColor: '#0f766e', color: '#fff', fontWeight: 700, cursor: 'pointer' }}
              >
                + Thêm dòng
              </button>
            </div>
            <datalist id="nguyen-lieu-list">
              {(materials || []).map((material: CategoryItem) => (
                <option key={material.id} value={material.name} label={material.code} />
              ))}
            </datalist>
            <div style={{ overflowX: 'auto' }}>
              <div style={{ minWidth: '900px' }}>
                <div style={{ display: 'grid', gridTemplateColumns: 'minmax(220px, 2fr) minmax(100px, .7fr) minmax(100px, .8fr) minmax(130px, 1fr) minmax(140px, 1fr) 42px', gap: '8px', color: '#475569', fontSize: '12px', fontWeight: 700 }}>
                  <span>Nguyên vật liệu</span>
                  <span>Đơn vị tính</span>
                  <span>Số lượng</span>
                  <span>Đơn giá (VNĐ)</span>
                  <span>Thành tiền (VNĐ)</span>
                  <span />
                </div>
                {accompanyingMaterials.map(row => {
                  const amount = (Number(row.quantity) || 0) * (parseFormattedNumber(row.unitPrice) || 0);
                  return (
                    <div key={row.id} style={{ display: 'grid', gridTemplateColumns: 'minmax(220px, 2fr) minmax(100px, .7fr) minmax(100px, .8fr) minmax(130px, 1fr) minmax(140px, 1fr) 42px', gap: '8px', alignItems: 'start', marginTop: '8px' }}>
                      <div>
                        <input
                          type="text"
                          list="nguyen-lieu-list"
                          autoComplete="off"
                          aria-label="Tìm nguyên vật liệu sửa khoán"
                          placeholder="Gõ tên nguyên vật liệu..."
                          value={row.query}
                          onChange={event => {
                            const query = event.target.value;
                            const selectedMaterial = (materials || []).find(material =>
                              normalizeMaterialSearch(material.name) === normalizeMaterialSearch(query.trim())
                            );
                            setAccompanyingMaterials(rows => rows.map(item => item.id === row.id
                              ? selectedMaterial && selectedMaterial.id != null &&
                                typeof selectedMaterial.name === 'string' && selectedMaterial.name.trim()
                                ? {
                                  ...item,
                                  materialId: selectedMaterial.id,
                                  materialCode: String(selectedMaterial.code || ''),
                                  materialName: selectedMaterial.name.trim(),
                                  query: selectedMaterial.name.trim(),
                                  unit: selectedMaterial.unit || item.unit,
                                  unitPrice: formatNumberInput(String(getLatestMaterialUnitPrice(selectedMaterial, slips, expenses) || '')),
                                  isDropdownOpen: false
                                }
                                : {
                                  ...item,
                                  query,
                                  materialId: null,
                                  materialCode: '',
                                  materialName: '',
                                  unitPrice: '',
                                  isDropdownOpen: true
                                }
                              : item));
                          }}
                          style={inputStyle}
                        />
                      </div>
                      <select
                        aria-label="Đơn vị tính nguyên phụ liệu sửa khoán"
                        value={row.unit}
                        onChange={event => setAccompanyingMaterials(rows => rows.map(item =>
                          item.id === row.id ? { ...item, unit: event.target.value as MaterialUnit } : item
                        ))}
                        style={inputStyle}
                      >
                        {[...new Set(['kg', 'lọn', 'bó', 'cái', ...(materials || []).map((material: CategoryItem) => material.unit).filter(Boolean), row.unit])].map(option => (
                          <option key={option} value={option}>{option}</option>
                        ))}
                      </select>
                      <input
                        type="number"
                        min="0.01"
                        step="any"
                        aria-label="Số lượng nguyên phụ liệu sửa khoán"
                        placeholder="Số lượng"
                        value={row.quantity}
                        onChange={event => setAccompanyingMaterials(rows => rows.map(item =>
                          item.id === row.id ? { ...item, quantity: event.target.value } : item
                        ))}
                        style={inputStyle}
                      />
                      <input
                        type="text"
                        inputMode="decimal"
                        aria-label="Đơn giá nguyên phụ liệu sửa khoán"
                        placeholder="Đơn giá"
                        value={row.unitPrice}
                        onChange={event => setAccompanyingMaterials(rows => rows.map(item =>
                          item.id === row.id ? { ...item, unitPrice: formatNumberInput(event.target.value) } : item
                        ))}
                        style={inputStyle}
                      />
                      <div style={{ ...inputStyle, minHeight: '35px', backgroundColor: '#f8fafc', textAlign: 'right', fontWeight: 700, whiteSpace: 'nowrap' }}>
                        {formatCurrency(amount)}
                      </div>
                      <button
                        type="button"
                        aria-label="Xóa dòng nguyên phụ liệu sửa khoán"
                        onClick={() => setAccompanyingMaterials(rows => {
                          const remaining = rows.filter(item => item.id !== row.id);
                          return remaining.length ? remaining : [createAccompanyingMaterialRow()];
                        })}
                        style={{ padding: '8px 10px', border: 0, borderRadius: '5px', backgroundColor: '#fee2e2', color: '#b91c1c', fontSize: '17px', fontWeight: 700, cursor: 'pointer' }}
                      >
                        −
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          </section>

          {lines.map(line => {
            const piecesPerSet = getPiecesPerSet(line.productCode);
            const sizeKeys = Array.from({ length: piecesPerSet }, (_, sizeIndex) => `Cái ${sizeIndex + 1}`);
            const companyRepairPriceInfo = getCompanyRepairPriceInfo(line.productCode);
            const getPriceWarning = (value: string) => {
              if (!isRepairPriceOverLimit(line.productCode, value)) return null;
              const maxRepairUnitPrice = companyRepairPriceInfo?.maxRepairUnitPrice;
              if (maxRepairUnitPrice === null || maxRepairUnitPrice === undefined) return null;
              const enteredPrice = parseFormattedNumber(value);
              return (
                <small role="alert" style={{ color: '#b91c1c', fontSize: '11px', fontWeight: 700 }}>
                  Đơn giá {formatCurrency(enteredPrice)} vượt mức tối đa {formatCurrency(maxRepairUnitPrice)}{' '}
                  {`(vượt ${formatCurrency(enteredPrice - maxRepairUnitPrice)}).`}
                </small>
              );
            };
            const priceInputStyle = (value: string) => isRepairPriceOverLimit(line.productCode, value)
              ? { ...inputStyle, border: '2px solid #dc2626', backgroundColor: '#fef2f2', color: '#b91c1c' }
              : inputStyle;
            const matchingDefectiveSources = defectiveRepairSources.filter(source =>
              source.productCode.trim().toLowerCase() === line.productCode.trim().toLowerCase()
            );
            const selectedDefectiveSource = getRepairSourceForLine(line);
            const selectedSourceAvailability = selectedDefectiveSource
              ? getDraftAwareDefectiveSourceAvailability(selectedDefectiveSource, line.id)
              : undefined;
            const currentDefectiveAvailability = getDraftAwareCurrentStockForCode(line.productCode, line.id);
            const requiredSizesForLine = getDraftLineRequiredSizes(line);
            const requiredSourceBreakdown = getDraftLineSourceBreakdown(line);
            const stockExceeded = Object.entries(requiredSizesForLine.sizes)
              .some(([size, quantity]) => quantity > (currentDefectiveAvailability[size] || 0) + Number.EPSILON);
            const availableDefectivePieces = Object.values(currentDefectiveAvailability)
              .reduce((sum, quantity) => sum + quantity, 0);
            const sourceExceeded = selectedSourceAvailability && (
              requiredSourceBreakdown.bundles > selectedSourceAvailability.bundles + Number.EPSILON ||
              Object.entries(requiredSourceBreakdown.sizes).some(([size, quantity]) =>
                quantity > (selectedSourceAvailability.sizes[size] || 0) + Number.EPSILON
              )
            );
            const physicalQuantity = piecesPerSet > 1
              ? (line.itemTypeOption === 'CA_HAI' ? (Number(line.bundleQuantity) || 0) * piecesPerSet : 0) +
                Object.values(line.sizeQuantities).reduce((sum, value) => sum + (Number(value) || 0), 0)
              : Number(line.quantity) || 0;
            const bundleAmount = (line.itemTypeOption === 'CA_HAI' ? Number(line.bundleQuantity) || 0 : 0) *
              (parseFormattedNumber(line.bundleUnitPrice) || 0);
            const sizeAmount = piecesPerSet === 1
              ? (Number(line.quantity) || 0) * (parseFormattedNumber(line.sizeUnitPrices['Cái 1'] || '') || 0)
              : Object.entries(line.sizeQuantities).reduce((sum, [size, quantity]) => (
                sum + (Number(quantity) || 0) * (parseFormattedNumber(line.sizeUnitPrices[size] || '') || 0)
              ), 0);
            const amount = bundleAmount + sizeAmount;
            return (
              <div key={line.id} style={{ display: 'grid', gap: '9px', padding: '12px', border: '1px solid #cbd5e1', borderRadius: '7px', backgroundColor: '#fff' }}>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '9px', alignItems: 'end' }}>
                  <label style={{ display: 'grid', gap: '5px', fontSize: '12px', fontWeight: 700, position: 'relative', zIndex: repairProductCodeDropdownLineId === line.id ? 50 : undefined }}>Mã hàng
                    <input
                      aria-label="Mã hàng"
                      aria-expanded={repairProductCodeDropdownLineId === line.id}
                      required
                      value={line.productCode}
                      onFocus={() => {
                        setRepairProductCodeDropdownLineId(line.id);
                        setRepairProductCodeDropdownQuery(line.productCode);
                      }}
                      onBlur={() => window.setTimeout(() => {
                        setRepairProductCodeDropdownLineId(current => current === line.id ? null : current);
                      }, 300)}
                      onChange={event => {
                        const query = event.target.value;
                        setRepairProductCodeDropdownLineId(line.id);
                        setRepairProductCodeDropdownQuery(query);
                        updateRepairLineCode(line, query);
                      }}
                      style={inputStyle}
                    />
                    {repairProductCodeDropdownLineId === line.id && filteredRepairProductCodeOptions.length > 0 && (
                      <div data-voice-suggestions="product-code" role="listbox" aria-label="Gợi ý mã hàng" style={{ position: 'absolute', top: '100%', left: 0, right: 0, zIndex: 60, maxHeight: '200px', overflowY: 'auto', backgroundColor: '#fff', border: '1px solid #94a3b8', borderRadius: '6px', boxShadow: '0 4px 12px rgba(15, 23, 42, .16)' }}>
                        {filteredRepairProductCodeOptions.map(option => (
                          <button
                            key={option.code}
                            type="button"
                            role="option"
                            data-product-code={option.code}
                            data-product-name={option.name}
                            aria-selected={option.code.toLocaleLowerCase('vi') === line.productCode.trim().toLocaleLowerCase('vi')}
                            onMouseDown={event => event.preventDefault()}
                            onClick={() => {
                              updateRepairLineCode(line, option.code);
                              setRepairProductCodeDropdownQuery(option.code);
                              setRepairProductCodeDropdownLineId(null);
                            }}
                            style={{ display: 'block', width: '100%', padding: '9px 10px', border: 0, borderBottom: '1px solid #e2e8f0', backgroundColor: '#fff', color: '#1e293b', textAlign: 'left', cursor: 'pointer', fontWeight: 600 }}
                          >
                            {option.code}{option.name ? ` · ${option.name}` : ''}
                          </button>
                        ))}
                      </div>
                    )}
                  </label>
                  <label style={{ display: 'grid', gap: '5px', fontSize: '12px', fontWeight: 700 }}>Tên hàng
                    <input readOnly value={productNames.get(line.productCode.trim().toLowerCase()) || line.productName} style={inputStyle} />
                  </label>
                  <label style={{ display: 'grid', gap: '5px', fontSize: '12px', fontWeight: 700 }}>Nguồn hàng loại nhập kho
                    <select
                      value={selectedDefectiveSource?.id || line.sourceDefectiveStockSourceId || ''}
                      onChange={event => selectDefectiveSource(line, event.target.value)}
                      disabled={!line.productCode.trim() || matchingDefectiveSources.length === 0}
                      style={inputStyle}
                    >
                      <option value="">
                        {matchingDefectiveSources.length
                          ? '-- Chọn nguồn hàng loại --'
                          : availableDefectivePieces > 0
                            ? `Tồn hàng loại ${formatNumber(availableDefectivePieces)} cái; chưa có phiếu nguồn tương ứng`
                            : 'Chưa có nguồn hàng loại còn tồn từ phiếu nhận/nhập kho cho mã này'}
                      </option>
                      {matchingDefectiveSources.map(source => {
                        const available = getDraftAwareDefectiveSourceAvailability(source, line.id);
                        const remainingPieces = available.bundles * getPiecesPerSet(source.productCode) +
                          Object.values(available.sizes).reduce((sum, quantity) => sum + quantity, 0);
                        return (
                          <option key={source.id} value={source.id} disabled={remainingPieces <= 0}>
                            {source.label} · còn {formatNumber(remainingPieces)} cái
                          </option>
                        );
                      })}
                    </select>
                    {selectedDefectiveSource && selectedSourceAvailability && (
                      <small style={{ color: '#0f766e', fontWeight: 600 }}>
                        Nguồn {selectedDefectiveSource.label}: còn {formatNumber(selectedSourceAvailability.bundles)} bộ
                        {Object.entries(selectedSourceAvailability.sizes)
                          .filter(([, quantity]) => quantity > 0)
                          .map(([size, quantity]) => ` · ${size.replace('Cái ', 'Size ')}: ${formatNumber(quantity)} cái`)}
                      </small>
                    )}
                    {stockExceeded && (
                      <small role="alert" style={{ color: '#b91c1c', fontSize: '11px', fontWeight: 700 }}>
                        Mã {line.productCode}: tồn hàng loại còn {formatNumber(availableDefectivePieces)} cái thực,
                        dòng này xuất {formatNumber(physicalQuantity)} cái
                        {physicalQuantity > availableDefectivePieces
                          ? ` (vượt ${formatNumber(physicalQuantity - availableDefectivePieces)} cái)`
                          : ' nhưng không đủ theo size/bộ'}.
                      </small>
                    )}
                    {sourceExceeded && selectedDefectiveSource && (
                      <small role="alert" style={{ color: '#b45309', fontSize: '11px', fontWeight: 700 }}>
                        Số lượng nhập vượt số hàng loại còn lại của nguồn đã chọn.
                      </small>
                    )}
                  </label>
                  {piecesPerSet === 1 && (
                    <>
                      <label style={{ display: 'grid', gap: '5px', fontSize: '12px', fontWeight: 700 }}>Số lượng xuất (Cái)
                        <input required type="number" min="0" step="any" value={line.quantity} onChange={event => updateLine(line.id, { quantity: event.target.value })} style={inputStyle} />
                      </label>
                      <label style={{ display: 'grid', gap: '5px', fontSize: '12px', fontWeight: 700 }}>Đơn giá Cái lẻ Size 1
                        <input required type="text" inputMode="decimal" value={line.sizeUnitPrices['Cái 1'] || ''} aria-invalid={isRepairPriceOverLimit(line.productCode, line.sizeUnitPrices['Cái 1'] || '')} onChange={event => updateLine(line.id, { sizeUnitPrices: { ...line.sizeUnitPrices, 'Cái 1': formatNumberInput(event.target.value) } })} style={priceInputStyle(line.sizeUnitPrices['Cái 1'] || '')} />
                        {getPriceWarning(line.sizeUnitPrices['Cái 1'] || '')}
                      </label>
                    </>
                  )}
                  {lines.length > 1 && (
                    <button type="button" onClick={() => setLines(current => current.filter(item => item.id !== line.id))} style={{ padding: '8px', border: 0, borderRadius: '6px', backgroundColor: '#fee2e2', color: '#b91c1c', fontWeight: 700, cursor: 'pointer' }}>Xóa dòng</button>
                  )}
                </div>
                {line.productCode.trim() && (
                  <div
                    role={companyRepairPriceInfo ? undefined : 'status'}
                    style={{
                      padding: '8px 10px',
                      borderRadius: '6px',
                      backgroundColor: companyRepairPriceInfo ? '#f8fafc' : '#fff7ed',
                      color: companyRepairPriceInfo ? '#334155' : '#9a3412',
                      fontSize: '12px',
                      fontWeight: 600
                    }}
                  >
                    {companyRepairPriceInfo
                      ? <>
                        Đơn giá Cty mã {line.productCode}: <strong>{formatCurrency(companyRepairPriceInfo.companyUnitPrice)}</strong>
                        {' · '}Giảm <strong>{isDiscountPercentValid ? `${formatNumber(parsedDiscountPercent)}%` : 'chưa hợp lệ'}</strong>
                        {' · '}Đơn giá sửa khoán tối đa:{' '}
                        <strong>
                          {companyRepairPriceInfo.maxRepairUnitPrice === null
                            ? '—'
                            : formatCurrency(companyRepairPriceInfo.maxRepairUnitPrice)}
                        </strong>
                      </>
                      : `Không tìm thấy đơn giá HĐ Cty cho mã ${line.productCode}; chưa thể đối chiếu mức trần.`}
                  </div>
                )}
                {piecesPerSet > 1 && (
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: '8px' }}>
                    <strong style={{ gridColumn: '1 / -1', fontSize: '12px', color: '#475569' }}>Chọn hình thức xuất sửa · Mã bộ gồm {piecesPerSet} size</strong>
                    <div style={{ gridColumn: '1 / -1', display: 'flex', flexWrap: 'wrap', gap: '14px', fontSize: '12px', fontWeight: 700 }}>
                      {([
                        ['CAI', 'Chỉ sửa cái lẻ theo size'],
                        ['CA_HAI', 'Sửa nguyên bộ & cái lẻ']
                      ] as const).map(([option, label]) => (
                        <label key={option} style={{ display: 'flex', alignItems: 'center', gap: '5px', cursor: 'pointer' }}>
                          <input
                            type="radio"
                            name={`repair-item-type-${line.id}`}
                            checked={line.itemTypeOption === option}
                            onChange={() => updateLine(line.id, { itemTypeOption: option })}
                          />
                          {label}
                        </label>
                      ))}
                    </div>
                    {line.itemTypeOption === 'CA_HAI' && (
                      <>
                        <label style={{ display: 'grid', gap: '4px', fontSize: '12px', fontWeight: 700 }}>
                          Số bộ nguyên
                          <input
                            type="number"
                            min="0"
                            step="any"
                            value={line.bundleQuantity}
                            onChange={event => updateLine(line.id, { bundleQuantity: event.target.value })}
                            style={inputStyle}
                          />
                        </label>
                        <label style={{ display: 'grid', gap: '4px', fontSize: '12px', fontWeight: 700 }}>
                          Đơn giá Bộ nguyên
                          <input
                            type="text"
                            inputMode="decimal"
                            value={line.bundleUnitPrice}
                            onChange={event => updateLine(line.id, { bundleUnitPrice: formatNumberInput(event.target.value) })}
                            aria-invalid={isRepairPriceOverLimit(line.productCode, line.bundleUnitPrice)}
                            style={priceInputStyle(line.bundleUnitPrice)}
                          />
                          {getPriceWarning(line.bundleUnitPrice)}
                        </label>
                      </>
                    )}
                    {sizeKeys.map(size => (
                      <div key={size} style={{ display: 'grid', gap: '6px' }}>
                        <label style={{ display: 'grid', gap: '4px', fontSize: '12px', fontWeight: 700 }}>{size.replace('Cái ', 'Cái lẻ Size ')}
                          <input type="number" min="0" step="any" value={line.sizeQuantities[size] || ''} onChange={event => updateLine(line.id, { sizeQuantities: { ...line.sizeQuantities, [size]: event.target.value } })} style={inputStyle} />
                        </label>
                        <label style={{ display: 'grid', gap: '4px', fontSize: '11px', fontWeight: 700 }}>Đơn giá Cái lẻ {size.replace('Cái ', 'Size ')}
                          <input
                            type="text"
                            inputMode="decimal"
                            value={line.sizeUnitPrices[size] || ''}
                            onChange={event => updateLine(line.id, { sizeUnitPrices: { ...line.sizeUnitPrices, [size]: formatNumberInput(event.target.value) } })}
                            aria-invalid={isRepairPriceOverLimit(line.productCode, line.sizeUnitPrices[size] || '')}
                            style={priceInputStyle(line.sizeUnitPrices[size] || '')}
                          />
                          {getPriceWarning(line.sizeUnitPrices[size] || '')}
                        </label>
                      </div>
                    ))}
                  </div>
                )}
                <div style={{ textAlign: 'right', fontSize: '12px', color: '#475569' }}>
                  ĐVT: {piecesPerSet > 1 ? (line.itemTypeOption === 'CA_HAI' ? 'Bộ & cái lẻ' : 'Cái lẻ theo size') : 'Cái'} · Số cái xuất: {formatNumber(physicalQuantity)} · Thành tiền: <strong>{formatCurrency(amount)}</strong>
                </div>
              </div>
            );
          })}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '10px' }}>
            <label style={{ display: 'grid', gap: '5px', fontSize: '12px', fontWeight: 700 }}>Ghi chú / Lý do lỗi
              <textarea rows={2} value={reason} onChange={event => setReason(event.target.value)} style={{ ...inputStyle, resize: 'vertical' }} />
            </label>
            <div style={{ gridColumn: '1 / -1', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '10px', padding: '12px', borderRadius: '7px', backgroundColor: '#ecfdf5', fontSize: '13px' }}>
              <div>Tổng tiền công sửa: <strong>{formatCurrency(repairLabourTotal)}</strong></div>
              <div>Tổng nguyên phụ liệu: <strong>{formatCurrency(repairMaterialTotal)}</strong></div>
              <div>Tạm ứng: <strong>{formatCurrency(repairAdvanceTotal)}</strong></div>
              <div>Ước tính thực trả: <strong style={{ color: '#0f766e' }}>{formatCurrency(repairSettlementPreview)}</strong></div>
            </div>
          </div>
          {error && <div role="alert" style={{ color: '#b91c1c', fontSize: '13px', fontWeight: 700 }}>{error}</div>}
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            <button type="button" onClick={() => setLines(current => [...current, createRepairLine()])} style={{ padding: '9px 12px', border: 0, borderRadius: '6px', backgroundColor: '#0f766e', color: '#fff', fontWeight: 700, cursor: 'pointer' }}>＋ Thêm dòng</button>
            <button type="submit" disabled={repairDraft.isSubmitting} style={{ padding: '9px 12px', border: 0, borderRadius: '6px', backgroundColor: repairDraft.isSubmitting ? '#94a3b8' : '#2563eb', color: '#fff', fontWeight: 700, cursor: repairDraft.isSubmitting ? 'wait' : 'pointer' }}>{repairDraft.isSubmitting ? '⏳ Đang lưu...' : editingSlipId ? 'Lưu sửa' : 'Lưu Phiếu Xuất Sửa Khoán'}</button>
            <button type="button" onClick={resetForm} style={{ padding: '9px 12px', border: 0, borderRadius: '6px', backgroundColor: '#64748b', color: '#fff', fontWeight: 700, cursor: 'pointer' }}>Làm mới / Tạo phiếu mới</button>
          </div>
        </form>
        </>}

        {activeReportTab === 'repair-receipt' && <>
        <section style={{ marginTop: '16px', padding: '14px', border: '1px solid #99f6e4', borderRadius: '8px', backgroundColor: '#f0fdfa' }}>
          <h4 style={{ margin: '0 0 12px', color: '#115e59', fontSize: '15px' }}>{editingReceiptId ? '✏️ Sửa Phiếu Nhận Hàng Sửa Khoán' : '📥 Phiếu Nhận Hàng Sửa Khoán'}</h4>
          <form {...repairReceiptDraft.formDraftProps} onSubmit={handleSaveRepairReceipt} style={{ display: 'grid', gap: '12px' }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '10px' }}>
              <label style={{ display: 'grid', gap: '5px', fontSize: '12px', fontWeight: 700 }}>Phiếu xuất sửa khoán đối ứng
                <select disabled={editingReceiptId !== null} value={receiptSourceSlipId} onChange={event => handleReceiptSourceChange(event.target.value)} style={inputStyle}>
                  <option value="">Chọn phiếu đã xuất sửa</option>
                  {availableRepairSlips.map(slip => (
                    <option key={slip.id} value={String(slip.id)}>
                      {slip.slipNo} · {slip.repairWorkerName || slip.partnerName || slip.partner || 'Chưa rõ thợ'} · {slip.date}
                    </option>
                  ))}
                </select>
              </label>
              <label style={{ display: 'grid', gap: '5px', fontSize: '12px', fontWeight: 700 }}>Số phiếu nhận
                <input readOnly value={receiptSlipNo} style={inputStyle} />
              </label>
              <label style={{ display: 'grid', gap: '5px', fontSize: '12px', fontWeight: 700 }}>Ngày nhận
                <input required type="date" value={receiptDate} onChange={event => setReceiptDate(event.target.value)} style={inputStyle} />
              </label>
            </div>

            {selectedRepairSource && (
              <>
                <div className="w-full overflow-x-auto -webkit-overflow-scrolling-touch my-3 shadow-sm rounded-lg border border-gray-100 erp-table-scroll" style={{ overflowX: 'auto', backgroundColor: '#fff' }}>
                  <ExcelExportTable style={{ borderCollapse: 'collapse' }} className="min-w-[800px] divide-y divide-gray-200 text-sm">
                    <thead>
                      <tr>{['Mã hàng', 'Lũy kế đã nhận', 'Còn thiếu để nhận đủ'].map(label => (
                        <th className="whitespace-nowrap" key={label} style={tableHeaderStyle}>{label}</th>
                      ))}</tr>
                    </thead>
                    <tbody>
                      {sourceRepairLines.map(sourceLine => {
                        const code = sourceLine.productCode.trim().toLowerCase();
                        const prior = receiptProgress.get(code) || { bundles: 0, sizes: {} };
                        const sizeCount = getPiecesPerSet(sourceLine.productCode);
                        const currentLine = receiptLines.find(line => line.productCode.trim().toLowerCase() === code);
                        const currentBreakdown = currentLine ? getReceiptLineBreakdown(currentLine) : { bundleQuantity: 0, sizeQuantities: {}, quantity: 0 };
                        const currentBundles = currentBreakdown.bundleQuantity;
                        const receivedBundles = prior.bundles + currentBundles;
                        const missingBundles = Math.max(0, sourceLine.bundleQuantity - receivedBundles);
                        const sizeRows = Array.from({ length: sizeCount }, (_, index) => {
                          const size = `Cái ${index + 1}`;
                          const exported = sizeCount === 1
                            ? sourceLine.quantity
                            : sourceLine.bundleQuantity + (sourceLine.sizeQuantities[size] || 0);
                          const currentLoose = Number(currentBreakdown.sizeQuantities[size]) || 0;
                          const currentOrdinary = sizeCount === 1 ? Number(currentLine?.quantity) || 0 : 0;
                          const returned = sizeCount === 1
                            ? (prior.sizes[size] || 0) + currentOrdinary
                            : prior.bundles + (prior.sizes[size] || 0) + currentBundles + currentLoose;
                          return { size, returned, missing: Math.max(0, exported - returned) };
                        });
                        return (
                          <tr key={sourceLine.productCode} style={{ borderTop: '1px solid #e2e8f0' }}>
                            <td className="whitespace-nowrap" style={{ padding: '9px', fontWeight: 700 }}>{sourceLine.productCode}<br /><small>{sourceLine.productName}</small></td>
                            <td className="whitespace-nowrap" style={{ padding: '9px' }}>
                              {sizeCount > 1 && receivedBundles > 0 && <div>{formatNumber(receivedBundles)} bộ</div>}
                              {sizeRows.filter(row => row.returned > 0).map(row => <div key={row.size}>{row.size}: {formatNumber(row.returned)} cái</div>)}
                            </td>
                            <td className="whitespace-nowrap" style={{ padding: '9px', color: missingBundles > 0 || sizeRows.some(row => row.missing > 0) ? '#b91c1c' : '#15803d', fontWeight: 700 }}>
                              {sizeCount > 1 && missingBundles > 0 && <div>{formatNumber(missingBundles)} bộ</div>}
                              {sizeRows.filter(row => row.missing > 0).map(row => <div key={row.size}>{row.size}: {formatNumber(row.missing)} cái</div>)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </ExcelExportTable>
                </div>

                {receiptLines.map(line => {
                  const sizeCount = getPiecesPerSet(line.productCode);
                  const sizeKeys = Array.from({ length: sizeCount }, (_, index) => `Cái ${index + 1}`);
                  const sourceLine = sourceRepairLines.find(item => item.productCode.trim().toLowerCase() === line.productCode.trim().toLowerCase());
                  const prior = receiptProgress.get(line.productCode.trim().toLowerCase()) || { bundles: 0, sizes: {} };
                  const breakdown = getReceiptLineBreakdown(line);
                  const goodBreakdown = getReceiptQualityBreakdown(line, 'good');
                  const defectiveBreakdown = getReceiptQualityBreakdown(line, 'defective');
                  const maxBundles = Math.max(0, (sourceLine?.bundleQuantity || 0) - prior.bundles);
                  const missingBundlesAfterThis = Math.max(0, (sourceLine?.bundleQuantity || 0) - prior.bundles - breakdown.bundleQuantity);
                  const describeBreakdown = (label: string, value: ReturnType<typeof getReceiptQualityBreakdown>) => {
                    const details = [
                      ...(sizeCount > 1 && value.bundleQuantity > 0
                        ? [`${formatNumber(value.bundleQuantity)} bộ`]
                        : []),
                      ...(sizeCount > 1
                        ? sizeKeys
                          .filter(size => (Number(value.sizeQuantities[size]) || 0) > 0)
                          .map(size => `${formatNumber(Number(value.sizeQuantities[size]))} ${size.replace('Cái ', 'cái Size ')}`)
                        : value.quantity > 0
                          ? [`${formatNumber(value.quantity)} cái`]
                          : [])
                    ];
                    return `${label}: ${details.join(' + ') || '0'}`;
                  };
                  return (
                    <div key={line.id} style={{ display: 'grid', gap: '9px', padding: '12px', border: '1px solid #cbd5e1', borderRadius: '7px', backgroundColor: '#fff' }}>
                      <strong>{line.productCode} · {line.productName}</strong>
                      {sizeCount > 1 ? (
                        <>
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '14px', fontSize: '12px', fontWeight: 700 }}>
                            {([
                              ['CAI', 'Chỉ nhận cái lẻ theo size'],
                              ['CA_HAI', 'Nhận bộ nguyên & cái lẻ']
                            ] as const).map(([option, label]) => (
                              <label key={option} style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
                                <input
                                  type="radio"
                                  name={`receipt-type-${line.id}`}
                                  checked={line.itemTypeOption === option}
                                  onChange={() => updateReceiptLine(line.id, { itemTypeOption: option })}
                                />
                                {label}
                              </label>
                            ))}
                          </div>
                          {line.itemTypeOption === 'CA_HAI' && (
                            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '8px' }}>
                              <label style={{ display: 'grid', gap: '4px', fontSize: '12px', fontWeight: 700, color: '#166534' }}>Số bộ Đạt
                                <input type="number" min="0" max={maxBundles} step="any" value={line.goodBundleQuantity || ''} onChange={event => updateReceiptLine(line.id, { goodBundleQuantity: event.target.value })} style={{ ...inputStyle, borderColor: '#86efac' }} />
                              </label>
                              <label style={{ display: 'grid', gap: '4px', fontSize: '12px', fontWeight: 700, color: '#b91c1c' }}>Số bộ Loại
                                <input type="number" min="0" max={maxBundles} step="any" value={line.defectiveBundleQuantity || ''} onChange={event => updateReceiptLine(line.id, { defectiveBundleQuantity: event.target.value })} style={{ ...inputStyle, borderColor: '#fca5a5' }} />
                              </label>
                              {missingBundlesAfterThis > 0 && (
                                <small style={{ gridColumn: '1 / -1', color: '#64748b' }}>
                                  Còn thiếu để nhận đủ: {formatNumber(missingBundlesAfterThis)} bộ
                                </small>
                              )}
                            </div>
                          )}
                          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '8px' }}>
                            {sizeKeys.map(size => {
                              const exported = (sourceLine?.bundleQuantity || 0) + (sourceLine?.sizeQuantities[size] || 0);
                              const alreadyReceived = prior.bundles + (prior.sizes[size] || 0);
                              const missing = Math.max(0, exported - alreadyReceived);
                              return (
                                <div key={size} style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                                  <label style={{ display: 'grid', gap: '4px', fontSize: '12px', fontWeight: 700, color: '#166534' }}>Đạt · {size}
                                    <input type="number" min="0" max={missing} step="any" value={line.goodSizeQuantities?.[size] || ''} onChange={event => updateReceiptLine(line.id, { goodSizeQuantities: { ...line.goodSizeQuantities, [size]: event.target.value } })} style={{ ...inputStyle, borderColor: '#86efac' }} />
                                  </label>
                                  <label style={{ display: 'grid', gap: '4px', fontSize: '12px', fontWeight: 700, color: '#b91c1c' }}>Loại · {size}
                                    <input type="number" min="0" max={missing} step="any" value={line.defectiveSizeQuantities?.[size] || ''} onChange={event => updateReceiptLine(line.id, { defectiveSizeQuantities: { ...line.defectiveSizeQuantities, [size]: event.target.value } })} style={{ ...inputStyle, borderColor: '#fca5a5' }} />
                                  </label>
                                </div>
                              );
                            })}
                          </div>
                        </>
                      ) : (
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '8px' }}>
                          <label style={{ display: 'grid', gap: '4px', fontSize: '12px', fontWeight: 700, color: '#166534' }}>Số lượng Đạt
                            <input type="number" min="0" max={Math.max(0, (sourceLine?.quantity || 0) - (prior.sizes['Cái 1'] || 0))} step="any" value={line.goodQuantity || ''} onChange={event => updateReceiptLine(line.id, { goodQuantity: event.target.value })} style={{ ...inputStyle, borderColor: '#86efac' }} />
                          </label>
                          <label style={{ display: 'grid', gap: '4px', fontSize: '12px', fontWeight: 700, color: '#b91c1c' }}>Số lượng Loại
                            <input type="number" min="0" max={Math.max(0, (sourceLine?.quantity || 0) - (prior.sizes['Cái 1'] || 0))} step="any" value={line.defectiveQuantity || ''} onChange={event => updateReceiptLine(line.id, { defectiveQuantity: event.target.value })} style={{ ...inputStyle, borderColor: '#fca5a5' }} />
                          </label>
                        </div>
                      )}
                      <div style={{ textAlign: 'right', fontSize: '12px', color: '#475569' }}>
                        {describeBreakdown('Đạt', goodBreakdown)} · {describeBreakdown('Loại', defectiveBreakdown)} ·
                        {' '}Tổng nhận: {formatNumber(breakdown.quantity)} cái · Thành tiền: <strong>{formatCurrency(getReceiptLineAmount(line))}</strong>
                      </div>
                    </div>
                  );
                })}

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: '10px', padding: '12px', borderRadius: '7px', backgroundColor: '#ecfdf5' }}>
                  <div>Tiền công sửa khoán: <strong>{formatCurrency(receiptTotal)}</strong></div>
                  <div>Tổng nguyên phụ liệu HĐ: <strong>{formatCurrency(receiptMaterialTotal)}</strong></div>
                  <div>Trừ nguyên phụ liệu: <strong>{formatCurrency(receiptMaterialDeducted)}</strong></div>
                  <div>Nguyên phụ liệu còn chờ trừ: <strong>{formatCurrency(Math.max(0, receiptMaterialAvailable - receiptMaterialDeducted))}</strong></div>
                  <div>Trừ tiền tạm ứng: <strong>{formatCurrency(receiptAdvanceDeducted)}</strong></div>
                  <div>Tạm ứng còn chờ trừ: <strong>{formatCurrency(Math.max(0, receiptAdvanceAvailable - receiptAdvanceDeducted))}</strong></div>
                  <div>Còn lại phải thanh toán: <strong style={{ color: receiptRemainingAmount > 0 ? '#b91c1c' : '#15803d' }}>{formatCurrency(receiptRemainingAmount)}</strong></div>
                </div>
                {receiptRemainingAmount > 0 && (
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '10px' }}>
                    <label style={{ display: 'grid', gap: '5px', fontSize: '12px', fontWeight: 700 }}>Hạn trả nợ
                      <input required type="date" value={displayedReceiptDueDate} onChange={event => setReceiptDueDate(event.target.value)} style={inputStyle} />
                    </label>
                  </div>
                )}
                <label style={{ display: 'grid', gap: '5px', fontSize: '12px', fontWeight: 700 }}>Ghi chú thanh toán
                  <textarea rows={2} value={receiptPaymentNote} onChange={event => setReceiptPaymentNote(event.target.value)} style={{ ...inputStyle, resize: 'vertical' }} />
                </label>
                <small style={{ color: '#64748b' }}>Đơn giá bộ/size lấy từ phiếu xuất. Nguyên phụ liệu được trừ trước, sau đó mới trừ tạm ứng; phần khấu trừ chưa dùng hết sẽ được chuyển sang đợt nhận tiếp theo.</small>
              </>
            )}
            {receiptError && <div role="alert" style={{ color: '#b91c1c', fontSize: '13px', fontWeight: 700 }}>{receiptError}</div>}
            {receiptOverageWarnings.length > 0 && (
              <div role="alert" style={{ display: 'grid', gap: '4px', padding: '10px 12px', border: '1px solid #fca5a5', borderRadius: '6px', backgroundColor: '#fef2f2', color: '#b91c1c', fontSize: '13px', fontWeight: 700 }}>
                {receiptOverageWarnings.map(warning => <div key={warning}>{warning}</div>)}
                <div>Không thể lưu phiếu cho đến khi điều chỉnh số lượng không vượt quá phiếu xuất.</div>
              </div>
            )}
            <button type="submit" disabled={repairReceiptDraft.isSubmitting || !selectedRepairSource || receiptOverageWarnings.length > 0} style={{ justifySelf: 'start', padding: '9px 12px', border: 0, borderRadius: '6px', backgroundColor: repairReceiptDraft.isSubmitting || !selectedRepairSource || receiptOverageWarnings.length > 0 ? '#94a3b8' : '#0f766e', color: '#fff', fontWeight: 700, cursor: repairReceiptDraft.isSubmitting ? 'wait' : selectedRepairSource && receiptOverageWarnings.length === 0 ? 'pointer' : 'not-allowed' }}>
              {repairReceiptDraft.isSubmitting ? '⏳ Đang lưu...' : editingReceiptId !== null ? 'Cập Nhật Phiếu Nhận Hàng Sửa Khoán' : 'Lưu Phiếu Nhận Hàng Sửa Khoán'}
            </button>
            {editingReceiptId !== null && (
              <button type="button" onClick={() => handleReceiptSourceChange('')} style={{ justifySelf: 'start', padding: '8px 11px', border: '1px solid #94a3b8', borderRadius: '6px', backgroundColor: '#fff', color: '#334155', fontWeight: 700, cursor: 'pointer' }}>
                Hủy sửa
              </button>
            )}
          </form>

          <div className="w-full overflow-x-auto -webkit-overflow-scrolling-touch my-3 shadow-sm rounded-lg border border-gray-100 erp-table-scroll" style={{ marginTop: '14px', backgroundColor: '#fff' }}>
            <ExcelExportTable style={{ borderCollapse: 'collapse' }} className="min-w-[800px] divide-y divide-gray-200 text-sm">
              <thead><tr>{['Số phiếu / Ngày', 'Phiếu xuất đối ứng', 'Người sửa', 'Tiền công', 'Trừ nguyên phụ liệu', 'Tạm ứng trừ', 'Còn phải trả', 'Hạn trả nợ', 'Ghi chú', 'Thao tác'].map(label => <th className="whitespace-nowrap" key={label} style={tableHeaderStyle}>{label}</th>)}</tr></thead>
              <tbody>
                {repairReceiptSlips.length === 0 ? (
                  <tr><td className="whitespace-nowrap" colSpan={10} style={{ padding: '16px', textAlign: 'center', color: '#64748b' }}>Chưa có phiếu nhận hàng sửa khoán.</td></tr>
                ) : repairReceiptSlips.map(slip => {
                  const source = repairSlips.find(item => String(item.id) === String(slip.sourceRepairSlipId || ''));
                  return (
                    <tr key={slip.id} style={{ borderTop: '1px solid #e2e8f0' }}>
                      <td className="whitespace-nowrap" style={{ padding: '9px' }}><strong>{slip.slipNo}</strong><br />{slip.date}</td>
                      <td className="whitespace-nowrap" style={{ padding: '9px' }}>{source?.slipNo || slip.contractNo || '—'}</td>
                      <td className="whitespace-nowrap" style={{ padding: '9px' }}>{slip.repairWorkerName || slip.partnerName || slip.partner || '—'}</td>
                      <td className="whitespace-nowrap" style={{ padding: '9px', textAlign: 'right' }}>{formatCurrency(Number(slip.repairTotal) || 0)}</td>
                      <td className="whitespace-nowrap" style={{ padding: '9px', textAlign: 'right', color: '#0f766e' }}>{formatCurrency(Number(slip.repairMaterialDeducted) || 0)}</td>
                      <td className="whitespace-nowrap" style={{ padding: '9px', textAlign: 'right' }}>{formatCurrency(Number(slip.repairAdvanceApplied) || 0)}</td>
                      <td className="whitespace-nowrap" style={{ padding: '9px', textAlign: 'right', color: Number(slip.repairRemainingAmount) > 0 ? '#b91c1c' : '#15803d' }}>{formatCurrency(Number(slip.repairRemainingAmount) || 0)}</td>
                      <td className="whitespace-nowrap" style={{ padding: '9px' }}>{slip.repairDueDate || '—'}</td>
                      <td className="whitespace-nowrap" style={{ padding: '9px' }}>{slip.repairPaymentNote || slip.note || '—'}</td>
                      <td className="whitespace-nowrap" style={{ padding: '9px' }}>
                        <div className="slip-action-buttons">
                          <button type="button" className="slip-action-button slip-action-edit" onClick={() => startEditRepairReceipt(slip)}>✏️ Sửa</button>
                          <button type="button" className="slip-action-button slip-action-delete" onClick={() => handleDeleteRepairReceipt(slip)}>🗑️ Xóa</button>
                          <button type="button" className="slip-action-button slip-action-zalo" onClick={() => void handleSendToZalo(slip)}>💬 Gửi Zalo</button>
                          <button type="button" className="slip-action-button slip-action-print" onClick={() => void handlePrintSlip(slip)}>🖨️ In Phiếu</button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </ExcelExportTable>
          </div>
        </section>
        </>}

        {activeReportTab === 'repair-export' && <>
        <div className="w-full overflow-x-auto -webkit-overflow-scrolling-touch my-3 shadow-sm rounded-lg border border-gray-100 erp-table-scroll" style={{ marginTop: '14px' }}>
          <ExcelExportTable style={{ borderCollapse: 'collapse' }} className="min-w-[800px] divide-y divide-gray-200 text-sm">
            <thead><tr>{['Số Phiếu / Ngày', 'Người nhận sửa / Zalo', 'Mã hàng / Tên hàng', 'Chi tiết xuất sửa', 'Thành tiền công', 'Nguyên phụ liệu kèm theo', 'Tạm ứng', 'Ghi chú / Lý do', 'Thao tác'].map(label => <th className="whitespace-nowrap" key={label} style={tableHeaderStyle}>{label}</th>)}</tr></thead>
            <tbody>
              {repairSlips.length === 0 ? (
                <tr><td className="whitespace-nowrap" colSpan={9} style={{ padding: '18px', textAlign: 'center', color: '#64748b' }}>Chưa có phiếu sửa khoán.</td></tr>
              ) : repairSlips.map(slip => (
                <tr key={slip.id} style={{ borderTop: '1px solid #e2e8f0' }}>
                  <td className="whitespace-nowrap" style={{ padding: '9px', whiteSpace: 'nowrap' }}><strong>{slip.slipNo}</strong><br />{slip.date}</td>
                  <td className="whitespace-nowrap" style={{ padding: '9px' }}>{slip.repairWorkerName || slip.partnerName || slip.partner || '—'}<br /><small>{slip.repairWorkerZalo || 'Chưa có Zalo'}</small></td>
                  <td className="whitespace-nowrap" style={{ padding: '9px' }}>{getRepairLines(slip).map(line => <div key={line.id}><strong>{line.productCode}</strong> · {line.productName}</div>)}</td>
                  <td className="whitespace-nowrap" style={{ padding: '9px' }}>{getRepairLines(slip).map(line => {
                    const piecesPerSet = getPiecesPerSet(line.productCode);
                    const source = getRepairSourceForLine(line);
                    const sizeSummary = Object.entries(line.sizeQuantities || {})
                      .filter(([, count]) => Number(count) > 0)
                      .map(([size, count]) => `${formatNumber(Number(count))} cái (Size ${size.replace(/\D/g, '')})`)
                      .join(', ');
                    const bundleSummary = piecesPerSet > 1 && Number(line.bundleQuantity) > 0
                      ? `${formatNumber(line.bundleQuantity)} Bộ`
                      : '';
                    return (
                      <div key={line.id}>
                        {[bundleSummary, sizeSummary || (piecesPerSet === 1 ? `${formatNumber(line.quantity)} cái` : '')].filter(Boolean).join(' · ') || '—'}
                        {source && <small style={{ display: 'block', color: '#0f766e' }}>Nguồn: {source.label}</small>}
                      </div>
                    );
                  })}</td>
                  <td className="whitespace-nowrap" style={{ padding: '9px', textAlign: 'right' }}>{formatCurrency(Number(slip.repairTotal) || 0)}</td>
                  <td className="whitespace-nowrap" style={{ padding: '9px', overflowWrap: 'anywhere' }}>
                    {Array.isArray(slip.accompanyingMaterials) && slip.accompanyingMaterials.length > 0
                      ? <>
                        {slip.accompanyingMaterials.map((material, index) => (
                          <div key={`${material.materialId}-${index}`} style={{ whiteSpace: 'nowrap' }}>
                            {material.materialName || material.materialCode}: {formatNumber(Number(material.quantity) || 0)} {material.unit}
                            {' × '}{formatCurrency(Number(material.unitPrice) || 0)}
                            {' = '}<strong>{formatCurrency(getAccompanyingMaterialAmount([material]))}</strong>
                          </div>
                        ))}
                        <div style={{ marginTop: '5px', color: '#0f766e', fontWeight: 700 }}>
                          Tổng: {formatCurrency(getAccompanyingMaterialAmount(slip.accompanyingMaterials))}
                        </div>
                      </>
                      : <span style={{ color: '#94a3b8' }}>—</span>}
                  </td>
                  <td className="whitespace-nowrap" style={{ padding: '9px', textAlign: 'right' }}>{formatCurrency(Number(slip.repairAdvance) || 0)}</td>
                  <td className="whitespace-nowrap" style={{ padding: '9px' }}>{slip.note || '—'}</td>
                  <td className="whitespace-nowrap" style={{ padding: '9px' }}>
                    <div className="slip-action-buttons">
                      <button type="button" className="slip-action-button slip-action-edit" onClick={() => startEdit(slip)}>✏️ Sửa</button>
                      <button type="button" className="slip-action-button slip-action-delete" onClick={() => handleDelete(slip)}>🗑️ Xóa</button>
                      <button type="button" className="slip-action-button slip-action-zalo" onClick={() => void handleSendToZalo(slip)}>💬 Gửi Zalo</button>
                      <button type="button" className="slip-action-button slip-action-print" onClick={() => void handlePrintSlip(slip)}>🖨️ In Phiếu</button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </ExcelExportTable>
        </div>
        </>}
      </section>
      )}

      {shareSlip && (
        <div id="repair-slip-dialog" role="dialog" aria-modal="true" aria-label="Xem trước phiếu sửa khoán" style={{ position: 'fixed', inset: 0, zIndex: 1000, display: 'grid', gridTemplateRows: 'auto 1fr', padding: '18px', backgroundColor: 'rgba(15, 23, 42, 0.65)' }}>
        <style>{`
          @page { size: A5 portrait; margin: 10mm; }
          @media print {
            body * { visibility: hidden !important; }
            #repair-slip-print-area, #repair-slip-print-area * { visibility: visible !important; }
            #repair-slip-dialog, #repair-slip-preview, .repair-slip-scroll { display: contents !important; overflow: visible !important; }
            #repair-slip-print-area { position: absolute !important; left: 0 !important; top: 0 !important; width: 100% !important; max-width: none !important; padding: 0 !important; border: 0 !important; box-shadow: none !important; }
          }
        `}</style>
        <div id="repair-slip-preview" style={{ display: 'grid', gridTemplateRows: 'auto 1fr', gap: '12px', minHeight: 0, width: 'min(100%, 900px)', margin: '0 auto', padding: '14px', borderRadius: '10px', backgroundColor: '#fff' }}>
          <div className="preview-toolbar" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
            <strong>Xem trước phiếu · {shareSlip.slipNo}</strong>
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
              <button type="button" onClick={() => void handleExportRepairPng()} disabled={exportingRepairImage} style={{ padding: '9px 12px', border: 0, borderRadius: '6px', backgroundColor: '#0284c7', color: '#fff', fontWeight: 700, cursor: exportingRepairImage ? 'wait' : 'pointer' }}>{exportingRepairImage ? 'Đang xuất ảnh…' : 'Xuất ảnh Zalo (PNG)'}</button>
              <button type="button" onClick={handlePrintPreview} style={{ padding: '9px 12px', border: 0, borderRadius: '6px', backgroundColor: '#0f766e', color: '#fff', fontWeight: 700, cursor: 'pointer' }}>In / Lưu PDF</button>
              <button type="button" onClick={() => setShareSlip(null)} style={{ padding: '9px 12px', border: '1px solid #cbd5e1', borderRadius: '6px', backgroundColor: '#fff', color: '#334155', fontWeight: 700, cursor: 'pointer' }}>Đóng</button>
            </div>
          </div>
          {error && <div role="alert" style={{ color: '#b91c1c', fontSize: '13px', fontWeight: 700 }}>{error}</div>}
          <div className="repair-slip-scroll w-full overflow-x-auto shadow-sm rounded-lg border border-gray-200 erp-table-scroll" style={{ minHeight: 0, overflow: 'auto', backgroundColor: '#f1f5f9', padding: '12px' }}>
          <div id="repair-slip-print-area" ref={sharePrintRef} style={{ boxSizing: 'border-box', width: '100%', maxWidth: '760px', minHeight: '480px', margin: '0 auto', padding: '30px 34px', color: '#0f172a', backgroundColor: '#fff', fontFamily: 'Arial, sans-serif' }} className="w-full overflow-x-auto -webkit-overflow-scrolling-touch my-3 shadow-sm rounded-lg border border-gray-100 erp-table-scroll">
          <header style={{ textAlign: 'center', borderBottom: '2px solid #0f172a', paddingBottom: '12px', marginBottom: '16px' }}>
            {systemConfiguration?.logo && <img src={systemConfiguration.logo} alt="Logo xưởng" style={{ display: 'block', maxWidth: '90px', maxHeight: '54px', objectFit: 'contain', margin: '0 auto 8px' }} />}
            <div style={{ fontSize: '13px', fontWeight: 700 }}>{systemConfiguration?.companyName || 'XƯỞNG SẢN XUẤT'}</div>
            {systemConfiguration?.address && <div style={{ fontSize: '10px', marginTop: '3px' }}>{systemConfiguration.address}</div>}
            {systemConfiguration?.phone && <div style={{ fontSize: '10px', marginTop: '3px' }}>Điện thoại: {systemConfiguration.phone}</div>}
            <h2 style={{ margin: '12px 0 6px', fontSize: '18px' }}>{shareSlip.type === 'NHAN_SUA_KHOAN' ? 'PHIẾU NHẬN HÀNG SỬA KHOÁN' : 'PHIẾU XUẤT SỬA KHOÁN'}</h2>
            <div>Số phiếu: <strong>{shareSlip.slipNo}</strong> · Ngày: {shareSlip.date}</div>
          </header>
          <p><strong>Người nhận sửa:</strong> {shareSlip.repairWorkerName || shareSlip.partnerName || shareSlip.partner || '—'} · <strong>Zalo:</strong> {shareSlip.repairWorkerZalo || repairSlips.find(item => String(item.id) === String(shareSlip.sourceRepairSlipId || ''))?.repairWorkerZalo || '—'}</p>
          {shareSlip.type === 'NHAN_SUA_KHOAN' ? (
            <p><strong>Phiếu xuất đối ứng:</strong> {repairSlips.find(item => String(item.id) === String(shareSlip.sourceRepairSlipId || ''))?.slipNo || shareSlip.contractNo || '—'}</p>
          ) : null}
          <ExcelExportTable className="min-w-[800px] divide-y divide-gray-200 text-sm" style={{ borderCollapse: 'collapse' }}>
            <thead><tr>{(shareSlip.type === 'NHAN_SUA_KHOAN'
              ? ['Mã hàng', 'Tên hàng', 'Số lượng nhận quy đổi', 'Thành tiền']
              : ['Mã hàng', 'Tên hàng', 'Số lượng / Size lỗi', 'Đơn giá theo bộ / size', 'Thành tiền']
            ).map(label => <th className="whitespace-nowrap" key={label} style={{ border: '1px solid #94a3b8', padding: '8px' }}>{label}</th>)}</tr></thead>
            <tbody>{getRepairLines(shareSlip).map(line => {
              const piecesPerSet = getPiecesPerSet(line.productCode);
              const sizeDetails = Object.entries(line.sizeQuantities || {})
                .filter(([, quantity]) => Number(quantity) > 0)
                .map(([size, quantity]) => `${formatNumber(Number(quantity))} cái Size ${size.replace(/\D/g, '')}`)
                .join(', ');
              return (
              <tr key={line.id}>
                <td className="whitespace-nowrap" style={{ border: '1px solid #94a3b8', padding: '8px' }}>{line.productCode}</td>
                <td className="whitespace-nowrap" style={{ border: '1px solid #94a3b8', padding: '8px' }}>{line.productName}</td>
                <td className="whitespace-nowrap" style={{ border: '1px solid #94a3b8', padding: '8px' }}>
                  {[
                    Number(line.bundleQuantity) > 0 ? `${formatNumber(line.bundleQuantity)} Bộ` : '',
                    sizeDetails || (piecesPerSet === 1 ? `${formatNumber(line.quantity)} cái` : '')
                  ].filter(Boolean).join(' · ') || '—'}
                  {shareSlip.type === 'XUAT_SUA_KHOAN' && getRepairSourceForLine(line) && (
                    <>
                      <br />
                      <small style={{ color: '#0f766e' }}>
                        Nguồn hàng loại: {getRepairSourceForLine(line)?.label}
                      </small>
                    </>
                  )}
                </td>
                {shareSlip.type !== 'NHAN_SUA_KHOAN' && <td className="whitespace-nowrap" style={{ border: '1px solid #94a3b8', padding: '8px' }}>
                  {Number(line.bundleQuantity) > 0 && <>Bộ: {formatCurrency(Number(line.bundleUnitPrice ?? line.unitPrice) || 0)}<br /></>}
                  {Object.entries(line.sizeQuantities || {}).filter(([, quantity]) => Number(quantity) > 0).map(([size]) => (
                    <div key={size}>{size}: {formatCurrency(Number(line.sizeUnitPrices?.[size] ?? line.unitPrice) || 0)}</div>
                  ))}
                  {getPiecesPerSet(line.productCode) === 1 && `Cái 1: ${formatCurrency(Number(line.sizeUnitPrices?.['Cái 1'] ?? line.unitPrice) || 0)}`}
                </td>}
                <td className="whitespace-nowrap" style={{ border: '1px solid #94a3b8', padding: '8px' }}>{formatCurrency(getRepairLineAmount(line))}</td>
              </tr>
              );
            })}</tbody>
          </ExcelExportTable>
          {shareSlip.type === 'NHAN_SUA_KHOAN' ? (
            <>
            <p><strong>Tiền công:</strong> {formatCurrency(Number(shareSlip.repairTotal) || 0)} · <strong>Nguyên phụ liệu đã trừ:</strong> {formatCurrency(Number(shareSlip.repairMaterialDeducted) || 0)} · <strong>Tạm ứng đã trừ:</strong> {formatCurrency(Number(shareSlip.repairAdvanceApplied) || 0)}</p>
              <p><strong>Còn phải thanh toán:</strong> {formatCurrency(Number(shareSlip.repairRemainingAmount) || 0)} · <strong>Hạn trả nợ:</strong> {shareSlip.repairDueDate || '—'}</p>
              <p><strong>Ghi chú:</strong> {shareSlip.repairPaymentNote || shareSlip.note || '—'}</p>
            </>
          ) : (
            <>
            <p><strong>Nguyên phụ liệu kèm theo:</strong></p>
            {Array.isArray(shareSlip.accompanyingMaterials) && shareSlip.accompanyingMaterials.length > 0
              ? shareSlip.accompanyingMaterials.map((material, index) => (
                <p key={`${material.materialId}-${index}`} style={{ margin: '4px 0' }}>
                  {material.materialName || material.materialCode}: {formatNumber(Number(material.quantity) || 0)} {material.unit}
                  {' × '}{formatCurrency(Number(material.unitPrice) || 0)}
                  {' = '}{formatCurrency(getAccompanyingMaterialAmount([material]))}
                </p>
              ))
              : <p style={{ margin: '4px 0' }}>Không có</p>}
            <p><strong>Tổng tiền công:</strong> {formatCurrency(Number(shareSlip.repairTotal) || 0)} · <strong>Tổng nguyên phụ liệu:</strong> {formatCurrency(getAccompanyingMaterialAmount(shareSlip.accompanyingMaterials))} · <strong>Tạm ứng:</strong> {formatCurrency(Number(shareSlip.repairAdvance) || 0)}</p>
            <p><strong>Ghi chú / Lý do lỗi:</strong> {shareSlip.note || '—'}</p>
          </>
          )}
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: '12px', marginTop: '36px', textAlign: 'center', fontSize: '11px' }}>
            <div style={{ flex: 1 }}>Người giao / nhận<br /><br /><br />(Ký, ghi rõ họ tên)</div>
            <div style={{ flex: 1 }}>Thủ kho<br /><br /><br />(Ký, ghi rõ họ tên)</div>
            <div style={{ flex: 1 }}>Người sửa khoán<br /><br /><br />(Ký, ghi rõ họ tên)</div>
          </div>
          </div>
          </div>
        </div>
        </div>
      )}
    </div>
  );
}
