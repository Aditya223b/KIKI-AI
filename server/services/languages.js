// Supported languages and the three prototype language pairs.
export const LANGS = {
  Hindi: { code: 'hi-IN' },
  English: { code: 'en-IN' },
  Telugu: { code: 'te-IN' },
  Tamil: { code: 'ta-IN' },
  Kannada: { code: 'kn-IN' },
};

export const PAIRS = {
  'hi-en': { mother: 'Hindi', target: 'English', label: 'Hindi → English' },
  'ta-hi': { mother: 'Tamil', target: 'Hindi', label: 'Tamil → Hindi' },
  'hi-kn': { mother: 'Hindi', target: 'Kannada', label: 'Hindi → Kannada' },
  'en-hi': { mother: 'English', target: 'Hindi', label: 'English → Hindi' },
};

export function pairKey(mother, target) {
  return Object.keys(PAIRS).find((k) => PAIRS[k].mother === mother && PAIRS[k].target === target) || null;
}

export function langCode(name) {
  return LANGS[name]?.code || null;
}
