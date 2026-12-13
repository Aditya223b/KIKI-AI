// The memory blocklist: one list for every place that keeps something a learner said, so a
// call, a WhatsApp chat or the web never files health, religion, caste, money, sexuality,
// politics or crime. Used by db.js memory.add, the memory map and the context index.
const SENSITIVE = new RegExp(
  '\\b(?:' +
    [
      // health
      'health', 'ill(?:ness)?', 'sick(?:ness)?', 'diseases?', 'diabet\\w*', 'cancer', 'tumou?r', 'asthma', 'covid', 'hiv', 'aids',
      'depress\\w*', 'anxiety', 'mental health', 'therapy', 'therapist', 'psychiatr\\w*', 'medicines?', 'medication', 'surgery',
      'pregnan\\w*', 'miscarriage', 'disabilit\\w*', 'disabled', 'blood pressure', 'sugar patient', 'injur\\w*', 'bimar\\w*',
      // religion and caste
      'religio\\w*', 'hindu\\w*', 'muslim\\w*', 'islam\\w*', 'christian\\w*', 'sikh\\w*', 'jain', 'buddhis\\w*', 'temples?', 'mosques?',
      'masjid', 'mandir', 'church(?:es)?', 'gurudwara', 'gurdwara', 'god', 'allah', 'pray\\w*', 'namaz', 'puja', 'pooja', 'caste', 'castes',
      'dalit', 'brahmin\\w*', 'obc', 'sc/st', 'jaati', 'jati',
      // money and income
      'salary', 'salaries', 'income', 'earns?', 'earning\\w*', 'lakhs?', 'crores?', 'rupees', 'rs', 'inr', 'loans?', 'debts?', 'emi',
      'ctc', 'lpa', 'paid \\d+', 'bank balance', 'savings', 'paisa', 'paise',
      // sexuality and relationships of that kind
      'sex\\w*', 'gay', 'lesbian', 'bisexual', 'transgender', 'queer', 'lgbt\\w*',
      // politics
      'politic\\w*', 'elections?', 'vot(?:e|es|ed|ing)', 'bjp', 'congress party', 'modi', 'rahul gandhi',
      // crime and abuse
      'crimes?', 'criminal', 'arrest\\w*', 'jail', 'prison', 'police case', 'theft', 'stole', 'stolen', 'murder\\w*', 'drugs?',
      'abus\\w*', 'violence', 'violent', 'harass\\w*', 'assault\\w*', 'rape\\w*', 'molest\\w*', 'dowry', 'beat(?:s|en)? me', 'hits? me',
    ].join('|') +
    ')\\b|₹',
  'i',
);
export const isSensitive = (text) => SENSITIVE.test(String(text || ''));
