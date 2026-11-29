interface ExcelExportOptions {
  fileNamePrefix: string;
  sheetName: string;
  table: HTMLTableElement;
  filters?: Readonly<Record<string, string | undefined>>;
}

const getCellText = (cell: HTMLTableCellElement) =>
  (cell.innerText || cell.textContent || '')
    .replace(/\u00a0/g, ' ')
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
    .join('\n');

const getAlignment = (cell: HTMLTableCellElement) => {
  const alignment = window.getComputedStyle(cell).textAlign;
  return alignment === 'right' || alignment === 'center' ? alignment : 'left';
};

const getFileNamePart = (value: string) => value
  .trim()
  .replace(/[<>:"/\\|?*]/g, '_')
  .replace(/\s+/g, '_')
  .replace(/_+/g, '_')
  .replace(/^[._]+|[._]+$/g, '')
  .slice(0, 60);

const getDateSuffix = () => {
  const now = new Date();
  return [
    String(now.getDate()).padStart(2, '0'),
    String(now.getMonth() + 1).padStart(2, '0'),
    now.getFullYear()
  ].join('-');
};

export const exportTableToExcel = async ({
  fileNamePrefix,
  sheetName,
  table,
  filters = {}
}: ExcelExportOptions) => {
  try {
    const XLSX = await import('xlsx-js-style');
    const rows = Array.from(table.rows).filter(row =>
      window.getComputedStyle(row).display !== 'none'
    );
    const values: string[][] = [];
    const alignments: Array<Array<'left' | 'center' | 'right'>> = [];
    const occupied = new Set<string>();
    const merges: Array<{ s: { r: number; c: number }; e: { r: number; c: number } }> = [];
    const headerRows = new Set<number>();

    rows.forEach((row, rowIndex) => {
      if (row.closest('thead')) headerRows.add(rowIndex);
      values[rowIndex] ||= [];
      alignments[rowIndex] ||= [];
      let columnIndex = 0;

      Array.from(row.cells).forEach(cell => {
        if (window.getComputedStyle(cell).display === 'none') return;
        while (occupied.has(`${rowIndex}:${columnIndex}`)) columnIndex += 1;

        const rowSpan = Math.max(1, cell.rowSpan);
        const columnSpan = Math.max(1, cell.colSpan);
        const text = getCellText(cell);
        const alignment = getAlignment(cell);

        for (let rowOffset = 0; rowOffset < rowSpan; rowOffset += 1) {
          const targetRow = rowIndex + rowOffset;
          values[targetRow] ||= [];
          alignments[targetRow] ||= [];
          for (let columnOffset = 0; columnOffset < columnSpan; columnOffset += 1) {
            const targetColumn = columnIndex + columnOffset;
            values[targetRow][targetColumn] = rowOffset === 0 && columnOffset === 0 ? text : '';
            alignments[targetRow][targetColumn] = alignment;
            if (rowOffset > 0 || columnOffset > 0) {
              occupied.add(`${targetRow}:${targetColumn}`);
            }
          }
        }

        if (rowSpan > 1 || columnSpan > 1) {
          merges.push({
            s: { r: rowIndex, c: columnIndex },
            e: { r: rowIndex + rowSpan - 1, c: columnIndex + columnSpan - 1 }
          });
        }
        columnIndex += columnSpan;
      });
    });

    const columnCount = Math.max(0, ...values.map(row => row.length));
    const normalizedValues = values.map(row =>
      Array.from({ length: columnCount }, (_, columnIndex) => row[columnIndex] || '')
    );
    const worksheet = XLSX.utils.aoa_to_sheet(normalizedValues);
    if (merges.length) worksheet['!merges'] = merges;
    worksheet['!cols'] = Array.from({ length: columnCount }, (_, columnIndex) => {
      const longestCell = normalizedValues.reduce((longest, row) => {
        const cell = row[columnIndex] || '';
        return Math.max(longest, ...cell.split(/\r?\n/).map(line => line.length));
      }, 10);
      return { wch: Math.min(60, longestCell + 2) };
    });

    normalizedValues.forEach((row, rowIndex) => {
      row.forEach((_, columnIndex) => {
        const address = XLSX.utils.encode_cell({ r: rowIndex, c: columnIndex });
        worksheet[address] ||= { t: 's', v: '' };
        worksheet[address].s = {
          font: { bold: headerRows.has(rowIndex) },
          alignment: {
            horizontal: headerRows.has(rowIndex)
              ? 'center'
              : alignments[rowIndex]?.[columnIndex] || 'left',
            vertical: 'center',
            wrapText: true
          }
        };
      });
    });

    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, sheetName);
    const filterSuffix = Object.entries(filters)
      .map(([label, value]) => {
        const sanitizedValue = value ? getFileNamePart(value) : '';
        return sanitizedValue ? `${getFileNamePart(label)}_${sanitizedValue}` : '';
      })
      .filter(Boolean)
      .join('_');
    const fileName = [
      fileNamePrefix,
      filterSuffix,
      getDateSuffix()
    ].filter(Boolean).join('_');
    XLSX.writeFile(workbook, `${fileName}.xlsx`);
  } catch (error) {
    console.error('Không thể xuất file Excel:', error);
    window.alert('Không thể xuất file Excel. Vui lòng thử lại.');
  }
};
