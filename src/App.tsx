import { useCallback, useEffect, useMemo, useState } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { AppProvider, useApp } from './context/AppContext';
import CategoryManager from './components/CategoryManager';
import { ContractsManager, type ContractManagerTab } from './components/ContractsManager';
import InventoryReportManager from './components/InventoryReportManager';
import InventoryStockReport from './components/InventoryStockReport';
import MaterialStockReport from './components/MaterialStockReport';
import FrameExportManager from './components/FrameExportManager';
import KnittingExportManager from './components/KnittingExportManager';
import DefectiveGoodsImportManager from './components/DefectiveGoodsImportManager';
import { ExpenseForm } from './components/ExpenseForm';
import DashboardView from './components/DashboardView';
import VoiceNotes from './components/VoiceNotes';
import {
  AIAssistantPanel,
  AssistantDashboardCard,
  AssistantHeaderButton
} from './components/AIAssistant';
import SystemSettingsView from './components/SystemSettingsView';
import VehicleFleetManager from './components/VehicleFleetManager';
import TaxExpenseManager from './components/TaxExpenseManager';
import { getVehicleExpiryWarnings } from './utils/vehicleExpiry';
import { getContractReceivedDeposit } from './utils/contractDebt';
import { AuthProvider, useAuth, type Permission, type UserRole } from './context/AuthContext';
import AuthGate from './components/AuthGate';
import AuditLogView from './components/AuditLogView';
import ErrorBoundary from './components/ErrorBoundary';
import UserManagementView from './components/UserManagementView';
import { ProtectedRoute } from './components/ProtectedRoute';
import Unauthorized from './pages/Unauthorized';
import Register from './pages/Register';
import { analyzeAiAssistant } from './utils/aiAssistantAnalyzer';
import {
  GlobalVoiceButton,
  GlobalVoiceProvider,
  useAssistantCommand
} from './components/GlobalVoiceProvider';

type MenuItem = { id: string; label: string; permission: Permission };

const routeByTab: Record<string, string> = {
  dashboard: '/dashboard',
  contracts: '/ho-so-dan',
  expenses: '/phieu-chi',
  userManagement: '/quan-ly-user'
};
const dashboardSettlementStorageKey = 'erp.dashboard.settlementContractId';
const mobileContractTabs: Array<{ id: ContractManagerTab; label: string }> = [
  { id: 'PARENT', label: '🏢 1. Tạo HĐ CTY' },
  { id: 'SUB', label: '🧺 2. Tạo HĐ TỔ ĐAN' },
  { id: 'REVISION', label: '🔄 3. Phụ Lục Giá & SL' },
  { id: 'FRAME_MGMT', label: '📦 4. Quản Lý Khung Tổ Đan' },
  { id: 'DEPOSIT_TRACKING', label: '💰 5. Bảng Theo Dõi Nhận & Chi Cọc' },
  { id: 'INVESTMENT', label: '💵 6. Vốn Đầu Tư' }
];

function VehicleExpiryBadge() {
  const { vehicles = [] } = useApp();
  const warnings = getVehicleExpiryWarnings(Array.isArray(vehicles) ? vehicles : []);
  const warningCount = warnings.insurance.length + warnings.registration.length;

  if (!warningCount) return null;
  return (
    <span
      aria-label={`${warningCount} cảnh báo hạn giấy tờ xe`}
      title={`${warningCount} cảnh báo hạn giấy tờ xe`}
      style={{ minWidth: '22px', padding: '2px 6px', borderRadius: '999px', backgroundColor: '#dc2626', color: '#fff', fontSize: '11px', fontWeight: 800, textAlign: 'center' }}
    >
      {warningCount}
    </span>
  );
}

function SystemBranding() {
  const { systemConfiguration } = useApp();
  const companyName = systemConfiguration?.companyName?.trim() || 'ERP LỤC BÌNH';
  const address = systemConfiguration?.address?.trim();

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: '12px', padding: '20px', borderBottom: '1px solid #1e293b', backgroundColor: '#020617' }}>
      {systemConfiguration?.logo && (
        <img
          src={systemConfiguration.logo}
          alt={`Logo ${companyName}`}
          style={{ width: '48px', height: '48px', flexShrink: 0, objectFit: 'contain', borderRadius: '7px', backgroundColor: '#fff' }}
        />
      )}
      <div style={{ minWidth: 0 }}>
        <h1 style={{ fontSize: '18px', fontWeight: '900', color: '#60a5fa', margin: 0, letterSpacing: '0.5px', textTransform: 'uppercase', overflowWrap: 'anywhere' }}>
          {companyName}
        </h1>
        <p style={{ fontSize: '12px', color: '#94a3b8', margin: '4px 0 0', fontWeight: '500' }}>
          {address || 'Quản Lý Sản Xuất'}
        </p>
      </div>
    </div>
  );
}

function FrameReceiptDashboard({
  onOpenInventory,
  onRequestDeposit,
  onReceiveMissingFrames
}: {
  onOpenInventory: () => void;
  onRequestDeposit: (contractId: string | number) => void;
  onReceiveMissingFrames: (contractId: string | number) => void;
}) {
  const { contracts = [], slips = [] } = useApp();
  const parentContractsById = new Map<string, typeof contracts[number]>();
  contracts
    .filter(contract => contract.contractType === 'PARENT' || !contract.contractType)
    .forEach(contract => {
      const contractNo = String(contract.contractNo || '').trim().toLowerCase();
      const key = contractNo || `id:${contract.id}`;
      if (!parentContractsById.has(key)) parentContractsById.set(key, contract);
    });
  const parentContracts = Array.from(parentContractsById.values());
  const frameLogs = slips.filter(log =>
    String(log.type || '').toUpperCase() === 'NK' ||
    String(log.type || '').toUpperCase() === 'NHAP' ||
    String(log.slipNo || '').toUpperCase().startsWith('NK') ||
    (
      (
        String(log.slipNo || '').toUpperCase().startsWith('KS') ||
        String(log.type || '').toUpperCase() === 'NK_KHUNG' ||
        String(log.type || '').toUpperCase() === 'KS'
      ) &&
      !log.sourceContractId &&
      !log.craftGroupLeader
    )
  );
  const progress = parentContracts.map(contract => {
    const contractNo = String(contract.contractNo || '').trim().toLowerCase();
    const code = String(contract.productCode || '').trim().toLowerCase();
    const matchingLogs = frameLogs.filter(log => {
      const logContractNo = String(log.contractNo || '').trim().toLowerCase();
      if (logContractNo) return logContractNo === contractNo;
      const matchingContracts = parentContracts.filter(
        parent => String(parent.productCode || '').trim().toLowerCase() === code
      );
      return matchingContracts.length === 1 &&
        String(log.productCode || '').trim().toLowerCase() === code;
    });
    const received = matchingLogs.reduce((sum, log) => sum + (Number(log.quantity) || 0), 0);
    const total = Number(contract.quantity) || 0;
    return { contract, received, total, remaining: Math.max(0, total - received) };
  });
  const visibleProgress = progress.filter(item =>
    !item.contract.noDeposit &&
    item.total > 0 &&
    getContractReceivedDeposit(item.contract) <= 0
  );
  const completeContracts = visibleProgress.filter(item => item.total > 0 && item.remaining === 0);
  const incompleteContracts = visibleProgress.filter(item => item.remaining > 0);

  if (visibleProgress.length === 0) return null;

  return (
    <div style={{ marginTop: '20px', padding: '18px', border: '1px solid #bae6fd', borderRadius: '10px', backgroundColor: '#f0f9ff' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px', marginBottom: '12px' }}>
        <h3 style={{ margin: 0, color: '#075985', fontSize: '16px' }}>📦 Tiến Độ Nhận Khung Sơn từ Cty</h3>
        {incompleteContracts.length > 0 && (
          <button type="button" onClick={onOpenInventory} style={{ border: 0, borderRadius: '6px', padding: '8px 12px', backgroundColor: '#0284c7', color: '#fff', fontWeight: 'bold', cursor: 'pointer' }}>
            Quản lý khung chưa nhận đủ
          </button>
        )}
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '10px', marginBottom: '14px' }}>
        {incompleteContracts.length > 0 && (
          <div style={{ padding: '12px', borderRadius: '8px', backgroundColor: '#fef2f2', color: '#991b1b', fontWeight: 'bold' }}>
            ⚠️ Chưa nhận đủ khung: {incompleteContracts.length} hợp đồng chưa nhận cọc
          </div>
        )}
        {completeContracts.length > 0 && (
          <div style={{ padding: '12px', borderRadius: '8px', backgroundColor: '#f0fdf4', color: '#166534', fontWeight: 'bold' }}>
            ✅ Đã nhận đủ khung, chưa nhận cọc: {completeContracts.length} hợp đồng
          </div>
        )}
      </div>
      <div style={{ display: 'grid', gap: '8px' }}>
        {completeContracts.map(({ contract }) => (
          <div key={String(contract.id)} role="status" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px', padding: '9px 12px', border: '1px solid #86efac', borderRadius: '6px', backgroundColor: '#f0fdf4', color: '#166534', fontWeight: 'bold' }}>
            <span>✅ ĐÃ NHẬN ĐỦ KHUNG · HĐ: {contract.contractNo} - Mã: {contract.productCode}</span>
            <button
              type="button"
              onClick={() => onRequestDeposit(contract.id)}
              style={{ padding: '5px 10px', borderRadius: '999px', backgroundColor: '#dcfce7', border: '1px solid #4ade80', color: '#166534', fontSize: '12px', fontWeight: 'bold', whiteSpace: 'nowrap', cursor: 'pointer' }}
            >
              💰 [ĐƯỢC NHẬN CỌC]
            </button>
          </div>
        ))}
        {incompleteContracts.map(({ contract, received, total, remaining }) => (
          <button
            key={String(contract.id)}
            type="button"
            onClick={() => onReceiveMissingFrames(contract.id)}
            style={{ width: '100%', padding: '9px 12px', border: '1px solid #fecaca', borderRadius: '6px', backgroundColor: '#fff', color: '#991b1b', textAlign: 'left', cursor: 'pointer' }}
            title="Mở phiếu nhập khung cho hợp đồng này"
          >
            - HĐ {contract.contractNo} - Mã {contract.productCode}: đã nhận {received.toLocaleString()}/{total.toLocaleString()}, còn thiếu {remaining.toLocaleString()} khung
          </button>
        ))}
      </div>
    </div>
  );
}

function SyncStatusIndicator() {
  const [syncState, setSyncState] = useState<{
    status: 'syncing' | 'synced' | 'error' | 'offline';
    message: string;
  }>({
    status: navigator.onLine ? 'synced' : 'offline',
    message: navigator.onLine ? 'Đã kết nối Supabase' : 'Mất kết nối mạng'
  });

  useEffect(() => {
    let hideTimer: number | undefined;

    const handleSyncStatus = (event: Event) => {
      const detail = (event as CustomEvent<{ status: string; message: string }>).detail;
      if (!detail) return;
      if (detail.status === 'syncing') {
        if (hideTimer) window.clearTimeout(hideTimer);
        setSyncState({ status: 'syncing', message: detail.message || 'Đang lưu lên Supabase...' });
      } else if (detail.status === 'synced') {
        setSyncState({ status: 'synced', message: detail.message || 'Đã lưu Supabase' });
        // Tự động chuyển về thông báo gọn gàng sau 4 giây
        if (hideTimer) window.clearTimeout(hideTimer);
        hideTimer = window.setTimeout(() => {
          setSyncState({ status: 'synced', message: 'Dữ liệu đã đồng bộ' });
        }, 4000);
      } else if (detail.status === 'error') {
        setSyncState({ status: 'error', message: detail.message || 'Lỗi lưu Supabase' });
      }
    };

    const handleOffline = () => setSyncState({ status: 'offline', message: 'Mất kết nối mạng' });
    const handleOnline = () => setSyncState({ status: 'synced', message: 'Đã khôi phục kết nối' });

    window.addEventListener('erp:sync-status', handleSyncStatus);
    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);

    return () => {
      if (hideTimer) window.clearTimeout(hideTimer);
      window.removeEventListener('erp:sync-status', handleSyncStatus);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnline);
    };
  }, []);

  const config = {
    syncing: { bg: '#eff6ff', color: '#1d4ed8', border: '#93c5fd', dot: '#3b82f6', text: syncState.message },
    synced: { bg: '#f0fdf4', color: '#15803d', border: '#86efac', dot: '#22c55e', text: syncState.message },
    error: { bg: '#fef2f2', color: '#b91c1c', border: '#fca5a5', dot: '#ef4444', text: syncState.message },
    offline: { bg: '#fffbeb', color: '#b45309', border: '#fde68a', dot: '#f59e0b', text: syncState.message }
  }[syncState.status];

  return (
    <div
      title={syncState.message}
      role="status"
      aria-live="polite"
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: '6px',
        padding: '5px 11px',
        borderRadius: '999px',
        fontSize: '12px',
        fontWeight: 700,
        backgroundColor: config.bg,
        color: config.color,
        border: `1px solid ${config.border}`,
        transition: 'all 0.25s ease'
      }}
    >
      <span
        style={{
          width: '8px',
          height: '8px',
          borderRadius: '50%',
          backgroundColor: config.dot,
          display: 'inline-block',
          boxShadow: syncState.status === 'syncing' ? '0 0 6px #3b82f6' : 'none'
        }}
      />
      <span style={{ maxWidth: '240px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
        {config.text}
      </span>
    </div>
  );
}

function AppContent({ initialTab }: { initialTab: string }) {
  const {
    isDataLoaded,
    isRefreshing,
    dataLoadError,
    reloadData,
    contracts = [],
    slips = [],
    depositSlips = [],
    knittingExportSlips = []
  } = useApp();
  const submitAssistantCommand = useAssistantCommand();
  const { user, hasPermission, signOut } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const locationState = location.state && typeof location.state === 'object'
    ? location.state as { settlementContractId?: unknown }
    : null;
  const settlementContractIdFromQuery = new URLSearchParams(location.search).get('settleContract');
  const settlementContractIdFromState = locationState?.settlementContractId;
  const requestedSettlementContractId =
    settlementContractIdFromQuery ||
    (typeof settlementContractIdFromState === 'string' || typeof settlementContractIdFromState === 'number'
      ? settlementContractIdFromState
      : null) ||
    sessionStorage.getItem(dashboardSettlementStorageKey);
  const [syncNotice, setSyncNotice] = useState<{ status: string; message: string } | null>(
    () => navigator.onLine ? null : {
      status: 'offline',
      message: 'Mất kết nối mạng. Hãy kết nối lại để tải hoặc lưu dữ liệu lên Supabase.'
    }
  );
  const [selectedTab, setSelectedTab] = useState<string>(initialTab);
  const [catalogSearchCode, setCatalogSearchCode] = useState('');
  const [inventoryInitialTab, setInventoryInitialTab] = useState<'NK_KHUNG' | 'KS_INCOMPLETE' | 'FRAME_STOCK'>('FRAME_STOCK');
  const [frameReceiptContractId, setFrameReceiptContractId] = useState<string | number | null>(null);
  const [depositEditContractId, setDepositEditContractId] = useState<string | number | null>(null);
  const [assistantEditContractId, setAssistantEditContractId] = useState<string | number | null>(null);
  const [isAssistantOpen, setIsAssistantOpen] = useState(false);
  const [isMobileSidebarOpen, setIsMobileSidebarOpen] = useState(false);
  const [isMobileAccountMenuOpen, setIsMobileAccountMenuOpen] = useState(false);
  const [requestedContractsMobileTab, setRequestedContractsMobileTab] = useState<ContractManagerTab | null>(null);
  const assistantReminders = useMemo(
    () => analyzeAiAssistant({ contracts, slips, depositSlips, knittingExportSlips }),
    [contracts, depositSlips, knittingExportSlips, slips]
  );

  const menuItems: MenuItem[] = [
    { id: 'dashboard', label: '📊 Dashboard', permission: 'view_dashboard' },
    { id: 'categories', label: '🗂️ Quản Lý Danh Mục', permission: 'view_categories' },
    { id: 'contracts', label: '📋 Quản Lý HĐ Đan', permission: 'view_knitting_contracts' },
    { id: 'inventory', label: '📊 Báo Cáo NXT Khung Sơn', permission: 'view_frame_stock' },
    { id: 'exportFrame', label: '📥 Nhận Hàng Đan Từ Tổ Đan', permission: 'manage_knitting_receipts' },
    { id: 'knittingExport', label: '📤 Xuất Hàng Đan', permission: 'manage_knitting_exports' },
    { id: 'defectiveGoodsImport', label: '📥 Nhập Hàng Loại', permission: 'manage_settings' },
    { id: 'inventoryStockReport', label: '📊 Báo Cáo NXT Hàng Đan & SK', permission: 'manage_settings' },
    { id: 'materialStockReport', label: '🧵 Báo Cáo NXT Nguyên Phụ Liệu', permission: 'view_material_stock' },
    { id: 'expenses', label: '💰 Quản Lý Phiếu Chi', permission: 'view_expenses' },
    { id: 'vehicles', label: '🚛 Quản Lý Xe & KM', permission: 'view_vehicles' },
    { id: 'tax', label: '📊 Doanh Thu và Chi Phí', permission: 'view_revenue' },
    { id: 'systemSettings', label: '⚙️ Cấu Hình Hệ Thống', permission: 'manage_settings' },
    { id: 'userManagement', label: '👥 Quản Lý Người Dùng', permission: 'manage_settings' },
    { id: 'auditLogs', label: '🧾 Lịch sử thao tác', permission: 'view_audit_logs' }
  ];
  const visibleMenuItems = menuItems.filter(item => hasPermission(item.permission));
  const activeTab = visibleMenuItems.some(item => item.id === selectedTab)
    ? selectedTab
    : visibleMenuItems[0]?.id || 'auditLogs';

  const navigateToTab = (tabId: string) => {
    if (tabId !== 'contracts') setRequestedContractsMobileTab(null);
    if (tabId === 'inventory') setInventoryInitialTab('FRAME_STOCK');
    setSelectedTab(tabId);
    setIsMobileSidebarOpen(false);
    const route = routeByTab[tabId];
    if (route) navigate(route);
  };

  const navigateToContractTab = (tab: ContractManagerTab) => {
    setRequestedContractsMobileTab(tab);
    navigateToTab('contracts');
  };

  const openContractSettlementFromDashboard = (contractId: string | number) => {
    if (!visibleMenuItems.some(item => item.id === 'contracts')) return;
    const id = String(contractId).trim();
    if (!id) return;
    sessionStorage.setItem(dashboardSettlementStorageKey, id);
    setSelectedTab('contracts');
    setIsMobileSidebarOpen(false);
    navigate(`${routeByTab.contracts}?settleContract=${encodeURIComponent(id)}`, {
      state: { settlementContractId: id }
    });
  };

  const handleSettlementRequestHandled = useCallback(() => {
    sessionStorage.removeItem(dashboardSettlementStorageKey);
    const search = new URLSearchParams(location.search);
    search.delete('settleContract');
    const nextState = location.state && typeof location.state === 'object'
      ? { ...(location.state as Record<string, unknown>) }
      : {};
    delete nextState.settlementContractId;
    const nextLocation = `${location.pathname}${search.toString() ? `?${search.toString()}` : ''}`;
    navigate(nextLocation, {
      replace: true,
      state: Object.keys(nextState).length > 0 ? nextState : null
    });
  }, [location.pathname, location.search, location.state, navigate]);

  useEffect(() => {
    const handleVoiceNavigation = (event: Event) => {
      const request = (event as CustomEvent<{ tabId: string; accepted: boolean }>).detail;
      if (!request || typeof request.tabId !== 'string') return;
      if (!visibleMenuItems.some(item => item.id === request.tabId)) return;
      request.accepted = true;
      navigateToTab(request.tabId);
    };
    window.addEventListener('erp:voice-navigation', handleVoiceNavigation);
    return () => window.removeEventListener('erp:voice-navigation', handleVoiceNavigation);
  }, [visibleMenuItems, navigateToTab]);

  const openAssistantReminder = (reminder: ReturnType<typeof analyzeAiAssistant>[number]) => {
    setIsAssistantOpen(false);
    setDepositEditContractId(null);
    setAssistantEditContractId(null);

    if (reminder.destination === 'contracts') {
      setAssistantEditContractId(reminder.contractId ?? null);
      setSelectedTab('contracts');
    } else if (reminder.destination === 'inventory') {
      setInventoryInitialTab(reminder.inventoryTab || 'FRAME_STOCK');
      setFrameReceiptContractId(reminder.inventoryTab === 'NK_KHUNG' ? reminder.contractId ?? null : null);
      setSelectedTab('inventory');
    } else {
      setSelectedTab('knittingExport');
    }
  };

  const canNavigateToAssistantDestination = (destination: 'contracts' | 'inventory' | 'knittingExport') =>
    visibleMenuItems.some(item => item.id === destination);

  useEffect(() => {
    const handleSyncStatus = (event: Event) => {
      const detail = (event as CustomEvent<{ status: string; message: string }>).detail;
      if (!detail) return;
      if (detail.status === 'synced' && detail.message?.includes('Kết nối Realtime Supabase')) {
        setSyncNotice(current =>
          current?.message.includes('Kết nối Realtime Supabase') ? null : current
        );
        return;
      }
      if (detail.status !== 'error' && detail.status !== 'offline') return;
      setSyncNotice(detail);
    };
    const handleOffline = () => setSyncNotice({
      status: 'offline',
      message: 'Mất kết nối mạng. Hãy kết nối lại để tải hoặc lưu dữ liệu lên Supabase.'
    });
    const handleOnline = () => setSyncNotice(null);
    const handlePermissionDenied = (event: Event) => {
      const message = (event as CustomEvent<string>).detail;
      setSyncNotice({ status: 'error', message: message || 'Tài khoản không đủ quyền thực hiện thao tác.' });
    };
    const handleAuditError = (event: Event) => {
      const message = (event as CustomEvent<string>).detail;
      setSyncNotice({ status: 'error', message: message || 'Không thể lưu nhật ký thao tác.' });
    };
    window.addEventListener('erp:sync-status', handleSyncStatus);
    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);
    window.addEventListener('erp:permission-denied', handlePermissionDenied);
    window.addEventListener('erp:audit-log-error', handleAuditError);
    return () => {
      window.removeEventListener('erp:sync-status', handleSyncStatus);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('erp:permission-denied', handlePermissionDenied);
      window.removeEventListener('erp:audit-log-error', handleAuditError);
    };
  }, []);

  if (!isDataLoaded) {
    return (
      <main style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', padding: '24px', backgroundColor: '#f8fafc', boxSizing: 'border-box' }}>
        <section style={{ width: 'min(100%, 520px)', padding: '24px', borderRadius: '12px', border: '1px solid #e2e8f0', backgroundColor: '#fff', boxShadow: '0 1px 3px rgba(0,0,0,0.08)' }}>
          {dataLoadError ? (
            <>
              <h1 style={{ margin: '0 0 8px', color: '#b91c1c', fontSize: '18px' }}>Không thể tải dữ liệu ERP</h1>
              <p role="alert" style={{ color: '#475569', lineHeight: 1.5 }}>{dataLoadError}</p>
              <button type="button" onClick={reloadData} disabled={isRefreshing} style={{ padding: '10px 14px', border: 0, borderRadius: '6px', backgroundColor: '#2563eb', color: '#fff', fontWeight: 700, cursor: isRefreshing ? 'wait' : 'pointer' }}>
                Thử tải lại
              </button>
            </>
          ) : (
            <p role="status" aria-live="polite" style={{ margin: 0, color: '#334155', fontWeight: 700 }}>
              Đang tải dữ liệu ERP, vui lòng chờ...
            </p>
          )}
        </section>
      </main>
    );
  }

  return (
<div className="erp-app-shell w-full max-w-full" style={{ display: 'flex', minHeight: '100vh', width: '100%', maxWidth: '100%', overflowX: 'hidden', backgroundColor: '#f8fafc', margin: 0, padding: 0, boxSizing: 'border-box' }}>
      {syncNotice && (syncNotice.status === 'error' || syncNotice.status === 'offline') && (
        <div
          role={syncNotice.status === 'error' ? 'alert' : 'status'}
          aria-live="polite"
          style={{
            position: 'fixed',
            top: '12px',
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 2000,
            width: 'min(92vw, 680px)',
            padding: '11px 16px',
            borderRadius: '8px',
            border: `1px solid ${syncNotice.status === 'error' ? '#fca5a5' : '#fcd34d'}`,
            backgroundColor: syncNotice.status === 'error' ? '#fef2f2' : '#fffbeb',
            color: syncNotice.status === 'error' ? '#991b1b' : '#92400e',
            boxShadow: '0 4px 14px rgba(15, 23, 42, 0.18)',
            fontSize: '13px',
            fontWeight: 700
          }}
        >
          ⚠️{' '}
          {syncNotice.message}
        </div>
      )}
        {/* ========================================== */}
        {/* THANH MENU DỌC BÊN TRÁI (SIDEBAR BÊN TRÁI) */}
        {/* ========================================== */}
        {isMobileSidebarOpen && (
          <button
            type="button"
            className="erp-mobile-menu-backdrop"
            aria-label="Đóng menu điều hướng"
            onClick={() => setIsMobileSidebarOpen(false)}
          />
        )}
        <aside id="erp-sidebar-navigation" className={`erp-sidebar${isMobileSidebarOpen ? ' is-open' : ''}`} aria-label="Menu điều hướng" style={{ width: '260px', backgroundColor: '#0f172a', color: '#ffffff', display: 'flex', flexDirection: 'column', position: 'sticky', top: 0, height: '100vh', flexShrink: 0, borderRight: '1px solid #e5e7eb', boxShadow: '4px 0 12px rgba(0,0,0,0.15)', zIndex: 10 }}>
          <SystemBranding />

          {/* Danh Sách Nút Bấm Menu Dọc */}
          <nav className="erp-sidebar-nav" aria-label="Điều hướng chính" style={{ flex: 1, padding: '12px', display: 'flex', flexDirection: 'column', gap: '6px', overflowY: 'auto' }}>
            {visibleMenuItems.map(item => {
              const isActive = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => navigateToTab(item.id)}
                  style={{
                    width: '100%',
                    textAlign: 'left',
                    padding: '12px 16px',
                    borderRadius: '8px',
                    fontSize: '13px',
                    fontWeight: isActive ? '800' : '600',
                    border: 'none',
                    cursor: 'pointer',
                    transition: 'all 0.2s ease',
                    backgroundColor: isActive ? '#2563eb' : 'transparent',
                    color: isActive ? '#ffffff' : '#cbd5e1',
                    boxShadow: isActive ? '0 4px 10px rgba(37,99,235,0.3)' : 'none'
                  }}
                >
                  <span style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                    <span>{item.label}</span>
                    {item.id === 'dashboard' && <VehicleExpiryBadge />}
                  </span>
                </button>
              );
            })}
            {visibleMenuItems.some(item => item.id === 'contracts') && user?.role !== 'kho_to_dan' && (
              <div className="erp-sidebar-contract-tabs" aria-label="Các tab hợp đồng">
                <span>HỢP ĐỒNG · TAB 1–6</span>
                {mobileContractTabs.map(tab => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => navigateToContractTab(tab.id)}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            )}
          </nav>
          <button
            type="button"
            className="erp-sidebar-refresh"
            onClick={() => {
              setIsMobileSidebarOpen(false);
              reloadData();
            }}
            disabled={isRefreshing}
            aria-busy={isRefreshing}
          >
            {isRefreshing ? 'Đang tải...' : '🔄 Làm mới'}
          </button>

          {/* Footer Sidebar */}
          <div className="erp-sidebar-footer" style={{ padding: '16px', borderTop: '1px solid #1e293b', backgroundColor: '#020617', textAlign: 'center', fontSize: '11px', color: '#64748b', fontWeight: '600' }}>
            Hệ Thống ERP Lục Bình Crafts © 2026
          </div>
        </aside>

        {/* ========================================== */}
        {/* KHU VỰC NỘI DUNG CHÍNH BÊN PHẢI (CONTENT AREA) */}
        {/* ========================================== */}
        <main className="erp-main w-full max-w-full" style={{ flex: '1 1 0%', minWidth: 0, width: '100%', maxWidth: '100%', padding: '24px', backgroundColor: '#f8fafc', boxSizing: 'border-box', overflowX: 'hidden' }}>
          <div className="erp-content-shell w-full max-w-full" style={{ width: '100%', maxWidth: '100%', minWidth: 0, overflowX: 'hidden' }}>
            <header className="erp-topbar">
              <button
                type="button"
                className="erp-mobile-menu-button fixed z-50"
                onClick={() => setIsMobileSidebarOpen(true)}
                aria-label="Mở menu điều hướng"
                aria-expanded={isMobileSidebarOpen}
                aria-controls="erp-sidebar-navigation"
              >
                ≡
              </button>
              <strong className="erp-page-title" style={{ color: '#334155', fontSize: '14px' }}>
                {visibleMenuItems.find(item => item.id === activeTab)?.label.replace(/^[^ ]+ /u, '') || 'ERP Lục Bình'}
              </strong>
              <div className="erp-header-actions">
                <SyncStatusIndicator />
                <AssistantHeaderButton
                  count={assistantReminders.length}
                  onClick={() => setIsAssistantOpen(true)}
                />
                <span className="erp-user-label" style={{ color: '#475569', fontSize: '12px', fontWeight: 700 }}>
                  {user?.username} · {roleLabels[user?.role || 'kho_to_dan']}
                </span>
                <button
                  type="button"
                  className="erp-mobile-actions-toggle"
                  onClick={() => setIsMobileAccountMenuOpen(open => !open)}
                  aria-expanded={isMobileAccountMenuOpen}
                  aria-label="Mở menu tài khoản"
                >
                  Tài khoản
                </button>
                <button type="button" className="erp-header-account-action" onClick={reloadData} disabled={isRefreshing} aria-busy={isRefreshing} style={{ padding: '7px 10px', border: '1px solid #cbd5e1', borderRadius: '6px', backgroundColor: '#fff', color: '#334155', fontWeight: 700, cursor: isRefreshing ? 'wait' : 'pointer' }}>
                  {isRefreshing ? 'Đang tải...' : 'Làm mới'}
                </button>
                <button type="button" className="erp-header-account-action" onClick={() => void signOut()} style={{ padding: '7px 10px', border: '1px solid #cbd5e1', borderRadius: '6px', backgroundColor: '#fff', color: '#334155', fontWeight: 700, cursor: 'pointer' }}>Đăng xuất</button>
                <GlobalVoiceButton />
                <VoiceNotes />
                {isMobileAccountMenuOpen && (
                  <div className="erp-mobile-account-menu">
                    <span>{user?.username} · {roleLabels[user?.role || 'kho_to_dan']}</span>
                    <button type="button" onClick={() => { setIsMobileAccountMenuOpen(false); reloadData(); }} disabled={isRefreshing} aria-busy={isRefreshing}>
                      {isRefreshing ? 'Đang tải...' : 'Làm mới'}
                    </button>
                    <button type="button" onClick={() => void signOut()}>Đăng xuất</button>
                  </div>
                )}
              </div>
            </header>
            {activeTab === 'dashboard' && (
              <div style={{ display: 'grid', gap: '18px' }}>
                <AssistantDashboardCard
                  reminders={assistantReminders}
                  onOpen={() => setIsAssistantOpen(true)}
                />
                <div style={{ backgroundColor: '#ffffff', padding: '24px', borderRadius: '12px', boxShadow: '0 1px 3px rgba(0,0,0,0.1)', border: '1px solid #e2e8f0' }}>
                  <DashboardView
                    onNavigate={navigateToTab}
                    onOpenSettlementContract={openContractSettlementFromDashboard}
                    onOpenCatalogProduct={productCode => {
                      setCatalogSearchCode(productCode);
                      navigateToTab('categories');
                    }}
                    canNavigate={tabId => visibleMenuItems.some(item => item.id === tabId)}
                  />
                </div>
                <FrameReceiptDashboard onOpenInventory={() => {
                  setInventoryInitialTab('KS_INCOMPLETE');
                  setSelectedTab('inventory');
                }} onRequestDeposit={contractId => {
                  setDepositEditContractId(contractId);
                  setSelectedTab('contracts');
                }} onReceiveMissingFrames={contractId => {
                  setFrameReceiptContractId(contractId);
                  setInventoryInitialTab('NK_KHUNG');
                  setSelectedTab('inventory');
                }} />
              </div>
            )}

            {/* HIỂN THỊ CÁC COMPONENT CHỨC NĂNG */}
            {activeTab === 'categories' && (
              <CategoryManager
                initialProductCode={catalogSearchCode}
                onInitialProductCodeHandled={() => setCatalogSearchCode('')}
              />
            )}
            {activeTab === 'contracts' && (
              <ErrorBoundary fallbackTitle="Không thể tải module Quản Lý Hợp Đồng">
                <ContractsManager
                  requestedEditContractId={depositEditContractId ?? assistantEditContractId}
                  onEditRequestHandled={() => {
                    setDepositEditContractId(null);
                    setAssistantEditContractId(null);
                  }}
                  requestedSettlementContractId={requestedSettlementContractId}
                  onSettlementRequestHandled={handleSettlementRequestHandled}
                  requestedMobileTab={requestedContractsMobileTab}
                  onMobileTabHandled={() => setRequestedContractsMobileTab(null)}
                />
              </ErrorBoundary>
            )}
            {activeTab === 'inventory' && (
              <InventoryReportManager
                key={inventoryInitialTab}
                initialTab={inventoryInitialTab}
                initialFrameReceiptContractId={frameReceiptContractId}
                onInitialFrameReceiptHandled={() => setFrameReceiptContractId(null)}
              />
            )}
            {activeTab === 'exportFrame' && <FrameExportManager />}
            {activeTab === 'knittingExport' && <KnittingExportManager />}
            {activeTab === 'defectiveGoodsImport' && <DefectiveGoodsImportManager />}
            {activeTab === 'inventoryStockReport' && <InventoryStockReport />}
            {activeTab === 'materialStockReport' && <MaterialStockReport />}
            {activeTab === 'expenses' && <ExpenseForm />}

            {activeTab === 'vehicles' && <VehicleFleetManager />}

            {activeTab === 'tax' && <TaxExpenseManager />}

            {activeTab === 'systemSettings' && <SystemSettingsView />}
            {activeTab === 'userManagement' && <UserManagementView />}
            {activeTab === 'auditLogs' && hasPermission('view_audit_logs') && <AuditLogView />}

          </div>
        </main>
        <AIAssistantPanel
          open={isAssistantOpen}
          reminders={assistantReminders}
          onClose={() => setIsAssistantOpen(false)}
          onNavigate={openAssistantReminder}
          canNavigate={canNavigateToAssistantDestination}
          onSendMessage={submitAssistantCommand}
        />
      </div>
  );
}

function RoutedAppContent({ initialTab }: { initialTab: string }) {
  const { pathname } = useLocation();
  return <AppContent key={pathname} initialTab={initialTab} />;
}

function AuthenticatedApp() {
  return (
    <AuthProvider>
      <AuthGate>
        <AppProvider>
          <GlobalVoiceProvider>
            <Routes>
              <Route path="/unauthorized" element={<Unauthorized />} />
              <Route element={<ProtectedRoute />}>
                <Route path="/" element={<Navigate to="/dashboard" replace />} />
                <Route path="/dashboard" element={<RoutedAppContent initialTab="dashboard" />} />
                <Route path="/ho-so-dan" element={<RoutedAppContent initialTab="contracts" />} />
                <Route path="/phieu-chi" element={<RoutedAppContent initialTab="expenses" />} />
                <Route element={<ProtectedRoute allowedRoles={['admin']} />}>
                  <Route path="/quan-ly-user" element={<RoutedAppContent initialTab="userManagement" />} />
                </Route>
              </Route>
              <Route path="*" element={<Navigate to="/dashboard" replace />} />
            </Routes>
          </GlobalVoiceProvider>
        </AppProvider>
      </AuthGate>
    </AuthProvider>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/register" element={<Register />} />
        <Route path="/*" element={<AuthenticatedApp />} />
      </Routes>
    </BrowserRouter>
  );
}

const roleLabels: Record<UserRole, string> = {
  admin: 'Quản trị viên',
  ke_toan: 'Kế toán',
  kho_to_dan: 'Kho / Tổ đan'
};