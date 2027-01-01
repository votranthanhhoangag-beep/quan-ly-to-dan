export const generateContractNumber = (
  contractType: 'PARENT' | 'SUB',
  sequence: number,
  year2Digit: string
) => {
  const sequenceLabel = String(Math.max(0, Math.trunc(sequence))).padStart(2, '0');
  const typeLabel = contractType === 'PARENT' ? 'CTY' : 'ĐAN';

  return `HĐ-${sequenceLabel}-${typeLabel}-${year2Digit}`;
};
