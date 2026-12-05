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
