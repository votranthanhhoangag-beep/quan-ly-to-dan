const normalizeVietnameseWord = (value: string) => value
  .toLocaleLowerCase('vi')
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/gu, '')
  .replace(/đ/gu, 'd');

const units: Record<string, number> = {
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

const scales: Record<string, number> = {
  nghin: 1_000,
  ngan: 1_000,
  trieu: 1_000_000,
  ty: 1_000_000_000
};

interface ParsedNumber {
  value: number;
  consumed: number;
}

const parseUnderThousand = (words: string[], start: number): ParsedNumber | null => {
  const first = words[start];
  if (first === 'muoi') {
    const ones = units[words[start + 1]];
    return {
      value: 10 + (ones !== undefined && ones > 0 ? ones : 0),
      consumed: ones !== undefined && ones > 0 ? 2 : 1
    };
  }

  const firstUnit = units[first];
  if (firstUnit === undefined) return null;

  let value = firstUnit;
  let consumed = 1;
  if (words[start + 1] === 'tram') {
    value *= 100;
    consumed = 2;
    let remainderIndex = start + consumed;
    if (words[remainderIndex] === 'linh' || words[remainderIndex] === 'le') {
      remainderIndex += 1;
      consumed += 1;
    }

    if (words[remainderIndex] === 'muoi') {
      value += 10;
      consumed += 1;
      const ones = units[words[remainderIndex + 1]];
      if (ones !== undefined && ones > 0) {
        value += ones;
        consumed += 1;
      }
    } else {
      const tensUnit = units[words[remainderIndex]];
      if (words[remainderIndex + 1] === 'muoi' && tensUnit !== undefined && tensUnit > 0) {
        value += tensUnit * 10;
        consumed += 2;
        const ones = units[words[remainderIndex + 2]];
        if (ones !== undefined && ones > 0) {
          value += ones;
          consumed += 1;
        }
      } else if (tensUnit !== undefined && tensUnit > 0) {
        value += tensUnit;
        consumed += 1;
      }
    }
    return { value, consumed };
  }

  if (words[start + 1] === 'muoi') {
    value = firstUnit === 1 ? 10 : firstUnit * 10;
    consumed = 2;
    const ones = units[words[start + 2]];
    if (ones !== undefined && ones > 0) {
      value += ones;
      consumed += 1;
    }
  }

  return { value, consumed };
};

const parseVietnameseNumber = (words: string[], start: number): ParsedNumber | null => {
  const firstGroup = parseUnderThousand(words, start);
  if (!firstGroup) return null;

  let total = 0;
  let group = firstGroup.value;
  let consumed = firstGroup.consumed;
  let hasScale = false;

  while (scales[words[start + consumed]] !== undefined) {
    total += group * scales[words[start + consumed]];
    group = 0;
    consumed += 1;
    hasScale = true;

    const nextGroup = parseUnderThousand(words, start + consumed);
    if (!nextGroup) break;
    group = nextGroup.value;
    consumed += nextGroup.consumed;
  }

  return { value: total + group, consumed: hasScale ? consumed : firstGroup.consumed };
};

const isSpokenYearMarker = (tokens: string[], index: number, words: string[]) => {
  if (words[index] !== 'nam') return false;
  const nextToken = tokens[index + 2];
  if (nextToken && /^\d+$/u.test(nextToken)) return true;
  return words.slice(index + 1, index + 6).some(word => scales[word] !== undefined);
};

export const normalizeVietnameseNumberText = (text: string) => {
  const tokens = text.match(/[\p{L}\p{M}]+|\d+|[^\p{L}\p{M}\d]+/gu) || [];
  const words = tokens.map(token => normalizeVietnameseWord(token));
  const result: string[] = [];

  for (let index = 0; index < tokens.length;) {
    if (!/^[\p{L}\p{M}]+$/u.test(tokens[index])) {
      result.push(tokens[index]);
      index += 1;
      continue;
    }

    if (isSpokenYearMarker(tokens, index, words)) {
      result.push(tokens[index]);
      index += 1;
      continue;
    }
    const previousWordIndex = index >= 2 && /^[ \t]+$/u.test(tokens[index - 1])
      ? index - 2
      : -1;
    if (words[index] === 'khong' && words[index + 1] !== 'tram' && words[previousWordIndex] !== 'so') {
      result.push(tokens[index]);
      index += 1;
      continue;
    }

    const runWords: string[] = [];
    const wordTokenIndices: number[] = [];
    let tokenIndex = index;
    while (
      tokenIndex < tokens.length &&
      /^[\p{L}\p{M}]+$/u.test(tokens[tokenIndex])
    ) {
      runWords.push(words[tokenIndex]);
      wordTokenIndices.push(tokenIndex);
      const separator = tokens[tokenIndex + 1];
      if (!separator || !/^[ \t]+$/u.test(separator)) break;
      tokenIndex += 2;
    }

    const parsed = parseVietnameseNumber(runWords, 0);
    if (!parsed) {
      result.push(tokens[index]);
      index += 1;
      continue;
    }

    result.push(String(parsed.value));
    index = wordTokenIndices[parsed.consumed - 1] + 1;
  }

  return result.join('');
};

export const normalizeSpokenNoteText = (text: string) => normalizeVietnameseNumberText(text
  .replace(/(?:[ \t]*[,;:!?]*[ \t]*)?(?:xuống|xuong)[ \t]+(?:dòng|dong)(?:[ \t]*[,;:!?]*)?/giu, '\n'))
  .replace(/[ \t]*\r?\n[ \t]*/gu, '\n')
  .replace(/\n{3,}/gu, '\n\n')
  .replace(/[ \t]{2,}/gu, ' ')
  .replace(/[ \t]+([,.;:!?])/gu, '$1')
  .replace(/([,;:])(?=\S)/gu, '$1 ')
  .trim();
