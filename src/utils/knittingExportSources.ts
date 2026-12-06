import type { ContractItem, KnittingExportSlip, SlipItem } from '../context/AppContext';

const getReceiptKey = (contractId: number | string, receiptId: string) =>
  `${String(contractId)}::${String(receiptId)}`;

const getRepairReceiptSourceIds = (slip: SlipItem) => {
  const lineIds = Array.isArray(slip.repairLines)
    ? slip.repairLines
      .filter(line => line && typeof line === 'object')
      .map((line, index) => String(line.id || `repair-line-${slip.id}-${index}`))
    : [String(slip.id)];
  return lineIds.map(lineId => `repair-${slip.id}-${lineId}`);
};

export const getCurrentKnittingExportSlips = (
  contracts: ContractItem[],
  slips: SlipItem[],
  knittingExportSlips: KnittingExportSlip[]
) => {
  const contractIds = new Set(contracts.map(contract => String(contract.id)));
  const activeContractReceiptKeys = new Set(contracts.flatMap(contract =>
    (Array.isArray(contract.receivedGoodsLogs) ? contract.receivedGoodsLogs : [])
      .map(log => getReceiptKey(contract.id, String(log.id)))
  ));
  const activeRepairReceiptIds = new Set(slips
    .filter(slip => slip.type === 'NHAN_SUA_KHOAN')
    .flatMap(getRepairReceiptSourceIds));

  return knittingExportSlips.filter(slip => {
    const sourceReferences = Array.isArray(slip.sourceAllocations) && slip.sourceAllocations.length > 0
      ? slip.sourceAllocations
      : [{ sourceContractId: slip.sourceContractId, sourceReceiptId: slip.sourceReceiptId }];
    return sourceReferences.some(reference => {
      const contractId = String(reference.sourceContractId);
      const receiptId = String(reference.sourceReceiptId || '');
      return contractIds.has(contractId) && Boolean(receiptId) && (
        activeContractReceiptKeys.has(getReceiptKey(reference.sourceContractId, receiptId)) ||
        activeRepairReceiptIds.has(receiptId)
      );
    });
  });
};

export const getCurrentGradedKnittingExportSlips = (
  contracts: ContractItem[],
  slips: SlipItem[],
  knittingExportSlips: KnittingExportSlip[]
) => getCurrentKnittingExportSlips(contracts, slips, knittingExportSlips)
  .filter(slip => slip.is_graded !== false);
