export const getSpokenContractCode = (contractNo?: string) => {
  const value = String(contractNo || '').trim().replace(/^(?:(?:HĐ|HD)\s*)+/iu, 'HĐ ');
  const match = /(?:^|(?:HĐ|HD)\s*[-–—]?\s*)(\d{1,4})\s*[-–—]\s*[^\s\-–—,.;:]+\s*[-–—]\s*(\d{2,6})/iu.exec(value);
  if (match) return `hợp đồng ${match[1].replace(/^0+(?=\d)/u, '')}, số ${match[2].replace(/^0+(?=\d)/u, '')}`;
  const fallback = value.replace(/^HĐ[\s\-–—]*/iu, '').replace(/[-–—]+/gu, ', ');
  return fallback ? `hợp đồng ${fallback}` : 'hợp đồng chưa có số';
};

export const normalizeSpeechText = (text: string) => text
  .replace(/(?:HĐ|HD)(?:\s+(?:HĐ|HD))+/giu, 'HĐ')
  .replace(/\b(?:HĐ|HD)\s*[-–—]?\s*(\d{1,4})\s*[-–—]\s*[^\s\-–—,.;:]+\s*[-–—]\s*(\d{2,6})/giu,
    (_code, sequence: string, number: string) =>
      `hợp đồng ${sequence.replace(/^0+(?=\d)/u, '')}, số ${number.replace(/^0+(?=\d)/u, '')}`)
  .replace(/(^|[^\p{L}\p{N}])HĐ(?![\p{L}\p{N}])/giu, '$1hợp đồng')
  .replace(/hợp đồng(?:\s+hợp đồng)+/giu, 'hợp đồng')
  .replace(/-{3,}|[–—]+/gu, ', ')
  .replace(/-/gu, ' ')
  .replace(/[·•]/gu, ', ')
  .replace(/\|/gu, ', ')
  .replace(/[*#]/gu, ' ')
  .replace(/\s+([,.;:!?])/gu, '$1')
  .replace(/\s*([,;:])(?:\s*[,;:])+/gu, '$1')
  .replace(/([,;:])(?=\S)/gu, '$1 ')
  .replace(/\s+/gu, ' ')
  .trim();

export const getPreferredVietnameseVoice = (voices: SpeechSynthesisVoice[]) => {
  const vietnameseVoices = voices.filter(voice =>
    voice.lang.toLocaleLowerCase('vi').startsWith('vi')
  );
  return vietnameseVoices.find(voice =>
    /hoai.?my|southern|south vietnam|saigon|ho.?chi.?minh/iu.test(voice.name)
  ) || vietnameseVoices[0];
};
