// Tamil and Telugu lines Kiki speaks in mentor calls, keyed by the English text.
// A missing line falls back to Hindi + English. Please have a native speaker review.
const T = {
  // Mission prompts
  'What do you do at work?': ['உங்கள் வேலையில் நீங்கள் என்ன செய்கிறீர்கள்?', 'మీ పనిలో మీరు ఏం చేస్తారు?'],
  'Imagine your interviewer is here. What responsibility would you tell them about?': ['நேர்காணல் தொடங்கிவிட்டது என்று நினைத்துக்கொள்ளுங்கள். உங்கள் எந்தப் பொறுப்பைப் பற்றிச் சொல்வீர்கள்?', 'ఇంటర్వ్యూ మొదలైందని అనుకోండి. మీ ఏ బాధ్యత గురించి చెబుతారు?'],
  'What subject do you enjoy studying?': ['எந்தப் பாடம் படிக்க உங்களுக்குப் பிடிக்கும்?', 'మీకు ఏ సబ్జెక్ట్ చదవడం ఇష్టం?'],
  'Describe something you learned recently.': ['சமீபத்தில் நீங்கள் கற்றுக்கொண்ட ஒன்றைச் சொல்லுங்கள்.', 'ఇటీవల మీరు నేర్చుకున్న ఒక విషయం చెప్పండి.'],
  'What would you ask a landlord about a room?': ['அறை எடுப்பதற்கு முன் வீட்டு உரிமையாளரிடம் என்ன கேட்பீர்கள்?', 'గది తీసుకునే ముందు ఇంటి యజమానిని ఏం అడుగుతారు?'],
  'What help would you ask for at the airport?': ['விமான நிலையத்தில் உங்களுக்கு என்ன உதவி தேவைப்படும்?', 'విమానాశ్రయంలో మీకు ఏ సహాయం కావాలి?'],
  'Tell me one thing you did today.': ['இன்று நீங்கள் செய்த ஒரு விஷயத்தைச் சொல்லுங்கள்.', 'ఈ రోజు మీరు చేసిన ఒక పని చెప్పండి.'],
  'What would you tell a new friend about your day?': ['ஒரு புதிய நண்பரிடம் உங்கள் நாளைப் பற்றி என்ன சொல்வீர்கள்?', 'కొత్త స్నేహితుడికి మీ రోజు గురించి ఏం చెబుతారు?'],
  // Exercise lines
  'Our time is up. Thanks for practising with me!': ['இன்றைய நேரம் முடிந்தது. மீண்டும் பேசுவோம்!', 'ఈ రోజు సమయం అయిపోయింది. మళ్లీ మాట్లాడుకుందాం!'],
  'I missed that. Could you say it again?': ['சரியாகக் கேட்கவில்லை. மீண்டும் சொல்வீர்களா?', 'సరిగ్గా వినిపించలేదు. మళ్లీ చెబుతారా?'],
  'Yes, I can hear you.': ['ஆமாம், உங்கள் குரல் கேட்கிறது.', 'అవును, మీ గొంతు వినిపిస్తోంది.'],
  'I’m Kiki, your AI practice companion.': ['நான் கிகி, உங்கள் AI பயிற்சித் துணை.', 'నేను కికీ, మీ AI ప్రాక్టీస్ తోడు.'],
  'Let’s try a practice example.': ['ஒரு உதாரணம் பார்ப்போம்.', 'ఒక ఉదాహరణ చూద్దాం.'],
  'Here’s how you can say that.': ['இதை இப்படிச் சொல்லலாம்.', 'దీన్ని ఇలా చెప్పవచ్చు.'],
  'Your turn.': ['இப்போது நீங்கள் சொல்லுங்கள்.', 'ఇప్పుడు మీరు చెప్పండి.'],
  'Let’s try that line again.': ['மீண்டும் ஒருமுறை முயற்சிப்போம்.', 'మళ్లీ ఒకసారి ప్రయత్నిద్దాం.'],
  'You changed the sentence yourself. What else would you like to practise saying?': ['நீங்களே வாக்கியத்தை மாற்றினீர்கள்! வேறு என்ன சொல்லப் பழக விரும்புகிறீர்கள்?', 'మీరే వాక్యాన్ని మార్చారు! ఇంకా ఏం చెప్పడం నేర్చుకోవాలనుకుంటున్నారు?'],
  'Try this practice line.': ['இந்த வாக்கியத்தைச் சொல்லிப் பாருங்கள்.', 'ఈ వాక్యం చెప్పి చూడండి.'],
};
const index = { Tamil: 0, Telugu: 1 };

// The Tamil or Telugu line, or null. `dynamic` supplies [ta, te] for lines with values in them.
export function localLine(language, en, dynamic) {
  const i = index[language];
  if (i === undefined) return null;
  return (dynamic || T[en])?.[i] ?? null;
}

export const callLines = {
  start: (time) => [`நமக்கு ${time[0]} உள்ளது. உங்கள் மொழியிலேயே சொல்லுங்கள்.`, `మనకు ${time[1]} ఉంది. మీ భాషలోనే చెప్పండి.`],
  time: (seconds) => {
    const m = Math.floor(seconds / 60), s = seconds % 60;
    return s === 0 ? [m + ' நிமிடங்கள்', m + ' నిమిషాలు'] : [m + ' நிமிடம் ' + s + ' விநாடி', m + ' నిమిషాలు ' + s + ' సెకన్లు'];
  },
  didYouMean: (heard) => [`நீங்கள் “${heard}” என்று சொன்னீர்களா? மீண்டும் ஒருமுறை சொல்லுங்கள்.`, `మీరు “${heard}” అన్నారా? మళ్లీ ఒకసారి చెప్పండి.`],
  swap: (slot, swap) => [`அருமை! இப்போது “${slot}” க்குப் பதிலாக “${swap}” வைத்துச் சொல்லுங்கள்.`, `అద్భుతం! ఇప్పుడు “${slot}” బదులు “${swap}” పెట్టి చెప్పండి.`],
};
