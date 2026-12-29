import ExcelExportTable from './ExcelExportTable';
import { useMemo, useRef, useState, type ChangeEvent } from 'react';
import type {
  KnittingExportSlip,
  ContractItem,
  ReceivedGoodsLog
} from '../context/AppContext';
import { useApp } from '../context/AppContext';
import { usePersistentFormDraft } from '../hooks/usePersistentFormDraft';
import { useAuth } from '../context/AuthContext';
import { logDailyAction } from '../utils/logger';
import { matchesDateRange, normalizeFilterText } from '../utils/listFilters';
import { exportTableToExcel } from '../utils/exportExcel';
import ExcelImportPanel from './ExcelImportPanel';

interface ReceiptSource {
  contract: ContractItem;
  receipt: ReceivedGoodsLog;
  key: string;
  selectable?: boolean;
  physicalQuantity?: number;
  sourceSlipNo?: string;
  sourceKind?: 'repair';
  companyBContractId?: number | string;
  companyBContractNo?: string;
  remainingPieces?: number;
}

const getToday = () => {
  const today = new Date();
  return `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
};

const getPiecesPerSet = (productCode: string) => {
  const suffix = /\/(\d+)\s*$/.exec(productCode.trim())?.[1];
  const count = Number(suffix);
  return Number.isInteger(count) && count > 1 ? count : 1;
};

const getSizeLabel = (index: number) => `Size ${index + 1}`;

const getReceiptQuantityInContractUnits = (contract: ContractItem, receipt: ReceivedGoodsLog) => {
  const piecesPerSet = getPiecesPerSet(contract.productCode);
  const quantity = Number(receipt.quantity) || 0;
  if (piecesPerSet === 1) return quantity;
  const pieceCounts = Object.entries(receipt.sizeQuantities || {})
    .filter(([size]) => size !== 'Bộ')
    .map(([, count]) => Number(count) || 0);
  const setCount = pieceCounts.length > 0 ? Math.min(...pieceCounts) : 0;

  if (contract.itemTypeOption === 'CAI') return setCount || quantity;
  if (contract.itemTypeOption === 'CA_HAI') return quantity + setCount;
  return quantity;
};

const getReceiptPhysicalQuantity = (contract: ContractItem, receipt: ReceivedGoodsLog) => {
  const piecesPerSet = getPiecesPerSet(contract.productCode);
  const sizeQuantities = receipt.sizeQuantities || {};
  const hasBundleQuantity = Object.prototype.hasOwnProperty.call(sizeQuantities, 'Bộ');
  const bundleQuantity = hasBundleQuantity
    ? Number(sizeQuantities['Bộ']) || 0
    : (receipt.itemTypeOption || contract.itemTypeOption) === 'BO' ||
      (receipt.itemTypeOption || contract.itemTypeOption) === 'CA_HAI'
      ? Number(receipt.quantity) || 0
      : 0;
  const pieceQuantities = Object.entries(sizeQuantities)
    .filter(([size]) => size !== 'Bộ')
    .map(([, quantity]) => Number(quantity) || 0);
  if (pieceQuantities.length > 0 || hasBundleQuantity) {
    return bundleQuantity * piecesPerSet + pieceQuantities.reduce((sum, quantity) => sum + quantity, 0);
  }
  return (Number(receipt.quantity) || 0) * piecesPerSet;
};

const getSourcePhysicalQuantity = (source: ReceiptSource) =>
  source.physicalQuantity !== undefined
    ? source.physicalQuantity
    : getReceiptPhysicalQuantity(source.contract, source.receipt);

const getSizeNames = (contract: ContractItem) => {
  const piecesPerSet = getPiecesPerSet(contract.productCode);
  if (piecesPerSet === 1) return ['Cái'];
  return Array.from({ length: piecesPerSet }, (_, index) => getSizeLabel(index));
};

const getCanonicalSizeName = (rawKey: string, sizeNames: string[]) => {
  const trimmed = String(rawKey || '').trim();
  if (!trimmed || trimmed === 'Bộ') return undefined;
  if (sizeNames.includes(trimmed)) return trimmed;

  const directNumber = Number.parseInt(trimmed, 10);
  if (Number.isInteger(directNumber) && directNumber >= 1 && directNumber <= sizeNames.length) {
    return sizeNames[directNumber - 1];
  }

  const match = trimmed.match(/(\d+)$/)?.[1];
  if (match) {
    const numericIndex = Number.parseInt(match, 10);
    if (numericIndex === 0) return sizeNames[0];
    if (Number.isInteger(numericIndex) && numericIndex >= 1 && numericIndex <= sizeNames.length) {
      return sizeNames[numericIndex - 1];
    }
  }

  return undefined;
};

const getSizeDisplayLabel = (size: string, sizeNames: string[]) => {
  if (sizeNames.length === 1 && sizeNames[0] === 'Cái') return '';
  const componentIndex = sizeNames.indexOf(size);
  if (componentIndex >= 0) return getSizeLabel(componentIndex);
  const rawIndex = Number.parseInt(size.match(/(\d+)$/)?.[1] ?? '', 10);
  if (rawIndex === 0) return getSizeLabel(rawIndex);
  if (Number.isInteger(rawIndex) && rawIndex >= 1 && rawIndex <= sizeNames.length) {
    return getSizeLabel(rawIndex - 1);
  }
  return getSizeLabel(0);
};

const getSizeNameFromKey = (key: string, sizeNames: string[], indexBase: 0 | 1) => {
  if (/^\d+$/.test(key)) {
    const index = Number(key) - indexBase;
    if (index >= 0 && index < sizeNames.length) return sizeNames[index];
  }
  return getCanonicalSizeName(key, sizeNames) || key;
};

const normalizeSizeCounts = (counts: Record<string, number | string> | undefined, sizeNames: string[]) => {
  const entries = Object.entries(counts || {}).filter(([key]) => key !== 'Bộ');
  const normalized = Object.fromEntries(sizeNames.map(size => [size, 0]));
  const zeroBasedKeys = entries.some(([key]) => /(?:^|\D)0$/.test(key));

  entries.forEach(([key, count], index) => {
    const zeroBasedIndex = zeroBasedKeys ? Number.parseInt(key.match(/(\d+)$/)?.[1] ?? '', 10) : -1;
    const intendedSize = zeroBasedIndex >= 0 && zeroBasedIndex < sizeNames.length
      ? sizeNames[zeroBasedIndex]
      : getCanonicalSizeName(key, sizeNames) ?? sizeNames[Math.min(index, sizeNames.length - 1)] ?? sizeNames[0];
    normalized[intendedSize] = (normalized[intendedSize] || 0) + (Number(count) || 0);
  });

  return normalized;
};

const getCompleteSetsFromCounts = (sizeQuantities: Record<string, number>, sizeNames: string[]) =>
  sizeNames.length > 0
    ? Math.min(...sizeNames.map(size => Number(sizeQuantities[size]) || 0))
    : 0;

const getSourceQuantityInContractUnits = (source: ReceiptSource) => {
  if (source.physicalQuantity === undefined) {
    return getReceiptQuantityInContractUnits(source.contract, source.receipt);
  }
  const sizeNames = getSizeNames(source.contract);
  const sizeQuantities = normalizeSizeCounts(source.receipt.sizeQuantities, sizeNames);
  const bundleQuantity = Number(source.receipt.sizeQuantities?.['Bộ']) || 0;
  return bundleQuantity + getCompleteSetsFromCounts(sizeQuantities, sizeNames);
};

const getContractQuantityFromInput = (
  bundles: number,
  sizeQuantities: Record<string, number>,
  sizeNames: string[],
  isSetProduct: boolean,
  previousCounts: Record<string, number> = Object.fromEntries(sizeNames.map(size => [size, 0]))
) => isSetProduct
  ? bundles + getLooseSizeCounts(sizeQuantities, previousCounts, sizeNames).newlyCompletedSets
  : Object.values(sizeQuantities).reduce((sum, quantity) => sum + (Number(quantity) || 0), 0);

const getLooseSizeCounts = (
  addedCounts: Record<string, number>,
  previousCounts: Record<string, number>,
  sizeNames: string[]
) => {
  if (sizeNames.length < 2) {
    return { looseCounts: addedCounts, newlyCompletedSets: 0 };
  }
  const previousCompleteSets = getCompleteSetsFromCounts(previousCounts, sizeNames);
  const combinedCounts = Object.fromEntries(sizeNames.map(size => [
    size,
    (Number(previousCounts[size]) || 0) + (Number(addedCounts[size]) || 0)
  ]));
  const newlyCompletedSets = Math.max(
    0,
    getCompleteSetsFromCounts(combinedCounts, sizeNames) - previousCompleteSets
  );
  const previousLooseCounts = Object.fromEntries(sizeNames.map(size => [
    size,
    Math.max(0, (Number(previousCounts[size]) || 0) - previousCompleteSets)
  ]));

  const looseCounts = Object.fromEntries(sizeNames.map(size => {
    const added = Number(addedCounts[size]) || 0;
    const addedUsedForSets = Math.min(
      added,
      Math.max(0, newlyCompletedSets - previousLooseCounts[size])
    );
    return [size, Math.max(0, added - addedUsedForSets)];
  }));
  return { looseCounts, newlyCompletedSets };
};

const getPreviousSizeCounts = (
  slips: KnittingExportSlip[],
  sourceContractId: number | string,
  sizeNames: string[],
  kind: 'good' | 'defective',
  excludingId?: number | string
) => slips
  .filter(slip =>
    String(slip.id) !== String(excludingId ?? '') &&
    String(slip.sourceContractId) === String(sourceContractId)
  )
  .reduce<Record<string, number>>((totals, slip) => {
    const savedCounts = kind === 'good' ? slip.goodSizeQuantities : slip.defectiveSizeQuantities;
    if (!savedCounts) return totals;
    const normalizedCounts = normalizeSizeCounts(savedCounts, sizeNames);
    sizeNames.forEach(size => {
      totals[size] = (totals[size] || 0) + normalizedCounts[size];
    });
    return totals;
  }, Object.fromEntries(sizeNames.map(size => [size, 0])));

const getCarryForward = (
  slips: KnittingExportSlip[],
  sourceContractId: number | string,
  sizeNames: string[],
  kind: 'good' | 'defective',
  excludingId?: number | string
) => {
  const counts = getPreviousSizeCounts(slips, sourceContractId, sizeNames, kind, excludingId);
  const completedSets = getCompleteSetsFromCounts(counts, sizeNames);
  return Object.fromEntries(sizeNames.map(size => [size, (counts[size] || 0) - completedSets]));
};

const getExportedPhysicalPieces = (
  source: ReceiptSource,
  slips: KnittingExportSlip[],
  piecesPerSet: number,
  excludingId?: number | string
) => slips
  .filter(slip => String(slip.id) !== String(excludingId ?? ''))
  .reduce((sum, slip) => {
    if (Array.isArray(slip.sourceAllocations)) {
      return sum + slip.sourceAllocations
        .filter(allocation =>
          String(allocation.sourceContractId) === String(source.contract.id) &&
          String(allocation.sourceReceiptId) === String(source.receipt.id)
        )
        .reduce((total, allocation) => total + (Number(allocation.quantityPieces) || 0), 0);
    }
    if (
      String(slip.sourceContractId) !== String(source.contract.id) ||
      String(slip.sourceReceiptId) !== String(source.receipt.id)
    ) return sum;
    if (slip.is_graded === false) {
      const gradedPieces =
        ((Number(slip.goodBundles) || 0) + (Number(slip.defectiveBundles) || 0)) * piecesPerSet +
        Object.values(slip.goodSizeQuantities || {}).reduce((total, count) => total + (Number(count) || 0), 0) +
        Object.values(slip.defectiveSizeQuantities || {}).reduce((total, count) => total + (Number(count) || 0), 0);
      return sum + (Number(slip.totalExportedPieces) || gradedPieces);
    }
    const sizePieceCount = Object.values(slip.goodSizeQuantities || {})
      .reduce((total, count) => total + (Number(count) || 0), 0) +
      Object.values(slip.defectiveSizeQuantities || {})
        .reduce((total, count) => total + (Number(count) || 0), 0);
    const legacyPieceCount = !slip.goodSizeQuantities && !slip.defectiveSizeQuantities
      ? ((Number(slip.goodContractQuantity) || 0) + (Number(slip.defectiveContractQuantity) || 0)) * piecesPerSet
      : 0;
    return sum +
      ((Number(slip.goodBundles) || 0) + (Number(slip.defectiveBundles) || 0)) * piecesPerSet +
      sizePieceCount +
      legacyPieceCount;
  }, 0);

const readAttachments = async (files: File[]) => Promise.all(files.map(file => new Promise<NonNullable<KnittingExportSlip['attachments']>[number]>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => {
    if (typeof reader.result !== 'string') {
      reject(new Error(`Không đọc được tệp ${file.name}.`));
      return;
    }
    resolve({
      id: crypto.randomUUID(),
      name: file.name,
      mimeType: file.type || 'application/octet-stream',
      dataUrl: reader.result
    });
  };
  reader.onerror = () => reject(new Error(`Không đọc được tệp ${file.name}.`));
  reader.readAsDataURL(file);
})));

const getProductName = (contract: ContractItem) => {
  const summary = String(contract.summaryText || '');
  const productName = String(contract.productName || '');
  return summary && productName.endsWith(` (${summary})`)
    ? productName.slice(0, -(summary.length + 3))
    : productName;
};

const formatNumber = (value: number) => value.toLocaleString('vi-VN', { maximumFractionDigits: 2 });
const parseQuantityInput = (value: string) => {
  const parsed = Number(value.replace(/[,\s]/g, ''));
  return Number.isFinite(parsed) ? parsed : 0;
};
const formatQuantityInput = (value: string) => {
  const normalized = value.replace(/[,\s]/g, '');
  if (!normalized || !Number.isFinite(Number(normalized))) return value;
  return Number(normalized).toLocaleString('en-US', { maximumFractionDigits: 2 });
};
const formatDate = (value: string) => value ? new Date(`${value}T00:00:00`).toLocaleDateString('vi-VN') : '—';
const getSlipExportedPieces = (slip: KnittingExportSlip) =>
  Number(slip.totalExportedPieces) ||
  ((Number(slip.goodBundles) || 0) + (Number(slip.defectiveBundles) || 0)) * (Number(slip.piecesPerSet) || 1) +
  (Number(slip.goodPieces) || 0) + (Number(slip.defectivePieces) || 0);
const getSlipDisplayedQuantity = (slip: KnittingExportSlip) => {
  if (slip.is_graded !== false) {
    return {
      quantity: (Number(slip.goodContractQuantity) || 0) + (Number(slip.defectiveContractQuantity) || 0),
      unit: slip.unit
    };
  }
  if (slip.totalExportedQuantity !== undefined) {
    return {
      quantity: Number(slip.totalExportedQuantity) || 0,
      unit: slip.totalExportedUnit || (slip.itemTypeOption === 'BO' ? 'Bộ' : 'Cái')
    };
  }
  return { quantity: getSlipExportedPieces(slip), unit: 'Cái' as const };
};
const inputStyle = {
  width: '100%',
  boxSizing: 'border-box' as const,
  padding: '9px 10px',
  border: '1px solid #cbd5e1',
  borderRadius: '6px',
  backgroundColor: '#fff',
  color: '#1e293b'
};

export default function KnittingExportManager() {
  const { formDraftProps, clearDraft, isSubmitting } = usePersistentFormDraft('knitting-export-slip');
  const { hasPermission } = useAuth();
  const {
    contracts,
    knittingExportSlips,
    slips,
    defectiveGoodsImportSlips,
    addKnittingExportSlips,
    updateKnittingExportSlip,
    deleteKnittingExportSlip
  } = useApp();
  const [selectedSourceKeys, setSelectedSourceKeys] = useState<string[]>([]);
  const [pendingBatchLines, setPendingBatchLines] = useState<KnittingExportSlip[]>([]);
  const [sourceCodeSearch, setSourceCodeSearch] = useState('');
  const [date, setDate] = useState(getToday());
  const [companyBContractNo, setCompanyBContractNo] = useState('');
  const [companyBContractId, setCompanyBContractId] = useState('');
  const [receivingDriver, setReceivingDriver] = useState('');
  const [isGraded, setIsGraded] = useState(false);
  const [totalExportedPieces, setTotalExportedPieces] = useState('');
  const [goodBundles, setGoodBundles] = useState('');
  const [goodSizeQuantities, setGoodSizeQuantities] = useState<Record<string, string>>({});
  const [defectiveBundles, setDefectiveBundles] = useState('');
  const [defectiveSizeQuantities, setDefectiveSizeQuantities] = useState<Record<string, string>>({});
  const [note, setNote] = useState('');
  const [attachments, setAttachments] = useState<NonNullable<KnittingExportSlip['attachments']>>([]);
  const [attachmentSlip, setAttachmentSlip] = useState<KnittingExportSlip | null>(null);
  const [showQuantities, setShowQuantities] = useState(false);
  const [editingId, setEditingId] = useState<number | string | null>(null);
  const [error, setError] = useState('');
  const [successMessage, setSuccessMessage] = useState('');
  const [printSlip, setPrintSlip] = useState<KnittingExportSlip | null>(null);
  const [actionError, setActionError] = useState('');
  const [filterProductCode, setFilterProductCode] = useState('');
  const [filterFromDate, setFilterFromDate] = useState('');
  const [filterToDate, setFilterToDate] = useState('');
  const printAreaRef = useRef<HTMLDivElement>(null);
  const sourceSearchRef = useRef<HTMLInputElement>(null);

  const knittingExportSlipsWithPending = useMemo(
    () => {
      const savedIds = new Set(knittingExportSlips.map(slip => String(slip.id)));
      return [
        ...knittingExportSlips,
        ...pendingBatchLines.filter(slip => !savedIds.has(String(slip.id)))
      ];
    },
    [knittingExportSlips, pendingBatchLines]
  );

  const receiptSources = useMemo<ReceiptSource[]>(() => {
    const activeEditingSlip = knittingExportSlips.find(slip => String(slip.id) === String(editingId));
    const editingReferences = Array.isArray(activeEditingSlip?.sourceAllocations) &&
      activeEditingSlip.sourceAllocations.length > 0
      ? activeEditingSlip.sourceAllocations
      : activeEditingSlip
        ? [{
          sourceContractId: activeEditingSlip.sourceContractId,
          sourceReceiptId: activeEditingSlip.sourceReceiptId
        }]
        : [];
    const eligibleContracts = contracts.filter(contract => {
      if (contract.contractType !== 'SUB') return false;
      const contractSlips = knittingExportSlips.filter(slip =>
        String(slip.sourceContractId) === String(contract.id)
      );
      const sizeNames = getSizeNames(contract);
      const acceptedBundles = contractSlips
        .filter(slip => Boolean(slip.goodSizeQuantities))
        .reduce((sum, slip) => sum + (Number(slip.goodBundles) || 0), 0);
      const acceptedSizes = getPreviousSizeCounts(contractSlips, contract.id, sizeNames, 'good');
      const legacyQuantity = contractSlips
        .filter(slip => !slip.goodSizeQuantities)
        .reduce((sum, slip) => sum + (Number(slip.goodContractQuantity) || 0), 0);
      const acceptedQuantity = acceptedBundles + getCompleteSetsFromCounts(acceptedSizes, sizeNames) + legacyQuantity;
      return acceptedQuantity < (Number(contract.quantity) || 0) ||
        editingReferences.some(reference => String(reference.sourceContractId) === String(contract.id));
    });

    const selectableContractIds = new Set(eligibleContracts.map(contract => String(contract.id)));
    const contractReceipts: ReceiptSource[] = contracts
      .filter(contract => contract.contractType === 'SUB')
      .flatMap(contract =>
      (Array.isArray(contract.receivedGoodsLogs) ? contract.receivedGoodsLogs : [])
        .filter(receipt => Number(receipt.quantity) > 0 || Object.values(receipt.sizeQuantities || {}).some(value => Number(value) > 0))
        .map(receipt => ({
          contract,
          receipt,
          key: `${contract.id}::${receipt.id}`,
          selectable: selectableContractIds.has(String(contract.id))
        }))
    );

    const repairReceipts: ReceiptSource[] = slips
      .filter(slip => String(slip.type || '').toUpperCase() === 'NHAN_SUA_KHOAN')
      .flatMap(repairReceiptSlip => {
        const counterpartSlip = slips.find(slip =>
          slip.type === 'XUAT_SUA_KHOAN' &&
          (String(slip.id) === String(repairReceiptSlip.sourceRepairSlipId || '') ||
            (Boolean(repairReceiptSlip.contractNo) && slip.slipNo === repairReceiptSlip.contractNo))
        );
        const receiptLines = Array.isArray(repairReceiptSlip.repairLines)
          ? repairReceiptSlip.repairLines
          : [];
        return receiptLines.flatMap(line => {
          const counterpartLines = counterpartSlip?.repairLines || [];
          const counterpartLine = counterpartLines.find(sourceLine =>
            String(sourceLine.id) === String(line.id)
          ) || counterpartLines.find(sourceLine =>
            sourceLine.productCode.trim().toLowerCase() === line.productCode.trim().toLowerCase()
          );
          const sourceImportId = line.sourceDefectiveGoodsImportSlipId ??
            counterpartLine?.sourceDefectiveGoodsImportSlipId;
          const sourceExportId = line.sourceKnittingExportSlipId ??
            counterpartLine?.sourceKnittingExportSlipId;
          const defectiveSource = defectiveGoodsImportSlips.find(
            item => String(item.id) === String(sourceImportId || '')
          );
          const sourceExport = knittingExportSlips.find(
            item => String(item.id) === String(sourceExportId || '')
          );
          const sourceContractId = defectiveSource?.sourceContractId ?? sourceExport?.sourceContractId;
          const sourceContractNo = defectiveSource?.sourceContractNo ?? sourceExport?.sourceContractNo;
          const matchingContracts = contracts.filter(item =>
            item.contractType === 'SUB' &&
            String(item.productCode || '').trim().toLowerCase() === line.productCode.trim().toLowerCase()
          );
          const contract = matchingContracts.find(item =>
            sourceContractId !== undefined && String(item.id) === String(sourceContractId)
          ) || matchingContracts.find(item =>
            Boolean(sourceContractNo) &&
            String(item.contractNo || '').trim().toLowerCase() === String(sourceContractNo || '').trim().toLowerCase()
          ) || (matchingContracts.length === 1 && sourceContractId === undefined && !sourceContractNo
            ? matchingContracts[0]
            : undefined);
          if (!contract) return [];

          const sizeNames = getSizeNames(contract);
          const piecesPerSet = getPiecesPerSet(contract.productCode);
          const hasQualitySplit = line.goodQuantity !== undefined ||
            line.goodBundleQuantity !== undefined ||
            line.goodSizeQuantities !== undefined ||
            line.defectiveQuantity !== undefined ||
            line.defectiveBundleQuantity !== undefined ||
            line.defectiveSizeQuantities !== undefined;
          const bundleQuantity = Number(line.goodBundleQuantity ?? (!hasQualitySplit ? line.bundleQuantity : 0)) || 0;
          const goodSizeValues = line.goodSizeQuantities ?? (!hasQualitySplit ? line.sizeQuantities : undefined);
          const sizeQuantities = piecesPerSet === 1
            ? {
              [sizeNames[0]]: Number(line.goodQuantity ?? (!hasQualitySplit ? line.quantity : 0)) ||
                Number(goodSizeValues?.[sizeNames[0]] ?? goodSizeValues?.['Cái 1']) || 0
            }
            : normalizeSizeCounts(goodSizeValues, sizeNames);
          const physicalQuantity = bundleQuantity * piecesPerSet +
            Object.values(sizeQuantities).reduce((sum, quantity) => sum + (Number(quantity) || 0), 0);
          if (physicalQuantity <= 0) return [];

          const sourceReceiptId = `repair-${repairReceiptSlip.id}-${line.id}`;
          const receipt: ReceivedGoodsLog = {
            id: sourceReceiptId,
            receivedDate: repairReceiptSlip.date,
            quantity: bundleQuantity,
            itemTypeOption: bundleQuantity > 0
              ? Object.values(sizeQuantities).some(quantity => quantity > 0) ? 'CA_HAI' : 'BO'
              : 'CAI',
            amount: 0,
            deductedDeposit: 0,
            paymentAmount: 0,
            sizeQuantities: {
              ...(bundleQuantity > 0 ? { 'Bộ': bundleQuantity } : {}),
              ...sizeQuantities
            },
            note: `Phiếu sửa khoán ${repairReceiptSlip.slipNo}`
          };
          return [{
            contract,
            receipt,
            key: `${contract.id}::${sourceReceiptId}`,
            selectable: true,
            physicalQuantity,
            sourceSlipNo: repairReceiptSlip.slipNo,
            sourceKind: 'repair' as const,
            companyBContractId: defectiveSource?.companyBContractId ?? sourceExport?.companyBContractId,
            companyBContractNo: defectiveSource?.companyBContractNo ?? sourceExport?.companyBContractNo
          }];
        });
      });

    return [...contractReceipts, ...repairReceipts]
      .map(source => {
        const remainingPieces = getSourcePhysicalQuantity(source) -
          getExportedPhysicalPieces(
            source,
            knittingExportSlipsWithPending,
            getPiecesPerSet(source.contract.productCode),
            editingId ?? undefined
          );
        return {
          ...source,
          selectable: Boolean(source.selectable) && remainingPieces > Number.EPSILON,
          remainingPieces
        };
      })
      .sort((first, second) => second.receipt.receivedDate.localeCompare(first.receipt.receivedDate));
  }, [contracts, knittingExportSlips, knittingExportSlipsWithPending, slips, defectiveGoodsImportSlips, editingId]);

  const selectedSources = selectedSourceKeys
    .map(key => receiptSources.find(source => source.key === key))
    .filter((source): source is ReceiptSource => Boolean(source));
  const visibleReceiptSources = receiptSources.filter(source =>
    (source.selectable || selectedSourceKeys.includes(source.key)) &&
    (selectedSourceKeys.includes(source.key) ||
      normalizeFilterText(source.contract.productCode).includes(normalizeFilterText(sourceCodeSearch)))
  );
  const selectedSource = selectedSources[0];
  const selectedContract = selectedSource?.contract;
  const piecesPerSet = selectedContract ? getPiecesPerSet(selectedContract.productCode) : 1;
  const isSetProduct = piecesPerSet > 1;
  const selectedItemTypeOption = selectedContract?.itemTypeOption || (isSetProduct ? 'BO' : 'CAI');
  const isBundleOnlyFlow = isSetProduct && selectedItemTypeOption === 'BO';
  const hasBundleInput = isSetProduct && selectedItemTypeOption !== 'CAI';
  const hasPieceInput = Boolean(selectedContract);
  const parentContract = selectedContract
    ? contracts.find(contract =>
      contract.contractType !== 'SUB' &&
      String(contract.contractNo || '').trim() === String(selectedContract.parentContractNo || '').trim() &&
      String(contract.productCode || '').trim().toLowerCase() === String(selectedContract.productCode || '').trim().toLowerCase()
    )
    : undefined;
  const sizeNames = selectedContract ? getSizeNames(selectedContract) : [];
  const goodCarryForward = selectedContract
    ? getCarryForward(knittingExportSlipsWithPending, selectedContract.id, sizeNames, 'good', editingId ?? undefined)
    : {};
  const defectiveCarryForward = selectedContract
    ? getCarryForward(knittingExportSlipsWithPending, selectedContract.id, sizeNames, 'defective', editingId ?? undefined)
    : {};
  const goodPreviousSizeTotals = selectedContract
    ? getPreviousSizeCounts(knittingExportSlipsWithPending, selectedContract.id, sizeNames, 'good', editingId ?? undefined)
    : {};
  const defectivePreviousSizeTotals = selectedContract
    ? getPreviousSizeCounts(knittingExportSlipsWithPending, selectedContract.id, sizeNames, 'defective', editingId ?? undefined)
    : {};
  const getAcceptedQuantityForCompanyContract = (
    companyContractId: number | string | Array<number | string>,
    contractNo: string,
    productCode: string
  ) => {
    const companyContractIds = new Set(
      (Array.isArray(companyContractId) ? companyContractId : [companyContractId]).map(String)
    );
    const linkedSlips = knittingExportSlipsWithPending.filter(slip =>
      (slip.companyBContractId !== undefined
        ? companyContractIds.has(String(slip.companyBContractId))
        : slip.companyBContractNo === contractNo) &&
      slip.productCode.trim().toLowerCase() === productCode.trim().toLowerCase()
    );
    return Array.from(new Set(linkedSlips.map(slip => String(slip.sourceContractId))))
      .reduce((total, sourceContractId) => {
        const sourceContract = contracts.find(contract => String(contract.id) === sourceContractId);
        const sourceSizeNames = sourceContract ? getSizeNames(sourceContract) : [];
        const sourceSlips = linkedSlips.filter(slip => String(slip.sourceContractId) === sourceContractId);
        const bundles = sourceSlips.reduce((sum, slip) => sum + (Number(slip.goodBundles) || 0), 0);
        const sizeTotals = getPreviousSizeCounts(linkedSlips, sourceContractId, sourceSizeNames, 'good');
        const legacyQuantity = sourceSlips
          .filter(slip => !slip.goodSizeQuantities)
          .reduce((sum, slip) => sum + (Number(slip.goodContractQuantity) || 0), 0);
        return total + bundles + getCompleteSetsFromCounts(sizeTotals, sourceSizeNames) + legacyQuantity;
      }, 0);
  };
  const getCompanyContractGroups = (productCode: string) => {
    const groups = new Map<string, { contract: ContractItem; contracts: ContractItem[] }>();
    contracts
      .filter(contract =>
        contract.contractType !== 'SUB' &&
        String(contract.productCode || '').trim().toLowerCase() === productCode.trim().toLowerCase()
      )
      .forEach(contract => {
        const key = `${String(contract.contractNo || '').trim().toLowerCase()}::${String(contract.productCode || '').trim().toLowerCase()}`;
        const existing = groups.get(key);
        if (existing) existing.contracts.push(contract);
        else groups.set(key, { contract, contracts: [contract] });
      });
    return Array.from(groups.values())
      .map(group => {
        const quantity = group.contracts.reduce((sum, contract) => sum + (Number(contract.quantity) || 0), 0);
        const exportedGood = getAcceptedQuantityForCompanyContract(
          group.contracts.map(contract => contract.id),
          group.contract.contractNo,
          productCode
        );
        return { contract: group.contract, remaining: Math.max(0, quantity - exportedGood) };
      })
      .sort((first, second) => first.remaining - second.remaining);
  };
  const companyBContracts = selectedContract
    ? getCompanyContractGroups(selectedContract.productCode)
    : [];

  const acceptedByParent = (contractNo: string, productCode: string, excludingId?: number | string) =>
    Array.from(new Set(knittingExportSlipsWithPending
      .filter(slip =>
        String(slip.id) !== String(excludingId ?? '') &&
        slip.parentContractNo === contractNo &&
        slip.productCode.trim().toLowerCase() === productCode.trim().toLowerCase()
      )
      .map(slip => String(slip.sourceContractId))))
      .reduce((total, sourceContractId) => {
        const sourceContract = contracts.find(contract => String(contract.id) === sourceContractId);
        const sourceSlips = knittingExportSlipsWithPending.filter(slip =>
          String(slip.id) !== String(excludingId ?? '') &&
          String(slip.sourceContractId) === sourceContractId
        );
        const sourceSizeNames = sourceContract ? getSizeNames(sourceContract) : [];
        const bundles = sourceSlips.reduce((sum, slip) => sum + (Number(slip.goodBundles) || 0), 0);
        const sizeTotals = getPreviousSizeCounts(sourceSlips, sourceContractId, sourceSizeNames, 'good');
        const legacyQuantity = sourceSlips
          .filter(slip => !slip.goodSizeQuantities)
          .reduce((sum, slip) => sum + (Number(slip.goodContractQuantity) || 0), 0);
        return total + bundles + getCompleteSetsFromCounts(sizeTotals, sourceSizeNames) + legacyQuantity;
      }, 0);

  const resetForm = () => {
    clearDraft();
    setSelectedSourceKeys([]);
    setPendingBatchLines([]);
    setSourceCodeSearch('');
    setDate(getToday());
    setCompanyBContractNo('');
    setCompanyBContractId('');
    setReceivingDriver('');
    setIsGraded(false);
    setTotalExportedPieces('');
    setGoodBundles('');
    setGoodSizeQuantities({});
    setDefectiveBundles('');
    setDefectiveSizeQuantities({});
    setNote('');
    setAttachments([]);
    setShowQuantities(false);
    setEditingId(null);
    setError('');
    setSuccessMessage('');
  };

  const handleSourceToggle = (key: string, checked: boolean) => {
    const source = receiptSources.find(item => item.key === key);
    if (!source) return;
    setError('');
    if (!checked) {
      const nextKeys = selectedSourceKeys.filter(item => item !== key);
      setSelectedSourceKeys(nextKeys);
      if (nextKeys.length === 0) {
        setCompanyBContractId('');
        setCompanyBContractNo('');
      }
      return;
    }

    const sourceProductCode = source.contract.productCode.trim().toLowerCase();
    const sourceParentContractNo = String(source.contract.parentContractNo || '').trim().toLowerCase();
    const incompatibleSource = selectedSources.find(item =>
      item.contract.productCode.trim().toLowerCase() !== sourceProductCode ||
      String(item.contract.parentContractNo || '').trim().toLowerCase() !== sourceParentContractNo
    );
    if (incompatibleSource) {
      setError('Chỉ được gộp phiếu nhập cùng mã hàng và cùng hợp đồng Công ty A.');
      return;
    }

    if (selectedSourceKeys.includes(key)) return;
    setSelectedSourceKeys([...selectedSourceKeys, key]);
    setTotalExportedPieces('');
    if (selectedSourceKeys.length === 0) {
      const sourceCompanyContracts = getCompanyContractGroups(source.contract.productCode);
      const suggested = (source.companyBContractId !== undefined
        ? sourceCompanyContracts.find(item => String(item.contract.id) === String(source.companyBContractId))?.contract
        : undefined) ||
        (source.companyBContractNo
          ? sourceCompanyContracts.find(item =>
            item.contract.contractNo.trim().toLowerCase() === source.companyBContractNo?.trim().toLowerCase()
          )?.contract
          : undefined) ||
        sourceCompanyContracts[0]?.contract;
      setCompanyBContractId(suggested ? String(suggested.id) : '');
      setCompanyBContractNo(suggested?.contractNo || source.contract.parentContractNo || '');
      setGoodBundles('');
      setGoodSizeQuantities(Object.fromEntries(getSizeNames(source.contract).map(size => [size, ''])));
      setDefectiveBundles('');
      setDefectiveSizeQuantities(Object.fromEntries(getSizeNames(source.contract).map(size => [size, ''])));
    }
  };

  const startEdit = (slipId: number | string) => {
    if (pendingBatchLines.length > 0) {
      setActionError('Hãy lưu hoặc xóa các mã trong phiếu nháp trước khi sửa phiếu đã lưu.');
      return;
    }
    const slip = knittingExportSlips.find(item => String(item.id) === String(slipId));
    if (!slip) {
      setActionError('Không tìm thấy phiếu xuất hàng đan cần sửa. Vui lòng tải lại lịch sử và thử lại.');
      return;
    }
    const sourceReferences = Array.isArray(slip.sourceAllocations) && slip.sourceAllocations.length > 0
      ? slip.sourceAllocations
      : [{
        sourceContractId: slip.sourceContractId,
        sourceContractNo: slip.sourceContractNo,
        sourceReceiptId: slip.sourceReceiptId,
        quantityPieces: Number(slip.totalExportedPieces) || 0
      }];
    const sources = sourceReferences.map(reference => receiptSources.find(item =>
      String(item.contract.id) === String(reference.sourceContractId) &&
      String(item.receipt.id) === String(reference.sourceReceiptId)
    ));
    if (sources.some(source => !source) || sources.length === 0) {
      setActionError(`Không thể sửa ${slip.slipNo}: không tìm thấy đầy đủ các phiếu nhận hàng nguồn.`);
      return;
    }
    const validSources = sources.filter((source): source is ReceiptSource => Boolean(source));
    const source = validSources[0];
    const editSizeNames = getSizeNames(source.contract);
    const savedGoodSizes = normalizeSizeCounts(slip.goodSizeQuantities, editSizeNames);
    const savedDefectiveSizes = normalizeSizeCounts(slip.defectiveSizeQuantities, editSizeNames);
    const legacyPhysicalQuantity = slip.totalExportedPieces ??
      ((Number(slip.goodBundles) || 0) + (Number(slip.defectiveBundles) || 0)) * (Number(slip.piecesPerSet) || 1) +
      (Number(slip.goodPieces) || 0) + (Number(slip.defectivePieces) || 0);
    const editQuantity = slip.totalExportedQuantity ?? (slip.is_graded === false
      ? source.contract.itemTypeOption === 'BO' ||
        (!source.contract.itemTypeOption && getPiecesPerSet(source.contract.productCode) > 1)
        ? legacyPhysicalQuantity / getPiecesPerSet(source.contract.productCode)
        : legacyPhysicalQuantity
      : (Number(slip.goodContractQuantity) || 0) + (Number(slip.defectiveContractQuantity) || 0));
    setSelectedSourceKeys(validSources.map(item => item.key));
    setDate(slip.date);
    setCompanyBContractNo(slip.companyBContractNo);
    setCompanyBContractId(slip.companyBContractId === undefined ? '' : String(slip.companyBContractId));
    setReceivingDriver(slip.receivingDriver || '');
    setIsGraded(slip.is_graded !== false);
    setTotalExportedPieces(String(editQuantity));
    setGoodBundles(String(slip.goodBundles));
    setGoodSizeQuantities(Object.fromEntries(
      editSizeNames.map(size => [
        size,
        String(slip.goodSizeQuantities ? savedGoodSizes[size] : slip.goodPieces / editSizeNames.length)
      ])
    ));
    setDefectiveBundles(String(slip.defectiveBundles));
    setDefectiveSizeQuantities(Object.fromEntries(
      editSizeNames.map(size => [
        size,
        String(slip.defectiveSizeQuantities ? savedDefectiveSizes[size] : slip.defectivePieces / editSizeNames.length)
      ])
    ));
    setNote(slip.note);
    setAttachments(slip.attachments || []);
    setShowQuantities(slip.is_graded !== false);
    setEditingId(slip.id);
    setError('');
    setActionError('');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const saveBatchLines = async (lines: KnittingExportSlip[]) => {
    if (lines.length === 0) {
      setError('Hãy thêm ít nhất một mã hàng vào phiếu xuất.');
      return;
    }
    if (!date) {
      setError('Vui lòng chọn ngày xuất.');
      return;
    }
    if (!hasPermission('manage_knitting_exports')) {
      setError('Bạn không có quyền tạo phiếu xuất hàng đan.');
      return;
    }
    const sharedSlipNo = `XHD-${date.replaceAll('-', '')}-${crypto.randomUUID().slice(0, 8)}`;
    const sharedFields = {
      slipNo: sharedSlipNo,
      date,
      receivingDriver: receivingDriver.trim(),
      note: note.trim(),
      attachments
    };
    const savedLines = lines.map(line => ({ ...line, ...sharedFields }));
    try {
      await addKnittingExportSlips(savedLines);
    } catch (saveError) {
      console.error('Không thể lưu phiếu xuất hàng đan:', saveError);
      setError(saveError instanceof Error
        ? `Không thể đồng bộ phiếu xuất lên Supabase: ${saveError.message}`
        : 'Không thể đồng bộ phiếu xuất lên Supabase. Phiếu nháp vẫn được giữ để thử lại.');
      return;
    }
    void logDailyAction({
      actionType: 'CREATE_EXPORT',
      title: `Tạo phiếu xuất ${sharedSlipNo}`,
      description: savedLines.map(line =>
        `${line.productName} (${line.productCode}): đạt ${line.goodContractQuantity}, loại ${line.defectiveContractQuantity}`
      ).join('; ') + (note.trim() ? `. Ghi chú: ${note.trim()}` : ''),
      referenceId: savedLines[0].id
    }).catch(error => console.error('Đã lưu phiếu xuất nhưng không thể ghi nhật ký:', error));
    resetForm();
  };

  const handleSubmit = async (
    event: { preventDefault: () => void },
    mode: 'queue' | 'save' = 'save'
  ) => {
    event.preventDefault();
    setError('');
    setSuccessMessage('');
    if (editingId === null && mode === 'save' && selectedSources.length === 0) {
      await saveBatchLines(pendingBatchLines);
      return;
    }
    if (editingId !== null && mode === 'queue') {
      setError('Không thể thêm phiếu đang sửa vào phiếu mới. Hãy lưu hoặc hủy sửa trước.');
      return;
    }
    if (selectedSources.length === 0 || !selectedContract) {
      setError('Vui lòng chọn ít nhất một phiếu nhận hàng đan làm nguồn xuất.');
      return;
    }
    const activeSizeValues = hasPieceInput
      ? [...Object.values(goodSizeQuantities), ...Object.values(defectiveSizeQuantities)]
      : [];
    const values = [
      ...(hasBundleInput ? [goodBundles, defectiveBundles] : []),
      ...activeSizeValues
    ].map(value => value.trim() ? Number(value) : 0);
    if (isGraded && values.some(value => !Number.isFinite(value) || value < 0)) {
      setError('Số lượng Đạt/Loại phải là số hợp lệ, không được âm.');
      return;
    }
    const ungradedQuantity = totalExportedPieces.trim() ? parseQuantityInput(totalExportedPieces) : 0;
    if (!isGraded && (!Number.isFinite(ungradedQuantity) || ungradedQuantity <= 0)) {
      setError(`Vui lòng nhập tổng số ${isBundleOnlyFlow ? 'bộ' : 'cái'} thực tế đã giao khi chưa có kết quả kiểm định.`);
      return;
    }
    const goodBundleCount = hasBundleInput ? Number(goodBundles) || 0 : 0;
    const defectiveBundleCount = hasBundleInput ? Number(defectiveBundles) || 0 : 0;
    const goodSizeCounts = Object.fromEntries(sizeNames.map(size => [
      size,
      hasPieceInput ? Number(goodSizeQuantities[size]) || 0 : 0
    ]));
    const defectiveSizeCounts = Object.fromEntries(sizeNames.map(size => [
      size,
      hasPieceInput ? Number(defectiveSizeQuantities[size]) || 0 : 0
    ]));
    const goodPieceCount = Object.values(goodSizeCounts).reduce((sum, count) => sum + count, 0);
    const defectivePieceCount = Object.values(defectiveSizeCounts).reduce((sum, count) => sum + count, 0);
    const goodContractQuantity = isGraded
      ? getContractQuantityFromInput(goodBundleCount, goodSizeCounts, sizeNames, isSetProduct, goodPreviousSizeTotals)
      : 0;
    const defectiveContractQuantity = isGraded
      ? getContractQuantityFromInput(defectiveBundleCount, defectiveSizeCounts, sizeNames, isSetProduct, defectivePreviousSizeTotals)
      : 0;
    if (isGraded && goodBundleCount + defectiveBundleCount + goodPieceCount + defectivePieceCount <= 0) {
      setError('Nhập số lượng Hàng Đạt hoặc Hàng Loại lớn hơn 0.');
      return;
    }
    const setSizeCount = isSetProduct ? piecesPerSet : 1;
    const availablePieces = selectedSources.reduce(
      (sum, source) => sum + getSourcePhysicalQuantity(source),
      0
    );
    const alreadyExportedPieces = selectedSources.reduce(
      (sum, source) => sum + getExportedPhysicalPieces(source, knittingExportSlipsWithPending, setSizeCount, editingId ?? undefined),
      0
    );
    const gradedPhysicalPieces = (goodBundleCount + defectiveBundleCount) * setSizeCount + goodPieceCount + defectivePieceCount;
    const currentPhysicalPieces = isGraded
      ? gradedPhysicalPieces
      : ungradedQuantity * (isBundleOnlyFlow ? piecesPerSet : 1);
    const remainingPieces = Math.max(0, availablePieces - alreadyExportedPieces);
    if (currentPhysicalPieces > remainingPieces + Number.EPSILON) {
      setError(isSetProduct
        ? 'Số lượng xuất vượt tồn khả dụng của các phiếu nhận nguồn đã chọn.'
        : `Số lượng thực xuất (${formatNumber(currentPhysicalPieces)} cái) vượt tổng tồn khả dụng của các phiếu nhận nguồn (${formatNumber(remainingPieces)} cái).`);
      return;
    }
    let remainingToAllocate = currentPhysicalPieces;
    const sourceAllocations: NonNullable<KnittingExportSlip['sourceAllocations']> = [];
    selectedSources.forEach(source => {
      const sourceAvailablePieces = getSourcePhysicalQuantity(source);
      const sourceExportedPieces = getExportedPhysicalPieces(
        source,
        knittingExportSlipsWithPending,
        setSizeCount,
        editingId ?? undefined
      );
      const quantityPieces = Math.min(remainingToAllocate, Math.max(0, sourceAvailablePieces - sourceExportedPieces));
      if (quantityPieces > 0) {
        sourceAllocations.push({
          sourceContractId: source.contract.id,
          sourceContractNo: source.contract.contractNo,
          sourceReceiptId: String(source.receipt.id),
          quantityPieces
        });
        remainingToAllocate -= quantityPieces;
      }
    });
    if (remainingToAllocate > Number.EPSILON) {
      setError('Không thể phân bổ toàn bộ số lượng xuất vào các phiếu nhận nguồn đã chọn.');
      return;
    }

    const newSlipId = `XHD-${crypto.randomUUID()}`;
    const slip: KnittingExportSlip = {
      id: editingId ?? newSlipId,
      slipNo: editingId
        ? knittingExportSlips.find(item => String(item.id) === String(editingId))?.slipNo || newSlipId
        : '',
      date,
      sourceContractId: selectedContract.id,
      sourceContractNo: selectedContract.contractNo,
        sourceReceiptId: String(selectedSource?.receipt.id || ''),
        sourceAllocations,
      parentContractNo: selectedContract.parentContractNo || '',
      parentCompanyName: String(parentContract?.companyName || parentContract?.company || ''),
      companyBContractId: companyBContractId || undefined,
      companyBContractNo: companyBContractNo.trim(),
      receivingDriver: receivingDriver.trim(),
      productCode: selectedContract.productCode,
      productName: getProductName(selectedContract),
      unit: isSetProduct ? 'Bộ' : 'Cái',
      itemTypeOption: selectedItemTypeOption,
      goodBundles: isGraded && isSetProduct ? goodBundleCount : 0,
      goodPieces: isGraded ? goodPieceCount : 0,
      goodSizeQuantities: isGraded ? goodSizeCounts : Object.fromEntries(sizeNames.map(size => [size, 0])),
      defectiveBundles: isGraded && isSetProduct ? defectiveBundleCount : 0,
      defectivePieces: isGraded ? defectivePieceCount : 0,
      defectiveSizeQuantities: isGraded ? defectiveSizeCounts : Object.fromEntries(sizeNames.map(size => [size, 0])),
      piecesPerSet,
      goodContractQuantity,
      defectiveContractQuantity,
      is_graded: isGraded,
      totalExportedPieces: currentPhysicalPieces,
      totalExportedQuantity: isGraded
        ? goodContractQuantity + defectiveContractQuantity
        : ungradedQuantity,
      totalExportedUnit: isGraded
        ? isSetProduct ? 'Bộ' : 'Cái'
        : isBundleOnlyFlow ? 'Bộ' : 'Cái',
      note: note.trim(),
      attachments
    };

    if (editingId !== null) {
      await updateKnittingExportSlip(slip);
      resetForm();
    } else if (mode === 'queue') {
      setPendingBatchLines(current => [...current, slip]);
      setSelectedSourceKeys([]);
      setCompanyBContractId('');
      setCompanyBContractNo('');
      setIsGraded(false);
      setTotalExportedPieces('');
      setGoodBundles('');
      setGoodSizeQuantities({});
      setDefectiveBundles('');
      setDefectiveSizeQuantities({});
      setShowQuantities(false);
      setSourceCodeSearch('');
      setSuccessMessage(`Đã thêm ${slip.productCode} vào phiếu nháp. Bạn có thể chọn mã tiếp theo.`);
      requestAnimationFrame(() => {
        sourceSearchRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        sourceSearchRef.current?.focus({ preventScroll: true });
      });
    } else {
      await saveBatchLines([...pendingBatchLines, slip]);
    }
  };

  const handleAttachmentChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const selectedFiles = Array.from(event.target.files || []);
    event.target.value = '';
    if (selectedFiles.length === 0) return;
    const unsupported = selectedFiles.find(file =>
      !file.type.startsWith('image/') && file.type !== 'application/pdf'
    );
    if (unsupported) {
      setError(`Định dạng ${unsupported.name} chưa được hỗ trợ. Chỉ nhận ảnh hoặc PDF.`);
      return;
    }
    const oversized = selectedFiles.find(file => file.size > 2 * 1024 * 1024);
    if (oversized) {
      setError(`Tệp ${oversized.name} vượt quá 2 MB. Vui lòng chọn tệp nhỏ hơn để lưu cùng phiếu.`);
      return;
    }

    try {
      const newAttachments = await readAttachments(selectedFiles);
      setAttachments(current => [...current, ...newAttachments]);
      setError('');
    } catch (attachmentError) {
      console.error('Không thể đọc chứng từ đính kèm:', attachmentError);
      setError(attachmentError instanceof Error ? attachmentError.message : 'Không thể đọc chứng từ đính kèm.');
    }
  };

  const handleSlipAttachmentChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const selectedFiles = Array.from(event.target.files || []);
    event.target.value = '';
    if (!attachmentSlip || selectedFiles.length === 0) return;
    const unsupported = selectedFiles.find(file =>
      !file.type.startsWith('image/') && file.type !== 'application/pdf'
    );
    if (unsupported) {
      setActionError(`Định dạng ${unsupported.name} chưa được hỗ trợ. Chỉ nhận ảnh hoặc PDF.`);
      return;
    }
    const oversized = selectedFiles.find(file => file.size > 2 * 1024 * 1024);
    if (oversized) {
      setActionError(`Tệp ${oversized.name} vượt quá 2 MB. Vui lòng chọn tệp nhỏ hơn.`);
      return;
    }
    try {
      const newAttachments = await readAttachments(selectedFiles);
      const updatedSlip = { ...attachmentSlip, attachments: [...(attachmentSlip.attachments || []), ...newAttachments] };
      updateKnittingExportSlip(updatedSlip);
      setAttachmentSlip(updatedSlip);
      setActionError('');
    } catch (attachmentError) {
      console.error('Không thể đọc chứng từ đính kèm:', attachmentError);
      setActionError(attachmentError instanceof Error ? attachmentError.message : 'Không thể đọc chứng từ đính kèm.');
    }
  };

  const removeSlipAttachment = (attachmentId: string) => {
    if (!attachmentSlip) return;
    const updatedSlip = {
      ...attachmentSlip,
      attachments: (attachmentSlip.attachments || []).filter(attachment => attachment.id !== attachmentId)
    };
    updateKnittingExportSlip(updatedSlip);
    setAttachmentSlip(updatedSlip);
  };

  const handleDelete = (slip: KnittingExportSlip) => {
    if (!window.confirm(`Xóa phiếu ${slip.slipNo}?`)) return;
    deleteKnittingExportSlip(slip.id);
    if (String(editingId) === String(slip.id)) resetForm();
    setActionError('');
  };

  const handleSendToZalo = async (slip: KnittingExportSlip) => {
    setActionError('');
    const phone = String(
      contracts.find(contract =>
        slip.companyBContractId !== undefined
          ? String(contract.id) === String(slip.companyBContractId)
          : contract.contractType !== 'SUB' && contract.contractNo === slip.companyBContractNo
      )?.zalo || ''
    ).replace(/\D/g, '');
    const zaloWindow = window.open(phone ? `https://zalo.me/${phone}` : 'https://chat.zalo.me/', '_blank', 'noopener,noreferrer');
    try {
      setPrintSlip(slip);
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      if (!printAreaRef.current) throw new Error('Không tìm thấy nội dung phiếu để xuất ảnh.');
      const { default: html2canvas } = await import('html2canvas');
      const canvas = await html2canvas(printAreaRef.current, {
        scale: Math.max(2, window.devicePixelRatio || 1),
        backgroundColor: '#ffffff',
        logging: false
      });
      const imageBlob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Trình duyệt không tạo được ảnh PNG.')), 'image/png');
      });
      if (navigator.clipboard?.write && typeof ClipboardItem !== 'undefined') {
        try {
          await navigator.clipboard.write([new ClipboardItem({ 'image/png': imageBlob })]);
          window.alert('Đã mở Zalo và sao chép ảnh phiếu. Dán ảnh vào cuộc trò chuyện để gửi.');
          return;
        } catch (clipboardError) {
          console.error('Không thể sao chép ảnh phiếu vào clipboard:', clipboardError);
        }
      }
      const imageUrl = URL.createObjectURL(imageBlob);
      const link = document.createElement('a');
      link.href = imageUrl;
      link.download = `${slip.slipNo.replace(/[^\w-]+/g, '_')}.png`;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(imageUrl), 1000);
      window.alert('Đã mở Zalo và tải ảnh phiếu xuống. Hãy đính kèm ảnh vừa tải để gửi.');
    } catch (shareError) {
      console.error('Không thể tạo ảnh phiếu xuất hàng đan:', shareError);
      setActionError(shareError instanceof Error ? shareError.message : 'Không thể tạo ảnh phiếu.');
      if (!zaloWindow) setActionError(previous => `${previous} Trình duyệt cũng đã chặn cửa sổ Zalo.`);
    }
  };

  const allSlips = knittingExportSlips.slice().sort((first, second) => second.date.localeCompare(first.date));
  const filteredSlips = allSlips.filter(slip =>
    normalizeFilterText(slip.productCode).includes(normalizeFilterText(filterProductCode)) &&
    matchesDateRange(slip.date, filterFromDate, filterToDate)
  );
  const driverSuggestions = Array.from(new Set(
    knittingExportSlips.map(slip => String(slip.receivingDriver || '').trim()).filter(Boolean)
  )).sort((first, second) => first.localeCompare(second, 'vi'));
  const activeEditingSlip = knittingExportSlips.find(item => String(item.id) === String(editingId));
  const issuedQuantity = selectedSources.reduce(
    (sum, source) => sum + getSourceQuantityInContractUnits(source),
    0
  );
  const currentGoodSizeCounts = Object.fromEntries(
    sizeNames.map(size => [size, hasPieceInput ? Number(goodSizeQuantities[size]) || 0 : 0])
  );
  const currentDefectiveSizeCounts = Object.fromEntries(
    sizeNames.map(size => [size, hasPieceInput ? Number(defectiveSizeQuantities[size]) || 0 : 0])
  );
  const currentGoodBundleCount = hasBundleInput ? Number(goodBundles) || 0 : 0;
  const currentDefectiveBundleCount = hasBundleInput ? Number(defectiveBundles) || 0 : 0;
  const currentGoodQuantity = isSetProduct
    ? getContractQuantityFromInput(currentGoodBundleCount, currentGoodSizeCounts, sizeNames, true, goodPreviousSizeTotals)
    : getContractQuantityFromInput(0, currentGoodSizeCounts, sizeNames, false);
  const totalGoodForParent = selectedContract
    ? acceptedByParent(selectedContract.parentContractNo || '', selectedContract.productCode, editingId ?? undefined) +
      currentGoodQuantity
    : 0;
  const progressQuantity = parentContract ? Number(parentContract.quantity) || 0 : 0;
  const progressPercent = progressQuantity > 0 ? Math.min(100, totalGoodForParent / progressQuantity * 100) : 0;
  const sourceAvailablePieces = selectedSources.reduce(
    (sum, source) => sum + getSourcePhysicalQuantity(source),
    0
  );
  const sourceExportedPieces = selectedSources.reduce(
    (sum, source) => sum + getExportedPhysicalPieces(source, knittingExportSlipsWithPending, isSetProduct ? piecesPerSet : 1, editingId ?? undefined),
    0
  );
  const draftPhysicalPieces = isGraded
    ? (currentGoodBundleCount + currentDefectiveBundleCount) * (isSetProduct ? piecesPerSet : 1) +
      Object.values(currentGoodSizeCounts).reduce((sum, value) => sum + value, 0) +
      Object.values(currentDefectiveSizeCounts).reduce((sum, value) => sum + value, 0)
    : parseQuantityInput(totalExportedPieces) * (isBundleOnlyFlow ? piecesPerSet : 1);
  const sourceRemainingPieces = Math.max(0, sourceAvailablePieces - sourceExportedPieces);
  const sourceOverage = selectedSources.length > 0 &&
    draftPhysicalPieces > sourceRemainingPieces + Number.EPSILON;
  const sizeReconciliationRows = sizeNames.map(size => ({
    size,
    goodCarry: goodCarryForward[size] || 0,
    goodTotal: (goodCarryForward[size] || 0) + (Number(goodSizeQuantities[size]) || 0),
    defectiveCarry: defectiveCarryForward[size] || 0,
    defectiveTotal: (defectiveCarryForward[size] || 0) + (Number(defectiveSizeQuantities[size]) || 0)
  }));
  const goodTargetSizeCount = sizeReconciliationRows.length
    ? Math.floor(Math.min(...sizeReconciliationRows.map(row => row.goodTotal))) + 1
    : 0;
  const defectiveTargetSizeCount = sizeReconciliationRows.length
    ? Math.floor(Math.min(...sizeReconciliationRows.map(row => row.defectiveTotal))) + 1
    : 0;
  const displayedStockAfterCurrent = Math.max(
    0,
    sourceAvailablePieces - sourceExportedPieces - draftPhysicalPieces
  );
  const getSizeBreakdown = (
    quantities: Record<string, number> | undefined,
    total: number,
    sizeNames: string[]
  ) => {
    const entries = Object.entries(quantities || {}).filter(([, quantity]) => Number(quantity) > 0);
    if (entries.length === 0) return total > 0 ? `${formatNumber(total)} cái` : '';
    const indexBase = entries.some(([key]) => key === '0') ? 0 : 1;
    return entries.map(([size, quantity]) => {
      const sizeName = getSizeNameFromKey(size, sizeNames, indexBase);
      const sizeLabel = getSizeDisplayLabel(sizeName, sizeNames);
      return `${formatNumber(Number(quantity))} cái${sizeLabel ? ` (${sizeLabel})` : ''}`;
    }).join(', ');
  };
  const getQuantitySummary = (
    bundles: number,
    quantities: Record<string, number> | undefined,
    sizeNames: string[],
    previousCounts: Record<string, number> = Object.fromEntries(sizeNames.map(size => [size, 0])),
    isSetProduct = false
  ) => {
    const normalizedQuantities = normalizeSizeCounts(quantities, sizeNames);
    const { looseCounts, newlyCompletedSets } = getLooseSizeCounts(normalizedQuantities, previousCounts, sizeNames);
    const totalBundles = bundles + newlyCompletedSets;
    if (isSetProduct) {
      const looseSizeSummary = sizeNames
        .map((size, index) => {
          const count = Number(looseCounts[size]) || 0;
          return count > 0 ? `${formatNumber(count)}c${index + 1}` : '';
        })
        .filter(Boolean)
        .join(', ');
      if (totalBundles > 0 && looseSizeSummary) {
        return `${formatNumber(totalBundles)} bộ+${looseSizeSummary}`;
      }
      return looseSizeSummary
        ? looseSizeSummary
        : `${formatNumber(totalBundles)} bộ`;
    }
    const loosePieceCount = Object.values(looseCounts).reduce((sum, count) => sum + count, 0);
    const summaryParts = [
      ...(totalBundles > 0 ? [`${formatNumber(totalBundles)} Bộ`] : []),
      getSizeBreakdown(looseCounts, loosePieceCount, sizeNames)
    ].filter(Boolean);
    return summaryParts.join(' + ') || '0 cái';
  };
  const getSlipPreviousSizeCounts = (slip: KnittingExportSlip, kind: 'good' | 'defective') => {
    const slipIndex = knittingExportSlips.findIndex(item => String(item.id) === String(slip.id));
    const earlierSlips = knittingExportSlips.filter((item, index) =>
      String(item.sourceContractId) === String(slip.sourceContractId) &&
      (item.date < slip.date || (item.date === slip.date && index > slipIndex))
    );
    return getPreviousSizeCounts(
      earlierSlips,
      slip.sourceContractId,
      getSlipSizeNames(slip),
      kind
    );
  };
  const getSlipSizeNames = (slip: KnittingExportSlip) => {
    const sourceContract = contracts.find(contract => String(contract.id) === String(slip.sourceContractId));
    if (sourceContract) return getSizeNames(sourceContract);
    const savedSizeCount = Object.keys(slip.goodSizeQuantities || slip.defectiveSizeQuantities || {})
      .filter(size => size !== 'Bộ').length;
    const piecesPerSet = Number(slip.piecesPerSet) || savedSizeCount;
    return piecesPerSet > 1
      ? Array.from({ length: piecesPerSet }, (_, index) => getSizeLabel(index))
      : ['Cái'];
  };
  const getSlipLoosePieces = (slip: KnittingExportSlip, kind: 'good' | 'defective') => {
    if (slip.is_graded === false || slip.unit !== 'Bộ') return 0;
    const savedCounts = kind === 'good' ? slip.goodSizeQuantities : slip.defectiveSizeQuantities;
    if (!savedCounts) {
      return Number(kind === 'good' ? slip.goodPieces : slip.defectivePieces) || 0;
    }
    const sizeNames = getSlipSizeNames(slip);
    const previousCounts = getSlipPreviousSizeCounts(slip, kind);
    const normalizedCounts = normalizeSizeCounts(savedCounts, sizeNames);
    return Object.values(getLooseSizeCounts(normalizedCounts, previousCounts, sizeNames).looseCounts)
      .reduce((sum, quantity) => sum + quantity, 0);
  };
  const getSlipDisplayDetails = (slip: KnittingExportSlip) => ({
    ...getSlipDisplayedQuantity(slip),
    loosePieces: getSlipLoosePieces(slip, 'good') + getSlipLoosePieces(slip, 'defective')
  });
  const formatSlipDisplayedQuantity = (slip: KnittingExportSlip) => {
    const { quantity, unit, loosePieces } = getSlipDisplayDetails(slip);
    const displayUnit = unit === 'Bộ' ? 'bộ' : unit;
    const parts = quantity > 0 ? [`${formatNumber(quantity)} ${displayUnit}`] : [];
    if (loosePieces > 0) parts.push(`${formatNumber(loosePieces)} cái lẻ`);
    return parts.join(' + ') || `0 ${displayUnit}`;
  };
  const exportFilteredSlips = () => {
    const exportTable = document.createElement('table');
    const headers = [
      'Phiếu / Ngày',
      'Mã hàng',
      'HĐ Công ty B',
      'HĐ Công ty A',
      'Tài xế nhận hàng',
      'Tổng giao theo ĐVT',
      'Đạt',
      'Loại',
      'Trạng thái kiểm định',
      'Ghi chú',
      'Chứng từ / Hình ảnh'
    ];
    const headerRow = exportTable.createTHead().insertRow();
    headers.forEach(header => {
      headerRow.insertCell().textContent = header;
    });

    const body = exportTable.createTBody();
    const totalQuantities = new Map<string, number>();
    const totalGood = new Map<string, number>();
    const totalDefective = new Map<string, number>();
    filteredSlips.forEach(slip => {
      const goodSummary = slip.is_graded === false
        ? '—'
        : getQuantitySummary(
          slip.goodBundles,
          slip.goodSizeQuantities,
          getSlipSizeNames(slip),
          getSlipPreviousSizeCounts(slip, 'good'),
          slip.unit === 'Bộ'
        );
      const defectiveSummary = slip.is_graded === false
        ? '—'
        : getQuantitySummary(
          slip.defectiveBundles,
          slip.defectiveSizeQuantities,
          getSlipSizeNames(slip),
          getSlipPreviousSizeCounts(slip, 'defective'),
          slip.unit === 'Bộ'
        );
      const displayedQuantity = getSlipDisplayDetails(slip);
      totalQuantities.set(displayedQuantity.unit, (totalQuantities.get(displayedQuantity.unit) || 0) + displayedQuantity.quantity);
      if (displayedQuantity.loosePieces > 0) {
        totalQuantities.set('Cái lẻ', (totalQuantities.get('Cái lẻ') || 0) + displayedQuantity.loosePieces);
      }
      if (slip.is_graded !== false) {
        totalGood.set(slip.unit, (totalGood.get(slip.unit) || 0) + (Number(slip.goodContractQuantity) || 0));
        totalDefective.set(slip.unit, (totalDefective.get(slip.unit) || 0) + (Number(slip.defectiveContractQuantity) || 0));
        const goodLoosePieces = getSlipLoosePieces(slip, 'good');
        const defectiveLoosePieces = getSlipLoosePieces(slip, 'defective');
        if (goodLoosePieces > 0) totalGood.set('Cái lẻ', (totalGood.get('Cái lẻ') || 0) + goodLoosePieces);
        if (defectiveLoosePieces > 0) totalDefective.set('Cái lẻ', (totalDefective.get('Cái lẻ') || 0) + defectiveLoosePieces);
      }

      const cells = [
        `${slip.slipNo}\n${formatDate(slip.date)}`,
        `${slip.productCode}\n${slip.productName || ''}`,
        slip.companyBContractNo || '—',
        `${slip.parentContractNo || '—'}${slip.parentCompanyName ? `\n${slip.parentCompanyName}` : ''}`,
        slip.receivingDriver || '—',
        formatSlipDisplayedQuantity(slip),
        goodSummary,
        defectiveSummary,
        slip.is_graded === false ? 'Chưa có kết quả' : 'Đã phân loại',
        slip.note || '—',
        (slip.attachments || []).map(attachment => attachment.name).join('\n') || '—'
      ];
      const row = body.insertRow();
      cells.forEach(value => {
        row.insertCell().textContent = value;
      });
    });

    const totalRow = exportTable.createTFoot().insertRow();
    const totals = Array.from({ length: headers.length }, () => '');
    totals[0] = 'Tổng cộng';
    const formatUnitTotals = (totalsByUnit: Map<string, number>) => {
      const parts: string[] = [];
      const bundleTotal = totalsByUnit.get('Bộ') || 0;
      const looseTotal = totalsByUnit.get('Cái lẻ') || 0;
      if (bundleTotal > 0) parts.push(`${formatNumber(bundleTotal)} bộ`);
      if (looseTotal > 0) parts.push(`${formatNumber(looseTotal)} cái lẻ`);
      totalsByUnit.forEach((quantity, unit) => {
        if (unit !== 'Bộ' && unit !== 'Cái lẻ' && quantity > 0) {
          parts.push(`${formatNumber(quantity)} ${unit}`);
        }
      });
      return parts.join(' + ') || '0';
    };
    totals[5] = formatUnitTotals(totalQuantities);
    totals[6] = formatUnitTotals(totalGood);
    totals[7] = formatUnitTotals(totalDefective);
    totals.forEach(value => {
      totalRow.insertCell().textContent = value;
    });

    void exportTableToExcel({
      fileNamePrefix: 'Lich_Su_Phieu_Xuat_Hang_Dan',
      sheetName: 'Phieu_Xuat_Hang_Dan',
      table: exportTable,
      filters: {
        MaHang: filterProductCode,
        TuNgay: filterFromDate,
        DenNgay: filterToDate
      }
    });
  };
  const tableHeaderStyle = {
    padding: '9px 10px',
    backgroundColor: '#f1f5f9',
    color: '#475569',
    textAlign: 'left' as const,
    fontSize: '12px',
    whiteSpace: 'nowrap' as const
  };

  return (
    <section style={{ display: 'grid', gap: '18px' }}>
      <header>
        <h2 style={{ margin: '0 0 5px', color: '#0f172a', fontSize: '21px' }}>📤 Xuất Hàng Đan</h2>
        <p style={{ margin: 0, color: '#64748b', fontSize: '13px' }}>
          Bàn giao thành phẩm cho Công ty B từ phiếu nhận hàng đan hoặc phiếu nhận sửa khoán; chỉ Hàng Đạt được tính vào tiến độ hợp đồng.
        </p>
      </header>

      <form {...formDraftProps} onSubmit={handleSubmit} style={{ display: 'grid', gap: '14px', padding: '16px', border: '1px solid #bfdbfe', borderRadius: '10px', backgroundColor: '#eff6ff' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
          <h3 style={{ margin: 0, color: '#1e40af', fontSize: '15px' }}>{editingId ? '✏️ Sửa Phiếu Xuất Hàng Đan' : '➕ Tạo Phiếu Mới'}</h3>
          <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
            <button type="button" onClick={resetForm} style={{ padding: '7px 10px', border: 0, borderRadius: '6px', cursor: 'pointer' }}>
              {editingId !== null ? 'Hủy sửa' : 'Làm mới biểu mẫu'}
            </button>
          </div>
        </div>
        <ExcelImportPanel
          fields={[
            { key: 'sourceContractNo', label: 'Số HĐ Tổ Đan', aliases: ['HĐ Tổ Đan', 'Hợp đồng tổ đan', 'Số hợp đồng'], required: true },
            { key: 'productCode', label: 'Mã hàng', aliases: ['Mã sản phẩm', 'Product code'], required: true },
            { key: 'date', label: 'Ngày xuất', aliases: ['Ngày', 'Ngày giao'], type: 'date', required: true },
            { key: 'quantity', label: 'Số lượng giao thực tế', aliases: ['SL', 'Số lượng', 'Số cái', 'Số bộ'], type: 'number', required: true, min: 0.000001 },
            { key: 'companyBContractNo', label: 'Số HĐ Công ty B', aliases: ['HĐ Công ty B', 'Số HĐ B'] },
            { key: 'receivingDriver', label: 'Tài xế nhận hàng', aliases: ['Tài xế', 'Người nhận', 'Biển số xe'] },
            { key: 'note', label: 'Ghi chú', aliases: ['Diễn giải'] }
          ]}
          onApply={values => {
            const source = receiptSources.find(item =>
              item.contract.contractNo.trim().toLowerCase() === values.sourceContractNo.trim().toLowerCase() &&
              item.contract.productCode.trim().toLowerCase() === values.productCode.trim().toLowerCase() &&
              (item.selectable || selectedSourceKeys.includes(item.key))
            );
            if (!source) {
              window.alert('Không tìm thấy phiếu nhận hàng nguồn còn khả dụng khớp với HĐ Tổ Đan và Mã hàng.');
              return;
            }
            const hasIncompatibleSelection = selectedSources.some(item =>
              item.contract.productCode.trim().toLowerCase() !== source.contract.productCode.trim().toLowerCase() ||
              String(item.contract.parentContractNo || '').trim().toLowerCase() !== String(source.contract.parentContractNo || '').trim().toLowerCase()
            );
            if (hasIncompatibleSelection) {
              window.alert('Các phiếu nguồn đang chọn khác Mã hàng hoặc HĐ Công ty A. Hãy làm mới biểu mẫu trước khi nạp dòng này.');
              return;
            }

            const companyContracts = getCompanyContractGroups(source.contract.productCode);
            const selectedCompanyContract = values.companyBContractNo
              ? companyContracts.find(item =>
                item.contract.contractNo.trim().toLowerCase() === values.companyBContractNo.trim().toLowerCase()
              )?.contract
              : companyContracts.find(item => String(item.contract.id) === String(source.companyBContractId))?.contract ||
                companyContracts[0]?.contract;
            if (values.companyBContractNo && !selectedCompanyContract) {
              window.alert('Không tìm thấy HĐ Công ty B trong danh sách hợp đồng cùng Mã hàng của phiếu nguồn.');
              return;
            }

            setSelectedSourceKeys(Array.from(new Set([...selectedSourceKeys, source.key])));
            setCompanyBContractId(selectedCompanyContract ? String(selectedCompanyContract.id) : '');
            setCompanyBContractNo(selectedCompanyContract?.contractNo || source.contract.parentContractNo || '');
            setDate(values.date);
            setReceivingDriver(values.receivingDriver);
            setTotalExportedPieces(String(parseQuantityInput(values.quantity)));
            setNote(values.note);
            setIsGraded(false);
            setShowQuantities(false);
            setGoodBundles('');
            setGoodSizeQuantities({});
            setDefectiveBundles('');
            setDefectiveSizeQuantities({});
          }}
        />
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 220px), 1fr))', gap: '12px' }}>
          <label style={{ display: 'grid', gap: '5px', fontSize: '12px', fontWeight: 700 }}>
            Nguồn hàng · có thể chọn nhiều phiếu nhận hàng đan hoặc nhận sửa khoán
            <input
              ref={sourceSearchRef}
              type="search"
              value={sourceCodeSearch}
              onChange={event => setSourceCodeSearch(event.target.value)}
              placeholder="Tìm mã SD..."
              aria-label="Tìm mã hàng nguồn xuất"
              style={inputStyle}
            />
            <div role="group" aria-label="Chọn nguồn xuất hàng cho Công ty" style={{ display: 'grid', gap: '6px', maxHeight: '220px', overflowY: 'auto', padding: '9px', border: '1px solid #cbd5e1', borderRadius: '6px', backgroundColor: '#fff' }}>
              {visibleReceiptSources.map(source => (
                <label key={source.key} style={{ display: 'flex', alignItems: 'flex-start', gap: '8px', padding: '5px', borderRadius: '5px', backgroundColor: selectedSourceKeys.includes(source.key) ? '#eff6ff' : '#fff', fontWeight: 500 }}>
                  <input
                    type="checkbox"
                    checked={selectedSourceKeys.includes(source.key)}
                    disabled={selectedSources.length > 0 && !selectedSourceKeys.includes(source.key) && (
                      source.contract.productCode.trim().toLowerCase() !== selectedContract?.productCode.trim().toLowerCase() ||
                      String(source.contract.parentContractNo || '').trim().toLowerCase() !== String(selectedContract?.parentContractNo || '').trim().toLowerCase()
                    )}
                    onChange={event => handleSourceToggle(source.key, event.target.checked)}
                  />
                  <span>
                    {source.sourceKind === 'repair' ? (
                      <>
                        <strong>[Nhận sửa khoán] {source.sourceSlipNo} · Mã {source.contract.productCode}</strong>
                        {' · '}{source.contract.productName}
                        <br />
                        <small>
                          {getPiecesPerSet(source.contract.productCode) === 1 &&
                            <>Còn tồn Đạt: {formatNumber(Math.max(0, source.remainingPieces ?? 0))} cái · </>}
                          HĐ Tổ Đan {source.contract.contractNo} · {formatDate(source.receipt.receivedDate)}
                        </small>
                      </>
                    ) : (
                      <>
                        <strong>{source.contract.productCode}</strong> · {source.contract.craftGroupLeader || 'Tổ Đan'} · {source.contract.contractNo}
                        <br />
                        <small>
                          Phiếu nhận {formatDate(source.receipt.receivedDate)} ·
                          {' '}{formatNumber(getReceiptQuantityInContractUnits(source.contract, source.receipt))}
                          {' '}{getPiecesPerSet(source.contract.productCode) > 1 ? 'Bộ' : 'Cái'}
                          {getPiecesPerSet(source.contract.productCode) === 1 &&
                            (source.remainingPieces ?? 0) < getSourcePhysicalQuantity(source) &&
                            ` · còn ${formatNumber(Math.max(0, source.remainingPieces ?? 0))} cái`}
                        </small>
                      </>
                    )}
                  </span>
                </label>
              ))}
            </div>
            {visibleReceiptSources.length === 0 && (
              <small style={{ fontWeight: 400, color: '#64748b' }}>Không có nguồn khả dụng khớp mã hàng đang tìm.</small>
            )}
            <small style={{ fontWeight: 400, color: '#64748b' }}>Mỗi dòng chỉ chọn nguồn cùng mã hàng và cùng hợp đồng Công ty A.</small>
          </label>
          <label style={{ display: 'grid', gap: '5px', fontSize: '12px', fontWeight: 700 }}>
            Ngày xuất
            <input type="date" required value={date} onChange={event => setDate(event.target.value)} style={inputStyle} />
          </label>
          <label style={{ display: 'grid', gap: '5px', fontSize: '12px', fontWeight: 700 }}>
            Tài xế nhận hàng
            <input
              type="text"
              list="knitting-export-driver-suggestions"
              value={receivingDriver}
              onChange={event => setReceivingDriver(event.target.value)}
              placeholder="Tên tài xế hoặc biển số xe"
              style={inputStyle}
            />
            <datalist id="knitting-export-driver-suggestions">
              {driverSuggestions.map(driver => <option key={driver} value={driver} />)}
            </datalist>
          </label>
          <label style={{ display: 'grid', gap: '5px', fontSize: '12px', fontWeight: 700 }}>
            HĐ Công ty A
            <input
              type="text"
              readOnly
              value={parentContract?.contractNo || selectedContract?.parentContractNo || ''}
              placeholder="Tự động theo HĐ Tổ Đan đã chọn"
              style={{ ...inputStyle, backgroundColor: '#f8fafc', color: '#475569' }}
            />
          </label>
          <label style={{ display: 'grid', gap: '5px', fontSize: '12px', fontWeight: 700 }}>
            HĐ CTY · Công ty B cùng mã hàng
            <select
              value={companyBContractId}
              onChange={event => {
                const nextContract = companyBContracts.find(item => String(item.contract.id) === event.target.value)?.contract;
                setCompanyBContractId(event.target.value);
                if (nextContract) setCompanyBContractNo(nextContract.contractNo);
              }}
              style={inputStyle}
              disabled={!selectedContract || companyBContracts.length === 0}
            >
              <option value="">{companyBContracts.length ? '-- Chọn hợp đồng Công ty B --' : 'Chưa có hợp đồng cùng mã hàng'}</option>
              {companyBContracts.map(({ contract, remaining }) => (
                <option key={contract.id} value={String(contract.id)}>
                  {contract.contractNo} · {contract.companyName || contract.company || contract.partner || 'Đối tác'} · tổng còn {formatNumber(remaining)} {isSetProduct ? 'Bộ' : 'Cái'}
                </option>
              ))}
            </select>
            <small style={{ fontWeight: 400, color: '#64748b' }}>Danh sách cùng mã hàng được xếp theo số lượng còn thiếu ít nhất.</small>
          </label>
          <label style={{ display: 'grid', gap: '5px', fontSize: '12px', fontWeight: 700 }}>
            Số HĐ đối chiếu B - A
            <input required={selectedSources.length > 0} value={companyBContractNo} onChange={event => {
              const value = event.target.value;
              setCompanyBContractNo(value);
              const matching = companyBContracts.find(item => item.contract.contractNo === value);
              setCompanyBContractId(matching ? String(matching.contract.id) : '');
            }} placeholder="Tự điền theo hợp đồng đã chọn" style={inputStyle} />
          </label>
        </div>

        {selectedContract && (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: '10px', padding: '12px', borderRadius: '8px', backgroundColor: '#fff', border: '1px solid #dbeafe', fontSize: '12px' }}>
            <div><strong>Mã hàng:</strong> {selectedContract.productCode}<br /><strong>Tên hàng:</strong> {getProductName(selectedContract) || selectedContract.productName}</div>
            <div><strong>Số tổ/phiếu nguồn đã chọn:</strong> {formatNumber(selectedSources.length)}<br /><strong>Tổ Đan:</strong> {Array.from(new Set(selectedSources.map(source => source.contract.craftGroupLeader || 'Tổ Đan'))).join(', ') || '—'}</div>
            <div><strong>HĐ Công ty A:</strong> {parentContract?.contractNo || selectedContract.parentContractNo || '—'}<br /><strong>Công ty:</strong> {parentContract?.companyName || parentContract?.company || '—'}</div>
            <div><strong>Số lượng đã nhận:</strong> {formatNumber(issuedQuantity)} {isSetProduct ? 'Bộ' : 'Cái'}<br /><strong>Tồn khả dụng:</strong> {formatNumber(sourceRemainingPieces / (isBundleOnlyFlow ? piecesPerSet : 1))} {isBundleOnlyFlow ? 'Bộ' : selectedItemTypeOption === 'CA_HAI' ? 'Bộ/Cái' : 'Cái'}<br /><strong>ĐVT xuất:</strong> {isSetProduct ? 'Bộ + Cái theo size' : 'Cái'}</div>
          </div>
        )}

        <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px', fontWeight: 700 }}>
          <input
            type="checkbox"
            checked={isGraded}
            onChange={event => {
              const nextIsGraded = event.target.checked;
              setIsGraded(nextIsGraded);
              setShowQuantities(nextIsGraded);
            }}
          />
          Đã có kết quả kiểm định Đạt/Loại
        </label>

        {isGraded && activeEditingSlip?.is_graded === false && (
          <div style={{ maxWidth: '520px', padding: '10px 12px', border: '1px solid #bfdbfe', borderRadius: '7px', backgroundColor: '#eff6ff', color: '#1e40af', fontSize: '12px', fontWeight: 700 }}>
            Đang bổ sung kết quả kiểm định Đạt/Loại cho phiếu đã xuất. Nhập số lượng thực tế theo bộ nguyên và từng size; không cần khớp một mức quy đổi cứng.
          </div>
        )}

        {!isGraded && (
          <label style={{ display: 'grid', maxWidth: '360px', gap: '5px', fontSize: '12px', fontWeight: 700 }}>
            Tổng số {isBundleOnlyFlow ? 'bộ' : 'cái'} đã giao thực tế (chưa kiểm định)
            <input
              type="text"
              inputMode="decimal"
              required={selectedSources.length > 0}
              value={totalExportedPieces}
              onFocus={() => setTotalExportedPieces(current => current.replace(/,/g, ''))}
              onChange={event => setTotalExportedPieces(event.target.value)}
              onBlur={() => setTotalExportedPieces(current => formatQuantityInput(current))}
              style={inputStyle}
            />
            <small style={{ color: '#64748b', fontWeight: 400 }}>
              Nhập đúng đơn vị của luồng hiện tại. Tồn nguồn vẫn được đối chiếu nội bộ theo quy cách nhập.
            </small>
          </label>
        )}
        {isGraded && (
          <button type="button" onClick={() => setShowQuantities(value => !value)} disabled={!selectedContract} style={{ justifySelf: 'start', padding: '9px 13px', border: 0, borderRadius: '6px', backgroundColor: selectedContract ? '#2563eb' : '#94a3b8', color: '#fff', fontWeight: 700, cursor: selectedContract ? 'pointer' : 'not-allowed' }}>
            {showQuantities ? 'Ẩn số lượng Đạt - Loại' : 'Ghi Hàng Đạt - Loại'}
          </button>
        )}

        {isGraded && showQuantities && selectedContract && (
          <div className="w-full overflow-x-auto -webkit-overflow-scrolling-touch my-3 shadow-sm rounded-lg border border-gray-100 erp-table-scroll" style={{ overflowX: 'auto', backgroundColor: '#fff' }}>
            {hasBundleInput && (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 160px), 1fr))', gap: '10px', padding: '12px', backgroundColor: '#f8fafc' }}>
                <label style={{ display: 'grid', gap: '5px', fontSize: '12px', fontWeight: 700 }}>Đạt · Số Bộ nguyên bộ
                  <input type="number" min="0" step="any" value={goodBundles} onChange={event => setGoodBundles(event.target.value)} style={inputStyle} />
                </label>
                <label style={{ display: 'grid', gap: '5px', fontSize: '12px', fontWeight: 700 }}>Loại · Số Bộ nguyên bộ
                  <input type="number" min="0" step="any" value={defectiveBundles} onChange={event => setDefectiveBundles(event.target.value)} style={inputStyle} />
                </label>
              </div>
            )}
            {hasPieceInput && (
              <>
              <ExcelExportTable style={{ borderCollapse: 'collapse' }} className="min-w-[800px] divide-y divide-gray-200 text-sm">
              <thead>
                <tr>
                  <th className="whitespace-nowrap" style={tableHeaderStyle}>{isSetProduct ? 'Size 1' : 'ĐVT'}</th>
                  <th className="whitespace-nowrap" style={{ ...tableHeaderStyle, color: '#166534' }}>Đạt · Cái</th>
                  <th className="whitespace-nowrap" style={{ ...tableHeaderStyle, color: '#b91c1c' }}>Loại · Cái</th>
                </tr>
              </thead>
              <tbody>
                {sizeNames.map((size, sizeIndex) => {
                  const sizeLabel = isSetProduct ? getSizeLabel(sizeIndex) : getSizeDisplayLabel(size, sizeNames);
                  return (
                  <tr key={size} style={{ borderTop: '1px solid #e2e8f0' }}>
                    <td className="whitespace-nowrap" style={{ padding: '9px 10px', fontWeight: 700 }}>{sizeLabel}</td>
                    <td className="whitespace-nowrap" style={{ padding: '7px 10px' }}>
                      <input aria-label={`Số lượng đạt ${sizeLabel}`} type="number" min="0" step="any" value={goodSizeQuantities[size] || ''} onChange={event => setGoodSizeQuantities(current => ({ ...current, [size]: event.target.value }))} style={{ ...inputStyle, borderColor: '#86efac' }} />
                    </td>
                    <td className="whitespace-nowrap" style={{ padding: '7px 10px' }}>
                      <input aria-label={`Số lượng loại ${sizeLabel}`} type="number" min="0" step="any" value={defectiveSizeQuantities[size] || ''} onChange={event => setDefectiveSizeQuantities(current => ({ ...current, [size]: event.target.value }))} style={{ ...inputStyle, borderColor: '#fca5a5' }} />
                    </td>
                  </tr>
                  );
                })}
              </tbody>
            </ExcelExportTable>
            <div style={{ padding: '10px 12px', color: '#475569', fontSize: '12px', backgroundColor: '#f8fafc' }}>
              Đạt: <strong style={{ color: '#166534' }}>{getQuantitySummary(currentGoodBundleCount, currentGoodSizeCounts, sizeNames, goodPreviousSizeTotals, isSetProduct)}</strong>
              {' · '}Loại: <strong style={{ color: '#b91c1c' }}>{getQuantitySummary(currentDefectiveBundleCount, currentDefectiveSizeCounts, sizeNames, defectivePreviousSizeTotals, isSetProduct)}</strong>
              {isSetProduct && hasPieceInput && (
                <div style={{ marginTop: '8px' }}>
                  <strong>Đối soát phần lẻ đã ghi nhớ theo hợp đồng Tổ Đan:</strong>
                  <div style={{ marginTop: '5px', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 100px), 1fr))', gap: '6px' }}>
                    {sizeReconciliationRows.map((row, sizeIndex) => (
                      <div key={row.size} style={{ padding: '7px', borderRadius: '5px', backgroundColor: '#fff', border: '1px solid #e2e8f0' }}>
                        <strong>{getSizeLabel(sizeIndex)}</strong>
                        <div>Đạt cũ {formatNumber(row.goodCarry)} + mới {formatNumber(currentGoodSizeCounts[row.size] || 0)}</div>
                        <div style={{ color: '#166534' }}>Còn thiếu để đủ bộ: {formatNumber(Math.max(0, goodTargetSizeCount - row.goodTotal))}</div>
                        <div>Loại cũ {formatNumber(row.defectiveCarry)} + mới {formatNumber(currentDefectiveSizeCounts[row.size] || 0)}</div>
                        <div style={{ color: '#b91c1c' }}>Còn thiếu để đủ bộ: {formatNumber(Math.max(0, defectiveTargetSizeCount - row.defectiveTotal))}</div>
                      </div>
                    ))}
                  </div>
                  <div style={{ marginTop: '6px' }}>
                    Bộ lẻ được cộng dồn riêng cho Đạt và Loại; số bộ mới hoàn thành được tính theo min giữa các size.
                    {!isSetProduct && ` Tồn sau phiếu này ước tính: ${formatNumber(displayedStockAfterCurrent)} cái.`}
                  </div>
                </div>
              )}
            </div>
              </>
            )}
            {!hasPieceInput && (
              <div style={{ padding: '10px 12px', color: '#475569', fontSize: '12px', backgroundColor: '#f8fafc' }}>
                <strong>Chi tiết phiếu này:</strong>{' '}
                Đạt: {formatNumber(currentGoodBundleCount)} Bộ
                {' · '}Loại: {formatNumber(currentDefectiveBundleCount)} Bộ
              </div>
            )}
          </div>
          )}

        <label style={{ display: 'grid', gap: '5px', fontSize: '12px', fontWeight: 700 }}>
          Ghi chú
          <input value={note} onChange={event => setNote(event.target.value)} placeholder="Thông tin bổ sung về giao hàng" style={inputStyle} />
        </label>
        <div style={{ display: 'grid', gap: '8px', padding: '12px', border: '1px dashed #94a3b8', borderRadius: '8px', backgroundColor: '#fff' }}>
          <label style={{ fontSize: '12px', fontWeight: 700 }}>📎 Đính kèm hồ sơ giao hàng (ảnh / PDF, tối đa 2 MB mỗi tệp)
            <input type="file" accept="image/*,application/pdf" multiple onChange={event => void handleAttachmentChange(event)} style={{ display: 'block', marginTop: '7px', fontSize: '12px' }} />
          </label>
          {attachments.map(attachment => (
            <div key={attachment.id} style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', fontSize: '12px' }}>
              <a href={attachment.dataUrl} target="_blank" rel="noreferrer" download={attachment.name}>{attachment.name}</a>
              <button type="button" onClick={() => setAttachments(current => current.filter(item => item.id !== attachment.id))} style={{ cursor: 'pointer' }}>Gỡ</button>
            </div>
          ))}
        </div>

        {parentContract && (
          <div style={{ padding: '12px', borderRadius: '8px', backgroundColor: '#f0fdf4', color: '#166534', fontSize: '12px' }}>
            <strong>Tiến độ Công ty A (chỉ tính Hàng Đạt):</strong> {formatNumber(totalGoodForParent)} / {formatNumber(progressQuantity)} = {progressQuantity > 0 ? `${progressPercent.toFixed(1)}%` : '—'} {isSetProduct ? 'Bộ' : 'Cái'}
            <div style={{ height: '7px', marginTop: '8px', borderRadius: '99px', backgroundColor: '#dcfce7', overflow: 'hidden' }}>
              <div style={{ width: `${progressPercent}%`, height: '100%', backgroundColor: '#16a34a' }} />
            </div>
            <div style={{ marginTop: '5px' }}>Doanh thu đạt tạm tính theo đơn giá HĐ: {(Math.min(totalGoodForParent, progressQuantity) * (Number(parentContract.unitPrice) || 0)).toLocaleString('vi-VN')} đ</div>
          </div>
        )}

        {sourceOverage && (
          <div role="alert" style={{ padding: '10px 12px', border: '1px solid #fca5a5', borderRadius: '7px', backgroundColor: '#fef2f2', color: '#b91c1c', fontSize: '13px', fontWeight: 800 }}>
            {isSetProduct
              ? 'Cảnh báo: Số lượng xuất vượt số lượng còn khả dụng từ các phiếu nguồn đã chọn.'
              : `Cảnh báo: Số lượng xuất ${formatNumber(draftPhysicalPieces)} cái vượt tổng số lượng còn khả dụng từ các phiếu nhập nguồn (${formatNumber(sourceRemainingPieces)} cái).`}
          </div>
        )}
        {error && <div role="alert" style={{ color: '#b91c1c', fontSize: '13px', fontWeight: 700 }}>{error}</div>}
        {successMessage && <div role="status" style={{ color: '#166534', fontSize: '13px', fontWeight: 700 }}>{successMessage}</div>}
        {!editingId && pendingBatchLines.length > 0 && (
          <section aria-label="Các mã hàng đã thêm vào phiếu xuất" style={{ display: 'grid', gap: '8px', padding: '12px', border: '1px solid #bfdbfe', borderRadius: '8px', backgroundColor: '#fff' }}>
            <strong>Phiếu nháp · {pendingBatchLines.length} mã hàng</strong>
            {pendingBatchLines.map(line => {
              const { quantity, unit } = getSlipDisplayedQuantity(line);
              return (
                <article key={line.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px', padding: '9px', border: '1px solid #e2e8f0', borderRadius: '7px' }}>
                  <div style={{ minWidth: 0 }}>
                    <strong>{line.productCode}</strong> · {line.productName}<br />
                    <small>HĐ A {line.parentContractNo || '—'} · HĐ B {line.companyBContractNo || '—'} · {formatNumber(quantity)} {unit}</small><br />
                    {line.is_graded === false
                      ? <small style={{ color: '#a16207' }}>Chưa có kết quả kiểm định</small>
                      : <small style={{ color: '#166534' }}>Đạt {formatNumber(line.goodContractQuantity)} {line.unit} · Loại {formatNumber(line.defectiveContractQuantity)} {line.unit}</small>}
                  </div>
                  <button type="button" onClick={() => setPendingBatchLines(current => current.filter(item => String(item.id) !== String(line.id)))} style={{ minHeight: '38px', padding: '7px 10px', border: '1px solid #fecaca', borderRadius: '6px', color: '#b91c1c', backgroundColor: '#fff', fontWeight: 700 }}>
                    Xóa mã
                  </button>
                </article>
              );
            })}
          </section>
        )}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
          {!editingId && (
            <button
              type="button"
              disabled={isSubmitting || selectedSources.length === 0 || sourceOverage}
              onClick={event => {
                if (event.currentTarget.form?.reportValidity()) void handleSubmit(event, 'queue');
              }}
              style={{ minHeight: '42px', padding: '10px 14px', border: '1px solid #1d4ed8', borderRadius: '7px', backgroundColor: isSubmitting || selectedSources.length === 0 || sourceOverage ? '#94a3b8' : '#fff', color: isSubmitting || selectedSources.length === 0 || sourceOverage ? '#fff' : '#1d4ed8', fontWeight: 800, cursor: isSubmitting || selectedSources.length === 0 || sourceOverage ? 'not-allowed' : 'pointer' }}
            >
              + Thêm mã hàng vào phiếu
            </button>
          )}
          <button
            type="submit"
            disabled={isSubmitting || (selectedSources.length === 0 && pendingBatchLines.length === 0) || sourceOverage}
            style={{ minHeight: '42px', padding: '10px 16px', border: 0, borderRadius: '7px', backgroundColor: isSubmitting || (selectedSources.length === 0 && pendingBatchLines.length === 0) || sourceOverage ? '#94a3b8' : '#1d4ed8', color: '#fff', fontWeight: 800, cursor: isSubmitting ? 'wait' : 'pointer' }}
          >
            {isSubmitting ? '⏳ Đang lưu...' : editingId ? 'Lưu Phiếu' : `Lưu Phiếu Xuất${pendingBatchLines.length > 0 ? ` · ${pendingBatchLines.length + (selectedSources.length > 0 ? 1 : 0)} mã` : ''}`}
          </button>
        </div>
      </form>

      <section style={{ overflowX: 'auto', border: '1px solid #e2e8f0', borderRadius: '10px', backgroundColor: '#fff' }}>
        <h3 style={{ padding: '14px 16px', margin: 0, color: '#1e293b', fontSize: '15px' }}>Lịch Sử Phiếu Xuất Hàng Đan</h3>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 170px), 1fr))', gap: '8px', padding: '0 14px 12px' }}>
          <label style={{ display: 'grid', gap: '4px', color: '#334155', fontSize: '12px', fontWeight: 700 }}>
            Mã hàng
            <input type="search" value={filterProductCode} onChange={event => setFilterProductCode(event.target.value)} placeholder="Nhập mã hàng" style={inputStyle} />
          </label>
          <label style={{ display: 'grid', gap: '4px', color: '#334155', fontSize: '12px', fontWeight: 700 }}>
            Từ ngày
            <input type="date" value={filterFromDate} onChange={event => setFilterFromDate(event.target.value)} style={inputStyle} />
          </label>
          <label style={{ display: 'grid', gap: '4px', color: '#334155', fontSize: '12px', fontWeight: 700 }}>
            Đến ngày
            <input type="date" value={filterToDate} onChange={event => setFilterToDate(event.target.value)} style={inputStyle} />
          </label>
          <div style={{ display: 'flex', alignItems: 'end', gap: '8px' }}>
            <button type="button" onClick={() => {
              setFilterProductCode('');
              setFilterFromDate('');
              setFilterToDate('');
            }} style={{ minHeight: '38px', padding: '8px 12px', border: '1px solid #cbd5e1', borderRadius: '6px', backgroundColor: '#fff', color: '#334155', fontWeight: 700, cursor: 'pointer' }}>
              Đặt lại
            </button>
            <button type="button" className="erp-excel-export-button" onClick={exportFilteredSlips} aria-label="Xuất bảng này ra Excel (.xlsx)">
              Xuất Excel
            </button>
          </div>
        </div>
        <div className="w-full overflow-x-auto -webkit-overflow-scrolling-touch my-3 shadow-sm rounded-lg border border-gray-100 erp-table-scroll"><ExcelExportTable showExportButton={false} style={{ borderCollapse: 'collapse' }} className="min-w-[1400px] divide-y divide-gray-200 text-sm">
          <thead><tr>{['Phiếu / Ngày', 'Mã hàng', 'HĐ Công ty B', 'HĐ Công ty A', 'Tài xế nhận hàng', 'Tổng giao theo ĐVT', 'Đạt', 'Loại', 'Trạng thái kiểm định', 'Ghi chú', 'Chứng từ / Hình ảnh', 'Thao tác'].map(label => <th className="whitespace-nowrap" key={label} style={tableHeaderStyle}>{label}</th>)}</tr></thead>
          <tbody>
            {filteredSlips.map(slip => (
              <tr key={slip.id} style={{ borderTop: '1px solid #e2e8f0' }}>
                <td className="whitespace-nowrap" style={{ padding: '10px', whiteSpace: 'nowrap' }}><strong>{slip.slipNo}</strong><br /><small>{formatDate(slip.date)}</small></td>
                <td className="whitespace-nowrap" style={{ padding: '10px' }}><strong>{slip.productCode}</strong><br /><small>{slip.productName}</small></td>
                <td className="whitespace-nowrap" style={{ padding: '10px' }}>{slip.companyBContractNo || '—'}</td>
                <td className="whitespace-nowrap" style={{ padding: '10px' }}>{slip.parentContractNo || '—'}<br /><small>{slip.parentCompanyName || '—'}</small></td>
                <td className="whitespace-nowrap" style={{ padding: '10px' }}>{slip.receivingDriver || '—'}</td>
                <td className="whitespace-nowrap" style={{ padding: '10px', fontWeight: 700 }}>{formatSlipDisplayedQuantity(slip)}</td>
                <td className="whitespace-nowrap" style={{ padding: '10px', color: '#166534', fontWeight: 700 }}>{slip.is_graded === false ? '—' : getQuantitySummary(slip.goodBundles, slip.goodSizeQuantities, getSlipSizeNames(slip), getSlipPreviousSizeCounts(slip, 'good'), slip.unit === 'Bộ')}</td>
                <td className="whitespace-nowrap" style={{ padding: '10px', color: '#b91c1c' }}>{slip.is_graded === false ? '—' : getQuantitySummary(slip.defectiveBundles, slip.defectiveSizeQuantities, getSlipSizeNames(slip), getSlipPreviousSizeCounts(slip, 'defective'), slip.unit === 'Bộ')}</td>
                <td className="whitespace-nowrap" style={{ padding: '10px', color: slip.is_graded === false ? '#b91c1c' : '#166534', fontWeight: 800 }}>{slip.is_graded === false ? 'Chưa có kết quả' : 'Đã phân loại'}</td>
                <td style={{ padding: '10px', whiteSpace: 'pre-wrap' }}>{slip.note || '—'}</td>
                <td style={{ padding: '10px' }}>{(slip.attachments || []).length
                  ? slip.attachments?.map(attachment => <div key={attachment.id}>{attachment.name}</div>)
                  : '—'}</td>
                <td className="whitespace-nowrap" style={{ padding: '10px' }}>
                  <div className="slip-action-buttons">
                    <button type="button" className="slip-action-button slip-action-edit" onClick={() => startEdit(slip.id)}>{slip.is_graded === false ? '✏️ Cập nhật Đạt/Loại' : '✏️ Sửa / cập nhật Đạt-Loại'}</button>
                    {hasPermission('delete_knitting_exports') && <button type="button" className="slip-action-button slip-action-delete" onClick={() => handleDelete(slip)}>🗑️ Xóa</button>}
                    <button type="button" className="slip-action-button slip-action-files" onClick={() => { setAttachmentSlip(slip); setActionError(''); }}>📎 Mở tệp / Đính kèm chứng từ</button>
                    <button type="button" className="slip-action-button slip-action-print" onClick={() => { setPrintSlip(slip); setActionError(''); }}>🖨️ In Phiếu / Lưu PDF</button>
                    <button type="button" className="slip-action-button slip-action-zalo" onClick={() => void handleSendToZalo(slip)}>💬 Gửi Zalo</button>
                  </div>
                </td>
              </tr>
            ))}
            {filteredSlips.length === 0 && <tr><td className="whitespace-nowrap" colSpan={12} style={{ padding: '20px', textAlign: 'center', color: '#64748b' }}>Không có phiếu xuất hàng đan phù hợp với bộ lọc.</td></tr>}
          </tbody>
        </ExcelExportTable></div>
      </section>

      {actionError && <div role="alert" style={{ color: '#b91c1c', fontSize: '13px', fontWeight: 700 }}>{actionError}</div>}

      {attachmentSlip && (
        <div role="dialog" aria-modal="true" aria-label={`Chứng từ phiếu ${attachmentSlip.slipNo}`} style={{ position: 'fixed', inset: 0, zIndex: 1500, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '20px', backgroundColor: 'rgba(15, 23, 42, .65)' }}>
          <section style={{ width: 'min(720px, 96vw)', maxHeight: '90vh', overflowY: 'auto', padding: '20px', borderRadius: '10px', backgroundColor: '#fff', boxShadow: '0 24px 60px rgba(0,0,0,.3)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px', marginBottom: '14px' }}>
              <h3 style={{ margin: 0, fontSize: '16px', color: '#0f172a' }}>Tệp / Chứng từ · {attachmentSlip.slipNo}</h3>
              <button type="button" onClick={() => setAttachmentSlip(null)} style={{ cursor: 'pointer' }}>Đóng</button>
            </div>
            <label style={{ display: 'block', marginBottom: '14px', fontSize: '12px', fontWeight: 700 }}>
              Chọn ảnh hoặc PDF để đính kèm (tối đa 2 MB mỗi tệp)
              <input type="file" accept="image/*,application/pdf" multiple onChange={event => void handleSlipAttachmentChange(event)} style={{ display: 'block', marginTop: '7px', fontSize: '12px' }} />
            </label>
            {(attachmentSlip.attachments || []).length === 0 && (
              <p style={{ margin: 0, color: '#64748b', fontSize: '13px' }}>Phiếu chưa có tệp chứng từ đính kèm.</p>
            )}
            <div style={{ display: 'grid', gap: '10px' }}>
              {(attachmentSlip.attachments || []).map(attachment => (
                <div key={attachment.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '10px', padding: '10px', border: '1px solid #e2e8f0', borderRadius: '7px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0 }}>
                    {attachment.mimeType.startsWith('image/') && <img src={attachment.dataUrl} alt={attachment.name} style={{ width: '52px', height: '52px', objectFit: 'cover', borderRadius: '5px' }} />}
                    <a href={attachment.dataUrl} target="_blank" rel="noreferrer" download={attachment.name} style={{ overflowWrap: 'anywhere' }}>{attachment.name}</a>
                  </div>
                  <button type="button" onClick={() => removeSlipAttachment(attachment.id)} style={{ cursor: 'pointer' }}>Gỡ tệp</button>
                </div>
              ))}
            </div>
          </section>
        </div>
      )}

      {printSlip && (
        <div role="dialog" aria-modal="true" aria-label="Phiếu xuất hàng đan" style={{ position: 'fixed', inset: 0, zIndex: 1400, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '20px', backgroundColor: 'rgba(15, 23, 42, .65)' }}>
          <style>{`
            @media print {
              body * { visibility: hidden !important; }
              #knitting-export-print-area, #knitting-export-print-area * { visibility: visible !important; }
              #knitting-export-print-area { position: absolute !important; inset: 0 !important; width: 100% !important; max-width: none !important; margin: 0 !important; padding: 12mm !important; border: 0 !important; box-shadow: none !important; }
              .knitting-export-actions { display: none !important; }
              @page { size: A4 portrait; margin: 0; }
            }
          `}</style>
          <div className="overflow-x-auto w-full shadow-sm rounded-lg border border-gray-200 erp-table-scroll" style={{ width: 'min(850px, 96vw)', maxHeight: '94vh', display: 'flex', flexDirection: 'column', overflow: 'auto', borderRadius: '10px', backgroundColor: '#fff', boxShadow: '0 24px 60px rgba(0,0,0,.3)' }}>
            <div ref={printAreaRef} id="knitting-export-print-area" style={{ padding: '36px', color: '#0f172a', backgroundColor: '#fff' }} className="w-full overflow-x-auto -webkit-overflow-scrolling-touch my-3 shadow-sm rounded-lg border border-gray-100 erp-table-scroll">
              <div style={{ textAlign: 'center', marginBottom: '28px' }}>
                <h2 style={{ margin: 0, fontSize: '20px' }}>PHIẾU XUẤT HÀNG ĐAN</h2>
                <div style={{ marginTop: '8px' }}>Số phiếu: <strong>{printSlip.slipNo}</strong> · Ngày {formatDate(printSlip.date)}</div>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px', marginBottom: '20px' }}>
                <div><strong>Hàng nhận từ Tổ Đan:</strong> {printSlip.sourceContractNo}</div>
                <div><strong>Hợp đồng Công ty A:</strong> {printSlip.parentContractNo || '—'} ({printSlip.parentCompanyName || '—'})</div>
                <div><strong>Mã hàng:</strong> {printSlip.productCode}</div>
                <div><strong>Tên hàng:</strong> {printSlip.productName}</div>
                <div><strong>HĐ đối chiếu Công ty B - A:</strong> {printSlip.companyBContractNo || '—'}</div>
                <div><strong>ĐVT:</strong> {printSlip.unit}</div>
              </div>
              <ExcelExportTable style={{ borderCollapse: 'collapse', marginBottom: '20px' }} className="min-w-[800px] divide-y divide-gray-200 text-sm">
                <thead><tr>{['Phân loại', 'Bộ', 'Cái', 'Quy đổi'].map(label => <th className="whitespace-nowrap" key={label} style={{ border: '1px solid #94a3b8', padding: '9px', textAlign: 'left' }}>{label}</th>)}</tr></thead>
                <tbody>
                  {printSlip.is_graded === false ? (
                    <tr>
                      <td className="whitespace-nowrap" colSpan={4} style={{ border: '1px solid #94a3b8', padding: '9px', color: '#b91c1c', fontWeight: 700 }}>
                        Chưa có kết quả kiểm định Đạt/Loại · Tổng số đã giao: {formatSlipDisplayedQuantity(printSlip)}
                      </td>
                    </tr>
                  ) : (
                    <>
                      <tr><td className="whitespace-nowrap" style={{ border: '1px solid #94a3b8', padding: '9px' }}>Hàng Đạt</td><td className="whitespace-nowrap" style={{ border: '1px solid #94a3b8', padding: '9px' }}>{formatNumber(printSlip.goodBundles)}</td><td className="whitespace-nowrap" style={{ border: '1px solid #94a3b8', padding: '9px' }}>{formatNumber(printSlip.goodPieces)}</td><td className="whitespace-nowrap" style={{ border: '1px solid #94a3b8', padding: '9px' }}>{getQuantitySummary(printSlip.goodBundles, printSlip.goodSizeQuantities, getSlipSizeNames(printSlip), getSlipPreviousSizeCounts(printSlip, 'good'), printSlip.unit === 'Bộ')}</td></tr>
                      <tr><td className="whitespace-nowrap" style={{ border: '1px solid #94a3b8', padding: '9px' }}>Hàng Loại</td><td className="whitespace-nowrap" style={{ border: '1px solid #94a3b8', padding: '9px' }}>{formatNumber(printSlip.defectiveBundles)}</td><td className="whitespace-nowrap" style={{ border: '1px solid #94a3b8', padding: '9px' }}>{formatNumber(printSlip.defectivePieces)}</td><td className="whitespace-nowrap" style={{ border: '1px solid #94a3b8', padding: '9px' }}>{getQuantitySummary(printSlip.defectiveBundles, printSlip.defectiveSizeQuantities, getSlipSizeNames(printSlip), getSlipPreviousSizeCounts(printSlip, 'defective'), printSlip.unit === 'Bộ')}</td></tr>
                    </>
                  )}
                </tbody>
              </ExcelExportTable>
              <div style={{ minHeight: '48px' }}><strong>Ghi chú:</strong> {printSlip.note || '—'}</div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '24px', marginTop: '40px', textAlign: 'center' }}>
                <div><strong>BÊN GIAO</strong><div style={{ height: '70px' }} />Ký, ghi rõ họ tên</div>
                <div><strong>BÊN NHẬN (CÔNG TY B)</strong><div style={{ height: '70px' }} />Ký, ghi rõ họ tên</div>
              </div>
            </div>
            <div className="knitting-export-actions" style={{ display: 'flex', justifyContent: 'flex-end', gap: '9px', padding: '12px', backgroundColor: '#f8fafc' }}>
              <button type="button" onClick={() => window.print()} style={{ padding: '9px 12px', cursor: 'pointer' }}>In Phiếu / Lưu PDF</button>
              <button type="button" onClick={() => void handleSendToZalo(printSlip)} style={{ padding: '9px 12px', cursor: 'pointer' }}>Gửi Zalo</button>
              <button type="button" onClick={() => setPrintSlip(null)} style={{ padding: '9px 12px', cursor: 'pointer' }}>Đóng</button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
