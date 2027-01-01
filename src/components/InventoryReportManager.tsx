import ExcelExportTable from './ExcelExportTable';
import React, { useCallback, useMemo, useRef, useState, useEffect } from 'react';
import { useApp, type CategoryItem, type CompanyContractReceiptAllocation, type ContractSettlementAttachment, type SlipItem } from '../context/AppContext';
import { SlipAttachmentInput } from './SlipAttachmentInput';
import FrameStockReport from './FrameStockReport';
import { getLatestMaterialUnitPrice, matchesMaterialNameSearch } from '../utils/materialSearch';
import { usePersistentFormDraft } from '../hooks/usePersistentFormDraft';
import { useAuth } from '../context/AuthContext';
import { logDailyAction } from '../utils/logger';
import { matchesMonthFilter, normalizeFilterText } from '../utils/listFilters';
import ExcelImportPanel from './ExcelImportPanel';
import { supabase } from '../services/supabaseClient';
import { compressProductImage } from '../utils/productImage';

type MaterialUnit = string;
const INVENTORY_ATTACHMENT_BUCKET = 'inventory-attachments';
const MAX_INVENTORY_PDF_SIZE_BYTES = 20 * 1024 * 1024;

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

const createAccompanyingMaterialRow = (): AccompanyingMaterialFormRow => ({
  id: `material-${Date.now()}-${Math.random()}`,
  materialId: null,
  materialCode: '',
  materialName: '',
  query: '',
  unit: 'kg',
  quantity: '',
  unitPrice: '',
  isDropdownOpen: false
});

const getMaxSizesFromCode = (codeStr: string): number => {
  if (!codeStr) return 1;
  if (codeStr.includes('/')) {
    const parts = codeStr.trim().split('/');
    const lastPart = parts[parts.length - 1];
    const num = parseInt(lastPart, 10);
    if (!isNaN(num) && num > 1 && num <= 20) return num;
  }
  return 1;
};

interface StockTransaction {
  id: string;
  type: 'NK' | 'NK_KHUNG' | string;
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
  unit: string;
  partnerName: string;
  partner?: string;
  driverName?: string;
  note: string;
  image?: string;
  imageProof?: string;
  attachments?: ContractSettlementAttachment[];
  sizeQuantities?: { [key: string]: number | string };
  accompanyingMaterials?: AccompanyingMaterial[];
  companyReturnLines?: SlipItem['companyReturnLines'];
}

type ReceiptQuantitySource = Pick<
  StockTransaction,
  'quantity' | 'unit' | 'sizeQuantities' | 'returnQuantityInContractUnits' | 'productCode' | 'contractAllocations'
>;

type ReturnAllocationEntry = {
  key: string;
  slip: StockTransaction;
  line: NonNullable<SlipItem['companyReturnLines']>[number];
  allocation: NonNullable<SlipItem['companyReturnLines']>[number]['allocations'][number];
  remaining: number;
};

interface FrameReceiptPreview {
  receipt: StockTransaction;
  contract: any;
  issuedQuantity: number;
  returnedBefore: number;
  returnedThisTime: number;
  returnedAfter: number;
}

interface Props {
  onNavigateToTab?: (tabName: string) => void;
  initialTab?: 'ALL' | 'NK_KHUNG' | 'NK' | 'KS_INCOMPLETE' | 'FRAME_STOCK';
  initialFrameReceiptContractId?: string | number | null;
  onInitialFrameReceiptHandled?: () => void;
}

export default function InventoryManager({
  onNavigateToTab,
  initialTab = 'NK_KHUNG',
  initialFrameReceiptContractId,
  onInitialFrameReceiptHandled
}: Props) {
  const { user } = useAuth();
  const isWarehouseUser = user?.role === 'kho_to_dan';
  const appContext = useApp() as any;
  const [isSubmitting, setIsSubmitting] = useState(false);
  const submissionLock = useRef(false);
  const { formDraftProps, clearDraft } = usePersistentFormDraft('inventory-report-transaction');
  const { 
    contracts = [], 
    materials = [],
    slips = [],
    inventoryLogs = [], 
    addInventoryLog, 
    addSlip,
    updateInventoryLog, 
    updateSlip,
    deleteInventoryLog,
    deleteSlip
  } = appContext || {};

  const masterLogs = useMemo(() => (Array.isArray(inventoryLogs) && inventoryLogs.length > 0
    ? inventoryLogs
    : Array.isArray(slips) ? slips : [])
    .filter((item: unknown): item is StockTransaction =>
      Boolean(item) && typeof item === 'object'
    ), [inventoryLogs, slips]);
  const contractItems = useMemo(() => Array.isArray(contracts)
    ? contracts.filter((item: unknown) => Boolean(item) && typeof item === 'object')
    : [], [contracts]);
  const materialItems = useMemo(() => Array.isArray(materials)
    ? materials.filter((item: unknown) => Boolean(item) && typeof item === 'object')
    : [], [materials]);

  const handleAdd = (payload: any) => {
    if (addInventoryLog) return addInventoryLog(payload);
    if (addSlip) return addSlip(payload);
    throw new Error('Không tìm thấy thao tác lưu phiếu kho.');
  };

  const handleUpdate = (payload: any) => {
    if (updateInventoryLog) return updateInventoryLog(payload);
    if (updateSlip) return updateSlip(payload);
    throw new Error('Không tìm thấy thao tác cập nhật phiếu kho.');
  };

  // HÀM XÓA ĐÃ ĐƯỢC CHUẨN HÓA ĐỂ ĐẢM BẢO XÓA THÀNH CÔNG TỪ MỌI NGUỒN CONTEXT
  const handleDelete = (id: any) => {
    if (deleteInventoryLog) deleteInventoryLog(id);
    if (deleteSlip) deleteSlip(id);
  };

  const getTodayISO = () => {
    const today = new Date();
    const year = today.getFullYear();
    const month = String(today.getMonth() + 1).padStart(2, '0');
    const day = String(today.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  };

  const getYear2Digits = () => {
    return new Date().getFullYear().toString().slice(-2);
  };

  const minDateString = getTodayISO();

  const [editingId, setEditingId] = useState<string | null>(null);
  const [showForm, setShowForm] = useState<boolean>(true);

  const [transType, setTransType] = useState<'NK_KHUNG' | 'NK'>('NK_KHUNG');
  const [slipNo, setSlipNo] = useState<string>('');
  const [transDate, setTransDate] = useState<string>(minDateString);
  const [contractNo, setContractNo] = useState<string>('');
  const [selectedCompanyContractIds, setSelectedCompanyContractIds] = useState<string[]>([]);
  const [selectedWeavingGroup, setSelectedWeavingGroup] = useState<string>('');
  const [selectedSubContractId, setSelectedSubContractId] = useState<string>('');
  const [selectedReturnAllocationKey, setSelectedReturnAllocationKey] = useState('');
  const [selectedProductCode, setSelectedProductCode] = useState<string>('');
  const [productName, setProductName] = useState<string>('');
  const [quantity, setQuantity] = useState<string>('1');
  const [partnerName, setPartnerName] = useState<string>('');
  const [driverName, setDriverName] = useState<string>('');
  const [note, setNote] = useState<string>('');
  const [transactionImage, setTransactionImage] = useState<string>('');
  const [attachmentFile, setAttachmentFile] = useState<File | null>(null);
  const [existingAttachments, setExistingAttachments] = useState<ContractSettlementAttachment[]>([]);

  const [unitOption, setUnitOption] = useState<'BO' | 'CAI' | 'CA_HAI'>('BO');
  const [sizeQuantities, setSizeQuantities] = useState<{ [key: string]: string }>({});
  const [accompanyingMaterials, setAccompanyingMaterials] = useState<AccompanyingMaterialFormRow[]>([
    createAccompanyingMaterialRow()
  ]);

  const [activeTab, setActiveTab] = useState<'ALL' | 'NK_KHUNG' | 'NK' | 'KS_INCOMPLETE' | 'FRAME_STOCK'>(initialTab);
  const [filterDate, setFilterDate] = useState<string>('');
  const [filterKeyword, setFilterKeyword] = useState<string>('');
  useEffect(() => {
    setFilterDate('');
    setFilterKeyword('');
  }, [activeTab]);
  useEffect(() => {
    if (isWarehouseUser) {
      setActiveTab('FRAME_STOCK');
      setShowForm(false);
    }
  }, [isWarehouseUser]);
  const [weavingGroupQuery, setWeavingGroupQuery] = useState<string>('');
  const [isSupplementalFrameReceipt, setIsSupplementalFrameReceipt] = useState(false);
  const [historyContract, setHistoryContract] = useState<any | null>(null);
  const [enlargedProofImage, setEnlargedProofImage] = useState<string>('');
  const [viewedSlipAttachment, setViewedSlipAttachment] = useState<{ attachment: ContractSettlementAttachment; url: string } | null>(null);
  const [frameReceiptPreview, setFrameReceiptPreview] = useState<FrameReceiptPreview | null>(null);
  const frameReceiptPrintAreaRef = useRef<HTMLDivElement>(null);

  const parentContracts = useMemo(
    () => contractItems.filter((c: any) => c.contractType === 'PARENT' || !c.contractType),
    [contractItems]
  );
  const subContracts = useMemo(
    () => contractItems.filter((c: any) => c.contractType === 'SUB' && !c.isLiquidated),
    [contractItems]
  );
  const weavingGroups: string[] = Array.from(new Set<string>(
    subContracts.map((contract: any) => String(contract.craftGroupLeader || '').trim()).filter(Boolean)
  ));
  const matchingWeavingGroups = weavingGroups.filter(groupName =>
    groupName.toLowerCase().includes(weavingGroupQuery.trim().toLowerCase())
  );
  const selectedSubContract = subContracts.find((contract: any) =>
    String(contract.id) === selectedSubContractId
  );
  const getReceiptContractQuantity = useCallback((log: ReceiptQuantitySource, contract?: any) => {
    const contractAllocation = contract && Array.isArray(log.contractAllocations)
      ? log.contractAllocations.find(allocation =>
        String(allocation.contractId) === String(contract.id)
      )
      : undefined;
    if (contractAllocation && Number.isFinite(Number(contractAllocation.quantity))) {
      return Number(contractAllocation.quantity);
    }
    const quantity = Number(log.quantity) || 0;
    const pieces = Object.values(log.sizeQuantities || {})
      .reduce<number>((sum, value) => sum + (Number(value) || 0), 0);
    const sizesPerSet = getMaxSizesFromCode(String(contract?.productCode || log.productCode || selectedProductCode)) || 1;
    const unit = String(log.unit || '').toLowerCase();
    if (typeof log.returnQuantityInContractUnits === 'number' && Number.isFinite(log.returnQuantityInContractUnits)) {
      return Number(log.returnQuantityInContractUnits);
    }
    if (unit.includes('bộ (') && pieces > 0) return quantity + pieces / sizesPerSet;
    if (unit.includes('cái') || unit.includes('từng size')) {
      return (pieces > 0 ? pieces : quantity) / sizesPerSet;
    }
    return quantity;
  }, [selectedProductCode]);
  const returnAllocationEntries: ReturnAllocationEntry[] = masterLogs
    .filter(slip => slip.type === 'XUAT_KS_TRA_CTY' && Array.isArray(slip.companyReturnLines))
    .flatMap(slip => (Array.isArray(slip.companyReturnLines) ? slip.companyReturnLines : [])
      .filter(line => line && Array.isArray(line.allocations))
      .flatMap(line => line.allocations
        .filter(allocation => allocation && Number(allocation.quantity) > 0)
        .map(allocation => {
          const key = JSON.stringify([slip.id, line.id, allocation.contractId]);
          const received = masterLogs
            .filter(receipt =>
              receipt.sourceReturnSlipId !== undefined &&
              String(receipt.sourceReturnSlipId) === String(slip.id) &&
              String(receipt.sourceReturnLineId || '') === String(line.id) &&
              String(receipt.sourceReturnContractId || '') === String(allocation.contractId)
            )
            .reduce((sum: number, receipt: StockTransaction) =>
              sum + getReceiptContractQuantity(receipt, undefined), 0);
          const receivedExcludingCurrent = received - masterLogs
            .filter(receipt =>
              String(receipt.id) === String(editingId) &&
              String(receipt.sourceReturnSlipId) === String(slip.id) &&
              String(receipt.sourceReturnLineId || '') === String(line.id) &&
              String(receipt.sourceReturnContractId || '') === String(allocation.contractId)
            )
            .reduce((sum: number, receipt: StockTransaction) =>
              sum + getReceiptContractQuantity(receipt, undefined), 0);
          const remaining = Math.max(0, (Number(allocation.quantity) || 0) - receivedExcludingCurrent);
          return {
            key,
            slip,
            line,
            allocation,
            remaining: remaining <= 1e-8 ? 0 : remaining
          };
        })));
  const availableReturnAllocations = returnAllocationEntries.filter(entry =>
    entry.remaining > 1e-8 || entry.key === selectedReturnAllocationKey
  );
  const selectedReturnAllocation = returnAllocationEntries.find(
    entry => entry.key === selectedReturnAllocationKey
  );
  const selectedSubContractSizeQuantities = selectedSubContract?.sizeQuantities;
  const selectedReturnSizeQuantities = selectedReturnAllocation?.line.sizeQuantities;
  const hasSelectedReturnAllocation = Boolean(selectedReturnAllocation);
  const maxAllowedSizes = Math.max(
    getMaxSizesFromCode(selectedProductCode),
    Object.keys(selectedReturnAllocation?.line.sizeQuantities || {}).length || 1
  );
  const isSetProduct = selectedSubContract
    ? selectedSubContract.itemTypeOption === 'BO' ||
      selectedSubContract.itemTypeOption === 'CA_HAI' ||
      maxAllowedSizes > 1 ||
      selectedProductCode.toLowerCase().includes('bộ')
    : selectedReturnAllocation?.line.itemTypeOption === 'CA_HAI' ||
      maxAllowedSizes > 1 || selectedProductCode.toLowerCase().includes('bộ');
  const returnSlipReceiptMode = transType === 'NK_KHUNG' && Boolean(selectedReturnAllocation);
  const frameReceiptMode = transType === 'NK_KHUNG' && !isSupplementalFrameReceipt && !returnSlipReceiptMode;
  const trackedFrameReceiptMode = frameReceiptMode || returnSlipReceiptMode;
  const receiptUnitLabel = maxAllowedSizes > 1
    ? 'bộ quy đổi'
    : String(selectedSubContract?.unit || 'Bộ').toLowerCase() === 'cái' ? 'cái' : 'bộ';

  const isCompanyFrameReceipt = useCallback((item: StockTransaction) => {
    if (!item || typeof item !== 'object') return false;
    if (item.sourceReturnSlipId || item.sourceContractId || item.craftGroupLeader) return false;
    const slip = String(item.slipNo || '').toUpperCase();
    const type = String(item.type || '').toUpperCase();
    const contractNoKey = String(item.contractNo || '').trim().toLocaleLowerCase('vi');
    const productCodeKey = String(item.productCode || '').trim().toLocaleLowerCase('vi');
    const linkedSubContract = subContracts.some((contract: any) =>
      (item.sourceContractId && String(contract.id) === String(item.sourceContractId)) ||
      (
        contractNoKey &&
        String(contract.contractNo || '').trim().toLocaleLowerCase('vi') === contractNoKey &&
        String(contract.productCode || '').trim().toLocaleLowerCase('vi') === productCodeKey
      )
    );
    if (linkedSubContract) return false;

    const linkedCompanyContract = parentContracts.some((contract: any) =>
      (
        (item.contractId !== undefined && String(item.contractId) === String(contract.id)) ||
        (Array.isArray(item.contractIds) && item.contractIds.some((id: number | string) =>
          String(id) === String(contract.id)
        )) ||
        (
          contractNoKey &&
          String(contract.contractNo || '').trim().toLocaleLowerCase('vi') === contractNoKey &&
          String(contract.productCode || '').trim().toLocaleLowerCase('vi') === productCodeKey
        )
      )
    );
    if (linkedCompanyContract) return true;

    const partner = String(item.partnerName || item.partner || '').trim().toLocaleLowerCase('vi');
    const hasCompanyPartner = /\b(cty|công ty|cong ty|artex)\b/i.test(partner);
    if (hasCompanyPartner) return true;
    if (partner) return false;

    const hasCompanyReference = /\b(artex|hđ|hd)\b/i.test(`${item.contractNo || ''} ${item.slipNo || ''}`);
    if (hasCompanyReference) return true;
    return type === 'NK' || type === 'NHAP' || slip.startsWith('NK');
  }, [parentContracts, subContracts]);

  const getContractFrameLogs = useCallback((contract: any) => {
    const contractNoKey = String(contract.contractNo || '').trim().toLowerCase();
    const codeKey = String(contract.productCode || '').trim().toLowerCase();
    return masterLogs
      .filter((log: any) => {
        if (!isCompanyFrameReceipt(log)) return false;
        if (Array.isArray(log.contractAllocations)) {
          return log.contractAllocations.some((allocation: CompanyContractReceiptAllocation) =>
            String(allocation.contractId) === String(contract.id) &&
            Number(allocation.quantity) > 0
          );
        }
        if (log.contractId !== undefined && String(log.contractId) === String(contract.id)) return true;
        if (Array.isArray(log.contractIds) && log.contractIds.length === 1 &&
          String(log.contractIds[0]) === String(contract.id)) return true;
        const logContractNo = String(log.contractNo || '').trim().toLowerCase();
        if (logContractNo) return logContractNo === contractNoKey;
        const matchingContracts = parentContracts.filter(
          (parent: any) => String(parent.productCode || '').trim().toLowerCase() === codeKey
        );
        return matchingContracts.length === 1 &&
          String(log.productCode || '').trim().toLowerCase() === codeKey;
      })
      .sort((a: any, b: any) =>
        String(a.date || '').localeCompare(String(b.date || '')) ||
        String(a.slipNo || '').localeCompare(String(b.slipNo || ''))
      );
  }, [isCompanyFrameReceipt, masterLogs, parentContracts]);
  const selectedCompanyContracts = selectedCompanyContractIds
    .map(contractId => parentContracts.find((contract: any) => String(contract.id) === contractId))
    .filter((contract: any): contract is NonNullable<typeof contract> => Boolean(contract));
  const getCompanyContractLabel = useCallback((contract: any) => {
    const company = String(contract.companyName || contract.company || contract.partner || '').trim();
    const number = String(contract.contractNo || '').trim();
    return company && number ? `${company} (${number})` : company || number;
  }, []);
  const selectedCompanyContractNumbers = selectedCompanyContracts
    .map((contract: any) => String(contract.contractNo || '').trim())
    .filter(Boolean);
  const displayedCompanyContractNo = selectedCompanyContractNumbers.length > 1
    ? selectedCompanyContractNumbers.join(', ')
    : contractNo;
  const getCompanyContractReceivedQuantity = useCallback((
    contract: any,
    excludedReceiptId: string | null = editingId
  ) => getContractFrameLogs(contract)
      .filter((log: StockTransaction) =>
        excludedReceiptId === null || String(log.id) !== String(excludedReceiptId)
      )
      .reduce(
        (sum: number, log: StockTransaction) => sum + getReceiptContractQuantity(log, contract),
        0
      ), [editingId, getContractFrameLogs, getReceiptContractQuantity]);

  // TÌM HỢP ĐỒNG ĐỂ TÍNH SỐ LƯỢNG CÒN LẠI
  const matchedContract = transType === 'NK_KHUNG' && !isSupplementalFrameReceipt
    ? selectedSubContract
    : transType === 'NK'
    ? parentContracts.find((c: any) =>
      String(c.productCode || '').trim().toLowerCase() === selectedProductCode.trim().toLowerCase() &&
      (
        (contractNo && String(c.contractNo || '').trim().toLowerCase() === contractNo.trim().toLowerCase()) ||
        (!contractNo && selectedCompanyContractIds.includes(String(c.id)))
      )
    )
    : undefined;
  const companyContractsForReceipt = selectedCompanyContracts.length > 0
    ? selectedCompanyContracts
    : transType === 'NK' && matchedContract
      ? [matchedContract]
      : [];

  const frameIssuedQuantity = selectedSubContract
    ? Math.max(
      Number(selectedSubContract.totalActualExported) || 0,
      (Array.isArray(selectedSubContract.exportLogs) ? selectedSubContract.exportLogs : [])
        .reduce((sum: number, log: any) => sum + (Number(log.actualQty) || 0), 0)
    )
    : 0;
  const totalContractQty = returnSlipReceiptMode
    ? Number(selectedReturnAllocation?.allocation.quantity) || 0
    : transType === 'NK_KHUNG' && !isSupplementalFrameReceipt
    ? frameIssuedQuantity
    : transType === 'NK' && companyContractsForReceipt.length > 0
      ? companyContractsForReceipt.reduce(
        (sum: number, contract: any) => sum + (Number(contract.quantity) || 0),
        0
      )
      : 0;

  const totalReceivedQty = transType === 'NK' && companyContractsForReceipt.length > 0
    ? companyContractsForReceipt.reduce(
      (sum: number, contract: any) => sum + getCompanyContractReceivedQuantity(contract),
      0
    )
    : returnSlipReceiptMode
      ? masterLogs
        .filter(log =>
          String(log.sourceReturnSlipId || '') === String(selectedReturnAllocation?.slip.id || '') &&
          String(log.sourceReturnLineId || '') === String(selectedReturnAllocation?.line.id || '') &&
          String(log.sourceReturnContractId || '') === String(selectedReturnAllocation?.allocation.contractId || '') &&
          String(log.id) !== String(editingId)
        )
        .reduce(
          (sum: number, log: StockTransaction) =>
            sum + getReceiptContractQuantity(log, selectedSubContract || matchedContract),
          0
        )
      : masterLogs
        .filter((log: StockTransaction) => {
          const isRelevantReceipt = transType === 'NK'
            ? isCompanyFrameReceipt(log)
            : transType === 'NK_KHUNG' && !isCompanyFrameReceipt(log) &&
              (String(log.slipNo || '').toUpperCase().startsWith('KS') || log.type === 'NK_KHUNG' || log.type === 'KS');
          const matchCode = String(log.productCode || '').trim().toLowerCase() === selectedProductCode.trim().toLowerCase();
          const matchContract = transType === 'NK_KHUNG' && !isSupplementalFrameReceipt && selectedSubContract
            ? (
              String(log.sourceContractId || '') === String(selectedSubContract.id) ||
              (
                !log.sourceContractId &&
                String(log.contractNo || '').trim().toLowerCase() === String(selectedSubContract.contractNo || '').trim().toLowerCase()
              )
            )
            : contractNo ? String(log.contractNo || '').trim().toLowerCase() === contractNo.trim().toLowerCase() : true;
          return isRelevantReceipt && matchCode && matchContract &&
            (transType !== 'NK_KHUNG' || isSupplementalFrameReceipt ||
              !selectedSubContract ||
              String(log.sourceContractId || '') === String(selectedSubContract.id) ||
              (
                !log.sourceContractId &&
                (
                  (
                    String(log.contractNo || '').trim().toLowerCase() === String(selectedSubContract.contractNo || '').trim().toLowerCase() &&
                    Boolean(log.contractNo)
                  ) ||
                  (
                    !log.contractNo &&
                    String(log.craftGroupLeader || '').trim().toLowerCase() === String(selectedSubContract.craftGroupLeader || '').trim().toLowerCase()
                  )
                )
              )) &&
            String(log.id) !== String(editingId);
        })
        .reduce((sum: number, log: StockTransaction) => sum + (
          trackedFrameReceiptMode
            ? getReceiptContractQuantity(log, selectedSubContract || matchedContract)
            : Number(log.quantity) || 0
        ), 0);

  const remainingQty = totalContractQty > 0 ? Math.max(0, totalContractQty - totalReceivedQty) : 0;
  const enteredSizeQuantity = Object.values(sizeQuantities)
    .reduce<number>((sum, value) => sum + (Number(value) || 0), 0);
  const currentReturnQuantity = trackedFrameReceiptMode && isSetProduct
    ? unitOption === 'BO'
      ? Number(quantity) || 0
      : unitOption === 'CAI'
        ? enteredSizeQuantity / maxAllowedSizes
        : (Number(quantity) || 0) + enteredSizeQuantity / maxAllowedSizes
    : Number(quantity) || 0;
  const remainingAfterCurrentReturn = Math.max(0, totalContractQty - totalReceivedQty - currentReturnQuantity);
  const isFrameReceiptOverLimit = trackedFrameReceiptMode &&
    (Boolean(selectedSubContract) || returnSlipReceiptMode) &&
    currentReturnQuantity > remainingQty + (returnSlipReceiptMode ? 1e-8 : 0);
  const companyReceiptInputUnit = !isSetProduct
    ? String(companyContractsForReceipt[0]?.unit || 'Cái')
    : unitOption === 'BO'
      ? 'Bộ'
      : unitOption === 'CAI'
        ? 'Cái (Từng Size)'
        : `Bộ (${Number(quantity) || 0} bộ) + [Từng Size]`;
  const currentCompanyReceiptQuantity = getReceiptContractQuantity({
    quantity: Number(quantity) || 0,
    productCode: selectedProductCode,
    unit: companyReceiptInputUnit,
    sizeQuantities: Object.fromEntries(
      Object.entries(sizeQuantities).map(([size, value]) => [size, Number(value) || 0])
    )
  }, companyContractsForReceipt[0] || matchedContract);
  const isCompanyReceiptOverLimit = transType === 'NK' &&
    totalContractQty > 0 &&
    currentCompanyReceiptQuantity > remainingQty;

  useEffect(() => {
    if (initialFrameReceiptContractId === undefined || initialFrameReceiptContractId === null) return;
    const contract = parentContracts.find(
      (item: any) => String(item.id) === String(initialFrameReceiptContractId)
    );
    if (!contract) return;
    const received = getCompanyContractReceivedQuantity(contract, null);
    const remaining = Math.max(0, (Number(contract.quantity) || 0) - received);

    setEditingId(null);
    setIsSupplementalFrameReceipt(true);
    setTransType('NK');
    setTransDate(getTodayISO());
    setContractNo(String(contract.contractNo || ''));
    setSelectedCompanyContractIds([String(contract.id)]);
    setSelectedWeavingGroup('');
    setWeavingGroupQuery('');
    setSelectedSubContractId('');
    setSelectedReturnAllocationKey('');
    setSelectedProductCode(String(contract.productCode || ''));
    setProductName(String(contract.productName || ''));
    setPartnerName(getCompanyContractLabel(contract));
    setDriverName('');
    setQuantity(String(remaining || ''));
    setNote('');
    setTransactionImage('');
    setAttachmentFile(null);
    setExistingAttachments([]);
    setSizeQuantities({});
    setAccompanyingMaterials([createAccompanyingMaterialRow()]);
    setShowForm(true);
    setActiveTab('NK_KHUNG');
    onInitialFrameReceiptHandled?.();
  }, [
    initialFrameReceiptContractId,
    getCompanyContractReceivedQuantity,
    getCompanyContractLabel,
    onInitialFrameReceiptHandled,
    parentContracts,
    getReceiptContractQuantity
  ]);

  useEffect(() => {
    if (selectedProductCode && isSetProduct) {
      setSizeQuantities(current => {
        const contractSizeKeys = Object.keys(
          selectedSubContractSizeQuantities || selectedReturnSizeQuantities || {}
        );
        const sizeKeys = contractSizeKeys.length
          ? contractSizeKeys
          : Array.from({ length: maxAllowedSizes }, (_, index) => `Cái ${index + 1}`);
        const newMap: { [key: string]: string } = {};
        sizeKeys.forEach(sizeName => {
          newMap[sizeName] = hasSelectedReturnAllocation && !editingId
            ? ''
            : current[sizeName] || '';
        });
        const unchanged = Object.keys(newMap).length === Object.keys(current).length &&
          Object.entries(newMap).every(([key, value]) => current[key] === value);
        return unchanged ? current : newMap;
      });
    }
  }, [
    selectedProductCode,
    isSetProduct,
    selectedSubContractId,
    selectedSubContractSizeQuantities,
    selectedReturnAllocationKey,
    selectedReturnSizeQuantities,
    hasSelectedReturnAllocation,
    editingId,
    maxAllowedSizes
  ]);

  const generateSlipNo = useCallback((type: 'NK' | 'NK_KHUNG', partner: string) => {
    const yearShort = getYear2Digits();
    const cleanPartner = partner 
      ? partner.toUpperCase().replace(/(CTY|CÔNG TY|CP|CỔ PHẦN|TNHH)/g, '').trim().split(/\s+/)[0] || 'ARTEX' 
      : 'ARTEX';
      
    const count = masterLogs.filter((l: any) => {
      const s = String(l.slipNo || '').toUpperCase();
      const t = String(l.type || '').toUpperCase();
      if (type === 'NK_KHUNG') return s.startsWith('KS') || t === 'NK_KHUNG' || t === 'KS';
      return s.startsWith('NK') || t === 'NK' || t === 'NHAP';
    }).length + 1;
    
    const seq = count < 10 ? `0${count}` : `${count}`;

    if (type === 'NK_KHUNG') {
      return `KS-${seq}-${cleanPartner}-${yearShort}`;
    } else if (type === 'NK') {
      return `NK-${seq}/${yearShort}`;
    }
    return `NK-${seq}/${yearShort}`;
  }, [masterLogs]);

  useEffect(() => {
    if (!editingId) {
      setSlipNo(generateSlipNo(transType, partnerName));
    }
  }, [transType, partnerName, editingId, generateSlipNo]);

  const handleProductSelect = (code: string) => {
    setSelectedProductCode(code);
    if (!code.trim()) {
      setSelectedCompanyContractIds([]);
      setContractNo('');
      setProductName('');
      setPartnerName('');
      setQuantity('1');
      setSizeQuantities({});
      return;
    }

    const matchingContracts = parentContracts.filter((contract: any) =>
      String(contract.productCode || '').trim().toLowerCase() === code.trim().toLowerCase()
    );
    if (matchingContracts.length === 0) {
      setSelectedCompanyContractIds([]);
      setContractNo('');
      setProductName('');
      setPartnerName('');
      setQuantity('1');
      setSizeQuantities({});
      return;
    }

    const contractNoKey = contractNo.trim().toLowerCase();
    const matched = matchingContracts.find((contract: any) =>
      contractNoKey && String(contract.contractNo || '').trim().toLowerCase() === contractNoKey
    ) || matchingContracts.find((contract: any) =>
      (Number(contract.quantity) || 0) - getCompanyContractReceivedQuantity(contract) > 1e-8
    ) || matchingContracts[0];
    
    if (matched) {
      setProductName(matched.productName || '');
      setContractNo(matched.contractNo || '');
      setSelectedCompanyContractIds([String(matched.id)]);
      setPartnerName(getCompanyContractLabel(matched));
      const option = matched.itemTypeOption || 'BO';
      setUnitOption(option === 'CAI' || option === 'CA_HAI' ? option : 'BO');
      const sizeCount = getMaxSizesFromCode(code);
      setSizeQuantities(sizeCount > 1
        ? Object.fromEntries(Array.from({ length: sizeCount }, (_, index) => [`Cái ${index + 1}`, '']))
        : {});
      const remaining = Math.max(
        0,
        (Number(matched.quantity) || 0) - getCompanyContractReceivedQuantity(matched)
      );
      setQuantity(option === 'CAI' ? '1' : String(remaining || '1'));
    } else {
      setSelectedCompanyContractIds([]);
      setContractNo('');
      setProductName('');
      setPartnerName('');
    }
  };

  const handleProductCodeBlur = (code: string) => {
    const normalizedCode = code.trim().toLocaleLowerCase('vi');
    if (!normalizedCode || parentContracts.some((contract: any) =>
      String(contract.productCode || '').trim().toLocaleLowerCase('vi') === normalizedCode
    )) return;

    const confirmJump = window.confirm(
      `⚠️ Mã hàng [${code.trim()}] chưa có trong danh sách Hợp Đồng CTY!\n\n` +
      `Bạn có muốn chuyển sang giao diện "Tạo HĐ CTY" để tạo hợp đồng trước không?`
    );
    if (!confirmJump) return;
    if (onNavigateToTab) {
      onNavigateToTab('PARENT');
    } else {
      window.alert('Vui lòng chọn Tab "1. Tạo HĐ CTY" ở menu chính để khởi tạo hợp đồng này!');
    }
  };

  const handleCompanyContractToggle = (contractId: string, checked: boolean) => {
    const nextIds = checked
      ? [...selectedCompanyContractIds, contractId]
      : selectedCompanyContractIds.filter(id => id !== contractId);
    setSelectedCompanyContractIds(nextIds);
    const selectedContracts = nextIds
      .map(id => parentContracts.find((contract: any) => String(contract.id) === id))
      .filter((contract: any): contract is NonNullable<typeof contract> => Boolean(contract));
    const primaryContract = selectedContracts[0];
    setContractNo(String(primaryContract?.contractNo || ''));
    setPartnerName(selectedContracts.map(getCompanyContractLabel).filter(Boolean).join(', '));
    if (selectedContracts.length > 0 && (!isSetProduct || unitOption === 'BO')) {
      const remaining = selectedContracts.reduce((sum: number, contract: any) =>
        sum + Math.max(
          0,
          (Number(contract.quantity) || 0) - getCompanyContractReceivedQuantity(contract, null)
        ), 0);
      setQuantity(String(remaining || '1'));
    }
  };

  const handleReset = () => {
    clearDraft();
    setEditingId(null);
    setIsSupplementalFrameReceipt(false);
    setSelectedReturnAllocationKey('');
    setSelectedProductCode('');
    setSelectedCompanyContractIds([]);
    setProductName('');
    setContractNo('');
    setSelectedWeavingGroup('');
    setWeavingGroupQuery('');
    setSelectedSubContractId('');
    setQuantity('1');
    setNote('');
    setTransactionImage('');
    setDriverName('');
    setAttachmentFile(null);
    setExistingAttachments([]);
    setPartnerName('');
    setSizeQuantities({});
    setAccompanyingMaterials([createAccompanyingMaterialRow()]);
    setTransDate(getTodayISO());
    setTransType('NK_KHUNG');
  };

  const handleEditItem = (item: StockTransaction) => {
    setEditingId(item.id);
    const isCompanyReceipt = isCompanyFrameReceipt(item);
    const isReturnSlipReceipt = Boolean(item.sourceReturnSlipId);
    const isFrameReceipt = !isCompanyReceipt && isKhungItem(item);
    const linkedSubContract = isReturnSlipReceipt ? undefined : subContracts.find((contract: any) =>
      (item.sourceContractId && String(contract.id) === String(item.sourceContractId)) ||
      (
        String(contract.contractNo || '').trim().toLowerCase() === String(item.contractNo || '').trim().toLowerCase() &&
        String(contract.productCode || '').trim().toLowerCase() === String(item.productCode || '').trim().toLowerCase()
      )
    );
    setIsSupplementalFrameReceipt(!isReturnSlipReceipt && ((isFrameReceipt && !linkedSubContract) ||
      (isCompanyReceipt && (item.type === 'NK_KHUNG' || String(item.slipNo).toUpperCase().startsWith('KS')))));
    setSelectedReturnAllocationKey(isReturnSlipReceipt
      ? JSON.stringify([item.sourceReturnSlipId, item.sourceReturnLineId || '', item.sourceReturnContractId || ''])
      : '');
    setSelectedWeavingGroup(linkedSubContract ? String(linkedSubContract.craftGroupLeader || '') : item.craftGroupLeader || '');
    setWeavingGroupQuery(linkedSubContract ? String(linkedSubContract.craftGroupLeader || '') : item.craftGroupLeader || '');
    setSelectedSubContractId(linkedSubContract ? String(linkedSubContract.id) : '');
    setTransType(isReturnSlipReceipt ? 'NK_KHUNG' : isCompanyReceipt ? 'NK' : isFrameReceipt ? 'NK_KHUNG' : item.type as any);
    setSlipNo(item.slipNo);
    setTransDate(item.date);
    setContractNo(item.contractNo || '');
    const savedCompanyContractIds = Array.isArray(item.contractIds) && item.contractIds.length > 0
      ? item.contractIds
      : item.contractId !== undefined
        ? [item.contractId]
        : Array.isArray(item.contractAllocations)
          ? item.contractAllocations.map(allocation => allocation.contractId)
          : (() => {
            const legacyContract = parentContracts.find((contract: any) =>
              String(contract.contractNo || '').trim().toLowerCase() ===
                String(item.contractNo || '').trim().toLowerCase() &&
              String(contract.productCode || '').trim().toLowerCase() ===
                String(item.productCode || '').trim().toLowerCase()
            );
            return legacyContract ? [legacyContract.id] : [];
          })();
    setSelectedCompanyContractIds(savedCompanyContractIds.map(String));
    setSelectedProductCode(item.productCode || '');
    setProductName(item.productName || '');
    setQuantity(String(item.quantity || 1));
    setPartnerName(item.partnerName || item.partner || '');
    setDriverName(item.driverName || '');
    setNote(item.note || '');
    setTransactionImage(item.image || item.imageProof || '');
    setAttachmentFile(null);
    setExistingAttachments(Array.isArray(item.attachments) ? item.attachments : []);
    setAccompanyingMaterials(Array.isArray(item.accompanyingMaterials) && item.accompanyingMaterials.length
      ? item.accompanyingMaterials.filter(Boolean).map((material, index) => ({
      id: `${item.id}-material-${index}`,
      materialId: material.materialId,
      materialCode: material.materialCode,
      materialName: material.materialName,
      query: `${material.materialCode} - ${material.materialName}`,
      unit: material.unit,
      quantity: String(material.quantity),
      unitPrice: String(Number(material.unitPrice) || 0),
      isDropdownOpen: false
    })) : [createAccompanyingMaterialRow()]);
    setShowForm(true);

    if (item.unit?.includes('Cả Bộ') || item.unit?.includes('Bộ (')) {
      setUnitOption('CA_HAI');
    } else if (item.unit?.includes('Từng Size') || item.unit?.includes('Cái')) {
      setUnitOption('CAI');
    } else {
      setUnitOption('BO');
    }

    if (item.sizeQuantities) {
      const strMap: { [key: string]: string } = {};
      Object.keys(item.sizeQuantities).forEach(k => {
        strMap[k] = String(item.sizeQuantities![k]);
      });
      setSizeQuantities(strMap);
    }

    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

const handleSaveTransaction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submissionLock.current) return;
    if (!selectedProductCode) {
      alert('Vui lòng chọn hoặc nhập Mã Hàng!');
      return;
    }
    const companyContractsForCode = parentContracts.filter((contract: any) =>
      String(contract.productCode || '').trim().toLocaleLowerCase('vi') ===
        selectedProductCode.trim().toLocaleLowerCase('vi')
    );
    if (transType === 'NK' && companyContractsForCode.length > 0 &&
      companyContractsForReceipt.length === 0) {
      alert('Vui lòng tích chọn ít nhất một HĐ CTY để phân bổ phiếu nhập khung.');
      return;
    }
    if (transType === 'NK_KHUNG' && !isSupplementalFrameReceipt && !returnSlipReceiptMode && !selectedSubContract) {
      alert('Vui lòng chọn Tên Tổ Đan và hợp đồng/mã hàng tương ứng trước khi nhập khung.');
      return;
    }
    if (frameReceiptMode && !weavingGroups.some(group =>
      group.trim().toLowerCase() === selectedWeavingGroup.trim().toLowerCase()
    )) {
      alert('Vui lòng chọn Tổ Đan từ danh sách hợp đồng đang hoạt động.');
      return;
    }
    if ((frameReceiptMode || returnSlipReceiptMode) && totalContractQty <= 0) {
      alert('Hợp đồng Tổ Đan chưa ghi nhận số khung đã phát. Chưa thể lập phiếu nhận khung.');
      return;
    }

    let totalQtyNum = Number(quantity) || 0;
    let finalUnit = transType === 'NK'
      ? String(companyContractsForReceipt[0]?.unit || 'Cái')
      : 'Cái';
    const detailParts: string[] = [];

    if (isSetProduct) {
      if (unitOption === 'BO') {
        finalUnit = 'Bộ';
      } else if (unitOption === 'CAI' || unitOption === 'CA_HAI') {
        let caiTotal = 0;
        Object.keys(sizeQuantities).forEach(s => {
          const q = Number(sizeQuantities[s]) || 0;
          if (q > 0) {
            caiTotal += q;
            detailParts.push(`${q} ${s.toLowerCase()}`);
          }
        });

        if (unitOption === 'CAI') {
          totalQtyNum = caiTotal > 0 ? caiTotal : totalQtyNum;
          finalUnit = detailParts.length > 0 ? detailParts.join(', ') : 'Cái (Từng Size)';
        } else {
          finalUnit = `Bộ (${totalQtyNum} bộ) + [${detailParts.join(', ')}]`;
        }
      }
    }

    if ((trackedFrameReceiptMode ? currentReturnQuantity : totalQtyNum) <= 0) {
      alert('Số lượng phải lớn hơn 0!');
      return;
    }
    if (trackedFrameReceiptMode && isSetProduct && unitOption === 'CAI' && enteredSizeQuantity <= 0) {
      alert('Vui lòng nhập số lượng khung trả theo từng cái/size.');
      return;
    }

    const rowsWithInput = accompanyingMaterials.filter(row =>
      row.query.trim() || row.quantity.trim() || row.unitPrice.trim() || row.materialId !== null
    );
    if (rowsWithInput.some(row =>
      row.materialId === null ||
      !Number.isFinite(Number(row.quantity)) || Number(row.quantity) <= 0 ||
      !row.unitPrice.trim() || !Number.isFinite(Number(row.unitPrice)) || Number(row.unitPrice) < 0
    )) {
      alert('Vui lòng chọn nguyên phụ liệu, nhập số lượng lớn hơn 0 và đơn giá hợp lệ cho từng dòng!');
      return;
    }
    const savedAccompanyingMaterials: AccompanyingMaterial[] = rowsWithInput.flatMap(row => {
      if (row.materialId === null) return [];
      const material = materialItems.find((item: CategoryItem) => item.id === row.materialId);
      return [{
        materialId: row.materialId,
        materialCode: material?.code || row.materialCode,
        materialName: material?.name || row.materialName,
        quantity: Number(row.quantity),
        unitPrice: Number(row.unitPrice),
        amount: Number(row.quantity) * Number(row.unitPrice),
        unit: row.unit
      }];
    });

    // Giữ giới hạn nhận khung theo HĐ Tổ Đan; phiếu từ công ty chỉ cảnh báo khi vượt phần còn nhận.
    const quantityToValidate = trackedFrameReceiptMode ? currentReturnQuantity : totalQtyNum;
    const allowedMax = remainingQty;
    if (transType === 'NK_KHUNG' &&
      totalContractQty > 0 && quantityToValidate > allowedMax) {
      alert(
        `❌ KHÔNG THỂ LƯU PHIẾU!\n\n` +
        `• Tổng số lượng theo Hợp đồng: ${totalContractQty}\n` +
        `• Đã nhận trước đó: ${totalReceivedQty}\n` +
        `• Còn lại chưa nhận: ${remainingQty}\n\n` +
        `Số lượng bạn nhập vượt quá số khung còn lại đã xuất cho hợp đồng!`
      );
      return;
    }

    const finalSlipNo = slipNo || generateSlipNo(transType, partnerName);
    const companyContractsForPayload = transType === 'NK'
      ? companyContractsForReceipt
      : [];
    const companyContractIdsForPayload = companyContractsForPayload.map((contract: any) => contract.id);
    const companyPartnerNameForPayload = companyContractsForPayload.length > 0
      ? companyContractsForPayload.map(getCompanyContractLabel).filter(Boolean).join(', ')
      : partnerName;
    const companyReceiptQuantityInContractUnits = companyContractsForPayload.length > 0
      ? getReceiptContractQuantity({
        quantity: totalQtyNum,
        productCode: selectedProductCode,
        unit: finalUnit,
        sizeQuantities: Object.fromEntries(
          Object.entries(sizeQuantities).map(([size, value]) => [size, Number(value) || 0])
        )
      }, companyContractsForPayload[0])
      : 0;
    const companyContractAllocations: CompanyContractReceiptAllocation[] = [];
    let remainingCompanyReceiptQuantity = companyReceiptQuantityInContractUnits;
    companyContractsForPayload.forEach((contract: any) => {
      if (remainingCompanyReceiptQuantity <= 0) return;
      const alreadyReceived = getCompanyContractReceivedQuantity(contract);
      const contractRemaining = Math.max(0, (Number(contract.quantity) || 0) - alreadyReceived);
      const allocatedQuantity = Math.min(remainingCompanyReceiptQuantity, contractRemaining);
      if (allocatedQuantity > 0) {
        companyContractAllocations.push({
          contractId: contract.id,
          contractNo: String(contract.contractNo || ''),
          quantity: allocatedQuantity
        });
        remainingCompanyReceiptQuantity -= allocatedQuantity;
      }
    });
    if (remainingCompanyReceiptQuantity > 0 && companyContractsForPayload.length > 0) {
      const lastContract = companyContractsForPayload[companyContractsForPayload.length - 1];
      const lastAllocation = companyContractAllocations.find(allocation =>
        String(allocation.contractId) === String(lastContract.id)
      );
      if (lastAllocation) {
        lastAllocation.quantity += remainingCompanyReceiptQuantity;
      } else {
        companyContractAllocations.push({
          contractId: lastContract.id,
          contractNo: String(lastContract.contractNo || ''),
          quantity: remainingCompanyReceiptQuantity
        });
      }
    }
    submissionLock.current = true;
    setIsSubmitting(true);

    const payload: StockTransaction = {
      id: editingId || `TRANS-${crypto.randomUUID()}`,
      type: transType,
      slipNo: finalSlipNo,
      date: transDate,
      contractNo: companyContractsForPayload.length > 0
        ? String(companyContractsForPayload[0].contractNo || contractNo)
        : contractNo,
      contractId: companyContractsForPayload[0]?.id,
      contractIds: companyContractIdsForPayload.length > 0 ? companyContractIdsForPayload : undefined,
      contractAllocations: companyContractAllocations.length > 0 ? companyContractAllocations : undefined,
      sourceContractId: transType === 'NK_KHUNG' && frameReceiptMode
        ? selectedSubContract?.id
        : undefined,
      sourceReturnSlipId: returnSlipReceiptMode ? selectedReturnAllocation?.slip.id : undefined,
      sourceReturnLineId: returnSlipReceiptMode ? String(selectedReturnAllocation?.line.id || '') : undefined,
      sourceReturnContractId: returnSlipReceiptMode ? selectedReturnAllocation?.allocation.contractId : undefined,
      craftGroupLeader: transType === 'NK_KHUNG' && frameReceiptMode
        ? String(selectedSubContract?.craftGroupLeader || selectedWeavingGroup)
        : returnSlipReceiptMode ? String(selectedReturnAllocation?.line.artisanName || '') : undefined,
      returnQuantityInContractUnits: trackedFrameReceiptMode
        ? currentReturnQuantity
        : undefined,
      productCode: selectedProductCode,
      productName,
      quantity: totalQtyNum,
      unit: finalUnit,
      partnerName: transType === 'NK' ? companyPartnerNameForPayload : partnerName,
      partner: transType === 'NK' ? companyPartnerNameForPayload : partnerName,
      driverName: driverName.trim(),
      note,
      image: transactionImage,
      imageProof: transactionImage,
      attachments: existingAttachments.length > 0 ? existingAttachments : undefined,
      sizeQuantities: (isSetProduct && (unitOption === 'CAI' || unitOption === 'CA_HAI')) ? sizeQuantities : undefined,
      accompanyingMaterials: savedAccompanyingMaterials
    };

    const savedAsFrameReturn = frameReceiptMode && Boolean(selectedSubContract);
    const uploadedPaths: string[] = [];
    try {
      if (attachmentFile) {
        if (!supabase || !user?.id) {
          throw new Error('Chưa có phiên Supabase đang đăng nhập để lưu chứng từ.');
        }

        const isPdf = attachmentFile.type === 'application/pdf' || /\.pdf$/i.test(attachmentFile.name);
        if (!isPdf && !attachmentFile.type.startsWith('image/')) {
          throw new Error('Chỉ hỗ trợ ảnh hoặc tệp PDF.');
        }

        const storage = supabase.storage.from(INVENTORY_ATTACHMENT_BUCKET);
        const attachmentId = crypto.randomUUID();
        const safeSlipId = String(payload.id).replace(/[^a-zA-Z0-9_-]/g, '_');
        const basePath = `${user.id}/inventory-slips/${safeSlipId}/${attachmentId}`;
        let uploadedAttachment: ContractSettlementAttachment;

        if (isPdf) {
          if (attachmentFile.size > MAX_INVENTORY_PDF_SIZE_BYTES) {
            throw new Error('Tệp PDF vượt giới hạn 20 MB.');
          }
          const storagePath = `${basePath}.pdf`;
          const { error } = await storage.upload(storagePath, attachmentFile, {
            contentType: 'application/pdf',
            cacheControl: '3600'
          });
          if (error) throw error;
          uploadedPaths.push(storagePath);
          uploadedAttachment = {
            id: attachmentId,
            name: attachmentFile.name,
            mimeType: 'application/pdf',
            fileSizeBytes: attachmentFile.size,
            storagePath,
            rotation: 0
          };
        } else {
          const variants = await compressProductImage(attachmentFile);
          const thumbnailPath = `${basePath}-thumb.${variants.thumbnail.type === 'image/webp' ? 'webp' : 'jpg'}`;
          const highResolutionPath = `${basePath}-hd.${variants.highResolution.type === 'image/webp' ? 'webp' : 'jpg'}`;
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
          uploadedAttachment = {
            id: attachmentId,
            name: attachmentFile.name,
            mimeType: variants.highResolution.type,
            fileSizeBytes: attachmentFile.size,
            storagePath: highResolutionPath,
            thumbnailPath,
            highResolutionPath,
            rotation: 0
          };
        }

        payload.attachments = [...existingAttachments, uploadedAttachment];
      }

      const saved = editingId ? await handleUpdate(payload) : await handleAdd(payload);
      if (saved === undefined) throw new Error('Hệ thống chưa xác nhận đã lưu phiếu kho.');
    } catch (error) {
      let cleanupWarning = '';
      if (uploadedPaths.length && supabase) {
        const { error: cleanupError } = await supabase.storage.from(INVENTORY_ATTACHMENT_BUCKET).remove(uploadedPaths);
        if (cleanupError) {
          console.error('Không thể dọn tệp phiếu kho chưa được gắn vào bản ghi:', cleanupError);
          cleanupWarning = ' Một số tệp tải dở có thể còn trong Storage.';
        }
      }
      console.error('Không thể lưu phiếu kho hoặc tải chứng từ:', error);
      const message = error instanceof Error ? error.message : 'Lỗi không xác định khi lưu phiếu kho.';
      alert(`❌ Không thể lưu phiếu kho. ${message}${cleanupWarning}`);
      submissionLock.current = false;
      setIsSubmitting(false);
      return;
    }

    if (!editingId) {
      void logDailyAction({
        actionType: 'CREATE_IMPORT',
        title: `Tạo phiếu nhập ${finalSlipNo}`,
        description: `${payload.productName} (${payload.productCode}), số lượng ${payload.quantity} ${payload.unit}${payload.partnerName ? `, đối tác ${payload.partnerName}` : ''}${payload.driverName ? `, tài xế ${payload.driverName}` : ''}${payload.note ? `. Ghi chú: ${payload.note}` : ''}`,
        referenceId: payload.id
      }).catch(error => console.error('Đã lưu phiếu nhập nhưng không thể ghi nhật ký:', error));
    }
    clearDraft();

    if (savedAsFrameReturn && selectedSubContract) {
      setFrameReceiptPreview({
        receipt: payload,
        contract: selectedSubContract,
        issuedQuantity: totalContractQty,
        returnedBefore: totalReceivedQty,
        returnedThisTime: currentReturnQuantity,
        returnedAfter: totalReceivedQty + currentReturnQuantity
      });
      setActiveTab('NK_KHUNG');
    } else {
      alert(`✅ Đã lưu phiếu [${finalSlipNo}] vào hệ thống thành công!`);
      handleReset();
      setActiveTab(isSupplementalFrameReceipt ? 'KS_INCOMPLETE' : transType === 'NK_KHUNG' ? 'NK_KHUNG' : transType);
    }
    submissionLock.current = false;
    setIsSubmitting(false);
  };

  const formatDateVN = (dateStr: string) => {
    if (!dateStr) return '';
    const normalizedDate = String(dateStr);
    const parts = normalizedDate.split('T')[0].split('-');
    if (parts.length === 3) return `${parts[2]}/${parts[1]}/${parts[0]}`;
    return normalizedDate;
  };

  const openSlipAttachment = async (attachment: ContractSettlementAttachment) => {
    if (!supabase) {
      alert('Không thể mở chứng từ: chưa kết nối Supabase.');
      return;
    }
    try {
      const { data, error } = await supabase.storage
        .from(INVENTORY_ATTACHMENT_BUCKET)
        .createSignedUrl(attachment.storagePath, 60 * 60);
      if (error) throw error;
      setViewedSlipAttachment({ attachment, url: data.signedUrl });
    } catch (error) {
      console.error(`Không thể mở chứng từ phiếu kho ${attachment.name}:`, error);
      alert(`Không thể mở chứng từ. ${error instanceof Error ? error.message : 'Lỗi không xác định từ Supabase Storage.'}`);
    }
  };

  const isKhungItem = (i: any) => {
    if (!i) return false;
    if (i.sourceReturnSlipId || i.sourceContractId || i.craftGroupLeader) return true;
    const slip = String(i.slipNo || '').toUpperCase();
    const type = String(i.type || '').toUpperCase();
    if (isCompanyFrameReceipt(i)) return false;
    return slip.startsWith('KS') || type === 'NK_KHUNG' || type === 'KS';
  };

  const isNKItem = (i: any) => {
    if (!i) return false;
    return isCompanyFrameReceipt(i) && !i.sourceReturnSlipId;
  };

  const managedReceiptLogs = masterLogs.filter(item => isNKItem(item) || isKhungItem(item));
  const countAll = managedReceiptLogs.length;
  const countKhungSon = managedReceiptLogs.filter(isKhungItem).length;
  const countNK = managedReceiptLogs.filter(isNKItem).length;

  const getSubContractForReceipt = (item: StockTransaction) => subContracts.find((contract: any) =>
    (item.sourceContractId && String(contract.id) === String(item.sourceContractId)) ||
    (
      Boolean(item.contractNo) &&
      String(contract.contractNo || '').trim().toLowerCase() === String(item.contractNo || '').trim().toLowerCase() &&
      String(contract.productCode || '').trim().toLowerCase() === String(item.productCode || '').trim().toLowerCase()
    ) ||
    (
      !item.contractNo &&
      String(contract.craftGroupLeader || '').trim().toLowerCase() ===
        String(item.craftGroupLeader || item.partnerName || item.partner || '').trim().toLowerCase() &&
      String(contract.productCode || '').trim().toLowerCase() === String(item.productCode || '').trim().toLowerCase()
    )
  );

  const getReturnedQuantityForSubContract = (contract: any) => masterLogs
    .filter((log: StockTransaction) => {
      if (log.sourceReturnSlipId) return false;
      if (!isKhungItem(log)) return false;
      if (log.sourceContractId) return String(log.sourceContractId) === String(contract.id);
      const sameCode = String(log.productCode || '').trim().toLowerCase() ===
        String(contract.productCode || '').trim().toLowerCase();
      if (!sameCode) return false;
      if (log.contractNo) {
        return String(log.contractNo).trim().toLowerCase() === String(contract.contractNo || '').trim().toLowerCase();
      }
      return String(log.craftGroupLeader || log.partnerName || log.partner || '').trim().toLowerCase() ===
        String(contract.craftGroupLeader || '').trim().toLowerCase();
    })
    .reduce((sum: number, log: StockTransaction) => sum + getReceiptContractQuantity(log, contract), 0);

  const handleSendFrameReceiptToZalo = async (
    item: StockTransaction,
    contractOverride?: any,
    receiptStats?: { issued: number; returned: number }
  ) => {
    window.open('https://chat.zalo.me/', '_blank', 'noopener,noreferrer');

    const linkedContract = contractOverride || getSubContractForReceipt(item);
    const contract = linkedContract || {
      craftGroupLeader: item.craftGroupLeader || item.partnerName || item.partner || '',
      contractNo: item.contractNo || '',
      parentContractNo: item.contractNo || '',
      productCode: item.productCode || '',
      productName: item.productName || '',
      unit: item.unit || 'Bộ'
    };
    const issuedQuantity = receiptStats?.issued ?? (linkedContract
      ? Math.max(
        Number(contract.totalActualExported) || 0,
        (Array.isArray(contract.exportLogs) ? contract.exportLogs : [])
          .reduce((sum: number, log: any) => sum + (Number(log.actualQty) || 0), 0)
      )
      : 0);
    const returnedAfter = receiptStats?.returned ?? (
      linkedContract ? getReturnedQuantityForSubContract(contract) : 0
    );
    const returnedThisTime = item.returnQuantityInContractUnits !== undefined
      ? Number(item.returnQuantityInContractUnits) || 0
      : getReceiptContractQuantity(item, contract);
    const returnedBefore = Math.max(0, returnedAfter - returnedThisTime);

    setFrameReceiptPreview({
      receipt: item,
      contract,
      issuedQuantity,
      returnedBefore,
      returnedThisTime,
      returnedAfter
    });
    try {
      if (!frameReceiptPrintAreaRef.current) {
        await new Promise<void>(resolve => {
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
        });
      }
      const previewElement = frameReceiptPrintAreaRef.current;
      if (!previewElement) {
        throw new Error('Không tìm thấy nội dung xem trước để xuất ảnh phiếu.');
      }

      const { default: html2canvas } = await import('html2canvas');
      const canvas = await html2canvas(previewElement, {
        scale: Math.max(2, window.devicePixelRatio || 1),
        backgroundColor: '#ffffff',
        useCORS: true,
        logging: false,
        onclone: (_document, clonedElement) => {
          clonedElement.style.height = `${previewElement.scrollHeight}px`;
          clonedElement.style.maxHeight = 'none';
          clonedElement.style.overflow = 'visible';
        }
      });
      const imageBlob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(blob => {
          if (blob) resolve(blob);
          else reject(new Error('Trình duyệt không tạo được ảnh PNG từ phiếu.'));
        }, 'image/png');
      });
      const imageFileName = `${String(item.slipNo || 'phieu-nhap-khung').replace(/[^\w-]+/g, '_')}.png`;

      if (navigator.clipboard?.write && typeof ClipboardItem !== 'undefined') {
        try {
          await navigator.clipboard.write([
            new ClipboardItem({ 'image/png': imageBlob })
          ]);
          window.alert('Đã mở Zalo và sao chép ảnh phiếu vào clipboard. Hãy dán ảnh trong cuộc trò chuyện để gửi.');
          return;
        } catch (clipboardError) {
          console.error('Không thể sao chép ảnh phiếu vào clipboard; sẽ tải ảnh xuống:', clipboardError);
        }
      }

      const imageUrl = URL.createObjectURL(imageBlob);
      const downloadLink = document.createElement('a');
      downloadLink.href = imageUrl;
      downloadLink.download = imageFileName;
      downloadLink.click();
      window.setTimeout(() => URL.revokeObjectURL(imageUrl), 1000);
      window.alert('Đã mở Zalo và tải ảnh phiếu PNG xuống. Hãy đính kèm ảnh vừa tải để gửi.');
    } catch (imageError) {
      console.error('Không thể xuất ảnh phiếu nhập khung:', imageError);
      window.alert(imageError instanceof Error
        ? `Đã mở Zalo nhưng không xuất được ảnh phiếu: ${imageError.message}`
        : 'Đã mở Zalo nhưng không xuất được ảnh phiếu. Vui lòng thử lại.');
    }
  };

  const frameContractProgress: Array<{
    contract: any;
    receiptLogs: any[];
    receivedQty: number;
    contractQty: number;
    remainingQty: number;
    isComplete: boolean;
  }> = parentContracts.map((contract: any) => {
    const receiptLogs = getContractFrameLogs(contract).filter((log: StockTransaction) =>
      editingId === null || String(log.id) !== String(editingId)
    );
    const receivedQty = receiptLogs.reduce(
      (sum: number, log: any) => sum + getReceiptContractQuantity(log, contract),
      0
    );
    const contractQty = Number(contract.quantity) || 0;
    return {
      contract,
      receiptLogs,
      receivedQty,
      contractQty,
      remainingQty: Math.max(0, contractQty - receivedQty),
      isComplete: contractQty > 0 && receivedQty >= contractQty
    };
  });
  const companyReceiptContractsForCode = selectedProductCode.trim()
    ? frameContractProgress.filter(progress =>
      String(progress.contract.productCode || '').trim().toLocaleLowerCase('vi') ===
        selectedProductCode.trim().toLocaleLowerCase('vi')
    )
    : [];
  const selectedCompanyReceiptProgress = selectedCompanyContractIds
    .map(id => companyReceiptContractsForCode.find(progress => String(progress.contract.id) === id))
    .filter((progress): progress is typeof companyReceiptContractsForCode[number] => Boolean(progress));
  const selectedCompanyReceiptAvailable = selectedCompanyReceiptProgress.reduce(
    (sum, progress) => sum + progress.remainingQty,
    0
  );
  let previewQuantityToAllocate = currentCompanyReceiptQuantity;
  const companyReceiptFifoPreview = new Map<string, number>();
  selectedCompanyReceiptProgress.forEach(progress => {
    const id = String(progress.contract.id);
    const allocation = Math.min(previewQuantityToAllocate, progress.remainingQty);
    if (allocation > 0) companyReceiptFifoPreview.set(id, allocation);
    previewQuantityToAllocate -= allocation;
  });
  if (previewQuantityToAllocate > 0 && selectedCompanyReceiptProgress.length > 0) {
    const lastId = String(selectedCompanyReceiptProgress[selectedCompanyReceiptProgress.length - 1].contract.id);
    companyReceiptFifoPreview.set(lastId, (companyReceiptFifoPreview.get(lastId) || 0) + previewQuantityToAllocate);
  }
  const incompleteFrameContracts = frameContractProgress.filter(progress => progress.remainingQty > 0);
  const companyProductCodes = Array.from(new Set(
    frameContractProgress
      .map(progress => String(progress.contract.productCode || '').trim())
      .filter(Boolean)
  ));
  const selectedContractReceiptCount = matchedContract ? getContractFrameLogs(matchedContract).length : 0;

  const startSupplementalFrameReceipt = (contract: any) => {
    setEditingId(null);
    setIsSupplementalFrameReceipt(true);
    setTransType('NK');
    setTransDate(getTodayISO());
    setContractNo(String(contract.contractNo || ''));
    setSelectedCompanyContractIds([String(contract.id)]);
    setSelectedProductCode(String(contract.productCode || ''));
    setProductName(String(contract.productName || ''));
    setPartnerName(getCompanyContractLabel(contract));
    setDriverName('');
    const remaining = Math.max(
      0,
      (Number(contract.quantity) || 0) - getCompanyContractReceivedQuantity(contract, null)
    );
    setQuantity(String(remaining || '1'));
    setNote('');
    setTransactionImage('');
    setAttachmentFile(null);
    setExistingAttachments([]);
    setSizeQuantities({});
    setShowForm(true);
    setActiveTab('KS_INCOMPLETE');
  };

  const filteredLogs = managedReceiptLogs.filter((item: StockTransaction) => {
    if (activeTab === 'KS_INCOMPLETE') return false;
    if (activeTab === 'NK_KHUNG' && !isKhungItem(item)) return false;
    if (activeTab === 'NK' && !isNKItem(item)) return false;

    if (!matchesMonthFilter(item.date, filterDate)) return false;
    const keyword = normalizeFilterText(filterKeyword);
    if (!keyword) return true;
    return [
      item.slipNo,
      item.productCode,
      item.productName,
      item.partnerName || item.partner,
      item.contractNo
    ].some(value => normalizeFilterText(value).includes(keyword));
  });

  return (
    <div style={{ padding: '24px', backgroundColor: '#ffffff', borderRadius: '12px', boxShadow: '0 1px 3px rgba(0,0,0,0.1)', border: '1px solid #e2e8f0', width: '100%', boxSizing: 'border-box' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px' }}>
        <h2 style={{ fontSize: '20px', fontWeight: 'bold', color: '#1e293b', margin: 0 }}>
          📦 Quản Lý Phiếu Nhập
        </h2>
        <button
          type="button"
          onClick={() => { setShowForm(!showForm); if (showForm) handleReset(); }}
          hidden={activeTab === 'FRAME_STOCK' || isWarehouseUser}
          style={{ padding: '8px 16px', backgroundColor: showForm ? '#dc2626' : '#10b981', color: '#fff', fontWeight: 'bold', borderRadius: '6px', border: 'none', cursor: 'pointer', fontSize: '13px' }}
        >
          {showForm ? '✖ Đóng Form' : activeTab === 'NK_KHUNG' ? '＋ Thêm Phiếu Nhập KS' : '＋ Lập Phiếu Nhập / Xuất Mới'}
        </button>
      </div>

      <datalist id="companyProductList">
        {companyProductCodes.map((code: any, idx: number) => (
          <option key={idx} value={code} />
        ))}
      </datalist>
      <datalist id="weavingGroupList">
        {matchingWeavingGroups.map(groupName => <option key={groupName} value={groupName} />)}
      </datalist>

      {/* FORM LẬP / SỬA PHIẾU */}
      {showForm && activeTab !== 'FRAME_STOCK' && (
        <form {...formDraftProps} onSubmit={handleSaveTransaction} style={{ backgroundColor: editingId ? '#fffbe3' : '#f8fafc', padding: '20px', borderRadius: '10px', border: editingId ? '2px solid #f59e0b' : '1px solid #cbd5e1', marginBottom: '24px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
            <h3 style={{ fontSize: '15px', fontWeight: 'bold', color: editingId ? '#b45309' : '#0369a1', margin: 0 }}>
              {editingId
                ? `✏️ Cập Nhật Phiếu [${slipNo}]`
                : isSupplementalFrameReceipt
                  ? `📥 Nhập khung lần ${selectedContractReceiptCount + 1} · ${contractNo}`
                    : transType === 'NK_KHUNG'
                      ? '➕ Nhập KS Cty - Tổ Đan - Nhập KS Trả Lại'
                      : '➕ Lập Phiếu Kho Mới'}
            </h3>
            {editingId && (
              <button type="button" onClick={handleReset} style={{ padding: '4px 12px', backgroundColor: '#64748b', color: '#fff', fontSize: '12px', fontWeight: 'bold', borderRadius: '4px', border: 'none', cursor: 'pointer' }}>
                ❌ Hủy Chế Độ Sửa
              </button>
            )}
          </div>

          <ExcelImportPanel
            fields={[
              { key: 'date', label: 'Ngày nhập', aliases: ['Ngày', 'Ngày chứng từ', 'Ngày nhập khung'], type: 'date', required: true },
              { key: 'craftGroupLeader', label: 'Tên Tổ Đan', aliases: ['Tổ đan', 'Hộ đan'] },
              { key: 'contractNo', label: 'Số HĐ Tổ Đan', aliases: ['Hợp đồng', 'Số hợp đồng', 'Mã HĐ'] },
              { key: 'productCode', label: 'Mã hàng', aliases: ['Mã sản phẩm', 'Product code'], required: true },
              { key: 'quantity', label: 'Số lượng nhập', aliases: ['SL', 'Số lượng', 'SL nhập'], type: 'number', required: true, min: 0.000001 },
              { key: 'note', label: 'Ghi chú', aliases: ['Diễn giải', 'Ghi chú nhập'] }
            ]}
            onApply={values => {
              const normalizedCode = values.productCode.trim().toLowerCase();
              const matchingSubContracts = subContracts.filter((contract: any) =>
                String(contract.productCode || '').trim().toLowerCase() === normalizedCode &&
                (!values.contractNo || String(contract.contractNo || '').trim().toLowerCase() === values.contractNo.trim().toLowerCase()) &&
                (!values.craftGroupLeader || String(contract.craftGroupLeader || '').trim().toLowerCase() === values.craftGroupLeader.trim().toLowerCase())
              );
              const selected = matchingSubContracts.length === 1 ? matchingSubContracts[0] : null;
              if (!selected) {
                window.alert('Không tìm thấy duy nhất HĐ Tổ Đan khớp với Mã hàng / Số HĐ / Tổ Đan. Vui lòng kiểm tra các trường này trong file.');
                return;
              }

              setTransType('NK_KHUNG');
              setIsSupplementalFrameReceipt(false);
              setSelectedReturnAllocationKey('');
              setTransDate(values.date);
              setSelectedWeavingGroup(String(selected.craftGroupLeader || ''));
              setWeavingGroupQuery(String(selected.craftGroupLeader || ''));
              setSelectedSubContractId(String(selected.id));
              setSelectedProductCode(String(selected.productCode || ''));
              setProductName(String(selected.productName || ''));
              setContractNo(String(selected.contractNo || ''));
              setPartnerName(String(selected.craftGroupLeader || ''));
              setDriverName('');
              setAttachmentFile(null);
              setExistingAttachments([]);
              const option = selected.itemTypeOption || 'BO';
              setUnitOption(option === 'CAI' || option === 'CA_HAI' ? option : 'BO');
              setSizeQuantities(Object.fromEntries(
                Object.keys(selected.sizeQuantities || {}).map(sizeName => [sizeName, ''])
              ));
              setQuantity(values.quantity);
              setNote(values.note);
            }}
          />

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '14px', marginBottom: '14px' }}>
            <div>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: 'bold', marginBottom: '6px' }}>Loại Phiếu:</label>
              <select
                value={transType}
                onChange={e => {
                  const nextType = e.target.value as 'NK' | 'NK_KHUNG';
                  setTransType(nextType);
                  setSelectedReturnAllocationKey('');
                  setIsSupplementalFrameReceipt(false);
                  if (nextType === 'NK' && selectedProductCode) {
                    handleProductSelect(selectedProductCode);
                  } else {
                    setSelectedCompanyContractIds([]);
                  }
                }}
                disabled={isSupplementalFrameReceipt}
                style={{ width: '100%', padding: '9px', borderRadius: '6px', border: '2px solid #0284c7', fontWeight: 'bold', fontSize: '13px', backgroundColor: '#fff', boxSizing: 'border-box' }}
              >
                <option value="NK">📥 Nhập Khung Từ CTY (NK)</option>
                <option value="NK_KHUNG">📥 Nhập KS Cty - Tổ Đan - Nhập KS Trả Lại</option>
              </select>
            </div>

            {transType === 'NK_KHUNG' && !isSupplementalFrameReceipt && (
              <div style={{ gridColumn: '1 / -1' }}>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: 'bold', marginBottom: '6px', color: '#7c3aed' }}>
                  Phiếu trả khung cần nhập:
                </label>
                <select
                  value={selectedReturnAllocationKey}
                  onChange={event => {
                    const key = event.target.value;
                    setSelectedReturnAllocationKey(key);
                    setSelectedSubContractId('');
                    if (!key) return;
                    const entry = returnAllocationEntries.find(option => option.key === key);
                    if (!entry) return;
                    setSelectedWeavingGroup('');
                    setWeavingGroupQuery('');
                    setContractNo(String(entry.allocation.contractNo || ''));
                    setSelectedProductCode(String(entry.line.productCode || ''));
                    setProductName(String(entry.line.productName || ''));
                    setPartnerName(String(entry.allocation.companyName || ''));
                    setUnitOption('BO');
                    setQuantity(String(entry.remaining));
                    setSizeQuantities(Object.fromEntries(
                      Object.keys(entry.line.sizeQuantities || {}).map(size => [size, ''])
                    ));
                  }}
                  style={{ width: '100%', padding: '9px', borderRadius: '6px', border: '2px solid #7c3aed', backgroundColor: '#fff', fontWeight: 'bold', color: '#7c3aed', boxSizing: 'border-box' }}
                >
                  <option value="">-- Chọn phiếu trả khung (chỉ hiện phiếu còn số lượng) --</option>
                  {availableReturnAllocations.map(entry => (
                    <option key={entry.key} value={entry.key}>
                      {entry.slip.slipNo} · {entry.line.productCode} · {entry.line.artisanName || 'Tổ đan'} → {entry.allocation.companyName || 'Công ty'} · HĐ {entry.allocation.contractNo || '—'} · Còn {entry.remaining.toLocaleString()} bộ
                    </option>
                  ))}
                </select>
                {availableReturnAllocations.length === 0 && (
                  <small style={{ display: 'block', marginTop: '5px', color: '#64748b' }}>
                    Không còn phiếu trả khung nào chưa nhập đủ. Có thể tiếp tục nhập trực tiếp từ tổ đan bên dưới.
                  </small>
                )}
              </div>
            )}

            <div>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: 'bold', marginBottom: '6px' }}>Số Phiếu (Tự sinh):</label>
              <input
                type="text"
                readOnly
                value={slipNo}
                style={{ width: '100%', padding: '9px', borderRadius: '6px', border: '1px solid #cbd5e1', fontWeight: 'bold', color: '#0369a1', backgroundColor: '#e0f2fe', fontSize: '13px', boxSizing: 'border-box' }}
              />
            </div>

            {returnSlipReceiptMode && (
              <div>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: 'bold', marginBottom: '6px', color: '#7c3aed' }}>Tổ Đan trả khung:</label>
                <input
                  type="text"
                  readOnly
                  value={String(selectedReturnAllocation?.line.artisanName || '')}
                  style={{ width: '100%', padding: '9px', borderRadius: '6px', border: '1px solid #cbd5e1', backgroundColor: '#f5f3ff', color: '#7c3aed', fontWeight: 'bold', boxSizing: 'border-box' }}
                />
              </div>
            )}

            <div>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: 'bold', marginBottom: '6px', color: '#047857' }}>📅 Ngày Nhận Khung:</label>
              <input
                type="date"
                required
                value={transDate}
                onChange={e => setTransDate(e.target.value)}
                style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #10b981', fontWeight: 'bold', fontSize: '13px', backgroundColor: '#fff', color: '#047857', boxSizing: 'border-box' }}
              />
            </div>

            {frameReceiptMode && (
              <div>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: 'bold', marginBottom: '6px', color: '#7c3aed' }}>Tên Tổ Đan:</label>
                <input
                  type="search"
                  list="weavingGroupList"
                  autoComplete="off"
                  placeholder="Gõ để tìm Tổ Đan..."
                  required
                  value={weavingGroupQuery}
                  onChange={event => {
                    const query = event.target.value;
                    setWeavingGroupQuery(query);
                    setSelectedWeavingGroup(query);
                    setSelectedSubContractId('');
                    setContractNo('');
                    setSelectedProductCode('');
                    setProductName('');
                    setPartnerName(query);
                    setSizeQuantities({});
                    setQuantity('1');
                  }}
                  style={{ width: '100%', padding: '9px', borderRadius: '6px', border: '1px solid #cbd5e1', backgroundColor: '#fff', fontWeight: 'bold', color: '#7c3aed', boxSizing: 'border-box' }}
                />
                {weavingGroups.length === 0 && <small style={{ display: 'block', marginTop: '5px', color: '#b91c1c' }}>Chưa có hợp đồng Tổ Đan đang hoạt động.</small>}
              </div>
            )}

            <div>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: 'bold', marginBottom: '6px' }}>{frameReceiptMode ? 'Số Hợp Đồng Đan:' : 'Mã Hợp Đồng CTY:'}</label>
              <input
                type="text"
                readOnly={frameReceiptMode || returnSlipReceiptMode || isSupplementalFrameReceipt ||
                  (transType === 'NK' && companyContractsForReceipt.length > 0)}
                placeholder={frameReceiptMode ? 'Tự động theo Tổ Đan và Mã Hàng' : 'VD: HĐ-03-ARTEX-26'}
                value={displayedCompanyContractNo}
                onChange={e => setContractNo(e.target.value)}
                style={{ width: '100%', padding: '9px', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '13px', fontWeight: 'bold', color: '#1e40af', backgroundColor: frameReceiptMode || returnSlipReceiptMode ? '#eff6ff' : '#fff', boxSizing: 'border-box' }}
              />
            </div>

          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '14px', marginBottom: '14px' }}>
            <div>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: 'bold', marginBottom: '6px', color: '#7c3aed' }}>{frameReceiptMode ? 'Mã Hàng / Hợp Đồng:' : 'Mặt Hàng (Từ HĐ Cty):'}</label>
              {frameReceiptMode ? (
                <select
                  required
                  value={selectedSubContractId}
                  disabled={!weavingGroups.some(group =>
                    group.trim().toLowerCase() === selectedWeavingGroup.trim().toLowerCase()
                  )}
                  onChange={event => {
                    const selected = subContracts.find((contract: any) => String(contract.id) === event.target.value);
                    setSelectedSubContractId(event.target.value);
                    setSelectedProductCode(String(selected?.productCode || ''));
                    setProductName(String(selected?.productName || ''));
                    setContractNo(String(selected?.contractNo || ''));
                    setPartnerName(String(selected?.craftGroupLeader || selectedWeavingGroup));
                    setSelectedWeavingGroup(String(selected?.craftGroupLeader || selectedWeavingGroup));
                    setWeavingGroupQuery(String(selected?.craftGroupLeader || selectedWeavingGroup));
                    const option = selected?.itemTypeOption || 'BO';
                    setUnitOption(option === 'CAI' || option === 'CA_HAI' ? option : 'BO');
                    setSizeQuantities(Object.fromEntries(
                      Object.keys(selected?.sizeQuantities || {}).map(sizeName => [sizeName, ''])
                    ));
                    setQuantity('1');
                  }}
                  style={{ width: '100%', padding: '9px', borderRadius: '6px', border: '2px solid #7c3aed', backgroundColor: '#fff', fontWeight: 'bold', color: '#7c3aed', fontSize: '13px', boxSizing: 'border-box' }}
                >
                  <option value="">-- Chọn Mã Hàng / HĐ Đan --</option>
                  {subContracts
                    .filter((contract: any) =>
                      String(contract.craftGroupLeader || '').trim().toLowerCase() === selectedWeavingGroup.trim().toLowerCase()
                    )
                    .map((contract: any) => (
                      <option key={contract.id} value={String(contract.id)}>
                        {contract.productCode} · {contract.contractNo}
                      </option>
                    ))}
                </select>
              ) : (
                <div style={{ display: 'flex', gap: '6px' }}>
                  <input
                    type="text"
                    required
                    readOnly={returnSlipReceiptMode}
                    list="companyProductList"
                    placeholder="Gõ hoặc chọn Mã Hàng..."
                    value={selectedProductCode}
                    onChange={e => handleProductSelect(e.target.value)}
                    onBlur={e => handleProductCodeBlur(e.target.value)}
                    style={{ flex: 1, minWidth: 0, padding: '9px', borderRadius: '6px', border: '2px solid #7c3aed', fontWeight: 'bold', color: '#7c3aed', fontSize: '13px', boxSizing: 'border-box' }}
                  />
                  {selectedProductCode && !returnSlipReceiptMode && (
                    <button
                      type="button"
                      aria-label="Xóa mã mặt hàng"
                      title="Xóa mã mặt hàng"
                      onClick={() => handleProductSelect('')}
                      style={{ width: '38px', border: '1px solid #cbd5e1', borderRadius: '6px', background: '#fff', color: '#b91c1c', fontSize: '20px', fontWeight: 700, cursor: 'pointer' }}
                    >
                      ×
                    </button>
                  )}
                </div>
              )}
            </div>

            <div>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: 'bold', marginBottom: '6px' }}>Tên Mặt Hàng:</label>
              <input
                type="text"
                readOnly
                value={productName}
                placeholder="Tên tự nhảy..."
                style={{ width: '100%', padding: '9px', borderRadius: '6px', border: '1px solid #cbd5e1', backgroundColor: '#e2e8f0', color: '#334155', fontSize: '13px', boxSizing: 'border-box' }}
              />
            </div>

            {transType === 'NK' && companyReceiptContractsForCode.length > 0 && (
              <div style={{ gridColumn: '1 / -1', padding: '12px', border: '1px solid #93c5fd', borderRadius: '8px', backgroundColor: '#eff6ff' }}>
                <strong style={{ display: 'block', marginBottom: '8px', color: '#1e40af', fontSize: '13px' }}>
                  Chọn HĐ CTY phân bổ nhận khung theo thứ tự tích:
                </strong>
                <div style={{ display: 'grid', gap: '6px' }}>
                  {companyReceiptContractsForCode.map(({ contract, receivedQty, contractQty, remainingQty }) => {
                    const id = String(contract.id);
                    const unit = String(contract.unit || (getMaxSizesFromCode(String(contract.productCode || '')) > 1 ? 'Bộ' : 'Cái'));
                    return (
                      <label key={id} style={{ display: 'flex', alignItems: 'flex-start', gap: '9px', padding: '8px 10px', borderRadius: '6px', backgroundColor: selectedCompanyContractIds.includes(id) ? '#dbeafe' : '#fff', cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          checked={selectedCompanyContractIds.includes(id)}
                          onChange={event => handleCompanyContractToggle(id, event.target.checked)}
                          aria-label={`Phân bổ phiếu nhập vào HĐ CTY ${contract.contractNo}`}
                          style={{ marginTop: '3px', accentColor: '#2563eb' }}
                        />
                        <span style={{ display: 'grid', gap: '3px', minWidth: 0 }}>
                          <strong style={{ color: '#1e293b', fontSize: '12px' }}>
                            {contract.contractNo || `HĐ ${id}`} · {contract.companyName || contract.company || 'Công ty'}
                          </strong>
                          <small style={{ color: '#475569', fontSize: '11px' }}>
                            Tổng HĐ: {contractQty.toLocaleString('vi-VN')} {unit} · Đã nhận: {receivedQty.toLocaleString('vi-VN')} {unit} · Chưa nhận: {remainingQty.toLocaleString('vi-VN')} {unit}
                          </small>
                          <small style={{ color: '#1d4ed8', fontSize: '11px', fontWeight: 700 }}>
                            Lần này: {(companyReceiptFifoPreview.get(id) || 0).toLocaleString('vi-VN')} {unit} · Sau lần này còn: {Math.max(0, remainingQty - (companyReceiptFifoPreview.get(id) || 0)).toLocaleString('vi-VN')} {unit}
                          </small>
                        </span>
                      </label>
                    );
                  })}
                </div>
                <small style={{ display: 'block', marginTop: '8px', color: '#1d4ed8', fontWeight: 700 }}>
                  Tổng khả dụng của các HĐ đã chọn: {selectedCompanyReceiptAvailable.toLocaleString('vi-VN')} {companyReceiptContractsForCode[0]?.contract.unit || (getMaxSizesFromCode(selectedProductCode) > 1 ? 'Bộ' : 'Cái')}
                </small>
              </div>
            )}

            {transType !== 'NK' && (
              <div>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: 'bold', marginBottom: '6px' }}>{frameReceiptMode ? 'Tổ Đan:' : 'Cty Đối Tác / Tổ Đan:'}</label>
                <input
                  type="text"
                  readOnly={frameReceiptMode || returnSlipReceiptMode || isSupplementalFrameReceipt}
                  placeholder="VD: Cty Artex..."
                  value={partnerName}
                  onChange={e => setPartnerName(e.target.value)}
                  style={{ width: '100%', padding: '9px', borderRadius: '6px', border: '1px solid #cbd5e1', fontWeight: 'bold', color: '#047857', fontSize: '13px', backgroundColor: frameReceiptMode || returnSlipReceiptMode ? '#f0fdf4' : '#fff', boxSizing: 'border-box' }}
                />
              </div>
            )}

            <div>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: 'bold', marginBottom: '6px' }}>Tên tài xế:</label>
              <input
                type="text"
                placeholder="VD: Anh Minh / 66C-..."
                value={driverName}
                onChange={event => setDriverName(event.target.value)}
                style={{ width: '100%', padding: '9px', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '13px', boxSizing: 'border-box' }}
              />
            </div>

            {trackedFrameReceiptMode ? (
              <div style={{ gridColumn: '1 / -1', padding: '12px', borderRadius: '8px', border: `1px solid ${isFrameReceiptOverLimit ? '#fca5a5' : '#bbf7d0'}`, backgroundColor: isFrameReceiptOverLimit ? '#fef2f2' : '#f0fdf4' }}>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(145px, 1fr))', gap: '8px' }}>
                  {[
                    { label: returnSlipReceiptMode ? 'TỔNG SỐ THEO PHIẾU TRẢ' : 'TỔNG KHUNG ĐÃ PHÁT', value: totalContractQty },
                    { label: 'ĐÃ NHẬP TRƯỚC ĐÓ', value: totalReceivedQty },
                    { label: 'LẦN NÀY THỰC NHẬN', value: currentReturnQuantity },
                    { label: returnSlipReceiptMode ? 'CÒN PHẢI NHẬP' : 'SỐ KHUNG Ở TỔ ĐAN', value: remainingAfterCurrentReturn }
                  ].map(metric => (
                    <div key={metric.label} style={{ padding: '8px 10px', borderRadius: '6px', backgroundColor: '#fff' }}>
                      <small style={{ display: 'block', color: '#475569', fontSize: '10px', fontWeight: 800 }}>{metric.label}</small>
                      <strong style={{ display: 'block', marginTop: '4px', color: isFrameReceiptOverLimit && (metric.label === 'SỐ KHUNG Ở TỔ ĐAN' || metric.label === 'CÒN PHẢI NHẬP') ? '#dc2626' : '#166534', fontSize: '17px' }}>
                        {Number(metric.value).toLocaleString()} {receiptUnitLabel}
                      </strong>
                    </div>
                  ))}
                </div>
                {isFrameReceiptOverLimit && (
                  <div role="alert" style={{ marginTop: '9px', color: '#b91c1c', fontSize: '13px', fontWeight: 800 }}>
                    Số lượng nhập ({currentReturnQuantity.toLocaleString()}) vượt quá số khung còn lại đã xuất trên {returnSlipReceiptMode ? 'phiếu trả khung' : 'hợp đồng tổ đan'} ({remainingQty.toLocaleString()} {receiptUnitLabel}). Không thể lưu phiếu.
                  </div>
                )}
              </div>
            ) : (
              <div style={{ backgroundColor: '#f0fdf4', padding: '8px 10px', borderRadius: '6px', border: '1px solid #bbf7d0' }}>
                <div style={{ fontSize: '11px', fontWeight: 'bold', color: '#166534', display: 'flex', justifyContent: 'space-between' }}>
                  <span>Tổng HĐ: <b>{totalContractQty}</b></span>
                  <span>Đã nhận: <b>{totalReceivedQty}</b></span>
                </div>
                <div style={{ fontSize: '12px', fontWeight: 'bold', color: '#dc2626', marginTop: '4px' }}>
                  Chưa nhận: <b>{remainingQty}</b> {companyReceiptContractsForCode[0]?.contract.unit || (getMaxSizesFromCode(selectedProductCode) > 1 ? 'Bộ' : 'Cái')}
                </div>
                {isCompanyReceiptOverLimit && (
                  <div role="status" style={{ marginTop: '7px', color: '#b45309', fontSize: '12px', fontWeight: 700 }}>
                    Số lượng nhận vượt tổng phần chưa nhận của các HĐ đã chọn; phiếu vẫn được lưu và phần vượt sẽ ghi vào HĐ cuối theo thứ tự tích.
                  </div>
                )}
              </div>
            )}

            {!(trackedFrameReceiptMode && isSetProduct && unitOption === 'CAI') && <div>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: 'bold', marginBottom: '6px' }}>
                {trackedFrameReceiptMode && unitOption === 'CA_HAI'
                  ? 'Số Lượng Bộ Lần Này:'
                  : isSetProduct && unitOption === 'BO' ? 'Số Lượng Lần Này:' : 'Số Lượng:'}
              </label>
              <input
                type="number"
                required={!(trackedFrameReceiptMode && unitOption === 'CA_HAI')}
                min={trackedFrameReceiptMode && unitOption === 'CA_HAI' ? '0' : '1'}
                step={trackedFrameReceiptMode ? 'any' : undefined}
                max={transType !== 'NK' && totalContractQty > 0
                  ? Math.max(0, remainingQty - (trackedFrameReceiptMode && unitOption === 'CA_HAI' ? enteredSizeQuantity / maxAllowedSizes : 0))
                  : undefined}
                inputMode="numeric"
                pattern="[0-9]*"
                value={quantity}
                onChange={e => setQuantity(e.target.value)}
                style={{ width: '100%', padding: '9px', borderRadius: '6px', border: `1px solid ${isFrameReceiptOverLimit || isCompanyReceiptOverLimit ? '#dc2626' : '#cbd5e1'}`, fontWeight: 'bold', fontSize: '14px', boxSizing: 'border-box' }}
              />
            </div>}
          </div>

          <section style={{ backgroundColor: '#fff', padding: '16px', borderRadius: '8px', border: '2px solid #0f766e', marginBottom: '14px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px', marginBottom: '12px' }}>
              <strong style={{ color: '#0f766e', fontSize: '15px' }}>Nguyên Phụ Liệu Kèm Theo</strong>
              <button
                type="button"
                onClick={() => setAccompanyingMaterials(rows => [...rows, createAccompanyingMaterialRow()])}
                style={{ padding: '7px 12px', border: 'none', borderRadius: '5px', backgroundColor: '#0f766e', color: '#fff', fontWeight: 'bold', cursor: 'pointer' }}
              >
                + Thêm dòng
              </button>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'minmax(220px, 2fr) minmax(90px, .7fr) minmax(100px, .8fr) minmax(120px, 1fr) minmax(140px, 1fr) 42px', gap: '8px', marginBottom: '6px', color: '#475569', fontSize: '12px', fontWeight: 'bold' }}>
              <span>Nguyên vật liệu</span>
              <span>Đơn vị tính</span>
              <span>Số lượng</span>
              <span>Đơn giá (VNĐ)</span>
              <span>Thành tiền (VNĐ)</span>
              <span />
            </div>
            {accompanyingMaterials.map(row => {
              const suggestions = materialItems.filter((material: CategoryItem) =>
                matchesMaterialNameSearch(material, row.query)
              );
              return (
                <div key={row.id} style={{ display: 'grid', gridTemplateColumns: 'minmax(220px, 2fr) minmax(90px, .7fr) minmax(100px, .8fr) minmax(120px, 1fr) minmax(140px, 1fr) 42px', gap: '8px', alignItems: 'start', marginTop: '8px' }}>
                  <div style={{ position: 'relative' }}>
                    <input
                      type="search"
                      autoComplete="off"
                      aria-label="Tìm nguyên vật liệu"
                      placeholder="Gõ tên nguyên vật liệu..."
                      value={row.query}
                      onFocus={() => setAccompanyingMaterials(rows => rows.map(item =>
                        item.id === row.id ? { ...item, isDropdownOpen: true } : item
                      ))}
                      onBlur={() => setAccompanyingMaterials(rows => rows.map(item =>
                        item.id === row.id ? { ...item, isDropdownOpen: false } : item
                      ))}
                      onChange={event => setAccompanyingMaterials(rows => rows.map(item => item.id === row.id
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
                              const name = material.name.trim();
                              setAccompanyingMaterials(rows => rows.map(item => item.id === row.id
                                ? {
                                  ...item,
                                  materialId: material.id,
                                  materialCode: String(material.code || ''),
                                  materialName: name,
                                  query: name,
                                  unit: material.unit || item.unit,
                                  unitPrice: String(getLatestMaterialUnitPrice(material, slips, Array.isArray(appContext.expenses) ? appContext.expenses : []) || ''),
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
                    onChange={event => setAccompanyingMaterials(rows => rows.map(item =>
                      item.id === row.id ? { ...item, unit: event.target.value as MaterialUnit } : item
                    ))}
                    style={{ width: '100%', padding: '9px', border: '1px solid #94a3b8', borderRadius: '5px', backgroundColor: '#fff' }}
                  >
                    {[...new Set(['kg', 'lọn', 'bó', 'cái', ...materialItems.map((material: CategoryItem) => material.unit).filter(Boolean), row.unit])].map(option => (
                      <option key={option} value={option}>{option}</option>
                    ))}
                  </select>
                  <input
                    type="number"
                    min="0.01"
                    step="any"
                    aria-label="Số lượng nguyên phụ liệu"
                    placeholder="Nhập số lượng"
                    value={row.quantity}
                    onChange={event => setAccompanyingMaterials(rows => rows.map(item =>
                      item.id === row.id ? { ...item, quantity: event.target.value } : item
                    ))}
                    style={{ width: '100%', padding: '9px', border: '1px solid #94a3b8', borderRadius: '5px', boxSizing: 'border-box' }}
                  />
                  <input
                    type="number"
                    min="0"
                    step="any"
                    aria-label="Đơn giá nguyên phụ liệu"
                    placeholder="Nhập đơn giá"
                    value={row.unitPrice}
                    onChange={event => setAccompanyingMaterials(rows => rows.map(item =>
                      item.id === row.id ? { ...item, unitPrice: event.target.value } : item
                    ))}
                    style={{ width: '100%', padding: '9px', border: '1px solid #94a3b8', borderRadius: '5px', boxSizing: 'border-box' }}
                  />
                  <div aria-label="Thành tiền nguyên phụ liệu" style={{ minHeight: '37px', padding: '9px', border: '1px solid #e2e8f0', borderRadius: '5px', boxSizing: 'border-box', backgroundColor: '#f8fafc', textAlign: 'right', fontWeight: 700, whiteSpace: 'nowrap' }}>
                    {((Number(row.quantity) || 0) * (Number(row.unitPrice) || 0)).toLocaleString('vi-VN')} đ
                  </div>
                  <button
                    type="button"
                    aria-label="Xóa dòng nguyên phụ liệu"
                    onClick={() => setAccompanyingMaterials(rows => {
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
            <div style={{ marginTop: '12px', padding: '11px 12px', borderRadius: '6px', backgroundColor: '#f0fdfa', color: '#0f766e', textAlign: 'right', fontWeight: 700 }}>
              Tổng giá trị nguyên phụ liệu: {accompanyingMaterials.reduce(
                (total, row) => total + (Number(row.quantity) || 0) * (Number(row.unitPrice) || 0),
                0
              ).toLocaleString('vi-VN')} đ
            </div>
          </section>

          {/* CẤU HÌNH ĐƠN VỊ TÍNH VÀ NHẬP LẺ THEO SIZE */}
          {isSetProduct && (
            <div style={{ backgroundColor: '#ffffff', padding: '14px', borderRadius: '8px', border: '2px solid #0284c7', marginBottom: '14px' }}>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: 'bold', color: '#0369a1', marginBottom: '8px' }}>
                ⚙️ PHÂN LOẠI ĐƠN VỊ TÍNH (Mã hàng BỘ gồm {maxAllowedSizes} Cái/Size):
              </label>

              <div style={{ display: 'flex', gap: '20px', flexWrap: 'wrap', marginBottom: '10px' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '13px', fontWeight: 'bold', cursor: 'pointer' }}>
                  <input type="radio" name="unitOpt" checked={unitOption === 'BO'} onChange={() => setUnitOption('BO')} /> 📦 Chỉ Tính Theo BỘ
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '13px', fontWeight: 'bold', cursor: 'pointer' }}>
                  <input type="radio" name="unitOpt" checked={unitOption === 'CAI'} onChange={() => setUnitOption('CAI')} /> 🧩 Tách Theo CÁI (Từng Size)
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '13px', fontWeight: 'bold', cursor: 'pointer' }}>
                  <input type="radio" name="unitOpt" checked={unitOption === 'CA_HAI'} onChange={() => setUnitOption('CA_HAI')} /> 🔄 Cả BỘ & CÁI
                </label>
              </div>

              {(unitOption === 'CAI' || unitOption === 'CA_HAI') && (
                <div style={{ marginTop: '10px', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: '10px', backgroundColor: '#f0f9ff', padding: '12px', borderRadius: '6px', border: '1px dashed #7dd3fc' }}>
                  {Array.from({ length: maxAllowedSizes }).map((_, idx) => {
                    const sName = `Cái ${idx + 1}`;
                    return (
                      <div key={idx} style={{ backgroundColor: '#fff', padding: '8px', borderRadius: '6px', border: '1px solid #bae6fd' }}>
                        <span style={{ fontSize: '12px', fontWeight: 'bold', color: '#0284c7', display: 'block', marginBottom: '4px' }}>{sName}:</span>
                        <input
                          type="number"
                          min="0"
                          placeholder="SL cái..."
                          value={sizeQuantities[sName] || ''}
                          onChange={e => setSizeQuantities({ ...sizeQuantities, [sName]: e.target.value })}
                          style={{ width: '100%', padding: '6px', borderRadius: '4px', border: '1px solid #cbd5e1', fontSize: '12px', fontWeight: 'bold', boxSizing: 'border-box' }}
                        />
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '14px', marginBottom: '16px', alignItems: 'flex-end' }}>
            <div>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: 'bold', marginBottom: '6px' }}>
                {trackedFrameReceiptMode ? 'Ghi Chú / Tình Trạng Khung Trả Về:' : 'Ghi Chú Phiếu:'}
              </label>
              <textarea
                placeholder={trackedFrameReceiptMode
                  ? 'Mô tả tình trạng khung: sứt mối hàn, móp mép, cong vênh, biến dạng...'
                  : 'Nhập ghi chú chi tiết đợt giao...'}
                value={note}
                onChange={e => setNote(e.target.value)}
                rows={3}
                style={{ width: '100%', padding: '9px', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '13px', boxSizing: 'border-box', resize: 'vertical' }}
              />
            </div>

            <div>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: 'bold', marginBottom: '6px' }}>📷 Chứng Từ / Hình Ảnh Đính Kèm:</label>
              <SlipAttachmentInput
                file={attachmentFile}
                disabled={isSubmitting}
                onFileChange={setAttachmentFile}
              />
              {existingAttachments.length > 0 && (
                <small style={{ display: 'block', marginTop: '6px', color: '#475569' }}>
                  Đã lưu: {existingAttachments.map(attachment => attachment.name).join(', ')}
                </small>
              )}
            </div>
          </div>

          <div style={{ display: 'flex', gap: '10px' }}>
            <button type="submit" disabled={isSubmitting || isFrameReceiptOverLimit} style={{ padding: '10px 24px', backgroundColor: isSubmitting || isFrameReceiptOverLimit ? '#94a3b8' : editingId ? '#d97706' : '#0284c7', color: '#fff', fontWeight: 'bold', borderRadius: '6px', border: 'none', cursor: isSubmitting || isFrameReceiptOverLimit ? 'not-allowed' : 'pointer', fontSize: '13px' }}>
              {isSubmitting ? '⏳ Đang lưu...' : editingId ? '💾 Lưu Cập Nhật Phiếu' : transType === 'NK_KHUNG' ? '💾 Lưu Phiếu' : '💾 Lưu Phiếu Kho'}
            </button>
            <button type="button" onClick={handleReset} style={{ padding: '10px 20px', backgroundColor: '#64748b', color: '#fff', fontWeight: 'bold', borderRadius: '6px', border: 'none', cursor: 'pointer', fontSize: '13px' }}>
              Hủy / Làm Mới
            </button>
          </div>
        </form>
      )}

      {/* TAB BÁO CÁO & BẢNG THÔNG TIN PHIẾU KHO */}
      <div>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px', marginBottom: '16px' }}>
          <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
            {!isWarehouseUser && <button type="button" role="tab" aria-selected={activeTab === 'ALL'} onClick={() => setActiveTab('ALL')} style={{ padding: '8px 14px', fontWeight: 'bold', fontSize: '13px', borderRadius: '6px', border: 'none', cursor: 'pointer', backgroundColor: activeTab === 'ALL' ? '#1e293b' : '#f1f5f9', color: activeTab === 'ALL' ? '#fff' : '#475569' }}>
              📋 Tất Cả ({countAll})
            </button>}
            {!isWarehouseUser && <button type="button" role="tab" aria-selected={activeTab === 'NK_KHUNG'} onClick={() => { setActiveTab('NK_KHUNG'); setTransType('NK_KHUNG'); setIsSupplementalFrameReceipt(false); setSelectedReturnAllocationKey(''); }} style={{ padding: '8px 14px', fontWeight: 'bold', fontSize: '13px', borderRadius: '6px', border: 'none', cursor: 'pointer', backgroundColor: activeTab === 'NK_KHUNG' ? '#0284c7' : '#f1f5f9', color: activeTab === 'NK_KHUNG' ? '#fff' : '#475569' }}>
              📥 Nhập KS Cty - Tổ Đan - Nhập KS Trả Lại ({countKhungSon})
            </button>}
            {!isWarehouseUser && <button type="button" role="tab" aria-selected={activeTab === 'KS_INCOMPLETE'} onClick={() => setActiveTab('KS_INCOMPLETE')} style={{ padding: '8px 14px', fontWeight: 'bold', fontSize: '13px', borderRadius: '6px', border: 'none', cursor: 'pointer', backgroundColor: activeTab === 'KS_INCOMPLETE' ? '#b91c1c' : '#fef2f2', color: activeTab === 'KS_INCOMPLETE' ? '#fff' : '#991b1b' }}>
              ⚠️ Khung Sơn Chưa Nhận Đủ ({incompleteFrameContracts.length})
            </button>}
            {!isWarehouseUser && <button type="button" role="tab" aria-selected={activeTab === 'NK'} onClick={() => setActiveTab('NK')} style={{ padding: '8px 14px', fontWeight: 'bold', fontSize: '13px', borderRadius: '6px', border: 'none', cursor: 'pointer', backgroundColor: activeTab === 'NK' ? '#16a34a' : '#f1f5f9', color: activeTab === 'NK' ? '#fff' : '#475569' }}>
              📥 Nhập Khung Từ CTY ({countNK})
            </button>}
            <button type="button" role="tab" aria-selected={activeTab === 'FRAME_STOCK'} onClick={() => setActiveTab('FRAME_STOCK')} style={{ padding: '8px 14px', fontWeight: 'bold', fontSize: '13px', borderRadius: '6px', border: 'none', cursor: 'pointer', backgroundColor: activeTab === 'FRAME_STOCK' ? '#7c3aed' : '#f1f5f9', color: activeTab === 'FRAME_STOCK' ? '#fff' : '#475569' }}>
              📊 Báo Cáo NXT Khung Sơn
            </button>
          </div>

          <div style={{ display: activeTab === 'FRAME_STOCK' ? 'none' : 'flex', gap: '10px' }}>
            <input
              type="month"
              value={filterDate}
              onChange={e => setFilterDate(e.target.value)}
              style={{ padding: '6px 10px', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '13px' }}
            />
            <input
              type="text"
              placeholder="Lọc theo Mã hoặc Tên hàng..."
              value={filterKeyword}
              onChange={e => setFilterKeyword(e.target.value)}
              style={{ padding: '6px 12px', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '13px', width: '220px' }}
            />
            <button type="button" onClick={() => { setFilterDate(''); setFilterKeyword(''); }} style={{ padding: '6px 12px', border: '1px solid #cbd5e1', borderRadius: '6px', background: '#fff', color: '#334155', fontWeight: 700, cursor: 'pointer' }}>
              Đặt lại
            </button>
          </div>
        </div>

        {activeTab === 'FRAME_STOCK' && <FrameStockReport />}

        {activeTab === 'KS_INCOMPLETE' && (
          <div className="w-full overflow-x-auto -webkit-overflow-scrolling-touch my-3 shadow-sm rounded-lg border border-gray-100 erp-table-scroll" style={{ marginBottom: '16px' }}>
            <ExcelExportTable style={{ borderCollapse: 'collapse', textAlign: 'left' }} className="min-w-[800px] divide-y divide-gray-200 text-sm">
              <thead>
                <tr style={{ backgroundColor: '#fef2f2', borderBottom: '2px solid #fecaca' }}>
                  <th className="whitespace-nowrap" style={{ padding: '10px' }}>Số HĐ CTY</th>
                  <th className="whitespace-nowrap" style={{ padding: '10px' }}>Mã Hàng / Tên Hàng</th>
                  <th className="whitespace-nowrap" style={{ padding: '10px' }}>Cty Đối Tác</th>
                  <th className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'right' }}>SL HĐ</th>
                  <th className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'right' }}>Đã Nhận</th>
                  <th className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'right' }}>Còn Thiếu</th>
                  <th className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'center' }}>Số Lần Nhận</th>
                  <th className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'center' }}>Thao tác</th>
                </tr>
              </thead>
              <tbody>
                {incompleteFrameContracts.length === 0 ? (
                  <tr>
                    <td className="whitespace-nowrap" colSpan={8} style={{ padding: '20px', textAlign: 'center', color: '#166534', fontWeight: 'bold' }}>
                      ✅ Tất cả hợp đồng công ty đã nhận đủ khung sơn.
                    </td>
                  </tr>
                ) : incompleteFrameContracts.map(({ contract, receiptLogs, receivedQty, contractQty, remainingQty }) => (
                  <tr key={contract.id} style={{ borderBottom: '1px solid #fee2e2' }}>
                    <td className="whitespace-nowrap" style={{ padding: '10px', fontWeight: 'bold', color: '#1e40af' }}>{contract.contractNo || '—'}</td>
                    <td className="whitespace-nowrap" style={{ padding: '10px' }}>
                      <strong style={{ color: '#7c3aed' }}>[{contract.productCode}]</strong> {contract.productName || ''}
                    </td>
                    <td className="whitespace-nowrap" style={{ padding: '10px' }}>{contract.companyName || contract.company || '—'}</td>
                    <td className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'right' }}>{contractQty.toLocaleString()}</td>
                    <td className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'right', fontWeight: 'bold', color: '#0369a1' }}>{receivedQty.toLocaleString()}</td>
                    <td className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'right', fontWeight: 'bold', color: '#dc2626' }}>{remainingQty.toLocaleString()}</td>
                    <td className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'center' }}>
                      <button type="button" onClick={() => setHistoryContract(contract)} style={{ padding: '5px 9px', border: '1px solid #93c5fd', borderRadius: '6px', backgroundColor: '#eff6ff', color: '#1d4ed8', cursor: 'pointer', fontWeight: 'bold' }}>
                        Đã nhận {receiptLogs.length} lần
                      </button>
                    </td>
                    <td className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'center' }}>
                      <button type="button" onClick={() => startSupplementalFrameReceipt(contract)} style={{ padding: '6px 10px', border: 'none', borderRadius: '6px', backgroundColor: '#0284c7', color: '#fff', cursor: 'pointer', fontWeight: 'bold', whiteSpace: 'nowrap' }}>
                        📥 Nhập khung lần {receiptLogs.length + 1}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </ExcelExportTable>
          </div>
        )}

        <div className="w-full overflow-x-auto -webkit-overflow-scrolling-touch my-3 shadow-sm rounded-lg border border-gray-100 erp-table-scroll" style={{ display: activeTab === 'KS_INCOMPLETE' || activeTab === 'FRAME_STOCK' ? 'none' : undefined }}>
          <ExcelExportTable style={{ borderCollapse: 'collapse', textAlign: 'left' }} className="min-w-[800px] divide-y divide-gray-200 text-sm">
            <thead>
              <tr style={{ backgroundColor: '#f1f5f9', borderBottom: '2px solid #cbd5e1' }}>
              <th className="whitespace-nowrap" style={{ padding: '8px' }}>Số Phiếu</th>
              <th className="whitespace-nowrap" style={{ padding: '8px' }}>Ngày Nhận</th>
              <th className="whitespace-nowrap" style={{ padding: '8px' }}>Mã Hợp Đồng</th>
              <th className="whitespace-nowrap" style={{ padding: '8px' }}>Mã & Tên Hàng</th>
              <th className="whitespace-nowrap" style={{ padding: '8px', textAlign: 'right' }}>Số Lượng</th>
              <th className="whitespace-nowrap" style={{ padding: '8px' }}>Nguyên Phụ Liệu Kèm Theo</th>
              <th className="whitespace-nowrap" style={{ padding: '8px' }}>ĐVT</th>
              <th className="whitespace-nowrap" style={{ padding: '8px' }}>Đối Tác / Tổ Đan</th>
              <th className="whitespace-nowrap" style={{ padding: '8px' }}>Tên tài xế</th>
              <th className="whitespace-nowrap" style={{ padding: '8px' }}>Ghi Chú</th>
              <th className="whitespace-nowrap" style={{ padding: '8px', textAlign: 'center' }}>Thao tác</th>
              </tr>
            </thead>
            <tbody>
              {filteredLogs.length === 0 ? (
                <tr>
                  <td className="whitespace-nowrap" colSpan={11} style={{ padding: '16px', textAlign: 'center', color: '#64748b', fontStyle: 'italic' }}>
                    Chưa có phiếu kho nào phát sinh!
                  </td>
                </tr>
              ) : (
                filteredLogs.map((item: StockTransaction) => {
                  const isKhung = isKhungItem(item);
                  const isNK = isNKItem(item);
                  const isReturnSlipReceipt = Boolean(item.sourceReturnSlipId);
                  return (
                    <tr key={item.id} style={{ borderBottom: '1px solid #e2e8f0' }}>
                      <td className="whitespace-nowrap" style={{ padding: '8px', fontWeight: 'bold', color: isKhung ? '#0284c7' : isNK ? '#16a34a' : '#dc2626' }}>
                        {item.slipNo}
                      </td>
                      <td className="whitespace-nowrap" style={{ padding: '8px', fontWeight: 'bold', color: '#047857' }}>{formatDateVN(item.date)}</td>
                      <td className="whitespace-nowrap" style={{ padding: '8px', fontWeight: 'bold', color: '#1e40af' }}>{item.contractNo || '—'}</td>
                      <td className="whitespace-nowrap" style={{ padding: '8px' }}>
                        <span style={{ fontWeight: 'bold', color: '#7c3aed' }}>[{item.productCode}]</span> {item.productName}
                      </td>
                      <td className="whitespace-nowrap" style={{ padding: '8px', textAlign: 'right', fontWeight: 'bold', color: '#b45309' }}>
                        {Number(item.quantity || 0).toLocaleString()}
                      </td>
                      <td className="whitespace-nowrap" style={{ padding: '8px', color: '#0f766e', fontSize: '12px' }}>
                        {Array.isArray(item.accompanyingMaterials) && item.accompanyingMaterials.length
                          ? item.accompanyingMaterials.filter(Boolean).map(material =>
                            `${material.materialCode ? `${material.materialCode} - ` : ''}${material.materialName} ${Number(material.quantity).toLocaleString()} ${material.unit}`
                          ).join('; ')
                          : '—'}
                      </td>
                      <td className="whitespace-nowrap" style={{ padding: '8px', fontSize: '12px', fontWeight: '600' }}>{item.unit}</td>
                      <td className="whitespace-nowrap" style={{ padding: '8px', fontWeight: 'bold', color: '#334155' }}>{item.partnerName || item.partner || '—'}</td>
                      <td className="whitespace-nowrap" style={{ padding: '8px', color: '#334155' }}>{item.driverName || '—'}</td>
                      <td className="whitespace-nowrap" style={{ padding: '8px', color: '#64748b', fontSize: '12px' }}>{item.note || '—'}</td>
                      <td className="whitespace-nowrap" style={{ padding: '8px', textAlign: 'center' }}>
                        <div className="slip-action-buttons">
                          <button
                            type="button"
                            className="slip-action-button slip-action-edit"
                            onClick={() => handleEditItem(item)}
                          >
                            ✏️ Sửa
                          </button>
                          {isKhung && !isReturnSlipReceipt && (
                            <button
                              type="button"
                              className="slip-action-button slip-action-zalo"
                              onClick={() => void handleSendFrameReceiptToZalo(item)}
                              title="Sao chép nội dung và mở cuộc trò chuyện Zalo của Tổ Đan"
                            >
                              📲 Gửi Zalo
                            </button>
                          )}
                          <button
                            type="button"
                            className="slip-action-button slip-action-delete"
                            onClick={() => {
                              if (window.confirm(`Bạn có chắc chắn muốn xóa phiếu [${item.slipNo}] này không?`)) {
                                handleDelete(item.id || item.slipNo);
                              }
                            }}
                          >
                            🗑️ Xóa
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </ExcelExportTable>
        </div>
      </div>

      {historyContract && (
        <div onClick={() => setHistoryContract(null)} style={{ position: 'fixed', inset: 0, zIndex: 1100, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '16px', backgroundColor: 'rgba(15, 23, 42, 0.65)' }}>
          <section onClick={event => event.stopPropagation()} style={{ width: '100%', maxWidth: '900px', maxHeight: '85vh', overflowY: 'auto', padding: '22px', borderRadius: '10px', backgroundColor: '#fff', boxShadow: '0 20px 50px rgba(15, 23, 42, 0.3)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: '12px', alignItems: 'flex-start', marginBottom: '18px' }}>
              <div>
                <h3 style={{ margin: 0, color: '#0369a1', fontSize: '18px' }}>📋 Lịch Sử Nhập Khung Từ CTY</h3>
                <div style={{ marginTop: '6px', color: '#334155', fontSize: '13px' }}>
                  <strong>HĐ:</strong> {historyContract.contractNo || '—'} · <strong>Mã:</strong> {historyContract.productCode || '—'} · {historyContract.productName || ''}
                </div>
              </div>
              <button type="button" onClick={() => setHistoryContract(null)} style={{ border: 0, borderRadius: '6px', padding: '7px 11px', backgroundColor: '#e2e8f0', cursor: 'pointer', fontWeight: 'bold' }}>Đóng</button>
            </div>
            <div className="w-full overflow-x-auto -webkit-overflow-scrolling-touch my-3 shadow-sm rounded-lg border border-gray-100 erp-table-scroll" style={{  }}>
              <ExcelExportTable style={{ borderCollapse: 'collapse', textAlign: 'left' }} className="min-w-[800px] divide-y divide-gray-200 text-sm">
                <thead>
                  <tr style={{ backgroundColor: '#f1f5f9' }}>
                    <th className="whitespace-nowrap" style={{ padding: '9px' }}>Lần</th>
                    <th className="whitespace-nowrap" style={{ padding: '9px' }}>Ngày Tháng</th>
                    <th className="whitespace-nowrap" style={{ padding: '9px' }}>Mã Hàng</th>
                    <th className="whitespace-nowrap" style={{ padding: '9px' }}>Số HĐ</th>
                    <th className="whitespace-nowrap" style={{ padding: '9px' }}>Tên tài xế</th>
                    <th className="whitespace-nowrap" style={{ padding: '9px', textAlign: 'right' }}>Số Lượng</th>
                    <th className="whitespace-nowrap" style={{ padding: '9px' }}>Ghi Chú</th>
                    <th className="whitespace-nowrap" style={{ padding: '9px' }}>Chứng Từ / Hình Ảnh</th>
                  </tr>
                </thead>
                <tbody>
                  {getContractFrameLogs(historyContract).length === 0 ? (
                    <tr><td className="whitespace-nowrap" colSpan={8} style={{ padding: '18px', textAlign: 'center', color: '#64748b' }}>Chưa có đợt nhập khung nào được ghi nhận.</td></tr>
                  ) : getContractFrameLogs(historyContract).map((log: any, index: number) => {
                    const proofImage = log.image || log.imageProof;
                    const allocation = Array.isArray(log.contractAllocations)
                      ? log.contractAllocations.find((item: CompanyContractReceiptAllocation) =>
                        String(item.contractId) === String(historyContract.id)
                      )
                      : undefined;
                    return (
                      <tr key={log.id || log.slipNo || index} style={{ borderTop: '1px solid #e2e8f0' }}>
                        <td className="whitespace-nowrap" style={{ padding: '9px', fontWeight: 'bold' }}>Lần {index + 1}</td>
                        <td className="whitespace-nowrap" style={{ padding: '9px' }}>{formatDateVN(log.date)}</td>
                        <td className="whitespace-nowrap" style={{ padding: '9px', color: '#7c3aed', fontWeight: 'bold' }}>{log.productCode || historyContract.productCode}</td>
                        <td className="whitespace-nowrap" style={{ padding: '9px', color: '#1e40af', fontWeight: 'bold' }}>{allocation?.contractNo || log.contractNo || historyContract.contractNo || '—'}</td>
                        <td className="whitespace-nowrap" style={{ padding: '9px' }}>{log.driverName || '—'}</td>
                        <td className="whitespace-nowrap" style={{ padding: '9px', textAlign: 'right', fontWeight: 'bold' }}>{getReceiptContractQuantity(log, historyContract).toLocaleString()} {historyContract.unit || log.unit || 'bộ'}</td>
                        <td className="whitespace-nowrap" style={{ padding: '9px', color: '#475569' }}>{log.note || '—'}</td>
                        <td className="whitespace-nowrap" style={{ padding: '9px' }}>
                          <div style={{ display: 'grid', gap: '6px' }}>
                            {proofImage && (
                              <button type="button" onClick={() => setEnlargedProofImage(proofImage)} style={{ padding: 0, border: 0, background: 'none', cursor: 'zoom-in' }} title="Bấm để phóng to ảnh chứng từ">
                                <img src={proofImage} alt={`Chứng từ nhập khung lần ${index + 1}`} style={{ display: 'block', width: '72px', height: '56px', objectFit: 'cover', borderRadius: '4px', border: '1px solid #cbd5e1' }} />
                              </button>
                            )}
                            {(Array.isArray(log.attachments) ? log.attachments : []).map((attachment: ContractSettlementAttachment) => (
                              <button
                                key={attachment.id}
                                type="button"
                                onClick={() => { void openSlipAttachment(attachment); }}
                                style={{ padding: '4px 7px', border: '1px solid #bfdbfe', borderRadius: '4px', backgroundColor: '#eff6ff', color: '#1d4ed8', textAlign: 'left', cursor: 'pointer', fontSize: '11px' }}
                              >
                                📎 {attachment.name}
                              </button>
                            ))}
                            {!proofImage && (!Array.isArray(log.attachments) || log.attachments.length === 0) && (
                              <span style={{ color: '#94a3b8' }}>Không có chứng từ</span>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </ExcelExportTable>
            </div>
          </section>
        </div>
      )}

      {frameReceiptPreview && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Xem trước phiếu nhập khung sơn từ tổ đan"
          style={{ position: 'fixed', inset: 0, zIndex: 1300, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '20px', backgroundColor: 'rgba(15, 23, 42, 0.65)' }}
        >
          <style>{`
            @media print {
              body * { visibility: hidden !important; }
              #frame-receipt-print-area, #frame-receipt-print-area * { visibility: visible !important; }
              #frame-receipt-print-area {
                position: absolute !important;
                inset: 0 !important;
                width: 100% !important;
                max-width: none !important;
                margin: 0 !important;
                padding: 12mm !important;
                border: 0 !important;
                box-shadow: none !important;
              }
              .frame-receipt-modal-actions { display: none !important; }
              @page { size: A4 portrait; margin: 0; }
            }
          `}</style>
          <div style={{ width: 'min(900px, 96vw)', maxHeight: '94vh', display: 'flex', flexDirection: 'column', overflow: 'hidden', borderRadius: '12px', backgroundColor: '#e2e8f0', boxShadow: '0 24px 60px rgba(0,0,0,0.3)' }}>
            <div
              id="frame-receipt-print-area"
              ref={frameReceiptPrintAreaRef}
              style={{ overflowY: 'auto', padding: '32px 40px', color: '#0f172a', backgroundColor: '#fff', fontFamily: 'Arial, sans-serif' }}
            >
              <header style={{ textAlign: 'center', borderBottom: '2px solid #0f172a', paddingBottom: '16px', marginBottom: '20px' }}>
                <div style={{ fontSize: '18px', fontWeight: 800, letterSpacing: '1px' }}>LỤC BÌNH CRAFTS</div>
                <h2 style={{ margin: '8px 0 4px', fontSize: '21px' }}>PHIẾU NHẬP KHUNG SƠN TỪ TỔ ĐAN</h2>
                <div style={{ fontSize: '13px' }}>Ngày lập phiếu: {formatDateVN(getTodayISO())}</div>
              </header>

              <section style={{ marginBottom: '18px' }}>
                <h3 style={{ margin: '0 0 10px', paddingBottom: '6px', borderBottom: '1px solid #64748b', fontSize: '15px' }}>I. THÔNG TIN GIAO NHẬN</h3>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px 24px', fontSize: '14px' }}>
                  <div><strong>Số phiếu:</strong> {frameReceiptPreview.receipt.slipNo}</div>
                  <div><strong>Ngày nhận khung:</strong> {formatDateVN(frameReceiptPreview.receipt.date)}</div>
                  <div><strong>Tên tổ đan:</strong> {frameReceiptPreview.contract.craftGroupLeader || frameReceiptPreview.contract.weavingTeamName || frameReceiptPreview.contract.contractorName || frameReceiptPreview.receipt.partnerName || '—'}</div>
                  <div><strong>Số điện thoại / Zalo:</strong> {frameReceiptPreview.contract.zalo || frameReceiptPreview.contract.phone || '—'}</div>
                  <div><strong>Mã hợp đồng công ty:</strong> {frameReceiptPreview.contract.parentContractNo || frameReceiptPreview.contract.contractNo || '—'}</div>
                  <div><strong>Mã hàng:</strong> {frameReceiptPreview.receipt.productCode || frameReceiptPreview.contract.productCode || '—'}</div>
                  <div style={{ gridColumn: '1 / -1' }}><strong>Tên sản phẩm:</strong> {frameReceiptPreview.receipt.productName || frameReceiptPreview.contract.productName || '—'}</div>
                </div>
              </section>

              <section style={{ marginBottom: '18px' }}>
                <h3 style={{ margin: '0 0 10px', paddingBottom: '6px', borderBottom: '1px solid #64748b', fontSize: '15px' }}>II. CHI TIẾT SỐ LƯỢNG &amp; TÌNH TRẠNG KHUNG</h3>
                <div className="w-full overflow-x-auto -webkit-overflow-scrolling-touch my-3 shadow-sm rounded-lg border border-gray-100 erp-table-scroll"><ExcelExportTable style={{ borderCollapse: 'collapse' }} className="min-w-[800px] divide-y divide-gray-200 text-sm">
                  <tbody>
                    {([
                      ['Tổng số lượng đã phát', frameReceiptPreview.issuedQuantity, frameReceiptPreview.contract.unit || 'Bộ'],
                      ['Số lượng đã trả trước đó', frameReceiptPreview.returnedBefore, frameReceiptPreview.contract.unit || 'Bộ'],
                      ['Lần trả này (quy đổi theo hợp đồng)', frameReceiptPreview.returnedThisTime, frameReceiptPreview.contract.unit || 'Bộ'],
                      ['Số lượng thực tế nhập kho', frameReceiptPreview.receipt.quantity, frameReceiptPreview.receipt.unit || 'Cái'],
                      ['Số khung ở tổ đan', Math.max(0, frameReceiptPreview.issuedQuantity - frameReceiptPreview.returnedBefore - frameReceiptPreview.returnedThisTime), frameReceiptPreview.contract.unit || 'Bộ']
                    ] as Array<[string, number, string]>).map(([label, quantity, unit]) => (
                      <tr key={label as string}>
                        <th className="whitespace-nowrap" style={{ padding: '8px 10px', border: '1px solid #94a3b8', textAlign: 'left', fontWeight: 600 }}>{label}</th>
                        <td className="whitespace-nowrap" style={{ padding: '8px 10px', border: '1px solid #94a3b8', textAlign: 'right' }}>{Number(quantity) || 0} {unit}</td>
                      </tr>
                    ))}
                  </tbody>
                </ExcelExportTable></div>
              </section>

              <section style={{ minHeight: '76px', marginBottom: '24px' }}>
                <h3 style={{ margin: '0 0 10px', paddingBottom: '6px', borderBottom: '1px solid #64748b', fontSize: '15px' }}>III. TÌNH TRẠNG KHUNG LỖI / GHI CHÚ</h3>
                <div style={{ minHeight: '42px', whiteSpace: 'pre-wrap', fontSize: '14px' }}>{frameReceiptPreview.receipt.note || 'Không có ghi chú.'}</div>
              </section>

              <section style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '24px', marginTop: '32px', textAlign: 'center', fontSize: '14px' }}>
                <div><strong>BÊN GIAO</strong><div style={{ marginTop: '4px' }}>(Đại diện công ty)</div><div style={{ height: '80px' }} /><div>Ký, ghi rõ họ tên</div></div>
                <div><strong>BÊN NHẬN</strong><div style={{ marginTop: '4px' }}>(Tổ đan)</div><div style={{ height: '80px' }} /><div>Ký, ghi rõ họ tên</div></div>
              </section>
            </div>
            <div className="frame-receipt-modal-actions" style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', padding: '14px 18px', backgroundColor: '#f8fafc' }}>
              <button type="button" onClick={() => window.print()} style={{ padding: '10px 14px', border: 0, borderRadius: '7px', backgroundColor: '#0f766e', color: '#fff', fontWeight: 700, cursor: 'pointer' }}>🖨️ In Phiếu / Lưu PDF</button>
              <button
                type="button"
                onClick={() => void handleSendFrameReceiptToZalo(
                  frameReceiptPreview.receipt,
                  frameReceiptPreview.contract,
                  { issued: frameReceiptPreview.issuedQuantity, returned: frameReceiptPreview.returnedAfter }
                )}
                style={{ padding: '10px 14px', border: 0, borderRadius: '7px', backgroundColor: '#2563eb', color: '#fff', fontWeight: 700, cursor: 'pointer' }}
              >📱 Tạo Ảnh Phiếu &amp; Mở Zalo</button>
              <button
                type="button"
                onClick={() => {
                  setFrameReceiptPreview(null);
                  handleReset();
                  setActiveTab('NK_KHUNG');
                  setShowForm(true);
                }}
                style={{ padding: '10px 14px', border: '1px solid #cbd5e1', borderRadius: '7px', backgroundColor: '#fff', color: '#334155', fontWeight: 700, cursor: 'pointer' }}
              >❌ Đóng / Tạo Mới</button>
            </div>
          </div>
        </div>
      )}

      {enlargedProofImage && (
        <div onClick={() => setEnlargedProofImage('')} style={{ position: 'fixed', inset: 0, zIndex: 1200, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '20px', backgroundColor: 'rgba(0, 0, 0, 0.85)' }}>
          <button type="button" onClick={() => setEnlargedProofImage('')} style={{ position: 'absolute', top: '18px', right: '18px', padding: '8px 12px', border: 0, borderRadius: '6px', backgroundColor: '#fff', color: '#111827', fontWeight: 'bold', cursor: 'pointer' }}>✕ Đóng</button>
          <img src={enlargedProofImage} alt="Ảnh chứng từ được phóng to" onClick={event => event.stopPropagation()} style={{ maxWidth: '95vw', maxHeight: '90vh', objectFit: 'contain', borderRadius: '6px' }} />
        </div>
      )}

      {viewedSlipAttachment && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Chứng từ ${viewedSlipAttachment.attachment.name}`}
          onClick={() => setViewedSlipAttachment(null)}
          style={{ position: 'fixed', inset: 0, zIndex: 1250, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '20px', backgroundColor: 'rgba(15, 23, 42, 0.85)' }}
        >
          <button type="button" onClick={() => setViewedSlipAttachment(null)} style={{ position: 'absolute', top: '18px', right: '18px', padding: '8px 12px', border: 0, borderRadius: '6px', backgroundColor: '#fff', color: '#111827', fontWeight: 'bold', cursor: 'pointer' }}>✕ Đóng</button>
          {viewedSlipAttachment.attachment.mimeType.startsWith('image/') ? (
            <img src={viewedSlipAttachment.url} alt={viewedSlipAttachment.attachment.name} onClick={event => event.stopPropagation()} style={{ maxWidth: '95vw', maxHeight: '90vh', objectFit: 'contain', borderRadius: '6px' }} />
          ) : (
            <iframe
              src={viewedSlipAttachment.url}
              title={viewedSlipAttachment.attachment.name}
              onClick={event => event.stopPropagation()}
              style={{ width: 'min(1000px, 95vw)', height: '85vh', border: 0, borderRadius: '6px', backgroundColor: '#fff' }}
            />
          )}
        </div>
      )}
    </div>
  );
};