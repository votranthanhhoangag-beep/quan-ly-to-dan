import { createContext, useCallback, useContext, useRef, type ReactNode } from 'react';
import { useApp, type ContractItem } from '../context/AppContext';
import { useAuth } from '../context/AuthContext';
import { analyzeAiAssistant } from '../utils/aiAssistantAnalyzer';
import {
  exportAssistantReport,
  matchAssistantReportType,
  type AssistantReportType
} from '../utils/assistantReportExport';
import {
  clickMatchingButton,
  clickMatchingTabOrFilter,
  executeTableRowCommand,
  fillOrSelectDirect,
  confirmVoiceAction,
  selectDropdownOption
} from '../utils/voiceControlActions';
import { useTroLyWake, type TroLyVoiceMode } from '../hooks/useTroLyWake';
import { useAutoFieldScanner } from '../hooks/useAutoFieldScanner';
import { getSpokenContractCode } from '../utils/speechText';
import {
  getFocusedVoiceFieldLabel,
  getNextAvailableVoiceField,
  isProtectedVoiceField,
  processAutoFieldVoiceCommand,
  scanVisibleVoiceFields,
  type AutoVoiceField
} from '../utils/autoFieldScanner';

type VoiceMode = TroLyVoiceMode;

interface VoiceContextValue {
  mode: VoiceMode;
  enabled: boolean;
  error: string;
  heard: string;
  result: string;
  wakeWord: string;
  setWakeWord: (value: string) => void;
  toggle: () => void;
  submitCommand: (commandText: string) => Promise<string>;
}
const VoiceContext = createContext<VoiceContextValue | null>(null);

const normalize = (value: string) => value
  .toLocaleLowerCase('vi')
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .replace(/đ/g, 'd')
  .replace(/[^a-z0-9\s]/g, ' ')
  .replace(/\s+/g, ' ')
  .trim();

const destinations: Array<{ tabId: string; phrases: string[]; label: string }> = [
  { tabId: 'inventoryStockReport', phrases: ['bao cao nxt hang dan', 'bao cao nxt'], label: 'Báo cáo NXT hàng đan' },
  { tabId: 'dashboard', phrases: ['trang chu', 'tong quan', 'dashboard'], label: 'Dashboard' },
  { tabId: 'categories', phrases: ['quan ly danh muc', 'danh muc'], label: 'Quản lý danh mục' },
  { tabId: 'contracts', phrases: ['quan ly hop dong', 'quan ly hd dan', 'hop dong', 'hd dan', 'hd cty', 'hd cong ty', 'hop dong cty'], label: 'Quản Lý HĐ Đan' },
  { tabId: 'inventory', phrases: ['bao cao khung son', 'bao cao ton kho', 'ton kho', 'phieu nhap', 'nhap xuat khung son'], label: 'Báo cáo khung sơn' },
  { tabId: 'exportFrame', phrases: ['nhan hang dan', 'nhan hang tu to dan'], label: 'Nhận hàng đan' },
  { tabId: 'knittingExport', phrases: ['xuat hang dan'], label: 'Xuất hàng đan' },
  { tabId: 'defectiveGoodsImport', phrases: ['nhap hang loai', 'hang loi'], label: 'Nhập hàng loại' },
  { tabId: 'materialStockReport', phrases: ['bao cao nguyen phu lieu'], label: 'Báo cáo nguyên phụ liệu' },
  { tabId: 'expenses', phrases: ['quan ly phieu chi', 'phieu chi'], label: 'Quản lý phiếu chi' },
  { tabId: 'vehicles', phrases: ['quan ly xe', 'nhat trinh xe'], label: 'Quản lý xe' },
  { tabId: 'tax', phrases: ['doanh thu va chi phi', 'doanh thu', 'chi phi'], label: 'Doanh thu và chi phí' },
  { tabId: 'systemSettings', phrases: ['cau hinh he thong', 'cai dat he thong'], label: 'Cấu hình hệ thống' },
  { tabId: 'userManagement', phrases: ['quan ly nguoi dung'], label: 'Quản lý người dùng' },
  { tabId: 'auditLogs', phrases: ['lich su thao tac'], label: 'Lịch sử thao tác' }
];

const isVoiceNotesNavigation = (command: string) =>
  /^(?:(?:mo bang|mo|vao|hien thi)\s+)?(?:ghi chu|so tay ghi chu|nhat ky ghi chu)$/u.test(command);

const isMoveToFieldCommand = (command: string) =>
  /^(?:(?:hay|tro ly)\s+)?(?:di chuyen(?: toi| den| sang)? o|di chuyen|chuyen o|chuyen den o|chuyen sang o|toi o|den o|di den o|toi truong|den truong)$/u.test(command);

const isStartVoiceFillCommand = (command: string) =>
  /^(?:(?:hay|tro ly)\s+)?(?:dien|nhap)(?:\s+(?:du lieu|thong tin))?(?:\s+vao(?:\s+(?:o|truong)(?:\s+(?:nay|hien tai))?)?)?$/u.test(command);

const isStopVoiceFillCommand = (command: string) =>
  /^(?:xong|dung dien|ket thuc dien)$/u.test(command);

const isContinueVoiceFillCommand = (command: string) =>
  /^(?:tiep tuc|tiep tuc dien|dien tiep)$/u.test(command);

const isPureDestinationNavigation = (command: string) =>
  isVoiceNotesNavigation(command) ||
  destinations.some(destination => destination.phrases.includes(command));

const isExplicitDestinationNavigation = (command: string) => {
  const explicitNavigation = /^(?:mo|vao|xem|chuyen sang|chuyen den)\b/u.test(command) &&
    !/^(?:mo|vao|chuyen sang|chuyen den)\s+o\b/u.test(command);
  return explicitNavigation && (
    isVoiceNotesNavigation(command) ||
    destinations.some(destination => destination.phrases.some(phrase => command.includes(phrase)))
  );
};

const runAllVoiceTasks = (transcript: string): string | Promise<string> => {
  const normalized = normalize(transcript);
  const confirmationResult = confirmVoiceAction(transcript);
  if (confirmationResult) return confirmationResult;
  if (isVoiceNotesNavigation(normalized)) {
    window.dispatchEvent(new Event('erp:voice-open-notes'));
    return 'Đã mở Ghi chú.';
  }
  const directFillResult = fillOrSelectDirect(transcript);
  if (directFillResult) return directFillResult;
  const rowResult = executeTableRowCommand(transcript);
  if (rowResult) return rowResult;
  const tabResult = clickMatchingTabOrFilter(transcript);
  if (tabResult) return tabResult;
  const buttonResult = clickMatchingButton(transcript);
  if (buttonResult) return buttonResult;
  const dropdownResult = selectDropdownOption(transcript);
  if (dropdownResult) return dropdownResult;
  const destination = destinations.find(item => item.phrases.some(phrase =>
    normalized.includes(phrase)
  ));
  if (destination) {
    const request = new CustomEvent<{ tabId: string; accepted: boolean }>('erp:voice-navigation', {
      detail: { tabId: destination.tabId, accepted: false }
    });
    window.dispatchEvent(request);
    if (destination.tabId === 'contracts' &&
      /(?:tao hd cty|tao hd cong ty|tao hop dong cong ty|hop dong cty|hop dong cong ty|hd cty|hd cong ty)/u.test(normalized)) {
      return request.detail.accepted
        ? 'Đã mở Quản Lý HĐ Đan, phần 1. Tạo HĐ CTY.'
        : 'Tài khoản hiện không có quyền mở Quản Lý HĐ Đan.';
    }
    return request.detail.accepted
      ? `Đã chuyển đến ${destination.label}.`
      : `Tài khoản hiện không có quyền mở ${destination.label}.`;
  }
  return `Chưa nhận ra lệnh “${transcript}”. Hãy thử “Điền số lượng 300”, “Chọn tổ đan [tên]” hoặc “Hoàn thành hợp đồng [số HĐ]”.`;
};

const normalizeDateKey = (value: string) => {
  const dateValue = value.trim();
  const isoMatch = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(dateValue);
  if (isoMatch) {
    return `${isoMatch[1]}-${isoMatch[2].padStart(2, '0')}-${isoMatch[3].padStart(2, '0')}`;
  }
  const localMatch = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(dateValue);
  return localMatch
    ? `${localMatch[3]}-${localMatch[2].padStart(2, '0')}-${localMatch[1].padStart(2, '0')}`
    : '';
};

const getTodayWorkSummary = (
  slips: ReturnType<typeof useApp>['slips'],
  knittingExportSlips: ReturnType<typeof useApp>['knittingExportSlips'],
  expenses: ReturnType<typeof useApp>['expenses'],
  depositSlips: ReturnType<typeof useApp>['depositSlips'],
  defectiveGoodsImportSlips: ReturnType<typeof useApp>['defectiveGoodsImportSlips'],
  mileageLogs: ReturnType<typeof useApp>['mileageLogs']
) => {
  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const isToday = (date?: string) => Boolean(date && normalizeDateKey(date) === today);
  const todaySlips = slips.filter(slip => isToday(slip.date));
  const todayKnittingExports = knittingExportSlips.filter(slip => isToday(slip.date));
  const todayExpenses = expenses.filter(expense => isToday(expense.date));
  const todayDeposits = depositSlips.filter(slip => isToday(slip.date));
  const todayDefectiveImports = defectiveGoodsImportSlips.filter(slip => isToday(slip.date));
  const todayMileageLogs = mileageLogs.filter(log => isToday(log.date));
  const documentDetails: string[] = [];
  const sections: string[] = [];

  if (todaySlips.length > 0) {
    const counts = new Map<string, number>();
    todaySlips.forEach(slip => {
      const type = normalize(slip.type);
      const group = type.includes('sua khoan')
        ? 'sửa khoán'
        : type.includes('nk khung')
          ? 'nhập khung sơn'
          : type.includes('nhan hang')
            ? 'nhận hàng đan'
            : type.includes('nhap') || type === 'nk' || type.startsWith('nk ')
              ? 'nhập kho'
              : type.includes('xuat')
                ? 'xuất kho'
                : 'chứng từ kho khác';
      counts.set(group, (counts.get(group) || 0) + 1);
    });
    const breakdown = Array.from(counts.entries())
      .map(([group, count]) => `${count} phiếu ${group}`)
      .join(', ');
    documentDetails.push(`${todaySlips.length} phiếu kho, gồm ${breakdown}`);
  }

  if (todayKnittingExports.length > 0) {
    const quantitiesByUnit = new Map<string, { good: number; defective: number }>();
    todayKnittingExports.forEach(slip => {
      const unit = slip.unit || 'sản phẩm';
      const totals = quantitiesByUnit.get(unit) || { good: 0, defective: 0 };
      totals.good += Number(slip.goodContractQuantity) || 0;
      totals.defective += Number(slip.defectiveContractQuantity) || 0;
      quantitiesByUnit.set(unit, totals);
    });
    const quantities = Array.from(quantitiesByUnit.entries())
      .map(([unit, totals]) => `đạt ${totals.good.toLocaleString('vi-VN')} ${unit} và lỗi ${totals.defective.toLocaleString('vi-VN')} ${unit}`)
      .join(', ');
    documentDetails.push(`${todayKnittingExports.length} phiếu xuất hàng đan, ${quantities}`);
  }

  if (todayDefectiveImports.length > 0) {
    const quantitiesByUnit = new Map<string, number>();
    todayDefectiveImports.forEach(slip => {
      const unit = slip.unit || 'sản phẩm';
      quantitiesByUnit.set(unit, (quantitiesByUnit.get(unit) || 0) + (Number(slip.quantity) || 0));
    });
    const quantities = Array.from(quantitiesByUnit.entries())
      .map(([unit, quantity]) => `${quantity.toLocaleString('vi-VN')} ${unit}`)
      .join(', ');
    documentDetails.push(`${todayDefectiveImports.length} phiếu nhập hàng lỗi, tổng ${quantities}`);
  }

  if (todayDeposits.length > 0) {
    const total = todayDeposits.reduce((sum, slip) => sum + (Number(slip.amount) || 0), 0);
    documentDetails.push(`${todayDeposits.length} phiếu thu tiền cọc, tổng ${total.toLocaleString('vi-VN')} đồng`);
  }

  if (todayExpenses.length > 0) {
    const total = todayExpenses.reduce((sum, expense) => sum + (Number(expense.amount) || 0), 0);
    documentDetails.push(`${todayExpenses.length} phiếu chi, tổng ${total.toLocaleString('vi-VN')} đồng`);
  }

  if (documentDetails.length > 0) {
    sections.push(`Kho, chứng từ và tổ đan. ${documentDetails.join('. ')}.`);
  }

  if (todayMileageLogs.length > 0) {
    const totalKm = todayMileageLogs.reduce((sum, log) => sum + (Number(log.totalKmRun) || 0), 0);
    sections.push(`Nhật trình xe. Có ${todayMileageLogs.length} lượt ghi nhận, tổng quãng đường ${totalKm.toLocaleString('vi-VN')} ki lô mét.`);
  }

  if (sections.length === 0) {
    return 'Chưa tìm thấy phiếu hoặc ghi nhận có ngày hôm nay trong dữ liệu phiên đã tải.';
  }
  return `Công việc đã ghi nhận hôm nay.\n\n${sections.join('\n\n')}`;
};

const getContractAnswer = (
  contracts: ContractItem[],
  contractNumber: string,
  knittingExportSlips: ReturnType<typeof useApp>['knittingExportSlips'],
  depositSlips: ReturnType<typeof useApp>['depositSlips'],
  canViewKnittingProgress: boolean
) => {
  const target = normalize(contractNumber);
  const matches = contracts.filter(contract => normalize(contract.contractNo) === target);
  if (matches.length === 0) return `Không tìm thấy ${getSpokenContractCode(contractNumber)} trong dữ liệu phiên đã tải.`;

  return matches.map(contract => {
    const isSubcontract = contract.contractType === 'SUB';
    const quantity = Number(contract.quantity) || 0;
    const progress: number | null = isSubcontract
      ? (contract.receivedGoodsLogs || []).reduce((sum, log) => sum + (Number(log.quantity) || 0), 0)
      : canViewKnittingProgress
        ? knittingExportSlips
        .filter(slip =>
          (slip.companyBContractId !== undefined && String(slip.companyBContractId) === String(contract.id)) ||
          normalize(slip.companyBContractNo || slip.parentContractNo) === target
        )
        .reduce((sum, slip) => sum + (Number(slip.goodContractQuantity) || 0), 0)
        : null;
    const deposits = depositSlips
      .filter(slip => normalize(slip.contractNo) === target)
      .reduce((sum, slip) => sum + (Number(slip.amount) || 0), 0);
    const party = isSubcontract
      ? contract.craftGroupLeader || 'Tổ đan chưa ghi tên'
      : contract.companyName || contract.company || contract.partner || 'Công ty chưa ghi tên';
    const spokenContract = getSpokenContractCode(contract.contractNo);
    return [
      `${spokenContract}${isSubcontract ? ` của ${party}` : ''}`,
      `Mã hàng ${contract.productCode || 'chưa có'}, ${contract.productName || ''}`.replace(/, $/u, ''),
      `Cần ${quantity.toLocaleString('vi-VN')} ${contract.unit || ''}${progress === null ? '' : `, đã ${isSubcontract ? 'nhận' : 'giao đạt'} ${progress.toLocaleString('vi-VN')} ${contract.unit || ''}`}`,
      progress === null
        ? 'Chưa có quyền xem tiến độ hàng đan.'
        : `Còn thiếu ${Math.max(0, quantity - progress).toLocaleString('vi-VN')} ${contract.unit || ''}`,
      `Hạn ${contract.dueDate || 'chưa ghi nhận'}, ${contract.isLiquidated ? 'đã thanh lý' : 'đang theo dõi'}`,
      !isSubcontract && deposits > 0 ? `Cọc đã ghi nhận ${(deposits).toLocaleString('vi-VN')} đồng` : ''
    ].filter(Boolean).join('. ');
  }).join('\n');
};

const findContractNumber = (text: string, contracts: ContractItem[]) => {
  const normalizedText = normalize(text);
  return contracts.find(contract => {
    const contractNo = normalize(contract.contractNo);
    if (!contractNo) return false;
    return new RegExp(`(?:^|\\s)${contractNo}(?=\\s|$)`, 'u').test(normalizedText);
  })?.contractNo;
};

const getReportIntent = (normalizedCommand: string) =>
  ['excel', 'xlsx', 'tai bao cao', 'xuat bao cao', 'tai file'].some(phrase => normalizedCommand.includes(phrase));

const assistantReportChoicePrompt = 'Chưa rõ loại báo cáo cần tải. Hãy chọn hợp đồng công ty, hợp đồng tổ đan, NXT khung sơn, nhận hoặc xuất hàng đan, nhập hàng loại, NXT hàng đan và sửa khoán, NXT nguyên phụ liệu, danh mục, phiếu chi, doanh thu và chi phí, hoặc báo cáo tổng hợp.';

const getAppOperationIntent = (normalizedCommand: string) =>
  ['hoan thanh', 'xac nhan', 'dong y', 'huy', 'xoa', 'sua', 'cap nhat', 'mo ', 'chuyen den', 'vao trang', 'chon ', 'dien ', 'nhap ', 'xuat ', 'ghi nhan', 'thanh toan', 'luu ', 'tao ']
    .some(phrase => normalizedCommand.includes(phrase));

const getDailySummaryIntent = (normalizedCommand: string) =>
  ['tom tat', 'nhac viec', 'viec can lam', 'cong viec hom nay', 'viec sap toi', 'hom nay co viec gi']
    .some(phrase => normalizedCommand.includes(phrase));

const getTodayWorkIntent = (normalizedCommand: string) =>
  ['da lam', 'da thuc hien', 'cong viec trong ngay', 'hom nay lam gi', 'nhat ky hom nay']
    .some(phrase => normalizedCommand.includes(phrase));

export function GlobalVoiceProvider({ children }: { children: ReactNode }) {
  const {
    contracts = [],
    slips = [],
    depositSlips = [],
    knittingExportSlips = [],
    expenses = [],
    defectiveGoodsImportSlips = [],
    mileageLogs = [],
    products = [],
    materials = [],
    expensesCat = [],
    otherExpensesCat = []
  } = useApp();
  const { hasPermission } = useAuth();
  const pendingReportTypeRef = useRef(false);
  const pendingReportContextRef = useRef('');
  const lastQueriedContractRef = useRef<string | null>(null);
  const voiceFieldModeRef = useRef<'idle' | 'awaiting-field-name' | 'filling'>('idle');
  const activeFieldRef = useRef<AutoVoiceField | null>(null);
  const lastTargetFieldRef = useRef<AutoVoiceField | null>(null);
  const fields = useAutoFieldScanner();
  const assistantContracts = contracts.filter(contract =>
    contract.contractType === 'SUB'
      ? hasPermission('view_knitting_contracts')
      : hasPermission('view_company_contracts')
  );
  const assistantSlips = hasPermission('view_frame_stock') ? slips : [];
  const assistantKnittingExports = hasPermission('manage_knitting_exports') ? knittingExportSlips : [];
  const assistantExpenses = hasPermission('view_expenses') ? expenses : [];
  const assistantDeposits = hasPermission('view_company_contracts') ? depositSlips : [];
  const assistantDefectiveGoodsImports = hasPermission('manage_knitting_receipts') ? defectiveGoodsImportSlips : [];
  const assistantMileageLogs = hasPermission('view_vehicles') ? mileageLogs : [];
  const assistantProducts = hasPermission('view_categories') || hasPermission('view_frame_stock') || hasPermission('manage_settings')
    ? products
    : [];
  const assistantMaterials = hasPermission('view_material_stock') || hasPermission('view_categories')
    ? materials
    : [];
  const assistantExpenseCategories = hasPermission('view_categories') || hasPermission('view_expenses')
    ? expensesCat
    : [];
  const assistantOtherExpenseCategories = hasPermission('view_categories') || hasPermission('view_expenses')
    ? otherExpensesCat
    : [];
  const assistantReportDefectiveImports = hasPermission('manage_settings') ? defectiveGoodsImportSlips : [];
  const exportSelectedReport = useCallback((type: AssistantReportType, command = '') => {
    const reportPermissions: Record<AssistantReportType, boolean> = {
      contracts: hasPermission('view_company_contracts') || hasPermission('view_knitting_contracts'),
      companyContracts: hasPermission('view_company_contracts'),
      knittingContracts: hasPermission('view_knitting_contracts'),
      frameStock: hasPermission('view_frame_stock'),
      inventory: hasPermission('view_frame_stock'),
      knitting: hasPermission('manage_knitting_exports'),
      knittingMovements: hasPermission('manage_knitting_receipts') || hasPermission('manage_knitting_exports'),
      defectiveImports: hasPermission('manage_settings'),
      knittingStock: hasPermission('manage_settings'),
      materialsStock: hasPermission('view_material_stock'),
      categories: hasPermission('view_categories'),
      expenses: hasPermission('view_expenses'),
      cashflow: hasPermission('view_expenses') || hasPermission('view_company_contracts'),
      revenueCosts: hasPermission('view_revenue'),
      all: hasPermission('view_company_contracts') || hasPermission('view_knitting_contracts') ||
        hasPermission('view_frame_stock') || hasPermission('manage_knitting_exports') ||
        hasPermission('manage_knitting_receipts') || hasPermission('manage_settings') ||
        hasPermission('view_material_stock') || hasPermission('view_categories') ||
        hasPermission('view_expenses') || hasPermission('view_revenue')
    };
    if (!reportPermissions[type]) {
      return Promise.resolve('Tài khoản hiện không có quyền xem dữ liệu của loại báo cáo này.');
    }
    return exportAssistantReport(type, {
      contracts: assistantContracts,
      slips: assistantSlips,
      knittingExportSlips: assistantKnittingExports,
      expenses: assistantExpenses,
      depositSlips: assistantDeposits,
      defectiveGoodsImportSlips: assistantReportDefectiveImports,
      products: assistantProducts,
      materials: assistantMaterials,
      expensesCat: assistantExpenseCategories,
      otherExpensesCat: assistantOtherExpenseCategories
    }, command);
  }, [
    assistantContracts,
    assistantDeposits,
    assistantExpenseCategories,
    assistantExpenses,
    assistantKnittingExports,
    assistantMaterials,
    assistantOtherExpenseCategories,
    assistantProducts,
    assistantReportDefectiveImports,
    assistantSlips,
    hasPermission
  ]);
  const submitCommand = useCallback(async (commandText: string) => {
    const transcript = commandText.trim();
    if (!transcript) return 'Vui lòng nhập nội dung cần hỏi hoặc thao tác.';
    const normalized = normalize(transcript);

    if (pendingReportTypeRef.current) {
      const selectedType: AssistantReportType | null = matchAssistantReportType(normalized);
      if (!selectedType) {
        return assistantReportChoicePrompt;
      }
      pendingReportTypeRef.current = false;
      const reportCommand = `${pendingReportContextRef.current} ${normalized}`.trim();
      pendingReportContextRef.current = '';
      return exportSelectedReport(selectedType, reportCommand);
    }

    if (getReportIntent(normalized)) {
      const selectedType = matchAssistantReportType(normalized);
      if (!selectedType) {
        pendingReportTypeRef.current = true;
        pendingReportContextRef.current = transcript;
        return assistantReportChoicePrompt;
      }
      return exportSelectedReport(selectedType, transcript);
    }

    if (getTodayWorkIntent(normalized)) {
      return getTodayWorkSummary(
        assistantSlips,
        assistantKnittingExports,
        assistantExpenses,
        assistantDeposits,
        assistantDefectiveGoodsImports,
        assistantMileageLogs
      );
    }
    if (getDailySummaryIntent(normalized)) {
      const reminders = analyzeAiAssistant({
        contracts: assistantContracts,
        slips: assistantSlips,
        depositSlips: assistantDeposits,
        knittingExportSlips: assistantKnittingExports
      });
      if (reminders.length === 0) return 'Hôm nay chưa có việc cần chú ý theo dữ liệu phiên đã tải.';
      return reminders
        .map(reminder => `${reminder.spokenTitle || reminder.title}. ${reminder.detail}`)
        .join('. ');
    }

    const runAppCommand = async () => {
      const response = await runAllVoiceTasks(transcript);
      window.dispatchEvent(new CustomEvent('erp:voice-command', { detail: transcript }));
      return response;
    };
    if (getAppOperationIntent(normalized)) {
      const operationResponse = await runAppCommand();
      if (!operationResponse.startsWith('Chưa nhận ra lệnh')) return operationResponse;
    }

    const contractNumber = findContractNumber(transcript, assistantContracts);
    if (contractNumber) {
      lastQueriedContractRef.current = contractNumber;
      return getContractAnswer(
        assistantContracts,
        contractNumber,
        assistantKnittingExports,
        assistantDeposits,
        hasPermission('manage_knitting_exports')
      );
    }
    const contractNumberInText = /\b\d{2,}[-/]\d{2,}\b/u.exec(transcript)?.[0];
    if (contractNumberInText) {
      lastQueriedContractRef.current = contractNumberInText;
      return getContractAnswer(
        assistantContracts,
        contractNumberInText,
        assistantKnittingExports,
        assistantDeposits,
        hasPermission('manage_knitting_exports')
      );
    }
    if (
      lastQueriedContractRef.current &&
      ['han giao', 'so luong', 'tien do', 'da giao', 'da nhan', 'con thieu', 'cong ty', 'to dan', 'ma hang', 'tien coc', 'tinh trang']
        .some(phrase => normalized.includes(phrase))
    ) {
      return getContractAnswer(
        assistantContracts,
        lastQueriedContractRef.current,
        assistantKnittingExports,
        assistantDeposits,
        hasPermission('manage_knitting_exports')
      );
    }

    return runAppCommand();
  }, [
    assistantContracts,
    assistantDeposits,
    assistantDefectiveGoodsImports,
    assistantExpenses,
    assistantKnittingExports,
    assistantMileageLogs,
    assistantSlips,
    contracts,
    depositSlips,
    exportSelectedReport,
    expenses,
    hasPermission,
    knittingExportSlips,
    slips
  ]);
  const handleTroLyCommand = useCallback(async (transcript: string) => {
    return submitCommand(transcript);
  }, [submitCommand]);
  const handleLocalTranscript = useCallback((transcript: string) => {
    const normalizedTranscript = normalize(transcript);
    const currentFields = scanVisibleVoiceFields();
    const resolveCurrentField = (previous: AutoVoiceField | null) => {
      if (!previous) return undefined;
      const current = currentFields.find(field => field.element === previous.element);
      if (current) return current;
      const matchingLabels = currentFields.filter(field =>
        normalize(field.label) === normalize(previous.label));
      return matchingLabels.length === 1 ? matchingLabels[0] : undefined;
    };
    const focusedElement = document.activeElement;
    const focusedProtectedField = focusedElement instanceof HTMLElement &&
      isProtectedVoiceField(focusedElement)
      ? focusedElement
      : null;
    const protectedFieldLabel = (field: HTMLElement) =>
      field.getAttribute('aria-label') ||
      field.getAttribute('placeholder') ||
      (field instanceof HTMLInputElement ||
        field instanceof HTMLSelectElement ||
        field instanceof HTMLTextAreaElement
        ? Array.from(field.labels || []).map(label => label.textContent?.trim()).find(Boolean)
        : '') ||
      'ô tự động';
    const movePastProtectedField = (field: HTMLElement) => {
      const target = getNextAvailableVoiceField(field, currentFields);
      if (!target) return undefined;
      target.element.scrollIntoView({ behavior: 'smooth', block: 'center' });
      target.element.focus();
      activeFieldRef.current = target;
      lastTargetFieldRef.current = target;
      return target;
    };

    if (isMoveToFieldCommand(normalizedTranscript)) {
      voiceFieldModeRef.current = 'awaiting-field-name';
      return { handled: true, message: 'Đã sẵn sàng. Hãy nói tên ô cần đến.' };
    }

    if (isStartVoiceFillCommand(normalizedTranscript)) {
      const target = focusedProtectedField
        ? movePastProtectedField(focusedProtectedField)
        : currentFields.find(field => field.element === document.activeElement) ||
        resolveCurrentField(activeFieldRef.current) ||
        resolveCurrentField(lastTargetFieldRef.current);
      if (!target) {
        voiceFieldModeRef.current = 'idle';
        return {
          handled: true,
          message: focusedProtectedField
            ? `Ô ${protectedFieldLabel(focusedProtectedField)} là ô tự động; không có ô nhập liệu khả dụng tiếp theo trong biểu mẫu.`
            : 'Chưa có ô nhập liệu được chọn. Hãy di chuyển đến ô cần điền trước.'
        };
      }
      if (!focusedProtectedField) target.element.focus();
      activeFieldRef.current = target;
      lastTargetFieldRef.current = target;
      voiceFieldModeRef.current = 'filling';
      return {
        handled: true,
        message: focusedProtectedField
          ? `Ô ${protectedFieldLabel(focusedProtectedField)} tự động; đã chuyển sang ${target.label}.`
          : `Đã sẵn sàng điền vào ô ${target.label}.`
      };
    }

    if (isStopVoiceFillCommand(normalizedTranscript) &&
      voiceFieldModeRef.current !== 'idle') {
      voiceFieldModeRef.current = 'idle';
      return { handled: true, message: 'Đã dừng điền. Ô hiện tại được giữ lại; nói “tiếp tục” để điền tiếp.' };
    }

    if (isContinueVoiceFillCommand(normalizedTranscript)) {
      const target = focusedProtectedField
        ? movePastProtectedField(focusedProtectedField)
        : currentFields.find(field => field.element === document.activeElement) ||
        resolveCurrentField(lastTargetFieldRef.current) ||
        resolveCurrentField(activeFieldRef.current);
      if (!target) {
        voiceFieldModeRef.current = 'idle';
        activeFieldRef.current = null;
        lastTargetFieldRef.current = null;
        return {
          handled: true,
          message: focusedProtectedField
            ? `Ô ${protectedFieldLabel(focusedProtectedField)} tự động; không có ô nhập liệu khả dụng tiếp theo trong biểu mẫu.`
            : 'Không còn ô trước đó trên màn hình hiện tại. Hãy di chuyển đến ô cần điền.'
        };
      }
      if (!focusedProtectedField) {
        target.element.scrollIntoView({ behavior: 'smooth', block: 'center' });
        target.element.focus();
      }
      activeFieldRef.current = target;
      lastTargetFieldRef.current = target;
      voiceFieldModeRef.current = 'filling';
      return {
        handled: true,
        message: focusedProtectedField
          ? `Ô ${protectedFieldLabel(focusedProtectedField)} tự động; đã chuyển sang ${target.label}.`
          : `Đã tiếp tục điền vào ô ${target.label}.`
      };
    }

    if (voiceFieldModeRef.current === 'awaiting-field-name') {
      if (isExplicitDestinationNavigation(normalizedTranscript)) {
        voiceFieldModeRef.current = 'idle';
        activeFieldRef.current = null;
        lastTargetFieldRef.current = null;
        return { handled: false };
      }
      const result = processAutoFieldVoiceCommand(`đi đến ô ${transcript}`, currentFields);
      if (result.message?.startsWith('Đã tới ô ') || result.message?.startsWith('Đã chọn ô ')) {
        const selected = currentFields.find(field => field.element === document.activeElement);
        if (selected) {
          activeFieldRef.current = selected;
          lastTargetFieldRef.current = selected;
          voiceFieldModeRef.current = 'idle';
          return {
            handled: true,
            message: `${result.message} Chưa điền dữ liệu; hãy nói “điền dữ liệu” để bắt đầu.`
          };
        }
      }
      return result;
    }

    const filling = voiceFieldModeRef.current === 'filling';
    if (isExplicitDestinationNavigation(normalizedTranscript) ||
      !filling && isPureDestinationNavigation(normalizedTranscript)) {
      voiceFieldModeRef.current = 'idle';
      activeFieldRef.current = null;
      lastTargetFieldRef.current = null;
      return { handled: false };
    }

    if (filling) {
      if (focusedProtectedField) {
        const target = movePastProtectedField(focusedProtectedField);
        if (!target) {
          voiceFieldModeRef.current = 'idle';
          activeFieldRef.current = null;
          lastTargetFieldRef.current = null;
          return {
            handled: true,
            message: `Ô ${protectedFieldLabel(focusedProtectedField)} tự động; không có ô nhập liệu khả dụng tiếp theo trong biểu mẫu.`
          };
        }
        return {
          handled: true,
          message: `Ô ${protectedFieldLabel(focusedProtectedField)} tự động; đã chuyển sang ${target.label}. Nói tiếp để điền.`
        };
      }
      const target = currentFields.find(field => field.element === document.activeElement) ||
        resolveCurrentField(lastTargetFieldRef.current);
      if (!target || !target.element.isConnected) {
        voiceFieldModeRef.current = 'idle';
        activeFieldRef.current = null;
        lastTargetFieldRef.current = null;
        return { handled: true, message: 'Ô đang điền không còn trên màn hình. Hãy di chuyển đến ô cần điền.' };
      }
      target.element.focus();
      activeFieldRef.current = target;
      lastTargetFieldRef.current = target;
    }

    const result = processAutoFieldVoiceCommand(transcript, currentFields, {
      allowActiveFieldInput: filling,
      appendToTextarea: filling
    });
    const focusedField = currentFields.find(field => field.element === document.activeElement);
    if (focusedField && result.handled &&
      (result.message?.startsWith('Đã tới ô ') ||
        result.message?.startsWith('Đã chuyển tới ô ') ||
        result.message?.startsWith('Đã điền ') ||
        result.message?.startsWith('Đã lọc '))) {
      activeFieldRef.current = focusedField;
      lastTargetFieldRef.current = focusedField;
    }
    return result;
  }, []);
  const getUnrecognizedMessage = useCallback(() =>
    `Nghe chưa rõ — giữ nguyên ${getFocusedVoiceFieldLabel(fields)}, chờ lệnh tiếp theo.`, [fields]);
  const troLy = useTroLyWake({
    onCommand: handleTroLyCommand,
    onLocalTranscript: handleLocalTranscript,
    getUnrecognizedMessage
  });
  const enabled = troLy.mode !== 'off';

  return (
    <VoiceContext.Provider
      value={{
        mode: troLy.mode,
        enabled,
        error: troLy.error,
        heard: troLy.heard,
        result: troLy.result,
        wakeWord: troLy.wakeWord,
        setWakeWord: troLy.setWakeWord,
        toggle: troLy.toggle,
        submitCommand
      }}
    >
      {children}
    </VoiceContext.Provider>
  );
}

export const useAssistantCommand = () => {
  const context = useContext(VoiceContext);
  if (!context) throw new Error('useAssistantCommand phải được sử dụng trong GlobalVoiceProvider.');
  return context.submitCommand;
};

export const useGlobalVoiceControl = () => {
  const context = useContext(VoiceContext);
  if (!context) throw new Error('useGlobalVoiceControl phải được sử dụng trong GlobalVoiceProvider.');
  return { enabled: context.enabled, toggle: context.toggle };
};

export function GlobalVoiceButton() {
  const voice = useContext(VoiceContext);
  if (!voice) throw new Error('GlobalVoiceButton must be rendered inside GlobalVoiceProvider.');
  const labels: Record<VoiceMode, string> = {
    off: 'Tắt',
    requesting_permission: 'Đang xin quyền micro',
    waiting_name: 'Chờ gọi “Trợ lý”',
    listening_command: 'Đang nghe lệnh',
    speaking: 'Đang phản hồi'
  };
  const colors: Record<VoiceMode, string> = {
    off: '#475569',
    requesting_permission: '#0369a1',
    waiting_name: '#0f766e',
    listening_command: '#b91c1c',
    speaking: '#7c3aed'
  };
  return (
    <div className="erp-voice-control">
      <button
        type="button"
        className="erp-voice-button"
        onClick={voice.toggle}
        aria-label={voice.enabled ? `Tắt trợ lý giọng nói, trạng thái ${labels[voice.mode]}` : 'Bật trợ lý giọng nói'}
        aria-pressed={voice.enabled}
        style={{ backgroundColor: colors[voice.mode] }}
      >
        <span aria-hidden="true">🎙️</span>
        <span>Trợ lý giọng nói · {labels[voice.mode]}</span>
      </button>
      <details className="erp-voice-wake-settings" style={{ position: 'relative', fontSize: '11px' }}>
        <summary style={{ cursor: 'pointer', color: '#334155' }}>Từ đánh thức</summary>
        <label style={{ position: 'absolute', right: 0, top: '100%', zIndex: 30, display: 'grid', gap: '5px', width: '190px', padding: '9px', border: '1px solid #cbd5e1', borderRadius: '6px', background: '#fff', boxShadow: '0 4px 10px rgb(15 23 42 / 15%)' }}>
          Cụm từ gọi trợ lý
          <input
            type="text"
            value={voice.wakeWord}
            onChange={event => voice.setWakeWord(event.target.value)}
            onBlur={event => voice.setWakeWord(event.target.value.trim() || 'trợ lý')}
            aria-label="Cụm từ đánh thức trợ lý"
            data-voice-ignore="true"
            maxLength={40}
            style={{ width: '100%', padding: '6px', border: '1px solid #cbd5e1', borderRadius: '4px' }}
          />
        </label>
      </details>
      {(voice.mode === 'speaking' ? voice.result : voice.heard || voice.result) && (
        <span
          role="status"
          aria-live="polite"
          className="erp-voice-status"
          title={voice.mode === 'speaking' ? voice.result : voice.heard || voice.result}
        >
          {voice.mode === 'speaking' ? voice.result : voice.heard ? `Nghe: ${voice.heard}` : voice.result}
        </span>
      )}
      {voice.error && <span className="erp-voice-error" role="status">{voice.error}</span>}
    </div>
  );
}
