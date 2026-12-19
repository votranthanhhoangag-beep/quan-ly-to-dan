import { useMemo, useRef, useState } from 'react';
import { exportRowsToExcel, normalizeXlsxModule } from '../utils/exportExcel';

export type ExcelImportField = {
  key: string;
  label: string;
  aliases: string[];
  type?: 'text' | 'number' | 'date';
  required?: boolean;
  min?: number;
  normalize?: (value: unknown) => string;
  validate?: (value: string) => string | undefined;
  editable?: boolean;
};

type ImportRow = {
  id: number;
  values: Record<string, string>;
};

type RowStatus = {
  status: 'valid' | 'incomplete' | 'invalid';
  message: string;
};

export type ExcelImportRowValidation = {
  status: 'incomplete' | 'invalid';
  message: string;
};

type ExcelImportPanelProps = {
  fields: ExcelImportField[];
  onApply: (values: Record<string, string>) => void;
  validateRow?: (values: Record<string, string>) => ExcelImportRowValidation | null;
  templateFileName?: string;
  templateSheetName?: string;
};

const normalizeHeader = (value: unknown) => String(value ?? '')
  .trim()
  .toLocaleLowerCase('vi')
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .replace(/đ/g, 'd')
  .replace(/[^a-z0-9]/g, '');

const toDateInput = (value: unknown): string => {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    const date = new Date(Date.UTC(1899, 11, 30) + value * 86400000);
    if (!Number.isNaN(date.getTime())) return date.toISOString().slice(0, 10);
  }
  const text = String(value ?? '').trim();
  if (!text) return String(value ?? '').trim();
  const match = /^(\d{1,2})[/. -](\d{1,2})[/. -](\d{2,4})$/.exec(text);
  if (match) {
    const year = Number(match[3]) < 100 ? 2000 + Number(match[3]) : Number(match[3]);
    const date = new Date(year, Number(match[2]) - 1, Number(match[1]));
    if (
      date.getFullYear() === year &&
      date.getMonth() === Number(match[2]) - 1 &&
      date.getDate() === Number(match[1])
    ) {
      return `${year}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
    }
    return text;
  }
  const isoMatch = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(text);
  if (isoMatch) {
    const year = Number(isoMatch[1]);
    const month = Number(isoMatch[2]);
    const day = Number(isoMatch[3]);
    const date = new Date(year, month - 1, day);
    return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day
      ? `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
      : text;
  }
  return text;
};

const toNumberInput = (value: unknown): string => {
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : String(value);
  const text = String(value ?? '').trim().replace(/\s/g, '').replace(/[^\d,.-]/g, '');
  if (!text) return '';
  const comma = text.lastIndexOf(',');
  const dot = text.lastIndexOf('.');
  let normalized = text;
  if (comma >= 0 && dot >= 0) {
    const decimalAt = Math.max(comma, dot);
    normalized = text.slice(0, decimalAt).replace(/[,.]/g, '') + '.' + text.slice(decimalAt + 1);
  } else if (comma >= 0) {
    const decimals = text.length - comma - 1;
    normalized = decimals > 0 && decimals !== 3
      ? text.replace(/\./g, '').replace(',', '.')
      : text.replace(/,/g, '');
  } else if ((text.match(/\./g) || []).length > 1 || /^-?\d{1,3}\.\d{3}$/.test(text)) {
    normalized = text.replace(/\./g, '');
  }
  const number = Number(normalized);
  return Number.isFinite(number) ? String(number) : String(value ?? '').trim();
};

const normalizeValue = (value: unknown, field: ExcelImportField) => {
  if (field.normalize) return field.normalize(value);
  if (field.type === 'date') return toDateInput(value);
  if (field.type === 'number') return toNumberInput(value);
  return String(value ?? '').trim();
};

const getRowStatus = (
  row: ImportRow,
  fields: ExcelImportField[],
  validateRow?: ExcelImportPanelProps['validateRow']
): RowStatus => {
  const invalidFields = fields.filter(field => {
    const value = row.values[field.key]?.trim() || '';
    if (!value) return false;
    if (field.type === 'number') {
      const number = Number(value);
      return !Number.isFinite(number) || (field.min !== undefined && number < field.min);
    }
    if (field.type === 'date') return !/^\d{4}-\d{2}-\d{2}$/.test(value) || toDateInput(value) !== value;
    return Boolean(field.validate?.(value));
  });
  if (invalidFields.length) {
    const errors = invalidFields.map(field => {
      const message = field.validate?.(row.values[field.key]?.trim() || '');
      return message ? `${field.label}: ${message}` : field.label;
    });
    return { status: 'invalid', message: `Không hợp lệ: ${errors.join('; ')}` };
  }
  const missingFields = fields.filter(field => field.required && !row.values[field.key]?.trim());
  if (missingFields.length) {
    return { status: 'incomplete', message: `Thiếu: ${missingFields.map(field => field.label).join(', ')}` };
  }
  const customValidation = validateRow?.(row.values);
  if (customValidation) return customValidation;
  return { status: 'valid', message: 'Hợp lệ' };
};

export default function ExcelImportPanel({
  fields,
  onApply,
  validateRow,
  templateFileName = 'Mau_nhap_ERP_Luc_Binh',
  templateSheetName = 'Mau_nhap'
}: ExcelImportPanelProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [rows, setRows] = useState<ImportRow[]>([]);
  const [filter, setFilter] = useState<'all' | RowStatus['status']>('all');
  const [error, setError] = useState('');
  const [fileName, setFileName] = useState('');

  const rowStatuses = useMemo(() => new Map(
    rows.map(row => [row.id, getRowStatus(row, fields, validateRow)])
  ), [rows, fields, validateRow]);
  const visibleRows = rows.filter(row => filter === 'all' || rowStatuses.get(row.id)?.status === filter);
  const counts = useMemo(() => rows.reduce(
    (result, row) => {
      const status = rowStatuses.get(row.id)?.status;
      if (status) result[status] += 1;
      return result;
    },
    { valid: 0, incomplete: 0, invalid: 0 }
  ), [rows, rowStatuses]);

  const readFile = async (file?: File) => {
    if (!file) return;
    setError('');
    setRows([]);
    setFileName(file.name);
    try {
      const XLSX = normalizeXlsxModule(await import('xlsx-js-style'));
      const workbook = XLSX.read(await file.arrayBuffer(), { type: 'array', cellDates: true });
      const sheetName = workbook.SheetNames[0];
      if (!sheetName) throw new Error('File không có trang tính.');
      const sourceRows = XLSX.utils.sheet_to_json<unknown[]>(workbook.Sheets[sheetName], {
        header: 1,
        raw: true,
        defval: ''
      });
      const headerRow = sourceRows.find(row => row.some(cell => String(cell ?? '').trim()));
      if (!headerRow) throw new Error('Không tìm thấy hàng tiêu đề trong file.');
      const headerIndexes = new Map(
        headerRow.map((value, index) => [normalizeHeader(value), index])
      );
      const fieldIndexes = fields.map(field => ({
        field,
        index: [field.label, ...field.aliases]
          .map(normalizeHeader)
          .map(header => headerIndexes.get(header))
          .find(index => index !== undefined)
      }));
      const headerIndex = sourceRows.indexOf(headerRow);
      const importedRows = sourceRows
        .slice(headerIndex + 1)
        .filter(row => row.some(cell => String(cell ?? '').trim()))
        .map((source, rowIndex) => ({
          id: rowIndex,
          values: Object.fromEntries(fieldIndexes.map(({ field, index }) => [
            field.key,
            normalizeValue(index === undefined ? '' : source[index], field)
          ]))
        }));
      if (!importedRows.length) throw new Error('Không tìm thấy dòng dữ liệu bên dưới hàng tiêu đề.');
      setRows(importedRows);
    } catch (readError) {
      setError(readError instanceof Error ? readError.message : 'Không đọc được file Excel.');
    }
  };

  const updateValue = (rowId: number, key: string, value: string) => {
    setRows(current => current.map(row =>
      row.id === rowId ? { ...row, values: { ...row.values, [key]: value } } : row
    ));
  };

  return (
    <section style={{ marginBottom: 14, padding: 12, border: '1px solid #bfdbfe', borderRadius: 8, background: '#eff6ff' }}>
      <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          style={{ padding: '8px 12px', border: 0, borderRadius: 6, background: '#2563eb', color: '#fff', fontWeight: 700, cursor: 'pointer' }}
        >
          Nhập từ Excel
        </button>
        <button
          type="button"
          onClick={() => {
            void exportRowsToExcel({
              fileNamePrefix: templateFileName,
              sheetName: templateSheetName,
              headers: fields.map(field => field.label),
              rows: []
            });
          }}
          style={{ padding: '8px 12px', border: '1px solid #2563eb', borderRadius: 6, background: '#fff', color: '#1d4ed8', fontWeight: 700, cursor: 'pointer' }}
        >
          Tải mẫu Excel
        </button>
        <input
          ref={fileInputRef}
          type="file"
          accept=".xlsx,.xls,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel,text/csv"
          onChange={event => {
            void readFile(event.target.files?.[0]);
            event.target.value = '';
          }}
          style={{ display: 'none' }}
        />
        {fileName && <span style={{ fontSize: 12, color: '#334155' }}>{fileName}</span>}
        <span style={{ fontSize: 12, color: '#475569' }}>Mẫu Excel có hàng tiêu đề chuẩn. Nạp vào form chỉ sau khi kiểm tra; chưa lưu lên hệ thống.</span>
      </div>

      {error && <p role="alert" style={{ margin: '9px 0 0', color: '#b91c1c', fontSize: 12 }}>{error}</p>}
      {rows.length > 0 && (
        <div style={{ marginTop: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 8, fontSize: 12 }}>
            <strong>{rows.length} dòng:</strong>
            <button type="button" onClick={() => setFilter('all')}>Tất cả ({rows.length})</button>
            <button type="button" onClick={() => setFilter('valid')}>Hợp lệ ({counts.valid})</button>
            <button type="button" onClick={() => setFilter('incomplete')}>Thiếu ({counts.incomplete})</button>
            <button type="button" onClick={() => setFilter('invalid')}>Sai ngày/số ({counts.invalid})</button>
          </div>
          <div style={{ maxHeight: 340, overflow: 'auto', border: '1px solid #cbd5e1', borderRadius: 6, background: '#fff' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
              <thead>
                <tr>
                  <th style={{ position: 'sticky', top: 0, padding: 7, background: '#e2e8f0', textAlign: 'left' }}>Dòng / trạng thái</th>
                  {fields.map(field => <th key={field.key} style={{ position: 'sticky', top: 0, padding: 7, background: '#e2e8f0', textAlign: 'left' }}>{field.label}</th>)}
                  <th style={{ position: 'sticky', top: 0, padding: 7, background: '#e2e8f0' }}>Thao tác</th>
                </tr>
              </thead>
              <tbody>
                {visibleRows.map(row => {
                  const rowStatus = rowStatuses.get(row.id) || { status: 'incomplete' as const, message: 'Thiếu dữ liệu' };
                  const color = rowStatus.status === 'valid' ? '#166534' : rowStatus.status === 'invalid' ? '#b91c1c' : '#92400e';
                  return (
                    <tr key={row.id} style={{ borderTop: '1px solid #e2e8f0' }}>
                      <td title={rowStatus.message} style={{ minWidth: 140, padding: 7, color, fontWeight: 700 }}>
                        Dòng {row.id + 2}<br />{rowStatus.message}
                      </td>
                      {fields.map(field => (
                        <td key={field.key} style={{ minWidth: 130, padding: 5 }}>
                          <input
                            aria-label={`Dòng ${row.id + 2}: ${field.label}`}
                            type="text"
                            value={row.values[field.key] || ''}
                            onChange={event => updateValue(row.id, field.key, event.target.value)}
                            readOnly={field.editable === false}
                            title={field.editable === false ? 'Trường này chỉ dùng để đối chiếu, hệ thống không nhận giá trị ghi đè.' : undefined}
                            style={{ width: '100%', boxSizing: 'border-box', padding: 6, border: '1px solid #cbd5e1', borderRadius: 4 }}
                          />
                        </td>
                      ))}
                      <td style={{ padding: 5, textAlign: 'center' }}>
                        <button
                          type="button"
                          disabled={rowStatus.status !== 'valid'}
                          onClick={() => onApply(row.values)}
                          style={{ padding: '6px 9px', border: 0, borderRadius: 4, background: rowStatus.status === 'valid' ? '#15803d' : '#94a3b8', color: '#fff', cursor: rowStatus.status === 'valid' ? 'pointer' : 'not-allowed', whiteSpace: 'nowrap' }}
                        >
                          Nạp vào form
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  );
}
