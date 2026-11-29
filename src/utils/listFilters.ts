export const normalizeFilterText = (value: unknown) =>
  String(value ?? '').trim().toLocaleLowerCase('vi');

export const normalizeFilterDate = (value: unknown): string => {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return '';
    return [
      value.getFullYear(),
      String(value.getMonth() + 1).padStart(2, '0'),
      String(value.getDate()).padStart(2, '0')
    ].join('-');
  }

  const rawValue = String(value ?? '').trim();
  const isoDate = /^(\d{4})-(\d{2})-(\d{2})(?:$|T|\s)/.exec(rawValue);
  const vietnameseDate = /^(\d{1,2})[/. -](\d{1,2})[/. -](\d{4})$/.exec(rawValue);
  const match = isoDate
    ? [isoDate[1], isoDate[2], isoDate[3]]
    : vietnameseDate
      ? [vietnameseDate[3], vietnameseDate[2].padStart(2, '0'), vietnameseDate[1].padStart(2, '0')]
      : null;
  if (!match) return '';

  const [yearText, monthText, dayText] = match;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const date = new Date(year, month - 1, day);
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day
  ) return '';

  return `${yearText}-${monthText}-${dayText}`;
};

export const matchesDateRange = (
  value: unknown,
  fromDate = '',
  toDate = ''
) => {
  const hasFromDate = Boolean(fromDate.trim());
  const hasToDate = Boolean(toDate.trim());
  if (!hasFromDate && !hasToDate) return true;

  const date = normalizeFilterDate(value);
  if (!date) return false;
  const from = hasFromDate ? normalizeFilterDate(fromDate) : '';
  const to = hasToDate ? normalizeFilterDate(toDate) : '';

  return (!hasFromDate || Boolean(from && date >= from)) &&
    (!hasToDate || Boolean(to && date <= to));
};

export const matchesMonthFilter = (value: unknown, month = '') => {
  const normalizedMonth = month.trim();
  if (!normalizedMonth) return true;

  const date = normalizeFilterDate(value);
  if (date) return date.slice(0, 7) === normalizedMonth;

  const legacyMonth = /^(\d{1,2})\/(\d{4})$/.exec(String(value ?? '').trim());
  return Boolean(legacyMonth && `${legacyMonth[2]}-${legacyMonth[1].padStart(2, '0')}` === normalizedMonth);
};
