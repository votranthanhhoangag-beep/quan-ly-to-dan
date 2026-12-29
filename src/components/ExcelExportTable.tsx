import { forwardRef, useRef, type ReactNode, type TableHTMLAttributes } from 'react';
import { exportTableToExcel } from '../utils/exportExcel';

type ExcelExportTableProps = TableHTMLAttributes<HTMLTableElement> & {
  exportFileName?: string;
  exportSheetName?: string;
  exportFilters?: Readonly<Record<string, string | undefined>>;
  exportRows?: ReadonlyArray<ReadonlyArray<string | number>>;
  exportAdditionalRows?: ReadonlyArray<ReadonlyArray<string | number>>;
  showExportButton?: boolean;
  toolbarContent?: ReactNode;
};

const getTableTitle = (table: HTMLTableElement) => {
  const explicitTitle = table.getAttribute('aria-label') || table.caption?.textContent?.trim();
  if (explicitTitle) return explicitTitle;

  let ancestor = table.parentElement;
  while (ancestor && ancestor !== document.body) {
    const heading = ancestor.querySelector<HTMLElement>(
      ':scope > h1, :scope > h2, :scope > h3, :scope > h4'
    );
    if (heading?.textContent?.trim()) return heading.textContent.trim();
    ancestor = ancestor.parentElement;
  }

  return Array.from(table.tHead?.rows[0]?.cells || [])
    .map(cell => cell.textContent?.trim() || '')
    .filter(Boolean)
    .slice(0, 3)
    .join('_') || 'Du_lieu_ERP_Luc_Binh';
};

const ExcelExportTable = forwardRef<HTMLTableElement, ExcelExportTableProps>(
  ({
    exportFileName,
    exportSheetName,
    exportFilters,
    exportRows,
    exportAdditionalRows,
    showExportButton = true,
    toolbarContent,
    children,
    ...tableProps
  }, forwardedRef) => {
    const tableRef = useRef<HTMLTableElement | null>(null);

    const setTableRef = (table: HTMLTableElement | null) => {
      tableRef.current = table;
      if (typeof forwardedRef === 'function') {
        forwardedRef(table);
      } else if (forwardedRef) {
        forwardedRef.current = table;
      }
    };

    const handleExport = () => {
      const table = tableRef.current;
      if (!table) {
        console.error('Không tìm thấy bảng dữ liệu để xuất Excel.');
        window.alert('Không thể xuất Excel vì không tìm thấy bảng dữ liệu.');
        return;
      }

      const title = getTableTitle(table);
      void exportTableToExcel({
        fileNamePrefix: exportFileName || title,
        sheetName: exportSheetName || title,
        table,
        filters: exportFilters,
        rows: exportRows,
        additionalRows: exportAdditionalRows
      });
    };

    return (
      <>
        {toolbarContent ? (
          <div className="erp-table-toolbar" style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap', width: '100%', marginBottom: '8px' }}>
            {toolbarContent}
            {showExportButton && (
              <button
                type="button"
                className="erp-excel-export-button erp-excel-export-button--above-table"
                onClick={handleExport}
                aria-label="Xuất bảng này ra Excel (.xlsx)"
              >
                Xuất Excel
              </button>
            )}
          </div>
        ) : showExportButton ? (
          <button
            type="button"
            className="erp-excel-export-button erp-excel-export-button--above-table"
            onClick={handleExport}
            aria-label="Xuất bảng này ra Excel (.xlsx)"
          >
            Xuất Excel
          </button>
        ) : null}
        <table {...tableProps} ref={setTableRef}>{children}</table>
      </>
    );
  }
);

ExcelExportTable.displayName = 'ExcelExportTable';

export default ExcelExportTable;
