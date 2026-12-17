import { parseVietnameseNumber } from './voiceFormParser';
import {
  isProtectedVoiceField,
  isSystemCalculatedVoiceLabel,
  normalizeVoiceFieldValue
} from './autoFieldScanner';

export { parseVietnameseNumber };

export const normalizeVi = (value: string) => value
  .toLocaleLowerCase('vi')
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .replace(/đ/g, 'd')
  .replace(/[^a-z0-9\s]/g, ' ')
  .replace(/\s+/g, ' ')
  .trim();

type VoiceField = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
type VoiceFocusTarget = VoiceField | HTMLElement;
let selectedRowEl: HTMLElement | null = null;

const isVoiceField = (element: HTMLElement): element is VoiceField =>
  element instanceof HTMLInputElement ||
  element instanceof HTMLTextAreaElement ||
  element instanceof HTMLSelectElement;

const isVisible = (element: HTMLElement) => {
  const style = window.getComputedStyle(element);
  const bounds = element.getBoundingClientRect();
  return style.display !== 'none' && style.visibility !== 'hidden' &&
    style.opacity !== '0' && !element.closest('[aria-hidden="true"], [inert]') &&
    bounds.width > 0 && bounds.height > 0 && element.getClientRects().length > 0;
};

const getVisibleFields = (): VoiceField[] => Array.from(
  document.querySelectorAll<VoiceField>('input, textarea, select')
).filter(field => {
  if (isProtectedVoiceField(field) || !isVisible(field)) return false;
  if (field instanceof HTMLInputElement &&
    ['hidden', 'button', 'submit', 'reset', 'image', 'file', 'checkbox', 'radio'].includes(field.type)) return false;
  if ((field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) && field.readOnly) return false;
  if (getFieldLabels(field).some(isSystemCalculatedVoiceLabel)) return false;
  return true;
});

const getVisibleFocusTargets = (): VoiceFocusTarget[] => {
  const targets = Array.from(document.querySelectorAll<HTMLElement>(
    'input:not([type="hidden"]):not([disabled]), textarea:not([disabled]), select:not([disabled]), [role="combobox"]'
  )).filter(element => {
      if (!isVisible(element) || isProtectedVoiceField(element) ||
      element.getAttribute('aria-disabled') === 'true') return false;
    if (element instanceof HTMLInputElement &&
      ['button', 'submit', 'reset', 'image', 'file', 'checkbox', 'radio'].includes(element.type)) return false;
    if ((element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) && element.readOnly) return false;
    if (getFieldLabels(element).some(isSystemCalculatedVoiceLabel)) return false;
    return true;
  });
  return targets as VoiceFocusTarget[];
};

const getFieldLabels = (field: HTMLElement) => [
  field.getAttribute('data-voice-label') || '',
  field.getAttribute('aria-label') || '',
  ...((field instanceof HTMLInputElement ||
    field instanceof HTMLTextAreaElement ||
    field instanceof HTMLSelectElement) && field.labels
    ? Array.from(field.labels).map(label => label.textContent || '')
    : []),
  field.closest('label')?.textContent || '',
  ...getNearbyFieldLabels(field),
  field.getAttribute('placeholder') || '',
  field.getAttribute('name') || '',
  field.id
].map(label => label.replace(/\s+/g, ' ').trim()).filter(Boolean);

const getNearbyFieldLabels = (field: HTMLElement) => {
  const labels: string[] = [];
  const previous = field.previousElementSibling?.textContent?.trim() || '';
  if (previous && previous.length <= 80) labels.push(previous);

  const container = field.parentElement;
  if (container) {
    const controls = container.querySelectorAll(
      'input:not([type="hidden"]), textarea, select, [role="combobox"]'
    );
    if (controls.length === 1) {
      const shortLabels = Array.from(container.querySelectorAll<HTMLElement>(
        'label, span, small, legend, p'
      )).map(element => element.textContent?.trim() || '')
        .filter(text => text.length > 0 && text.length <= 80);
      labels.push(...shortLabels);
    }
  }
  return labels;
};

const commonFieldLabels = [
  'số lượng', 'số lượng nhận hôm nay', 'số lượng thực nhận', 'sl thực nhận',
  'số bộ', 'số cái', 'đơn giá', 'thành tiền', 'tổng tiền', 'tiền cọc',
  'tiền trả', 'số tiền trả', 'tên tổ đan', 'tổ đan', 'mã hàng', 'mã sản phẩm',
  'tên hàng', 'tên sản phẩm', 'tên công ty', 'nhà cung cấp', 'người nhận',
  'người giao', 'ghi chú', 'lưu ý', 'nội dung', 'ngày', 'hạn trả nợ',
  'tên danh mục', 'mã danh mục', 'đơn vị tính', 'số điện thoại', 'số zalo',
  'biển số xe', 'khoản chi', 'ngày tháng', 'hạn giao', 'hạn nhận'
];

const getAllFieldLabels = () => Array.from(new Set([
  ...commonFieldLabels,
  ...getVisibleFields().flatMap(getFieldLabels)
])).sort((first, second) => normalizeVi(second).length - normalizeVi(first).length);

const findNamedFieldAssignment = (transcript: string, prefixes: string[]) => {
  let command = transcript.trim();
  for (const prefix of prefixes) {
    const match = new RegExp(`^${prefix}\\s+`, 'iu').exec(command);
    if (match) {
      command = command.slice(match[0].length).trim();
      break;
    }
  }
  const normalizedCommand = normalizeVi(command);
  const labels = getAllFieldLabels().map(label => ({ label, normalized: normalizeVi(label) }));

  for (const { label, normalized: normalizedLabel } of labels) {
    if (!normalizedCommand.startsWith(`${normalizedLabel} `) &&
      !normalizedCommand.startsWith(`${normalizedLabel} la `) &&
      normalizedCommand !== normalizedLabel) continue;

    let sourceOffset = 0;
    while (sourceOffset < command.length &&
      normalizeVi(command.slice(0, sourceOffset)).length < normalizedLabel.length) sourceOffset += 1;
    const value = command.slice(sourceOffset).trim().replace(/^(?:là|la|:)\s*/iu, '');
    if (value) return { label, value };
  }
  return null;
};

const findFieldByLabel = (label: string) => {
  const query = normalizeVi(label);
  if (!query) return { field: null, ambiguous: false };
  const queryWords = query.split(' ').filter(Boolean);
  const matches = getVisibleFocusTargets().flatMap(field => {
    const labels = getFieldLabels(field).map((text, index) => ({
      text,
      normalized: normalizeVi(text),
      priority: index < 2 ? 30 : index < 4 ? 20 : index < 6 ? 10 : 0
    })).filter(item => item.normalized);
    const best = labels.reduce<{ score: number; label: string }>((current, fieldLabel) => {
      if (fieldLabel.normalized === query) {
        return current.score < 100 + fieldLabel.priority
          ? { score: 100 + fieldLabel.priority, label: fieldLabel.text }
          : current;
      }
      if (fieldLabel.normalized.startsWith(query)) {
        return current.score < 80 + fieldLabel.priority
          ? { score: 80 + fieldLabel.priority, label: fieldLabel.text }
          : current;
      }
      const allWordsMatch = queryWords.every(word => fieldLabel.normalized.split(' ').includes(word));
      if (allWordsMatch && current.score < 60 + fieldLabel.priority) {
        return { score: 60 + fieldLabel.priority, label: fieldLabel.text };
      }
      if (fieldLabel.normalized.includes(query) && current.score < 40 + fieldLabel.priority) {
        return { score: 40 + fieldLabel.priority, label: fieldLabel.text };
      }
      return current;
    }, { score: 0, label });
    return best.score ? [{ field, score: best.score, label: best.label }] : [];
  }).sort((first, second) => second.score - first.score);
  if (!matches.length) return { field: null, ambiguous: false };
  const best = matches[0].score;
  const bestMatches = matches.filter(match => match.score === best);
  return bestMatches.length === 1
    ? { field: bestMatches[0].field, label: bestMatches[0].label, ambiguous: false }
    : { field: null, ambiguous: true };
};

const focusField = (field: VoiceFocusTarget, label: string) => {
  field.scrollIntoView({ behavior: 'smooth', block: 'center' });
  field.focus();
  return `Đã tới ô ${label}.`;
};

const setFieldValue = (field: VoiceField, value: string, label: string) => {
  if (isProtectedVoiceField(field)) {
    return `Ô ${label} là ô tự động; dữ liệu được giữ nguyên.`;
  }
  const normalizedValue = normalizeVoiceFieldValue(field, value);
  if (normalizedValue === undefined) {
    return `Ngày chưa hợp lệ cho “${label}”; giá trị hiện tại được giữ nguyên.`;
  }

  if (field instanceof HTMLSelectElement) {
    const optionQuery = normalizeVi(normalizedValue);
    const options = Array.from(field.options);
    const exact = options.filter(option => normalizeVi(option.textContent || option.value) === optionQuery);
    const matches = exact.length ? exact : options.filter(option => {
      const optionLabel = normalizeVi(option.textContent || option.value);
      return optionLabel.includes(optionQuery) || optionQuery.includes(optionLabel);
    });
    if (matches.length !== 1) {
      return matches.length
        ? `Có nhiều lựa chọn phù hợp với “${normalizedValue}” trong “${label}”.`
        : `Không tìm thấy “${normalizedValue}” trong danh sách “${label}”.`;
    }
    field.value = matches[0].value;
    field.dispatchEvent(new Event('change', { bubbles: true }));
    return `Đã chọn “${matches[0].textContent?.trim() || value}”.`;
  }

  const normalizedLabel = normalizeVi(label);
  const isPhoneNumber = /(dien thoai|so zalo|phone|mobile)/u.test(normalizedLabel);
  const numericField = field instanceof HTMLInputElement &&
    (['number', 'range'].includes(field.type) ||
      ['decimal', 'numeric'].includes(field.inputMode));
  const numericLabel = /(so|tien|luong|vat|thue|don gia|gia|ty le|phan tram|quantity|amount|price|rate)/u.test(normalizedLabel);
  const numeric = !isPhoneNumber && (numericField || numericLabel);
  const parsed = numeric ? parseVietnameseNumber(normalizedValue) : undefined;
  const nextValue = parsed !== undefined ? String(parsed) : normalizedValue;
  const prototype = field instanceof HTMLTextAreaElement
    ? HTMLTextAreaElement.prototype
    : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
  if (!setter) return `Không thể điền ô “${label}”.`;
  setter.call(field, nextValue);
  field.dispatchEvent(new Event('input', { bubbles: true }));
  field.dispatchEvent(new Event('change', { bubbles: true }));
  return `Đã điền ${label} ${nextValue}.`;
};

const moveToField = (transcript: string) => {
  const normalizedCommand = normalizeVi(transcript);
  const match = /^(?:di chuyen toi o|di chuyen den o|toi o|den o|chuyen toi o|chuyen den o|vao o|qua o|nhay toi o|mo o|chon o)\s+(.+)$/u.exec(normalizedCommand);
  if (!match) return null;
  const requestedLabel = match[1].trim();
  const { field, label, ambiguous } = findFieldByLabel(requestedLabel);
  if (!field) {
    return ambiguous
      ? `Có nhiều ô khớp với “${requestedLabel}”. Hãy nói rõ tên ô hơn.`
      : `Không tìm thấy ô “${requestedLabel}” đang hiển thị.`;
  }
  return focusField(field, label || requestedLabel);
};

const findVisibleRow = (query: string) => {
  const normalizedQuery = normalizeVi(query);
  if (!normalizedQuery) return { row: null, ambiguous: false };
  const rows = Array.from(document.querySelectorAll<HTMLElement>('tbody tr, [data-voice-row="true"]'))
    .filter(isVisible);
  const matches = rows.map(row => {
    const text = normalizeVi(row.innerText || row.textContent || '');
    const score = text === normalizedQuery ? 3 : text.includes(normalizedQuery) ? 2 : 0;
    return { row, score };
  }).filter(item => item.score > 0).sort((first, second) => second.score - first.score);
  if (!matches.length) return { row: null, ambiguous: false };
  const bestScore = matches[0].score;
  const bestMatches = matches.filter(item => item.score === bestScore);
  return bestMatches.length === 1
    ? { row: bestMatches[0].row, ambiguous: false }
    : { row: null, ambiguous: true };
};

const selectTableRow = (row: HTMLElement, label: string) => {
  if (selectedRowEl && selectedRowEl !== row) {
    selectedRowEl.removeAttribute('data-voice-selected-row');
  }
  selectedRowEl = row;
  row.dataset.voiceSelectedRow = 'true';
  row.scrollIntoView({ behavior: 'smooth', block: 'center' });
  return `Đã chọn dòng ${label}.`;
};

const clickRowAction = (row: HTMLElement, action: 'sua' | 'xoa' | 'hoan-thanh') => {
  const buttons = Array.from(row.querySelectorAll<HTMLElement>(
    'button, [role="button"], a[role="button"]'
  )).filter(element => isVisible(element) &&
    !(element as HTMLButtonElement).disabled &&
    element.getAttribute('aria-disabled') !== 'true');
  const button = buttons.find(element => {
    const label = normalizeVi([
      element.textContent || '',
      element.getAttribute('aria-label') || '',
      element.getAttribute('title') || '',
      element.getAttribute('data-voice-label') || ''
    ].join(' '));
    if (action === 'sua') return /\bsua\b/u.test(label) || /\bedit\b/u.test(label);
    if (action === 'xoa') return /\bxoa\b/u.test(label) || /\bdelete\b/u.test(label);
    return label.includes('hoan thanh hd') || label.includes('xem doi soat');
  });
  if (!button) {
    const actionLabel = action === 'sua' ? 'Sửa' : action === 'xoa' ? 'Xóa' : 'Hoàn thành HĐ';
    return `Không tìm thấy nút ${actionLabel} trong dòng đã chọn.`;
  }
  button.click();
  const resultLabel = action === 'sua' ? 'bấm Sửa' : action === 'xoa' ? 'bấm Xóa' : 'mở đối soát';
  return `Đã ${resultLabel} dòng đã chọn.`;
};

export const executeTableRowCommand = (transcript: string): string | null => {
  const command = normalizeVi(transcript);
  const explicitDelete = /^xoa\s+(?:dong|muc)(?:\s+(.+))?$/u.exec(command);
  if (explicitDelete) {
    const requested = explicitDelete[1]?.replace(/^thu\s+/u, '').trim();
    if (!requested) return 'Hãy nói rõ số thứ tự hoặc mã/tên dòng cần xóa.';
    const match = /^\d+$/u.test(requested)
      ? {
        row: Array.from(document.querySelectorAll<HTMLTableRowElement>('tbody tr'))
          .filter(isVisible)[Number(requested) - 1] || null,
        ambiguous: false
      }
      : findVisibleRow(requested);
    const row = match.row;
    if (!row) {
      return match.ambiguous
        ? `Có nhiều dòng khớp với “${requested}”. Hãy nói rõ mã hoặc tên.`
        : `Không tìm thấy dòng “${requested}” đang hiển thị.`;
    }
    selectTableRow(row, requested);
    return clickRowAction(row, 'xoa');
  }

  const rowAction = /^(sua)(?: ma)?\s+(.+)$/u.exec(command);
  if (rowAction) {
    const requested = rowAction[2];
    const { row, ambiguous } = findVisibleRow(requested);
    if (!row) {
      return ambiguous
        ? `Có nhiều dòng khớp với “${requested}”. Hãy nói rõ mã hoặc tên.`
        : `Không tìm thấy dòng “${requested}” đang hiển thị.`;
    }
    selectTableRow(row, requested);
    return clickRowAction(row, 'sua');
  }

  const completionAction = /^(?:hoan thanh hop dong|hoan thanh hd|chot hop dong)(?: ma)?\s+(.+)$/u.exec(command);
  if (completionAction) {
    const requested = completionAction[1];
    const { row, ambiguous } = findVisibleRow(requested);
    if (!row) {
      return ambiguous
        ? `Có nhiều dòng khớp với “${requested}”. Hãy nói rõ mã hoặc tên hợp đồng.`
        : `Không tìm thấy hợp đồng “${requested}” đang hiển thị.`;
    }
    selectTableRow(row, requested);
    return clickRowAction(row, 'hoan-thanh');
  }

  if (command === 'sua') {
    if (!selectedRowEl || !document.contains(selectedRowEl)) {
      return 'Hãy chọn một dòng trước.';
    }
    return clickRowAction(selectedRowEl, 'sua');
  }

  const rowSelection = /^(?:mo ma|chon dong|tim)\s+(.+)$/u.exec(command);
  if (!rowSelection) return null;
  const requested = rowSelection[1];
  const { row, ambiguous } = findVisibleRow(requested);
  if (!row) {
    return ambiguous
      ? `Có nhiều dòng khớp với “${requested}”. Hãy nói rõ mã hoặc tên.`
      : `Không tìm thấy dòng “${requested}” đang hiển thị.`;
  }
  return selectTableRow(row, requested);
};

const visibleControls = (selector: string) => Array.from(
  document.querySelectorAll<HTMLElement>(selector)
).filter(element => isVisible(element) &&
  !(element as HTMLButtonElement).disabled &&
  element.getAttribute('aria-disabled') !== 'true');

const controlLabel = (element: HTMLElement) => normalizeVi([
  element.textContent || '',
  element.getAttribute('data-voice-label') || '',
  element.getAttribute('aria-label') || '',
  element.getAttribute('title') || '',
  element instanceof HTMLInputElement ? element.value : ''
].join(' '));

const confirmationActions: Array<{ phrases: string[]; targets: string[]; label: string }> = [
  { phrases: ['xac nhan luu', 'xac nhan sua'], targets: ['xac nhan', 'dong y', 'luu', 'cap nhat'], label: 'lưu thay đổi' },
  { phrases: ['xac nhan xoa'], targets: ['xac nhan xoa', 'dong y xoa', 'xac nhan', 'dong y', 'xoa', 'delete'], label: 'xóa' }
];

export const confirmVoiceAction = (transcript: string): string | null => {
  const command = normalizeVi(transcript);
  const action = confirmationActions.find(item => item.phrases.includes(command));
  if (!action) return null;

  const dialogs = Array.from(document.querySelectorAll<HTMLElement>(
    'dialog[open], [role="dialog"], [aria-modal="true"]'
  )).filter(isVisible);
  const dialog = dialogs[dialogs.length - 1];
  if (!dialog) return `Không có hộp thoại xác nhận để ${action.label}.`;

  const controls = Array.from(dialog.querySelectorAll<HTMLElement>(
    'button, [role="button"], input[type="submit"], a[role="button"]'
  )).filter(element => isVisible(element) &&
    !(element as HTMLButtonElement).disabled &&
    element.getAttribute('aria-disabled') !== 'true');
  const matches = controls.filter(control => {
    const label = controlLabel(control);
    if (/\b(khong|huy|bo qua|cancel|tu choi)\b/u.test(label)) return false;
    return action.targets.some(target =>
      label === target || target !== 'xac nhan' && label.includes(target)
    );
  });
  if (matches.length !== 1) {
    return matches.length
      ? 'Có nhiều nút xác nhận phù hợp. Hãy chọn rõ thao tác cần xác nhận.'
      : `Không tìm thấy nút xác nhận để ${action.label} trong hộp thoại.`;
  }

  matches[0].click();
  return `Đã xác nhận ${action.label}.`;
};

const clickUniqueControl = (query: string, selector: string, kind: string) => {
  const normalizedQuery = normalizeVi(query);
  if (!normalizedQuery) return `Hãy nói rõ tên ${kind} cần chọn.`;
  const controls = visibleControls(selector);
  const exact = controls.filter(control => controlLabel(control) === normalizedQuery);
  const matches = exact.length ? exact : controls.filter(control =>
    controlLabel(control).includes(normalizedQuery)
  );
  const unique = Array.from(new Set(matches));
  if (unique.length !== 1) {
    return unique.length
      ? `Có nhiều ${kind} khớp với “${query}”. Hãy nói rõ hơn.`
      : `Không tìm thấy ${kind} “${query}” đang hiển thị.`;
  }
  const label = unique[0].textContent?.trim() || unique[0].getAttribute('aria-label') || query;
  unique[0].click();
  return `Đã chọn “${label}”.`;
};

export const clickMatchingTabOrFilter = (transcript: string): string | null => {
  const command = normalizeVi(transcript);
  const prefixes = [
    'chuyen qua tab ',
    'chuyen tab ',
    'mo tab ',
    'chon tab ',
    'xem danh muc ',
    'loc theo ',
    'xem '
  ];
  const prefix = prefixes.find(candidate => command.startsWith(candidate));
  const query = prefix ? command.slice(prefix.length).trim() : command;
  const tabs = visibleControls('button, [role="tab"], [role="button"]');
  if (!tabs.some(tab => controlLabel(tab) === query || controlLabel(tab).includes(query))) return null;
  return clickUniqueControl(query, 'button, [role="tab"], [role="button"]', 'tab hoặc bộ lọc');
};

const buttonActions: Array<{ phrases: string[]; targets: string[] }> = [
  { phrases: ['them muc moi', 'them moi'], targets: ['thêm mục mới', 'thêm mới', 'tạo mới'] },
  { phrases: ['luu', 'luu lai'], targets: ['lưu', 'lưu lại', 'cập nhật'] },
  { phrases: ['huy', 'huy bo'], targets: ['hủy', 'đóng'] },
  { phrases: ['lam moi', 'tai lai'], targets: ['làm mới', 'tải lại', 'refresh'] },
  { phrases: ['xuat excel', 'xuat file excel', 'tai file excel'], targets: ['xuất excel'] },
  { phrases: ['trang tiep', 'trang sau', 'trang tiep theo'], targets: ['trang tiếp', 'trang sau', 'tiếp theo', 'next page', 'next'] },
  { phrases: ['trang truoc', 'trang truoc do'], targets: ['trang trước', 'trước đó', 'previous page', 'previous'] },
  { phrases: ['xoa', 'xoa muc'], targets: ['xóa', 'xóa mục', 'delete'] }
];

export const clickMatchingButton = (transcript: string): string | null => {
  const command = normalizeVi(transcript).replace(/^(?:bam|nhan|click)\s+/, '');
  const action = buttonActions.find(item => item.phrases.includes(command));
  if (!action) return null;
  const buttons = visibleControls('button, [role="button"], input[type="submit"], a[role="button"]');
  const matches = action.targets.flatMap(target => {
    const normalizedTarget = normalizeVi(target);
    return buttons.filter(button => controlLabel(button).includes(normalizedTarget));
  });
  const unique = Array.from(new Set(matches));
  if (unique.length !== 1) {
    return unique.length
      ? 'Có nhiều nút phù hợp. Hãy nói rõ tên nút cần bấm.'
      : `Không tìm thấy nút “${action.phrases[0]}” đang hiển thị.`;
  }
  const label = unique[0].textContent?.trim() || unique[0].getAttribute('aria-label') || action.phrases[0];
  unique[0].click();
  return `Đã bấm “${label}”.`;
};

export const selectDropdownOption = (transcript: string): string | Promise<string> | null => {
  const command = transcript.trim().replace(/^(?:chọn|chon)\s+/iu, '');
  if (command === transcript.trim()) return null;

  const assignment = findNamedFieldAssignment(command, []);
  const optionQuery = assignment?.value || command;
  const fieldLabel = assignment?.label || '';
  const selects = getVisibleFields().filter((field): field is HTMLSelectElement =>
    field instanceof HTMLSelectElement);
  const select = fieldLabel
    ? selects.find(field => getFieldLabels(field).some(label =>
      normalizeVi(label).includes(normalizeVi(fieldLabel))))
    : undefined;
  if (select) return setFieldValue(select, optionQuery, fieldLabel);

  const options = visibleControls('[role="option"], [data-voice-option]');
  const query = normalizeVi(optionQuery);
  const exact = options.filter(option => controlLabel(option) === query);
  const matches = exact.length ? exact : options.filter(option => controlLabel(option).includes(query));
  const unique = Array.from(new Set(matches));
  if (unique.length === 1) {
    const label = unique[0].textContent?.trim() || optionQuery;
    unique[0].click();
    return `Đã chọn “${label}”.`;
  }
  if (unique.length > 1) return `Có nhiều lựa chọn khớp với “${optionQuery}”.`;

  const customDropdowns = visibleControls(
    '[role="combobox"], [aria-haspopup="listbox"], input[readonly]'
  );
  const dropdown = fieldLabel
    ? customDropdowns.find(control => controlLabel(control).includes(normalizeVi(fieldLabel)) ||
      getFieldLabels(control).some(label => normalizeVi(label).includes(normalizeVi(fieldLabel))))
    : undefined;
  if (!dropdown) return `Không tìm thấy lựa chọn “${optionQuery}” đang hiển thị.`;
  dropdown.click();
  return new Promise(resolve => {
    window.setTimeout(() => {
      const visibleOptions = visibleControls('[role="option"], [data-voice-option]');
      const exactOptions = visibleOptions.filter(option => controlLabel(option) === query);
      const candidates = exactOptions.length
        ? exactOptions
        : visibleOptions.filter(option => controlLabel(option).includes(query));
      if (candidates.length === 1) {
        const label = candidates[0].textContent?.trim() || optionQuery;
        candidates[0].click();
        resolve(`Đã chọn “${label}”.`);
      } else {
        resolve(`Không tìm thấy lựa chọn duy nhất “${optionQuery}”.`);
      }
    }, 250);
  });
};

export const fillOrSelectDirect = (transcript: string): string | null => {
  const focusCommand = moveToField(transcript);
  if (focusCommand) return focusCommand;
  const assignment = findNamedFieldAssignment(transcript, ['điền', 'nhập', 'cập nhật']);
  if (assignment) {
    const match = findFieldByLabel(assignment.label);
    if (!match.field) {
      return match.ambiguous
        ? `Có nhiều ô khớp với “${assignment.label}”. Hãy nói rõ tên ô hơn.`
        : `Không tìm thấy ô “${assignment.label}” đang hiển thị.`;
    }
    if (!isVoiceField(match.field)) {
      return focusField(match.field, assignment.label);
    }
    return setFieldValue(match.field, assignment.value, assignment.label);
  }

  return null;
};
