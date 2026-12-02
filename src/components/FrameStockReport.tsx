import ExcelExportTable from './ExcelExportTable';
import { useMemo, useRef, useState } from 'react';
import { useApp } from '../context/AppContext';
import { getFrameStockRows } from '../utils/frameStock';
import { exportTableToExcel } from '../utils/exportExcel';
import { normalizeFilterText } from '../utils/listFilters';
import FrameCompanyReturnManager from './FrameCompanyReturnManager';

const PAGE_SIZE = 30;

const formatNumber = (value: number) =>
  value.toLocaleString('vi-VN', { maximumFractionDigits: 2 });

export default function FrameStockReport() {
  const { products = [], contracts = [], slips = [] } = useApp();
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [productCodeFilter, setProductCodeFilter] = useState('');
  const [activeTab, setActiveTab] = useState<'stock' | 'company-return'>('stock');
  const [page, setPage] = useState(1);
  const stockTableRef = useRef<HTMLTableElement | null>(null);
  const rows = useMemo(
    () => getFrameStockRows(products, contracts, slips, startDate, endDate),
    [products, contracts, endDate, startDate, slips]
  );
  const normalizedProductCode = normalizeFilterText(productCodeFilter);
  const filteredRows = rows.filter(row =>
    normalizeFilterText(row.productCode).includes(normalizedProductCode)
  );
  const pageCount = Math.max(1, Math.ceil(filteredRows.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);
  const pageRows = filteredRows.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);
  const firstRowNumber = filteredRows.length === 0 ? 0 : (currentPage - 1) * PAGE_SIZE + 1;
  const lastRowNumber = Math.min(currentPage * PAGE_SIZE, filteredRows.length);
  const totals = filteredRows.reduce((result, row) => ({
    opening: result.opening + row.opening,
    inbound: result.inbound + row.inbound,
    outbound: result.outbound + row.outbound,
    closing: result.closing + row.closing
  }), { opening: 0, inbound: 0, outbound: 0, closing: 0 });
  const handleStartDateChange = (value: string) => {
    setStartDate(value);
    setPage(1);
  };
  const handleEndDateChange = (value: string) => {
    setEndDate(value);
    setPage(1);
  };
  const handleProductCodeChange = (value: string) => {
    setProductCodeFilter(value);
    setPage(1);
  };

  return (
    <div style={{ display: 'grid', gap: '14px' }}>
      <nav aria-label="Điều hướng Khung Sơn" style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', padding: '8px', border: '1px solid #cbd5e1', borderRadius: '9px', backgroundColor: '#f8fafc' }}>
        {([
          ['stock', 'Báo Cáo NXT Khung Sơn'],
          ['company-return', 'Xuất KS Trả Cty']
        ] as const).map(([tab, label]) => (
          <button
            key={tab}
            type="button"
            role="tab"
            aria-selected={activeTab === tab}
            onClick={() => {
              setActiveTab(tab);
              setStartDate('');
              setEndDate('');
              setProductCodeFilter('');
              setPage(1);
            }}
            style={{
              padding: '9px 14px',
              border: 0,
              borderRadius: '6px',
              backgroundColor: activeTab === tab ? '#7c3aed' : 'transparent',
              color: activeTab === tab ? '#fff' : '#334155',
              fontWeight: 700,
              cursor: 'pointer'
            }}
          >
            {label}
          </button>
        ))}
      </nav>

      {activeTab === 'company-return' && <FrameCompanyReturnManager />}

      {activeTab === 'stock' && <section className="report-panel" style={{ backgroundColor: '#fff', padding: '20px', borderRadius: '12px', border: '1px solid #e2e8f0', boxShadow: '0 1px 3px rgba(0,0,0,0.08)' }}>
      <div className="report-toolbar" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px', marginBottom: '8px' }}>
        <div>
          <h2 style={{ margin: 0, color: '#0f172a', fontSize: '20px' }}>Báo Cáo NXT Khung Sơn</h2>
          <p style={{ color: '#64748b', margin: '6px 0 0' }}>
            Sổ kho Khung Sơn riêng: gồm nhập khung từ công ty, nhận lại từ tổ đan, xuất cho tổ đan và xuất trả công ty. Tồn cuối = Tồn đầu + Nhập - Xuất.
          </p>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: '8px', color: '#334155', fontWeight: 600 }}>
            Mã hàng
            <input
              type="search"
              value={productCodeFilter}
              onChange={event => handleProductCodeChange(event.target.value)}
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
            setPage(1);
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
                fileNamePrefix: 'Bao_Cao_NXT_Khung_Son',
                sheetName: 'NXT_Khung_Son',
                table: stockTableRef.current,
                rows: [
                  ...filteredRows.map(row => [
                    row.productCode,
                    row.productName || '—',
                    formatNumber(row.opening),
                    formatNumber(row.inbound),
                    formatNumber(row.outbound),
                    formatNumber(row.closing),
                    [
                      row.exceedsArtisanExports ? '⚠️ Vượt quá số khung' : '',
                      row.note || ''
                    ].filter(Boolean).join('\n') || '—'
                  ]),
                  ...(filteredRows.length > 0
                    ? [[
                      'Tổng cộng',
                      '',
                      formatNumber(totals.opening),
                      formatNumber(totals.inbound),
                      formatNumber(totals.outbound),
                      formatNumber(totals.closing),
                      ''
                    ]]
                    : [])
                ],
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

      <div className="w-full overflow-x-auto -webkit-overflow-scrolling-touch my-3 shadow-sm rounded-lg border border-gray-100 erp-table-scroll" style={{ marginTop: '16px' }}>
        <ExcelExportTable ref={stockTableRef} className="min-w-[800px] divide-y divide-gray-200 text-sm" style={{ borderCollapse: 'collapse' }} showExportButton={false}>
          <thead>
            <tr style={{ background: '#eff6ff', color: '#1e3a8a' }}>
              {['Mã Hàng', 'Tên Hàng', 'Tồn Đầu', 'Nhập', 'Xuất', 'Tồn Cuối', 'Ghi Chú'].map((label, index) => (
                <th
                  key={label}
                  className={index === 0 ? 'report-sticky-column whitespace-nowrap' : 'whitespace-nowrap'}
                  scope="col"
                  style={{
                    padding: '8px',
                    borderBottom: '1px solid #cbd5e1',
                    whiteSpace: 'nowrap',
                    textAlign: index >= 2 && index <= 5 ? 'right' : 'left',
                    backgroundColor: index === 0 ? '#eff6ff' : undefined
                  }}
                >
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {pageRows.map(row => (
              <tr key={row.productCode} style={{ borderBottom: '1px solid #e2e8f0' }}>
                <td className="report-sticky-column whitespace-nowrap" style={{ padding: '8px', whiteSpace: 'nowrap' }}>{row.productCode}</td>
                <td className="whitespace-nowrap" style={{ padding: '8px' }}>{row.productName || '—'}</td>
                <td className="whitespace-nowrap" style={{ padding: '8px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{formatNumber(row.opening)}</td>
                <td className="whitespace-nowrap" style={{ padding: '8px', textAlign: 'right', color: '#15803d', fontVariantNumeric: 'tabular-nums' }}>{formatNumber(row.inbound)}</td>
                <td className="whitespace-nowrap" style={{ padding: '8px', textAlign: 'right', color: '#b91c1c', fontVariantNumeric: 'tabular-nums' }}>{formatNumber(row.outbound)}</td>
                <td className="whitespace-nowrap" style={{ padding: '8px', textAlign: 'right', fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>{formatNumber(row.closing)}</td>
                <td className="whitespace-nowrap" style={{ padding: '8px', overflowWrap: 'anywhere' }}>
                  {row.exceedsArtisanExports && (
                    <strong style={{ display: 'block', marginBottom: row.note ? '4px' : 0, color: '#b91c1c' }}>
                      ⚠️ Vượt quá số khung
                    </strong>
                  )}
                  {row.note
                    ? <span style={{ color: '#475569' }}>{row.note}</span>
                    : !row.exceedsArtisanExports ? '—' : null}
                </td>
              </tr>
            ))}
            {filteredRows.length > 0 && (
              <tr style={{ background: '#f8fafc', fontWeight: 700 }}>
                <td className="whitespace-nowrap" colSpan={2} style={{ padding: '8px', textAlign: 'left' }}>Tổng cộng</td>
                <td className="whitespace-nowrap" style={{ padding: '8px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{formatNumber(totals.opening)}</td>
                <td className="whitespace-nowrap" style={{ padding: '8px', textAlign: 'right', color: '#15803d', fontVariantNumeric: 'tabular-nums' }}>{formatNumber(totals.inbound)}</td>
                <td className="whitespace-nowrap" style={{ padding: '8px', textAlign: 'right', color: '#b91c1c', fontVariantNumeric: 'tabular-nums' }}>{formatNumber(totals.outbound)}</td>
                <td className="whitespace-nowrap" style={{ padding: '8px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{formatNumber(totals.closing)}</td>
                <td className="whitespace-nowrap" style={{ padding: '8px', textAlign: 'left' }} />
              </tr>
            )}
          </tbody>
        </ExcelExportTable>
        {filteredRows.length === 0 && (
          <p style={{ padding: '18px', textAlign: 'center', color: '#64748b', background: '#f8fafc', borderRadius: '8px' }}>
            Không có dữ liệu nhập, xuất hoặc tồn khung sơn trong kỳ báo cáo.
          </p>
        )}
      </div>
        {filteredRows.length > 0 && (
          <nav
            aria-label="Phân trang báo cáo tồn kho Khung Sơn"
            style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', flexWrap: 'wrap', padding: '12px 4px' }}
          >
            <span style={{ color: '#475569', fontSize: '13px' }}>
              Hiển thị {firstRowNumber}-{lastRowNumber} / {filteredRows.length} mặt hàng
            </span>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <button
                type="button"
                onClick={() => setPage(currentPage - 1)}
                disabled={currentPage === 1}
                style={{ padding: '7px 12px', border: '1px solid #cbd5e1', borderRadius: '6px', background: currentPage === 1 ? '#f1f5f9' : '#fff', color: '#334155', cursor: currentPage === 1 ? 'not-allowed' : 'pointer' }}
              >
                Trang trước
              </button>
              <span aria-live="polite" style={{ color: '#334155', fontSize: '13px' }}>
                Trang {currentPage} / {pageCount}
              </span>
              <button
                type="button"
                onClick={() => setPage(currentPage + 1)}
                disabled={currentPage === pageCount}
                style={{ padding: '7px 12px', border: '1px solid #cbd5e1', borderRadius: '6px', background: currentPage === pageCount ? '#f1f5f9' : '#fff', color: '#334155', cursor: currentPage === pageCount ? 'not-allowed' : 'pointer' }}
              >
                Trang sau
              </button>
            </div>
          </nav>
        )}
      </section>}
    </div>
  );
}
