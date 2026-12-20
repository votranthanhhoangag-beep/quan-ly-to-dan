import { useCallback, useEffect, useRef, useState, type ChangeEvent } from 'react';
import { createPortal } from 'react-dom';
import { useApp, type VoiceNote } from '../context/AppContext';
import { useGlobalVoiceControl } from './GlobalVoiceProvider';
import { createUniqueId } from '../utils/uniqueId';
import { normalizeXlsxModule } from '../utils/exportExcel';
import { normalizeVoiceInputText } from '../utils/voiceInputNormalizer';
import { supabase } from '../services/supabaseClient';

const audioMimeTypes: Record<string, string> = {
  aac: 'audio/aac',
  m4a: 'audio/mp4',
  mp3: 'audio/mpeg',
  ogg: 'audio/ogg',
  wav: 'audio/wav',
  webm: 'audio/webm'
};

interface AudioApiResponse {
  cleanupWarning?: string;
  error?: string;
  uploadUrl?: string;
  text?: string;
}

const requestAudioApi = async (accessToken: string, payload: Record<string, unknown>) => {
  const response = await fetch('/api/transcribe-audio', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(payload)
  });
  if (!response.headers.get('content-type')?.includes('application/json')) {
    throw new Error('Dịch vụ chuyển ghi âm chưa sẵn sàng. Hãy kiểm tra API trên môi trường triển khai.');
  }
  const result = await response.json() as AudioApiResponse;
  if (!response.ok) {
    throw new Error(result.error || `Không thể xử lý tệp ghi âm (HTTP ${response.status}).`);
  }
  return result;
};

const uploadGeminiAudioFile = (
  uploadUrl: string,
  mimeType: string,
  file: File,
  onProgress: (percent: number) => void
) =>
  new Promise<{ file?: { name?: string; uri?: string } }>((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.timeout = 20 * 60 * 1000;
    request.open('POST', uploadUrl);
    request.setRequestHeader('Content-Type', mimeType);
    request.setRequestHeader('X-Goog-Upload-Command', 'upload, finalize');
    request.setRequestHeader('X-Goog-Upload-Offset', '0');
    request.upload.onprogress = event => {
      if (event.lengthComputable) {
        onProgress(Math.max(0, Math.min(100, Math.round((event.loaded / event.total) * 100))));
      }
    };
    request.onerror = () => reject(new Error('Không thể kết nối tới Gemini để tải ghi âm lên.'));
    request.onabort = () => reject(new Error('Đã hủy tải ghi âm lên.'));
    request.ontimeout = () => reject(new Error('Tải ghi âm lên mất quá thời gian. Hãy kiểm tra mạng và thử lại.'));
    request.onload = () => {
      if (request.status < 200 || request.status >= 300) {
        reject(new Error(`Gemini không nhận được tệp ghi âm. ${request.responseText.slice(0, 240)}`));
        return;
      }
      try {
        resolve(JSON.parse(request.responseText) as { file?: { name?: string; uri?: string } });
      } catch {
        reject(new Error('Gemini trả về thông tin tệp ghi âm không hợp lệ.'));
      }
    };
    request.send(file);
  });

const formatFileSize = (bytes: number) => {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
};

const copyTextToClipboard = async (text: string) => {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      // Fall back for browsers that expose the Clipboard API but deny this write.
    }
  }

  const temporaryInput = document.createElement('textarea');
  temporaryInput.value = text;
  temporaryInput.setAttribute('readonly', '');
  temporaryInput.style.position = 'fixed';
  temporaryInput.style.opacity = '0';
  document.body.appendChild(temporaryInput);
  temporaryInput.select();
  const copied = document.execCommand('copy');
  temporaryInput.remove();
  if (!copied) throw new Error('Trình duyệt không cho phép sao chép nội dung.');
};

interface RecognitionAlternativeLike {
  transcript?: string;
}

interface RecognitionResultLike {
  isFinal: boolean;
  0?: RecognitionAlternativeLike;
}

interface RecognitionEventLike {
  results: ArrayLike<RecognitionResultLike>;
}

interface RecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onstart: (() => void) | null;
  onresult: ((event: RecognitionEventLike) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

type RecognitionConstructor = new () => RecognitionLike;

interface PanelPosition {
  top: number;
  right: number;
  maxHeight: number;
}

const getRecognitionConstructor = (): RecognitionConstructor | undefined => {
  if (typeof window === 'undefined') return undefined;
  const speechWindow = window as Window & {
    SpeechRecognition?: RecognitionConstructor;
    webkitSpeechRecognition?: RecognitionConstructor;
  };
  return speechWindow.SpeechRecognition || speechWindow.webkitSpeechRecognition;
};

const toLocalDateTime = (date: Date) => [
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`,
  `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
].join('T');

const normalizeVietnamese = (value: string) => value
  .toLocaleLowerCase('vi')
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .replace(/đ/g, 'd')
  .trim();

const setDateParts = (
  date: Date,
  year: number,
  month: number,
  day: number,
  hour = date.getHours(),
  minute = date.getMinutes()
) => {
  const result = new Date(year, month - 1, day, hour, minute);
  return result.getFullYear() === year &&
    result.getMonth() === month - 1 &&
    result.getDate() === day &&
    result.getHours() === hour &&
    result.getMinutes() === minute
    ? result
    : null;
};

const parseExplicitTimestamp = (text: string, reference = new Date()): string | null => {
  const normalized = normalizeVietnamese(text);
  let date = new Date(reference);
  let foundTimestamp = false;
  const isoDate = normalized.match(/\b(\d{4})-(\d{1,2})-(\d{1,2})\b/u);
  const numericDate = normalized.match(/\b(\d{1,2})[/. -](\d{1,2})[/. -](\d{2,4})\b/u) ||
    normalized.match(/(?:^|[^a-z0-9])ngay\s+(\d{1,2})[/. -](\d{1,2})(?=$|[^a-z0-9])/u);
  const spokenDate = normalized.match(
    /(?:^|[^a-z0-9])(?:ngay\s*)?(\d{1,2})\s+thang\s+(\d{1,2})(?:\s+nam\s+(\d{4}))?(?=$|[^a-z0-9])/u
  );

  if (isoDate) {
    const parsedDate = setDateParts(
      date,
      Number(isoDate[1]),
      Number(isoDate[2]),
      Number(isoDate[3])
    );
    if (parsedDate) {
      date = parsedDate;
      foundTimestamp = true;
    }
  } else if (numericDate || spokenDate) {
    const parts = numericDate || spokenDate;
    if (parts) {
      let year = Number(parts[3]) || date.getFullYear();
      if (year < 100) year += 2000;
      const parsedDate = setDateParts(date, year, Number(parts[2]), Number(parts[1]));
      if (parsedDate) {
        date = parsedDate;
        foundTimestamp = true;
      }
    }
  } else if (/(?:^|[^a-z0-9])ngay mai(?=$|[^a-z0-9])/u.test(normalized) ||
    /(?:^|[^a-z0-9])hom qua(?=$|[^a-z0-9])/u.test(normalized)) {
    date.setDate(date.getDate() + (normalized.includes('ngay mai') ? 1 : -1));
    foundTimestamp = true;
  } else if (/(?:^|[^a-z0-9])hom nay(?=$|[^a-z0-9])/u.test(normalized)) {
    foundTimestamp = true;
  }

  const numericTime = normalized.match(
    /\b(?:luc\s+)?(\d{1,2})(?::(\d{2})|\s*(?:gio|h)(?:\s*(\d{1,2})\s*(?:phut)?)?)(?:\s*(sang|trua|chieu|toi))?\b/u
  );
  const wordTime = normalized.match(
    /\b(?:luc\s+)?(muoi hai|muoi mot|mot|hai|ba|tu|bon|nam|sau|bay|tam|chin|muoi)\s+gio(?:\s+(sang|trua|chieu|toi))?\b/u
  );
  let hour = 0;
  let minute = 0;
  let period = '';

  if (numericTime) {
    hour = Number(numericTime[1]);
    minute = Number(numericTime[2] || numericTime[3] || 0);
    period = numericTime[4] || '';
  } else if (wordTime) {
    const hourValues: Record<string, number> = {
      mot: 1, hai: 2, ba: 3, tu: 4, bon: 4, nam: 5, sau: 6,
      bay: 7, tam: 8, chin: 9, muoi: 10, 'muoi mot': 11, 'muoi hai': 12
    };
    hour = hourValues[wordTime[1]] || 0;
    period = wordTime[2] || '';
  }

  if (numericTime || wordTime) {
    if ((period === 'chieu' || period === 'toi') && hour < 12) hour += 12;
    if (period === 'sang' && hour === 12) hour = 0;
    const parsedTime = setDateParts(date, date.getFullYear(), date.getMonth() + 1, date.getDate(), hour, minute);
    if (parsedTime) {
      date = parsedTime;
      foundTimestamp = true;
    }
  }

  return foundTimestamp ? toLocalDateTime(date) : null;
};

const parseImportedTimestamp = (value: unknown): string | null => {
  if (value instanceof Date && Number.isFinite(value.getTime())) return toLocalDateTime(value);
  if (typeof value === 'number' && Number.isFinite(value)) {
    if (value >= 10_000 && value <= 100_000) {
      const wholeDays = Math.floor(value);
      const timeOfDay = Math.round((value - wholeDays) * 24 * 60);
      const utcDate = new Date(Date.UTC(1899, 11, 30) + wholeDays * 86_400_000);
      const parsed = setDateParts(
        new Date(),
        utcDate.getUTCFullYear(),
        utcDate.getUTCMonth() + 1,
        utcDate.getUTCDate(),
        Math.floor(timeOfDay / 60),
        timeOfDay % 60
      );
      return parsed ? toLocalDateTime(parsed) : null;
    }
    return null;
  }

  const text = String(value ?? '').trim();
  if (!text) return null;
  const isoDate = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T\s]+(\d{1,2}):(\d{2})(?::\d{2})?)?$/u);
  const vietnameseDate = text.match(/^(\d{1,2})[/. -](\d{1,2})(?:[/. -](\d{2,4}))?(?:\s+(\d{1,2}):(\d{2})(?::\d{2})?)?$/u);
  const timeOnly = text.match(/^(\d{1,2}):(\d{2})$/u);

  if (isoDate) {
    const date = setDateParts(
      new Date(),
      Number(isoDate[1]),
      Number(isoDate[2]),
      Number(isoDate[3]),
      Number(isoDate[4] || 0),
      Number(isoDate[5] || 0)
    );
    return date ? toLocalDateTime(date) : null;
  }

  if (vietnameseDate) {
    let year = Number(vietnameseDate[3]) || new Date().getFullYear();
    if (year < 100) year += 2000;
    const date = setDateParts(
      new Date(),
      year,
      Number(vietnameseDate[2]),
      Number(vietnameseDate[1]),
      Number(vietnameseDate[4] || 0),
      Number(vietnameseDate[5] || 0)
    );
    return date ? toLocalDateTime(date) : null;
  }

  if (timeOnly) {
    const now = new Date();
    const date = setDateParts(now, now.getFullYear(), now.getMonth() + 1, now.getDate(), Number(timeOnly[1]), Number(timeOnly[2]));
    return date ? toLocalDateTime(date) : null;
  }

  return null;
};

const normalizeHeader = (value: unknown) => normalizeVietnamese(String(value ?? ''))
  .replace(/[^a-z0-9 ]/gu, ' ')
  .replace(/\s+/gu, ' ')
  .trim();

const sortVoiceNotes = (notes: VoiceNote[]) => [...notes].sort(
  (first, second) => new Date(second.occurredAt).getTime() - new Date(first.occurredAt).getTime()
);

const parseRowsIntoNotes = (rows: unknown[][]): VoiceNote[] => {
  const headerRowIndex = rows.findIndex(row =>
    row.some(cell => /^(ngay|thoi gian|date|time|timestamp)\b/u.test(normalizeHeader(cell))) ||
    row.some(cell => /^(ghi chu|noi dung|note|content|memo|description)\b/u.test(normalizeHeader(cell)))
  );
  const hasHeader = headerRowIndex >= 0;
  const header = hasHeader ? rows[headerRowIndex].map(normalizeHeader) : [];
  const dateColumn = header.findIndex(value => /^(ngay|thoi gian|date|time|timestamp)\b/u.test(value));
  const noteColumn = header.findIndex(value => /^(ghi chu|noi dung|note|content|memo|description)\b/u.test(value));
  const dataRows = hasHeader ? rows.slice(headerRowIndex + 1) : rows;
  const currentTime = toLocalDateTime(new Date());

  return dataRows.flatMap(row => {
    if (!Array.isArray(row)) return [];
    const rowDateColumn = hasHeader
      ? dateColumn
      : row.findIndex(value => parseImportedTimestamp(value) !== null);
    const dateValue = rowDateColumn >= 0 ? row[rowDateColumn] : undefined;
    const textValues = hasHeader && noteColumn >= 0
      ? [row[noteColumn]]
      : row.filter((_, index) => index !== rowDateColumn);
    const text = textValues.map(value => String(value ?? '').trim()).filter(Boolean).join(' · ');
    if (!text) return [];

    return [{
      id: createUniqueId('voice-note-'),
      occurredAt: parseImportedTimestamp(dateValue) ||
        parseExplicitTimestamp(text) ||
        currentTime,
      text
    }];
  });
};

const parseExcelFile = async (file: File): Promise<VoiceNote[]> => {
  const XLSX = normalizeXlsxModule(await import('xlsx-js-style'));
  const workbook = XLSX.read(await file.arrayBuffer(), { type: 'array', cellDates: true });
  return workbook.SheetNames.flatMap(sheetName => {
    const sheet = workbook.Sheets[sheetName];
    if (!sheet) return [];
    const rows = XLSX.utils.sheet_to_json(sheet, {
      header: 1,
      raw: true,
      defval: ''
    }) as unknown[][];
    return parseRowsIntoNotes(rows);
  });
};

const getWordText = (node: Element, namespace: string) =>
  Array.from(node.getElementsByTagNameNS(namespace, 't'))
    .map(textNode => textNode.textContent || '')
    .join('')
    .trim();

const parseWordFile = async (file: File): Promise<VoiceNote[]> => {
  const { unzipSync } = await import('fflate');
  const archive = unzipSync(new Uint8Array(await file.arrayBuffer()));
  const documentXml = archive['word/document.xml'];
  if (!documentXml) throw new Error('Không tìm thấy nội dung tài liệu Word.');

  const namespace = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const document = new DOMParser().parseFromString(new TextDecoder().decode(documentXml), 'application/xml');
  if (document.getElementsByTagName('parsererror').length > 0) {
    throw new Error('Tệp Word không có cấu trúc hợp lệ.');
  }

  const tableRows = Array.from(document.getElementsByTagNameNS(namespace, 'tr'))
    .map(row => Array.from(row.getElementsByTagNameNS(namespace, 'tc'))
      .map(cell => getWordText(cell, namespace)))
    .filter(row => row.some(Boolean));
  if (tableRows.length > 0) return parseRowsIntoNotes(tableRows);

  const paragraphs = Array.from(document.getElementsByTagNameNS(namespace, 'p'))
    .map(paragraph => getWordText(paragraph, namespace))
    .filter(Boolean);
  return parseRowsIntoNotes(paragraphs.map(paragraph => [paragraph]));
};

const formatRecognitionError = (error: string) => {
  if (error === 'not-allowed' || error === 'service-not-allowed') {
    return 'Chưa có quyền dùng micro. Hãy cấp quyền micro trong trình duyệt rồi thử lại.';
  }
  if (error === 'audio-capture') return 'Không tìm thấy micro. Hãy kiểm tra thiết bị thu âm.';
  if (error === 'network') return 'Không thể nhận dạng giọng nói do kết nối mạng. Hãy thử lại.';
  if (error === 'no-speech') return 'Chưa nghe thấy giọng nói. Hãy thử ghi âm lại.';
  return `Không thể nhận dạng giọng nói (${error}). Hãy thử lại.`;
};

export default function VoiceNotes() {
  const { voiceNotes, setVoiceNotes } = useApp();
  const voiceControl = useGlobalVoiceControl();
  const [isOpen, setIsOpen] = useState(false);
  const [draftText, setDraftText] = useState('');
  const [draftTime, setDraftTime] = useState('');
  const [isListening, setIsListening] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [error, setError] = useState('');
  const [importStatus, setImportStatus] = useState('');
  const [copiedNoteId, setCopiedNoteId] = useState<string | null>(null);
  const [panelPosition, setPanelPosition] = useState<PanelPosition>({ top: 72, right: 16, maxHeight: 600 });
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const audioInputRef = useRef<HTMLInputElement | null>(null);
  const recognitionRef = useRef<RecognitionLike | null>(null);
  const draftBeforeRecordingRef = useRef('');
  const draftTextRef = useRef(draftText);
  const finalTranscriptRef = useRef('');
  const assistantWasEnabledRef = useRef(false);
  const pendingStartRef = useRef(false);
  const voiceControlRef = useRef(voiceControl);

  useEffect(() => {
    draftTextRef.current = draftText;
  }, [draftText]);

  useEffect(() => {
    voiceControlRef.current = voiceControl;
  }, [voiceControl]);

  const restoreAssistant = useCallback(() => {
    if (!assistantWasEnabledRef.current) return;
    assistantWasEnabledRef.current = false;
    if (!voiceControlRef.current.enabled) voiceControlRef.current.toggle();
  }, []);

  useEffect(() => {
    const openFromVoice = () => setIsOpen(true);
    window.addEventListener('erp:voice-open-notes', openFromVoice);
    return () => window.removeEventListener('erp:voice-open-notes', openFromVoice);
  }, []);

  const stopRecognition = useCallback((recognition = recognitionRef.current) => {
    if (!recognition) return;
    try {
      recognition.stop();
    } catch (stopError) {
      recognitionRef.current = null;
      setIsListening(false);
      const message = stopError instanceof Error ? stopError.message : 'Không thể dừng micro.';
      setError(`Không thể dừng ghi âm: ${message}`);
      restoreAssistant();
    }
  }, [restoreAssistant]);

  const startRecognition = useCallback(() => {
    const Recognition = getRecognitionConstructor();
    if (!Recognition) {
      setError('Trình duyệt này chưa hỗ trợ nhận diện giọng nói. Hãy thử Chrome hoặc Edge mới nhất.');
      restoreAssistant();
      return;
    }

    const recognition = new Recognition();
    recognition.lang = 'vi-VN';
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;
    draftBeforeRecordingRef.current = draftTextRef.current.trim();
    finalTranscriptRef.current = '';
    setError('');
    setImportStatus('');
    setIsListening(true);
    recognitionRef.current = recognition;

    recognition.onresult = event => {
      const finalParts: string[] = [];
      const interimParts: string[] = [];
      for (let index = 0; index < event.results.length; index += 1) {
        const result = event.results[index];
        const transcript = result?.[0]?.transcript?.trim() || '';
        if (!transcript) continue;
        (result.isFinal ? finalParts : interimParts).push(transcript);
      }

      const finalText = finalParts.join(' ').trim();
      const interimText = interimParts.join(' ').trim();
      finalTranscriptRef.current = finalText;
      setDraftText(normalizeVoiceInputText(
        [draftBeforeRecordingRef.current, finalText, interimText].filter(Boolean).join(' ')
      ));
      if (finalText) {
        setDraftTime(parseExplicitTimestamp(normalizeVoiceInputText(finalText)) || toLocalDateTime(new Date()));
      }
    };

    recognition.onerror = event => setError(formatRecognitionError(event.error));
    recognition.onend = () => {
      if (recognitionRef.current !== recognition) return;
      recognitionRef.current = null;
      setIsListening(false);
      const finalText = finalTranscriptRef.current.trim();
      if (finalText) {
        setDraftText(normalizeVoiceInputText(
          [draftBeforeRecordingRef.current, finalText].filter(Boolean).join(' ')
        ));
        setDraftTime(parseExplicitTimestamp(normalizeVoiceInputText(finalText)) || toLocalDateTime(new Date()));
      }
      window.setTimeout(restoreAssistant, 150);
    };

    try {
      recognition.start();
    } catch (startError) {
      recognitionRef.current = null;
      setIsListening(false);
      const message = startError instanceof Error ? startError.message : 'Không thể khởi động micro.';
      setError(`Không thể bắt đầu ghi âm: ${message}`);
      restoreAssistant();
    }
  }, [restoreAssistant]);

  useEffect(() => {
    if (!pendingStartRef.current) return;
    if (voiceControl.enabled) {
      pendingStartRef.current = false;
      assistantWasEnabledRef.current = false;
      return;
    }
    const timer = window.setTimeout(() => {
      pendingStartRef.current = false;
      startRecognition();
    }, 250);
    return () => window.clearTimeout(timer);
  }, [startRecognition, voiceControl.enabled]);

  useEffect(() => {
    if (!isOpen) return;
    const updatePanelPosition = () => {
      const trigger = triggerRef.current;
      if (!trigger) return;
      const rect = trigger.getBoundingClientRect();
      const preferredMaxHeight = Math.min(620, window.innerHeight - 24);
      let top = rect.bottom + 8;
      if (top + preferredMaxHeight > window.innerHeight - 12) {
        top = Math.max(12, rect.top - preferredMaxHeight - 8);
      }
      setPanelPosition({
        top,
        right: Math.max(12, window.innerWidth - rect.right),
        maxHeight: Math.max(180, Math.min(preferredMaxHeight, window.innerHeight - top - 12))
      });
    };
    updatePanelPosition();
    window.addEventListener('resize', updatePanelPosition);
    window.addEventListener('scroll', updatePanelPosition, true);
    return () => {
      window.removeEventListener('resize', updatePanelPosition);
      window.removeEventListener('scroll', updatePanelPosition, true);
    };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsOpen(false);
        stopRecognition();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, stopRecognition]);

  useEffect(() => () => {
    const recognition = recognitionRef.current;
    recognitionRef.current = null;
    if (recognition) {
      recognition.onresult = null;
      recognition.onerror = null;
      recognition.onend = restoreAssistant;
      try {
        recognition.stop();
      } catch (stopError) {
        console.error('Không thể dừng nhận diện giọng nói khi đóng bảng ghi chú.', stopError);
        restoreAssistant();
      }
    } else if (pendingStartRef.current) {
      pendingStartRef.current = false;
      restoreAssistant();
    }
  }, [restoreAssistant]);

  const handleMicrophone = () => {
    if (recognitionRef.current) {
      stopRecognition();
      return;
    }
    if (pendingStartRef.current) return;
    setError('');
    assistantWasEnabledRef.current = voiceControl.enabled;
    if (voiceControl.enabled) {
      pendingStartRef.current = true;
      voiceControl.toggle();
      return;
    }
    startRecognition();
  };

  const handleSaveDraft = () => {
    const text = normalizeVoiceInputText(draftText).trim();
    if (!text) {
      setError('Nhập nội dung ghi chú trước khi lưu.');
      return;
    }
    const note: VoiceNote = {
      id: createUniqueId('voice-note-'),
      occurredAt: draftTime || toLocalDateTime(new Date()),
      text
    };
    setVoiceNotes(current => sortVoiceNotes([note, ...current]));
    setDraftText('');
    setDraftTime('');
    setError('');
    setImportStatus('');
  };

  const handleImportFiles = async (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files || []);
    event.target.value = '';
    if (files.length === 0) return;
    setIsImporting(true);
    setError('');
    setImportStatus('');
    const importedNotes: VoiceNote[] = [];
    const errors: string[] = [];

    for (const file of files) {
      try {
        if (file.size > 10 * 1024 * 1024) {
          throw new Error('Tệp vượt quá giới hạn 10 MB.');
        }
        const extension = file.name.split('.').pop()?.toLocaleLowerCase('vi');
        const notes = extension === 'xlsx' || extension === 'xls'
          ? await parseExcelFile(file)
          : extension === 'docx'
            ? await parseWordFile(file)
            : (() => { throw new Error('Chỉ hỗ trợ tệp .xlsx, .xls và .docx.'); })();
        importedNotes.push(...notes);
        if (notes.length === 0) errors.push(`${file.name}: không tìm thấy dòng ghi chú.`);
      } catch (importError) {
        const message = importError instanceof Error ? importError.message : 'Không đọc được tệp.';
        errors.push(`${file.name}: ${message}`);
      }
    }

    if (importedNotes.length > 0) {
      setVoiceNotes(current => sortVoiceNotes([...importedNotes, ...current]));
      setImportStatus(`Đã nhập ${importedNotes.length} ghi chú.`);
    }
    if (errors.length > 0) setError(errors.join(' '));
    setIsImporting(false);
  };

  const handleTranscribeAudio = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    const extension = file.name.split('.').pop()?.toLocaleLowerCase('vi') || '';
    const mimeType = audioMimeTypes[extension];
    if (!mimeType) {
      setError('Chỉ hỗ trợ ghi âm .m4a, .mp3, .wav, .ogg, .aac và .webm.');
      return;
    }
    if (file.size === 0 || file.size > 200 * 1024 * 1024) {
      setError('Tệp ghi âm phải có dung lượng lớn hơn 0 và không vượt quá 200 MB.');
      return;
    }
    if (!supabase) {
      setError('Chưa kết nối Supabase. Hãy đăng nhập lại rồi thử tải ghi âm.');
      return;
    }

    setIsTranscribing(true);
    setError('');
    setImportStatus('Đang tải ghi âm lên Gemini và chuyển thành văn bản...');

    try {
      const { data, error: sessionError } = await supabase.auth.getSession();
      if (sessionError) throw new Error(`Không thể xác thực phiên đăng nhập: ${sessionError.message}`);
      const accessToken = data.session?.access_token || '';
      if (!accessToken) throw new Error('Phiên đăng nhập đã hết hạn. Hãy đăng nhập lại rồi thử tải ghi âm.');

      const uploadSession = await requestAudioApi(accessToken, {
        action: 'start',
        fileName: file.name,
        fileSize: file.size,
        mimeType
      });
      if (!uploadSession.uploadUrl) throw new Error('Gemini không tạo được phiên tải ghi âm lên.');

      const uploaded = await uploadGeminiAudioFile(
        uploadSession.uploadUrl,
        mimeType,
        file,
        percent => setImportStatus(`Đang tải ghi âm lên Gemini: ${percent}% (${formatFileSize(file.size)})`)
      );
      const fileUri = uploaded.file?.uri || '';
      const uploadedFileName = uploaded.file?.name || '';
      if (!fileUri || !uploadedFileName) throw new Error('Gemini tải tệp lên nhưng không trả thông tin tệp hợp lệ.');
      setImportStatus('Tệp đã tải xong. Gemini đang bóc băng ghi âm dài...');

      let transcription: AudioApiResponse;
      try {
        transcription = await requestAudioApi(accessToken, {
          action: 'transcribe',
          fileName: uploadedFileName,
          fileUri,
          mimeType
        });
      } catch (transcriptionError) {
        try {
          await requestAudioApi(accessToken, { action: 'cleanup', fileName: uploadedFileName });
        } catch (cleanupError) {
          console.error('Không thể dọn tệp ghi âm tạm trên Gemini.', cleanupError);
        }
        throw transcriptionError;
      }

      const text = normalizeVoiceInputText(transcription.text || '');
      if (!text) throw new Error('Không nghe rõ lời nói trong tệp. Hãy chọn bản ghi âm khác.');
      setDraftText(text);
      const mentionedTime = parseExplicitTimestamp(text);
      if (mentionedTime) setDraftTime(mentionedTime);
      setImportStatus(`Đã chuyển ${file.name} thành văn bản. Bạn có thể chỉnh sửa rồi lưu ghi chú.${transcription.cleanupWarning || ''}`);
    } catch (transcriptionError) {
      setError(transcriptionError instanceof Error ? transcriptionError.message : 'Không thể chuyển ghi âm thành văn bản.');
      setImportStatus('');
    } finally {
      setIsTranscribing(false);
    }
  };

  const handleCopyNote = async (note: VoiceNote) => {
    try {
      await copyTextToClipboard(note.text);
      setCopiedNoteId(note.id);
      setError('');
    } catch (copyError) {
      setError(copyError instanceof Error ? copyError.message : 'Không thể sao chép nội dung ghi chú.');
    }
  };

  const updateNote = (id: string, update: Partial<Pick<VoiceNote, 'occurredAt' | 'text'>>) => {
    setVoiceNotes(current => {
      const normalizedUpdate = update.occurredAt === ''
        ? { ...update, occurredAt: toLocalDateTime(new Date()) }
        : update;
      const updated = current.map(note => note.id === id ? { ...note, ...normalizedUpdate } : note);
      return normalizedUpdate.occurredAt === undefined ? updated : sortVoiceNotes(updated);
    });
  };

  const removeNote = (id: string) => {
    setVoiceNotes(current => current.filter(note => note.id !== id));
  };

  const closePanel = () => {
    setIsOpen(false);
    stopRecognition();
  };

  const speechSupported = typeof window !== 'undefined' && Boolean(getRecognitionConstructor());
  const sortedNotes = voiceNotes;
  const panel = isOpen && typeof document !== 'undefined' ? createPortal(
    <section
      className="erp-voice-notes-panel"
      role="dialog"
      aria-label="Bảng ghi chú giọng nói"
      aria-modal="true"
      data-voice-ignore="true"
      style={{
        position: 'fixed',
        zIndex: 2500,
        top: `${panelPosition.top}px`,
        right: `${panelPosition.right}px`,
        display: 'flex',
        flexDirection: 'column',
        width: 'min(560px, calc(100vw - 24px))',
        maxHeight: `${panelPosition.maxHeight}px`,
        overflow: 'hidden',
        border: '1px solid #cbd5e1',
        borderRadius: '12px',
        backgroundColor: '#fff',
        color: '#0f172a',
        boxShadow: '0 12px 32px rgb(15 23 42 / 20%)'
      }}
    >
      <header style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', padding: '14px 16px', borderBottom: '1px solid #e2e8f0' }}>
        <div>
          <h2 style={{ margin: 0, fontSize: '16px', fontWeight: 800, color: '#1e293b' }}>Ghi chú</h2>
          <small style={{ display: 'block', marginTop: '3px', color: '#64748b' }}>Đồng bộ qua Supabase</small>
        </div>
        <button type="button" onClick={closePanel} aria-label="Đóng bảng ghi chú" style={{ display: 'grid', width: '34px', height: '34px', placeItems: 'center', border: '1px solid #cbd5e1', borderRadius: '7px', background: '#fff', color: '#334155', cursor: 'pointer', fontSize: '18px' }}>
          ×
        </button>
      </header>

      <div style={{ overflowY: 'auto', padding: '14px 16px' }}>
        <div style={{ display: 'grid', gap: '10px', padding: '12px', border: '1px solid #e2e8f0', borderRadius: '9px', backgroundColor: '#f8fafc' }}>
          <label style={{ display: 'grid', gap: '5px', color: '#334155', fontSize: '12px', fontWeight: 700 }}>
            Thời gian
            <input
              type="datetime-local"
              value={draftTime}
              onChange={event => setDraftTime(event.target.value)}
              aria-label="Thời gian ghi chú mới"
              style={{ width: '100%', padding: '8px 9px', border: '1px solid #cbd5e1', borderRadius: '6px', background: '#fff', color: '#0f172a', font: 'inherit' }}
            />
          </label>
          <label style={{ display: 'grid', gap: '5px', color: '#334155', fontSize: '12px', fontWeight: 700 }}>
            Nội dung
            <textarea
              rows={3}
              value={draftText}
              onChange={event => setDraftText(event.target.value)}
              onBlur={() => setDraftText(current => normalizeVoiceInputText(current))}
              placeholder="Nói vào micro hoặc nhập ghi chú..."
              aria-label="Nội dung ghi chú mới"
              style={{ width: '100%', minHeight: '76px', padding: '9px', border: '1px solid #cbd5e1', borderRadius: '6px', background: '#fff', color: '#0f172a', font: 'inherit', fontSize: '13px', lineHeight: 1.45 }}
            />
          </label>
          <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
            <button type="button" onClick={handleMicrophone} disabled={(!speechSupported && !isListening) || isTranscribing} aria-pressed={isListening} style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '7px', minHeight: '38px', padding: '8px 11px', border: 0, borderRadius: '7px', background: isListening ? '#b91c1c' : '#0f766e', color: '#fff', fontWeight: 700, cursor: speechSupported && !isTranscribing ? 'pointer' : 'not-allowed', opacity: speechSupported && !isTranscribing ? 1 : 0.6 }}>
              <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <rect x="9" y="2" width="6" height="12" rx="3" />
                <path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3m-4 0h8" />
              </svg>
              {isListening ? 'Dừng ghi âm' : 'Ghi âm tiếng Việt'}
            </button>
            <button
              type="button"
              onClick={() => audioInputRef.current?.click()}
              disabled={isTranscribing || isImporting || isListening}
              aria-busy={isTranscribing}
              style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '7px', minHeight: '38px', padding: '8px 11px', border: 0, borderRadius: '7px', background: '#7c3aed', color: '#fff', fontWeight: 700, cursor: isTranscribing || isImporting ? 'wait' : 'pointer', opacity: isTranscribing || isImporting ? 0.7 : 1 }}
            >
              <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 16V4m-5 5 5-5 5 5" />
                <path d="M5 14v5a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-5" />
              </svg>
              {isTranscribing ? 'Đang chuyển...' : 'Tải ghi âm'}
            </button>
            <input
              ref={audioInputRef}
              type="file"
              accept=".m4a,.mp3,.wav,.ogg,.aac,.webm,audio/mp4,audio/mpeg,audio/wav,audio/ogg,audio/aac,audio/webm"
              aria-label="Chọn tệp ghi âm để chuyển thành văn bản"
              onChange={event => void handleTranscribeAudio(event)}
              style={{ display: 'none' }}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={isImporting || isTranscribing || isListening}
              aria-label="Tải file Excel (.xlsx, .xls) hoặc Word (.docx)"
              title="Tải file Excel (.xlsx, .xls) hoặc Word (.docx)"
              aria-busy={isImporting}
              style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '7px', minHeight: '38px', padding: '8px 11px', border: '1px solid #cbd5e1', borderRadius: '7px', background: '#fff', color: '#334155', fontWeight: 700, cursor: isImporting ? 'wait' : 'pointer' }}
            >
              <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 16V4m-5 5 5-5 5 5" />
                <path d="M5 14v5a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-5" />
              </svg>
              {isImporting ? 'Đang đọc tệp...' : 'Tải file'}
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".xlsx,.xls,.docx"
              multiple
              aria-label="Chọn tệp Excel hoặc Word để nhập ghi chú"
              onChange={event => void handleImportFiles(event)}
              style={{ display: 'none' }}
            />
            <button type="button" onClick={handleSaveDraft} disabled={!draftText.trim() || isTranscribing} style={{ minHeight: '38px', marginLeft: 'auto', padding: '8px 13px', border: 0, borderRadius: '7px', background: '#1d4ed8', color: '#fff', fontWeight: 700, cursor: draftText.trim() && !isTranscribing ? 'pointer' : 'not-allowed', opacity: draftText.trim() && !isTranscribing ? 1 : 0.5 }}>
              Lưu ghi chú
            </button>
          </div>
          {!draftTime && <small style={{ color: '#64748b' }}>Để trống thời gian để tự gắn khi lưu.</small>}
          {isListening && <small role="status" aria-live="polite" style={{ color: '#b91c1c', fontWeight: 700 }}>Đang nghe tiếng Việt · dừng để hoàn tất</small>}
          {!speechSupported && <small style={{ color: '#92400e' }}>Trình duyệt hiện tại chưa hỗ trợ nhận diện giọng nói.</small>}
          {error && <p role="alert" style={{ margin: 0, color: '#b91c1c', fontSize: '12px', fontWeight: 700 }}>{error}</p>}
          {importStatus && <p role="status" aria-live="polite" style={{ margin: 0, color: '#166534', fontSize: '12px', fontWeight: 700 }}>{importStatus}</p>}
        </div>

        <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: '10px', margin: '16px 0 9px' }}>
          <h3 style={{ margin: 0, color: '#334155', fontSize: '14px', fontWeight: 800 }}>Danh sách ghi chú</h3>
          <small style={{ color: '#64748b' }}>{sortedNotes.length} ghi chú · mới nhất trước</small>
        </div>
        {sortedNotes.length === 0 ? (
          <p style={{ margin: 0, padding: '18px 12px', border: '1px dashed #cbd5e1', borderRadius: '8px', color: '#64748b', textAlign: 'center', fontSize: '13px' }}>
            Chưa có ghi chú. Nội dung đã lưu sẽ hiển thị tại đây.
          </p>
        ) : (
          <div style={{ display: 'grid', gap: '8px' }}>
            {sortedNotes.map(note => (
              <article key={note.id} style={{ display: 'grid', gap: '7px', padding: '10px', border: '1px solid #e2e8f0', borderRadius: '8px', background: '#fff' }}>
                <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                  <input
                    type="datetime-local"
                    value={note.occurredAt}
                    onChange={event => updateNote(note.id, { occurredAt: event.target.value })}
                    aria-label="Chỉnh thời gian ghi chú"
                    style={{ minWidth: '150px', flex: 1, padding: '6px 7px', border: '1px solid #cbd5e1', borderRadius: '5px', color: '#334155', font: 'inherit', fontSize: '12px' }}
                  />
                  <button
                    type="button"
                    onClick={() => void handleCopyNote(note)}
                    aria-label={`Copy nội dung ghi chú ngày ${new Date(note.occurredAt).toLocaleDateString('vi-VN')}`}
                    style={{ minHeight: '34px', padding: '6px 10px', border: 0, borderRadius: '6px', background: copiedNoteId === note.id ? '#15803d' : '#1d4ed8', color: '#fff', fontSize: '12px', fontWeight: 800, cursor: 'pointer' }}
                  >
                    {copiedNoteId === note.id ? 'Đã copy!' : 'Copy nội dung'}
                  </button>
                  <button type="button" onClick={() => removeNote(note.id)} aria-label="Xóa ghi chú" style={{ flexShrink: 0, padding: '6px 8px', border: '1px solid #fecaca', borderRadius: '5px', background: '#fff7f7', color: '#b91c1c', fontSize: '12px', fontWeight: 700, cursor: 'pointer' }}>
                    Xóa
                  </button>
                </div>
                <textarea
                  rows={2}
                  value={note.text}
                  onChange={event => updateNote(note.id, { text: event.target.value })}
                  onBlur={event => updateNote(note.id, { text: normalizeVoiceInputText(event.currentTarget.value) })}
                  aria-label="Chỉnh nội dung ghi chú"
                  style={{ width: '100%', minHeight: '52px', padding: '8px', border: '1px solid #e2e8f0', borderRadius: '5px', color: '#0f172a', font: 'inherit', fontSize: '13px', lineHeight: 1.4 }}
                />
              </article>
            ))}
          </div>
        )}
      </div>
    </section>,
    document.body
  ) : null;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="erp-voice-notes-trigger"
        onClick={() => setIsOpen(open => !open)}
        aria-expanded={isOpen}
        aria-label={`Mở bảng ghi chú, ${voiceNotes.length} ghi chú`}
        data-voice-ignore="true"
        style={{ display: 'inline-flex', alignItems: 'center', gap: '7px', minHeight: '38px', padding: '7px 10px', border: '1px solid #99f6e4', borderRadius: '7px', background: '#f0fdfa', color: '#115e59', fontSize: '12px', fontWeight: 800, cursor: 'pointer', whiteSpace: 'nowrap' }}
      >
        <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M12 20h9" />
          <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4Z" />
        </svg>
        <span>Ghi chú</span>
        {voiceNotes.length > 0 && <span aria-hidden="true" style={{ minWidth: '18px', padding: '2px 5px', borderRadius: '999px', background: '#ccfbf1', color: '#115e59', textAlign: 'center', fontSize: '10px' }}>{voiceNotes.length}</span>}
      </button>
      {panel}
    </>
  );
}
