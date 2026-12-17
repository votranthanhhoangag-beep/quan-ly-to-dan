import { useCallback, useEffect, useRef, useState } from 'react';
import { getPreferredVietnameseVoice, normalizeSpeechText } from '../utils/speechText';

export type TroLyVoiceMode = 'off' | 'requesting_permission' | 'waiting_name' | 'listening_command' | 'speaking';

interface RecognitionAlternativeLike {
  transcript: string;
}

interface RecognitionResultLike {
  isFinal: boolean;
  0?: RecognitionAlternativeLike;
}

interface RecognitionEventLike {
  resultIndex: number;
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

const getSpeechRecognitionConstructor = (): RecognitionConstructor | undefined => {
  if (typeof window === 'undefined') return undefined;
  const speechWindow = window as Window & {
    SpeechRecognition?: RecognitionConstructor;
    webkitSpeechRecognition?: RecognitionConstructor;
  };
  return speechWindow.SpeechRecognition || speechWindow.webkitSpeechRecognition;
};

interface ScreenWakeLockLike {
  released: boolean;
  release: () => Promise<void>;
  addEventListener: (type: 'release', listener: () => void) => void;
}

const DEFAULT_WAKE_WORD = 'trợ lý';
const WAKE_WORD_STORAGE_KEY = 'erp.voice.wakeWord';
const WAKE_ACKNOWLEDGEMENT = 'Trợ lý nghe rõ, mời anh ra lệnh.';
const START_ACKNOWLEDGEMENT = 'Trợ lý đã bật. Mời anh gọi Trợ lý để ra lệnh.';

interface UseTroLyWakeOptions {
  onCommand: (commandText: string) => string | Promise<string>;
  onLocalTranscript?: (commandText: string, isFinal: boolean) => { handled: boolean; message?: string };
  getUnrecognizedMessage?: () => string;
}

export const normalizeVi = (value: string) => value
  .toLocaleLowerCase('vi')
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .replace(/đ/g, 'd')
  .replace(/[^a-z0-9\s]/g, ' ')
  .replace(/\s+/g, ' ')
  .trim();

const stopPhrases = ['dung lai', 'dung tro ly', 'ngung', 'tam dung', 'thoi khong thao tac', 'ngu di'];
const isStopCommand = (value: string) => {
  const command = normalizeVi(value);
  return command === 'dung' || stopPhrases.some(phrase =>
    command === phrase || command.startsWith(`${phrase} `) || command.endsWith(` ${phrase}`)
  );
};

const extractWakeRemainder = (transcript: string, wakeWord: string) => {
  const normalized = normalizeVi(transcript);
  const wakePrefix = normalizeVi(wakeWord) || normalizeVi(DEFAULT_WAKE_WORD);
  const command = normalized.replace(/^(?:(?:da|oi)\s+)?/u, '');
  if (command !== wakePrefix && !command.startsWith(`${wakePrefix} `)) return null;
  const remainder = command.slice(wakePrefix.length).trim().replace(/^oi\b\s*/u, '');
  const wakePrefixLength = normalized.length - remainder.length;
  let sourceOffset = 0;
  while (sourceOffset < transcript.length &&
    normalizeVi(transcript.slice(0, sourceOffset)).length < wakePrefixLength) sourceOffset += 1;
  return transcript.slice(sourceOffset).trim();
};

const isWakeAcknowledgement = (remainder: string) =>
  /^(?:(?:em|ban|co) )?(?:nghe(?: khong)?|co nghe khong|khong)?$/u.test(normalizeVi(remainder));

export function useTroLyWake({ onCommand, onLocalTranscript, getUnrecognizedMessage }: UseTroLyWakeOptions) {
  const [mode, setMode] = useState<TroLyVoiceMode>('off');
  const [heard, setHeard] = useState('');
  const [result, setResult] = useState('');
  const [error, setError] = useState('');
  const [wakeWord, setWakeWordState] = useState(() => {
    if (typeof window === 'undefined') return DEFAULT_WAKE_WORD;
    try {
      return window.localStorage.getItem(WAKE_WORD_STORAGE_KEY)?.trim() || DEFAULT_WAKE_WORD;
    } catch {
      return DEFAULT_WAKE_WORD;
    }
  });
  const modeRef = useRef<TroLyVoiceMode>('off');
  const activeRef = useRef(false);
  const microphoneReadyRef = useRef(false);
  const recognitionRef = useRef<RecognitionLike | null>(null);
  const restartTimerRef = useRef<number | null>(null);
  const speechTimerRef = useRef<number | null>(null);
  const networkRetryIndexRef = useRef(0);
  const permissionRequestIdRef = useRef(0);
  const lastFinalTranscriptRef = useRef<{ transcript: string; at: number } | null>(null);
  const speechRequestIdRef = useRef(0);
  const finishedSpeechRequestRef = useRef(0);
  const wakeLockRef = useRef<ScreenWakeLockLike | null>(null);
  const wakeLockRequestPendingRef = useRef(false);
  const requestScreenWakeLockRef = useRef<() => void>(() => undefined);
  const processingRef = useRef(false);
  const onCommandRef = useRef(onCommand);
  const onLocalTranscriptRef = useRef(onLocalTranscript);
  const getUnrecognizedMessageRef = useRef(getUnrecognizedMessage);
  const wakeWordRef = useRef(wakeWord);
  const audioContextRef = useRef<AudioContext | null>(null);
  const speakRef = useRef<(text: string, nextMode?: TroLyVoiceMode) => void>(() => undefined);
  const wakeAndListenRef = useRef<(remainder?: string) => void>(() => undefined);
  const runCommandRef = useRef<(commandText: string) => void>(() => undefined);
  const startRecognitionRef = useRef<() => void>(() => undefined);

  useEffect(() => {
    onCommandRef.current = onCommand;
  }, [onCommand]);

  useEffect(() => {
    onLocalTranscriptRef.current = onLocalTranscript;
    getUnrecognizedMessageRef.current = getUnrecognizedMessage;
  }, [getUnrecognizedMessage, onLocalTranscript]);

  useEffect(() => {
    const storedWakeWord = wakeWord.trim() || DEFAULT_WAKE_WORD;
    wakeWordRef.current = storedWakeWord;
    try {
      window.localStorage.setItem(WAKE_WORD_STORAGE_KEY, storedWakeWord);
    } catch {
      setError('Không thể lưu từ khóa đánh thức trên thiết bị.');
    }
  }, [wakeWord]);

  const setWakeWord = useCallback((value: string) => {
    setWakeWordState(value.slice(0, 40));
  }, []);

  const updateMode = useCallback((nextMode: TroLyVoiceMode) => {
    modeRef.current = nextMode;
    setMode(nextMode);
  }, []);

  const clearRestartTimer = useCallback(() => {
    if (restartTimerRef.current !== null) {
      window.clearTimeout(restartTimerRef.current);
      restartTimerRef.current = null;
    }
  }, []);

  const cancelSpeech = useCallback(() => {
    try {
      window.speechSynthesis?.cancel();
    } catch (speechError) {
      const message = speechError instanceof Error ? speechError.message : 'Trình duyệt từ chối dừng âm thanh.';
      setError(`Không thể dừng âm thanh: ${message}`);
    }
  }, []);

  const releaseScreenWakeLock = useCallback(() => {
    const wakeLock = wakeLockRef.current;
    wakeLockRef.current = null;
    if (wakeLock && !wakeLock.released) {
      void wakeLock.release().catch(() => {
        if (activeRef.current) setError('Không thể nhả khóa màn hình. Hãy tắt trợ lý rồi thử lại.');
      });
    }
  }, []);

  const requestScreenWakeLock = useCallback(async () => {
    const wakeLockApi = (navigator as Navigator & {
      wakeLock?: { request: (type: 'screen') => Promise<ScreenWakeLockLike> };
    }).wakeLock;
    if (!activeRef.current || document.visibilityState !== 'visible' ||
      !wakeLockApi || wakeLockRef.current && !wakeLockRef.current.released ||
      wakeLockRequestPendingRef.current) return;

    wakeLockRequestPendingRef.current = true;
    try {
      const wakeLock = await wakeLockApi.request('screen');
      if (!activeRef.current || document.visibilityState !== 'visible') {
        await wakeLock.release();
        return;
      }
      wakeLockRef.current = wakeLock;
      wakeLock.addEventListener('release', () => {
        if (wakeLockRef.current !== wakeLock) return;
        wakeLockRef.current = null;
        if (activeRef.current && document.visibilityState === 'visible') {
          window.setTimeout(() => requestScreenWakeLockRef.current(), 250);
        }
      });
    } catch {
      if (activeRef.current) {
        setError(current => current || 'Thiết bị không cho phép giữ màn hình sáng; màn hình có thể tự khóa.');
      }
    } finally {
      wakeLockRequestPendingRef.current = false;
    }
  }, []);

  useEffect(() => {
    requestScreenWakeLockRef.current = () => {
      void requestScreenWakeLock();
    };
  }, [requestScreenWakeLock]);

  const scheduleRecognitionRestart = useCallback((delay = 250) => {
    if (!activeRef.current || !microphoneReadyRef.current || modeRef.current === 'speaking') return;
    clearRestartTimer();
    restartTimerRef.current = window.setTimeout(() => {
      restartTimerRef.current = null;
      startRecognitionRef.current();
    }, delay);
  }, [clearRestartTimer]);

  const stopRecognition = useCallback(() => {
    if (!recognitionRef.current) return;
    try {
      recognitionRef.current.stop();
    } catch {
      // Recognition may already be stopped.
    }
  }, []);

  const startRecognition = useCallback(() => {
    if (!activeRef.current ||
      !microphoneReadyRef.current ||
      recognitionRef.current ||
      modeRef.current === 'speaking') return;
    const Recognition = getSpeechRecognitionConstructor();
    if (!Recognition) {
      setError('Trình duyệt này chưa hỗ trợ nhận diện giọng nói. Hãy cập nhật Safari hoặc Chrome trên thiết bị.');
      activeRef.current = false;
      microphoneReadyRef.current = false;
      clearRestartTimer();
      releaseScreenWakeLock();
      updateMode('off');
      return;
    }

    const recognition = new Recognition();
    recognition.lang = 'vi-VN';
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;

    recognition.onstart = () => {
      networkRetryIndexRef.current = 0;
      setError(current =>
        current.startsWith('Mất kết nối') ||
        current.startsWith('Đang khởi tạo lại')
          ? ''
          : current
      );
    };

    recognition.onresult = event => {
      for (let index = event.resultIndex; index < event.results.length; index += 1) {
        const resultItem = event.results[index];
        const transcript = resultItem[0]?.transcript?.trim() || '';
        if (!transcript) continue;
        networkRetryIndexRef.current = 0;
        setHeard(transcript);
        if (!resultItem.isFinal) continue;

        const normalizedTranscript = normalizeVi(transcript);
        const now = Date.now();
        const lastTranscript = lastFinalTranscriptRef.current;
        if (lastTranscript?.transcript === normalizedTranscript && now - lastTranscript.at < 1500) continue;
        lastFinalTranscriptRef.current = { transcript: normalizedTranscript, at: now };

        if (modeRef.current === 'waiting_name') {
          setError(current => current.startsWith('Mất kết nối') ? '' : current);
          const wakeRemainder = extractWakeRemainder(transcript, wakeWordRef.current);
          if (isStopCommand(wakeRemainder ?? transcript)) {
            activeRef.current = false;
            microphoneReadyRef.current = false;
            clearRestartTimer();
            stopRecognition();
            releaseScreenWakeLock();
            speakRef.current('Dạ, em đã tắt trợ lý.', 'off');
            return;
          }
          if (wakeRemainder === null) continue;
          stopRecognition();
          wakeAndListenRef.current(
            !wakeRemainder || isWakeAcknowledgement(wakeRemainder) ? undefined : wakeRemainder
          );
          return;
        }

        if (modeRef.current === 'listening_command') {
          const wakeRemainder = extractWakeRemainder(transcript, wakeWordRef.current);
          if (wakeRemainder !== null && isWakeAcknowledgement(wakeRemainder)) {
            stopRecognition();
            speakRef.current(WAKE_ACKNOWLEDGEMENT, 'listening_command');
            break;
          }
          const cleanCommand = wakeRemainder === null ? transcript.trim() : wakeRemainder;
          if (!cleanCommand) continue;
          if (isStopCommand(cleanCommand)) {
            activeRef.current = false;
            microphoneReadyRef.current = false;
            clearRestartTimer();
            stopRecognition();
            releaseScreenWakeLock();
            speakRef.current('Dạ, em đã tắt trợ lý.', 'off');
            break;
          }

          stopRecognition();
          const localResult = onLocalTranscriptRef.current?.(cleanCommand, true);
          if (localResult?.handled) {
            const response = localResult.message || 'Đã xử lý lệnh.';
            setError(current => current.startsWith('Mất kết nối') ? '' : current);
            speakRef.current(response, 'listening_command');
            break;
          }
          setError(current => current.startsWith('Mất kết nối') ? '' : current);
          runCommandRef.current(cleanCommand);
          break;
        }
      }
    };

    recognition.onerror = event => {
      if (event.error === 'network') {
        networkRetryIndexRef.current += 1;
        const delay = Math.min(1000 * (2 ** (networkRetryIndexRef.current - 1)), 4000);
        setError(`Mất kết nối nhận diện giọng nói. Trợ lý sẽ thử lại sau ${delay / 1000} giây.`);
      } else if (event.error === 'not-allowed') {
        setError('Trình duyệt đã chặn quyền micro. Hãy cho phép micro trong cài đặt trang rồi bật trợ lý lại.');
        activeRef.current = false;
        microphoneReadyRef.current = false;
        clearRestartTimer();
        releaseScreenWakeLock();
        cancelSpeech();
        updateMode('off');
      } else if (event.error === 'service-not-allowed') {
        setError('Dịch vụ nhận diện tiếng nói bị trình duyệt chặn. Hãy thử cập nhật trình duyệt hoặc kiểm tra mạng.');
        activeRef.current = false;
        microphoneReadyRef.current = false;
        clearRestartTimer();
        releaseScreenWakeLock();
        cancelSpeech();
        updateMode('off');
      } else if (event.error !== 'no-speech' && event.error !== 'aborted') {
        setError(`Không thể nhận diện giọng nói (${event.error}).`);
      }
    };

    recognition.onend = () => {
      if (recognitionRef.current === recognition) recognitionRef.current = null;
      if (!activeRef.current || modeRef.current === 'speaking' || processingRef.current) return;
      const delay = networkRetryIndexRef.current > 0
        ? Math.min(1000 * (2 ** (networkRetryIndexRef.current - 1)), 4000)
        : 250;
      scheduleRecognitionRestart(delay);
    };

    recognitionRef.current = recognition;
    try {
      recognition.start();
    } catch (startError) {
      recognitionRef.current = null;
      if (startError instanceof Error && startError.name === 'InvalidStateError') {
        setError('Đang khởi tạo lại nhận diện giọng nói.');
        scheduleRecognitionRestart();
      } else {
        setError(startError instanceof Error && startError.name === 'NotAllowedError'
          ? 'Trình duyệt đã chặn quyền micro. Hãy cho phép micro trong cài đặt trang rồi bật trợ lý lại.'
          : startError instanceof Error
            ? `Không thể khởi động nhận diện giọng nói: ${startError.message}`
            : 'Không thể khởi động nhận diện giọng nói.');
        activeRef.current = false;
        microphoneReadyRef.current = false;
        clearRestartTimer();
        releaseScreenWakeLock();
        updateMode('off');
      }
    }
  }, [cancelSpeech, clearRestartTimer, releaseScreenWakeLock, scheduleRecognitionRestart, stopRecognition, updateMode]);

  useEffect(() => {
    startRecognitionRef.current = startRecognition;
  }, [startRecognition]);

  const requestMicrophonePermission = useCallback(async (requestId: number) => {
    const getUserMedia = navigator.mediaDevices?.getUserMedia?.bind(navigator.mediaDevices);
    if (!getUserMedia) {
      microphoneReadyRef.current = true;
      if (activeRef.current && requestId === permissionRequestIdRef.current &&
        modeRef.current !== 'speaking') {
        updateMode('waiting_name');
        startRecognitionRef.current();
      }
      return;
    }

    try {
      const stream = await getUserMedia({ audio: true });
      stream.getTracks().forEach(track => track.stop());
      if (!activeRef.current || requestId !== permissionRequestIdRef.current) return;
      microphoneReadyRef.current = true;
      if (modeRef.current !== 'speaking') {
        updateMode('waiting_name');
        startRecognitionRef.current();
      }
    } catch (permissionError) {
      if (!activeRef.current || requestId !== permissionRequestIdRef.current) return;
      const errorName = permissionError instanceof Error
        ? permissionError.name
        : typeof permissionError === 'object' && permissionError !== null && 'name' in permissionError
          ? String(permissionError.name)
          : '';
      const message = errorName === 'SecurityError'
        ? 'Micro cần kết nối HTTPS an toàn. Hãy mở ERP bằng địa chỉ HTTPS rồi cấp quyền micro.'
        : errorName === 'NotAllowedError'
        ? 'Chưa được cấp quyền micro. Hãy cho phép micro trong cài đặt trình duyệt/trang web rồi bật trợ lý lại.'
        : errorName === 'NotFoundError'
          ? 'Không tìm thấy micro trên thiết bị. Hãy kiểm tra micro rồi thử lại.'
          : errorName === 'NotReadableError'
            ? 'Micro đang được ứng dụng khác sử dụng. Hãy đóng ứng dụng đó rồi thử lại.'
            : 'Không thể truy cập micro. Hãy kiểm tra quyền micro và thử bật trợ lý lại.';
      activeRef.current = false;
      microphoneReadyRef.current = false;
      clearRestartTimer();
      stopRecognition();
      releaseScreenWakeLock();
      speechRequestIdRef.current += 1;
      cancelSpeech();
      setError(message);
      updateMode('off');
    }
  }, [cancelSpeech, clearRestartTimer, releaseScreenWakeLock, stopRecognition, updateMode]);

  useEffect(() => {
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible' && activeRef.current) {
        void requestScreenWakeLock();
        if (microphoneReadyRef.current && modeRef.current !== 'speaking') {
          stopRecognition();
          recognitionRef.current = null;
          scheduleRecognitionRestart(150);
        }
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange);
  }, [requestScreenWakeLock, scheduleRecognitionRestart, stopRecognition]);

  const playWakeTone = useCallback(() => {
    const AudioContextConstructor = window.AudioContext ||
      (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioContextConstructor) return;
    try {
      const context = audioContextRef.current || new AudioContextConstructor();
      audioContextRef.current = context;
      if (context.state === 'suspended') void context.resume().catch(() => undefined);
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.frequency.value = 880;
      gain.gain.value = 0.05;
      oscillator.connect(gain);
      gain.connect(context.destination);
      oscillator.start();
      oscillator.stop(context.currentTime + 0.12);
      oscillator.onended = () => {
        oscillator.disconnect();
        gain.disconnect();
      };
    } catch {
      // Speech output remains available even if an AudioContext beep is blocked.
    }
  }, []);

  const finishSpeech = useCallback((nextMode: TroLyVoiceMode, requestId: number) => {
    if (requestId !== speechRequestIdRef.current ||
      finishedSpeechRequestRef.current === requestId) return;
    finishedSpeechRequestRef.current = requestId;
    if (speechTimerRef.current !== null) {
      window.clearTimeout(speechTimerRef.current);
      speechTimerRef.current = null;
    }
    if (!activeRef.current && nextMode !== 'off') return;
    updateMode(activeRef.current && !microphoneReadyRef.current ? 'requesting_permission' : nextMode);
    if (activeRef.current && microphoneReadyRef.current && nextMode !== 'off') {
      scheduleRecognitionRestart();
    }
  }, [scheduleRecognitionRestart, updateMode]);

  const speak = useCallback((text: string, nextMode: TroLyVoiceMode = 'listening_command') => {
    stopRecognition();
    recognitionRef.current = null;
    const requestId = ++speechRequestIdRef.current;
    if (speechTimerRef.current !== null) window.clearTimeout(speechTimerRef.current);
    speechTimerRef.current = null;
    updateMode('speaking');
    setResult(text);

    try {
      const synthesis = window.speechSynthesis;
      if (!synthesis) {
        setError('Trình duyệt chưa hỗ trợ đọc phản hồi bằng giọng nói.');
        finishSpeech(nextMode, requestId);
        return;
      }
      synthesis.cancel();
      const spokenText = normalizeSpeechText(text);
      const utterance = new SpeechSynthesisUtterance(spokenText);
      utterance.lang = 'vi-VN';
      const vietnameseVoice = getPreferredVietnameseVoice(synthesis.getVoices());
      if (vietnameseVoice) utterance.voice = vietnameseVoice;
      utterance.onend = () => finishSpeech(nextMode, requestId);
      utterance.onerror = () => finishSpeech(nextMode, requestId);
      speechTimerRef.current = window.setTimeout(
        () => finishSpeech(nextMode, requestId),
        Math.max(12000, Math.min(90000, spokenText.length * 150))
      );
      synthesis.speak(utterance);
    } catch (speechError) {
      const message = speechError instanceof Error ? speechError.message : 'Trình duyệt từ chối phát âm thanh.';
      setError(`Không phát được phản hồi giọng nói: ${message}`);
      finishSpeech(nextMode, requestId);
    }
  }, [finishSpeech, stopRecognition, updateMode]);

  const wakeAndListen = useCallback((remainder?: string) => {
    playWakeTone();
    const command = remainder?.trim();
    if (command) {
      updateMode('listening_command');
      const localResult = onLocalTranscriptRef.current?.(command, true);
      if (localResult?.handled) {
        speakRef.current(localResult.message || 'Đã xử lý lệnh.', 'listening_command');
        return;
      }
      runCommandRef.current(command);
      return;
    }
    speak(WAKE_ACKNOWLEDGEMENT, 'listening_command');
  }, [playWakeTone, speak, updateMode]);

  const runCommand = useCallback((commandText: string) => {
    if (processingRef.current) return;
    processingRef.current = true;
    void Promise.resolve(onCommandRef.current(commandText))
      .then(response => {
        if (response.startsWith('Chưa nhận ra')) {
          const feedback = getUnrecognizedMessageRef.current?.() ||
            'Nghe chưa rõ — giữ nguyên ô hiện tại, chờ lệnh tiếp theo.';
          setResult(feedback);
          speakRef.current(feedback, 'listening_command');
          return;
        }
        setResult(response);
        speakRef.current(response, 'listening_command');
      })
      .catch(commandError => {
        const message = commandError instanceof Error ? commandError.message : 'Lỗi không xác định.';
        setError(`Không thể thực hiện lệnh: ${message}`);
        setResult(`Không thể thực hiện lệnh: ${message}`);
        speakRef.current('Em gặp lỗi khi thực hiện thao tác. Anh vui lòng thử lại.', 'listening_command');
      })
      .finally(() => {
        processingRef.current = false;
      });
  }, []);

  useEffect(() => {
    speakRef.current = speak;
    wakeAndListenRef.current = wakeAndListen;
    runCommandRef.current = runCommand;
  }, [runCommand, speak, wakeAndListen]);

  const toggle = useCallback(() => {
    if (activeRef.current) {
      activeRef.current = false;
      microphoneReadyRef.current = false;
      permissionRequestIdRef.current += 1;
      stopRecognition();
      recognitionRef.current = null;
      clearRestartTimer();
      releaseScreenWakeLock();
      speechRequestIdRef.current += 1;
      setError('');
      cancelSpeech();
      updateMode('off');
      return;
    }
    if (!getSpeechRecognitionConstructor()) {
      setError('Trình duyệt này chưa hỗ trợ nhận diện giọng nói. Hãy cập nhật Safari hoặc Chrome trên thiết bị.');
      return;
    }
    setError('');
    setHeard('');
    setResult('');
    activeRef.current = true;
    microphoneReadyRef.current = false;
    lastFinalTranscriptRef.current = null;
    const requestId = ++permissionRequestIdRef.current;
    updateMode('requesting_permission');
    void requestScreenWakeLock();
    speakRef.current(START_ACKNOWLEDGEMENT, 'waiting_name');
    void requestMicrophonePermission(requestId);
  }, [
    clearRestartTimer,
    releaseScreenWakeLock,
    cancelSpeech,
    requestMicrophonePermission,
    requestScreenWakeLock,
    stopRecognition,
    updateMode
  ]);

  useEffect(() => () => {
    activeRef.current = false;
    microphoneReadyRef.current = false;
    permissionRequestIdRef.current += 1;
    stopRecognition();
    recognitionRef.current = null;
    clearRestartTimer();
    releaseScreenWakeLock();
    speechRequestIdRef.current += 1;
    if (speechTimerRef.current !== null) window.clearTimeout(speechTimerRef.current);
    try {
      window.speechSynthesis?.cancel();
    } catch (speechError) {
      console.error('Không thể dừng âm thanh khi đóng trợ lý giọng nói:', speechError);
    }
    void audioContextRef.current?.close();
  }, [clearRestartTimer, releaseScreenWakeLock, stopRecognition]);

  return {
    mode,
    heard,
    result,
    error,
    wakeWord,
    setWakeWord,
    toggle,
    speak
  };
}
