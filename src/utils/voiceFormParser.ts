const numberWords: Record<string, number> = {
  khong: 0,
  mot: 1,
  hai: 2,
  ba: 3,
  bon: 4,
  tu: 4,
  nam: 5,
  lam: 5,
  sau: 6,
  bay: 7,
  tam: 8,
  chin: 9
};
const normalizeNumericToken = (token: string) => {
  const separators = token.match(/[.,]/g) || [];
  if (separators.length === 0) return Number(token);
  const lastSeparatorIndex = Math.max(token.lastIndexOf(','), token.lastIndexOf('.'));
  const decimalLength = token.length - lastSeparatorIndex - 1;
  if (decimalLength === 3 && separators.length > 0) return Number(token.replace(/[.,]/g, ''));
  return Number(token.slice(0, lastSeparatorIndex).replace(/[.,]/g, '') + '.' + token.slice(lastSeparatorIndex + 1));
};

export const parseVietnameseNumber = (input: string): number | undefined => {
  const cleaned = input.toLocaleLowerCase('vi')
    .replace(/việt nam đồng|đồng|vnd|vnđ|₫/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return undefined;

  const tokens = cleaned.match(/\d+(?:[.,]\d+)*|[a-zà-ỹ]+/giu) || [];
  let total = 0;
  let section = 0;
  let pending: number | undefined;
  let lastScale = 0;
  let found = false;

  for (const token of tokens) {
    if (/^\d/.test(token)) {
      const value = normalizeNumericToken(token);
      if (!Number.isFinite(value)) continue;
      pending = value;
      found = true;
      continue;
    }

    const word = token.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd');
    if (Object.prototype.hasOwnProperty.call(numberWords, word)) {
      pending = numberWords[word];
      found = true;
      continue;
    }

    if (token === 'mươi') {
      section += (pending ?? 1) * 10;
      pending = undefined;
      found = true;
      continue;
    }
    if (token === 'mười') {
      section += 10;
      pending = undefined;
      found = true;
      continue;
    }
    if (word === 'tram') {
      section += (pending ?? 1) * 100;
      pending = undefined;
      found = true;
      continue;
    }
    const scale = word === 'ngan' || word === 'nghin' || word === 'k'
      ? 1_000
      : word === 'trieu'
        ? 1_000_000
        : word === 'ty'
          ? 1_000_000_000
          : 0;
    if (scale) {
      total += (section + (pending ?? 0)) * scale;
      section = 0;
      pending = undefined;
      lastScale = scale;
      found = true;
      continue;
    }
    if (word === 'ruoi' && lastScale) {
      total += lastScale / 2;
      lastScale = 0;
      found = true;
    }
  }

  if (!found) return undefined;
  const result = total + section + (pending || 0);
  return Number.isFinite(result) ? result : undefined;
};
