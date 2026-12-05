import type {
  CategoryItem,
  ContractItem,
  DefectiveGoodsImportSlip,
  DepositSlip,
  ExpenseItem,
  KnittingExportSlip,
  SlipItem
} from '../context/AppContext';
import { getFrameStockRows } from './frameStock';
import { exportRowsToExcel } from './exportExcel';

export type AssistantReportType =
  | 'contracts'
  | 'companyContracts'
  | 'knittingContracts'
  | 'frameStock'
  | 'inventory'
  | 'knitting'
  | 'knittingMovements'
  | 'defectiveImports'
  | 'knittingStock'
  | 'materialsStock'
  | 'categories'
  | 'expenses'
  | 'cashflow'
  | 'revenueCosts'
  | 'all';

export const assistantReportOptions: Array<{
  type: AssistantReportType;
  label: string;
  phrases: string[];
}> = [
  { type: 'companyContracts', label: 'Hợp đồng công ty', phrases: ['hop dong cong ty', 'hop dong cty', 'hd cty'] },
  { type: 'knittingContracts', label: 'Hợp đồng tổ đan', phrases: ['hop dong to dan', 'hd to dan', 'hop dong dan', 'hd dan'] },
  { type: 'frameStock', label: 'NXT khung sơn', phrases: ['nxt khung son', 'bao cao khung son', 'ton kho khung son'] },
  { type: 'knittingStock', label: 'NXT hàng đan và sửa khoán', phrases: ['nxt hang dan va sua khoan', 'nxt hang dan sk', 'nxt hang dan', 'bao cao ton kho hang dan'] },
  { type: 'materialsStock', label: 'NXT nguyên phụ liệu', phrases: ['nxt nguyen phu lieu', 'bao cao nguyen phu lieu', 'nguyen phu lieu'] },
  { type: 'knittingMovements', label: 'Nhận và xuất hàng đan', phrases: ['nhan va xuat hang dan', 'nhan xuat hang dan', 'nhan hang dan', 'nhan hang tu to dan'] },
  { type: 'defectiveImports', label: 'Nhập hàng loại', phrases: ['nhap hang loai', 'hang loai', 'hang loi'] },
  { type: 'knitting', label: 'Phiếu xuất hàng đan', phrases: ['phieu xuat hang dan', 'xuat hang dan'] },
  { type: 'categories', label: 'Danh mục', phrases: ['danh muc'] },
  { type: 'expenses', label: 'Phiếu chi', phrases: ['phieu chi'] },
  { type: 'revenueCosts', label: 'Doanh thu và chi phí', phrases: ['doanh thu va chi phi', 'doanh thu chi phi', 'doanh thu'] },
  { type: 'cashflow', label: 'Thu chi', phrases: ['thu chi', 'thu va chi'] },
  { type: 'inventory', label: 'Phiếu kho', phrases: ['phieu kho'] },
  { type: 'contracts', label: 'Hợp đồng', phrases: ['hop dong'] },
  { type: 'all', label: 'Tổng hợp tất cả', phrases: ['tong hop tat ca', 'tat ca'] }
];

const reportPhrases = assistantReportOptions
  .flatMap(option => option.phrases.map(phrase => ({ phrase, type: option.type })))
  .sort((first, second) => second.phrase.length - first.phrase.length);

export const matchAssistantReportType = (normalizedCommand: string) =>
  reportPhrases.find(({ phrase }) => normalizedCommand.includes(phrase))?.type || null;

export interface AssistantReportData {
  contracts: ContractItem[];
  slips: SlipItem[];
  knittingExportSlips: KnittingExportSlip[];
  defectiveGoodsImportSlips: DefectiveGoodsImportSlip[];
  expenses: ExpenseItem[];
  depositSlips: DepositSlip[];
  products: CategoryItem[];
  materials: CategoryItem[];
  expensesCat: CategoryItem[];
  otherExpensesCat: CategoryItem[];
}

interface ReportFilters {
  contractNo?: string;
  productCode?: string;
  productName?: string;
  teamName?: string;
}

interface ReportRecord {
  cells: Array<string | number>;
  contractNo?: string;
  productCode?: string;
  productName?: string;
  teamName?: string;
  searchable?: string[];
  relatedContractNos?: string[];
  relatedTeamNames?: string[];
}

interface ReportSheet {
  label: string;
  sheetName: string;
  headers: string[];
  records: ReportRecord[];
}

const normalize = (value: unknown) =>
  String(value || '').toLocaleLowerCase('vi')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const includesNormalized = (value: unknown, query?: string) =>
  !query || normalize(value).includes(normalize(query));

const resolveReportFilters = (command: string, data: AssistantReportData): ReportFilters => {
  const query = normalize(command);
  const rawContractNo = /\b\d{2,}[-/]\d{2,}\b/u.exec(command)?.[0] ||
    /\b\d{2,}\s+\d{2,}\b/u.exec(query)?.[0];
  const contract = data.contracts.find(item =>
    item.contractNo && query.includes(normalize(item.contractNo))
  );
  const productCandidates = [
    ...data.products.map(item => ({ code: item.code, name: item.name })),
    ...data.materials.map(item => ({ code: item.code, name: item.name })),
    ...data.contracts.map(item => ({ code: item.productCode, name: item.productName })),
    ...data.slips.map(item => ({ code: item.productCode, name: item.productName })),
    ...data.knittingExportSlips.map(item => ({ code: item.productCode, name: item.productName })),
    ...data.defectiveGoodsImportSlips.map(item => ({ code: item.productCode, name: item.productName }))
  ];
  const hasProductMarker = ['ma hang', 'ma san pham', 'san pham'].some(marker => query.includes(marker));
  const productMarker = ['ma san pham', 'ma hang', 'san pham'].find(marker => query.includes(marker));
  const product = productCandidates
    .filter(candidate => candidate.code || candidate.name)
    .sort((first, second) => Math.max(normalize(second.code).length, normalize(second.name).length) -
      Math.max(normalize(first.code).length, normalize(first.name).length))
    .find(candidate => {
      const code = normalize(candidate.code);
      const name = normalize(candidate.name);
      const codeMentioned = code.length > 1 && query.includes(code);
      const nameMentioned = name.length > 3 && query.includes(name);
      return hasProductMarker ? codeMentioned || nameMentioned : codeMentioned && code.length > 3;
    });
  const explicitProductValue = productMarker
    ? query.slice(query.indexOf(productMarker) + productMarker.length).trim().split(' ')[0]
    : '';
  const teamName = data.contracts
    .map(item => item.craftGroupLeader || '')
    .filter(Boolean)
    .sort((first, second) => normalize(second).length - normalize(first).length)
    .find(name => normalize(name).length > 2 && query.includes(normalize(name)));

  return {
    contractNo: contract?.contractNo || (!hasProductMarker ? rawContractNo : undefined),
    productCode: product?.code || (hasProductMarker ? explicitProductValue : undefined),
    productName: hasProductMarker ? product?.name : undefined,
    teamName
  };
};

const matchesFilters = (record: ReportRecord, filters: ReportFilters) =>
  (!filters.contractNo ||
    includesNormalized(record.contractNo, filters.contractNo) ||
    (record.relatedContractNos || []).some(value => includesNormalized(value, filters.contractNo))) &&
  ((!filters.productCode && !filters.productName) ||
    Boolean(filters.productCode && includesNormalized(record.productCode, filters.productCode)) ||
    Boolean(filters.productName && includesNormalized(record.productName, filters.productName)) ||
    (record.searchable || []).some(value =>
      (filters.productCode && includesNormalized(value, filters.productCode)) ||
      (filters.productName && includesNormalized(value, filters.productName))
    )) &&
  (!filters.teamName ||
    includesNormalized(record.teamName, filters.teamName) ||
    (record.relatedTeamNames || []).some(value => includesNormalized(value, filters.teamName)));

const contractTeam = (contracts: ContractItem[], contractNo?: string, contractId?: number | string) =>
  contracts.find(contract =>
    (contractId !== undefined && String(contract.id) === String(contractId)) ||
    (contractNo && normalize(contract.contractNo) === normalize(contractNo))
  )?.craftGroupLeader || '';

const contractRecords = (contracts: ContractItem[]): ReportRecord[] =>
  contracts.map(contract => ({
    contractNo: contract.contractNo,
    productCode: contract.productCode,
    productName: contract.productName,
    teamName: contract.craftGroupLeader,
    cells: [
      contract.contractType === 'SUB' ? 'Tổ đan' : 'Công ty',
      contract.contractNo || '',
      contract.contractType === 'SUB'
        ? contract.craftGroupLeader || ''
        : contract.companyName || contract.company || contract.partner || '',
      contract.productCode || '',
      contract.productName || '',
      Number(contract.quantity) || 0,
      contract.unit || '',
      contract.dueDate || '',
      contract.isLiquidated ? 'Đã thanh lý' : 'Đang thực hiện'
    ]
  }));

const inventoryRecords = (slips: SlipItem[], contracts: ContractItem[]): ReportRecord[] =>
  slips.map(slip => ({
    contractNo: slip.contractNo,
    productCode: slip.productCode,
    productName: slip.productName,
    teamName: slip.craftGroupLeader || contractTeam(contracts, slip.contractNo, slip.sourceContractId),
    cells: [
      slip.date || '',
      slip.slipNo || '',
      slip.type || '',
      slip.contractNo || '',
      slip.craftGroupLeader || contractTeam(contracts, slip.contractNo, slip.sourceContractId),
      slip.productCode || '',
      slip.productName || '',
      Number(slip.quantity) || 0,
      slip.unit || '',
      slip.partnerName || slip.partner || '',
      slip.note || ''
    ]
  }));

const knittingExportRecords = (slips: KnittingExportSlip[], contracts: ContractItem[]): ReportRecord[] =>
  slips.map(slip => ({
    contractNo: slip.sourceContractNo || slip.companyBContractNo || slip.parentContractNo,
    productCode: slip.productCode,
    productName: slip.productName,
    teamName: contractTeam(contracts, slip.sourceContractNo, slip.sourceContractId),
    cells: [
      slip.date || '',
      slip.slipNo || '',
      slip.sourceContractNo || '',
      slip.companyBContractNo || slip.parentContractNo || '',
      contractTeam(contracts, slip.sourceContractNo, slip.sourceContractId),
      slip.productCode || '',
      slip.productName || '',
      Number(slip.goodContractQuantity) || 0,
      Number(slip.defectiveContractQuantity) || 0,
      slip.unit || '',
      slip.receivingDriver || '',
      slip.note || ''
    ]
  }));

const defectiveImportRecords = (slips: DefectiveGoodsImportSlip[], contracts: ContractItem[]): ReportRecord[] =>
  slips.map(slip => ({
    contractNo: slip.sourceContractNo || slip.companyBContractNo || slip.parentContractNo,
    productCode: slip.productCode,
    productName: slip.productName,
    teamName: contractTeam(contracts, slip.sourceContractNo, slip.sourceContractId),
    cells: [
      slip.date || '',
      slip.slipNo || '',
      slip.sourceContractNo || '',
      slip.companyBContractNo || slip.parentContractNo || '',
      contractTeam(contracts, slip.sourceContractNo, slip.sourceContractId),
      slip.productCode || '',
      slip.productName || '',
      Number(slip.quantity) || 0,
      slip.unit || '',
      slip.note || ''
    ]
  }));

const cashflowRecords = (deposits: DepositSlip[], expenses: ExpenseItem[]): ReportRecord[] => [
  ...deposits.map(slip => ({
    contractNo: slip.contractNo,
    cells: [
      slip.date || '',
      'Thu tiền cọc',
      slip.depositSlipNo || '',
      slip.contractNo || '',
      slip.handler || '',
      Number(slip.amount) || 0,
      slip.paymentMethod || '',
      slip.note || ''
    ]
  })),
  ...expenses.map(expense => ({
    searchable: (expense.items || []).flatMap(item => [item.sourceCode || '', item.name || '']),
    cells: [
      expense.date || '',
      'Chi phí',
      expense.expenseCode || '',
      '',
      expense.expenseName || expense.category || '',
      Number(expense.amount) || 0,
      expense.paymentMethod || '',
      expense.note || ''
    ]
  }))
];

const getMaterialRecords = (data: AssistantReportData): ReportRecord[] => {
  const stock = new Map<string, {
    code: string;
    name: string;
    unit: string;
    incoming: number;
    outgoing: number;
    contractNos: Set<string>;
    teamNames: Set<string>;
  }>();
  const findMaterial = (line: {
    materialCode?: string;
    materialName?: string;
    materialId?: number | string;
  }) => data.materials.find(material =>
    (line.materialId !== undefined && String(material.id) === String(line.materialId)) ||
    (line.materialCode && normalize(material.code) === normalize(line.materialCode)) ||
    (line.materialName && normalize(material.name) === normalize(line.materialName))
  );
  const addMaterial = (
    line: { materialCode?: string; materialName?: string; materialId?: number | string; quantity?: number; unit?: string },
    direction: 'incoming' | 'outgoing',
    contract?: ContractItem
  ) => {
    const catalog = findMaterial(line);
    const code = String(catalog?.code || line.materialCode || '').trim();
    const name = String(catalog?.name || line.materialName || '').trim();
    const quantity = Number(line.quantity) || 0;
    if (!name || quantity <= 0) return;
    const key = String(catalog?.id || code || name).toLocaleLowerCase('vi');
    const current = stock.get(key) || {
      code,
      name,
      unit: String(line.unit || catalog?.unit || ''),
      incoming: 0,
      outgoing: 0,
      contractNos: new Set<string>(),
      teamNames: new Set<string>()
    };
    current[direction] += quantity;
    if (contract?.contractNo) current.contractNos.add(contract.contractNo);
    if (contract?.craftGroupLeader) current.teamNames.add(contract.craftGroupLeader);
    stock.set(key, current);
  };

  data.slips.forEach(slip => {
    const type = String(slip.type || '').toUpperCase();
    const isCompanyReceipt = type === 'NK' || type === 'NHAP' ||
      (type === 'NK_KHUNG' && !slip.sourceContractId && !slip.sourceReturnSlipId && !slip.craftGroupLeader);
    if (isCompanyReceipt) {
      (slip.accompanyingMaterials || []).forEach(line => addMaterial(line, 'incoming'));
    }
    if (type === 'XUAT_SUA_KHOAN') {
      const contract = data.contracts.find(item =>
        (slip.sourceContractId !== undefined && String(item.id) === String(slip.sourceContractId)) ||
        (slip.contractNo && normalize(item.contractNo) === normalize(slip.contractNo))
      );
      (slip.accompanyingMaterials || []).forEach(line => addMaterial(line, 'outgoing', contract));
    }
  });
  data.contracts.filter(contract => contract.contractType === 'SUB').forEach(contract => {
    (contract.accompanyingMaterials || []).forEach(line => addMaterial(line, 'outgoing', contract));
  });
  data.expenses.forEach(expense => {
    (expense.items || []).forEach(item => {
      const isMaterial = item.sourceType === 'Nguyên liệu' ||
        data.materials.some(material =>
          item.sourceCode && normalize(material.code) === normalize(item.sourceCode)
        );
      if (isMaterial) {
        addMaterial({
          materialCode: item.sourceCode,
          materialName: item.name,
          quantity: item.quantity,
          unit: item.unit
        }, 'incoming');
      }
    });
  });

  return Array.from(stock.values()).map(item => ({
    productCode: item.code,
    productName: item.name,
    relatedContractNos: Array.from(item.contractNos),
    relatedTeamNames: Array.from(item.teamNames),
    cells: [
      item.code,
      item.name,
      item.unit,
      item.incoming,
      item.outgoing,
      item.incoming - item.outgoing
    ]
  }));
};

const createReportSheet = (
  type: AssistantReportType,
  data: AssistantReportData
): ReportSheet => {
  const contracts = contractRecords(data.contracts);
  const companyContracts = contracts.filter((_, index) => data.contracts[index]?.contractType !== 'SUB');
  const knittingContracts = contracts.filter((_, index) => data.contracts[index]?.contractType === 'SUB');
  const inventory = inventoryRecords(data.slips, data.contracts);
  const knittingExports = knittingExportRecords(data.knittingExportSlips, data.contracts);
  const defectiveImports = defectiveImportRecords(data.defectiveGoodsImportSlips, data.contracts);
  const cashflow = cashflowRecords(data.depositSlips, data.expenses);
  const frameStock = getFrameStockRows(data.products, data.contracts, data.slips, '', '').map(row => {
    const relatedContracts = data.contracts.filter(contract =>
      normalize(contract.productCode) === normalize(row.productCode)
    );
    return {
      productCode: row.productCode,
      productName: row.productName,
      teamName: relatedContracts.find(contract => contract.craftGroupLeader)?.craftGroupLeader,
      relatedContractNos: relatedContracts.map(contract => contract.contractNo),
      relatedTeamNames: relatedContracts.map(contract => contract.craftGroupLeader || ''),
      cells: [
        row.productCode,
        row.productName || '',
        row.opening,
        row.inbound,
        row.outbound,
        row.closing,
        row.exceedsArtisanExports ? 'Vượt quá số khung đã xuất' : row.note
      ]
    };
  });

  const knittingReceipts: ReportRecord[] = data.contracts
    .filter(contract => contract.contractType === 'SUB')
    .flatMap(contract => (contract.receivedGoodsLogs || []).map(log => ({
      contractNo: contract.contractNo,
      productCode: contract.productCode,
      productName: contract.productName,
      teamName: contract.craftGroupLeader,
      cells: [
        log.receivedDate || '',
        'Nhận hàng đan',
        contract.contractNo || '',
        contract.contractNo || '',
        contract.craftGroupLeader || '',
        contract.productCode || '',
        contract.productName || '',
        Number(log.quantity) || 0,
        0,
        contract.unit || '',
        log.note || ''
      ]
    })));

  const materialStock = getMaterialRecords(data);
  const categories: ReportRecord[] = [
    ...data.products.map(item => ({
      productCode: item.code,
      productName: item.name,
      cells: ['Sản phẩm', item.code || '', item.name || '', item.unit || '', item.note || '']
    })),
    ...data.materials.map(item => ({
      productCode: item.code,
      productName: item.name,
      cells: ['Nguyên phụ liệu', item.code || '', item.name || '', item.unit || '', item.note || '']
    })),
    ...[...data.expensesCat, ...data.otherExpensesCat].map(item => ({
      productCode: item.code,
      productName: item.name,
      cells: ['Khoản chi', item.code || '', item.name || '', item.unit || '', item.note || '']
    }))
  ];

  const expenseRecords = data.expenses.map(expense => ({
    searchable: (expense.items || []).flatMap(item => [item.sourceCode || '', item.name || '']),
    cells: [
      expense.date || '',
      expense.expenseCode || '',
      expense.category || '',
      expense.expenseName || '',
      expense.supplierName || expense.handler || '',
      Number(expense.amount) || 0,
      expense.paymentMethod || '',
      expense.note || ''
    ]
  }));
  const revenueCosts: ReportRecord[] = [
    ...data.contracts.filter(contract => contract.contractType !== 'SUB').map(contract => ({
      contractNo: contract.contractNo,
      productCode: contract.productCode,
      productName: contract.productName,
      cells: [
        contract.completionSettlement?.settledAt || contract.dueDate || '',
        'Doanh thu hợp đồng',
        contract.contractNo || '',
        contract.companyName || contract.company || contract.partner || '',
        contract.productCode || '',
        contract.productName || '',
        Number(contract.totalActualExported) || 0,
        contract.unit || '',
        Number(contract.completionSettlement?.acceptedGoodsValue) ||
          (Number(contract.totalActualExported) || 0) * (Number(contract.unitPrice) || 0)
      ]
    })),
    ...data.expenses.map(expense => ({
      cells: [
        expense.date || '',
        'Chi phí',
        expense.expenseCode || '',
        expense.expenseName || expense.category || '',
        expense.supplierName || expense.handler || '',
        '',
        '',
        '',
        Number(expense.amount) || 0
      ]
    }))
  ];

  const knittingStock = [
    ...knittingReceipts,
    ...knittingExports.map(record => ({
      ...record,
      cells: [
        record.cells[0],
        'Xuất hàng đan',
        record.cells[1],
        record.cells[2],
        record.cells[4],
        record.cells[5],
        record.cells[6],
        record.cells[7],
        record.cells[8],
        record.cells[9],
        record.cells[11]
      ]
    })),
    ...defectiveImports.map(record => ({
      ...record,
      cells: [
        record.cells[0],
        'Nhập hàng loại',
        record.cells[1],
        record.cells[2],
        record.cells[4],
        record.cells[5],
        record.cells[6],
        record.cells[7],
        0,
        record.cells[8],
        record.cells[9]
      ]
    })),
    ...inventory
      .filter(record => normalize(record.cells[2]).includes('sua khoan'))
      .map(record => ({
        ...record,
        cells: [
          record.cells[0],
          record.cells[2],
          record.cells[1],
          record.cells[3],
          record.cells[4],
          record.cells[5],
          record.cells[6],
          normalize(record.cells[2]).includes('nhap') ? record.cells[7] : 0,
          normalize(record.cells[2]).includes('xuat') ? record.cells[7] : 0,
          record.cells[8],
          record.cells[10]
        ]
      }))
  ];

  const allRecords: ReportRecord[] = [
    ...contracts.map(record => ({
      ...record,
      cells: ['Hợp đồng', ...record.cells]
    })),
    ...inventory.map(record => ({
      ...record,
      cells: ['Phiếu kho', ...record.cells]
    })),
    ...knittingExports.map(record => ({
      ...record,
      cells: ['Xuất hàng đan', ...record.cells]
    })),
    ...defectiveImports.map(record => ({
      ...record,
      cells: ['Nhập hàng loại', ...record.cells]
    })),
    ...cashflow.map(record => ({
      ...record,
      cells: ['Thu chi', ...record.cells]
    }))
  ];

  const report: Record<AssistantReportType, ReportSheet> = {
    contracts: { label: 'Hợp đồng', sheetName: 'Hop_dong', headers: ['Loại hợp đồng', 'Số hợp đồng', 'Bên giao hoặc tổ đan', 'Mã hàng', 'Tên hàng', 'Số lượng', 'Đơn vị', 'Ngày giao', 'Trạng thái'], records: contracts },
    companyContracts: { label: 'Hợp đồng công ty', sheetName: 'HD_CTY', headers: ['Loại hợp đồng', 'Số hợp đồng', 'Công ty', 'Mã hàng', 'Tên hàng', 'Số lượng', 'Đơn vị', 'Ngày giao', 'Trạng thái'], records: companyContracts },
    knittingContracts: { label: 'Hợp đồng tổ đan', sheetName: 'HD_To_Dan', headers: ['Loại hợp đồng', 'Số hợp đồng', 'Tổ đan', 'Mã hàng', 'Tên hàng', 'Số lượng', 'Đơn vị', 'Ngày giao', 'Trạng thái'], records: knittingContracts },
    frameStock: { label: 'NXT khung sơn', sheetName: 'NXT_Khung_Son', headers: ['Mã hàng', 'Tên hàng', 'Tồn đầu', 'Nhập', 'Xuất', 'Tồn cuối', 'Ghi chú'], records: frameStock },
    inventory: { label: 'Phiếu kho', sheetName: 'Phieu_kho', headers: ['Ngày', 'Số phiếu', 'Loại phiếu', 'Số hợp đồng', 'Tổ đan', 'Mã hàng', 'Tên hàng', 'Số lượng', 'Đơn vị', 'Đối tác', 'Ghi chú'], records: inventory },
    knitting: { label: 'Phiếu xuất hàng đan', sheetName: 'Xuat_hang_dan', headers: ['Ngày', 'Số phiếu', 'HĐ Tổ đan', 'HĐ Công ty', 'Tổ đan', 'Mã hàng', 'Tên hàng', 'Số lượng đạt', 'Số lượng lỗi', 'Đơn vị', 'Tài xế', 'Ghi chú'], records: knittingExports },
    knittingMovements: {
      label: 'Nhận và xuất hàng đan',
      sheetName: 'Nhan_Xuat_Hang_Dan',
      headers: ['Ngày', 'Loại giao dịch', 'Số hợp đồng', 'Tổ đan', 'Mã hàng', 'Tên hàng', 'Số lượng', 'Đơn vị', 'Ghi chú'],
      records: [
        ...knittingReceipts.map(record => ({
          ...record,
          cells: [
            record.cells[0],
            record.cells[1],
            record.cells[3],
            record.cells[4],
            record.cells[5],
            record.cells[6],
            record.cells[7],
            record.cells[9],
            record.cells[10]
          ]
        })),
        ...knittingExports.map(record => ({
          ...record,
          cells: [
            record.cells[0],
            'Xuất hàng đan',
            record.cells[2],
            record.teamName || '',
            record.cells[5],
            record.cells[6],
            record.cells[7],
            record.cells[9],
            record.cells[11]
          ]
        }))
      ]
    },
    defectiveImports: { label: 'Nhập hàng loại', sheetName: 'Nhap_hang_loai', headers: ['Ngày', 'Số phiếu', 'HĐ Tổ đan', 'HĐ Công ty', 'Tổ đan', 'Mã hàng', 'Tên hàng', 'Số lượng', 'Đơn vị', 'Ghi chú'], records: defectiveImports },
    knittingStock: { label: 'NXT hàng đan và sửa khoán', sheetName: 'NXT_Hang_Dan_SK', headers: ['Ngày', 'Loại giao dịch', 'Số chứng từ', 'Số hợp đồng', 'Tổ đan', 'Mã hàng', 'Tên hàng', 'Số lượng vào hoặc đạt', 'Số lượng lỗi hoặc xuất', 'Đơn vị', 'Ghi chú'], records: knittingStock },
    materialsStock: { label: 'NXT nguyên phụ liệu', sheetName: 'NXT_Nguyen_Phu_Lieu', headers: ['Mã nguyên phụ liệu', 'Tên nguyên phụ liệu', 'Đơn vị', 'Tổng nhập', 'Tổng xuất', 'Chênh lệch nhập xuất'], records: materialStock },
    categories: { label: 'Danh mục', sheetName: 'Danh_muc', headers: ['Nhóm danh mục', 'Mã', 'Tên', 'Đơn vị', 'Ghi chú'], records: categories },
    expenses: { label: 'Phiếu chi', sheetName: 'Phieu_chi', headers: ['Ngày', 'Số phiếu', 'Khoản mục', 'Nội dung', 'Nhà cung cấp hoặc người chi', 'Số tiền', 'Phương thức', 'Ghi chú'], records: expenseRecords },
    cashflow: { label: 'Thu chi', sheetName: 'Thu_chi', headers: ['Ngày', 'Loại', 'Số chứng từ', 'Số hợp đồng', 'Đối tượng hoặc nội dung', 'Số tiền', 'Phương thức', 'Ghi chú'], records: cashflow },
    revenueCosts: { label: 'Doanh thu và chi phí', sheetName: 'Doanh_Thu_Chi_Phi', headers: ['Ngày ghi nhận', 'Loại', 'Số hợp đồng hoặc phiếu', 'Đối tượng', 'Mã hàng', 'Tên hàng', 'Số lượng', 'Đơn vị', 'Giá trị'], records: revenueCosts },
    all: { label: 'Tổng hợp tất cả', sheetName: 'Tong_hop', headers: ['Nhóm báo cáo', 'Dữ liệu'], records: allRecords.map(record => ({ ...record, cells: [record.cells[0], record.cells.slice(1).join(' | ')] })) }
  };
  return report[type];
};

export const exportAssistantReport = async (
  type: AssistantReportType,
  data: AssistantReportData,
  command = ''
) => {
  const sheet = createReportSheet(type, data);
  const filters = resolveReportFilters(command, data);
  const records = sheet.records.filter(record => matchesFilters(record, filters));
  if (records.length === 0) {
    const filterDescription = [
      filters.contractNo ? `hợp đồng ${filters.contractNo}` : '',
      filters.productCode ? `mã hàng ${filters.productCode}` : '',
      filters.teamName ? `tổ ${filters.teamName}` : ''
    ].filter(Boolean).join(', ');
    return filterDescription
      ? `Không có dữ liệu báo cáo ${sheet.label} phù hợp với ${filterDescription} trong phiên hiện tại.`
      : `Báo cáo ${sheet.label} chưa có dữ liệu trong phiên hiện tại.`;
  }

  const filtersForFilename = {
    Hop_dong: filters.contractNo,
    Ma_hang: filters.productCode,
    To_dan: filters.teamName
  };
  const succeeded = await exportRowsToExcel({
    fileNamePrefix: sheet.label,
    sheetName: sheet.sheetName,
    headers: sheet.headers,
    rows: records.map(record => record.cells),
    filters: filtersForFilename
  });
  return succeeded
    ? `Đã tải báo cáo ${sheet.label}.`
    : `Không thể tải báo cáo ${sheet.label}. Vui lòng thử lại.`;
};
