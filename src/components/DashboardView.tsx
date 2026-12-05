import ExcelExportTable from './ExcelExportTable';
import { useCallback, useMemo, type ReactNode } from 'react';
import { useApp } from '../context/AppContext';
import {
  getContractMaterialAmount,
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

type DashboardDestination = 'contracts' | 'inventory' | 'materialStockReport';

export default function DashboardView({
  onNavigate,
  canNavigate
}: {
  onNavigate: (destination: DashboardDestination) => void;
  canNavigate: (destination: DashboardDestination) => boolean;
}) {
  const {
    contracts: loadedContracts,
    slips: loadedSlips,
    knittingExportSlips: loadedKnittingExportSlips,
    materials: loadedMaterials = [],
    expenses: loadedExpenses = [],
    vehicles = [],
    mileageLogs = [],
    updateVehicle
  } = useApp();
  const contracts = Array.isArray(loadedContracts) ? loadedContracts : EMPTY_ARRAY;
  const slips = Array.isArray(loadedSlips) ? loadedSlips : EMPTY_ARRAY;
  const knittingExportSlips = Array.isArray(loadedKnittingExportSlips) ? loadedKnittingExportSlips : EMPTY_ARRAY;
  const materials = Array.isArray(loadedMaterials) ? loadedMaterials : [];
  const expenses = Array.isArray(loadedExpenses) ? loadedExpenses : [];
  const today = new Date();
  const currentMonth = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}`;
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
  const lowStockMaterials = getMaterialStockRows(
    materials,
    slips,
    contracts,
    expenses,
    currentMonth
  ).flatMap(stock => {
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
  const displaySubContracts = subContracts.filter(contract => getContractReceivedDeposit(contract) <= 0);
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
      .filter(slip => {
        const slipContractNo = String(slip.contractNo || '').trim().toLowerCase();
        if (slipContractNo) return slipContractNo === contractNo;
        return sameCodeContracts.length === 1 &&
          String(slip.productCode || '').trim().toLowerCase() === productCode;
      })
      .reduce((sum, slip) => sum + (Number(slip.quantity) || 0), 0);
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
  const companyContractValue = parentContracts.reduce((sum, contract) => sum + getContractAmount(contract), 0);
  const weavingContractValue = subContracts.reduce((sum, contract) => sum + getContractAmount(contract), 0);
  const rawMaterialContractCost = parentContracts.reduce((sum, contract) => sum + getContractMaterialAmount(contract), 0);
  const totalContractCosts = weavingContractValue + rawMaterialContractCost;
  const remainingContractValue = companyContractValue - weavingContractValue;
  const totalFinancialParentQty = parentContracts.reduce((sum, contract) => sum + (Number(contract.quantity) || 0), 0);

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
        const sourceExport = knittingExportSlips.find(item =>
          String(item.id) === String(sourceExportId)
        );
        const piecesPerSet = Number(sourceExport?.piecesPerSet) || 1;
        let repairedQuantity = 0;
        if (line.goodQuantity !== undefined) {
          repairedQuantity = Math.max(0, Number(line.goodQuantity) || 0);
        } else {
          const goodBundles = Math.max(0, Number(line.goodBundleQuantity) || 0);
          const goodSizes = line.goodSizeQuantities && typeof line.goodSizeQuantities === 'object'
            ? (Object.values(line.goodSizeQuantities) as unknown[]).reduce((sum: number, quantity) =>
              sum + (Number(quantity) || 0), 0)
            : 0;
          repairedQuantity = piecesPerSet > 1
            ? goodBundles + (goodSizes / piecesPerSet)
            : goodBundles + goodSizes;
        }
        if (repairedQuantity <= 0) return;
        const key = String(sourceExportId);
        result.set(key, (result.get(key) || 0) + repairedQuantity);
      });
    });
    return result;
  }, [slips, knittingExportSlips]);

  const realizedRevenueContracts = useMemo(() => parentContracts.map(contract => {
    const matchedExports = knittingExportSlips.filter(slip => {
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
  }), [parentContracts, knittingExportSlips, getParentReceivedQuantity, findParentForExport, repairedGoodQuantityByExport]);

  const { totalRealizedRevenue, totalGoodExportQuantity, totalDefectiveExportQuantity, totalExportQuantity } = useMemo(() => ({
    totalRealizedRevenue: realizedRevenueContracts.reduce((sum, item) => sum + item.realizedRevenue, 0),
    totalGoodExportQuantity: realizedRevenueContracts.reduce((sum, item) => sum + item.goodQuantity, 0),
    totalDefectiveExportQuantity: realizedRevenueContracts.reduce((sum, item) => sum + item.defectiveQuantity, 0),
    totalExportQuantity: realizedRevenueContracts.reduce((sum, item) => sum + item.totalExportQuantity, 0)
  }), [realizedRevenueContracts]);
  const actualNetRevenue = totalRealizedRevenue - weavingContractValue;

  const parentMaterialSummary = useMemo(() => {
    const incomingByKey = new Map(getMaterialIncomingBySource(materials, slips, expenses)
      .map(row => [row.key, row]));
    const totals = new Map<string, {
      name: string;
      unit: string;
      quantity: number;
      companyIncoming: number;
      outsideIncoming: number;
    }>();
    const contractsWithMaterials = parentContracts.map(contract => {
      const materialsByContract = new Map<string, { name: string; unit: string; quantity: number }>();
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
        const existing = materialsByContract.get(key);
        materialsByContract.set(key, {
          name,
          unit,
          quantity: (existing?.quantity || 0) + quantity
        });
        const totalExisting = totals.get(key);
        totals.set(key, {
          name,
          unit,
          quantity: (totalExisting?.quantity || 0) + quantity,
          companyIncoming: incoming?.companyIncoming || 0,
          outsideIncoming: incoming?.outsideIncoming || 0
        });
      });
      return {
        contract,
        materials: Array.from(materialsByContract.values())
          .sort((first, second) => second.quantity - first.quantity || first.name.localeCompare(second.name, 'vi'))
      };
    }).filter(row => row.materials.length > 0);

    return {
      contractsWithMaterials,
      totals: Array.from(totals.values())
        .filter(material => material.quantity > 0)
        .map(material => ({
          ...material,
          imported: material.companyIncoming + material.outsideIncoming,
          difference: material.companyIncoming + material.outsideIncoming - material.quantity
        }))
        .sort((first, second) => second.quantity - first.quantity || first.name.localeCompare(second.name, 'vi'))
    };
  }, [parentContracts, materials, slips, expenses]);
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
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: '12px', minWidth: 0, maxWidth: '100%' }}>
          <div style={{ padding: '14px', borderRadius: '10px', backgroundColor: '#f0fdf4', border: '1px solid #bbf7d0', minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', minWidth: 0 }}>
              <small style={{ color: '#166534', fontWeight: 800 }}>DOANH THU THỰC TẾ (ĐẠT)</small>
              <span style={{ fontSize: '11px', backgroundColor: '#dcfce7', color: '#15803d', padding: '2px 7px', borderRadius: '999px', fontWeight: 700, flexShrink: 0 }}>Thực tế</span>
            </div>
            <div className="erp-dashboard-stat text-2xl sm:text-3xl" style={{ marginTop: '7px', color: '#15803d', fontWeight: 800, wordBreak: 'break-word' }}>{formatCurrency(totalRealizedRevenue)}</div>
            <small style={{ display: 'block', marginTop: '4px', color: '#166534', wordBreak: 'break-word' }}>
              Đã xuất đạt: <strong>{formatNumber(totalGoodExportQuantity)}</strong> sản phẩm
            </small>
          </div>

          <div style={{ padding: '14px', borderRadius: '10px', backgroundColor: '#eff6ff', border: '1px solid #bfdbfe', minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', minWidth: 0 }}>
              <small style={{ color: '#1e40af', fontWeight: 800 }}>DOANH THU DỰ KIẾN (HĐ CTY)</small>
              <span style={{ fontSize: '11px', backgroundColor: '#dbeafe', color: '#1d4ed8', padding: '2px 7px', borderRadius: '999px', fontWeight: 700, flexShrink: 0 }}>Dự kiến</span>
            </div>
            <div className="erp-dashboard-stat text-2xl sm:text-3xl" style={{ marginTop: '7px', color: '#1d4ed8', fontWeight: 800, wordBreak: 'break-word' }}>{formatCurrency(companyContractValue)}</div>
            <small style={{ display: 'block', marginTop: '4px', color: '#1e40af', wordBreak: 'break-word' }}>
              Tổng HĐ Cty: <strong>{formatNumber(totalFinancialParentQty)}</strong> sản phẩm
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
              <span>Chi phí nguyên phụ liệu: <strong>{formatCurrency(rawMaterialContractCost)}</strong></span>
            </small>
          </div>

          <div style={{ padding: '14px', borderRadius: '10px', backgroundColor: actualNetRevenue >= 0 ? '#faf5ff' : '#fff7ed', border: `1px solid ${actualNetRevenue >= 0 ? '#e9d5ff' : '#fed7aa'}`, minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', minWidth: 0 }}>
              <small style={{ color: actualNetRevenue >= 0 ? '#6b21a8' : '#9a3412', fontWeight: 800 }}>CHÊNH LỆCH THỰC TẾ / TỔNG DỰ THU</small>
              <span style={{ fontSize: '11px', backgroundColor: actualNetRevenue >= 0 ? '#f3e8ff' : '#ffedd5', color: actualNetRevenue >= 0 ? '#7e22ce' : '#c2410c', padding: '2px 7px', borderRadius: '999px', fontWeight: 700, flexShrink: 0 }}>
                {companyContractValue > 0 ? `${Math.round((totalRealizedRevenue / companyContractValue) * 100)}% HĐ` : '0%'}
              </span>
            </div>
            <div className="erp-dashboard-stat text-2xl sm:text-3xl" style={{ marginTop: '7px', color: actualNetRevenue >= 0 ? '#7e22ce' : '#c2410c', fontWeight: 800, wordBreak: 'break-word' }}>
              {formatCurrency(totalRealizedRevenue)}
            </div>
            <small style={{ display: 'block', marginTop: '4px', color: '#64748b', wordBreak: 'break-word' }}>
              Dự kiến còn lại sau trừ khoán: <strong>{formatCurrency(remainingContractValue)}</strong>
            </small>
          </div>
        </div>

        <div style={{ padding: '14px', borderRadius: '10px', border: '1px solid #bfdbfe', backgroundColor: '#f8fafc' }}>
          <h4 style={{ margin: '0 0 10px', color: '#1e40af', fontSize: '15px', fontWeight: 800 }}>
            🧵 Nguyên Phụ Liệu Theo Hợp Đồng Công Ty
          </h4>
          {parentMaterialSummary.totals.length > 0 ? (
            <>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginBottom: '10px' }}>
                {parentMaterialSummary.totals.map(material => (
                  <span key={`${material.name}-${material.unit}`} style={{ display: 'grid', gap: '3px', padding: '8px 10px', borderRadius: '8px', backgroundColor: '#dbeafe', color: '#1e40af', fontSize: '12px' }}>
                    <strong>Tổng {material.name} cần nhập: {formatNumber(material.quantity)} {material.unit}</strong>
                    <span>Đã nhập {formatNumber(material.imported)} {material.unit}
                      {' · '}Từ Công ty {formatNumber(material.companyIncoming)}
                      {' · '}Mua ngoài {formatNumber(material.outsideIncoming)}
                    </span>
                    <strong style={{
                      color: material.difference < -0.000001 ? '#b91c1c' : material.difference > 0.000001 ? '#b45309' : '#15803d'
                    }}>
                      {material.difference < -0.000001
                        ? `Còn thiếu ${formatNumber(Math.abs(material.difference))} ${material.unit} mới đủ`
                        : material.difference > 0.000001
                          ? `Nhập dư ${formatNumber(material.difference)} ${material.unit}`
                          : 'Đã nhập đủ'}
                    </strong>
                  </span>
                ))}
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '8px' }}>
                {parentMaterialSummary.contractsWithMaterials.map(({ contract, materials }) => (
                  <div key={String(contract.id)} style={{ padding: '10px', borderRadius: '8px', border: '1px solid #e2e8f0', backgroundColor: '#fff' }}>
                    <strong style={{ display: 'block', color: '#1e293b', marginBottom: '5px' }}>
                      {contract.contractNo || '—'} · {contract.productCode || '—'}
                    </strong>
                    {materials.map(material => (
                      <div key={`${material.name}-${material.unit}`} style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', color: '#475569', fontSize: '12px', marginTop: '3px' }}>
                        <span>{material.name}</span>
                        <strong style={{ whiteSpace: 'nowrap', color: '#1d4ed8' }}>Cần {formatNumber(material.quantity)} {material.unit}</strong>
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            </>
          ) : (
            <div style={{ color: '#64748b', fontSize: '13px' }}>Chưa có nguyên phụ liệu được thêm vào hợp đồng Công ty.</div>
          )}
        </div>

        {/* BẢNG CHI TIẾT DOANH THU THEO TỪNG HỢP ĐỒNG */}
        <div>
          <h4 style={{ margin: '8px 0 6px', color: '#0f172a', fontSize: '15px', fontWeight: 700 }}>
            📋 Bảng Chi Tiết Doanh Thu Thực Tế Theo Từng Hợp Đồng
          </h4>
          <div className="w-full overflow-x-auto -webkit-overflow-scrolling-touch my-2 shadow-sm rounded-lg border border-gray-100 erp-table-scroll" style={{ overflowX: 'auto' }}>
            <ExcelExportTable style={{ borderCollapse: 'collapse' }} className="min-w-[850px] divide-y divide-gray-200 text-sm">
              <thead>
                <tr style={{ backgroundColor: '#f8fafc' }}>
                  {['Hợp Đồng / Đối Tác', 'Mã Hàng / Tên Hàng', 'Khung Nhận HĐ Cty', 'Tổng HĐ (Dự kiến)', 'Đơn Giá HĐ', 'Tổng Xuất Cty (Đạt / Loại)', 'Doanh Thu Thực Tế (Đạt)', 'Tiến Độ Xuất'].map(header => (
                    <th key={header} className="whitespace-nowrap" style={{ padding: '9px 10px', color: '#475569', textAlign: header.includes('Giá') || header.includes('Tổng HĐ') || header.includes('Xuất Cty') || header.includes('Doanh Thu') || header.includes('Khung') ? 'right' : 'left', fontSize: '12px' }}>
                      {header}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {realizedRevenueContracts.map(({ contract, contractQuantity, unitPrice, contractTotalAmount, goodQuantity, defectiveQuantity, totalExportQuantity, realizedRevenue, receivedFrames, fulfillmentPercent, exportCount }) => {
                  const unit = contract.unit || 'sản phẩm';
                  return (
                    <tr key={String(contract.id)} style={{ borderTop: '1px solid #e2e8f0' }}>
                      <td className="whitespace-nowrap" style={{ padding: '9px 10px' }}>
                        <strong style={{ color: '#1e293b' }}>{contract.contractNo || '—'}</strong>
                        <div style={{ color: '#64748b', fontSize: '12px' }}>{contract.companyName || contract.company || contract.partner || '—'}</div>
                      </td>
                      <td className="whitespace-nowrap" style={{ padding: '9px 10px' }}>
                        <strong style={{ color: '#1d4ed8' }}>{contract.productCode || '—'}</strong>
                        <div style={{ color: '#475569', fontSize: '12px' }}>{contract.productName || '—'}</div>
                      </td>
                      <td className="whitespace-nowrap" style={{ padding: '9px 10px', textAlign: 'right' }}>
                        <span style={{ fontWeight: 600, color: '#0369a1' }}>{formatNumber(receivedFrames)}</span> / {formatNumber(contractQuantity)} {unit}
                      </td>
                      <td className="whitespace-nowrap" style={{ padding: '9px 10px', textAlign: 'right' }}>
                        <div><strong>{formatNumber(contractQuantity)}</strong> {unit}</div>
                        <small style={{ color: '#64748b' }}>{formatCurrency(contractTotalAmount)}</small>
                      </td>
                      <td className="whitespace-nowrap" style={{ padding: '9px 10px', textAlign: 'right' }}>
                        {formatCurrency(unitPrice)}
                      </td>
                      <td className="whitespace-nowrap" style={{ padding: '9px 10px', textAlign: 'right' }}>
                        <div>
                          <strong style={{ color: totalExportQuantity > 0 ? '#1e293b' : '#64748b' }}>Tổng giao: {formatNumber(totalExportQuantity)} {unit}</strong>
                        </div>
                        <small style={{ display: 'block', color: '#475569' }}>
                          <span style={{ color: '#15803d', fontWeight: 700 }}>{formatNumber(goodQuantity)} đạt</span>
                          {' / '}
                          <span style={{ color: '#b91c1c', fontWeight: 700 }}>{formatNumber(defectiveQuantity)} loại</span>
                        </small>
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
                          <span style={{ fontSize: '11px', fontWeight: 700, color: fulfillmentPercent >= 100 ? '#166534' : '#1e40af' }}>{fulfillmentPercent}%</span>
                        </div>
                      </td>
                    </tr>
                  );
                })}
                {realizedRevenueContracts.length === 0 && (
                  <tr>
                    <td colSpan={8} className="whitespace-nowrap" style={{ padding: '20px', textAlign: 'center', color: '#64748b' }}>
                      Không có hợp đồng công ty để hiển thị.
                    </td>
                  </tr>
                )}
              </tbody>
              {realizedRevenueContracts.length > 0 && (
                <tfoot>
                  <tr style={{ backgroundColor: '#f1f5f9', fontWeight: 800, borderTop: '2px solid #cbd5e1' }}>
                    <td colSpan={3} className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'right', color: '#1e293b' }}>Tổng toàn bộ HĐ CTY:</td>
                    <td className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'right', color: '#1e40af' }}>{formatCurrency(companyContractValue)}</td>
                    <td className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'right' }}>—</td>
                    <td className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'right', color: '#1e293b' }}>
                      <div><strong>Tổng giao: {formatNumber(totalExportQuantity)} sản phẩm</strong></div>
                      <small style={{ color: '#475569' }}>
                        <span style={{ color: '#166534' }}>{formatNumber(totalGoodExportQuantity)} đạt</span>
                        {' / '}
                        <span style={{ color: '#b91c1c' }}>{formatNumber(totalDefectiveExportQuantity)} loại</span>
                      </small>
                    </td>
                    <td className="whitespace-nowrap" style={{ padding: '10px', textAlign: 'right', color: '#166534', fontSize: '15px' }}>{formatCurrency(totalRealizedRevenue)}</td>
                    <td className="whitespace-nowrap" style={{ padding: '10px' }}>—</td>
                  </tr>
                </tfoot>
              )}
            </ExcelExportTable>
          </div>
        </div>
      </section>
    </section>
  );
}
