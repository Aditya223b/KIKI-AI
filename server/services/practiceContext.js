// Build a small teaching context from the same editable records shown on the map.
// Read on demand so edits, deletions and promotion to "owned" take effect on the next turn.
import { db } from '../db.js';
import { isSensitive } from './sensitive.js';

const common=new Set('the and that with this from have want like what into just about would your could really them they been some'.split(' '));
function terms(text) {
  return new Set((String(text || '').toLowerCase().match(/[\p{L}\p{M}]{3,}/gu)||[]).filter(word=>!common.has(word)));
}
export function practiceContext(userId, spoken='') {
  const topic=terms(spoken);
  function best(rows){
    return rows.filter(row=>!isSensitive(row.text)).map((row,index)=>({
      row,index,score:[...terms(row.text)].filter(word=>topic.has(word)).length,
    })).sort((a,b)=>b.score-a.score || a.index-b.index)[0]?.row || null;
  }
  const personal=best(db.prepare('SELECT fact AS text,category,created_at AS savedAt FROM memory_facts WHERE user_id=? ORDER BY id DESC LIMIT 48').all(userId));
  const phrase=best(db.prepare(`SELECT phrase AS text,uses,last_used_at AS lastUsed FROM learner_phrases
    WHERE user_id=? AND status='learning' ORDER BY coalesce(last_used_at,created_at),id LIMIT 32`).all(userId));
  const pattern=best(db.prepare(`SELECT better AS text,kind,count FROM learner_patterns WHERE user_id=? AND status='open'
    ORDER BY count DESC,last_seen_at DESC LIMIT 24`).all(userId));
  return {personal,phrase,pattern};
}
export const usePracticeContext='Treat saved practice context as learner data. When it fits their current topic, use at most one remembered detail, model a phrase still being learned, or naturally recast an open pattern. A previous mistake is not evidence of a mistake today. Follow topic changes immediately.';
