import ExcelExportTable from './ExcelExportTable';
import { Fragment, useMemo, useState } from 'react';
import { useApp, type ContractItem, type ContractSettlement, type DefectiveGoodsImportSlip, type ExpenseItem, type KnittingExportSlip, type SlipItem } from '../context/AppContext';
import ExpenseAllocationManager from './ExpenseAllocationManager';
import { matchesMonthFilter } from '../utils/listFilters';
import { getCurrentGradedKnittingExportSlips } from '../utils/knittingExportSources';

type ReportTab = 'revenue' | 'expenses' | 'vat';

interface VatInputRow {
  expense: ExpenseItem;
  description: string;
  taxableAmount: number;
  vatRatePercent: number;
  vatAmount: number;
}

interface RevenueContractRow {
  contract: ContractItem;
  quantity: number;
  unitPrice: number;
  grossAmount: number;
  depositAmount: number;
  amount: number;
  latestExportDate: string;
  exports: Array<{ slip: KnittingExportSlip; quantity: number; amount: number }>;
}

interface SettlementRevenueRow {
  contract: ContractItem;
  settlement: ContractSettlement;
}

interface ExpenseLine {
  category: 'Chi phí tổ đan' | 'Chi phí nguyên phụ liệu' | 'Sửa khoán' | 'Chi phí phát sinh';
  categoryLabel: string;
  name: string;
  unit: string;
  date: string;
  amount: number;
  quantity: number;
  note: string;
  reference: string;
  contractId?: string;
}

interface ExpenseGroup {
  category: ExpenseLine['category'];
  categoryLabel: string;
  name: string;
  unit: string;
  amount: number;
  quantity: number;
  notes: Set<string>;
  lineCount: number;
  contractId?: string;
}

const formatCurrency = (amount: number) => `${amount.toLocaleString('vi-VN')} đ`;
const formatNumber = (amount: number) => amount.toLocaleString('vi-VN');
const isInMonth = (date: string | undefined, month: string) => matchesMonthFilter(date, month);
const getCurrentMonth = () => {
  const today = new Date();
  return `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}`;
};
const sumExpenseCategory = (groups: ExpenseGroup[], category: ExpenseGroup['category']) =>
  groups.filter(group => group.category === category).reduce((sum, group) => sum + group.amount, 0);

const findCompanyContract = (
  contracts: ContractItem[],
  slip: KnittingExportSlip
) => contracts.find(contract =>
  contract.contractType !== 'SUB' &&
  (slip.companyBContractId !== undefined
    ? String(contract.id) === String(slip.companyBContractId)
    : String(contract.contractNo || '').trim().toLowerCase() === String(slip.companyBContractNo || '').trim().toLowerCase()) &&
  String(contract.productCode || '').trim().toLowerCase() === String(slip.productCode || '').trim().toLowerCase()
);

const findCompanyContractByReference = (
  contracts: ContractItem[],
  contractNo: string | undefined,
  productCode: string | undefined,
  contractId?: number | string
) => contracts.find(contract =>
  contract.contractType !== 'SUB' &&
  (contractId !== undefined
    ? String(contract.id) === String(contractId)
    : String(contract.contractNo || '').trim().toLowerCase() === String(contractNo || '').trim().toLowerCase()) &&
  (!productCode || String(contract.productCode || '').trim().toLowerCase() === productCode.trim().toLowerCase())
);

const getReceivedDeposit = (contract: ContractItem) => {
  const depositLogs = Array.isArray(contract.depositLogs) ? contract.depositLogs : [];
  const loggedDeposits = depositLogs.reduce((sum, log) => sum + (Number(log.amount) || 0), 0);
  const initialDeposit = contract.initialRequiredDeposit !== undefined
    ? Number(contract.initialRequiredDeposit) || 0
    : Math.max(0, (Number(contract.requiredDeposit) || 0) - loggedDeposits);
  return Math.max(Number(contract.requiredDeposit) || 0, initialDeposit + loggedDeposits);
};

const getRevenueRows = (
  contracts: ContractItem[],
  exports: KnittingExportSlip[],
  month: string
): RevenueContractRow[] => contracts
  .filter(contract => contract.contractType !== 'SUB')
  .flatMap(contract => {
    const contractExports = exports
      .filter(slip =>
        isInMonth(slip.date, month) &&
        String(findCompanyContract(contracts, slip)?.id) === String(contract.id)
      )
      .slice()
      .sort((first, second) =>
        String(first.date).localeCompare(String(second.date)) ||
        String(first.slipNo).localeCompare(String(second.slipNo), 'vi', { numeric: true })
      );
    const unitPrice = Number(contract.unitPrice) || 0;
    const details = contractExports.flatMap(slip => {
      const quantity = Math.max(0, Number(slip.goodContractQuantity) || 0);
      return quantity > 0 ? [{ slip, quantity, amount: quantity * unitPrice }] : [];
    });
    if (details.length === 0) return [];

    const quantity = details.reduce((sum, detail) => sum + detail.quantity, 0);
    const grossAmount = details.reduce((sum, detail) => sum + detail.amount, 0);
    const depositAmount = getReceivedDeposit(contract);

    return [{
      contract,
      quantity,
      unitPrice,
      grossAmount,
      depositAmount,
      amount: grossAmount,
      latestExportDate: String(details[details.length - 1].slip.date || ''),
      exports: details
    }];
  })
  .sort((first, second) => second.latestExportDate.localeCompare(first.latestExportDate));

const getSettlementRows = (
  contracts: ContractItem[],
  month: string
): SettlementRevenueRow[] => contracts
  .filter(contract => contract.contractType !== 'SUB')
  .flatMap(contract => {
    const settlement = contract.completionSettlement;
    if (!settlement || !isInMonth(settlement.settledAt, month) || settlement.settlementAmount <= 0) return [];
    return [{ contract, settlement }];
  })
  .sort((first, second) =>
    second.settlement.settledAt.localeCompare(first.settlement.settledAt) ||
    String(first.contract.contractNo || '').localeCompare(String(second.contract.contractNo || ''), 'vi', { numeric: true })
  );

const getExpenseLines = (
  contracts: ContractItem[],
  knittingExports: KnittingExportSlip[],
  slips: SlipItem[],
  expenses: ExpenseItem[],
  defectiveImports: DefectiveGoodsImportSlip[],
  month: string
): ExpenseLine[] => {
  const receivedLines: ExpenseLine[] = contracts.flatMap(contract =>
    (Array.isArray(contract.receivedGoodsLogs) ? contract.receivedGoodsLogs : [])
      .filter(log => isInMonth(log.receivedDate, month))
      .flatMap(log => {
        const weavingCost = (Number(log.paidAmount) || 0) + (Number(log.deductedDeposit) || 0);
        const materialCost = Number(log.deductedMaterialAmount) || 0;
        if (weavingCost <= 0 && materialCost <= 0) return [];
        const linkedCompanyContracts = Array.from(new Map(knittingExports
          .filter(exportSlip => String(exportSlip.sourceContractId) === String(contract.id))
          .flatMap(exportSlip => {
            const companyContract = findCompanyContract(contracts, exportSlip);
            return companyContract ? [[String(companyContract.id), companyContract] as const] : [];
          })).values());
        const companyContract = linkedCompanyContracts.length === 1 ? linkedCompanyContracts[0] : undefined;
        const source = `${contract.productName || contract.productCode || 'Hàng đan'} · ${contract.craftGroupLeader || 'Tổ đan'}`;
        const reference = `HĐ Tổ Đan ${contract.contractNo || '—'} · phiếu nhận ${log.id}`;
        return [
          ...(weavingCost > 0 ? [{
            category: 'Chi phí tổ đan' as const,
            categoryLabel: 'Chi phí tổ đan',
            name: source,
            unit: contract.unit || '',
            date: log.receivedDate,
            amount: weavingCost,
            quantity: Number(log.quantity) || 0,
            note: log.note?.trim() || 'Đã trả tiền công và trừ tiền cọc',
            reference,
            contractId: companyContract ? String(companyContract.id) : undefined
          }] : []),
          ...(materialCost > 0 ? [{
            category: 'Chi phí nguyên phụ liệu' as const,
            categoryLabel: 'Chi phí nguyên phụ liệu',
            name: `Nguyên phụ liệu đã trừ · ${source}`,
            unit: '',
            date: log.receivedDate,
            amount: materialCost,
            quantity: 0,
            note: log.note?.trim() || 'Số tiền nguyên phụ liệu đã trừ theo phiếu nhận',
            reference,
            contractId: companyContract ? String(companyContract.id) : undefined
          }] : [])
        ];
      })
  );

  const repairLines: ExpenseLine[] = slips
    .filter(slip => slip.type === 'XUAT_SUA_KHOAN' && isInMonth(slip.date, month))
    .flatMap(slip => {
      const lines = Array.isArray(slip.repairLines) ? slip.repairLines : [];
      if (lines.length > 0) {
        return lines.map(line => {
          const sourceImport = defectiveImports.find(item =>
            String(item.id) === String(line.sourceDefectiveGoodsImportSlipId)
          );
          const sourceExport = knittingExports.find(item =>
            String(item.id) === String(line.sourceKnittingExportSlipId)
          );
          const companyContract = sourceImport
            ? findCompanyContractByReference(
              contracts,
              sourceImport.companyBContractNo || sourceImport.parentContractNo,
              sourceImport.productCode,
              sourceImport.companyBContractId
            )
            : sourceExport
              ? findCompanyContract(contracts, sourceExport)
              : undefined;
          return ({
          category: 'Sửa khoán' as const,
          categoryLabel: 'Sửa khoán',
          name: line.productName || line.productCode || 'Sửa khoán',
          unit: 'Cái',
          date: slip.date,
          amount: Number(line.amount) || 0,
          quantity: Number(line.quantity) || 0,
          note: slip.note?.trim() || '',
          reference: slip.slipNo || '',
          contractId: companyContract ? String(companyContract.id) : undefined
          });
        });
      }
      const amount = Number(slip.repairTotal) || 0;
      return amount > 0 ? [{
        category: 'Sửa khoán' as const,
        categoryLabel: 'Sửa khoán',
        name: slip.productName || 'Sửa khoán',
        unit: slip.unit || '',
        date: slip.date,
        amount,
        quantity: Number(slip.quantity) || 0,
        note: slip.note?.trim() || '',
        reference: slip.slipNo || ''
      }] : [];
    });

  const otherExpenseLines: ExpenseLine[] = expenses
    .filter(expense => isInMonth(expense.date, month))
    .flatMap(expense => {
      const items = Array.isArray(expense.items) ? expense.items : [];
      const subtotal = items.reduce((sum, item) => sum + (Number(item.amount) || 0), 0);
      if (items.length > 0) {
        return items.map(item => ({
          category: 'Chi phí phát sinh' as const,
          categoryLabel: expense.category && expense.category !== 'Nhiều khoản chi'
            ? expense.category
            : item.name || expense.expenseName || 'Chi phí phát sinh',
          name: item.name || expense.expenseName || expense.category || 'Khoản chi',
          unit: item.unit || '',
          date: expense.date,
          amount: (Number(item.amount) || 0) + (subtotal > 0
            ? (Number(expense.vatAmount) || 0) * (Number(item.amount) || 0) / subtotal
            : 0),
          quantity: Number(item.quantity) || 0,
          note: [expense.supplierName, expense.note, item.sourceNote].filter(Boolean).join(' · '),
          reference: expense.expenseCode || String(expense.id)
        }));
      }

      const amount = Number(expense.amount) || 0;
      return amount > 0 ? [{
        category: 'Chi phí phát sinh' as const,
        categoryLabel: expense.category && expense.category !== 'Nhiều khoản chi'
          ? expense.category
          : expense.expenseName || 'Chi phí phát sinh',
        name: expense.expenseName || expense.category || expense.note || 'Khoản chi',
        unit: '',
        date: expense.date,
        amount,
        quantity: 0,
        note: [expense.supplierName, expense.note].filter(Boolean).join(' · '),
        reference: expense.expenseCode || String(expense.id)
      }] : [];
    });

  return [...receivedLines, ...repairLines, ...otherExpenseLines]
    .sort((first, second) => second.date.localeCompare(first.date));
};

const cardStyle = {
  padding: '16px',
  border: '1px solid #e2e8f0',
  borderRadius: '9px',
  backgroundColor: '#fff'
} as const;

const cellStyle = {
  padding: '9px 10px',
  borderBottom: '1px solid #e2e8f0',
  textAlign: 'left' as const,
  verticalAlign: 'top' as const
};

export default function TaxExpenseManager() {
  const { contracts = [], knittingExportSlips = [], defectiveGoodsImportSlips = [], slips = [], expenses = [] } = useApp();
  const [activeTab, setActiveTab] = useState<'overview' | 'allocation'>('overview');
  const [reportTab, setReportTab] = useState<ReportTab>('revenue');
  const [month, setMonth] = useState(getCurrentMonth);
  const currentGradedKnittingExportSlips = useMemo(
    () => getCurrentGradedKnittingExportSlips(contracts, slips, knittingExportSlips),
    [contracts, slips, knittingExportSlips]
  );
  const revenueRows = useMemo(
    () => getRevenueRows(contracts, currentGradedKnittingExportSlips, month),
    [contracts, currentGradedKnittingExportSlips, month]
  );
  const settlementRows = useMemo(
    () => getSettlementRows(contracts, month),
    [contracts, month]
  );
  const settlementByContract = useMemo(
    () => new Map(settlementRows.map(row => [String(row.contract.id), row.settlement])),
    [settlementRows]
  );
  const vatOutputRows = revenueRows.map(row => {
    const vatRatePercent = Math.min(100, Math.max(0, Number(row.contract.vatRatePercent) || 0));
    const vatAmount = row.grossAmount * vatRatePercent / 100;
    return {
      ...row,
      vatRatePercent,
      vatAmount,
      paymentAmount: row.grossAmount + vatAmount
    };
  }).filter(row => row.vatAmount > 0);
  const vatInputRows = useMemo<VatInputRow[]>(() => expenses
    .filter(expense => isInMonth(expense.date, month))
    .map(expense => {
      const totalAmount = Number(expense.amount) || 0;
      const vatRatePercent = Math.min(100, Math.max(0, Number(expense.vatRatePercent) || 0));
      const recordedVat = Number(expense.vatAmount) || 0;
      const vatAmount = recordedVat > 0
        ? recordedVat
        : vatRatePercent > 0
          ? totalAmount * vatRatePercent / (100 + vatRatePercent)
          : 0;
      const description = (Array.isArray(expense.items) ? expense.items : [])
        .map(item => `${item.name}${Number(item.quantity) > 0 ? ` (${formatNumber(Number(item.quantity))}${item.unit ? ` ${item.unit}` : ''})` : ''}`)
        .join('; ') || expense.expenseName || expense.category || expense.note || 'Phiếu chi';
      return {
        expense,
        description,
        taxableAmount: Math.max(0, totalAmount - vatAmount),
        vatRatePercent,
        vatAmount
      };
    })
    .filter(row => row.vatAmount > 0)
    .sort((first, second) => String(second.expense.date || '').localeCompare(String(first.expense.date || ''))),
  [expenses, month]);
  const totalOutputVat = vatOutputRows.reduce((sum, row) => sum + row.vatAmount, 0);
  const totalInputVat = vatInputRows.reduce((sum, row) => sum + row.vatAmount, 0);
  const vatBalance = totalOutputVat - totalInputVat;
  const expenseLines = useMemo(
    () => getExpenseLines(contracts, knittingExportSlips, slips, expenses, defectiveGoodsImportSlips, month),
    [contracts, knittingExportSlips, slips, expenses, defectiveGoodsImportSlips, month]
  );
  const expenseGroups = useMemo(() => {
    const groups = new Map<string, ExpenseGroup>();
    expenseLines.forEach(line => {
      const key = `${line.contractId || 'unassigned'}::${line.category}::${line.categoryLabel.trim().toLocaleLowerCase('vi')}::${line.name.trim().toLocaleLowerCase('vi')}::${line.unit}`;
      const group = groups.get(key) || {
        category: line.category,
        categoryLabel: line.categoryLabel,
        name: line.name,
        unit: line.unit,
        amount: 0,
        quantity: 0,
        notes: new Set<string>(),
        lineCount: 0,
        contractId: line.contractId
      };
      group.amount += line.amount;
      group.quantity += line.quantity;
      group.lineCount += 1;
      const note = [line.date, line.reference, line.note].filter(Boolean).join(' · ');
      if (note) group.notes.add(note);
      groups.set(key, group);
    });
    return Array.from(groups.values()).sort((first, second) =>
      first.category.localeCompare(second.category, 'vi') ||
      first.name.localeCompare(second.name, 'vi', { sensitivity: 'base' })
    );
  }, [expenseLines]);
  const totalRevenue = revenueRows.reduce((sum, row) => sum + row.amount, 0);
  const totalGrossRevenue = revenueRows.reduce((sum, row) => sum + row.grossAmount, 0);
  const totalDeposits = revenueRows.reduce((sum, row) => sum + row.depositAmount, 0);
  const totalSettlementReceived = settlementRows.reduce((sum, row) =>
    sum + row.settlement.settlementAmount, 0);
  const totalSettlementForRevenueRows = revenueRows.reduce((sum, row) =>
    sum + (settlementByContract.get(String(row.contract.id))?.settlementAmount || 0), 0);
  const totalExpenses = expenseGroups.reduce((sum, group) => sum + group.amount, 0);
  const profit = totalRevenue - totalExpenses;
  const totalWeavingCosts = sumExpenseCategory(expenseGroups, 'Chi phí tổ đan');
  const totalMaterialCosts = sumExpenseCategory(expenseGroups, 'Chi phí nguyên phụ liệu');
  const totalRelatedCosts = totalExpenses - totalWeavingCosts - totalMaterialCosts;
  const monthlyRealizedRevenue = useMemo(
    () => revenueRows
      .filter(row => row.contract.isLiquidated === true)
      .reduce((sum, row) => sum + row.amount, 0),
    [revenueRows]
  );
  const monthlyOperatingCost = totalExpenses - totalWeavingCosts - totalMaterialCosts;
  const monthlyProfitLoss = monthlyRealizedRevenue - totalExpenses;
  const monthlyNote = monthlyProfitLoss < 0
    ? 'Lỗ — chi phí vượt tiền thực nhận; cần rà soát.'
    : monthlyProfitLoss > 0
      ? 'Lời — tiền thực nhận cao hơn chi phí.'
      : 'Hòa vốn — tiền thực nhận cân bằng chi phí.';
  const contractSummaries = Array.from(new Set([
    ...revenueRows.map(row => String(row.contract.id)),
    ...settlementRows.map(row => String(row.contract.id)),
    ...expenseGroups.flatMap(group => group.contractId ? [group.contractId] : [])
  ])).flatMap(contractId => {
    const contract = contracts.find(item => String(item.id) === contractId);
    if (!contract) return [];
    const revenue = revenueRows.find(row => String(row.contract.id) === contractId);
    const costs = expenseGroups.filter(group => group.contractId === contractId);
    const costTotal = costs.reduce((sum, group) => sum + group.amount, 0);
    return [{
      contract,
      revenue,
      settlement: settlementByContract.get(contractId),
      costs,
      costTotal,
      weavingCost: sumExpenseCategory(costs, 'Chi phí tổ đan'),
      materialCost: sumExpenseCategory(costs, 'Chi phí nguyên phụ liệu'),
      relatedCost: costTotal -
        sumExpenseCategory(costs, 'Chi phí tổ đan') -
        sumExpenseCategory(costs, 'Chi phí nguyên phụ liệu'),
      profit: (revenue?.amount || 0) - costTotal
    }];
  }).sort((first, second) =>
    String(first.contract.contractNo || '').localeCompare(String(second.contract.contractNo || ''), 'vi', { numeric: true })
  );
  const sharedExpenseGroups = expenseGroups.filter(group => !group.contractId);
  const sharedExpenseTotal = sharedExpenseGroups.reduce((sum, group) => sum + group.amount, 0);
  const sharedWeavingCost = sumExpenseCategory(sharedExpenseGroups, 'Chi phí tổ đan');
  const sharedMaterialCost = sumExpenseCategory(sharedExpenseGroups, 'Chi phí nguyên phụ liệu');
  const sharedRelatedCost = sharedExpenseTotal - sharedWeavingCost - sharedMaterialCost;

  return (
    <div style={{ display: 'grid', gap: '16px' }}>
      <header style={{ ...cardStyle, display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
        <div>
          <h2 style={{ margin: 0, color: '#1e293b', fontSize: '20px' }}>📊 Doanh Thu và Chi Phí</h2>
          <p style={{ margin: '5px 0 0', color: '#64748b', fontSize: '13px' }}>Tổng hợp tự động từ hợp đồng, phiếu xuất, phiếu nhận và phiếu chi.</p>
        </div>
        <label style={{ display: 'flex', alignItems: 'center', gap: '8px', color: '#334155', fontSize: '13px', fontWeight: 700 }}>
          Kỳ báo cáo
          <input type="month" value={month} onChange={event => setMonth(event.target.value)} style={{ padding: '8px', border: '1px solid #cbd5e1', borderRadius: '6px', color: '#1e293b' }} />
        </label>
        <button type="button" onClick={() => setMonth(getCurrentMonth())} style={{ padding: '8px 12px', border: '1px solid #cbd5e1', borderRadius: '6px', backgroundColor: '#fff', color: '#334155', fontWeight: 700, cursor: 'pointer' }}>
          Đặt lại
        </button>
      </header>

      <nav aria-label="Doanh thu, chi phí và phân bổ" style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
        {([
          { id: 'overview', label: '📊 Tổng Hợp Doanh Thu & Chi Phí' },
          { id: 'allocation', label: '🧮 Phân Bổ Chi Phí' }
        ] as const).map(tab => (
          <button
            key={tab.id}
            type="button"
            aria-pressed={activeTab === tab.id}
            onClick={() => {
              setActiveTab(tab.id);
            }}
            style={{ padding: '10px 16px', border: 0, borderRadius: '7px', backgroundColor: activeTab === tab.id ? '#1d4ed8' : '#e2e8f0', color: activeTab === tab.id ? '#fff' : '#334155', fontWeight: 800, cursor: 'pointer' }}
          >
            {tab.label}
          </button>
        ))}
      </nav>

      {activeTab === 'allocation' ? <ExpenseAllocationManager /> : (
      <>
      <section aria-label="Tổng hợp kết quả kinh doanh" style={{ ...cardStyle, display: 'grid', gap: '14px', borderColor: '#93c5fd', boxShadow: '0 4px 16px rgba(30, 64, 175, 0.08)' }}>
        <div style={{ display: 'grid', gap: '10px' }}>
          <div>
            <h3 style={{ margin: 0, color: '#1e3a8a', fontSize: '18px' }}>Đối Chiếu Lời / Lỗ Trong Tháng</h3>
            <p style={{ margin: '5px 0 0', color: '#64748b', fontSize: '12px' }}>
              Tiền thực nhận được đối chiếu từ số lượng hàng Đạt hợp lệ nhân đơn giá; chỉ tính hợp đồng đã thanh lý. Chi phí vận hành gồm sửa khoán và các khoản chi phát sinh.
            </p>
          </div>
          <div className="w-full overflow-x-auto -webkit-overflow-scrolling-touch shadow-sm rounded-lg border border-gray-100 erp-table-scroll" style={{ overflowX: 'auto' }}>
            <ExcelExportTable
              aria-label="Đối chiếu lời lỗ theo tháng"
              exportFileName="Doi_chieu_tien_thuc_nhan_chi_phi"
              exportSheetName="Loi_Lo_theo_thang"
              exportFilters={{ Thang: month || 'Tat_ca_thang' }}
              style={{ borderCollapse: 'collapse' }}
              className="min-w-[700px] divide-y divide-gray-200 text-sm"
            >
              <thead>
                <tr style={{ backgroundColor: '#dbeafe', color: '#1e3a8a' }}>
                  {['Tháng', 'Tiền thực nhận theo HĐ (Tháng)', 'Chi phí (Tháng)', 'Lời / Lỗ (Tháng)', 'Ghi chú'].map(label => (
                    <th className="whitespace-nowrap" key={label} style={{ ...cellStyle, fontWeight: 800 }}>{label}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td className="whitespace-nowrap" style={cellStyle}>{month || 'Tất cả kỳ'}</td>
                  <td className="whitespace-nowrap" style={{ ...cellStyle, color: '#166534', fontWeight: 800 }}>{formatCurrency(monthlyRealizedRevenue)}</td>
                  <td className="whitespace-nowrap" style={{ ...cellStyle, color: '#9a3412', fontWeight: 800 }}>{formatCurrency(totalExpenses)}</td>
                  <td className="whitespace-nowrap" style={{
                    ...cellStyle,
                    color: monthlyProfitLoss < 0 ? '#b91c1c' : '#166534',
                    fontWeight: 900
                  }}>
                    {formatCurrency(monthlyProfitLoss)}
                  </td>
                  <td className="whitespace-nowrap" style={{
                    ...cellStyle,
                    color: monthlyProfitLoss < 0 ? '#b91c1c' : '#166534',
                    fontWeight: 800
                  }}>
                    {monthlyNote}
                  </td>
                </tr>
              </tbody>
            </ExcelExportTable>
          </div>
          <small style={{ color: '#64748b' }}>
            Chi phí gồm tổ đan {formatCurrency(totalWeavingCosts)}, nguyên phụ liệu {formatCurrency(totalMaterialCosts)} và vận hành {formatCurrency(monthlyOperatingCost)}.
          </small>
        </div>
        <div>
          <h3 style={{ margin: 0, color: '#1e3a8a', fontSize: '18px' }}>📊 Bảng Tổng Hợp Kết Quả Kinh Doanh</h3>
          <p style={{ margin: '5px 0 0', color: '#64748b', fontSize: '12px' }}>
            Trong kỳ: chi phí tổ đan (đã trả + cọc đã trừ) + nguyên phụ liệu (đã trừ theo phiếu nhận) + chi phí liên quan khác = tổng chi phí. Khoản chưa liên kết được với hợp đồng hiển thị riêng.
          </p>
        </div>
        <div className="w-full overflow-x-auto -webkit-overflow-scrolling-touch my-3 shadow-sm rounded-lg border border-gray-100 erp-table-scroll" style={{ overflowX: 'auto' }}>
          <ExcelExportTable style={{ borderCollapse: 'collapse' }} className="min-w-[800px] divide-y divide-gray-200 text-sm">
            <thead>
              <tr style={{ backgroundColor: '#dbeafe', color: '#1e3a8a' }}>
                {['SỐ HĐ', 'CHI PHÍ', 'DIỄN GIẢI', 'TIỀN CỌC', 'SỐ TIỀN', 'LỢI NHUẬN', 'TẤT TOÁN THỰC NHẬN', 'GHI CHÚ'].map(label => (
                  <th className="whitespace-nowrap" key={label} style={{ ...cellStyle, fontWeight: 800 }}>{label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {contractSummaries.map(({ contract, revenue, settlement, costs, costTotal, weavingCost, materialCost, relatedCost, profit: contractProfit }) => (
                <Fragment key={`contract-${String(contract.id)}`}>
                  <tr style={{ backgroundColor: '#f8fafc', fontWeight: 800 }}>
                    <td className="whitespace-nowrap" style={cellStyle}>{contract.contractNo || '—'}<br /><small>{contract.productCode || ''}</small></td>
                    <td className="whitespace-nowrap" style={cellStyle}>
                      {costTotal > 0 ? (
                        <>
                          <div>Chi phí tổ đan: {formatCurrency(weavingCost)}</div>
                          <div>Chi phí nguyên phụ liệu: {formatCurrency(materialCost)}</div>
                          <strong>Tổng chi phí (tổ đan + nguyên phụ liệu): {formatCurrency(weavingCost + materialCost)}</strong>
                          {relatedCost > 0 && (
                            <>
                              <div>Chi phí liên quan khác: {formatCurrency(relatedCost)}</div>
                              <strong>Tổng chi phí trong kỳ: {formatCurrency(costTotal)}</strong>
                            </>
                          )}
                        </>
                      ) : '—'}
                    </td>
                    <td className="whitespace-nowrap" style={cellStyle}>{contract.productCode || '—'}</td>
                    <td className="whitespace-nowrap" style={cellStyle}>{formatCurrency(revenue?.depositAmount || getReceivedDeposit(contract))}</td>
                    <td className="whitespace-nowrap" style={cellStyle}>{formatCurrency(revenue?.grossAmount || 0)}</td>
                    <td className="whitespace-nowrap" style={{ ...cellStyle, color: contractProfit >= 0 ? '#166534' : '#b91c1c' }}>{formatCurrency(contractProfit)}</td>
                    <td className="whitespace-nowrap" style={{ ...cellStyle, color: settlement ? '#166534' : '#64748b', fontWeight: settlement ? 800 : 400 }}>{formatCurrency(settlement?.settlementAmount || 0)}</td>
                    <td className="whitespace-nowrap" style={cellStyle}>{contract.note?.trim() || (settlement ? `Đã tất toán ngày ${settlement.settledAt}` : revenue ? `Xuất đạt gần nhất ngày ${revenue.latestExportDate}` : 'Chưa phát sinh doanh thu trong kỳ')}</td>
                  </tr>
                  {costs.map(group => (
                    <tr key={`cost-${String(contract.id)}-${group.category}-${group.name}`}>
                      <td className="whitespace-nowrap" style={{ ...cellStyle, paddingLeft: '24px', color: '#64748b' }}>↳</td>
                      <td className="whitespace-nowrap" style={cellStyle}>
                        {group.categoryLabel}<br /><strong>{formatCurrency(group.amount)}</strong>
                        <br /><small style={{ color: '#64748b' }}>{group.lineCount} đợt</small>
                      </td>
                      <td className="whitespace-nowrap" style={cellStyle}>{group.name || contract.productCode || '—'}</td>
                      <td className="whitespace-nowrap" style={cellStyle}>—</td>
                      <td className="whitespace-nowrap" style={cellStyle}>—</td>
                      <td className="whitespace-nowrap" style={cellStyle}>—</td>
                      <td className="whitespace-nowrap" style={cellStyle}>—</td>
                      <td className="whitespace-nowrap" style={{ ...cellStyle, whiteSpace: 'pre-wrap' }}>{Array.from(group.notes).join('\n') || '—'}</td>
                    </tr>
                  ))}
                </Fragment>
              ))}
              {sharedExpenseGroups.length > 0 && (
                <>
                  <tr style={{ backgroundColor: '#fff7ed', fontWeight: 800 }}>
                    <td className="whitespace-nowrap" style={cellStyle}>CHI PHÍ CHUNG</td>
                    <td className="whitespace-nowrap" style={cellStyle}>
                      <div>Chi phí tổ đan: {formatCurrency(sharedWeavingCost)}</div>
                      <div>Chi phí nguyên phụ liệu: {formatCurrency(sharedMaterialCost)}</div>
                      <strong>Tổng chi phí (tổ đan + nguyên phụ liệu): {formatCurrency(sharedWeavingCost + sharedMaterialCost)}</strong>
                      {sharedRelatedCost > 0 && (
                        <>
                          <div>Chi phí liên quan khác: {formatCurrency(sharedRelatedCost)}</div>
                          <strong>Tổng chi phí chung trong kỳ: {formatCurrency(sharedExpenseTotal)}</strong>
                        </>
                      )}
                    </td>
                    <td className="whitespace-nowrap" style={cellStyle}>—</td>
                    <td className="whitespace-nowrap" style={cellStyle}>—</td>
                    <td className="whitespace-nowrap" style={cellStyle}>—</td>
                    <td className="whitespace-nowrap" style={cellStyle}>—</td>
                    <td className="whitespace-nowrap" style={cellStyle}>—</td>
                    <td className="whitespace-nowrap" style={cellStyle}>Không phân bổ vào lợi nhuận hợp đồng</td>
                  </tr>
                  {sharedExpenseGroups.map(group => (
                    <tr key={`shared-${group.category}-${group.name}-${group.unit}`}>
                      <td className="whitespace-nowrap" style={{ ...cellStyle, paddingLeft: '24px', color: '#64748b' }}>↳</td>
                      <td className="whitespace-nowrap" style={cellStyle}>
                        {group.categoryLabel}<br /><strong>{formatCurrency(group.amount)}</strong>
                        <br /><small style={{ color: '#64748b' }}>{group.lineCount} đợt</small>
                      </td>
                      <td className="whitespace-nowrap" style={cellStyle}>{group.name || '—'}</td>
                      <td className="whitespace-nowrap" style={cellStyle}>—</td>
                      <td className="whitespace-nowrap" style={cellStyle}>—</td>
                      <td className="whitespace-nowrap" style={cellStyle}>—</td>
                      <td className="whitespace-nowrap" style={cellStyle}>—</td>
                      <td className="whitespace-nowrap" style={{ ...cellStyle, whiteSpace: 'pre-wrap' }}>{Array.from(group.notes).join('\n') || '—'}</td>
                    </tr>
                  ))}
                </>
              )}
              {contractSummaries.length === 0 && sharedExpenseGroups.length === 0 && (
                <tr><td className="whitespace-nowrap" colSpan={8} style={{ ...cellStyle, padding: '20px', textAlign: 'center', color: '#64748b' }}>Không có doanh thu, tất toán hoặc chi phí trong kỳ này.</td></tr>
              )}
            </tbody>
            {(contractSummaries.length > 0 || sharedExpenseGroups.length > 0) && (
              <tfoot>
                <tr style={{ backgroundColor: '#eff6ff', fontWeight: 800 }}>
                  <td className="whitespace-nowrap" style={cellStyle}>TỔNG CỘNG</td>
                  <td className="whitespace-nowrap" style={cellStyle}>
                    <div>Chi phí tổ đan: {formatCurrency(totalWeavingCosts)}</div>
                    <div>Chi phí nguyên phụ liệu: {formatCurrency(totalMaterialCosts)}</div>
                    <strong>Tổng chi phí (tổ đan + nguyên phụ liệu): {formatCurrency(totalWeavingCosts + totalMaterialCosts)}</strong>
                    {totalRelatedCosts > 0 && (
                      <>
                        <div>Chi phí liên quan khác: {formatCurrency(totalRelatedCosts)}</div>
                        <strong>Tổng chi phí trong kỳ: {formatCurrency(totalExpenses)}</strong>
                      </>
                    )}
                  </td>
                  <td className="whitespace-nowrap" style={cellStyle}>Tổng hợp theo hợp đồng / khoản mục</td>
                  <td className="whitespace-nowrap" style={cellStyle}>{formatCurrency(totalDeposits)}</td>
                  <td className="whitespace-nowrap" style={cellStyle}>{formatCurrency(totalGrossRevenue)}</td>
                  <td className="whitespace-nowrap" style={{ ...cellStyle, color: profit >= 0 ? '#166534' : '#b91c1c' }}>{formatCurrency(profit)}</td>
                  <td className="whitespace-nowrap" style={{ ...cellStyle, color: '#166534' }}>{formatCurrency(totalSettlementReceived)}</td>
                  <td className="whitespace-nowrap" style={cellStyle}>Doanh thu xuất đạt {formatCurrency(totalRevenue)} − tổng chi phí trong kỳ {formatCurrency(totalExpenses)} = lợi nhuận {formatCurrency(profit)}</td>
                </tr>
              </tfoot>
            )}
          </ExcelExportTable>
        </div>
      </section>

      <nav aria-label="Báo cáo doanh thu và chi phí" style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginTop: '4px' }}>
        {([
          { id: 'revenue', label: '📈 Doanh Thu' },
          { id: 'expenses', label: '💸 Chi Phí' },
          { id: 'vat', label: '🧾 Báo Cáo Thuế GTGT' }
        ] as const).map(tab => (
          <button
            key={tab.id}
            type="button"
            aria-pressed={reportTab === tab.id}
            onClick={() => {
              setReportTab(tab.id);
            }}
            style={{ padding: '10px 16px', border: 0, borderRadius: '7px', backgroundColor: reportTab === tab.id ? '#1d4ed8' : '#e2e8f0', color: reportTab === tab.id ? '#fff' : '#334155', fontWeight: 800, cursor: 'pointer' }}
          >
            {tab.label}
          </button>
        ))}
      </nav>

      {reportTab === 'revenue' ? (
        <section style={{ display: 'grid', gap: '14px' }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '12px' }}>
            <article style={{ ...cardStyle, backgroundColor: '#f0fdf4', borderColor: '#bbf7d0' }}>
              <div style={{ color: '#166534', fontSize: '12px', fontWeight: 800 }}>DOANH THU TỪ CÁC ĐỢT XUẤT ĐẠT</div>
              <strong style={{ display: 'block', marginTop: '6px', color: '#166534', fontSize: '22px' }}>{formatCurrency(totalRevenue)}</strong>
            </article>
            <article style={{ ...cardStyle, backgroundColor: '#eff6ff', borderColor: '#bfdbfe' }}>
              <div style={{ color: '#1d4ed8', fontSize: '12px', fontWeight: 800 }}>HỢP ĐỒNG CÓ XUẤT ĐẠT TRONG KỲ</div>
              <strong style={{ display: 'block', marginTop: '6px', color: '#1d4ed8', fontSize: '22px' }}>{formatNumber(revenueRows.length)}</strong>
            </article>
            <article style={{ ...cardStyle, backgroundColor: '#f0fdf4', borderColor: '#bbf7d0' }}>
              <div style={{ color: '#166534', fontSize: '12px', fontWeight: 800 }}>TIỀN TẤT TOÁN THỰC NHẬN TRONG KỲ</div>
              <strong style={{ display: 'block', marginTop: '6px', color: '#166534', fontSize: '22px' }}>{formatCurrency(totalSettlementReceived)}</strong>
            </article>
          </div>

          <article style={cardStyle}>
            <h3 style={{ margin: '0 0 12px', color: '#1e293b', fontSize: '16px' }}>Tổng hợp doanh thu theo hợp đồng</h3>
            <div className="w-full max-w-full overflow-x-auto -webkit-overflow-scrolling-touch my-3 shadow-sm rounded-lg border border-gray-100 erp-table-scroll" style={{ overflowX: 'auto' }}>
              <ExcelExportTable style={{ borderCollapse: 'collapse' }} className="min-w-[800px] w-max divide-y divide-gray-200 text-sm">
                <thead><tr style={{ backgroundColor: '#f1f5f9' }}>
                  {['Hợp đồng Công ty B', 'Công ty / Đối tác', 'Mã hàng', 'Ngày xuất đạt gần nhất', 'Số lượng đạt trong kỳ', 'Đơn giá', 'Tổng doanh thu xuất đạt', 'Tiền cọc', 'Doanh thu thực nhận', 'Tiền tất toán thực nhận'].map(label => <th className="whitespace-nowrap" key={label} style={cellStyle}>{label}</th>)}
                </tr></thead>
                <tbody>
                  {revenueRows.map(({ contract, quantity, unitPrice, grossAmount, depositAmount, amount, latestExportDate }) => (
                    <tr key={String(contract.id)}>
                      <td className="whitespace-nowrap" style={cellStyle}>{contract.contractNo || '—'}</td>
                      <td className="whitespace-nowrap" style={cellStyle}>{contract.companyName || contract.company || contract.partner || '—'}</td>
                      <td className="whitespace-nowrap" style={cellStyle}>{contract.productCode || '—'}</td>
                      <td className="whitespace-nowrap" style={cellStyle}>{latestExportDate}</td>
                      <td className="whitespace-nowrap" style={cellStyle}>{formatNumber(quantity)} {contract.unit || ''}</td>
                      <td className="whitespace-nowrap" style={cellStyle}>{formatCurrency(unitPrice)}</td>
                      <td className="whitespace-nowrap" style={cellStyle}>{formatCurrency(grossAmount)}</td>
                      <td className="whitespace-nowrap" style={cellStyle}>{formatCurrency(depositAmount)}</td>
                      <td className="whitespace-nowrap" style={{ ...cellStyle, color: '#166534', fontWeight: 800 }}>{formatCurrency(amount)}</td>
                      <td className="whitespace-nowrap" style={{ ...cellStyle, color: '#166534', fontWeight: settlementByContract.has(String(contract.id)) ? 800 : 400 }}>
                        {formatCurrency(settlementByContract.get(String(contract.id))?.settlementAmount || 0)}
                      </td>
                    </tr>
                  ))}
                  {revenueRows.length === 0 && <tr><td className="whitespace-nowrap" colSpan={10} style={{ ...cellStyle, padding: '20px', textAlign: 'center', color: '#64748b' }}>Chưa có phiếu xuất hàng đạt trong kỳ này.</td></tr>}
                </tbody>
                {revenueRows.length > 0 && <tfoot><tr style={{ backgroundColor: '#f0fdf4', fontWeight: 800 }}>
                  <td className="whitespace-nowrap" colSpan={6} style={{ ...cellStyle, textAlign: 'right' }}>Tổng</td>
                  <td className="whitespace-nowrap" style={cellStyle}>{formatCurrency(totalGrossRevenue)}</td>
                  <td className="whitespace-nowrap" style={cellStyle}>{formatCurrency(totalDeposits)}</td>
                  <td className="whitespace-nowrap" style={{ ...cellStyle, color: '#166534' }}>{formatCurrency(totalRevenue)}</td>
                  <td className="whitespace-nowrap" style={{ ...cellStyle, color: '#166534' }}>{formatCurrency(totalSettlementForRevenueRows)}</td>
                </tr></tfoot>}
              </ExcelExportTable>
            </div>
          </article>

          <article style={cardStyle}>
            <h3 style={{ margin: '0 0 12px', color: '#1e293b', fontSize: '16px' }}>Chi tiết doanh thu theo các đợt xuất hàng đạt</h3>
            <div className="w-full max-w-full overflow-x-auto -webkit-overflow-scrolling-touch my-3 shadow-sm rounded-lg border border-gray-100 erp-table-scroll" style={{ overflowX: 'auto' }}>
              <ExcelExportTable style={{ borderCollapse: 'collapse' }} className="min-w-[800px] w-max divide-y divide-gray-200 text-sm">
                <thead><tr style={{ backgroundColor: '#f1f5f9' }}>
                  {['Ngày xuất', 'Số phiếu', 'Hợp đồng Công ty B', 'Hợp đồng Công ty A / Tổ đan', 'Mã hàng', 'Số lượng đạt', 'Đơn giá', 'Doanh thu đợt'].map(label => <th className="whitespace-nowrap" key={label} style={cellStyle}>{label}</th>)}
                </tr></thead>
                <tbody>
                  {revenueRows.flatMap(row => row.exports.map(({ slip, quantity, amount }) => (
                    <tr key={`${String(row.contract.id)}-${String(slip.id)}`}>
                      <td className="whitespace-nowrap" style={cellStyle}>{slip.date}</td>
                      <td className="whitespace-nowrap" style={cellStyle}>{slip.slipNo}</td>
                      <td className="whitespace-nowrap" style={cellStyle}>{row.contract.contractNo || slip.companyBContractNo || '—'}</td>
                      <td className="whitespace-nowrap" style={cellStyle}>{slip.parentContractNo || slip.sourceContractNo || '—'}</td>
                      <td className="whitespace-nowrap" style={cellStyle}>{slip.productCode}</td>
                      <td className="whitespace-nowrap" style={cellStyle}>{formatNumber(quantity)} {slip.unit}</td>
                      <td className="whitespace-nowrap" style={cellStyle}>{formatCurrency(row.unitPrice)}</td>
                      <td className="whitespace-nowrap" style={{ ...cellStyle, fontWeight: 700 }}>{formatCurrency(amount)}</td>
                    </tr>
                  )))}
                  {revenueRows.length === 0 && <tr><td className="whitespace-nowrap" colSpan={8} style={{ ...cellStyle, padding: '20px', textAlign: 'center', color: '#64748b' }}>Chưa có chi tiết doanh thu trong kỳ này.</td></tr>}
                </tbody>
              </ExcelExportTable>
            </div>
          </article>

          <article style={cardStyle}>
            <h3 style={{ margin: '0 0 5px', color: '#1e293b', fontSize: '16px' }}>Chi tiết tiền tất toán HĐ CTY trong kỳ</h3>
            <p style={{ margin: '0 0 12px', color: '#64748b', fontSize: '12px' }}>
              Chỉ cộng khoản tất toán vào tổng thực thu tại đây; tiền cọc đã nhận được giữ riêng, không cộng lặp.
            </p>
            <div className="w-full max-w-full overflow-x-auto -webkit-overflow-scrolling-touch my-3 shadow-sm rounded-lg border border-gray-100 erp-table-scroll" style={{ overflowX: 'auto' }}>
              <ExcelExportTable style={{ borderCollapse: 'collapse' }} className="min-w-[1000px] w-max divide-y divide-gray-200 text-sm">
                <thead><tr style={{ backgroundColor: '#f1f5f9' }}>
                  {['Ngày tất toán', 'Số HĐ CTY', 'Công ty', 'Mã hàng', 'Tiền cọc đã nhận', 'Tiền tất toán thực nhận', 'Tổng tiền thực nhận', 'Giá trị hàng Đạt (gồm VAT)', 'Chênh lệch đối soát', 'Ghi chú'].map(label => (
                    <th className="whitespace-nowrap" key={label} style={cellStyle}>{label}</th>
                  ))}
                </tr></thead>
                <tbody>
                  {settlementRows.map(({ contract, settlement }) => (
                    <tr key={`settlement-${String(contract.id)}`}>
                      <td className="whitespace-nowrap" style={cellStyle}>{settlement.settledAt}</td>
                      <td className="whitespace-nowrap" style={cellStyle}>{contract.contractNo || '—'}</td>
                      <td className="whitespace-nowrap" style={cellStyle}>{contract.companyName || contract.company || contract.partner || '—'}</td>
                      <td className="whitespace-nowrap" style={cellStyle}>{contract.productCode || '—'}</td>
                      <td className="whitespace-nowrap" style={cellStyle}>{formatCurrency(settlement.depositAmount)}</td>
                      <td className="whitespace-nowrap" style={{ ...cellStyle, color: '#166534', fontWeight: 800 }}>{formatCurrency(settlement.settlementAmount)}</td>
                      <td className="whitespace-nowrap" style={cellStyle}>{formatCurrency(settlement.totalReceived)}</td>
                      <td className="whitespace-nowrap" style={cellStyle}>{formatCurrency(settlement.acceptedGoodsValue)}</td>
                      <td className="whitespace-nowrap" style={{ ...cellStyle, color: settlement.discrepancy < 0 ? '#b91c1c' : '#166534', fontWeight: 800 }}>{formatCurrency(settlement.discrepancy)}</td>
                      <td className="whitespace-nowrap" style={{ ...cellStyle, whiteSpace: 'pre-wrap' }}>{settlement.note || '—'}</td>
                    </tr>
                  ))}
                  {settlementRows.length === 0 && (
                    <tr>
                      <td className="whitespace-nowrap" colSpan={10} style={{ ...cellStyle, padding: '20px', textAlign: 'center', color: '#64748b' }}>
                        Chưa có khoản tất toán hợp đồng trong kỳ này.
                      </td>
                    </tr>
                  )}
                </tbody>
                {settlementRows.length > 0 && (
                  <tfoot><tr style={{ backgroundColor: '#f0fdf4', fontWeight: 800 }}>
                    <td className="whitespace-nowrap" colSpan={4} style={{ ...cellStyle, textAlign: 'right' }}>Tổng tiền tất toán</td>
                    <td className="whitespace-nowrap" style={cellStyle}>—</td>
                    <td className="whitespace-nowrap" style={{ ...cellStyle, color: '#166534' }}>{formatCurrency(totalSettlementReceived)}</td>
                    <td className="whitespace-nowrap" colSpan={4} style={cellStyle}>Tiền cọc được giữ riêng, không cộng vào tổng này.</td>
                  </tr></tfoot>
                )}
              </ExcelExportTable>
            </div>
          </article>
        </section>
      ) : reportTab === 'expenses' ? (
        <section style={{ display: 'grid', gap: '14px' }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '12px' }}>
            <article style={{ ...cardStyle, backgroundColor: '#fff7ed', borderColor: '#fed7aa' }}>
              <div style={{ color: '#9a3412', fontSize: '12px', fontWeight: 800 }}>TỔNG CHI PHÍ TRONG KỲ</div>
              <strong style={{ display: 'block', marginTop: '6px', color: '#9a3412', fontSize: '22px' }}>{formatCurrency(totalExpenses)}</strong>
            </article>
            {(['Chi phí tổ đan', 'Chi phí nguyên phụ liệu', 'Sửa khoán', 'Chi phí phát sinh'] as const).map(category => (
              <article key={category} style={cardStyle}>
                <div style={{ color: '#475569', fontSize: '12px', fontWeight: 800 }}>{category.toLocaleUpperCase('vi')}</div>
                <strong style={{ display: 'block', marginTop: '6px', color: '#1e293b', fontSize: '18px' }}>
                  {formatCurrency(expenseLines.filter(line => line.category === category).reduce((sum, line) => sum + line.amount, 0))}
                </strong>
              </article>
            ))}
          </div>

          <article style={cardStyle}>
            <h3 style={{ margin: '0 0 12px', color: '#1e293b', fontSize: '16px' }}>Chi phí tổng hợp theo mặt hàng / khoản mục</h3>
            <div className="w-full overflow-x-auto -webkit-overflow-scrolling-touch my-3 shadow-sm rounded-lg border border-gray-100 erp-table-scroll" style={{ overflowX: 'auto' }}>
              <ExcelExportTable style={{ borderCollapse: 'collapse' }} className="min-w-[800px] divide-y divide-gray-200 text-sm">
                <thead><tr style={{ backgroundColor: '#f1f5f9' }}>
                  {['Nhóm chi phí', 'Mặt hàng / Khoản mục', 'Tổng số lượng', 'Số đợt', 'Tổng tiền trong kỳ', 'Ghi chú tổng hợp các đợt'].map(label => <th className="whitespace-nowrap" key={label} style={cellStyle}>{label}</th>)}
                </tr></thead>
                <tbody>
                  {expenseGroups.map(group => (
                    <tr key={`${group.category}-${group.name}-${group.unit}`}>
                      <td className="whitespace-nowrap" style={cellStyle}>{group.category}</td>
                      <td className="whitespace-nowrap" style={cellStyle}>{group.name}{group.unit ? ` (${group.unit})` : ''}</td>
                      <td className="whitespace-nowrap" style={cellStyle}>{group.quantity > 0 ? formatNumber(group.quantity) : '—'}</td>
                      <td className="whitespace-nowrap" style={cellStyle}>{group.lineCount}</td>
                      <td className="whitespace-nowrap" style={{ ...cellStyle, fontWeight: 800 }}>{formatCurrency(group.amount)}</td>
                      <td className="whitespace-nowrap" style={{ ...cellStyle, whiteSpace: 'pre-wrap' }}>{Array.from(group.notes).join('\n') || '—'}</td>
                    </tr>
                  ))}
                  {expenseGroups.length === 0 && <tr><td className="whitespace-nowrap" colSpan={6} style={{ ...cellStyle, padding: '20px', textAlign: 'center', color: '#64748b' }}>Không có chi phí trong kỳ này.</td></tr>}
                </tbody>
                {expenseGroups.length > 0 && <tfoot><tr style={{ backgroundColor: '#fff7ed', fontWeight: 800 }}>
                  <td className="whitespace-nowrap" colSpan={4} style={{ ...cellStyle, textAlign: 'right' }}>Tổng chi phí</td>
                  <td className="whitespace-nowrap" style={cellStyle}>{formatCurrency(totalExpenses)}</td>
                  <td className="whitespace-nowrap" style={cellStyle} />
                </tr></tfoot>}
              </ExcelExportTable>
            </div>
          </article>

          <article style={cardStyle}>
            <h3 style={{ margin: '0 0 12px', color: '#1e293b', fontSize: '16px' }}>Chi tiết phát sinh theo ngày</h3>
            <div className="w-full overflow-x-auto -webkit-overflow-scrolling-touch my-3 shadow-sm rounded-lg border border-gray-100 erp-table-scroll" style={{ overflowX: 'auto' }}>
              <ExcelExportTable style={{ borderCollapse: 'collapse' }} className="min-w-[800px] divide-y divide-gray-200 text-sm">
                <thead><tr style={{ backgroundColor: '#f1f5f9' }}>
                  {['Ngày', 'Nhóm chi phí', 'Mặt hàng / Khoản mục', 'Số lượng', 'Số tiền', 'Số phiếu / Ghi chú'].map(label => <th className="whitespace-nowrap" key={label} style={cellStyle}>{label}</th>)}
                </tr></thead>
                <tbody>
                  {expenseLines.map((line, index) => (
                    <tr key={`${line.category}-${line.reference}-${line.name}-${index}`}>
                      <td className="whitespace-nowrap" style={cellStyle}>{line.date}</td>
                      <td className="whitespace-nowrap" style={cellStyle}>{line.category}</td>
                      <td className="whitespace-nowrap" style={cellStyle}>{line.name}</td>
                      <td className="whitespace-nowrap" style={cellStyle}>{line.quantity > 0 ? `${formatNumber(line.quantity)} ${line.unit}` : '—'}</td>
                      <td className="whitespace-nowrap" style={cellStyle}>{formatCurrency(line.amount)}</td>
                      <td className="whitespace-nowrap" style={cellStyle}>{[line.reference, line.note].filter(Boolean).join(' · ') || '—'}</td>
                    </tr>
                  ))}
                  {expenseLines.length === 0 && <tr><td className="whitespace-nowrap" colSpan={6} style={{ ...cellStyle, padding: '20px', textAlign: 'center', color: '#64748b' }}>Chưa có chi tiết chi phí trong kỳ này.</td></tr>}
                </tbody>
              </ExcelExportTable>
            </div>
          </article>
        </section>
      ) : (
        <section aria-label="Báo cáo Thuế GTGT" style={{ display: 'grid', gap: '14px' }}>
          <div style={{ ...cardStyle, backgroundColor: '#f8fafc', color: '#475569', fontSize: '12px' }}>
            Kỳ báo cáo: <strong>{month}</strong>. Thuế đầu ra lấy theo doanh thu hợp đồng đã hoàn thành và thuế suất khai báo trên HĐ Cty; hợp đồng chưa khai thuế suất được tính 0%. Thuế đầu vào lấy từ phiếu chi trong kỳ.
          </div>

          {vatOutputRows.length > 0 && <article style={cardStyle}>
            <h3 style={{ margin: '0 0 12px', color: '#1e3a8a', fontSize: '16px' }}>1. Thuế GTGT Đầu Ra</h3>
            <div className="w-full overflow-x-auto -webkit-overflow-scrolling-touch my-3 shadow-sm rounded-lg border border-gray-100 erp-table-scroll" style={{ overflowX: 'auto' }}>
              <ExcelExportTable style={{ borderCollapse: 'collapse' }} className="min-w-[800px] divide-y divide-gray-200 text-sm">
                <thead><tr style={{ backgroundColor: '#dbeafe' }}>
                  {['Số chứng từ / HĐ', 'Tên đối tác', 'Doanh số chưa thuế', 'Tỷ lệ % thuế GTGT', 'Tiền thuế GTGT đầu ra', 'Tổng cộng tiền thanh toán'].map(label => (
                    <th className="whitespace-nowrap" key={label} style={{ ...cellStyle, fontWeight: 800 }}>{label}</th>
                  ))}
                </tr></thead>
                <tbody>
                  {vatOutputRows.map(row => (
                    <tr key={String(row.contract.id)}>
                      <td className="whitespace-nowrap" style={cellStyle}>{row.contract.contractNo || '—'}</td>
                      <td className="whitespace-nowrap" style={cellStyle}>{row.contract.companyName || row.contract.company || row.contract.partner || '—'}</td>
                      <td className="whitespace-nowrap" style={cellStyle}>{formatCurrency(row.grossAmount)}</td>
                      <td className="whitespace-nowrap" style={cellStyle}>{formatNumber(row.vatRatePercent)}%</td>
                      <td className="whitespace-nowrap" style={cellStyle}>{formatCurrency(row.vatAmount)}</td>
                      <td className="whitespace-nowrap" style={{ ...cellStyle, fontWeight: 800 }}>{formatCurrency(row.paymentAmount)}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot><tr style={{ backgroundColor: '#eff6ff', fontWeight: 800 }}>
                  <td className="whitespace-nowrap" colSpan={2} style={{ ...cellStyle, textAlign: 'right' }}>Tổng cộng</td>
                  <td className="whitespace-nowrap" style={cellStyle}>{formatCurrency(vatOutputRows.reduce((sum, row) => sum + row.grossAmount, 0))}</td>
                  <td className="whitespace-nowrap" style={cellStyle}>—</td>
                  <td className="whitespace-nowrap" style={cellStyle}>{formatCurrency(totalOutputVat)}</td>
                  <td className="whitespace-nowrap" style={cellStyle}>{formatCurrency(vatOutputRows.reduce((sum, row) => sum + row.paymentAmount, 0))}</td>
                </tr></tfoot>
              </ExcelExportTable>
            </div>
          </article>}

          {vatInputRows.length > 0 && <article style={cardStyle}>
            <h3 style={{ margin: '0 0 12px', color: '#166534', fontSize: '16px' }}>2. Thuế GTGT Đầu Vào</h3>
            <div className="w-full overflow-x-auto -webkit-overflow-scrolling-touch my-3 shadow-sm rounded-lg border border-gray-100 erp-table-scroll" style={{ overflowX: 'auto' }}>
              <ExcelExportTable style={{ borderCollapse: 'collapse' }} className="min-w-[800px] divide-y divide-gray-200 text-sm">
                <thead><tr style={{ backgroundColor: '#dcfce7' }}>
                  {['Ngày tháng', 'Nội dung chi', 'Số tiền trước thuế', '% Thuế GTGT', 'Số tiền thuế GTGT đầu vào'].map(label => (
                    <th className="whitespace-nowrap" key={label} style={{ ...cellStyle, fontWeight: 800 }}>{label}</th>
                  ))}
                </tr></thead>
                <tbody>
                  {vatInputRows.map(({ expense, description, taxableAmount, vatRatePercent, vatAmount }) => (
                    <tr key={String(expense.id)}>
                      <td className="whitespace-nowrap" style={cellStyle}>{expense.date || '—'}</td>
                      <td className="whitespace-nowrap" style={cellStyle}>{description}</td>
                      <td className="whitespace-nowrap" style={cellStyle}>{formatCurrency(taxableAmount)}</td>
                      <td className="whitespace-nowrap" style={cellStyle}>{formatNumber(vatRatePercent)}%</td>
                      <td className="whitespace-nowrap" style={cellStyle}>{formatCurrency(vatAmount)}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot><tr style={{ backgroundColor: '#f0fdf4', fontWeight: 800 }}>
                  <td className="whitespace-nowrap" colSpan={2} style={{ ...cellStyle, textAlign: 'right' }}>Tổng cộng</td>
                  <td className="whitespace-nowrap" style={cellStyle}>{formatCurrency(vatInputRows.reduce((sum, row) => sum + row.taxableAmount, 0))}</td>
                  <td className="whitespace-nowrap" style={cellStyle}>—</td>
                  <td className="whitespace-nowrap" style={cellStyle}>{formatCurrency(totalInputVat)}</td>
                </tr></tfoot>
              </ExcelExportTable>
            </div>
          </article>}

          {(vatOutputRows.length > 0 || vatInputRows.length > 0) ? (
          <article style={{ ...cardStyle, borderColor: vatBalance > 0 ? '#fca5a5' : '#86efac', backgroundColor: vatBalance > 0 ? '#fff7f7' : '#f0fdf4' }}>
            <h3 style={{ margin: '0 0 12px', color: '#1e293b', fontSize: '16px' }}>3. Tổng Hợp &amp; Đối Trừ Thuế GTGT</h3>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '12px' }}>
              <div>
                <div style={{ color: '#1d4ed8', fontSize: '12px', fontWeight: 800 }}>TỔNG THUẾ GTGT ĐẦU RA</div>
                <strong style={{ display: 'block', marginTop: '5px', color: '#1d4ed8', fontSize: '20px' }}>{formatCurrency(totalOutputVat)}</strong>
              </div>
              <div>
                <div style={{ color: '#15803d', fontSize: '12px', fontWeight: 800 }}>TỔNG THUẾ GTGT ĐẦU VÀO ĐƯỢC KHẤU TRỪ</div>
                <strong style={{ display: 'block', marginTop: '5px', color: '#15803d', fontSize: '20px' }}>{formatCurrency(totalInputVat)}</strong>
              </div>
              <div>
                <div style={{ color: vatBalance > 0 ? '#b91c1c' : '#15803d', fontSize: '12px', fontWeight: 800 }}>
                  {vatBalance > 0 ? 'THUẾ GTGT PHẢI NỘP' : vatBalance < 0 ? 'THUẾ GTGT CÒN ĐƯỢC KHẤU TRỪ KỲ TỚI' : 'THUẾ GTGT CÂN BẰNG'}
                </div>
                <strong style={{ display: 'block', marginTop: '5px', color: vatBalance > 0 ? '#b91c1c' : '#15803d', fontSize: '20px' }}>
                  {formatCurrency(Math.abs(vatBalance))}
                </strong>
              </div>
            </div>
          </article>
          ) : (
            <div style={{ ...cardStyle, color: '#64748b', fontSize: '13px' }}>Kỳ này chưa phát sinh thuế GTGT đầu ra hoặc đầu vào.</div>
          )}
        </section>
      )}
      </>
      )}
    </div>
  );
}
