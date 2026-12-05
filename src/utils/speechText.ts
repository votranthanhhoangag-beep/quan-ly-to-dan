export const normalizeSpeechText = (text: string) => text
  .replace(/(^|[^\p{L}\p{N}])HĐ(?![\p{L}\p{N}])/giu, '$1hợp đồng')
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
