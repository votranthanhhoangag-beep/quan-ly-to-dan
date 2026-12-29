import ExcelExportTable from './ExcelExportTable';
import { useMemo, useRef, useState } from 'react';
import type { CategoryItem, ContractItem, ExpenseItem, SlipItem } from '../context/AppContext';
import { useApp } from '../context/AppContext';
import { exportTableToExcel } from '../utils/exportExcel';
import { matchesDateRange, normalizeFilterDate, normalizeFilterText } from '../utils/listFilters';

type MaterialLine = {
  materialId?: number | string;
  materialCode?: string;
  materialName?: string;
  quantity?: number;
  unit?: string;
  unitPrice?: number;
  amount?: number;
};

type Movement = {
  key: string;
  name: string;
  code: string;
  unit: string;
  date: string;
  quantity: number;
  unitPrice: number;
  amount: number;
  direction: 'in' | 'out';
  source: string;
  reference: string;
  legacyUndated?: boolean;
};

type MaterialSummary = {
  key: string;
  name: string;
  code: string;
  unit: string;
  opening: number;
  incoming: number;
  outgoing: number;
  closing: number;
  averagePrice: number;
  highestPurchasePrice: number;
  outgoingValue: number;
  closingValue: number;
  notes: string[];
};

const normalizeMaterialIdentity = (value: unknown) =>
  String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9]/g, '').toLowerCase();

const findCatalogMaterial = (line: MaterialLine, materials: CategoryItem[]) => {
  const safeMaterials = Array.isArray(materials) ? materials : [];
  if (line.materialId !== undefined && line.materialId !== null) {
    const byId = safeMaterials.find(material => String(material.id) === String(line.materialId));
    if (byId) return byId;
  }
  const code = normalizeMaterialIdentity(line.materialCode);
  if (code) {
    const byCode = safeMaterials.find(material => normalizeMaterialIdentity(material.code) === code);
    if (byCode) return byCode;
  }
  const name = normalizeMaterialIdentity(line.materialName);
  if (!name) return undefined;
  const exactMatch = safeMaterials.find(material => normalizeMaterialIdentity(material.name) === name);
  if (exactMatch) return exactMatch;
  const nameMatches = safeMaterials.filter(material => {
    const catalogName = normalizeMaterialIdentity(material.name);
    return catalogName.length >= 3 && name.includes(catalogName);
  });
  return nameMatches.length === 1 ? nameMatches[0] : undefined;
};

const getMaterialKey = (line: MaterialLine, materials: CategoryItem[]) => {
  const catalogMaterial = findCatalogMaterial(line, materials);
  if (catalogMaterial) return `id:${catalogMaterial.id}`;
  if (line.materialId !== undefined && line.materialId !== null) return `id:${line.materialId}`;
  const code = String(line.materialCode || '').trim().toLocaleLowerCase('vi');
  if (code) return `code:${code}`;
  return `name:${String(line.materialName || '').trim().toLocaleLowerCase('vi')}`;
};

const formatNumber = (value: number) => value.toLocaleString('vi-VN', { maximumFractionDigits: 2 });
const formatCurrency = (value: number) => `${Math.round(value).toLocaleString('vi-VN')} đ`;

export default function MaterialStockReport() {
  const { materials: materialsData, slips = [], contracts = [], expenses = [] } = useApp();
  const materials = useMemo(
    () => Array.isArray(materialsData) ? materialsData : [],
    [materialsData]
  );
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [productCodeFilter, setProductCodeFilter] = useState('');
  const stockTableRef = useRef<HTMLTableElement | null>(null);

  const rows = useMemo(() => {
    const movements: Movement[] = [];
    const addLines = (
      lines: MaterialLine[] | undefined,
      direction: Movement['direction'],
      date: unknown,
      source: string,
      reference: string,
      legacyUndated = false
    ) => {
      if (!Array.isArray(lines)) return;
      lines.forEach(line => {
        const quantity = Number(line.quantity) || 0;
        const catalogMaterial = findCatalogMaterial(line, materials);
        const name = String(line.materialName || catalogMaterial?.name || '').trim();
        if (quantity <= 0 || !name) return;
        const amount = Number(line.amount) > 0
          ? Number(line.amount)
          : quantity * (Number(line.unitPrice) || 0);
        movements.push({
          key: getMaterialKey(line, materials),
          name,
          code: String(catalogMaterial?.code || line.materialCode || ''),
          unit: String(line.unit || catalogMaterial?.unit || ''),
          date: normalizeFilterDate(date),
          quantity,
          unitPrice: amount > 0 ? amount / quantity : Number(line.unitPrice) || 0,
          amount,
          direction,
          source,
          reference,
          legacyUndated
        });
      });
    };

    (slips as SlipItem[]).forEach(slip => {
      const type = String(slip.type || '').toUpperCase();
      const reference = String(slip.slipNo || '');
      const isCompanyReceipt = type === 'NK' || type === 'NHAP' ||
        (type === 'NK_KHUNG' &&
          !slip.sourceContractId &&
          !slip.sourceReturnSlipId &&
          !slip.craftGroupLeader);
      if (isCompanyReceipt) {
        const supplier = String(slip.partnerName || slip.partner || 'Nhà cung cấp');
        addLines(
          slip.accompanyingMaterials as MaterialLine[] | undefined,
          'in',
          slip.date,
          `Nhập kho Cty B (${supplier})`,
          reference
        );
      }
      if (type === 'XUAT_SUA_KHOAN') {
        addLines(slip.accompanyingMaterials as MaterialLine[] | undefined, 'out', slip.date, 'Xuất sửa khoán', reference);
      }
    });

    (contracts as ContractItem[]).forEach(contract => {
      if (contract.contractType !== 'SUB') return;
      const hasIssueDate = Boolean(contract.accompanyingMaterialsIssuedDate);
      addLines(
        contract.accompanyingMaterials,
        'out',
        contract.accompanyingMaterialsIssuedDate,
        'Cấp phát tổ đan',
        String(contract.contractNo || contract.productCode || ''),
        !hasIssueDate
      );
    });

    (expenses as ExpenseItem[]).forEach(expense => {
      if (!Array.isArray(expense.items)) return;
      expense.items.forEach(item => {
        const itemName = String(item.name || '').trim();
        const sourceType = String(item.sourceType || '');
        const catalogMaterial = findCatalogMaterial({
          materialCode: item.sourceCode,
          materialName: itemName
        }, materials);
        const name = itemName || String(catalogMaterial?.name || '').trim();
        const isMaterialCode = Boolean(item.sourceCode && materials.some(material =>
          normalizeMaterialIdentity(material.code) === normalizeMaterialIdentity(item.sourceCode)
        ));
        const isRawMaterial = sourceType === 'Nguyên liệu' ||
          isMaterialCode ||
          (sourceType !== 'Sản phẩm' && Boolean(catalogMaterial));
        if (!isRawMaterial) return;

        const quantity = Number(item.quantity) || 0;
        if (quantity <= 0 || !name) return;
        const amount = Number(item.amount) || quantity * (Number(item.unitPrice) || 0);
        addLines([{
          materialId: catalogMaterial?.id,
          materialCode: item.sourceCode || catalogMaterial?.code || '',
          materialName: name,
          quantity,
          unit: item.unit || catalogMaterial?.unit || '',
          unitPrice: Number(item.unitPrice) || (amount / quantity),
          amount
        }], 'in', expense.date, `Mua qua Phiếu Chi (${expense.supplierName || expense.handler || 'Nhà cung cấp'})`, String(expense.expenseCode || expense.id));
      });
    });

    const periodStart = normalizeFilterDate(startDate);
    const periodEnd = normalizeFilterDate(endDate);
    const purchaseMovements = movements.filter(movement =>
      movement.direction === 'in' &&
      movement.date &&
      matchesDateRange(movement.date, '', periodEnd)
    );
    const materialKeys = new Set<string>([
      ...(materials || []).map((material: CategoryItem) => `id:${material.id}`),
      ...movements.map(movement => movement.key)
    ]);

    return Array.from(materialKeys).map(key => {
      const catalogMaterial = (materials || []).find(material => `id:${material.id}` === key);
      const materialMovements = movements.filter(movement => movement.key === key);
      const purchases = purchaseMovements.filter(movement => movement.key === key);
      const currentMovements = materialMovements.filter(movement =>
        movement.date && matchesDateRange(movement.date, periodStart, periodEnd)
      );
      const openingMovements = materialMovements.filter(movement =>
        movement.legacyUndated || (movement.date && movement.date < periodStart)
      );
      const opening = openingMovements.reduce(
        (sum, movement) => sum + (movement.direction === 'in' ? movement.quantity : -movement.quantity),
        0
      );
      const incoming = currentMovements
        .filter(movement => movement.direction === 'in')
        .reduce((sum, movement) => sum + movement.quantity, 0);
      const outgoingMovements = currentMovements.filter(movement => movement.direction === 'out');
      const outgoing = outgoingMovements.reduce((sum, movement) => sum + movement.quantity, 0);
      const closing = opening + incoming - outgoing;
      const pricedPurchases = purchases.filter(movement => movement.amount > 0 && movement.quantity > 0);
      const purchaseQuantity = pricedPurchases.reduce((sum, movement) => sum + movement.quantity, 0);
      const purchaseValue = pricedPurchases.reduce((sum, movement) => sum + movement.amount, 0);
      const averagePrice = purchaseQuantity > 0 ? purchaseValue / purchaseQuantity : 0;
      const highestPurchasePrice = pricedPurchases.reduce(
        (highest, movement) => Math.max(highest, movement.unitPrice),
        0
      );
      const outgoingValue = outgoingMovements.reduce((sum, movement) => {
        const purchasesByIssueDate = pricedPurchases.filter(purchase =>
          purchase.date <= movement.date
        );
        const issuePrice = purchasesByIssueDate.reduce(
          (highest, purchase) => Math.max(highest, purchase.unitPrice),
          0
        );
        return sum + movement.quantity * issuePrice;
      }, 0);
      const purchasesBySupplier = new Map<string, { name: string; entries: string[] }>();
      currentMovements
        .filter(movement => movement.direction === 'in')
        .forEach(movement => {
          const supplier = movement.source.match(/\(([^()]*)\)\s*$/)?.[1]?.trim() || 'Không rõ';
          const supplierKey = supplier.toLocaleLowerCase('vi');
          const unit = movement.unit ? `/${movement.unit}` : '';
          const quantityUnit = movement.unit ? ` ${movement.unit}` : '';
          const purchase = purchasesBySupplier.get(supplierKey) || { name: supplier, entries: [] };
          purchase.entries.push(
            `${formatCurrency(movement.unitPrice)}${unit} (+${formatNumber(movement.quantity)}${quantityUnit})`
          );
          purchasesBySupplier.set(supplierKey, purchase);
        });
      const notes = [
        ...Array.from(purchasesBySupplier.values(), purchase =>
          `NCC: ${purchase.name} · ${purchase.entries.join('; ')}`
        ),
        ...outgoingMovements.map(movement =>
          `${movement.source}: -${formatNumber(movement.quantity)}${movement.unit ? ` ${movement.unit}` : ''}`
        )
      ];
      if (outgoing > 0) {
        notes.push(`Xuất tính theo giá nhập cao nhất; thành tiền xuất kỳ: ${formatCurrency(outgoingValue)}`);
      }
      const firstMovement = materialMovements[0];
      return {
        key,
        name: catalogMaterial?.name || firstMovement?.name || 'Nguyên phụ liệu',
        code: catalogMaterial?.code || firstMovement?.code || '',
        unit: catalogMaterial?.unit || firstMovement?.unit || '',
        opening,
        incoming,
        outgoing,
        closing,
        averagePrice,
        highestPurchasePrice,
        outgoingValue,
        closingValue: closing * averagePrice,
        notes
      } satisfies MaterialSummary;
    }).sort((a, b) => a.name.localeCompare(b.name, 'vi'));
  }, [contracts, endDate, expenses, materials, slips, startDate]);

  const normalizedProductCode = normalizeFilterText(productCodeFilter);
  const filteredRows = rows.filter(row =>
    normalizeFilterText(row.code).includes(normalizedProductCode)
  );
  const displayedRows = filteredRows.filter(row =>
    [row.opening, row.incoming, row.outgoing, row.closing].some(quantity => quantity > 0)
  );
  const totalOpening = filteredRows.reduce((sum, row) => sum + row.opening, 0);
  const totalIncoming = filteredRows.reduce((sum, row) => sum + row.incoming, 0);
  const totalOutgoing = filteredRows.reduce((sum, row) => sum + row.outgoing, 0);
  const totalClosingValue = filteredRows.reduce((sum, row) => sum + row.closingValue, 0);
  const handleStartDateChange = (value: string) => {
    setStartDate(value);
  };
  const handleEndDateChange = (value: string) => {
    setEndDate(value);
  };

  return (
    <div style={{ display: 'grid', gap: '18px' }}>
      <section className="report-panel" style={{ backgroundColor: '#fff', padding: '20px', borderRadius: '12px', border: '1px solid #e2e8f0', boxShadow: '0 1px 3px rgba(0,0,0,0.08)' }}>
        <div className="report-toolbar" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px', marginBottom: '18px' }}>
          <div>
            <h2 style={{ margin: 0, color: '#0f172a', fontSize: '20px' }}>Báo Cáo NXT Nguyên Phụ Liệu</h2>
            <p style={{ color: '#64748b', margin: '6px 0 0' }}>Đơn giá nhập là bình quân gia quyền lũy kế; xuất dùng giá mua cao nhất đã ghi nhận.</p>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: '8px', color: '#334155', fontWeight: 600 }}>
              Mã hàng
              <input
                type="search"
                aria-label="Lọc mã hàng"
                placeholder="Mã hàng"
                value={productCodeFilter}
                onChange={event => setProductCodeFilter(event.target.value)}
                style={{ width: '120px', padding: '8px', border: '1px solid #cbd5e1', borderRadius: '6px' }}
              />
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: '8px', color: '#334155', fontWeight: 600 }}>
              Từ ngày
              <input type="date" value={startDate} onChange={event => handleStartDateChange(event.target.value)} style={{ padding: '8px', border: '1px solid #cbd5e1', borderRadius: '6px' }} />
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: '8px', color: '#334155', fontWeight: 600 }}>
              Đến ngày
              <input type="date" value={endDate} onChange={event => handleEndDateChange(event.target.value)} style={{ padding: '8px', border: '1px solid #cbd5e1', borderRadius: '6px' }} />
            </label>
            <button
              type="button"
              onClick={() => {
                setStartDate('');
                setEndDate('');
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
              onClick={() => {
                if (!stockTableRef.current) {
                  window.alert('Không tìm thấy bảng báo cáo để xuất Excel.');
                  return;
                }
                void exportTableToExcel({
                  fileNamePrefix: 'Bao_Cao_NXT_Nguyen_Phu_Lieu',
                  sheetName: 'NXT_Nguyen_Phu_Lieu',
                  table: stockTableRef.current,
                  filters: {
                    MaHang: productCodeFilter,
                    TuNgay: startDate,
                    DenNgay: endDate
                  }
                });
              }}
            >
              Xuất Excel
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-4 gap-4" style={{ marginBottom: '16px' }}>
          {[
            ['Tồn đầu kỳ', formatNumber(totalOpening)],
            ['Nhập trong kỳ', formatNumber(totalIncoming)],
            ['Xuất trong kỳ', formatNumber(totalOutgoing)],
            ['Giá trị tồn cuối', formatCurrency(totalClosingValue)]
          ].map(([label, value]) => (
            <div key={label} style={{ minWidth: 0, padding: '12px 16px', background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '8px' }}>
              <div style={{ fontSize: '12px', color: '#64748b' }}>{label}</div>
              <strong style={{ display: 'block', marginTop: '4px', color: '#0f172a', overflowWrap: 'anywhere' }}>{value}</strong>
            </div>
          ))}
        </div>

        <div className="w-full overflow-x-auto -webkit-overflow-scrolling-touch my-3 shadow-sm rounded-lg border border-gray-100 erp-table-scroll">
          <ExcelExportTable ref={stockTableRef} className="min-w-[800px] divide-y divide-gray-200 text-sm material-stock-table" style={{ borderCollapse: 'collapse' }} showExportButton={false}>
            <thead>
              <tr style={{ background: '#eff6ff', color: '#1e3a8a' }}>
                {['Tên Hàng', 'ĐVT', 'Tồn Đầu', 'Nhập Trong Kỳ', 'Xuất Trong Kỳ', 'Tồn Cuối Kỳ', 'Đơn Giá', 'Thành Tiền', 'Ghi Chú'].map((label, index) => (
                  <th
                    key={label}
                    className={index === 0 ? 'report-sticky-column whitespace-nowrap' : 'whitespace-nowrap'}
                    style={{
                      padding: '8px',
                      borderBottom: '1px solid #cbd5e1',
                      textAlign: index === 0 || index === 1 || index === 8 ? 'left' : 'right',
                      whiteSpace: 'normal',
                      verticalAlign: 'bottom',
                      backgroundColor: index === 0 ? '#eff6ff' : undefined
                    }}
                  >
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {displayedRows.map(row => (
                <tr key={row.key} style={{ borderBottom: '1px solid #e2e8f0' }}>
                  <td className="report-sticky-column whitespace-nowrap" style={{ padding: '8px', textAlign: 'left', overflowWrap: 'anywhere' }}>
                    <strong>{row.name}</strong>
                    {row.code && <div style={{ color: '#64748b', fontSize: '11px' }}>{row.code}</div>}
                  </td>
                  <td className="whitespace-nowrap" style={{ padding: '8px', textAlign: 'left', overflowWrap: 'anywhere' }}>{row.unit || '-'}</td>
                  <td className="whitespace-nowrap" style={{ padding: '8px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{formatNumber(row.opening)}</td>
                  <td className="whitespace-nowrap" style={{ padding: '8px', textAlign: 'right', color: '#15803d', fontVariantNumeric: 'tabular-nums' }}>{formatNumber(row.incoming)}</td>
                  <td className="whitespace-nowrap" style={{ padding: '8px', textAlign: 'right', color: '#b91c1c', fontVariantNumeric: 'tabular-nums' }}>{formatNumber(row.outgoing)}</td>
                  <td className="whitespace-nowrap" style={{ padding: '8px', textAlign: 'right', fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>{formatNumber(row.closing)}</td>
                  <td className="whitespace-nowrap" style={{ padding: '8px', textAlign: 'right', overflowWrap: 'anywhere', fontVariantNumeric: 'tabular-nums' }}>
                    <div>{formatCurrency(row.averagePrice)}</div>
                    {row.highestPurchasePrice > 0 && <div style={{ color: '#64748b', fontSize: '11px' }}>Xuất tối đa: {formatCurrency(row.highestPurchasePrice)}</div>}
                  </td>
                  <td className="whitespace-nowrap" style={{ padding: '8px', textAlign: 'right', overflowWrap: 'anywhere', fontVariantNumeric: 'tabular-nums' }}>{formatCurrency(row.closingValue)}</td>
                  <td
                    className="whitespace-nowrap"
                    title={row.notes.length ? row.notes.join('\n') : undefined}
                    style={{ padding: '8px', textAlign: 'left', color: '#475569', overflowWrap: 'anywhere', minWidth: '180px', maxWidth: '360px' }}
                  >
                    {row.notes.length ? row.notes.join(' · ') : '-'}
                  </td>
                </tr>
              ))}
              {displayedRows.length === 0 && (
                <tr><td className="whitespace-nowrap" colSpan={9} style={{ padding: '16px', textAlign: 'center', color: '#64748b' }}>Chưa có danh mục hoặc phát sinh nguyên phụ liệu.</td></tr>
              )}
            </tbody>
          </ExcelExportTable>
        </div>
      </section>
    </div>
  );
}
