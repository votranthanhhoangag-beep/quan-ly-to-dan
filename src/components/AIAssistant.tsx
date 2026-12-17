import { useEffect, useRef, useState, type FormEvent } from 'react';
import { getPreferredVietnameseVoice, normalizeSpeechText } from '../utils/speechText';
import type {
  AssistantDestination,
  AssistantReminder,
  AssistantReminderGroup
} from '../utils/aiAssistantAnalyzer';

const groupDetails: Record<AssistantReminderGroup, {
  title: string;
  spokenTitle: string;
  color: string;
  backgroundColor: string;
  borderColor: string;
}> = {
  urgent: {
    title: 'Mức khẩn cấp · Thiếu hụt chặn tiến độ',
    spokenTitle: 'Mức khẩn cấp',
    color: '#991b1b',
    backgroundColor: '#fef2f2',
    borderColor: '#fecaca'
  },
  upcoming: {
    title: 'Mức cần nhắc · Sắp tới hạn',
    spokenTitle: 'Mức cần nhắc và sắp tới hạn',
    color: '#92400e',
    backgroundColor: '#fffbeb',
    borderColor: '#fde68a'
  },
  action: {
    title: 'Mức cần xử lý · Hàng đang tồn',
    spokenTitle: 'Mức cần xử lý',
    color: '#1e40af',
    backgroundColor: '#eff6ff',
    borderColor: '#bfdbfe'
  },
  monitoring: {
    title: 'Mức sắp phát sinh · Theo dõi',
    spokenTitle: 'Mức sắp phát sinh',
    color: '#475569',
    backgroundColor: '#f1f5f9',
    borderColor: '#cbd5e1'
  }
};

const greetingForHour = (hour: number) => {
  if (hour < 12) return 'Chào buổi sáng';
  if (hour < 18) return 'Chào buổi chiều';
  return 'Chào buổi tối';
};

interface AssistantNavigationProps {
  reminder: AssistantReminder;
  onNavigate: (reminder: AssistantReminder) => void;
  canNavigate: (destination: AssistantDestination) => boolean;
}

interface AssistantChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
}

function ReminderCard({ reminder, onNavigate, canNavigate }: AssistantNavigationProps) {
  const canOpen = canNavigate(reminder.destination);
  return (
    <article
      style={{
        padding: '12px',
        border: `1px solid ${groupDetails[reminder.group].borderColor}`,
        borderRadius: '9px',
        backgroundColor: '#fff',
        display: 'grid',
        gap: '8px'
      }}
    >
      <strong style={{ color: groupDetails[reminder.group].color, lineHeight: 1.4 }}>
        {reminder.title}
      </strong>
      <p style={{ margin: 0, color: '#475569', fontSize: '13px', lineHeight: 1.5 }}>
        {reminder.detail}
      </p>
      <button
        type="button"
        disabled={!canOpen}
        onClick={() => onNavigate(reminder)}
        title={canOpen ? 'Mở màn hình quản lý liên quan' : 'Tài khoản hiện không có quyền truy cập màn hình này'}
        style={{
          justifySelf: 'start',
          padding: '7px 11px',
          border: 0,
          borderRadius: '6px',
          backgroundColor: canOpen ? '#1d4ed8' : '#cbd5e1',
          color: '#fff',
          fontWeight: 700,
          cursor: canOpen ? 'pointer' : 'not-allowed'
        }}
      >
        Xem chi tiết
      </button>
    </article>
  );
}

export function AssistantHeaderButton({
  count,
  onClick
}: {
  count: number;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={`Mở Trợ lý AI, ${count} việc cần chú ý`}
      style={{
        position: 'relative',
        display: 'inline-flex',
        alignItems: 'center',
        gap: '7px',
        padding: '7px 12px',
        border: '1px solid #bfdbfe',
        borderRadius: '8px',
        backgroundColor: '#eff6ff',
        color: '#1e40af',
        fontWeight: 800,
        cursor: 'pointer',
        whiteSpace: 'nowrap'
      }}
    >
      <span aria-hidden="true">✨</span>
      Trợ lý AI
      {count > 0 && (
        <span
          aria-hidden="true"
          style={{
            minWidth: '19px',
            height: '19px',
            padding: '0 4px',
            display: 'inline-grid',
            placeItems: 'center',
            boxSizing: 'border-box',
            borderRadius: '999px',
            backgroundColor: '#dc2626',
            color: '#fff',
            fontSize: '11px',
            lineHeight: 1
          }}
        >
          {count > 99 ? '99+' : count}
        </span>
      )}
    </button>
  );
}

export function AssistantDashboardCard({
  reminders,
  onOpen
}: {
  reminders: AssistantReminder[];
  onOpen: () => void;
}) {
  const counts = reminders.reduce((result, reminder) => {
    result[reminder.group] += 1;
    return result;
  }, { urgent: 0, upcoming: 0, action: 0, monitoring: 0 });

  return (
    <section
      aria-label="Tóm tắt Trợ lý AI"
      style={{
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: '14px',
        padding: '16px 18px',
        border: '1px solid #bfdbfe',
        borderRadius: '12px',
        background: 'linear-gradient(115deg, #eff6ff, #f8fafc)'
      }}
    >
      <div style={{ minWidth: 0 }}>
        <strong style={{ color: '#1e3a8a', fontSize: '15px' }}>✨ Trợ lý AI Nhắc Việc &amp; Điều Phối</strong>
        <p style={{ margin: '5px 0 0', color: '#475569', fontSize: '13px', lineHeight: 1.5 }}>
          {reminders.length === 0
            ? 'Hiện chưa phát hiện đầu việc cần chú ý.'
            : `${counts.urgent} mức khẩn cấp · ${counts.upcoming} cần nhắc · ${counts.action} cần xử lý · ${counts.monitoring} theo dõi`}
        </p>
      </div>
      <button
        type="button"
        onClick={onOpen}
        style={{
          padding: '9px 13px',
          border: 0,
          borderRadius: '7px',
          backgroundColor: '#1d4ed8',
          color: '#fff',
          fontWeight: 800,
          cursor: 'pointer'
        }}
      >
        Xem {reminders.length} việc cần chú ý
      </button>
    </section>
  );
}

export function AIAssistantPanel({
  open,
  reminders,
  onClose,
  onNavigate,
  canNavigate,
  onSendMessage
}: {
  open: boolean;
  reminders: AssistantReminder[];
  onClose: () => void;
  onNavigate: (reminder: AssistantReminder) => void;
  canNavigate: (destination: AssistantDestination) => boolean;
  onSendMessage: (message: string) => Promise<string>;
}) {
  const [activeSpeechId, setActiveSpeechId] = useState<string | null>(null);
  const [speechError, setSpeechError] = useState('');
  const [chatMessages, setChatMessages] = useState<AssistantChatMessage[]>([]);
  const [chatDraft, setChatDraft] = useState('');
  const [isSending, setIsSending] = useState(false);
  const [autoReadResponses, setAutoReadResponses] = useState(false);
  const utteranceRef = useRef<{ id: string; utterance: SpeechSynthesisUtterance } | null>(null);
  const speechTimerRef = useRef<number | null>(null);
  const autoReadRef = useRef(false);
  const messageFeedRef = useRef<HTMLDivElement | null>(null);
  const messageCounterRef = useRef(0);
  const stopReading = () => {
    const activeUtterance = utteranceRef.current;
    utteranceRef.current = null;
    if (speechTimerRef.current !== null) {
      window.clearTimeout(speechTimerRef.current);
      speechTimerRef.current = null;
    }
    if (activeUtterance) {
      try {
        window.speechSynthesis?.cancel();
      } catch (error) {
        setSpeechError(error instanceof Error
          ? `Không thể dừng đọc: ${error.message}`
          : 'Không thể dừng nội dung đọc. Vui lòng thử lại.');
      }
    }
    setActiveSpeechId(null);
  };
  const speakText = (id: string, text: string) => {
    try {
      const synthesis = window.speechSynthesis;
      if (!synthesis) {
        setSpeechError('Trình duyệt chưa hỗ trợ đọc nội dung bằng giọng nói.');
        return;
      }

      stopReading();
      const spokenText = normalizeSpeechText(text);
      const utterance = new SpeechSynthesisUtterance(spokenText);
      utterance.lang = 'vi-VN';
      const vietnameseVoice = getPreferredVietnameseVoice(synthesis.getVoices());
      if (vietnameseVoice) utterance.voice = vietnameseVoice;
      utterance.onstart = () => {
        if (utteranceRef.current?.utterance === utterance) setActiveSpeechId(id);
      };
      utterance.onend = () => {
        if (utteranceRef.current?.utterance !== utterance) return;
        utteranceRef.current = null;
        if (speechTimerRef.current !== null) window.clearTimeout(speechTimerRef.current);
        speechTimerRef.current = null;
        setActiveSpeechId(null);
      };
      utterance.onerror = () => {
        if (utteranceRef.current?.utterance !== utterance) return;
        utteranceRef.current = null;
        if (speechTimerRef.current !== null) window.clearTimeout(speechTimerRef.current);
        speechTimerRef.current = null;
        setActiveSpeechId(null);
        setSpeechError('Không thể phát nội dung đọc. Vui lòng thử nghe lại.');
      };
      utteranceRef.current = { id, utterance };
      setSpeechError('');
      setActiveSpeechId(id);
      speechTimerRef.current = window.setTimeout(() => {
        if (utteranceRef.current?.utterance !== utterance) return;
        utteranceRef.current = null;
        speechTimerRef.current = null;
        let timeoutMessage = 'Đọc phản hồi quá thời gian. Vui lòng thử nghe lại.';
        try {
          synthesis.cancel();
        } catch (error) {
          timeoutMessage = error instanceof Error
            ? `Đọc phản hồi quá thời gian và không thể dừng âm thanh: ${error.message}`
            : 'Đọc phản hồi quá thời gian và không thể dừng âm thanh.';
        }
        setActiveSpeechId(null);
        setSpeechError(timeoutMessage);
      }, Math.max(12000, Math.min(90000, spokenText.length * 150)));
      synthesis.speak(utterance);
    } catch (error) {
      utteranceRef.current = null;
      setActiveSpeechId(null);
      setSpeechError(error instanceof Error
        ? `Không thể phát nội dung đọc: ${error.message}`
        : 'Không thể phát nội dung đọc. Vui lòng thử nghe lại.');
    }
  };
  const closePanel = () => {
    stopReading();
    onClose();
  };

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closePanel();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, closePanel]);

  useEffect(() => () => {
    if (speechTimerRef.current !== null) window.clearTimeout(speechTimerRef.current);
    if (utteranceRef.current) {
      try {
        window.speechSynthesis?.cancel();
      } catch (error) {
        console.error('Không thể dừng nội dung đọc khi đóng trợ lý:', error);
      }
    }
  }, []);
  useEffect(() => {
    const feed = messageFeedRef.current;
    if (feed) feed.scrollTop = feed.scrollHeight;
  }, [chatMessages, isSending]);

  if (!open) return null;

  const now = new Date();
  const counts = reminders.reduce((result, reminder) => {
    result[reminder.group] += 1;
    return result;
  }, { urgent: 0, upcoming: 0, action: 0, monitoring: 0 });
  const orderedReminders = [...reminders].sort((first, second) =>
    (second.overdueDays ?? -1) - (first.overdueDays ?? -1) ||
    first.title.localeCompare(second.title, 'vi', { numeric: true })
  );
  const readSummary = () => {
    const text = orderedReminders
      .map(reminder => `${reminder.spokenTitle || reminder.title}. ${reminder.detail}`)
      .join('. ') || 'Hôm nay chưa có việc cần chú ý.';
    speakText('daily-summary', text);
  };
  const submitChatMessage = async (message: string) => {
    const text = message.trim();
    if (!text || isSending) return;
    messageCounterRef.current += 1;
    const userMessageId = `user-${messageCounterRef.current}`;
    const assistantMessageId = `assistant-${messageCounterRef.current}`;
    setChatMessages(current => [...current, { id: userMessageId, role: 'user', text }]);
    setChatDraft('');
    setIsSending(true);
    try {
      const response = await onSendMessage(text);
      setChatMessages(current => [...current, { id: assistantMessageId, role: 'assistant', text: response }]);
      if (autoReadRef.current) speakText(assistantMessageId, response);
    } catch (error) {
      const response = error instanceof Error
        ? `Không thể xử lý tin nhắn: ${error.message}`
        : 'Không thể xử lý tin nhắn. Vui lòng thử lại.';
      setChatMessages(current => [...current, { id: assistantMessageId, role: 'assistant', text: response }]);
      if (autoReadRef.current) speakText(assistantMessageId, response);
    } finally {
      setIsSending(false);
    }
  };
  const handleChatSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void submitChatMessage(chatDraft);
  };
  const toggleAutoRead = () => {
    const nextValue = !autoReadResponses;
    autoReadRef.current = nextValue;
    setAutoReadResponses(nextValue);
    if (!nextValue) stopReading();
  };

  return (
    <div
      role="presentation"
      onClick={closePanel}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 3000,
        display: 'flex',
        justifyContent: 'flex-end',
        padding: '12px',
        boxSizing: 'border-box',
        backgroundColor: 'rgba(15, 23, 42, 0.42)'
      }}
    >
      <aside
        role="dialog"
        aria-modal="true"
        aria-labelledby="ai-assistant-title"
        onClick={event => event.stopPropagation()}
        style={{
          display: 'flex',
          flexDirection: 'column',
          width: 'min(560px, 100%)',
          maxHeight: '100%',
          borderRadius: '14px',
          backgroundColor: '#f8fafc',
          boxShadow: '0 20px 50px rgba(15, 23, 42, 0.28)',
          overflow: 'hidden'
        }}
      >
        <header style={{ padding: '18px', backgroundColor: '#0f172a', color: '#fff' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '12px' }}>
            <div>
              <h2 id="ai-assistant-title" style={{ margin: 0, fontSize: '18px' }}>✨ Trợ lý AI Nhắc Việc &amp; Điều Phối</h2>
              <p style={{ margin: '8px 0 0', color: '#cbd5e1', fontSize: '13px' }}>
                {greetingForHour(now.getHours())}. {reminders.length === 0
                  ? 'Các dữ liệu hiện có chưa cho thấy đầu việc cần chú ý.'
                  : `Đang có ${reminders.length} việc cần chú ý: ${counts.urgent} mức khẩn cấp, ${counts.upcoming} cần nhắc, ${counts.action} cần xử lý và ${counts.monitoring} việc theo dõi.`}
              </p>
            </div>
            <button
              type="button"
              onClick={closePanel}
              aria-label="Đóng Trợ lý AI"
              style={{
                flexShrink: 0,
                width: '34px',
                height: '34px',
                border: '1px solid #475569',
                borderRadius: '7px',
                backgroundColor: '#1e293b',
                color: '#fff',
                fontSize: '18px',
                cursor: 'pointer'
              }}
            >
              ×
            </button>
          </div>
        </header>
        <div style={{ minHeight: 0, flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
        <div style={{ minHeight: 0, flex: 1, padding: '14px', overflowY: 'auto', display: 'grid', alignContent: 'start', gap: '16px' }}>
          <section aria-label="Đọc tóm tắt công việc" style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
            <button
              type="button"
              onClick={readSummary}
              style={{ minHeight: '44px', padding: '8px 12px', border: 0, borderRadius: '7px', backgroundColor: '#1d4ed8', color: '#fff', fontWeight: 800, cursor: 'pointer' }}
            >
              Đọc lại
            </button>
            <button
              type="button"
              onClick={stopReading}
              disabled={activeSpeechId !== 'daily-summary'}
              style={{ minHeight: '44px', padding: '8px 12px', border: '1px solid #cbd5e1', borderRadius: '7px', backgroundColor: activeSpeechId === 'daily-summary' ? '#fff' : '#f1f5f9', color: '#334155', fontWeight: 700, cursor: activeSpeechId === 'daily-summary' ? 'pointer' : 'not-allowed' }}
            >
              Dừng đọc
            </button>
          </section>
          {orderedReminders.length > 0 && (
            <div style={{ display: 'grid', gap: '9px' }}>
              {orderedReminders.map(reminder => (
                <ReminderCard
                  key={reminder.id}
                  reminder={reminder}
                  onNavigate={onNavigate}
                  canNavigate={canNavigate}
                />
              ))}
            </div>
          )}
          {reminders.length === 0 && (
            <p role="status" style={{ margin: 0, padding: '18px', borderRadius: '9px', backgroundColor: '#fff', color: '#475569', textAlign: 'center' }}>
              Chưa có nhắc việc nào. Trợ lý sẽ cập nhật khi dữ liệu trong hệ thống thay đổi.
            </p>
          )}
          <p style={{ margin: 0, color: '#64748b', fontSize: '11px', lineHeight: 1.5 }}>
            Phân tích trực tiếp từ dữ liệu phiên đã tải; không phát sinh request riêng. Nhắc cọc chỉ xuất hiện khi chưa ghi nhận khoản cọc, vì hệ thống chưa lưu hạn mức cọc mục tiêu riêng.
          </p>
        </div>
        <section aria-label="Chat với Trợ lý AI" style={{ flexShrink: 0, padding: '12px 14px max(12px, env(safe-area-inset-bottom))', borderTop: '1px solid #cbd5e1', backgroundColor: '#fff' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', marginBottom: '8px' }}>
            <h3 style={{ margin: 0, color: '#0f172a', fontSize: '14px' }}>Hỏi Trợ lý AI</h3>
            <button
              type="button"
              onClick={toggleAutoRead}
              aria-pressed={autoReadResponses}
              style={{ minHeight: '44px', padding: '7px 10px', border: '1px solid #cbd5e1', borderRadius: '7px', backgroundColor: autoReadResponses ? '#eff6ff' : '#fff', color: '#1e40af', fontSize: '12px', fontWeight: 700, cursor: 'pointer' }}
            >
              Tự đọc: {autoReadResponses ? 'Bật' : 'Tắt'}
            </button>
          </div>
          <div
            ref={messageFeedRef}
            role="log"
            aria-label="Lịch sử chat Trợ lý AI"
            aria-live="polite"
            style={{ maxHeight: 'min(30vh, 220px)', minHeight: '64px', overflowY: 'auto', display: 'grid', alignContent: 'start', gap: '8px', padding: '8px', border: '1px solid #e2e8f0', borderRadius: '8px', backgroundColor: '#f8fafc' }}
          >
            {chatMessages.length === 0 && (
              <p style={{ margin: 0, color: '#475569', fontSize: '13px', lineHeight: 1.5 }}>
                Nhập mã hợp đồng, hỏi tóm tắt công việc, xem việc đã làm hôm nay, tải báo cáo Excel hoặc gõ lệnh thao tác.
              </p>
            )}
            {chatMessages.map(message => {
              const isActive = activeSpeechId === message.id;
              return (
                <div key={message.id} style={{ display: 'flex', justifyContent: message.role === 'user' ? 'flex-end' : 'flex-start' }}>
                  <div style={{ maxWidth: '94%', padding: '9px 11px', borderRadius: '10px', backgroundColor: message.role === 'user' ? '#dbeafe' : '#fff', color: '#1e293b', overflowWrap: 'anywhere' }}>
                    <p style={{ margin: 0, fontSize: '13px', lineHeight: 1.5, whiteSpace: 'pre-wrap' }}>{message.text}</p>
                    {message.role === 'assistant' && (
                      <button
                        type="button"
                        onClick={() => isActive ? stopReading() : speakText(message.id, message.text)}
                        aria-pressed={isActive}
                        style={{ minHeight: '44px', marginTop: '4px', padding: '6px 9px', border: '1px solid #cbd5e1', borderRadius: '6px', backgroundColor: '#fff', color: '#334155', fontSize: '12px', fontWeight: 700, cursor: 'pointer' }}
                      >
                        {isActive ? 'Dừng đọc' : 'Nghe lại'}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
            {isSending && <p role="status" style={{ margin: 0, color: '#475569', fontSize: '13px' }}>Đang xử lý yêu cầu…</p>}
          </div>
          {speechError && <p role="status" style={{ margin: '6px 0', color: '#b91c1c', fontSize: '12px' }}>{speechError}</p>}
          <form onSubmit={handleChatSubmit} style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', gap: '8px', marginTop: '8px' }}>
            <input
              type="text"
              value={chatDraft}
              onChange={event => setChatDraft(event.target.value)}
              placeholder="Nhập tin nhắn…"
              aria-label="Tin nhắn gửi Trợ lý AI"
              data-voice-ignore="true"
              disabled={isSending}
              style={{ width: '100%', minWidth: 0, minHeight: '48px', boxSizing: 'border-box', padding: '10px 12px', border: '1px solid #94a3b8', borderRadius: '8px', color: '#0f172a', fontSize: '16px' }}
            />
            <button
              type="submit"
              disabled={isSending || !chatDraft.trim()}
              style={{ minWidth: '76px', minHeight: '48px', padding: '10px 14px', border: 0, borderRadius: '8px', backgroundColor: isSending || !chatDraft.trim() ? '#94a3b8' : '#1d4ed8', color: '#fff', fontWeight: 800, cursor: isSending || !chatDraft.trim() ? 'not-allowed' : 'pointer' }}
            >
              {isSending ? 'Đang gửi' : 'Gửi'}
            </button>
          </form>
          <p style={{ margin: '6px 0 0', color: '#64748b', fontSize: '11px' }}>Enter để gửi · Câu trả lời dùng dữ liệu phiên hiện tại, không tải lại từ máy chủ.</p>
        </section>
        </div>
      </aside>
    </div>
  );
}
