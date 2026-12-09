import type { SlipItem } from '../context/AppContext';

const normalizeContractNo = (value: unknown) =>
  String(value || '').trim().toLocaleLowerCase('vi');

const isValidDateString = (value: string) => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const [, yearText, monthText, dayText] = match;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day;
};

export const getFirstCompanyFrameReceiptDate = (
  contractNo: string,
  slips: readonly SlipItem[]
) => {
  const contractNoKey = normalizeContractNo(contractNo);
  if (!contractNoKey) return '';

  return slips
    .filter(slip => {
      if (!slip || slip.sourceReturnSlipId || slip.sourceContractId || slip.craftGroupLeader) return false;
      const type = String(slip.type || '').toUpperCase();
      const slipNo = String(slip.slipNo || '').toUpperCase();
      const isCompanyReceipt = type === 'NK' || type === 'NHAP' ||
        slipNo.startsWith('NK') || slipNo.startsWith('KS');
      return isCompanyReceipt &&
        normalizeContractNo(slip.contractNo) === contractNoKey &&
        isValidDateString(String(slip.date || '').slice(0, 10));
    })
    .reduce((firstDate, slip) => {
      const date = String(slip.date).slice(0, 10);
      return !firstDate || date < firstDate ? date : firstDate;
    }, '');
};

export const getKnittingDeadlineFromFirstFrameReceipt = (
  contractNo: string,
  slips: readonly SlipItem[]
) => {
  const firstReceiptDate = getFirstCompanyFrameReceiptDate(contractNo, slips);
  if (!firstReceiptDate) return '';

  const [year, month, day] = firstReceiptDate.split('-').map(Number);
  const deadline = new Date(Date.UTC(year, month - 1, day + 19));
  return `${deadline.getUTCFullYear()}-${String(deadline.getUTCMonth() + 1).padStart(2, '0')}-${String(deadline.getUTCDate()).padStart(2, '0')}`;
};
