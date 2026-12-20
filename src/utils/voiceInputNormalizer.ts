import { parseVietnameseNumber } from './voiceFormParser';
import { normalizeSpokenNoteText, normalizeVietnameseNumberText } from './vietnameseNumberText';

const normalizeWord = (value: string) => value
  .toLocaleLowerCase('vi')
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/gu, '')
  .replace(/đ/gu, 'd');

const digitWords: Record<string, string> = {
  khong: '0',
  mot: '1',
  hai: '2',
  ba: '3',
  bon: '4',
  tu: '4',
  nam: '5',
  lam: '5',
  sau: '6',
  bay: '7',
  tam: '8',
  chin: '9'
};

const spokenLetterNames: Record<string, string> = {
  be: 'B',
  ca: 'K',
  ce: 'C',
  de: 'D',
  dee: 'D',
  e: 'E',
  ef: 'F',
  em: 'M',
  en: 'N',
  es: 'S',
  ge: 'G',
  hat: 'H',
  i: 'I',
  'i dai': 'Y',
  ich: 'X',
  o: 'O',
  pe: 'P',
  que: 'Q',
  re: 'R',
  so: 'S',
  te: 'T',
  u: 'U',
  ve: 'V',
  've kep': 'W',
  xe: 'C',
  xet: 'X',
  ye: 'Y',
  ze: 'Z'
};

const getCodeCharacter = (word: string): string | null => {
  const normalized = normalizeWord(word);
  if (digitWords[normalized]) return digitWords[normalized];
  if (spokenLetterNames[normalized]) return spokenLetterNames[normalized];
  if (/^\d+$/u.test(word)) return word;
  if (/^[a-z]{1,4}$/iu.test(word)) return word.toLocaleUpperCase('vi');
  return null;
};

const readCodePart = (value: string, requireWholeValue: boolean) => {
  const tokens = Array.from(value.matchAll(/[\p{L}\p{M}]+|\d+|[^\p{L}\p{M}\d]+/gu));
  let code = '';
  let end = 0;
  let pendingVe = false;

  for (const token of tokens) {
    const raw = token[0];
    const index = token.index ?? 0;
    if (/^[\s-]+$/u.test(raw)) {
      if (pendingVe) break;
      end = index + raw.length;
      continue;
    }

    if (!/^[\p{L}\p{M}\d]+$/u.test(raw)) break;
    const normalized = normalizeWord(raw);
    if (pendingVe) {
      if (normalized !== 'kep') break;
      code += 'W';
      pendingVe = false;
      end = index + raw.length;
      continue;
    }
    if (normalized === 've') {
      pendingVe = true;
      end = index + raw.length;
      continue;
    }
    const character = getCodeCharacter(raw);
    if (!character) break;
    code += character;
    end = index + raw.length;
  }

  if (pendingVe || !code || (requireWholeValue && value.slice(end).trim())) return null;
  return { code, end };
};

const findSlashMarker = (value: string) => {
  const tokens = Array.from(value.matchAll(/[\p{L}\p{M}]+|\/|[^\p{L}\p{M}/]+/gu));
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    const normalized = normalizeWord(token[0]);
    if (normalized === 'xet' || normalized === 'xuyec' || normalized === 'slash' || token[0] === '/') {
      return { start: token.index ?? 0, end: (token.index ?? 0) + token[0].length };
    }
    let nextWordIndex = index + 1;
    while (tokens[nextWordIndex] && /^\s+$/u.test(tokens[nextWordIndex][0])) nextWordIndex += 1;
    if (normalized === 'gach' && tokens[nextWordIndex] && normalizeWord(tokens[nextWordIndex][0]) === 'cheo') {
      const start = token.index ?? 0;
      const next = tokens[nextWordIndex];
      return { start, end: (next.index ?? 0) + next[0].length };
    }
  }
  return null;
};

const normalizeSpokenContractCodes = (text: string) => {
  const prefixPattern = /(?:hợp\s+đồng|hop\s+dong|hđ|hd)(?:\s+(?:mã(?:\s+số)?|ma(?:\s+so)?))?\s+/giu;
  let result = '';
  let cursor = 0;
  let prefixMatch = prefixPattern.exec(text);

  while (prefixMatch) {
    const start = prefixMatch.index;
    const contentStart = prefixPattern.lastIndex;
    const remainder = text.slice(contentStart);
    const marker = findSlashMarker(remainder);
    if (marker) {
      const codeBeforeSlash = readCodePart(remainder.slice(0, marker.start), true);
      const codeAfterSlash = readCodePart(remainder.slice(marker.end), false);
      if (codeBeforeSlash && codeAfterSlash) {
        const replacementEnd = contentStart + marker.end + codeAfterSlash.end;
        result += `${text.slice(cursor, start)}HĐ ${codeBeforeSlash.code}${codeAfterSlash.code}`;
        cursor = replacementEnd;
        prefixPattern.lastIndex = cursor;
      }
    }
    prefixMatch = prefixPattern.exec(text);
  }

  return result ? result + text.slice(cursor) : text;
};

const parseDateNumber = (tokens: string[]) => {
  if (!tokens.length) return undefined;
  if (tokens.length === 1 && /^\d+$/u.test(tokens[0])) return Number(tokens[0]);
  if (tokens.some(token => !/^\d+$/u.test(token) &&
    !Object.prototype.hasOwnProperty.call(digitWords, normalizeWord(token)) &&
    !['muoi', 'tram', 'linh', 'le', 'nghin', 'ngan', 'trieu', 'ty'].includes(normalizeWord(token)))) {
    return undefined;
  }
  return parseVietnameseNumber(tokens.join(' '));
};

const normalizeSpokenDates = (text: string, referenceDate: Date) => {
  const tokens = Array.from(text.matchAll(/[\p{L}\p{M}]+|\d+/gu)).map(match => ({
    value: match[0],
    normalized: normalizeWord(match[0]),
    start: match.index ?? 0,
    end: (match.index ?? 0) + match[0].length
  }));
  const replacements: Array<{ start: number; end: number; text: string }> = [];
  const usedThrough = { tokenIndex: -1 };

  for (let index = 0; index < tokens.length; index += 1) {
    if (index <= usedThrough.tokenIndex || tokens[index].normalized !== 'ngay') continue;

    let monthIndex = -1;
    let day: number | undefined;
    for (let candidate = index + 2; candidate <= Math.min(index + 7, tokens.length - 1); candidate += 1) {
      if (tokens[candidate].normalized !== 'thang') continue;
      const dayTokens = tokens.slice(index + 1, candidate);
      if (!/^\s+$/u.test(text.slice(tokens[index].end, tokens[index + 1].start)) ||
        dayTokens.some((token, dayIndex) => dayIndex > 0 &&
          !/^\s+$/u.test(text.slice(dayTokens[dayIndex - 1].end, token.start)))) {
        break;
      }
      const parsedDay = parseDateNumber(dayTokens.map(token => token.value));
      if (parsedDay !== undefined && parsedDay >= 1 && parsedDay <= 31) {
        monthIndex = candidate;
        day = parsedDay;
        break;
      }
    }
    if (monthIndex < 0 || day === undefined) continue;

    let month: number | undefined;
    let monthEnd = monthIndex;
    for (let count = 1; count <= 6 && monthIndex + count < tokens.length; count += 1) {
      const currentIndex = monthIndex + count;
      const previousToken = tokens[currentIndex - 1];
      const currentToken = tokens[currentIndex];
      if (!/^\s+$/u.test(text.slice(previousToken.end, currentToken.start))) break;
      if (currentToken.normalized === 'nam') {
        let isYearMarker = false;
        for (let yearLength = 1; yearLength <= 8 && currentIndex + yearLength < tokens.length; yearLength += 1) {
          const yearEndIndex = currentIndex + yearLength;
          if (yearLength > 1 &&
            !/^\s+$/u.test(text.slice(tokens[yearEndIndex - 1].end, tokens[yearEndIndex].start))) break;
          const possibleYear = parseDateNumber(
            tokens.slice(currentIndex + 1, yearEndIndex + 1).map(token => token.value)
          );
          if (possibleYear !== undefined && possibleYear >= 20 && possibleYear <= 9999) {
            isYearMarker = true;
            break;
          }
        }
        if (isYearMarker) break;
      }
      const parsedMonth = parseDateNumber(tokens.slice(monthIndex + 1, currentIndex + 1).map(token => token.value));
      if (parsedMonth === undefined) break;
      if (parsedMonth >= 1 && parsedMonth <= 12) {
        month = parsedMonth;
        monthEnd = currentIndex;
      }
    }
    if (month === undefined) continue;

    let year = referenceDate.getFullYear();
    let endTokenIndex = monthEnd;
    const possibleYearMarker = tokens[monthEnd + 1];
    if (possibleYearMarker?.normalized === 'nam' &&
      /^\s+$/u.test(text.slice(tokens[monthEnd].end, possibleYearMarker.start))) {
      let explicitYear: number | undefined;
      for (let count = 1; count <= 8 && monthEnd + 1 + count < tokens.length; count += 1) {
        const currentIndex = monthEnd + 1 + count;
        const previousToken = tokens[currentIndex - 1];
        const currentToken = tokens[currentIndex];
        if (!/^\s+$/u.test(text.slice(previousToken.end, currentToken.start))) break;
        const parsedYear = parseDateNumber(tokens.slice(monthEnd + 2, currentIndex + 1).map(token => token.value));
        if (parsedYear === undefined) break;
        if (parsedYear >= 20 && parsedYear <= 9999) {
          explicitYear = parsedYear;
          endTokenIndex = currentIndex;
        }
      }
      if (explicitYear !== undefined) year = explicitYear < 100 ? explicitYear + 2000 : explicitYear;
    }

    if (year < 1 || year > 9999) continue;
    const date = new Date(year, month - 1, day);
    if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) continue;

    const monthStartToken = tokens[index];
    replacements.push({
      start: monthStartToken.start,
      end: tokens[endTokenIndex].end,
      text: `${String(day).padStart(2, '0')}/${String(month).padStart(2, '0')}/${year}`
    });
    usedThrough.tokenIndex = endTokenIndex;
    index = endTokenIndex;
  }

  if (!replacements.length) return text;
  let result = '';
  let cursor = 0;
  for (const replacement of replacements) {
    result += `${text.slice(cursor, replacement.start)}${replacement.text}`;
    cursor = replacement.end;
  }
  return result + text.slice(cursor);
};

export const normalizeVoiceInputText = (text: string, referenceDate = new Date()) =>
  normalizeSpokenNoteText(normalizeVietnameseNumberText(
    normalizeSpokenDates(normalizeSpokenContractCodes(text), referenceDate)
  ));
