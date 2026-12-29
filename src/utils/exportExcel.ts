interface ExcelExportOptions {
  fileNamePrefix: string;
  sheetName: string;
  table: HTMLTableElement;
  filters?: Readonly<Record<string, string | undefined>>;
  rows?: ReadonlyArray<ReadonlyArray<string | number>>;
  additionalRows?: ReadonlyArray<ReadonlyArray<string | number>>;
}

interface ExcelRowsExportOptions {
  fileNamePrefix: string;
  sheetName: string;
  headers: ReadonlyArray<string>;
  rows: ReadonlyArray<ReadonlyArray<string | number>>;
  filters?: Readonly<Record<string, string | undefined>>;
}

const normalizeExportText = (value: string) => {
  const lines = value
    .replace(/\u00a0/g, ' ')
    .split(/\r?\n/)
    .map(line => line.trim()
      .replace(/(HĐ)(?:\s+HĐ)+/gi, '$1')
      .replace(/\s*\+\s*0(?:[.,]0+)?\s*cái lẻ/gi, '')
      .replace(/(^|\s)0(?:[.,]0+)?\s*cái lẻ(?=\s|$)/gi, '$1')
      .trim())
    .filter(Boolean);
  return lines.join('\n');
};

const getCellText = (cell: HTMLTableCellElement) =>
  normalizeExportText(cell.innerText || cell.textContent || '');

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

const getThinBorder = () => ({
  top: { style: 'thin', color: { rgb: 'CBD5E1' } },
  bottom: { style: 'thin', color: { rgb: 'CBD5E1' } },
  left: { style: 'thin', color: { rgb: 'CBD5E1' } },
  right: { style: 'thin', color: { rgb: 'CBD5E1' } }
});

const getSafeSheetName = (value: string) =>
  value.replace(/[\\/?*:[\]]/g, ' ').trim().slice(0, 31) || 'Du_lieu';

export const normalizeXlsxModule = (
  module: typeof import('xlsx-js-style')
): typeof import('xlsx-js-style') => {
  if (module.utils) return module;

  const defaultExport: unknown = Reflect.get(module, 'default');
  if (
    defaultExport &&
    typeof defaultExport === 'object' &&
    'utils' in defaultExport
  ) {
    return defaultExport as typeof module;
  }

  throw new Error('Không tải được thư viện xuất Excel.');
};

const configurePrintSetup = (xml: string) => {
  const pageSetUpPr = '<pageSetUpPr fitToPage="1" autoPageBreaks="0"/>';
  const sheetPrMatch = xml.match(/<sheetPr\b([^>]*)>([\s\S]*?)<\/sheetPr>/);

  if (sheetPrMatch) {
    const updatedContent = /<pageSetUpPr\b[^>]*\/>/.test(sheetPrMatch[2])
      ? sheetPrMatch[2].replace(/<pageSetUpPr\b[^>]*\/>/, pageSetUpPr)
      : `${sheetPrMatch[2]}${pageSetUpPr}`;
    xml = xml.replace(sheetPrMatch[0], `<sheetPr${sheetPrMatch[1]}>${updatedContent}</sheetPr>`);
  } else {
    const selfClosingSheetPr = xml.match(/<sheetPr\b([^>]*)\/>/);
    if (selfClosingSheetPr) {
      xml = xml.replace(
        selfClosingSheetPr[0],
        `<sheetPr${selfClosingSheetPr[1]}>${pageSetUpPr}</sheetPr>`
      );
    } else {
      xml = xml.replace(/<worksheet\b[^>]*>/, match => `${match}<sheetPr>${pageSetUpPr}</sheetPr>`);
    }
  }

  const pageMargins = '<pageMargins left="0.25" right="0.25" top="0.5" bottom="0.5" header="0.3" footer="0.3"/>';
  const pageSetup = '<pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="0"/>';
  const existingMargins = xml.match(/<pageMargins\b[^>]*\/>/);
  const existingSetup = xml.match(/<pageSetup\b[^>]*\/>/);
  if (existingMargins) xml = xml.replace(existingMargins[0], pageMargins);
  if (existingSetup) xml = xml.replace(existingSetup[0], pageSetup);
  if (!existingMargins || !existingSetup) {
    const missingSettings = [
      existingMargins ? '' : pageMargins,
      existingSetup ? '' : pageSetup
    ].join('');
    const laterWorksheetElement = /<(?:headerFooter|rowBreaks|colBreaks|customProperties|cellWatches|ignoredErrors|smartTags|drawing|legacyDrawing|legacyDrawingHF|picture|oleObjects|controls|webPublishItems|tableParts|extLst)\b/;
    const insertionPoint = xml.search(laterWorksheetElement);
    if (insertionPoint >= 0) {
      xml = `${xml.slice(0, insertionPoint)}${missingSettings}${xml.slice(insertionPoint)}`;
    } else {
      xml = xml.replace('</worksheet>', `${missingSettings}</worksheet>`);
    }
  }

  return xml;
};

export const exportTableToExcel = async ({
  fileNamePrefix,
  sheetName,
  table,
  filters = {},
  rows: dataRows,
  additionalRows = []
}: ExcelExportOptions) => {
  try {
    const XLSX = normalizeXlsxModule(await import('xlsx-js-style'));
    const rows = Array.from(table.rows).filter(row => {
      if (window.getComputedStyle(row).display === 'none') return false;
      if (row.cells.length === 1 && row.cells[0].colSpan > 1 && !row.closest('thead')) return false;
      return Array.from(row.cells).some(cell =>
        window.getComputedStyle(cell).display !== 'none' && Boolean(getCellText(cell))
      );
    });
    const values: string[][] = [];
    const alignments: Array<Array<'left' | 'center' | 'right'>> = [];
    const occupied = new Set<string>();
    const merges: Array<{ s: { r: number; c: number }; e: { r: number; c: number } }> = [];
    const headerRows = new Set<number>();

    if (dataRows) {
      const headerRowCount = table.tHead?.rows.length || 1;
      const headerValues = Array.from(table.tHead?.rows || []).map(row =>
        Array.from(row.cells).map(getCellText)
      );
      const normalizedDataRows = dataRows
        .map(row => row.map(value => normalizeExportText(String(value))))
        .filter(row => row.some(Boolean));
      const outputRows = [...headerValues, ...normalizedDataRows];
      outputRows.forEach((row, rowIndex) => {
        values[rowIndex] = row;
        alignments[rowIndex] = row.map(() => 'left');
        if (rowIndex < headerRowCount) headerRows.add(rowIndex);
      });
    } else {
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
      if (headerRows.size === 0 && rows.length > 0) headerRows.add(0);
    }

    additionalRows.forEach(row => {
      const rowIndex = values.length;
      values[rowIndex] = row.map(value => normalizeExportText(String(value)));
      alignments[rowIndex] = row.map((_, columnIndex) =>
        columnIndex === row.length - 1 ? 'right' : 'left'
      );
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
          fill: headerRows.has(rowIndex)
            ? { patternType: 'solid', fgColor: { rgb: 'E2E8F0' } }
            : undefined,
          border: getThinBorder(),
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
    worksheet['!pageSetup'] = {
      orientation: 'landscape',
      paperSize: 9,
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0
    };

    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, getSafeSheetName(sheetName));
    const filterSuffix = Object.entries(filters)
      .map(([label, value]) => {
        const sanitizedValue = value ? getFileNamePart(value) : '';
        return sanitizedValue ? `${getFileNamePart(label)}_${sanitizedValue}` : '';
      })
      .filter(Boolean)
      .join('_');
    const fileName = [
      getFileNamePart(fileNamePrefix) || 'Du_lieu_ERP_Luc_Binh',
      filterSuffix,
      getDateSuffix()
    ].filter(Boolean).join('_');
    const workbookBytes = XLSX.write(workbook, {
      bookType: 'xlsx',
      type: 'array',
      cellStyles: true
    }) as ArrayBuffer;
    const { unzipSync, zipSync } = await import('fflate');
    const archive = unzipSync(new Uint8Array(workbookBytes));
    const encoder = new TextEncoder();
    const decoder = new TextDecoder();

    Object.keys(archive)
      .filter(path => /^xl\/worksheets\/sheet\d+\.xml$/.test(path))
      .forEach(path => {
        archive[path] = encoder.encode(configurePrintSetup(decoder.decode(archive[path])));
      });

    const fileBytes = zipSync(archive);
    const fileBuffer = new ArrayBuffer(fileBytes.byteLength);
    new Uint8Array(fileBuffer).set(fileBytes);
    const file = new Blob([fileBuffer], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    });
    const downloadUrl = window.URL.createObjectURL(file);
    const link = document.createElement('a');
    link.href = downloadUrl;
    link.download = `${fileName}.xlsx`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => window.URL.revokeObjectURL(downloadUrl), 0);
    return true;
  } catch (error) {
    console.error('Không thể xuất file Excel:', error);
    window.alert('Không thể xuất file Excel. Vui lòng thử lại.');
    return false;
  }
};

export const exportRowsToExcel = async ({
  fileNamePrefix,
  sheetName,
  headers,
  rows,
  filters
}: ExcelRowsExportOptions) => {
  const table = document.createElement('table');
  const headerRow = table.createTHead().insertRow();
  headers.forEach(header => {
    const cell = document.createElement('th');
    cell.textContent = header;
    headerRow.appendChild(cell);
  });
  return exportTableToExcel({
    fileNamePrefix,
    sheetName,
    table,
    rows,
    filters
  });
};
