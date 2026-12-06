export interface ProductNameCandidate {
  name: string;
  code?: string;
}

const normalizeProductNameDisplay = (value: unknown) => String(value ?? '')
  .normalize('NFC')
  .toLocaleLowerCase('vi')
  .trim()
  .replace(/\s+/g, ' ');

export const normalizeProductNameSearch = (value: unknown) => String(value ?? '')
  .toLocaleLowerCase('vi')
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .replace(/đ/g, 'd')
  .replace(/[^a-z0-9]+/g, ' ')
  .trim()
  .replace(/\s+/g, ' ');

export const areProductNamesEqual = (first: unknown, second: unknown) =>
  normalizeProductNameDisplay(first) === normalizeProductNameDisplay(second);

export const matchesProductNameSearch = (value: unknown, query: unknown) => {
  const normalizedValue = normalizeProductNameSearch(value);
  const normalizedQuery = normalizeProductNameSearch(query);
  if (!normalizedValue || !normalizedQuery) return false;
  if (normalizedValue.includes(normalizedQuery)) return true;

  const valueTokens = normalizedValue.split(' ');
  const queryTokens = normalizedQuery.split(' ');
  return queryTokens.every(token => valueTokens.includes(token));
};

const getNumbers = (value: string) => value.match(/\d+/g) || [];

const getEditDistance = (first: string, second: string) => {
  let previousRow = Array.from({ length: second.length + 1 }, (_, index) => index);
  for (let firstIndex = 1; firstIndex <= first.length; firstIndex += 1) {
    const currentRow = [firstIndex];
    for (let secondIndex = 1; secondIndex <= second.length; secondIndex += 1) {
      currentRow[secondIndex] = Math.min(
        currentRow[secondIndex - 1] + 1,
        previousRow[secondIndex] + 1,
        previousRow[secondIndex - 1] + (first[firstIndex - 1] === second[secondIndex - 1] ? 0 : 1)
      );
    }
    previousRow = currentRow;
  }
  return previousRow[second.length];
};

export const findClosestProductName = (
  value: unknown,
  candidates: readonly ProductNameCandidate[]
): ProductNameCandidate | null => {
  const input = String(value ?? '').trim();
  const normalizedInput = normalizeProductNameSearch(input);
  if (!input || !normalizedInput) return null;

  let closest: ProductNameCandidate | null = null;
  let closestScore = 0;
  for (const candidate of candidates) {
    const candidateName = String(candidate.name || '').trim();
    const normalizedCandidate = normalizeProductNameSearch(candidateName);
    if (!candidateName || !normalizedCandidate || areProductNamesEqual(input, candidateName)) continue;

    if (normalizedInput === normalizedCandidate) return candidate;

    const inputNumbers = getNumbers(normalizedInput);
    const candidateNumbers = getNumbers(normalizedCandidate);
    if (inputNumbers.join(',') !== candidateNumbers.join(',')) continue;

    const maxLength = Math.max(normalizedInput.length, normalizedCandidate.length);
    if (maxLength < 4) continue;

    const editScore = 1 - getEditDistance(normalizedInput, normalizedCandidate) / maxLength;
    const inputTokens = new Set(normalizedInput.split(' '));
    const candidateTokens = new Set(normalizedCandidate.split(' '));
    const sharedTokens = [...inputTokens].filter(token => candidateTokens.has(token)).length;
    const tokenScore = sharedTokens / Math.max(inputTokens.size, candidateTokens.size);
    const score = Math.max(editScore, tokenScore);
    if (score > closestScore) {
      closest = candidate;
      closestScore = score;
    }
  }

  return closestScore >= 0.72 ? closest : null;
};
