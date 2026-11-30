export const generateCompanyContractNumber = (
  companyName: string,
  sequence: number,
  fallbackSuffix: string
) => {
  const suffixMatch = /(?:\s*-\s*)(\d+(?:\s*-\s*[a-z0-9]+)*)\s*$/iu.exec(companyName);
  const partnerName = suffixMatch
    ? companyName.slice(0, suffixMatch.index).trim()
    : companyName.trim();
  const partnerContractNumber = suffixMatch?.[1]
    .replace(/\s*-\s*/gu, '-')
    .toLocaleUpperCase('vi');
  const partnerCode = partnerName
    .toLocaleUpperCase('vi')
    .replace(/^(?:(?:CÔNG\s+TY|CTY|CỔ\s+PHẦN|CP|TNHH)\s*)+/u, '')
    .trim()
    .split(/[\s-]+/u)[0]
    .replace(/^[^\p{L}\d]+|[^\p{L}\d]+$/gu, '') || 'CTY';
  const sequenceLabel = String(Math.max(0, Math.trunc(sequence))).padStart(2, '0');

  return `HĐ-${sequenceLabel}-${partnerCode}-${partnerContractNumber || fallbackSuffix}`;
};
