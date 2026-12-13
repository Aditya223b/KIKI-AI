export function keywordGoal(s) {
  if (/interview|job|naukri|साक्षात्कार|इंटरव्यू|नौकरी|வேலை|நேர்காணல்|ఉద్యోగం|ఉద్యోగ|ఇంటర్వ్యూ/i.test(s)) return 'job';
  if (/ielts|college|exam|studies|पढ़ाई|परीक्षा|कॉलेज|படிப்பு|தேர்வு|கல்லூரி|చదువు|పరీక్ష|కాలేజీ/i.test(s)) return 'study';
  if (/abroad|visa|canada|\buk\b|gulf|विदेश|वी[जज़]+ा|कनाडा|வெளிநாடு|విదేశ/i.test(s)) return 'abroad';
  return 'personal';
}
function today(){return new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());}
export function deadline(text,base=today()) {
  let s=text.toLowerCase().replace(/[०-९]/g,c=>String('०१२३४५६७८९'.indexOf(c)));
  // Preserve an approximate range in the learner profile without inventing a day.
  if (/\b(?:weeks?|months?|days?)\s+or\s+(?:next|in|a|an|one|two|three|\d+)/.test(s)) return null;
  s=s.replace(/\b(?:in|within) a (week|month)\b/g,'1 $1');
  const named=s.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?(january|february|march|april|may|june|july|august|september|october|november|december)\b(?:\s+(\d{4}))?/);
  if(named){
    const month='january february march april may june july august september october november december'.split(' ').indexOf(named[2])+1;
    const suffix='-'+String(month).padStart(2,'0')+'-'+named[1].padStart(2,'0');
    let year=Number(named[3] || base.slice(0,4));
    if(!named[3] && String(year)+suffix<base) year++;
    s=String(year)+suffix;
  }
  const numberWords={one:1,two:2,three:3,five:5,seven:7,ten:10,fifteen:15,twenty:20,thirty:30,'एक':1,'दो':2,'तीन':3,'सात':7,'दस':10,'पंद्रह':15,'तीस':30};
  for(const [word,n] of Object.entries(numberWords)) s=s.replace(new RegExp('(?:^|\\s)'+word+'(?=\\s)','gu'),' '+n);
  const period=s.match(/(\d+)\s*(weeks?|months?|हफ्ते|हफ़्ते|सप्ताह|महीन[ेा]|வாரம்|வாரங்கள்|மாதம்|மாதங்கள்|వారం|వారాలు|నెల|నెలలు)/u);
  if(period) s=s.replace(period[0],Number(period[1])*(/month|महीन|மாத|నెల/.test(period[2])?30:7)+' days');
  let days=/tomorrow|कल|\bkal\b|நாளை|రేపు/.test(s)?1:/next week|अगले हफ्ते|अगले हफ़्ते|अगले सप्ताह/.test(s)?7:Number(s.match(/(\d{1,3})\s*(?:days?|दिन|நாட்கள்|நாள்|రోజులు|రోజు)/u)?.[1]);
  const iso=s.match(/\b\d{4}-\d{2}-\d{2}\b/)?.[0];
  if(iso){const d=Date.parse(iso);if(!Number.isFinite(d)||new Date(d).toISOString().slice(0,10)!==iso)return null;days=(d-Date.parse(base))/86400000;}
  if (!Number.isInteger(days)||days<0||days>730) return null;
  return {deadline_date:new Date(Date.parse(base)+days*86400000).toISOString().slice(0,10),plan_length_days:Math.max(1,days)};
}
