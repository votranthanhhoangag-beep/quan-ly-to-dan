import ExcelExportTable from './ExcelExportTable';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { ProductImageLightbox } from './CategoryManager';
import { useApp, type ContractItem } from '../context/AppContext';
import { exportRowsToExcel } from '../utils/exportExcel';
import { matchesMonthFilter, normalizeFilterDate, normalizeFilterText } from '../utils/listFilters';
import { getCurrentGradedKnittingExportSlips } from '../utils/knittingExportSources';
import {
  findClosestProductName,
  matchesProductNameSearch,
  normalizeProductNameSearch
} from '../utils/productNameSearch';
import {
  getContractFinancialSummary,
  getContractReceivedDeposit,
  getDebtDueBadge,
  getDebtDueStatus
} from '../utils/contractDebt';
import { getVehicleExpiryWarnings } from '../utils/vehicleExpiry';
import { getVehicleMaintenanceWarnings, recordVehicleMaintenance } from '../utils/vehicleMaintenance';
import { getMaterialIncomingBySource, getMaterialKey, getMaterialStockRows, getMaterialUnit } from '../utils/materialStock';

const formatNumber = (value: number) => value.toLocaleString('vi-VN');
const formatCurrency = (value: number) => `${value.toLocaleString('vi-VN')} đ`;
const formatUnitPrice = (price: number | null, unit: string) =>
  price === null ? '—' : `${formatCurrency(price)}${unit ? ` / ${unit.toLocaleLowerCase('vi')}` : ''}`;
const EMPTY_ARRAY: never[] = [];
const parseScheduleDate = (value: unknown) => {
  const dateValue = String(value || '').trim();
  const isoMatch = dateValue.match(/^(\d{4})-(\d{2})-(\d{2})/);
  const vietnameseMatch = dateValue.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  const year = Number(isoMatch?.[1] || vietnameseMatch?.[3]);
  const month = Number(isoMatch?.[2] || vietnameseMatch?.[2]);
  const day = Number(isoMatch?.[3] || vietnameseMatch?.[1]);
  if (!year || !month || !day) return null;
  const parsed = new Date(Date.UTC(year, month - 1, day));
  if (parsed.getUTCFullYear() !== year || parsed.getUTCMonth() !== month - 1 || parsed.getUTCDate() !== day) return null;
  return parsed;
};
const formatScheduleDate = (value: string) => {
  const parsed = parseScheduleDate(value);
  return parsed
    ? `${String(parsed.getUTCDate()).padStart(2, '0')}/${String(parsed.getUTCMonth() + 1).padStart(2, '0')}/${parsed.getUTCFullYear()}`
    : value;
};

const cardStyle = {
  padding: '18px',
  borderRadius: '12px',
  border: '1px solid',
  boxShadow: '0 2px 8px rgba(15, 23, 42, 0.04)',
  minWidth: 0
} as const;

type DashboardDestination = 'categories' | 'contracts' | 'inventory' | 'materialStockReport';

const isParentContractSettled = (contract: ContractItem) => {
  const settlement = contract.completionSettlement as (
    NonNullable<ContractItem['completionSettlement']> & { settled_at?: unknown }
  ) | undefined;
  const legacyContract = contract as ContractItem & {
    settled_at?: unknown;
    settledAt?: unknown;
    settlementAmount?: unknown;
  };
  return contract.isLiquidated === true ||
    Boolean(settlement) ||
    Number(legacyContract.settlementAmount) > 0 ||
    Boolean(settlement?.settledAt || settlement?.settled_at || legacyContract.settled_at || legacyContract.settledAt);
};

const getContractSettlementDate = (contract: ContractItem) => {
  const settlement = contract.completionSettlement as (
    NonNullable<ContractItem['completionSettlement']> & { settled_at?: unknown }
  ) | undefined;
  const legacyContract = contract as ContractItem & { settled_at?: unknown; settledAt?: unknown };
  return settlement?.settledAt || settlement?.settled_at || legacyContract.settled_at || legacyContract.settledAt || '';
};

const getContractSettlementAmount = (contract: ContractItem) => {
  const settlement = contract.completionSettlement as (
    NonNullable<ContractItem['completionSettlement']> & { settlement_amount?: unknown }
  ) | undefined;
  const legacyContract = contract as ContractItem & {
    settlement_amount?: unknown;
    settlementAmount?: unknown;
  };
  return Number(
    settlement?.settlementAmount ??
    settlement?.settlement_amount ??
    legacyContract.settlementAmount ??
    legacyContract.settlement_amount
  ) || 0;
};
type ReconciliationStage = 'Nhập khung' | 'Xuất khung' | 'Nhập hàng đan' | 'Xuất hàng đan';

interface ProductOption {
  code: string;
  name: string;
  aliases: string[];
}

interface ReconciliationEntry {
  id: string;
  stage: ReconciliationStage;
  date: string;
  slipNo: string;
  contractNo: string;
  partner: string;
  quantity: string;
  details: string;
  attachments: EvidenceAttachment[];
}

interface ProductPriceHistoryEntry {
  id: string;
  companyContractNo: string;
  companyDueDate: string;
  companyPrice: number | null;
  companyUnit: string;
  craftGroupLeader: string;
  craftContractNo: string;
  craftDueDate: string;
  craftPrice: number | null;
  craftUnit: string;
}

interface EvidenceAttachment {
  name: string;
  url: string;
  mimeType: string;
  isImage: boolean;
  source: string;
}

const RECONCILIATION_STAGES: ReconciliationStage[] = [
  'Nhập khung',
  'Xuất khung',
  'Nhập hàng đan',
  'Xuất hàng đan'
];

const normalizeProductCode = (value: unknown) =>
  String(value ?? '').trim().replace(/\s+/g, '').toUpperCase();
const normalizeProductCodeVariant = (value: unknown) =>
  normalizeProductCode(value).replace(/[-_./\\]/g, '');

const createEvidenceAttachment = (
  value: unknown,
  name: string,
  source: string,
  mimeType = ''
): EvidenceAttachment | null => {
  if (typeof value !== 'string' || !value.trim()) return null;
  const url = value.trim();
  const normalizedMimeType = mimeType.toLocaleLowerCase('vi');
  const isImage = normalizedMimeType.startsWith('image/') ||
    /^data:image\//i.test(url) ||
    /\.(?:png|jpe?g|gif|webp|svg|bmp)(?:[?#].*)?$/i.test(url);

  return { name, url, mimeType: normalizedMimeType, isImage, source };
};

export default function DashboardView({
  onNavigate,
  onOpenSettlementContract,
  onOpenCatalogProduct,
  canNavigate
}: {
  onNavigate: (destination: DashboardDestination) => void;
  onOpenSettlementContract: (contractId: string | number) => void;
  onOpenCatalogProduct: (productCode: string) => void;
  canNavigate: (destination: DashboardDestination) => boolean;
}) {
  const {
    products: loadedProducts,
    contracts: loadedContracts,
    slips: loadedSlips,
    knittingExportSlips: loadedKnittingExportSlips,
    materials: loadedMaterials = [],
    expenses: loadedExpenses = [],
    investmentEntries: loadedInvestmentEntries = [],
    vehicles = [],
    mileageLogs = [],
    updateVehicle
  } = useApp();
  const products = Array.isArray(loadedProducts) ? loadedProducts : EMPTY_ARRAY;
  const contracts = Array.isArray(loadedContracts) ? loadedContracts : EMPTY_ARRAY;
  const slips = Array.isArray(loadedSlips) ? loadedSlips : EMPTY_ARRAY;
  const knittingExportSlips = Array.isArray(loadedKnittingExportSlips) ? loadedKnittingExportSlips : EMPTY_ARRAY;
  const currentGradedKnittingExportSlips = useMemo(
    () => getCurrentGradedKnittingExportSlips(contracts, slips, knittingExportSlips),
    [contracts, slips, knittingExportSlips]
  );
  const materials = Array.isArray(loadedMaterials) ? loadedMaterials : EMPTY_ARRAY;
  const expenses = Array.isArray(loadedExpenses) ? loadedExpenses : EMPTY_ARRAY;
  const investmentEntries = Array.isArray(loadedInvestmentEntries) ? loadedInvestmentEntries : EMPTY_ARRAY;
  const [revenueProductSearch, setRevenueProductSearch] = useState('');
  const [revenueMonth, setRevenueMonth] = useState('');
  const [revenueCurrentPage, setRevenueCurrentPage] = useState(1);
  const [productSearchTerm, setProductSearchTerm] = useState('');
  const [selectedProductCode, setSelectedProductCode] = useState('');
  const [activeProductSuggestion, setActiveProductSuggestion] = useState(0);
  const [isProductImageLightboxOpen, setIsProductImageLightboxOpen] = useState(false);
  const [showProductPriceHistory, setShowProductPriceHistory] = useState(false);
  const [isExportingReconciliation, setIsExportingReconciliation] = useState(false);
  const [isExportingPriceHistory, setIsExportingPriceHistory] = useState(false);
  const today = new Date();
  const currentMonth = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}`;
  const [monthlyReportMonth, setMonthlyReportMonth] = useState(currentMonth);
  const todayUtc = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
  const ungradedExportWarnings = knittingExportSlips.flatMap(slip => {
    if (slip.is_graded !== false) return [];
    const exportDate = parseScheduleDate(slip.date);
    if (!exportDate) return [];
    const daysOverdue = Math.floor((todayUtc - exportDate.getTime()) / 86400000);
    return daysOverdue > 3 ? [{ slip, daysOverdue }] : [];
  }).sort((first, second) =>
    second.daysOverdue - first.daysOverdue ||
    String(first.slip.slipNo || '').localeCompare(String(second.slip.slipNo || ''), 'vi')
  );
  const materialStockRows = getMaterialStockRows(
    materials,
    slips,
    contracts,
    expenses,
    currentMonth
  );
  const materialIncomingBySource = useMemo(
    () => getMaterialIncomingBySource(materials, slips, expenses),
    [materials, slips, expenses]
  );
  const rawMaterialPurchaseCost = materialIncomingBySource.reduce(
    (sum, material) => sum + material.companyIncomingValue + material.outsideIncomingValue,
    0
  );
  const lowStockMaterials = materialStockRows.flatMap(stock => {
    const material = materials.find(item => `id:${item.id}` === stock.key);
    const minimum = Number(material?.lowStockLimit);
    if (!material || !Number.isFinite(minimum) || minimum <= 0 || stock.closing >= minimum) return [];
    return [{ ...stock, minimum, purchaseQuantity: minimum - stock.closing }];
  });
  const expiryWarnings = getVehicleExpiryWarnings(Array.isArray(vehicles) ? vehicles : []);
  const maintenanceWarnings = getVehicleMaintenanceWarnings(
    Array.isArray(vehicles) ? vehicles : [],
    Array.isArray(mileageLogs) ? mileageLogs : []
  );
  const confirmMaintenance = (warning: typeof maintenanceWarnings[number]) => {
    if (!window.confirm(`Xác nhận xe ${warning.vehicle.plateNo} đã thay nhớt/bảo dưỡng tại ${formatNumber(warning.currentKm)} km?`)) return;
    updateVehicle(recordVehicleMaintenance(warning.vehicle, warning.currentKm));
  };
  const renderExpiryTable = (
    title: string,
    rows: typeof expiryWarnings.insurance,
    accent: string
  ) => rows.length > 0 ? (
    <article style={{ ...cardStyle, backgroundColor: '#fff', borderColor: '#fecaca' }}>
      <h3 style={{ margin: '0 0 10px', color: accent, fontSize: '15px' }}>{title}</h3>
      <div className="w-full overflow-x-auto -webkit-overflow-scrolling-touch my-3 shadow-sm rounded-lg border border-gray-100 erp-table-scroll" style={{ overflowX: 'auto' }}>
        <ExcelExportTable style={{ borderCollapse: 'collapse' }} className="min-w-[800px] divide-y divide-gray-200 text-sm">
          <thead>
            <tr>
              {['Tên xe', 'Biển số xe', 'Ngày hết hạn', 'Trạng thái'].map(header => (
                <th className="whitespace-nowrap" key={header} style={{ padding: '8px', backgroundColor: '#f1f5f9', color: '#475569', textAlign: 'left' }}>{header}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map(({ vehicle, expiryDate, daysRemaining }) => {
              const overdue = daysRemaining < 0;
              const status = overdue ? 'Đã quá hạn' : daysRemaining === 0 ? 'Hết hạn hôm nay' : `Còn ${daysRemaining} ngày`;
              return (
                <tr key={vehicle.id} style={{ borderTop: '1px solid #e2e8f0' }}>
                  <td className="whitespace-nowrap" style={{ padding: '8px' }}>{vehicle.vehicleName || '—'}</td>
                  <td className="whitespace-nowrap" style={{ padding: '8px', fontWeight: 700 }}>{vehicle.plateNo || '—'}</td>
                  <td className="whitespace-nowrap" style={{ padding: '8px', whiteSpace: 'nowrap' }}>{expiryDate}</td>
                  <td className="whitespace-nowrap" style={{ padding: '8px', color: overdue ? '#b91c1c' : '#b45309', fontWeight: 800 }}>{status}</td>
                </tr>
              );
            })}
          </tbody>
        </ExcelExportTable>
      </div>
    </article>
  ) : null;
  const parentContracts = useMemo(
    () => contracts.filter(contract => contract.contractType === 'PARENT' || !contract.contractType),
    [contracts]
  );
  const subContracts = useMemo(
    () => contracts.filter(contract => contract.contractType === 'SUB'),
    [contracts]
  );
  const displayParentContracts = parentContracts.filter(contract =>
    !contract.noDeposit && getContractReceivedDeposit(contract) <= 0
  );
  const displaySubContracts = subContracts.filter(contract =>
    !contract.noDeposit && getContractReceivedDeposit(contract) <= 0
  );
  const frameReceipts = useMemo(
    () => slips.filter(slip => {
      const slipNo = String(slip.slipNo || '').toUpperCase();
      const type = String(slip.type || '').toUpperCase();
      return type === 'NK' || type === 'NHAP' || slipNo.startsWith('NK') ||
        ((type === 'NK_KHUNG' || type === 'KS' || slipNo.startsWith('KS')) &&
          !slip.sourceContractId && !slip.craftGroupLeader);
    }),
    [slips]
  );
  const productOptions = useMemo(() => {
    const options = new Map<string, ProductOption>();
    const addOption = (rawCode: unknown, rawName: unknown) => {
      const code = String(rawCode || '').trim();
      const name = String(rawName || '').trim();
      const key = normalizeProductCode(code);
      if (!key) return;
      const existing = options.get(key);
      if (existing) {
        if (name && !existing.aliases.some(alias => normalizeFilterText(alias) === normalizeFilterText(name))) {
          existing.aliases.push(name);
        }
        return;
      }
      options.set(key, { code, name: name || code, aliases: name ? [name] : [] });
    };

    products.forEach(product => addOption(product.code, product.name));
    contracts.forEach(contract => addOption(contract.productCode, contract.productName));
    slips.forEach(slip => addOption(slip.productCode, slip.productName));
    knittingExportSlips.forEach(slip => addOption(slip.productCode, slip.productName));

    return Array.from(options.values()).sort((first, second) =>
      first.name.localeCompare(second.name, 'vi') || first.code.localeCompare(second.code, 'vi')
    );
  }, [contracts, knittingExportSlips, products, slips]);
  const matchingProductSuggestions = useMemo(() => {
    if (!productSearchTerm.trim() || selectedProductCode) return [];
    const compactQuery = normalizeProductNameSearch(productSearchTerm).replace(/\s/g, '');
    return productOptions
      .filter(option =>
        normalizeProductNameSearch(option.code).replace(/\s/g, '').includes(compactQuery) ||
        option.aliases.some(alias => matchesProductNameSearch(alias, productSearchTerm))
      )
      .slice(0, 8);
  }, [productOptions, productSearchTerm, selectedProductCode]);
  const closestProductSuggestion = useMemo(() => {
    if (!productSearchTerm.trim() || selectedProductCode || matchingProductSuggestions.length > 0) return null;
    return findClosestProductName(
      productSearchTerm,
      productOptions.flatMap(option => option.aliases.map(name => ({ name, code: option.code })))
    );
  }, [matchingProductSuggestions, productOptions, productSearchTerm, selectedProductCode]);
  const selectedProduct = productOptions.find(option =>
    normalizeProductCode(option.code) === normalizeProductCode(selectedProductCode)
  );
  const selectedCatalogProduct = useMemo(() => {
    const selectedCode = normalizeProductCode(selectedProductCode);
    if (!selectedCode) return undefined;

    const exactMatch = products.find(product =>
      normalizeProductCode(product.code) === selectedCode
    );
    if (exactMatch) return exactMatch;

    const selectedNames = new Set(
      [selectedProduct?.name, ...(selectedProduct?.aliases || [])]
        .filter((name): name is string => Boolean(name))
        .map(normalizeFilterText)
    );
    const nameMatches = products.filter(product =>
      selectedNames.has(normalizeFilterText(product.name))
    );
    if (nameMatches.length === 1) return nameMatches[0];

    const selectedVariant = normalizeProductCodeVariant(selectedCode);
    if (selectedVariant.length < 2) return undefined;
    const codeMatches = products.filter(product => {
      const catalogCode = normalizeProductCode(product.code);
      const catalogVariant = normalizeProductCodeVariant(catalogCode);
      return catalogVariant.length >= 2 &&
        (catalogVariant.startsWith(selectedVariant) || selectedVariant.startsWith(catalogVariant));
    });
    return codeMatches.length === 1 ? codeMatches[0] : undefined;
  }, [products, selectedProduct, selectedProductCode]);
  const catalogImageThumbnailUrl = selectedCatalogProduct?.image_url ||
    selectedCatalogProduct?.imageUrl ||
    selectedCatalogProduct?.image_hd_url ||
    '';
  const catalogImageUrl = selectedCatalogProduct?.image_hd_url ||
    selectedCatalogProduct?.image_url ||
    selectedCatalogProduct?.imageUrl ||
    '';
  const productPriceHistory = useMemo(() => {
    const selectedCode = normalizeProductCode(selectedProductCode);
    if (!selectedCode) return [] as ProductPriceHistoryEntry[];

    const matchingContracts = contracts.filter(contract =>
      normalizeProductCode(contract.productCode) === selectedCode
    );
    const matchingSubContracts = matchingContracts.filter(contract => contract.contractType === 'SUB');
    const matchingCompanyContracts = matchingContracts.filter(contract => contract.contractType !== 'SUB');
    const matchedSubContractIds = new Set<string>();
    const entries: ProductPriceHistoryEntry[] = [];
    const getPrice = (value: unknown) => {
      const price = Number(value);
      return Number.isFinite(price) ? price : null;
    };

    matchingCompanyContracts.forEach(companyContract => {
      const companyContractNo = normalizeFilterText(companyContract.contractNo);
      const relatedSubContracts = companyContractNo
        ? matchingSubContracts.filter(contract =>
          normalizeFilterText(contract.parentContractNo) === companyContractNo
        )
        : [];
      if (relatedSubContracts.length === 0) {
        entries.push({
          id: `company:${companyContract.id}`,
          companyContractNo: companyContract.contractNo || '—',
          companyDueDate: companyContract.dueDate || '',
          companyPrice: getPrice(companyContract.unitPrice),
          companyUnit: companyContract.unit || '',
          craftGroupLeader: '',
          craftContractNo: '',
          craftDueDate: '',
          craftPrice: null,
          craftUnit: ''
        });
        return;
      }

      relatedSubContracts.forEach(craftContract => {
        matchedSubContractIds.add(String(craftContract.id));
        entries.push({
          id: `company:${companyContract.id}:craft:${craftContract.id}`,
          companyContractNo: companyContract.contractNo || '—',
          companyDueDate: companyContract.dueDate || '',
          companyPrice: getPrice(companyContract.unitPrice),
          companyUnit: companyContract.unit || '',
          craftGroupLeader: craftContract.craftGroupLeader || '',
          craftContractNo: craftContract.contractNo || '',
          craftDueDate: craftContract.dueDate || '',
          craftPrice: getPrice(craftContract.unitPrice),
          craftUnit: craftContract.unit || ''
        });
      });
    });

    matchingSubContracts
      .filter(contract => !matchedSubContractIds.has(String(contract.id)))
      .forEach(craftContract => {
        const parentContractNo = normalizeFilterText(craftContract.parentContractNo);
        const companyContract = parentContractNo
          ? contracts.find(contract =>
            contract.contractType !== 'SUB' &&
            normalizeFilterText(contract.contractNo) === parentContractNo
          )
          : undefined;
        entries.push({
          id: `craft:${craftContract.id}`,
          companyContractNo: companyContract?.contractNo || craftContract.parentContractNo || '—',
          companyDueDate: companyContract?.dueDate || '',
          companyPrice: companyContract ? getPrice(companyContract.unitPrice) : null,
          companyUnit: companyContract?.unit || '',
          craftGroupLeader: craftContract.craftGroupLeader || '',
          craftContractNo: craftContract.contractNo || '',
          craftDueDate: craftContract.dueDate || '',
          craftPrice: getPrice(craftContract.unitPrice),
          craftUnit: craftContract.unit || ''
        });
      });

    return entries.sort((first, second) => {
      const firstDate = parseScheduleDate(first.craftDueDate || first.companyDueDate)?.getTime() || 0;
      const secondDate = parseScheduleDate(second.craftDueDate || second.companyDueDate)?.getTime() || 0;
      return secondDate - firstDate ||
        first.companyContractNo.localeCompare(second.companyContractNo, 'vi');
    });
  }, [contracts, selectedProductCode]);
  const reconciliation = useMemo(() => {
    const selectedCode = normalizeProductCode(selectedProductCode);
    if (!selectedCode) return { entries: [] as ReconciliationEntry[], attachments: [] as EvidenceAttachment[] };

    const matchingContracts = contracts.filter(contract =>
      normalizeProductCode(contract.productCode) === selectedCode
    );
    const matchingContractNumbers = new Set(matchingContracts.map(contract =>
      normalizeFilterText(contract.contractNo)
    ).filter(Boolean));
    const matchesProduct = (recordCode: unknown, contractNo: unknown) => {
      const code = normalizeProductCode(recordCode);
      if (code) return code === selectedCode;
      return matchingContractNumbers.has(normalizeFilterText(contractNo));
    };
    const attachmentMap = new Map<string, EvidenceAttachment>();
    const addAttachment = (attachment: EvidenceAttachment | null) => {
      if (!attachment) return;
      attachmentMap.set(`${attachment.source}|${attachment.url}`, attachment);
    };
    matchingContracts.forEach(contract => {
      addAttachment(createEvidenceAttachment(
        contract.contractImage,
        `Hồ sơ ${contract.contractNo || 'hợp đồng'}`,
        `Hợp đồng ${contract.contractNo || '—'}`
      ));
    });

    const matchingFrameReceipts = frameReceipts.filter(slip =>
      matchesProduct(slip.productCode, slip.contractNo)
    );
    const entries: ReconciliationEntry[] = matchingFrameReceipts.map(slip => {
      const contract = matchingContracts.find(item =>
        normalizeFilterText(item.contractNo) === normalizeFilterText(slip.contractNo)
      );
      const source = `Phiếu ${slip.slipNo || 'nhập khung'}`;
      const sizes = Object.entries(slip.sizeQuantities || {})
        .map(([size, quantity]) => `${size}: ${formatNumber(Number(quantity) || 0)}`)
        .join(' · ');
      const attachments = [
        createEvidenceAttachment(slip.imageProof, 'Hình chứng từ', source),
        createEvidenceAttachment(slip.image, 'Hình phiếu', source)
      ].filter((attachment): attachment is EvidenceAttachment => attachment !== null);
      attachments.forEach(addAttachment);
      return {
        id: `frame-in:${slip.id}`,
        stage: 'Nhập khung',
        date: slip.date || '',
        slipNo: slip.slipNo || '—',
        contractNo: slip.contractNo || contract?.contractNo || '—',
        partner: slip.partnerName || slip.partner || contract?.companyName || contract?.company || '—',
        quantity: `${formatNumber(Number(slip.quantity) || 0)} ${slip.unit || 'khung'}`,
        details: [sizes, slip.note].filter(Boolean).join(' · ') || '—',
        attachments
      };
    });

    matchingContracts.filter(contract => contract.contractType === 'SUB').forEach(contract => {
      const logs = Array.isArray(contract.exportLogs) ? contract.exportLogs : [];
      logs.forEach((log, index) => {
        if (!(Number(log.actualQty) > 0) && !log.exportDate && !log.note) return;
        entries.push({
          id: `frame-out:${contract.id}:${log.id || index}`,
          stage: 'Xuất khung',
          date: log.exportDate || '',
          slipNo: `Đợt giao khung ${index + 1}`,
          contractNo: contract.contractNo || '—',
          partner: contract.craftGroupLeader || '—',
          quantity: `${formatNumber(Number(log.actualQty) || 0)} ${contract.unit || 'bộ'}`,
          details: log.note || `Hợp đồng Công ty: ${contract.parentContractNo || '—'}`,
          attachments: []
        });
      });
      if (logs.length === 0 && Number(contract.totalActualExported) > 0) {
        entries.push({
          id: `frame-out-total:${contract.id}`,
          stage: 'Xuất khung',
          date: '',
          slipNo: '—',
          contractNo: contract.contractNo || '—',
          partner: contract.craftGroupLeader || '—',
          quantity: `${formatNumber(Number(contract.totalActualExported) || 0)} ${contract.unit || 'bộ'}`,
          details: 'Tổng số liệu lưu trên hợp đồng; không có ngày chi tiết.',
          attachments: []
        });
      }

      (Array.isArray(contract.receivedGoodsLogs) ? contract.receivedGoodsLogs : []).forEach(log => {
        if (!(Number(log.quantity) > 0) && !log.receivedDate && !log.note) return;
        const sizes = Object.entries(log.sizeQuantities || {})
          .map(([size, quantity]) => `${size}: ${formatNumber(Number(quantity) || 0)}`)
          .join(' · ');
        entries.push({
          id: `knitting-in:${contract.id}:${log.id}`,
          stage: 'Nhập hàng đan',
          date: log.receivedDate || '',
          slipNo: '—',
          contractNo: contract.contractNo || '—',
          partner: contract.craftGroupLeader || '—',
          quantity: `Số ghi phiếu: ${formatNumber(Number(log.quantity) || 0)}`,
          details: [
            `Kiểu nhận: ${
              (log.itemTypeOption || contract.itemTypeOption) === 'CAI'
                ? 'cái theo size'
                : (log.itemTypeOption || contract.itemTypeOption) === 'CA_HAI'
                  ? 'bộ và cái lẻ theo size'
                  : contract.unit || 'bộ'
            }`,
            sizes,
            log.note
          ].filter(Boolean).join(' · '),
          attachments: []
        });
      });
    });

    const matchingKnittingExports = knittingExportSlips.filter(slip =>
      matchesProduct(slip.productCode, slip.companyBContractNo || slip.sourceContractNo)
    );
    matchingKnittingExports.forEach(slip => {
      const source = `Phiếu ${slip.slipNo || 'xuất hàng đan'}`;
      const attachments = (Array.isArray(slip.attachments) ? slip.attachments : [])
        .map(attachment => createEvidenceAttachment(
          attachment.dataUrl,
          attachment.name || 'Tệp chứng từ',
          source,
          attachment.mimeType
        ))
        .filter((attachment): attachment is EvidenceAttachment => attachment !== null);
      attachments.forEach(addAttachment);
      const goodQuantity = Number(slip.goodContractQuantity) || 0;
      const defectiveQuantity = Number(slip.defectiveContractQuantity) || 0;
      const goodSizes = Object.entries(slip.goodSizeQuantities || {})
        .map(([size, quantity]) => `Đạt ${size}: ${formatNumber(Number(quantity) || 0)}`)
        .join(' · ');
      const defectiveSizes = Object.entries(slip.defectiveSizeQuantities || {})
        .map(([size, quantity]) => `Loại ${size}: ${formatNumber(Number(quantity) || 0)}`)
        .join(' · ');
      entries.push({
        id: `knitting-out:${slip.id}`,
        stage: 'Xuất hàng đan',
        date: slip.date || '',
        slipNo: slip.slipNo || '—',
        contractNo: slip.companyBContractNo || slip.sourceContractNo || '—',
        partner: slip.parentCompanyName || slip.receivingDriver || '—',
        quantity: `${formatNumber(goodQuantity + defectiveQuantity)} ${slip.unit || 'bộ'}`,
        details: [
          slip.is_graded === false ? 'Chưa phân loại' : `Đạt ${formatNumber(goodQuantity)} · Loại ${formatNumber(defectiveQuantity)}`,
          goodSizes,
          defectiveSizes,
          slip.note
        ].filter(Boolean).join(' · ') || '—',
        attachments
      });
    });

    entries.sort((first, second) => {
      const firstDate = parseScheduleDate(first.date)?.getTime() || 0;
      const secondDate = parseScheduleDate(second.date)?.getTime() || 0;
      return secondDate - firstDate || first.slipNo.localeCompare(second.slipNo, 'vi');
    });

    return { entries, attachments: Array.from(attachmentMap.values()) };
  }, [contracts, frameReceipts, knittingExportSlips, selectedProductCode]);
  const catalogImageAttachment = catalogImageUrl
    ? createEvidenceAttachment(
      catalogImageUrl,
      selectedCatalogProduct?.name || 'Ảnh hàng hóa',
      'Từ Danh mục Hàng Hóa',
      'image/*'
    )
    : null;
  const displayedAttachments = reconciliation.attachments.length > 0
    ? reconciliation.attachments
    : catalogImageAttachment ? [catalogImageAttachment] : [];
  const getContractContactPhone = (contract: typeof contracts[number]) => {
    const contactFields = contract as typeof contract & {
      companyPhone?: unknown;
      partnerPhone?: unknown;
      contactPhone?: unknown;
      companyZalo?: unknown;
      partnerZalo?: unknown;
    };
    const phone = [
      contract.zalo,
      contract.phone,
      contactFields.companyZalo,
      contactFields.partnerZalo,
      contactFields.companyPhone,
      contactFields.partnerPhone,
      contactFields.contactPhone
    ].find(value => typeof value === 'string' && value.trim());
    return typeof phone === 'string' ? phone.replace(/\D/g, '') : '';
  };
  const getParentReceivedQuantity = useCallback((contract: typeof parentContracts[number]) => {
    const contractNo = String(contract.contractNo || '').trim().toLowerCase();
    const productCode = String(contract.productCode || '').trim().toLowerCase();
    const sameCodeContracts = parentContracts.filter(parent =>
      String(parent.productCode || '').trim().toLowerCase() === productCode
    );
    return frameReceipts
      .reduce((sum, slip) => {
        const allocation = slip.contractAllocations?.find(item =>
          String(item.contractId) === String(contract.id)
        );
        if (Array.isArray(slip.contractAllocations)) {
          return allocation ? sum + (Number(allocation.quantity) || 0) : sum;
        }
        if (slip.contractId !== undefined) {
          return String(slip.contractId) === String(contract.id)
            ? sum + (Number(slip.quantity) || 0)
            : sum;
        }
        if (Array.isArray(slip.contractIds) && slip.contractIds.length === 1) {
          return String(slip.contractIds[0]) === String(contract.id)
            ? sum + (Number(slip.quantity) || 0)
            : sum;
        }
        const slipContractNo = String(slip.contractNo || '').trim().toLowerCase();
        if (slipContractNo) {
          return slipContractNo === contractNo
            ? sum + (Number(slip.quantity) || 0)
            : sum;
        }
        const ids = Array.isArray(slip.contractIds) ? slip.contractIds : [];
        if (ids.length > 1) {
          return String(ids[0]) === String(contract.id)
            ? sum + (Number(slip.quantity) || 0)
            : sum;
        }
        return sameCodeContracts.length === 1 &&
          String(slip.productCode || '').trim().toLowerCase() === productCode
          ? sum + (Number(slip.quantity) || 0)
          : sum;
      }, 0);
  }, [parentContracts, frameReceipts]);
  const todayDate = new Date().setHours(0, 0, 0, 0);
  const getDeadlineRow = (
    contract: typeof contracts[number],
    deadlineType: string,
    deadlineDate: string | undefined,
    contactName: string
  ) => {
    if (!deadlineDate) return [];
    const parsedDate = parseScheduleDate(deadlineDate);
    if (!parsedDate) return [];
    const deadlineDay = new Date(
      parsedDate.getUTCFullYear(),
      parsedDate.getUTCMonth(),
      parsedDate.getUTCDate()
    ).setHours(0, 0, 0, 0);
    const daysRemaining = Math.round((deadlineDay - todayDate) / 86400000);
    if (daysRemaining > 3) return [];
    return [{
      contract,
      deadlineType,
      deadlineDate,
      daysRemaining,
      contactName,
      contractKind: contract.contractType === 'SUB' ? 'HĐ Tổ Đan' : 'HĐ Công ty',
      contactPhone: getContractContactPhone(contract)
    }];
  };
  const companyDeadlineRows = displayParentContracts.flatMap(contract => {
    const targetQuantity = Number(contract.quantity) || 0;
    const receivedQuantity = getParentReceivedQuantity(contract);
    if (contract.isLiquidated || targetQuantity <= 0 || receivedQuantity >= targetQuantity) return [];
    return getDeadlineRow(
      contract,
      `Hạn HĐ Cty: ${contract.contractNo || '—'}`,
      contract.dueDate,
      contract.companyName || contract.company || '—'
    );
  });
  const weavingDeadlineRows = displaySubContracts.flatMap(contract => {
    const linkedParent = parentContracts.find(parent =>
      String(parent.contractNo || '').trim().toLocaleLowerCase('vi') ===
      String(contract.parentContractNo || '').trim().toLocaleLowerCase('vi')
    );
    const targetQuantity = Number(contract.quantity) || 0;
    const loggedQuantity = (Array.isArray(contract.exportLogs) ? contract.exportLogs : [])
      .reduce((sum, log) => sum + (Number(log.actualQty) || 0), 0);
    const completedQuantity = Math.max(Number(contract.totalActualExported) || 0, loggedQuantity);
    if (
      contract.isLiquidated ||
      linkedParent?.isLiquidated ||
      (targetQuantity > 0 && completedQuantity >= targetQuantity)
    ) return [];
    return getDeadlineRow(
      contract,
      `Hạn Tổ Đan: ${contract.craftGroupLeader || '—'}`,
      contract.dueDate,
      contract.craftGroupLeader || '—'
    );
  });
  const deliveryDeadlineRows = [...companyDeadlineRows, ...weavingDeadlineRows].sort((first, second) =>
    first.daysRemaining - second.daysRemaining ||
    String(first.contract.contractNo || '').localeCompare(String(second.contract.contractNo || ''), 'vi')
  );
  const overdueDeliveryDeadlines = deliveryDeadlineRows.filter(row => row.daysRemaining < 0);
  const upcomingDeliveryDeadlines = deliveryDeadlineRows.filter(row =>
    row.daysRemaining >= 0 && row.daysRemaining <= 3
  );
  const deliveryDeadlineGroups = [
    { label: '🚨 CẢNH BÁO TRỄ HẠN', rows: overdueDeliveryDeadlines, color: '#b91c1c', backgroundColor: '#fee2e2', borderColor: '#fca5a5' },
    { label: '⚠️ CẢNH BÁO SẮP TỚI HẠN · HÔM NAY ĐẾN 3 NGÀY TỚI', rows: upcomingDeliveryDeadlines, color: '#a16207', backgroundColor: '#fef3c7', borderColor: '#fcd34d' }
  ];
  const parentContractsByNo = new Map<string, typeof parentContracts[number]>();
  displayParentContracts.forEach(contract => {
    const contractNo = String(contract.contractNo || '').trim().toLowerCase();
    const key = contractNo || `id:${contract.id}`;
    if (!parentContractsByNo.has(key)) parentContractsByNo.set(key, contract);
  });

  const receivedFramesByParent = displayParentContracts.map(contract => {
    const received = getParentReceivedQuantity(contract);
    const quantity = Number(contract.quantity) || 0;
    return { received, quantity };
  });

  const parentContractCount = parentContractsByNo.size;
  const totalParentQty = displayParentContracts.reduce((sum, contract) => sum + (Number(contract.quantity) || 0), 0);
  const completeParentContracts = receivedFramesByParent.filter(item =>
    item.quantity > 0 && item.received >= item.quantity
  ).length;
  const totalReceivedFrames = frameReceipts.reduce((sum, slip) => sum + (Number(slip.quantity) || 0), 0);
  const matchedReceivedFrames = receivedFramesByParent.reduce((sum, item) => sum + item.received, 0);
  const totalSubQty = displaySubContracts.reduce((sum, contract) => sum + (Number(contract.quantity) || 0), 0);
  const totalSubReceived = displaySubContracts.reduce((sum, contract) => {
    const logTotal = (Array.isArray(contract.exportLogs) ? contract.exportLogs : [])
      .reduce((logSum, log) => logSum + (Number(log.actualQty) || 0), 0);
    return sum + Math.max(Number(contract.totalActualExported) || 0, logTotal);
  }, 0);
  const completeSubContracts = displaySubContracts.filter(contract => {
    const logTotal = (Array.isArray(contract.exportLogs) ? contract.exportLogs : [])
      .reduce((sum, log) => sum + (Number(log.actualQty) || 0), 0);
    const received = Math.max(Number(contract.totalActualExported) || 0, logTotal);
    const quantity = Number(contract.quantity) || 0;
    return quantity > 0 && received >= quantity;
  }).length;

  // TÍNH TOÁN DANH SÁCH TỪNG MÃ KHUNG & LỌC MÃ CÒN KHUNG CHƯA PHÁT CHO TỔ ĐAN
  const frameStockByCode = new Map<string, {
    productCode: string;
    productName: string;
    daNhanCty: number;
    daPhatToDan: number;
  }>();

  const getOrCreateFrameStock = (rawCode: string, fallbackName = '') => {
    const code = String(rawCode || '').trim();
    if (!code) return null;
    const key = code.toLowerCase();
    let entry = frameStockByCode.get(key);
    if (!entry) {
      entry = {
        productCode: code,
        productName: fallbackName,
        daNhanCty: 0,
        daPhatToDan: 0
      };
      frameStockByCode.set(key, entry);
    } else if (!entry.productName && fallbackName) {
      entry.productName = fallbackName;
    }
    return entry;
  };

  // Đăng ký trước mã từ hợp đồng Công ty để chuẩn hóa tên hàng và mã hàng
  parentContracts.forEach(contract => {
    if (contract.productCode) {
      getOrCreateFrameStock(contract.productCode, contract.productName);
    }
  });

  // 1. daNhanCty: tổng số khung của mã này đã nhận từ Công ty
  frameReceipts.forEach(slip => {
    let code = String(slip.productCode || '').trim();
    let name = String(slip.productName || '').trim();
    if (!code && slip.contractNo) {
      const parent = parentContracts.find(p =>
        String(p.contractNo || '').trim().toLowerCase() === String(slip.contractNo || '').trim().toLowerCase()
      );
      if (parent) {
        code = String(parent.productCode || '').trim();
        if (!name) name = String(parent.productName || '').trim();
      }
    }
    if (!code) return;
    const item = getOrCreateFrameStock(code, name);
    if (item) {
      item.daNhanCty += Number(slip.quantity) || 0;
    }
  });

  // 2. daPhatToDan: tổng số khung của mã này đã xuất/phát cho tổ đan
  subContracts.forEach(contract => {
    const code = String(contract.productCode || '').trim();
    if (!code) return;
    const item = getOrCreateFrameStock(code, contract.productName);
    if (item) {
      const logTotal = (Array.isArray(contract.exportLogs) ? contract.exportLogs : [])
        .reduce((sum, log) => sum + (Number(log.actualQty) || 0), 0);
      const issuedQty = Math.max(Number(contract.totalActualExported) || 0, logTotal);
      item.daPhatToDan += issuedQty;
    }
  });

  // 3. conLaiChuaPhat = Math.max(0, daNhanCty - daPhatToDan) & chỉ render mã có conLaiChuaPhat > 0
  const unallocatedFrames = Array.from(frameStockByCode.values())
    .map(item => ({
      ...item,
      conLaiChuaPhat: Math.max(0, item.daNhanCty - item.daPhatToDan)
    }))
    .filter(item => item.conLaiChuaPhat > 0)
    .sort((a, b) => b.conLaiChuaPhat - a.conLaiChuaPhat || a.productCode.localeCompare(b.productCode, 'vi'));

  const getContractAmount = (contract: typeof contracts[number]) =>
    Number(contract.totalAmount) || (Number(contract.quantity) || 0) * (Number(contract.unitPrice) || 0);
  const weavingContractValue = subContracts.reduce((sum, contract) => sum + getContractAmount(contract), 0);
  const totalInvestmentCapital = investmentEntries.reduce((sum, entry) => sum + (Number(entry.amount) || 0), 0);
  const totalContractCosts = weavingContractValue + rawMaterialPurchaseCost;

  // TÍNH TOÁN DOANH THU THỰC TẾ (REALIZED REVENUE) TỪ CÁC ĐỢT XUẤT HÀNG ĐẠT
  const findParentForExport = useCallback((slip: typeof knittingExportSlips[number]) => parentContracts.find(contract =>
    (slip.companyBContractId !== undefined
      ? String(contract.id) === String(slip.companyBContractId)
      : String(contract.contractNo || '').trim().toLowerCase() === String(slip.companyBContractNo || '').trim().toLowerCase()) &&
    String(contract.productCode || '').trim().toLowerCase() === String(slip.productCode || '').trim().toLowerCase()
  ), [parentContracts]);

  const repairedGoodQuantityByExport = useMemo(() => {
    const result = new Map<string, number>();
    (Array.isArray(slips) ? slips : []).forEach(slip => {
      if (!slip || String(slip.type || '').toUpperCase() !== 'NHAN_SUA_KHOAN') return;
      (Array.isArray(slip.repairLines) ? slip.repairLines : []).forEach((line: any) => {
        if (!line) return;
        const sourceExportId = line.sourceKnittingExportSlipId;
        if (sourceExportId === undefined || sourceExportId === null) return;
        const sourceExport = currentGradedKnittingExportSlips.find(item =>
          String(item.id) === String(sourceExportId)
        );
        const piecesPerSet = Number(sourceExport?.piecesPerSet) || 1;
        const goodBundles = Math.max(0, Number(line.goodBundleQuantity) || 0);
        const goodSizes = line.goodSizeQuantities && typeof line.goodSizeQuantities === 'object'
          ? (Object.values(line.goodSizeQuantities) as unknown[]).reduce((sum: number, quantity) =>
            sum + (Number(quantity) || 0), 0)
          : 0;
        const repairedQuantity = line.goodQuantity !== undefined
          ? Math.max(0, Number(line.goodQuantity) || 0)
          : piecesPerSet > 1
            ? goodBundles + (goodSizes / piecesPerSet)
            : goodBundles + goodSizes;
        if (repairedQuantity <= 0) return;
        const key = String(sourceExportId);
        result.set(key, (result.get(key) || 0) + repairedQuantity);
      });
    });
    return result;
  }, [slips, currentGradedKnittingExportSlips]);

  const realizedRevenueContracts = useMemo(() => parentContracts.map(contract => {
    const matchedExports = currentGradedKnittingExportSlips.filter(slip => {
      const parent = findParentForExport(slip);
      return parent ? String(parent.id) === String(contract.id) : false;
    });

    const rawGoodQuantity = matchedExports.reduce((sum, slip) => sum + Math.max(0, Number(slip.goodContractQuantity) || 0), 0);
    const rawDefectiveQuantity = matchedExports.reduce((sum, slip) => sum + Math.max(0, Number(slip.defectiveContractQuantity) || 0), 0);
    const reExportedGoodQuantity = matchedExports.reduce((sum, slip) => {
      const isRepairReExport =
        String(slip.sourceReceiptId || '').trim().toLowerCase().startsWith('repair-') ||
        (Array.isArray(slip.sourceAllocations) && slip.sourceAllocations.some((allocation: any) =>
          String(allocation?.sourceReceiptId || '').trim().toLowerCase().startsWith('repair-')
        ));
      return sum + (isRepairReExport ? Math.max(0, Number(slip.goodContractQuantity) || 0) : 0);
    }, 0);
    const repairedQuantity = matchedExports.reduce((sum, slip) =>
      sum + (repairedGoodQuantityByExport.get(String(slip.id)) || 0), 0);
    const reclassifiedQuantity = Math.min(
      reExportedGoodQuantity,
      repairedQuantity,
      rawDefectiveQuantity
    );
    const goodQuantity = reclassifiedQuantity > 0
      ? rawGoodQuantity
      : (rawDefectiveQuantity > 0
        ? rawGoodQuantity
        : Math.max(0, rawGoodQuantity - reExportedGoodQuantity));
    const defectiveQuantity = Math.max(0, rawDefectiveQuantity - reclassifiedQuantity);
    const totalExportQuantity = goodQuantity + defectiveQuantity;
    const unitPrice = Number(contract.unitPrice) || 0;
    const contractQuantity = Number(contract.quantity) || 0;
    const contractTotalAmount = Number(contract.totalAmount) || (contractQuantity * unitPrice);
    const realizedRevenue = goodQuantity * unitPrice;
    const receivedFrames = getParentReceivedQuantity(contract);
    const fulfillmentPercent = contractQuantity > 0 ? Math.min(100, Math.round((goodQuantity / contractQuantity) * 100)) : 0;

    return {
      contract,
      contractQuantity,
      unitPrice,
      contractTotalAmount,
      goodQuantity,
      defectiveQuantity,
      totalExportQuantity,
      realizedRevenue,
      receivedFrames,
      fulfillmentPercent,
      exportCount: matchedExports.length
    };
  }), [parentContracts, currentGradedKnittingExportSlips, getParentReceivedQuantity, findParentForExport, repairedGoodQuantityByExport]);

  const unsettledRevenueContracts = useMemo(
    () => realizedRevenueContracts.filter(({ contract }) => !isParentContractSettled(contract)),
    [realizedRevenueContracts]
  );
  const revenueMonthOptions = useMemo(() => Array.from(new Set(
    unsettledRevenueContracts
      .map(({ contract }) => normalizeFilterDate(contract.dueDate).slice(0, 7))
      .filter(Boolean)
  )).sort((first, second) => second.localeCompare(first)), [unsettledRevenueContracts]);
  const filteredUnsettledRevenueContracts = useMemo(() => {
    const search = normalizeProductNameSearch(revenueProductSearch);
    return unsettledRevenueContracts.filter(({ contract }) => {
      const matchesSearch = !search || [
        contract.productCode,
        contract.productName,
        contract.contractNo,
        contract.companyName,
        contract.company,
        contract.partner
      ].some(value => normalizeProductNameSearch(value).includes(search));
      return matchesSearch && matchesMonthFilter(contract.dueDate, revenueMonth);
    });
  }, [unsettledRevenueContracts, revenueProductSearch, revenueMonth]);
  const filteredRevenueTotals = useMemo(() => {
    const totalsByUnit = new Map<string, { unit: string; good: number; defective: number; total: number }>();
    const productCodes = new Set<string>();
    filteredUnsettledRevenueContracts.forEach(item => {
      const unit = item.contract.unit || 'sản phẩm';
      const key = unit.trim().toLocaleLowerCase('vi');
      const totals = totalsByUnit.get(key) || { unit, good: 0, defective: 0, total: 0 };
      totals.good += item.goodQuantity;
      totals.defective += item.defectiveQuantity;
      totals.total += item.totalExportQuantity;
      totalsByUnit.set(key, totals);
      const productCode = normalizeFilterText(item.contract.productCode);
      if (productCode) productCodes.add(productCode);
    });
    const contractValue = filteredUnsettledRevenueContracts.reduce((sum, item) => sum + item.contractTotalAmount, 0);

    return {
      productCodeCount: productCodes.size,
      contractCount: filteredUnsettledRevenueContracts.length,
      contractValue,
      realizedRevenue: filteredUnsettledRevenueContracts.reduce((sum, item) => sum + item.realizedRevenue, 0),
      estimatedKnittingCost80: Math.round(contractValue * 0.8),
      receivedDeposits: filteredUnsettledRevenueContracts.reduce(
        (sum, item) => sum + getContractReceivedDeposit(item.contract),
        0
      ),
      totalExportByUnit: Array.from(totalsByUnit.values())
    };
  }, [filteredUnsettledRevenueContracts]);
  const revenuePageSize = 5;
  const revenuePageCount = Math.max(1, Math.ceil(filteredUnsettledRevenueContracts.length / revenuePageSize));
  const currentRevenuePage = Math.min(revenueCurrentPage, revenuePageCount);
  const revenuePageStart = filteredUnsettledRevenueContracts.length > 0
    ? (currentRevenuePage - 1) * revenuePageSize + 1
    : 0;
  const revenuePageEnd = Math.min(currentRevenuePage * revenuePageSize, filteredUnsettledRevenueContracts.length);
  const visibleRevenueContracts = filteredUnsettledRevenueContracts.slice(
    (currentRevenuePage - 1) * revenuePageSize,
    currentRevenuePage * revenuePageSize
  );

  useEffect(() => {
    setRevenueCurrentPage(page => Math.min(page, revenuePageCount));
  }, [revenuePageCount]);

  const revenueExportRows = useMemo(() => {
    const detailRows = filteredUnsettledRevenueContracts.map(({
      contract,
      contractQuantity,
      unitPrice,
      contractTotalAmount,
      goodQuantity,
      defectiveQuantity,
      totalExportQuantity,
      realizedRevenue,
      receivedFrames,
      fulfillmentPercent,
      exportCount
    }) => {
      const unit = contract.unit || 'sản phẩm';
      return [
        contract.contractNo || '—',
        `${contract.productCode || '—'}\n${contract.productName || '—'}`,
        `${formatNumber(receivedFrames)} / ${formatNumber(contractQuantity)} = ${contractQuantity > 0 ? `${Math.min(100, Math.round(receivedFrames / contractQuantity * 100))}%` : '—'} ${unit}`,
        `${formatNumber(contractQuantity)} ${unit}\n${formatCurrency(contractTotalAmount)}`,
        getContractReceivedDeposit(contract) > 0 ? formatCurrency(getContractReceivedDeposit(contract)) : '—',
        formatCurrency(unitPrice),
        `${formatNumber(goodQuantity)} đạt / ${formatNumber(defectiveQuantity)} loại = ${formatNumber(totalExportQuantity)} ${unit}${exportCount > 0 ? `\n${exportCount} đợt xuất` : ''}`,
        formatCurrency(realizedRevenue),
        `${formatNumber(goodQuantity)} / ${formatNumber(contractQuantity)} = ${fulfillmentPercent}%`
      ];
    });
    const totalExportText = filteredRevenueTotals.totalExportByUnit
      .map(({ unit, good, defective, total }) =>
        `${formatNumber(good)} đạt / ${formatNumber(defective)} loại = ${formatNumber(total)} ${unit}`
      )
      .join('\n');

    return [
      ...detailRows,
      [
        'Tổng theo bộ lọc:',
        '',
        '',
        formatCurrency(filteredRevenueTotals.contractValue),
        filteredRevenueTotals.receivedDeposits > 0 ? formatCurrency(filteredRevenueTotals.receivedDeposits) : '—',
        '—',
        totalExportText,
        formatCurrency(filteredRevenueTotals.realizedRevenue),
        '—'
      ]
    ];
  }, [filteredRevenueTotals, filteredUnsettledRevenueContracts]);

  const settledParentContracts = useMemo(
    () => parentContracts.filter(isParentContractSettled),
    [parentContracts]
  );
  const totalSettlementAmount = useMemo(
    () => settledParentContracts.reduce((sum, contract) => sum + getContractSettlementAmount(contract), 0),
    [settledParentContracts]
  );
  const totalReceivedDeposit = useMemo(
    () => parentContracts.reduce((sum, contract) => sum + getContractReceivedDeposit(contract), 0),
    [parentContracts]
  );
  const totalCashSources = totalSettlementAmount + totalReceivedDeposit + totalInvestmentCapital;
  const actualNetRevenue = totalCashSources - totalContractCosts;
  const monthlyFinancialSummary = useMemo(() => {
    const getMonthKey = (value: unknown) => {
      const date = normalizeFilterDate(value);
      if (date) return date.slice(0, 7);
      const legacyMonth = /^(\d{1,2})\/(\d{4})$/.exec(String(value ?? '').trim());
      if (!legacyMonth) return '';
      const month = Number(legacyMonth[1]);
      return month >= 1 && month <= 12
        ? `${legacyMonth[2]}-${String(month).padStart(2, '0')}`
        : '';
    };
    const calculateProfitLossPeriod = (isInPeriod: (value: unknown) => boolean) => {
      const monthlySettlementRevenue = contracts.reduce((sum, contract) => {
        if (contract.contractType === 'SUB') return sum;
        const settlementDate = getContractSettlementDate(contract);
        if (!settlementDate || !isInPeriod(settlementDate)) return sum;
        return sum + getContractSettlementAmount(contract);
      }, 0);
      const monthlyDepositAmount = contracts.reduce((sum, contract) => {
        if (contract.contractType === 'SUB') return sum;
        const depositLogs = Array.isArray(contract.depositLogs) ? contract.depositLogs : [];
        const loggedDepositTotal = depositLogs.reduce((logTotal, log) =>
          logTotal + (Number(log.amount) || 0), 0);
        const initialDeposit = contract.initialRequiredDeposit !== undefined
          ? Number(contract.initialRequiredDeposit) || 0
          : Math.max(0, (Number(contract.requiredDeposit) || 0) - loggedDepositTotal);
        const initialDepositDate = contract.depositDate || contract.depositReceivedAt;
        const receivedInitialDeposit = initialDepositDate && isInPeriod(initialDepositDate)
          ? initialDeposit
          : 0;
        const receivedLaterDeposits = depositLogs
          .filter(log => isInPeriod(log.depositDate))
          .reduce((logTotal, log) => logTotal + (Number(log.amount) || 0), 0);
        return sum + receivedInitialDeposit + receivedLaterDeposits;
      }, 0);
      const monthlyReceivedRevenue = monthlySettlementRevenue + monthlyDepositAmount;

      const monthlyWeavingCost = contracts.reduce((sum, contract) =>
        sum + (Array.isArray(contract.receivedGoodsLogs) ? contract.receivedGoodsLogs : [])
          .filter(log => isInPeriod(log.receivedDate))
          .reduce((logTotal, log) => logTotal +
            (Number(log.paidAmount) || 0) +
            (Number(log.deductedDeposit) || 0), 0), 0);
      const monthlyMaterialCost = contracts.reduce((sum, contract) =>
        sum + (Array.isArray(contract.receivedGoodsLogs) ? contract.receivedGoodsLogs : [])
          .filter(log => isInPeriod(log.receivedDate))
          .reduce((logTotal, log) => logTotal + (Number(log.deductedMaterialAmount) || 0), 0), 0);
      const monthlyRepairCost = slips
        .filter(slip =>
          String(slip.type || '').toUpperCase() === 'XUAT_SUA_KHOAN' &&
          isInPeriod(slip.date)
        )
        .reduce((sum, slip) => {
          const repairLines = Array.isArray(slip.repairLines) ? slip.repairLines : [];
          return sum + (repairLines.length > 0
            ? repairLines.reduce((lineTotal, line) => lineTotal + (Number(line.amount) || 0), 0)
            : Number(slip.repairTotal) || 0);
        }, 0);
      const monthlyOtherOperatingCost = expenses
        .filter(expense => isInPeriod(expense.date))
        .reduce((sum, expense) => {
          const items = Array.isArray(expense.items) ? expense.items : [];
          if (items.length === 0) return sum + (Number(expense.amount) || 0);
          const subtotal = items.reduce((itemTotal, item) => itemTotal + (Number(item.amount) || 0), 0);
          const vatAmount = Number(expense.vatAmount) || 0;
          return sum + items.reduce((itemTotal, item) => {
            const amount = Number(item.amount) || 0;
            return itemTotal + amount + (subtotal > 0 ? vatAmount * amount / subtotal : 0);
          }, 0);
        }, 0);
      const monthlyOperatingCost = monthlyRepairCost + monthlyOtherOperatingCost;
      const monthlyTotalCost = monthlyWeavingCost + monthlyMaterialCost + monthlyOperatingCost;
      return {
        monthlySettlementAmount: monthlySettlementRevenue,
        monthlyReceivedRevenue,
        monthlyDepositAmount,
        monthlyWeavingCost,
        monthlyMaterialCost,
        monthlyOperatingCost,
        monthlyTotalCost,
        profitLoss: monthlyReceivedRevenue - monthlyTotalCost
      };
    };
    const getMonthOrdinal = (month: string) => {
      const [year, monthNumber] = month.split('-').map(Number);
      return year * 12 + monthNumber - 1;
    };
    const getMonthFromOrdinal = (ordinal: number) =>
      `${Math.floor(ordinal / 12)}-${String(ordinal % 12 + 1).padStart(2, '0')}`;
    const selectedMonth = monthlyReportMonth || currentMonth;
    const selectedMonthOrdinal = getMonthOrdinal(selectedMonth);
    const datedValues = [
      ...contracts.flatMap(contract => [
        getContractSettlementDate(contract),
        contract.depositDate || contract.depositReceivedAt,
        ...(Array.isArray(contract.depositLogs)
          ? contract.depositLogs.map(log => log.depositDate)
          : []),
        ...(Array.isArray(contract.receivedGoodsLogs)
          ? contract.receivedGoodsLogs.map(log => log.receivedDate)
          : [])
      ]),
      ...slips
        .filter(slip => String(slip.type || '').toUpperCase() === 'XUAT_SUA_KHOAN')
        .map(slip => slip.date),
      ...expenses.map(expense => expense.date)
    ];
    const historicalMonthOrdinals = datedValues
      .map(getMonthKey)
      .filter(Boolean)
      .map(getMonthOrdinal);
    const firstMonthOrdinal = historicalMonthOrdinals.reduce(
      (first, monthOrdinal) => Math.min(first, monthOrdinal),
      selectedMonthOrdinal
    );
    const monthlyProfitLossRows = [];
    let openingBalance = 0;
    for (let monthOrdinal = firstMonthOrdinal; monthOrdinal <= selectedMonthOrdinal + 1; monthOrdinal += 1) {
      const month = getMonthFromOrdinal(monthOrdinal);
      const period = calculateProfitLossPeriod(value => getMonthKey(value) === month);
      const endingBalance = openingBalance + period.profitLoss;
      const note = endingBalance < 0
        ? 'Lỗ lũy kế — cần rà soát.'
        : endingBalance > 0
          ? 'Lời lũy kế — chuyển sang tháng sau.'
          : 'Hòa vốn lũy kế.';
      monthlyProfitLossRows.push({
        month,
        ...period,
        openingBalance,
        endingBalance,
        note
      });
      openingBalance = endingBalance;
    }
    const selectedMonthRow = monthlyReportMonth
      ? monthlyProfitLossRows.find(row => row.month === monthlyReportMonth)
      : undefined;
    const monthlyProfitLoss = selectedMonthRow ||
      calculateProfitLossPeriod(value => matchesMonthFilter(value, monthlyReportMonth));
    const monthlyInvestment = investmentEntries
      .filter(entry => matchesMonthFilter(entry.date, monthlyReportMonth))
      .reduce((sum, entry) => sum + (Number(entry.amount) || 0), 0);

    return {
      monthlySettlementAmount: monthlyProfitLoss.monthlySettlementAmount,
      monthlyDepositAmount: monthlyProfitLoss.monthlyDepositAmount,
      monthlyReceivedRevenue: monthlyProfitLoss.monthlyReceivedRevenue,
      monthlyWeavingCost: monthlyProfitLoss.monthlyWeavingCost,
      monthlyMaterialCost: monthlyProfitLoss.monthlyMaterialCost,
      monthlyOperatingCost: monthlyProfitLoss.monthlyOperatingCost,
      monthlyInvestment,
      monthlyTotalCost: monthlyProfitLoss.monthlyTotalCost,
      cashDifference: monthlyProfitLoss.monthlyReceivedRevenue + monthlyInvestment - monthlyProfitLoss.monthlyTotalCost,
      openingBalance: selectedMonthRow?.openingBalance ?? 0,
      endingBalance: selectedMonthRow?.endingBalance ?? monthlyProfitLoss.profitLoss,
      monthlyProfitLossRows
    };
  }, [
    contracts,
    currentMonth,
    expenses,
    investmentEntries,
    monthlyReportMonth,
    slips
  ]);
  const monthlyPeriodLabel = monthlyReportMonth
    ? `${monthlyReportMonth.slice(5, 7)}/${monthlyReportMonth.slice(0, 4)}`
    : 'Tất cả kỳ';

  const parentMaterialSummary = useMemo(() => {
    const incomingByKey = new Map(materialIncomingBySource.map(row => [row.key, row]));
    const totals = new Map<string, {
      name: string;
      unit: string;
      quantity: number;
      companyIncoming: number;
      outsideIncoming: number;
    }>();
    parentContracts.forEach(contract => {
      (Array.isArray(contract.accompanyingMaterials) ? contract.accompanyingMaterials : []).forEach(material => {
        const quantity = Number(material.quantity) || 0;
        if (quantity <= 0) return;
        const name = material.materialName || material.materialCode || 'Nguyên vật liệu';
        const unit = getMaterialUnit({
          materialId: material.materialId,
          materialCode: material.materialCode,
          materialName: material.materialName,
          unit: material.unit
        }, materials) || 'cái';
        const materialKey = getMaterialKey({
          materialId: material.materialId,
          materialCode: material.materialCode,
          materialName: material.materialName,
          unit
        }, materials);
        const key = `${materialKey}|unit:${unit.toLocaleLowerCase('vi')}`;
        const incoming = incomingByKey.get(key);
        const totalExisting = totals.get(key);
        totals.set(key, {
          name,
          unit,
          quantity: (totalExisting?.quantity || 0) + quantity,
          companyIncoming: incoming?.companyIncoming || 0,
          outsideIncoming: incoming?.outsideIncoming || 0
        });
      });
    });

    return {
      totals: Array.from(totals.values())
        .filter(material => material.quantity > 0)
        .map(material => ({
          ...material,
          imported: material.companyIncoming + material.outsideIncoming,
          difference: material.companyIncoming + material.outsideIncoming - material.quantity
        }))
        .sort((first, second) => second.quantity - first.quantity || first.name.localeCompare(second.name, 'vi'))
    };
  }, [parentContracts, materials, materialIncomingBySource]);
  const topMaterials = parentMaterialSummary.totals;
  const contractDebts = displaySubContracts
    .map(contract => ({
      contract,
      summary: getContractFinancialSummary(contract)
    }))
    .filter(item => item.summary.outstanding > 0 && item.summary.debtDueDate)
    .map(item => ({
      ...item,
      dueStatus: getDebtDueStatus(item.summary.debtDueDate, item.summary.outstanding)
    }))
    .sort((first, second) =>
      String(first.summary.debtDueDate).localeCompare(String(second.summary.debtDueDate))
    );
  const overdueDebts = contractDebts.filter(item => item.dueStatus === 'overdue');
  const dueTodayDebts = contractDebts.filter(item => item.dueStatus === 'due-today');
  const upcomingDebts = contractDebts.filter(item => item.dueStatus === 'upcoming');

  const parentProgressPercent = totalParentQty > 0
    ? Math.min(100, Math.round((matchedReceivedFrames / totalParentQty) * 100))
    : 0;
  const subProgressPercent = totalSubQty > 0
    ? Math.min(100, Math.round((totalSubReceived / totalSubQty) * 100))
    : 0;
  const renderSummaryCard = (
    destination: DashboardDestination,
    actionLabel: string,
    ariaLabel: string,
    backgroundColor: string,
    borderColor: string,
    content: ReactNode
  ) => canNavigate(destination) ? (
    <button
      type="button"
      className="erp-dashboard-action-card"
      aria-label={ariaLabel}
      onClick={() => onNavigate(destination)}
      style={{ ...cardStyle, width: '100%', backgroundColor, borderColor }}
    >
      {content}
      <span className="erp-dashboard-card-action">{actionLabel}<span aria-hidden="true">→</span></span>
    </button>
  ) : (
    <article style={{ ...cardStyle, backgroundColor, borderColor }}>{content}</article>
  );
  const exportProductReconciliation = async () => {
    if (!selectedProductCode) return;
    setIsExportingReconciliation(true);
    try {
      const entriesByStage = (stage: ReconciliationStage) =>
        reconciliation.entries.filter(entry => entry.stage === stage);
      const rows = RECONCILIATION_STAGES.flatMap(stage => {
        const stageEntries = entriesByStage(stage);
        if (stageEntries.length === 0) {
          return [[stage, '—', selectedProductCode, selectedProduct?.name || '—', '—', '—', '—', '—', 'Chưa có dữ liệu', '']];
        }
        return stageEntries.map(entry => [
          entry.stage,
          entry.date ? formatScheduleDate(entry.date) : '—',
          selectedProductCode,
          selectedProduct?.name || '—',
          entry.slipNo,
          entry.contractNo,
          entry.partner,
          entry.quantity,
          entry.details,
          entry.attachments.map(attachment => attachment.name).join('; ')
        ]);
      });
      rows.push(...reconciliation.attachments.map(attachment => [
        'Tệp đính kèm',
        '—',
        selectedProductCode,
        selectedProduct?.name || '—',
        attachment.source,
        '—',
        '—',
        '—',
        attachment.name,
        attachment.url
      ]));
      await exportRowsToExcel({
        fileNamePrefix: 'Doi_chung_ma_hang',
        sheetName: 'Doi chung',
        filters: {
          'Ma_hang': selectedProductCode,
          'Ten_hang': selectedProduct?.name || ''
        },
        headers: [
          'Giai đoạn',
          'Ngày',
          'Mã hàng',
          'Tên hàng',
          'Mã phiếu / Tệp',
          'Số hợp đồng',
          'Đối tác / Tổ đan',
          'Số lượng',
          'Chi tiết',
          'Tệp liên quan / Đường dẫn'
        ],
        rows
      });
    } finally {
      setIsExportingReconciliation(false);
    }
  };
  const exportProductPriceHistory = async () => {
    if (!selectedProductCode || productPriceHistory.length === 0) return;
    setIsExportingPriceHistory(true);
    try {
      await exportRowsToExcel({
        fileNamePrefix: 'Lich_su_gia_ma_hang',
        sheetName: 'Lich su gia',
        filters: {
          'Ma_hang': selectedProductCode,
          'Ten_hang': selectedProduct?.name || ''
        },
        headers: [
          'Hợp đồng Công ty',
          'Hạn giao Công ty',
          'Giá công ty',
          'Tổ đan',
          'Hợp đồng giao tổ đan',
          'Hạn giao tổ đan',
          'Giá giao cho tổ đan'
        ],
        rows: productPriceHistory.map(entry => [
          entry.companyContractNo,
          entry.companyDueDate ? formatScheduleDate(entry.companyDueDate) : '—',
          formatUnitPrice(entry.companyPrice, entry.companyUnit),
          entry.craftGroupLeader || '—',
          entry.craftContractNo || '—',
          entry.craftDueDate ? formatScheduleDate(entry.craftDueDate) : '—',
          formatUnitPrice(entry.craftPrice, entry.craftUnit)
        ])
      });
    } finally {
      setIsExportingPriceHistory(false);
    }
  };

  return (
    <section aria-label="Tổng quan hoạt động xưởng" style={{ display: 'grid', gap: '18px' }}>
      <header style={{ padding: '4px 2px' }}>
        <h2 style={{ margin: '0 0 6px', color: '#0f172a', fontSize: '22px', fontWeight: 800 }}>
          📊 Dashboard
        </h2>
        <p style={{ margin: 0, color: '#64748b', fontSize: '13px' }}>
          Số liệu tổng hợp trực tiếp từ hợp đồng và phiếu kho đang lưu trong hệ thống.
        </p>
      </header>

      <section
        aria-label="Tra cứu đối chứng theo mã hàng"
        style={{ ...cardStyle, backgroundColor: '#f8fafc', borderColor: '#cbd5e1' }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '12px' }}>
          <div>
            <h3 style={{ margin: '0 0 5px', color: '#0f172a', fontSize: '17px', fontWeight: 800 }}>
              Tra cứu đối chứng hàng hóa
            </h3>
            <p style={{ margin: 0, color: '#475569', fontSize: '13px' }}>
              Tìm theo tên hoặc mã hàng để xem lịch sử khung, hàng đan và chứng từ liên quan.
            </p>
          </div>
          {selectedProductCode && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
              <button
                type="button"
                className="erp-reconciliation-export"
                onClick={() => void exportProductReconciliation()}
                disabled={isExportingReconciliation}
                style={{
                  minHeight: '38px',
                  padding: '8px 14px',
                  border: '1px solid #1d4ed8',
                  borderRadius: '6px',
                  color: '#fff',
                  fontSize: '13px',
                  fontWeight: 700,
                  cursor: isExportingReconciliation ? 'wait' : 'pointer'
                }}
              >
                {isExportingReconciliation ? 'Đang xuất…' : 'Xuất Excel đối chứng'}
              </button>
              {showProductPriceHistory && productPriceHistory.length > 0 && (
                <button
                  type="button"
                  className="erp-reconciliation-export"
                  onClick={() => void exportProductPriceHistory()}
                  disabled={isExportingPriceHistory}
                  style={{
                    minHeight: '38px',
                    padding: '8px 14px',
                    border: '1px solid #1d4ed8',
                    borderRadius: '6px',
                    color: '#fff',
                    fontSize: '13px',
                    fontWeight: 700,
                    cursor: isExportingPriceHistory ? 'wait' : 'pointer'
                  }}
                >
                  {isExportingPriceHistory ? 'Đang xuất…' : 'Xuất Excel lịch sử giá'}
                </button>
              )}
            </div>
          )}
        </div>

        <div style={{ marginTop: '14px', maxWidth: '680px' }}>
          <label htmlFor="dashboard-product-search" style={{ display: 'block', marginBottom: '6px', color: '#334155', fontSize: '13px', fontWeight: 700 }}>
            Tên hàng hoặc mã hàng
          </label>
          <div style={{ display: 'flex', gap: '8px' }}>
            <input
              id="dashboard-product-search"
              type="search"
              className="erp-reconciliation-input"
              role="combobox"
              aria-autocomplete="list"
              aria-expanded={matchingProductSuggestions.length > 0}
              aria-controls="dashboard-product-suggestions"
              aria-activedescendant={matchingProductSuggestions[activeProductSuggestion]
                ? `dashboard-product-option-${activeProductSuggestion}`
                : undefined}
              autoComplete="off"
              placeholder="Ví dụ: bộ 3 hoặc nhập mã hàng"
              value={productSearchTerm}
              onChange={event => {
                setProductSearchTerm(event.target.value);
                setSelectedProductCode('');
                setActiveProductSuggestion(0);
              }}
              onKeyDown={event => {
                if (event.key === 'ArrowDown' && matchingProductSuggestions.length > 0) {
                  event.preventDefault();
                  setActiveProductSuggestion(index => (index + 1) % matchingProductSuggestions.length);
                } else if (event.key === 'ArrowUp' && matchingProductSuggestions.length > 0) {
                  event.preventDefault();
                  setActiveProductSuggestion(index =>
                    (index - 1 + matchingProductSuggestions.length) % matchingProductSuggestions.length
                  );
                } else if (event.key === 'Enter' && matchingProductSuggestions[activeProductSuggestion]) {
                  event.preventDefault();
                  const option = matchingProductSuggestions[activeProductSuggestion];
                  setSelectedProductCode(option.code);
                  setProductSearchTerm(`${option.name} · ${option.code}`);
                } else if (event.key === 'Escape') {
                  setProductSearchTerm('');
                  setSelectedProductCode('');
                }
              }}
              style={{
                width: '100%',
                minWidth: 0,
                minHeight: '42px',
                padding: '9px 12px',
                border: '1px solid #94a3b8',
                borderRadius: '6px',
                backgroundColor: '#fff',
                color: '#0f172a',
                fontSize: '14px',
                boxSizing: 'border-box'
              }}
            />
            {(productSearchTerm || selectedProductCode) && (
              <button
                type="button"
                className="erp-reconciliation-clear"
                onClick={() => {
                  setProductSearchTerm('');
                  setSelectedProductCode('');
                  setActiveProductSuggestion(0);
                }}
                aria-label="Xóa tìm kiếm mã hàng"
                style={{
                  flexShrink: 0,
                  padding: '8px 12px',
                  border: '1px solid #cbd5e1',
                  borderRadius: '6px',
                  color: '#334155',
                  fontWeight: 700,
                  cursor: 'pointer'
                }}
              >
                Xóa
              </button>
            )}
          </div>
          {matchingProductSuggestions.length > 0 && (
            <ul
              id="dashboard-product-suggestions"
              role="listbox"
              aria-label="Hàng hóa phù hợp"
              style={{
                display: 'grid',
                gap: '4px',
                margin: '6px 0 0',
                padding: '5px',
                listStyle: 'none',
                border: '1px solid #cbd5e1',
                borderRadius: '6px',
                backgroundColor: '#fff'
              }}
            >
              {matchingProductSuggestions.map((option, index) => (
                <li key={normalizeProductCode(option.code)} role="presentation">
                  <button
                    id={`dashboard-product-option-${index}`}
                    type="button"
                    className="erp-reconciliation-option"
                    role="option"
                    aria-selected={index === activeProductSuggestion}
                    onMouseEnter={() => setActiveProductSuggestion(index)}
                    onClick={() => {
                      setSelectedProductCode(option.code);
                      setProductSearchTerm(`${option.name} · ${option.code}`);
                    }}
                    style={{
                      display: 'flex',
                      width: '100%',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: '12px',
                      padding: '9px 10px',
                      border: 0,
                      borderRadius: '4px',
                      color: '#0f172a',
                      textAlign: 'left',
                      cursor: 'pointer'
                    }}
                  >
                    <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>{option.name}</span>
                    <strong style={{ flexShrink: 0, color: '#1d4ed8', fontSize: '12px' }}>
                      Mã hàng: {option.code}
                    </strong>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {productSearchTerm.trim() && !selectedProductCode && matchingProductSuggestions.length === 0 && (
            <p role="status" style={{ margin: '7px 0 0', color: '#64748b', fontSize: '13px' }}>
              {closestProductSuggestion ? (
                <>
                  Chưa tìm thấy tên khớp chính xác. Gợi ý:{' '}
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedProductCode(closestProductSuggestion.code || '');
                      setProductSearchTerm(`${closestProductSuggestion.name} · ${closestProductSuggestion.code || ''}`);
                    }}
                    style={{ padding: 0, border: 0, background: 'none', color: '#1d4ed8', fontWeight: 700, textDecoration: 'underline', cursor: 'pointer' }}
                  >
                    {closestProductSuggestion.name}
                    {closestProductSuggestion.code ? ` · Mã hàng: ${closestProductSuggestion.code}` : ''}
                  </button>
                </>
              ) : 'Không tìm thấy hàng hóa khớp tên hoặc mã hàng.'}
            </p>
          )}
          <label
            htmlFor="dashboard-search-product-prices"
            style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', marginTop: '10px', color: '#334155', fontSize: '13px', fontWeight: 700, cursor: 'pointer' }}
          >
            <input
              id="dashboard-search-product-prices"
              type="checkbox"
              checked={showProductPriceHistory}
              onChange={event => setShowProductPriceHistory(event.target.checked)}
              style={{ width: '16px', height: '16px', accentColor: '#1d4ed8', cursor: 'pointer' }}
            />
            Tìm kiếm giá của mã hàng
          </label>
        </div>

        {selectedProductCode && (
          <div style={{ marginTop: '18px', paddingTop: '16px', borderTop: '1px solid #cbd5e1' }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '10px 14px', marginBottom: '14px' }}>
              {catalogImageThumbnailUrl && (
                <button
                  type="button"
                  onClick={() => setIsProductImageLightboxOpen(true)}
                  aria-label={`Mở ảnh hàng hóa ${selectedCatalogProduct?.name || selectedProductCode}`}
                  title="Xem ảnh hàng hóa"
                  style={{ width: '54px', height: '54px', flex: '0 0 54px', padding: 0, overflow: 'hidden', border: '1px solid #cbd5e1', borderRadius: '7px', background: '#fff', cursor: 'zoom-in' }}
                >
                  <img
                    src={catalogImageThumbnailUrl}
                    alt={`Ảnh ${selectedCatalogProduct?.name || selectedProduct?.name || selectedProductCode}`}
                    loading="lazy"
                    style={{ width: '100%', height: '100%', objectFit: 'cover', transform: `rotate(${selectedCatalogProduct?.imageRotation || 0}deg)` }}
                  />
                </button>
              )}
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', gap: '8px 14px', minWidth: 0 }}>
                <h4 style={{ margin: 0, color: '#0f172a', fontSize: '15px' }}>
                  {selectedCatalogProduct?.name || selectedProduct?.name || 'Hàng hóa đã chọn'}
                </h4>
                <span style={{ color: '#1d4ed8', fontSize: '13px', fontWeight: 800 }}>
                  Mã hàng: {selectedProductCode}
                </span>
                <span style={{ color: '#64748b', fontSize: '12px' }}>
                  {reconciliation.entries.length} mốc dữ liệu · {reconciliation.attachments.length} tệp
                </span>
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))', gap: '12px' }}>
              {RECONCILIATION_STAGES.map(stage => {
                const stageEntries = reconciliation.entries.filter(entry => entry.stage === stage);
                return (
                  <section
                    key={stage}
                    aria-label={`Giai đoạn ${stage}`}
                    style={{ minWidth: 0, padding: '12px', border: '1px solid #dbe3ec', borderRadius: '7px', backgroundColor: '#fff' }}
                  >
                    <h5 style={{ margin: '0 0 8px', color: '#334155', fontSize: '13px', fontWeight: 800 }}>
                      {stage}
                    </h5>
                    {stageEntries.length === 0 ? (
                      <p style={{ margin: 0, color: '#64748b', fontSize: '12px' }}>Chưa có dữ liệu.</p>
                    ) : (
                      <div style={{ display: 'grid', gap: '8px' }}>
                        {stageEntries.map(entry => (
                          <article key={entry.id} style={{ paddingTop: '8px', borderTop: '1px solid #e2e8f0', color: '#334155', fontSize: '12px' }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '4px 10px' }}>
                              <strong>{entry.date ? formatScheduleDate(entry.date) : 'Chưa có ngày'}</strong>
                              <strong style={{ color: '#1d4ed8' }}>{entry.quantity}</strong>
                            </div>
                            <div style={{ marginTop: '3px', color: '#475569' }}>
                              Phiếu: {entry.slipNo} · Hợp đồng: {entry.contractNo}
                            </div>
                            <div style={{ marginTop: '2px', color: '#475569' }}>
                              Đối tác / Tổ đan: {entry.partner}
                            </div>
                            {entry.details !== '—' && (
                              <div style={{ marginTop: '3px', color: '#64748b', overflowWrap: 'anywhere' }}>
                                {entry.details}
                              </div>
                            )}
                          </article>
                        ))}
                      </div>
                    )}
                  </section>
                );
              })}
            </div>

            <section aria-label="Tệp và hình ảnh chứng từ" style={{ marginTop: '14px' }}>
              <h5 style={{ margin: '0 0 8px', color: '#334155', fontSize: '13px', fontWeight: 800 }}>
                Tệp / hình ảnh đính kèm
              </h5>
              {displayedAttachments.length === 0 ? (
                <p style={{ margin: 0, color: '#64748b', fontSize: '12px' }}>
                  Chưa có tệp hoặc hình ảnh được lưu cho mã hàng này.
                </p>
              ) : (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(190px, 1fr))', gap: '8px' }}>
                  {displayedAttachments.map((attachment, index) => {
                    const isCatalogImage = attachment.source === 'Từ Danh mục Hàng Hóa';
                    const content = (
                      <>
                        {attachment.isImage && (
                          <img
                            src={attachment.url}
                            alt=""
                            loading="lazy"
                            style={{ width: '48px', height: '48px', objectFit: 'cover', borderRadius: '4px', backgroundColor: '#f1f5f9', transform: isCatalogImage ? `rotate(${selectedCatalogProduct?.imageRotation || 0}deg)` : undefined }}
                          />
                        )}
                        <span style={{ minWidth: 0 }}>
                          <span style={{ display: 'block' }}>{attachment.name}</span>
                          <small style={{ display: 'block', marginTop: '3px', color: '#64748b', fontWeight: 400 }}>
                            {attachment.source}
                          </small>
                        </span>
                      </>
                    );
                    const itemStyle = {
                      display: 'grid',
                      gridTemplateColumns: attachment.isImage ? '48px minmax(0, 1fr)' : 'minmax(0, 1fr)',
                      alignItems: 'center',
                      gap: '9px',
                      minWidth: 0,
                      padding: '8px',
                      border: '1px solid #cbd5e1',
                      borderRadius: '6px',
                      backgroundColor: '#fff',
                      color: '#1d4ed8',
                      fontSize: '12px',
                      fontWeight: 700,
                      textDecoration: 'none',
                      textAlign: 'left' as const,
                      overflowWrap: 'anywhere' as const
                    };

                    return isCatalogImage ? (
                      <button
                        key={`${attachment.source}-${attachment.url}-${index}`}
                        type="button"
                        className="erp-reconciliation-attachment"
                        onClick={() => setIsProductImageLightboxOpen(true)}
                        aria-label={`Mở ảnh ${attachment.name} từ ${attachment.source}`}
                        style={{ ...itemStyle, width: '100%', cursor: 'zoom-in' }}
                      >
                        {content}
                      </button>
                    ) : (
                      <a
                        key={`${attachment.source}-${attachment.url}-${index}`}
                        className="erp-reconciliation-attachment"
                        href={attachment.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label={`Mở ${attachment.name} từ ${attachment.source}`}
                        style={itemStyle}
                      >
                        {content}
                      </a>
                    );
                  })}
                </div>
              )}
              {!catalogImageUrl && (
                <div role="status" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px', marginTop: '8px', color: '#64748b', fontSize: '12px' }}>
                  <span>Danh mục Hàng Hóa chưa có ảnh cho mã này.</span>
                  <button
                    type="button"
                    disabled={!canNavigate('categories')}
                    onClick={() => onOpenCatalogProduct(selectedProductCode)}
                    style={{ padding: '5px 9px', border: '1px solid #2563eb', borderRadius: '5px', background: canNavigate('categories') ? '#eff6ff' : '#f1f5f9', color: canNavigate('categories') ? '#1d4ed8' : '#94a3b8', fontSize: '12px', fontWeight: 700, cursor: canNavigate('categories') ? 'pointer' : 'not-allowed' }}
                  >
                    Mở Hàng Hóa · {selectedProductCode}
                  </button>
                </div>
              )}
            </section>

            {isProductImageLightboxOpen && catalogImageUrl && (
              <ProductImageLightbox
                key={selectedCatalogProduct?.id || selectedProductCode}
                imageUrl={catalogImageUrl}
                itemCode={selectedCatalogProduct?.code || selectedProductCode}
                itemName={selectedCatalogProduct?.name || selectedProduct?.name || 'Hàng hóa'}
                initialRotation={selectedCatalogProduct?.imageRotation || 0}
                onClose={() => setIsProductImageLightboxOpen(false)}
              />
            )}

            {showProductPriceHistory && (
              <section aria-label="Lịch sử giá mã hàng" style={{ marginTop: '16px' }}>
                <h5 style={{ margin: '0 0 8px', color: '#0f172a', fontSize: '14px', fontWeight: 800 }}>
                  Lịch Sử Giá
                </h5>
                {productPriceHistory.length === 0 ? (
                  <p role="status" style={{ margin: 0, color: '#64748b', fontSize: '12px' }}>
                    Chưa có hợp đồng lưu giá cho mã hàng này.
                  </p>
                ) : (
                  <div className="w-full overflow-x-auto erp-table-scroll" style={{ overflowX: 'auto', border: '1px solid #cbd5e1', borderRadius: '6px', backgroundColor: '#fff' }}>
                    <ExcelExportTable style={{ width: '100%', minWidth: '760px', borderCollapse: 'collapse', fontSize: '12px' }}>
                      <thead>
                        <tr>
                          {['Hợp đồng Công ty / hạn giao', 'Giá công ty', 'Tổ đan / hợp đồng / hạn giao', 'Giá giao cho tổ đan'].map(header => (
                            <th key={header} scope="col" style={{ padding: '9px 10px', borderBottom: '1px solid #cbd5e1', backgroundColor: '#f1f5f9', color: '#334155', textAlign: 'left', whiteSpace: 'nowrap' }}>
                              {header}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {productPriceHistory.map(entry => (
                          <tr key={entry.id} style={{ borderTop: '1px solid #e2e8f0' }}>
                            <td style={{ padding: '9px 10px', color: '#334155' }}>
                              <strong>{entry.companyContractNo}</strong>
                              <span style={{ display: 'block', marginTop: '3px', color: '#64748b' }}>
                                Hạn giao: {entry.companyDueDate ? formatScheduleDate(entry.companyDueDate) : '—'}
                              </span>
                            </td>
                            <td style={{ padding: '9px 10px', color: '#0f172a', fontWeight: 700, whiteSpace: 'nowrap' }}>
                              {formatUnitPrice(entry.companyPrice, entry.companyUnit)}
                            </td>
                            <td style={{ padding: '9px 10px', color: '#334155' }}>
                              {entry.craftGroupLeader && <strong>{entry.craftGroupLeader}</strong>}
                              <span style={{ display: 'block', marginTop: '3px' }}>
                                {entry.craftContractNo ? `Hợp đồng Tổ Đan: ${entry.craftContractNo}` : 'Chưa có hợp đồng giao tổ đan'}
                              </span>
                              <span style={{ display: 'block', marginTop: '3px', color: '#64748b' }}>
                                Hạn giao: {entry.craftDueDate ? formatScheduleDate(entry.craftDueDate) : '—'}
                              </span>
                            </td>
                            <td style={{ padding: '9px 10px', color: '#0f172a', fontWeight: 700, whiteSpace: 'nowrap' }}>
                              {formatUnitPrice(entry.craftPrice, entry.craftUnit)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </ExcelExportTable>
                  </div>
                )}
              </section>
            )}
          </div>
        )}
      </section>

      {lowStockMaterials.length > 0 && (
        <section
          aria-label="Cảnh báo tồn kho thấp"
          style={{ ...cardStyle, backgroundColor: '#fef2f2', borderColor: '#fca5a5' }}
        >
          <h3 style={{ margin: '0 0 12px', color: '#b91c1c', fontSize: '17px' }}>
            ⚠️ Cảnh Báo Tồn Kho Thấp
          </h3>
          <div style={{ display: 'grid', gap: '8px' }}>
            {lowStockMaterials.map(material => (
              <div
                key={material.key}
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
                  gap: '8px 16px',
                  alignItems: 'center',
                  padding: '10px 12px',
                  backgroundColor: '#fff',
                  border: '1px solid #fecaca',
                  borderRadius: '7px',
                  color: '#7f1d1d'
                }}
              >
                <strong>{material.name}</strong>
                <span>Tồn hiện tại: <strong>{formatNumber(material.closing)} {material.unit}</strong></span>
                <span>Hạn mức: <strong>{formatNumber(material.minimum)} {material.unit}</strong></span>
                <span>Cần mua bổ sung: <strong>{formatNumber(material.purchaseQuantity)} {material.unit}</strong></span>
              </div>
            ))}
          </div>
        </section>
      )}

      {ungradedExportWarnings.length > 0 && (
        <section
          aria-label="Cảnh báo phiếu xuất hàng đan chưa có kết quả kiểm định"
          style={{ ...cardStyle, backgroundColor: '#fef2f2', borderColor: '#fca5a5' }}
        >
          <h3 style={{ margin: '0 0 12px', color: '#b91c1c', fontSize: '17px' }}>
            ⚠️ Phiếu Xuất Hàng Đan Quá 3 Ngày Chưa Có Kết Quả Đạt/Loại
          </h3>
          <div className="w-full overflow-x-auto -webkit-overflow-scrolling-touch my-3 shadow-sm rounded-lg border border-gray-100 erp-table-scroll" style={{ overflowX: 'auto' }}>
            <ExcelExportTable style={{ borderCollapse: 'collapse' }} className="min-w-[800px] divide-y divide-gray-200 text-sm">
              <thead>
                <tr>
                  {['Mã phiếu', 'Ngày xuất', 'Mã hàng / Tên hàng', 'Cảnh báo'].map(header => (
                    <th className="whitespace-nowrap" key={header} style={{ padding: '9px 10px', backgroundColor: '#fee2e2', color: '#7f1d1d', textAlign: 'left' }}>{header}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {ungradedExportWarnings.map(({ slip, daysOverdue }) => (
                  <tr key={String(slip.id)} style={{ borderTop: '1px solid #fecaca' }}>
                    <td className="whitespace-nowrap" style={{ padding: '9px 10px', fontWeight: 800, color: '#991b1b' }}>{slip.slipNo || '—'}</td>
                    <td className="whitespace-nowrap" style={{ padding: '9px 10px', whiteSpace: 'nowrap' }}>{formatScheduleDate(slip.date)}</td>
                    <td className="whitespace-nowrap" style={{ padding: '9px 10px' }}><strong>{slip.productCode || '—'}</strong><br />{slip.productName || '—'}</td>
                    <td className="whitespace-nowrap" style={{ padding: '9px 10px', color: '#b91c1c', fontWeight: 800 }}>
                      ⚠️ Quá hạn chưa có kết quả Đạt/Loại: đã qua {formatNumber(daysOverdue)} ngày
                    </td>
                  </tr>
                ))}
              </tbody>
            </ExcelExportTable>
          </div>
        </section>
      )}

      <section aria-label="Tiến độ hợp đồng" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))', gap: '12px' }}>
        {renderSummaryCard(
          'contracts',
          'Mở Quản Lý HĐ Đan',
          'Mở Quản Lý HĐ Đan để xử lý hợp đồng công ty chưa nhận cọc',
          '#eff6ff',
          '#bfdbfe',
          <>
          <div style={{ color: '#1d4ed8', fontSize: '12px', fontWeight: 800, letterSpacing: '0.04em' }}>HĐ CTY CHƯA NHẬN CỌC</div>
          <div className="erp-dashboard-stat text-2xl sm:text-3xl" style={{ marginTop: '10px', color: '#1e3a8a', fontWeight: 800 }}>{formatNumber(parentContractCount)}</div>
          {totalParentQty > 0 && (
            <>
              <div style={{ marginTop: '4px', color: '#475569', fontSize: '13px' }}>Tổng số hợp đồng chưa nhận cọc · {formatNumber(totalParentQty)} sản phẩm</div>
              <div style={{ marginTop: '14px', color: '#334155', fontSize: '13px' }}>
                Đã nhận khung: <strong>{formatNumber(matchedReceivedFrames)}</strong> / {formatNumber(totalParentQty)}
              </div>
              <div style={{ height: '7px', marginTop: '8px', overflow: 'hidden', borderRadius: '999px', backgroundColor: '#dbeafe' }}>
                <div style={{ width: `${parentProgressPercent}%`, height: '100%', borderRadius: '999px', backgroundColor: '#2563eb' }} />
              </div>
              <small style={{ display: 'block', marginTop: '5px', color: '#64748b' }}>
                {parentProgressPercent}% tiến độ · {completeParentContracts} hợp đồng đã nhận đủ khung
              </small>
            </>
          )}
          </>
        )}

        {renderSummaryCard(
          'contracts',
          'Mở Quản Lý HĐ Đan',
          'Mở Quản Lý HĐ Đan để xử lý hợp đồng tổ đan chưa nhận cọc',
          '#faf5ff',
          '#e9d5ff',
          <>
          <div style={{ color: '#7e22ce', fontSize: '12px', fontWeight: 800, letterSpacing: '0.04em' }}>HĐ TỔ ĐAN CHƯA NHẬN CỌC</div>
          <div className="erp-dashboard-stat text-2xl sm:text-3xl" style={{ marginTop: '10px', color: '#581c87', fontWeight: 800 }}>{formatNumber(displaySubContracts.length)}</div>
          <div style={{ marginTop: '4px', color: '#475569', fontSize: '13px' }}>Tổng số hợp đồng chưa nhận cọc · {formatNumber(totalSubQty)} sản phẩm</div>
          <div style={{ marginTop: '14px', color: '#334155', fontSize: '13px' }}>
            Đã xuất/nhận khung: <strong>{formatNumber(totalSubReceived)}</strong> / {formatNumber(totalSubQty)}
          </div>
          <div style={{ height: '7px', marginTop: '8px', overflow: 'hidden', borderRadius: '999px', backgroundColor: '#f3e8ff' }}>
            <div style={{ width: `${subProgressPercent}%`, height: '100%', borderRadius: '999px', backgroundColor: '#9333ea' }} />
          </div>
          <small style={{ display: 'block', marginTop: '5px', color: '#64748b' }}>
            {subProgressPercent}% tiến độ · {completeSubContracts} hợp đồng đã nhận đủ
          </small>
          </>
        )}
      </section>

      <section aria-label="Tình hình kho" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '12px' }}>
        <article style={{ ...cardStyle, backgroundColor: '#f0f9ff', borderColor: '#bae6fd', display: 'flex', flexDirection: 'column' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '6px' }}>
            {canNavigate('inventory') ? (
              <button
                type="button"
                className="erp-dashboard-inline-action"
                onClick={() => onNavigate('inventory')}
                aria-label="Mở phân hệ Báo Cáo NXT Khung Sơn"
              >
                KHO KHUNG SƠN <span aria-hidden="true">Mở kho →</span>
              </button>
            ) : (
              <div style={{ color: '#0369a1', fontSize: '12px', fontWeight: 800, letterSpacing: '0.04em' }}>KHO KHUNG SƠN</div>
            )}
            {unallocatedFrames.length > 0 ? (
              <span style={{ fontSize: '11px', backgroundColor: '#e0f2fe', color: '#0369a1', padding: '2px 8px', borderRadius: '999px', fontWeight: 700 }}>
                {unallocatedFrames.length} mã còn khung
              </span>
            ) : (
              <span style={{ fontSize: '11px', backgroundColor: '#dcfce7', color: '#15803d', padding: '2px 8px', borderRadius: '999px', fontWeight: 700 }}>
                Đã phát đủ
              </span>
            )}
          </div>
          <div className="erp-dashboard-stat text-2xl sm:text-3xl" style={{ marginTop: '10px', color: '#075985', fontWeight: 800 }}>{formatNumber(totalReceivedFrames)}</div>
          <div style={{ marginTop: '2px', color: '#475569', fontSize: '13px' }}>Tổng số khung nhập kho theo phiếu KS</div>
          {parentContractCount > 0 && (
            <small style={{ display: 'block', marginTop: '6px', color: '#64748b' }}>
              Khung đối chiếu được với HĐ CTY chưa nhận cọc: {formatNumber(matchedReceivedFrames)}
            </small>
          )}

          {/* DANH SÁCH TỪNG MÃ KHUNG CHƯA PHÁT CHO TỔ ĐAN */}
          <div style={{ marginTop: '14px', paddingTop: '12px', borderTop: '1px solid #bae6fd', flex: 1 }}>
            <div style={{ fontSize: '12px', fontWeight: 800, color: '#0369a1', marginBottom: '8px' }}>
              📦 Khung còn lại chưa phát cho tổ đan theo mã:
            </div>
            {unallocatedFrames.length > 0 ? (
              <div style={{ display: 'grid', gap: '8px', maxHeight: '360px', overflowY: 'auto', paddingRight: '2px' }}>
                {unallocatedFrames.map(item => (
                  <div
                    key={item.productCode}
                    style={{
                      padding: '10px 12px',
                      backgroundColor: '#fff',
                      border: '1px solid #bae6fd',
                      borderRadius: '8px',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '5px'
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '8px' }}>
                      <div style={{ minWidth: 0 }}>
                        <span style={{ fontWeight: 800, color: '#0369a1', fontSize: '13px', wordBreak: 'break-word' }}>
                          {item.productCode}
                        </span>
                        {item.productName && (
                          <div style={{ color: '#64748b', fontSize: '11px', marginTop: '1px', wordBreak: 'break-word' }}>
                            {item.productName}
                          </div>
                        )}
                      </div>
                      <div style={{ textAlign: 'right', flexShrink: 0 }}>
                        <span style={{ fontSize: '11px', color: '#64748b' }}>Còn lại: </span>
                        <strong style={{ fontSize: '14px', color: '#b45309' }}>{formatNumber(item.conLaiChuaPhat)}</strong>
                      </div>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '11px', color: '#475569', paddingTop: '4px', borderTop: '1px dashed #e2e8f0', flexWrap: 'wrap', gap: '4px' }}>
                      <span>Đã phát: <strong style={{ color: '#166534' }}>{formatNumber(item.daPhatToDan)}</strong></span>
                      <span>Tổng nhận HĐ Cty: <strong style={{ color: '#1e40af' }}>{formatNumber(item.daNhanCty)}</strong></span>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div style={{ padding: '12px 14px', backgroundColor: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: '8px', color: '#166534', fontSize: '13px', fontWeight: 600, textAlign: 'center' }}>
                ✅ Đã phát hết khung nhận từ HĐ Công ty cho các tổ đan.
              </div>
            )}
          </div>
        </article>

        <article style={{ ...cardStyle, backgroundColor: '#f0fdf4', borderColor: '#bbf7d0' }}>
          {canNavigate('materialStockReport') ? (
            <button
              type="button"
              className="erp-dashboard-inline-action"
              onClick={() => onNavigate('materialStockReport')}
              aria-label="Mở Báo Cáo NXT Nguyên Phụ Liệu"
            >
              TỔNG NGUYÊN PHỤ LIỆU HĐ CTY <span aria-hidden="true">Mở báo cáo →</span>
            </button>
          ) : (
            <div style={{ color: '#15803d', fontSize: '12px', fontWeight: 800, letterSpacing: '0.04em' }}>TỔNG NGUYÊN PHỤ LIỆU HĐ CTY</div>
          )}
          {topMaterials.length > 0 ? (
            <div style={{ display: 'grid', gap: '8px', marginTop: '12px' }}>
              {topMaterials.map(material => (
                <div key={`${material.name}-${material.unit}`} style={{ display: 'grid', gap: '4px', color: '#334155', fontSize: '13px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: '12px' }}>
                    <span>{material.name}</span>
                    <strong style={{ whiteSpace: 'nowrap', color: '#166534' }}>Cần {formatNumber(material.quantity)} {material.unit}</strong>
                  </div>
                  <small style={{ color: '#64748b' }}>
                    Đã nhập {formatNumber(material.imported)} {material.unit}
                    {' · '}Từ Công ty: {formatNumber(material.companyIncoming)}
                    {' · '}Mua ngoài: {formatNumber(material.outsideIncoming)}
                  </small>
                  <strong style={{
                    color: material.difference < -0.000001 ? '#b91c1c' : material.difference > 0.000001 ? '#b45309' : '#15803d',
                    fontSize: '12px'
                  }}>
                    {material.difference < -0.000001
                      ? `Còn thiếu ${formatNumber(Math.abs(material.difference))} ${material.unit} mới đủ`
                      : material.difference > 0.000001
                        ? `Nhập dư ${formatNumber(material.difference)} ${material.unit}`
                        : 'Đã nhập đủ'}
                  </strong>
                </div>
              ))}
            </div>
          ) : (
            <div style={{ marginTop: '12px', color: '#64748b', fontSize: '13px' }}>Chưa có nguyên phụ liệu được thêm vào hợp đồng Công ty.</div>
          )}
        </article>
      </section>

      {(expiryWarnings.insurance.length > 0 || expiryWarnings.registration.length > 0) && (
        <section aria-label="Cảnh báo hạn giấy tờ xe" style={{ display: 'grid', gap: '12px' }}>
          <h3 style={{ margin: 0, color: '#1e293b', fontSize: '16px' }}>🚗 Cảnh Báo Xe Tới Hạn / Hết Hạn</h3>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: '12px' }}>
            {renderExpiryTable('🛡️ Cảnh báo Hạn Bảo Hiểm', expiryWarnings.insurance, '#b91c1c')}
            {renderExpiryTable('📋 Cảnh báo Hạn Đăng Kiểm', expiryWarnings.registration, '#b91c1c')}
          </div>
        </section>
      )}

      {maintenanceWarnings.length > 0 && (
        <section aria-label="Cảnh báo bảo dưỡng xe" style={{ ...cardStyle, backgroundColor: '#fffbeb', borderColor: '#fbbf24' }}>
          <h3 style={{ margin: '0 0 10px', color: '#92400e', fontSize: '16px' }}>⚠️ Cảnh Báo Bảo Dưỡng / Thay Nhớt Xe</h3>
          <div className="w-full overflow-x-auto -webkit-overflow-scrolling-touch my-3 shadow-sm rounded-lg border border-gray-100 erp-table-scroll" style={{ overflowX: 'auto' }}>
            <ExcelExportTable style={{ borderCollapse: 'collapse' }} className="min-w-[800px] divide-y divide-gray-200 text-sm">
              <thead>
                <tr>
                  {['Biển số xe', 'Km hiện tại', 'Km mốc cần bảo dưỡng', 'Km còn lại', 'Trung bình Km/ngày', 'Thao tác'].map(header => (
                    <th className="whitespace-nowrap" key={header} style={{ padding: '8px', backgroundColor: '#fef3c7', color: '#78350f', textAlign: 'left' }}>{header}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {maintenanceWarnings.map(warning => {
                  const overdue = warning.kmRemaining <= 0;
                  return (
                    <tr key={warning.vehicle.id} style={{ borderTop: '1px solid #fde68a', backgroundColor: overdue ? '#fef2f2' : 'transparent' }}>
                      <td className="whitespace-nowrap" style={{ padding: '8px', fontWeight: 800 }}>{warning.vehicle.plateNo}</td>
                      <td className="whitespace-nowrap" style={{ padding: '8px' }}>{formatNumber(warning.currentKm)} km</td>
                      <td className="whitespace-nowrap" style={{ padding: '8px' }}>{formatNumber(warning.targetKm)} km</td>
                      <td className="whitespace-nowrap" style={{ padding: '8px', color: overdue ? '#b91c1c' : '#92400e', fontWeight: 800 }}>
                        {overdue ? `Vượt ${formatNumber(Math.abs(warning.kmRemaining))} km` : `${formatNumber(warning.kmRemaining)} km`}
                        {!overdue && warning.estimatedDaysRemaining !== null && ` · ~${warning.estimatedDaysRemaining} ngày`}
                      </td>
                      <td className="whitespace-nowrap" style={{ padding: '8px' }}>{formatNumber(warning.averageKmPerDay)} km/ngày</td>
                      <td className="whitespace-nowrap" style={{ padding: '8px' }}>
                        <button type="button" onClick={() => confirmMaintenance(warning)} style={{ padding: '6px 9px', border: 0, borderRadius: '5px', background: '#059669', color: '#fff', fontWeight: 700, cursor: 'pointer' }}>
                          Đã thay & sửa chữa
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </ExcelExportTable>
          </div>
        </section>
      )}

      {deliveryDeadlineRows.length > 0 && (
        <section aria-label="Tiến độ và hạn giao hàng hợp đồng" style={{ ...cardStyle, backgroundColor: '#fff', borderColor: '#fecaca' }}>
          <div style={{ marginBottom: '12px' }}>
            <h3 style={{ margin: '0 0 4px', color: '#1e293b', fontSize: '16px' }}>🚨 Theo Dõi Tiến Độ &amp; Hạn Giao Hàng</h3>
            <small style={{ color: '#64748b' }}>Theo dõi riêng hạn Tổ Đan và hạn Hợp đồng Công ty của các hợp đồng chưa hoàn tất hoặc chưa thanh lý.</small>
          </div>
          <div style={{ display: 'grid', gap: '14px' }}>
            {deliveryDeadlineGroups.filter(group => group.rows.length > 0).map(group => (
              <article key={group.label} style={{ overflow: 'hidden', border: `1px solid ${group.borderColor}`, borderRadius: '8px' }}>
                <h4 style={{ display: 'flex', justifyContent: 'space-between', gap: '10px', margin: 0, padding: '10px 12px', backgroundColor: group.backgroundColor, color: group.color, fontSize: '13px' }}>
                  <span>{group.label}</span>
                  <span>{formatNumber(group.rows.length)} mốc hạn</span>
                </h4>
                <div className="w-full overflow-x-auto -webkit-overflow-scrolling-touch my-3 shadow-sm rounded-lg border border-gray-100 erp-table-scroll" style={{ overflowX: 'auto' }}>
                  <ExcelExportTable style={{ borderCollapse: 'collapse' }} className="min-w-[800px] divide-y divide-gray-200 text-sm">
                    <thead>
                      <tr>
                        {['Loại hợp đồng', 'Số hợp đồng', 'Công ty / Tổ đan', 'Số lượng', 'Điện thoại / Zalo', 'Ngày giao', 'Trạng thái', 'Liên hệ'].map(header => (
                          <th className="whitespace-nowrap" key={header} style={{ padding: '9px 10px', backgroundColor: '#f8fafc', color: '#475569', textAlign: 'left', fontSize: '12px' }}>{header}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {group.rows.map(({ contract, contractKind, deadlineDate, daysRemaining, contactName, contactPhone }) => {
                        const phoneNumber = String(contactPhone || '').replace(/\D/g, '');
                        const status = daysRemaining < 0
                          ? `Trễ ${formatNumber(Math.abs(daysRemaining))} ngày`
                          : daysRemaining === 0
                            ? 'Đến hạn hôm nay · 0 ngày'
                            : `Còn ${formatNumber(daysRemaining)} ngày`;
                        return (
                          <tr key={`${contract.id}-${contractKind}-${deadlineDate}`} style={{ borderTop: '1px solid #e2e8f0' }}>
                            <td className="whitespace-nowrap" style={{ padding: '9px 10px', fontWeight: 700 }}>{contractKind}</td>
                            <td className="whitespace-nowrap" style={{ padding: '9px 10px', fontWeight: 800 }}>{contract.contractNo || '—'}</td>
                            <td className="whitespace-nowrap" style={{ padding: '9px 10px' }}>{contactName}</td>
                            <td className="whitespace-nowrap" style={{ padding: '9px 10px', whiteSpace: 'nowrap' }}>
                              {formatNumber(Number(contract.quantity) || 0)} {contract.unit || 'sản phẩm'}
                            </td>
                            <td className="whitespace-nowrap" style={{ padding: '9px 10px' }}>{contactPhone || '—'}</td>
                            <td className="whitespace-nowrap" style={{ padding: '9px 10px', whiteSpace: 'nowrap' }}>{formatScheduleDate(deadlineDate)}</td>
                            <td className="whitespace-nowrap" style={{ padding: '9px 10px', color: group.color, fontWeight: 800 }}>{status}</td>
                            <td className="whitespace-nowrap" style={{ padding: '9px 10px' }}>
                              <a
                                href={phoneNumber ? `tel:${phoneNumber}` : '#'}
                                target="_self"
                                title={phoneNumber ? `Gọi ${contactPhone}` : 'Gọi điện cho đối tác'}
                                onClick={event => {
                                  if (phoneNumber) return;
                                  event.preventDefault();
                                  window.alert('Chưa có số điện thoại!');
                                }}
                                style={{
                                  padding: '6px 9px',
                                  border: 0,
                                  borderRadius: '5px',
                                  backgroundColor: '#0068ff',
                                  color: '#fff',
                                  fontWeight: 700,
                                  cursor: 'pointer',
                                  whiteSpace: 'nowrap',
                                  textDecoration: 'none',
                                  display: 'inline-block'
                                }}
                              >
                                📞 Gọi điện
                              </a>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </ExcelExportTable>
                </div>
              </article>
            ))}
          </div>
        </section>
      )}

      {contractDebts.length > 0 && (
      <section aria-label="Theo dõi hạn công nợ" style={{ ...cardStyle, backgroundColor: '#fff', borderColor: '#e2e8f0' }}>
        <div style={{ marginBottom: '12px' }}>
          <h3 style={{ margin: '0 0 4px', color: '#1e293b', fontSize: '16px' }}>⏰ Theo Dõi Hạn Công Nợ Tổ Đan</h3>
          <small style={{ color: '#64748b' }}>Tự động cảnh báo theo ngày hiện tại; các khoản đã thanh toán đủ sẽ không còn cảnh báo.</small>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: '10px', marginBottom: '14px' }}>
          {[
            { label: 'TRỄ HẠN', rows: overdueDebts, color: '#b91c1c', backgroundColor: '#fee2e2' },
            { label: 'ĐẾN HẠN HÔM NAY', rows: dueTodayDebts, color: '#c2410c', backgroundColor: '#ffedd5' },
            { label: 'SẮP TỚI HẠN · 3 NGÀY', rows: upcomingDebts, color: '#a16207', backgroundColor: '#fef3c7' }
          ].filter(group => group.rows.length > 0).map(group => (
            <div key={group.label} style={{ padding: '12px', borderRadius: '8px', backgroundColor: group.backgroundColor }}>
              <small style={{ color: group.color, fontWeight: 800 }}>{group.label}</small>
              <div className="erp-dashboard-stat text-2xl sm:text-3xl" style={{ marginTop: '4px', color: group.color, fontWeight: 800 }}>{formatNumber(group.rows.length)}</div>
              <small style={{ color: group.color }}>Còn nợ: {formatCurrency(group.rows.reduce((sum, item) => sum + item.summary.outstanding, 0))}</small>
            </div>
          ))}
        </div>
        <div className="w-full overflow-x-auto -webkit-overflow-scrolling-touch my-3 shadow-sm rounded-lg border border-gray-100 erp-table-scroll" style={{ overflowX: 'auto' }}>
            <ExcelExportTable style={{ borderCollapse: 'collapse' }} className="min-w-[800px] divide-y divide-gray-200 text-sm">
              <thead>
                <tr>
                  {['Tổ Đan / Hợp Đồng', 'Mã Hàng', 'Công Nợ Còn Lại', 'Hạn Trả Nợ', 'Cảnh Báo'].map(header => (
                    <th className="whitespace-nowrap" key={header} style={{ padding: '9px 10px', backgroundColor: '#f1f5f9', color: '#475569', textAlign: 'left', fontSize: '12px' }}>{header}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {contractDebts.map(({ contract, summary, dueStatus }) => {
                  const badge = getDebtDueBadge(dueStatus);
                  return (
                    <tr key={contract.id} style={{ borderTop: '1px solid #e2e8f0' }}>
                      <td className="whitespace-nowrap" style={{ padding: '9px 10px' }}>{contract.craftGroupLeader || '—'} · {contract.contractNo || '—'}</td>
                      <td className="whitespace-nowrap" style={{ padding: '9px 10px' }}>{contract.productCode || '—'}</td>
                      <td className="whitespace-nowrap" style={{ padding: '9px 10px', color: '#b91c1c', fontWeight: 800 }}>{formatCurrency(summary.outstanding)}</td>
                      <td className="whitespace-nowrap" style={{ padding: '9px 10px', whiteSpace: 'nowrap' }}>{summary.debtDueDate}</td>
                      <td className="whitespace-nowrap" style={{ padding: '9px 10px' }}>
                        {badge ? (
                          <span style={{ display: 'inline-block', padding: '4px 8px', borderRadius: '999px', color: badge.color, backgroundColor: badge.backgroundColor, fontWeight: 800 }}>{badge.label}</span>
                        ) : <span style={{ color: '#64748b' }}>Chưa đến hạn</span>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </ExcelExportTable>
        </div>
      </section>
      )}

      {/* SECTION TỔNG HỢP VÀ CHI TIẾT DOANH THU THỰC TẾ & DỰ KIẾN */}
      <section aria-label="Tổng hợp tài chính hợp đồng" style={{ ...cardStyle, backgroundColor: '#fff', borderColor: '#e2e8f0', display: 'grid', gap: '16px', minWidth: 0, maxWidth: '100%' }}>
        <div>
          <h3 style={{ margin: '0 0 4px', color: '#1e293b', fontSize: '17px', fontWeight: 800 }}>💰 Doanh Thu &amp; Giá Trị Hợp Đồng</h3>
          <small style={{ color: '#64748b' }}>Các thẻ và bảng chi tiết bao gồm toàn bộ HĐ Công ty, kể cả hợp đồng đã nhận cọc; số hợp đồng và đối tác lấy theo dữ liệu từng HĐ để đối chiếu doanh thu thực tế và dự kiến.</small>
        </div>

        {/* CÁC THẺ METRIC TỔNG HỢP */}
        <div style={{ maxWidth: '100%', overflowX: 'auto', WebkitOverflowScrolling: 'touch', overscrollBehaviorX: 'contain' }}>
        <div className="grid grid-cols-3" style={{ gap: '12px', minWidth: '960px', width: '100%' }}>
          <div style={{ padding: '14px', borderRadius: '10px', backgroundColor: '#f0fdf4', border: '1px solid #bbf7d0', minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', minWidth: 0 }}>
              <small style={{ color: '#166534', fontWeight: 800 }}>TỔNG TIỀN THANH LÝ, CỌC &amp; ĐẦU TƯ</small>
              <span style={{ fontSize: '11px', backgroundColor: '#dcfce7', color: '#15803d', padding: '2px 7px', borderRadius: '999px', fontWeight: 700, flexShrink: 0 }}>Cộng dồn</span>
            </div>
            <div className="erp-dashboard-stat text-2xl sm:text-3xl" style={{ marginTop: '7px', color: '#15803d', fontWeight: 800, wordBreak: 'break-word' }}>{formatCurrency(totalCashSources)}</div>
            <small style={{ display: 'grid', gap: '3px', marginTop: '6px', color: '#166534', fontSize: '11px' }}>
              <span style={{ display: 'flex', justifyContent: 'space-between', gap: '8px' }}>
                <span>Thanh lý HĐ:</span>
                <strong className="tabular-nums whitespace-nowrap">{formatCurrency(totalSettlementAmount)}</strong>
              </span>
              <span style={{ display: 'flex', justifyContent: 'space-between', gap: '8px' }}>
                <span>Tiền cọc:</span>
                <strong className="tabular-nums whitespace-nowrap">{formatCurrency(totalReceivedDeposit)}</strong>
              </span>
              <span style={{ display: 'flex', justifyContent: 'space-between', gap: '8px' }}>
                <span>Vốn đầu tư:</span>
                <strong className="tabular-nums whitespace-nowrap">{formatCurrency(totalInvestmentCapital)}</strong>
              </span>
            </small>
          </div>

          <div style={{ padding: '14px', borderRadius: '10px', backgroundColor: '#fff1f2', border: '1px solid #fecdd3', minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', minWidth: 0 }}>
              <small style={{ color: '#9f1239', fontWeight: 800 }}>TỔNG CHI PHÍ</small>
              <span style={{ fontSize: '11px', backgroundColor: '#ffe4e6', color: '#be123c', padding: '2px 7px', borderRadius: '999px', fontWeight: 700, flexShrink: 0 }}>Tổ đan + nguyên phụ liệu</span>
            </div>
            <div className="erp-dashboard-stat text-2xl sm:text-3xl" style={{ marginTop: '7px', color: '#be123c', fontWeight: 800, wordBreak: 'break-word' }}>{formatCurrency(totalContractCosts)}</div>
            <small style={{ display: 'grid', gap: '3px', marginTop: '5px', color: '#9f1239', wordBreak: 'break-word' }}>
              <span>Chi phí tổ đan: <strong>{formatCurrency(weavingContractValue)}</strong></span>
              <span>Chi phí nguyên phụ liệu: <strong>{formatCurrency(rawMaterialPurchaseCost)}</strong></span>
            </small>
          </div>

          <div style={{ padding: '14px', borderRadius: '10px', backgroundColor: actualNetRevenue >= 0 ? '#faf5ff' : '#fff7ed', border: `1px solid ${actualNetRevenue >= 0 ? '#e9d5ff' : '#fed7aa'}`, minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', minWidth: 0 }}>
              <small style={{ color: actualNetRevenue >= 0 ? '#6b21a8' : '#9a3412', fontWeight: 800 }}>CHÊNH LỆCH DÒNG TIỀN</small>
              <span style={{ fontSize: '11px', backgroundColor: actualNetRevenue >= 0 ? '#f3e8ff' : '#ffedd5', color: actualNetRevenue >= 0 ? '#7e22ce' : '#c2410c', padding: '2px 7px', borderRadius: '999px', fontWeight: 700, flexShrink: 0 }}>
                {actualNetRevenue < 0 ? 'Thâm hụt' : actualNetRevenue > 0 ? 'Dư' : 'Cân bằng'}
              </span>
            </div>
            <div className="erp-dashboard-stat text-2xl sm:text-3xl" style={{ marginTop: '7px', color: actualNetRevenue >= 0 ? '#7e22ce' : '#c2410c', fontWeight: 800, wordBreak: 'break-word' }}>
              {actualNetRevenue < 0 ? '-' : actualNetRevenue > 0 ? '+' : ''}{formatCurrency(Math.abs(actualNetRevenue))}
            </div>
          </div>
        </div>
        </div>

        {/* BẢNG CHI TIẾT DOANH THU THEO TỪNG HỢP ĐỒNG */}
        <div>
          <h4 style={{ margin: '8px 0 6px', color: '#0f172a', fontSize: '15px', fontWeight: 700 }}>
            📋 Bảng Chi Tiết Doanh Thu Thực Tế Theo Từng Hợp Đồng
          </h4>
          <div style={{ display: 'flex', alignItems: 'end', flexWrap: 'wrap', gap: '10px', margin: '8px 0' }}>
            <label style={{ display: 'grid', gap: '4px', flex: '1 1 210px', minWidth: '180px' }}>
              <span style={{ color: '#475569', fontSize: '12px', fontWeight: 700 }}>Tìm mã hàng / số hợp đồng</span>
              <input
                type="search"
                value={revenueProductSearch}
                onChange={event => {
                  setRevenueProductSearch(event.target.value);
                  setRevenueCurrentPage(1);
                }}
                placeholder="Nhập mã SD..., tên hàng hoặc số HĐ..."
                aria-label="Tìm mã hàng, tên hàng, số hợp đồng hoặc đối tác trong bảng doanh thu"
                style={{ width: '100%', minHeight: '38px', boxSizing: 'border-box', padding: '8px 10px', border: '1px solid #cbd5e1', borderRadius: '6px' }}
              />
            </label>
            <label style={{ display: 'grid', gap: '4px', flex: '0 1 160px', minWidth: '150px' }}>
              <span style={{ color: '#475569', fontSize: '12px', fontWeight: 700 }}>Tháng hợp đồng</span>
              <select
                value={revenueMonth}
                onChange={event => {
                  setRevenueMonth(event.target.value);
                  setRevenueCurrentPage(1);
                }}
                aria-label="Lọc hợp đồng theo tháng hạn giao"
                style={{ width: '100%', minHeight: '38px', boxSizing: 'border-box', padding: '8px 10px', border: '1px solid #cbd5e1', borderRadius: '6px', backgroundColor: '#fff' }}
              >
                <option value="">Tất cả tháng</option>
                {revenueMonthOptions.map(month => (
                  <option key={month} value={month}>{`${month.slice(5, 7)}/${month.slice(0, 4)}`}</option>
                ))}
              </select>
            </label>
            <div aria-live="polite" style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '5px 12px', flex: '2 1 440px', minHeight: '38px', padding: '7px 10px', border: '1px solid #e2e8f0', borderRadius: '6px', backgroundColor: '#f8fafc', color: '#334155', fontSize: '12px' }}>
              <span><strong>{formatNumber(filteredRevenueTotals.productCodeCount)}</strong> mã hàng · <strong>{formatNumber(filteredRevenueTotals.contractCount)}</strong> HĐ</span>
              <span>Trị giá HĐ: <strong>{formatCurrency(filteredRevenueTotals.contractValue)}</strong></span>
              <span>Tiền cọc: <strong>{formatCurrency(filteredRevenueTotals.receivedDeposits)}</strong></span>
              <span>Trị giá hàng Đạt: <strong>{formatCurrency(filteredRevenueTotals.realizedRevenue)}</strong></span>
              <span>CP tổ đan dự kiến (80%): <strong>{formatCurrency(filteredRevenueTotals.estimatedKnittingCost80)}</strong></span>
            </div>
          </div>
          <div className="w-full overflow-x-auto -webkit-overflow-scrolling-touch my-2 shadow-sm rounded-lg border border-gray-100 erp-table-scroll" style={{ overflowX: 'auto' }}>
            <ExcelExportTable
              exportRows={revenueExportRows}
              exportFilters={{
                Tim_kiem: revenueProductSearch.trim() || 'Tat_ca',
                Thang: revenueMonth ? `${revenueMonth.slice(5, 7)}-${revenueMonth.slice(0, 4)}` : 'Tat_ca_thang'
              }}
              exportAdditionalRows={[[
                'CP tổ đan dự kiến (80%):',
                '',
                '',
                '',
                '',
                '',
                '',
                '',
                formatCurrency(filteredRevenueTotals.estimatedKnittingCost80)
              ]]}
              style={{ borderCollapse: 'collapse' }}
              className="min-w-[950px] divide-y divide-gray-200 text-sm"
            >
              <thead>
                <tr style={{ backgroundColor: '#f8fafc' }}>
                  {['Hợp Đồng / Đối Tác', 'Mã Hàng / Tên Hàng', 'Khung Nhận HĐ Cty', 'Tổng HĐ (Dự kiến)', 'Tiền Cọc', 'Đơn Giá HĐ', 'Tổng Xuất Cty (Đạt / Loại)', 'Trị giá hàng Đạt', 'Tiến Độ Giao Hàng Thành Phẩm Đan'].map(header => (
                    <th key={header} className="whitespace-nowrap" style={{ padding: '9px 10px', color: '#475569', textAlign: header.includes('Giá') || header.includes('trị giá') || header.includes('Tổng HĐ') || header.includes('Tiền Cọc') || header.includes('Xuất Cty') || header.includes('Khung') ? 'right' : 'left', fontSize: '12px' }}>
                      {header}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {visibleRevenueContracts.map(({ contract, contractQuantity, unitPrice, contractTotalAmount, goodQuantity, defectiveQuantity, totalExportQuantity, realizedRevenue, receivedFrames, fulfillmentPercent, exportCount }) => {
                  const unit = contract.unit || 'sản phẩm';
                  const receivedDeposit = getContractReceivedDeposit(contract);
                  return (
                    <tr key={String(contract.id)} style={{ borderTop: '1px solid #e2e8f0' }}>
                      <td className="whitespace-nowrap" style={{ padding: '9px 10px' }}>
                        <button
                          type="button"
                          disabled={!canNavigate('contracts')}
                          onClick={() => onOpenSettlementContract(contract.id)}
                          aria-label={`Mở Hoàn thành HĐ ${contract.contractNo || ''}`}
                          title="Mở Hoàn thành HĐ"
                          style={{ display: 'inline-flex', alignItems: 'center', minHeight: '32px', padding: '0 2px', border: 0, background: 'transparent', color: '#1e293b', font: 'inherit', fontWeight: 700, textAlign: 'left', textDecoration: 'underline', textUnderlineOffset: '2px', cursor: canNavigate('contracts') ? 'pointer' : 'default', touchAction: 'manipulation' }}
                        >
                          {contract.contractNo || '—'}
                        </button>
                      </td>
                      <td className="whitespace-nowrap" style={{ padding: '9px 10px' }}>
                        <button
                          type="button"
                          disabled={!canNavigate('contracts')}
                          onClick={() => onOpenSettlementContract(contract.id)}
                          aria-label={`Mở Hoàn thành HĐ ${contract.contractNo || ''} từ mã hàng ${contract.productCode || ''}`}
                          title="Mở Hoàn thành HĐ"
                          style={{ display: 'inline-flex', alignItems: 'center', minHeight: '32px', padding: '0 2px', border: 0, background: 'transparent', color: '#1d4ed8', font: 'inherit', fontWeight: 700, textAlign: 'left', textDecoration: 'underline', textUnderlineOffset: '2px', cursor: canNavigate('contracts') ? 'pointer' : 'default', touchAction: 'manipulation' }}
                        >
                          {contract.productCode || '—'}
                        </button>
                        <div style={{ color: '#475569', fontSize: '12px' }}>{contract.productName || '—'}</div>
                      </td>
                      <td className="whitespace-nowrap" style={{ padding: '9px 10px', textAlign: 'right' }}>
                        <span style={{ fontWeight: 600, color: '#0369a1' }}>{formatNumber(receivedFrames)}</span> / {formatNumber(contractQuantity)} = {contractQuantity > 0 ? `${Math.min(100, Math.round(receivedFrames / contractQuantity * 100))}%` : '—'} {unit}
                      </td>
                      <td className="whitespace-nowrap" style={{ padding: '9px 10px', textAlign: 'right' }}>
                        <div><strong>{formatNumber(contractQuantity)}</strong> {unit}</div>
                        <small style={{ color: '#64748b' }}>{formatCurrency(contractTotalAmount)}</small>
                      </td>
                      <td className="whitespace-nowrap" style={{ padding: '9px 10px', textAlign: 'right', color: receivedDeposit > 0 ? '#166534' : '#94a3b8', fontWeight: receivedDeposit > 0 ? 700 : 400 }}>
                        {receivedDeposit > 0 ? formatCurrency(receivedDeposit) : '—'}
                      </td>
                      <td className="whitespace-nowrap" style={{ padding: '9px 10px', textAlign: 'right' }}>
                        {formatCurrency(unitPrice)}
                      </td>
                      <td className="whitespace-nowrap" style={{ padding: '9px 10px', textAlign: 'right' }}>
                        <div style={{ color: '#475569' }}>
                          <span style={{ color: '#15803d', fontWeight: 700 }}>{formatNumber(goodQuantity)} đạt</span>
                          {' / '}
                          <span style={{ color: '#b91c1c', fontWeight: 700 }}>{formatNumber(defectiveQuantity)} loại</span>
                          {' = '}
                          <strong style={{ color: totalExportQuantity > 0 ? '#1e293b' : '#64748b' }}>{formatNumber(totalExportQuantity)} {unit}</strong>
                        </div>
                        {exportCount > 0 && <small style={{ display: 'block', color: '#64748b' }}>{exportCount} đợt xuất</small>}
                      </td>
                      <td className="whitespace-nowrap" style={{ padding: '9px 10px', textAlign: 'right', fontWeight: 800, color: realizedRevenue > 0 ? '#166534' : '#64748b' }}>
                        {formatCurrency(realizedRevenue)}
                      </td>
                      <td className="whitespace-nowrap" style={{ padding: '9px 10px', textAlign: 'left' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                          <div style={{ width: '60px', height: '6px', borderRadius: '999px', backgroundColor: '#e2e8f0', overflow: 'hidden' }}>
                            <div style={{ width: `${fulfillmentPercent}%`, height: '100%', borderRadius: '999px', backgroundColor: fulfillmentPercent >= 100 ? '#16a34a' : '#2563eb' }} />
                          </div>
                          <span style={{ fontSize: '11px', fontWeight: 700, color: fulfillmentPercent >= 100 ? '#166534' : '#1e40af' }}>{formatNumber(goodQuantity)} / {formatNumber(contractQuantity)} = {fulfillmentPercent}%</span>
                        </div>
                      </td>
                    </tr>
                  );
                })}
                {filteredUnsettledRevenueContracts.length === 0 && (
                  <tr>
                    <td colSpan={9} className="whitespace-nowrap" style={{ padding: '20px', textAlign: 'center', color: '#64748b' }}>
                      {unsettledRevenueContracts.length === 0
                        ? parentContracts.length > 0 ? 'Tất cả HĐ đã được thanh lý.' : 'Chưa có hợp đồng công ty để hiển thị.'
                        : 'Không có HĐ chưa thanh lý khớp bộ lọc.'}
                    </td>
                  </tr>
                )}
              </tbody>
              <tfoot>
                <tr style={{ backgroundColor: '#f1f5f9', fontWeight: 800, borderTop: '2px solid #cbd5e1' }}>
                  <td colSpan={3} className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'right', color: '#1e293b' }}>Tổng theo bộ lọc:</td>
                  <td className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'right', color: '#1e40af' }}>{formatCurrency(filteredRevenueTotals.contractValue)}</td>
                  <td className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'right', color: filteredRevenueTotals.receivedDeposits > 0 ? '#166534' : '#64748b' }}>
                    {filteredRevenueTotals.receivedDeposits > 0 ? formatCurrency(filteredRevenueTotals.receivedDeposits) : '—'}
                  </td>
                  <td className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'right' }}>—</td>
                  <td className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'right', color: '#1e293b' }}>
                    {filteredRevenueTotals.totalExportByUnit.map(({ unit, good, defective, total }) => (
                      <div key={unit} style={{ color: '#475569' }}>
                        <span style={{ color: '#166534' }}>{formatNumber(good)} đạt</span>
                        {' / '}
                        <span style={{ color: '#b91c1c' }}>{formatNumber(defective)} loại</span>
                        {' = '}
                        <strong style={{ color: '#1e293b' }}>{formatNumber(total)} {unit}</strong>
                      </div>
                    ))}
                  </td>
                  <td className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'right', color: '#166534', fontSize: '15px' }}>{formatCurrency(filteredRevenueTotals.realizedRevenue)}</td>
                  <td className="whitespace-nowrap" style={{ padding: '10px' }}>—</td>
                </tr>
              </tfoot>
            </ExcelExportTable>
          </div>
          <nav
            aria-label="Phân trang bảng doanh thu theo hợp đồng"
            style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px', marginTop: '10px' }}
          >
            <span aria-live="polite" style={{ color: '#475569', fontSize: '12px', fontWeight: 700 }}>
              Trang {currentRevenuePage} / {revenuePageCount} · Hiển thị {revenuePageStart}-{revenuePageEnd} / {filteredUnsettledRevenueContracts.length} HĐ
            </span>
            <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '5px' }}>
              <button
                type="button"
                onClick={() => setRevenueCurrentPage(page => Math.max(1, page - 1))}
                disabled={currentRevenuePage <= 1}
                aria-label="Trang trước"
                style={{ minHeight: '36px', padding: '6px 10px', border: '1px solid #cbd5e1', borderRadius: '6px', backgroundColor: '#fff', color: '#334155', fontWeight: 700, cursor: currentRevenuePage <= 1 ? 'not-allowed' : 'pointer', opacity: currentRevenuePage <= 1 ? 0.55 : 1 }}
              >
                Trước
              </button>
              {Array.from({ length: revenuePageCount }, (_, index) => index + 1).map(page => (
                <button
                  key={page}
                  type="button"
                  onClick={() => setRevenueCurrentPage(page)}
                  aria-label={`Trang ${page}`}
                  aria-current={currentRevenuePage === page ? 'page' : undefined}
                  disabled={currentRevenuePage === page}
                  style={{ minWidth: '36px', minHeight: '36px', padding: '6px 9px', border: '1px solid #cbd5e1', borderRadius: '6px', backgroundColor: currentRevenuePage === page ? '#2563eb' : '#fff', color: currentRevenuePage === page ? '#fff' : '#334155', fontWeight: 700, cursor: currentRevenuePage === page ? 'default' : 'pointer' }}
                >
                  {page}
                </button>
              ))}
              <button
                type="button"
                onClick={() => setRevenueCurrentPage(page => Math.min(revenuePageCount, page + 1))}
                disabled={currentRevenuePage >= revenuePageCount}
                aria-label="Trang sau"
                style={{ minHeight: '36px', padding: '6px 10px', border: '1px solid #cbd5e1', borderRadius: '6px', backgroundColor: '#fff', color: '#334155', fontWeight: 700, cursor: currentRevenuePage >= revenuePageCount ? 'not-allowed' : 'pointer', opacity: currentRevenuePage >= revenuePageCount ? 0.55 : 1 }}
              >
                Sau
              </button>
            </div>
          </nav>
        </div>
      </section>
      <section
        aria-label="Báo cáo tình hình doanh thu, chi phí và vốn trong tháng"
        style={{ ...cardStyle, backgroundColor: '#fff', borderColor: '#cbd5e1', display: 'grid', gap: '12px', maxWidth: '100%' }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
          <div>
            <h3 style={{ margin: 0, color: '#1e293b', fontSize: '16px', fontWeight: 800 }}>
              Báo cáo tình hình DT - CP &amp; Vốn trong tháng
            </h3>
            <small style={{ color: '#64748b' }}>
              Tiền thanh lý và tiền cọc tính theo tháng nhận; vốn đầu tư lấy từ state đã khôi phục từ localStorage.
            </small>
          </div>
          <label htmlFor="dashboard-monthly-financial-month" style={{ display: 'flex', alignItems: 'center', gap: '8px', color: '#334155', fontSize: '12px', fontWeight: 700 }}>
            Tháng/Năm
            <input
              id="dashboard-monthly-financial-month"
              type="month"
              value={monthlyReportMonth}
              onChange={event => setMonthlyReportMonth(event.target.value)}
              style={{ padding: '7px 8px', border: '1px solid #cbd5e1', borderRadius: '6px', color: '#1e293b' }}
            />
          </label>
        </div>
        <div className="w-full overflow-x-auto -webkit-overflow-scrolling-touch shadow-sm rounded-lg border border-gray-100 erp-table-scroll" style={{ overflowX: 'auto' }}>
          <ExcelExportTable
            aria-label="Báo cáo tình hình doanh thu, chi phí và vốn trong tháng"
            exportFileName="Bao_cao_tinh_hinh_DT_CP_Von_trong_thang"
            exportSheetName="DT_CP_Von_trong_thang"
            exportFilters={{ Thang: monthlyReportMonth || 'Tat_ca_ky' }}
            style={{ borderCollapse: 'collapse' }}
            className="min-w-[1200px] divide-y divide-gray-200 text-sm"
          >
            <thead>
              <tr style={{ backgroundColor: '#f1f5f9', color: '#334155' }}>
                {['Tháng', 'Số tiền thanh lý HĐ', 'Tiền cọc', 'Vốn đầu tư', 'Chi phí tổ đan', 'Chi phí nguyên phụ liệu', 'Chi phí vận hành', 'Tổng chi phí', 'Chênh lệch'].map((label, index) => (
                  <th className="whitespace-nowrap" key={label} style={{ padding: '9px 10px', textAlign: index === 0 ? 'left' : 'right', fontSize: '12px', fontWeight: 800 }}>{label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              <tr style={{ borderTop: '1px solid #e2e8f0' }}>
                <td className="whitespace-nowrap" style={{ padding: '9px 10px', fontWeight: 700 }}>{monthlyPeriodLabel}</td>
                <td className="whitespace-nowrap" style={{ padding: '9px 10px', textAlign: 'right', color: '#166534', fontWeight: 800 }}>{formatCurrency(monthlyFinancialSummary.monthlySettlementAmount)}</td>
                <td className="whitespace-nowrap" style={{ padding: '9px 10px', textAlign: 'right', color: '#166534', fontWeight: 800 }}>{formatCurrency(monthlyFinancialSummary.monthlyDepositAmount)}</td>
                <td className="whitespace-nowrap" style={{ padding: '9px 10px', textAlign: 'right', color: '#0f766e', fontWeight: 800 }}>{formatCurrency(monthlyFinancialSummary.monthlyInvestment)}</td>
                <td className="whitespace-nowrap" style={{ padding: '9px 10px', textAlign: 'right' }}>{formatCurrency(monthlyFinancialSummary.monthlyWeavingCost)}</td>
                <td className="whitespace-nowrap" style={{ padding: '9px 10px', textAlign: 'right' }}>{formatCurrency(monthlyFinancialSummary.monthlyMaterialCost)}</td>
                <td className="whitespace-nowrap" style={{ padding: '9px 10px', textAlign: 'right' }}>{formatCurrency(monthlyFinancialSummary.monthlyOperatingCost)}</td>
                <td className="whitespace-nowrap" style={{ padding: '9px 10px', textAlign: 'right', color: '#9a3412', fontWeight: 800 }}>{formatCurrency(monthlyFinancialSummary.monthlyTotalCost)}</td>
                <td className="whitespace-nowrap" style={{
                  padding: '9px 10px',
                  textAlign: 'right',
                  color: monthlyFinancialSummary.cashDifference < 0 ? '#b91c1c' : '#166534',
                  fontWeight: 900
                }}>{formatCurrency(monthlyFinancialSummary.cashDifference)}</td>
              </tr>
            </tbody>
          </ExcelExportTable>
        </div>
        <small style={{ color: '#64748b' }}>
          Chênh lệch dòng tiền = số tiền thanh lý HĐ + tiền cọc nhận trong tháng + vốn đầu tư − tổng chi phí.
        </small>
      </section>
      <section
        aria-label="Lời lỗ theo tháng"
        style={{ ...cardStyle, backgroundColor: '#fff', borderColor: monthlyFinancialSummary.endingBalance < 0 ? '#fca5a5' : '#bbf7d0', display: 'grid', gap: '12px', maxWidth: '100%' }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
          <div>
            <h3 style={{ margin: 0, color: '#1e293b', fontSize: '16px', fontWeight: 800 }}>Lời / Lỗ Theo Tháng</h3>
            <small style={{ color: '#64748b' }}>Tiền thực nhận theo HĐ gồm tiền thanh lý và tiền cọc nhận trong tháng; vốn đầu tư không tính vào doanh thu.</small>
          </div>
          <label htmlFor="dashboard-monthly-profit-loss-month" style={{ display: 'flex', alignItems: 'center', gap: '8px', color: '#334155', fontSize: '12px', fontWeight: 700 }}>
            Tháng/Năm
            <input
              id="dashboard-monthly-profit-loss-month"
              type="month"
              value={monthlyReportMonth}
              onChange={event => setMonthlyReportMonth(event.target.value)}
              style={{ padding: '7px 8px', border: '1px solid #cbd5e1', borderRadius: '6px', color: '#1e293b' }}
            />
          </label>
        </div>
        <div className="w-full overflow-x-auto -webkit-overflow-scrolling-touch shadow-sm rounded-lg border border-gray-100 erp-table-scroll" style={{ overflowX: 'auto' }}>
          <ExcelExportTable
            aria-label="Lời lỗ theo tháng"
            exportFileName="Loi_Lo_Theo_Thang"
            exportSheetName="Loi_Lo_Theo_Thang"
            exportFilters={{ Thang: monthlyReportMonth || 'Tat_ca_ky' }}
            style={{ borderCollapse: 'collapse' }}
            className="min-w-[1050px] divide-y divide-gray-200 text-sm"
          >
            <thead>
              <tr style={{ backgroundColor: '#f1f5f9', color: '#334155' }}>
                {['Tháng', 'Lời / Lỗ Đầu kỳ', 'Tiền thực nhận theo HĐ (Tháng)', 'Tiền cọc (Tháng)', 'Chi phí (Tháng)', 'Lời / Lỗ Cuối kỳ (Tháng)', 'Ghi chú'].map((label, index) => (
                  <th className="whitespace-nowrap" key={label} style={{ padding: '9px 10px', textAlign: index === 0 || index === 6 ? 'left' : 'right', fontSize: '12px', fontWeight: 800 }}>{label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {monthlyFinancialSummary.monthlyProfitLossRows.map(row => (
                <tr
                  key={row.month}
                  style={{
                    borderTop: '1px solid #e2e8f0',
                    backgroundColor: row.month === monthlyReportMonth ? '#f8fafc' : '#fff'
                  }}
                >
                  <td className="whitespace-nowrap" style={{ padding: '9px 10px', fontWeight: 700 }}>{`${row.month.slice(5, 7)}/${row.month.slice(0, 4)}`}</td>
                  <td className="whitespace-nowrap" style={{
                    padding: '9px 10px',
                    textAlign: 'right',
                    color: row.openingBalance < 0 ? '#b91c1c' : '#0f766e',
                    fontWeight: 800
                  }}>{formatCurrency(row.openingBalance)}</td>
                  <td className="whitespace-nowrap" style={{ padding: '9px 10px', textAlign: 'right', color: '#166534', fontWeight: 800 }}>{formatCurrency(row.monthlyReceivedRevenue)}</td>
                  <td className="whitespace-nowrap" style={{ padding: '9px 10px', textAlign: 'right', color: '#166534', fontWeight: 700 }}>{formatCurrency(row.monthlyDepositAmount)}</td>
                  <td className="whitespace-nowrap" style={{ padding: '9px 10px', textAlign: 'right', color: '#9a3412', fontWeight: 800 }}>{formatCurrency(row.monthlyTotalCost)}</td>
                  <td className="whitespace-nowrap" style={{
                    padding: '9px 10px',
                    textAlign: 'right',
                    color: row.endingBalance < 0 ? '#b91c1c' : '#166534',
                    backgroundColor: row.endingBalance < 0 ? '#fef2f2' : '#f0fdf4',
                    fontWeight: 900
                  }}>{formatCurrency(row.endingBalance)}</td>
                  <td className="whitespace-nowrap" style={{
                    padding: '9px 10px',
                    color: row.endingBalance < 0 ? '#b91c1c' : row.endingBalance > 0 ? '#166534' : '#475569',
                    fontWeight: 700
                  }}>{row.note}</td>
                </tr>
              ))}
            </tbody>
          </ExcelExportTable>
        </div>
        <small style={{ color: '#64748b' }}>
          Tiền thực nhận theo HĐ (Tháng) = số tiền thanh lý HĐ + tiền cọc nhận trong tháng. Lời / Lỗ cuối kỳ = đầu kỳ + tiền thực nhận − chi phí; cuối kỳ được kết chuyển thành đầu kỳ tháng kế tiếp.
        </small>
      </section>
    </section>
  );
}
