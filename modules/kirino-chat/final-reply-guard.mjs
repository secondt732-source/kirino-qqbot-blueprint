// Protect the outbound stream even when a provider puts its draft in content.
const meta=/(?:\bHmm,\s*(?:face names|(?:let me|I should|I need).{0,80}(?:QQ|sticker|face|final answer|plain text))|\b(?:I should|I need to|I must|Let me)\s+(?:avoid|use|answer|respond|rewrite|check|think|not|keep)\b.{0,80}(?:QQ|sticker|face|user(?!\s+(?:manual|guide|interface|account|settings|profile|name|experience)\b)|response|reply|prompt|final answer|plain text)\b|\b(?:Avoid\.\s*Just use|Simpler:\s*plain text|QQ system faces like|isn't a QQ system face name)\b)/iu;
const finalMarker=/(?:^|\n)\s*(?:final answer|final response|最终回复|最终答案)\s*[:：]\s*/giu;
export function cleanFinalReply(input) {
 if(typeof input!=='string'||!input)return input;
 // Preserve explicitly formatted code and guard the surrounding prose separately.
 if(/```[\s\S]*?```/.test(input))return input.split(/(```[\s\S]*?```)/g).map((x,i)=>i%2?x:cleanFinalReply(x)).join('');
 let s=input.replace(/<(think|analysis|reasoning)(?:\s[^>]*)?>[\s\S]*?<\/\1\s*>/giu,'').replace(/<(?:think|analysis|reasoning)(?:\s[^>]*)?>[\s\S]*$/iu,'');
 const final=[...s.matchAll(finalMarker)];if(final.length&&meta.test(s.slice(0,final.at(-1).index)))s=s.slice(final.at(-1).index+final.at(-1)[0].length);
 const hit=meta.exec(s);if(hit){
   const before=s.slice(0,hit.index).trim(), after=s.slice(hit.index);
   // Only recover an explicitly delimited or demonstrably Chinese final segment.
   const boundary=/(?:Simpler:\s*plain text|Just use(?:\s+plain)?\s+text|Final(?: answer| response)?\s*:)[.!：:\s]*\s*(?=[\p{Script=Han}])/giu;
   const matches=[...after.matchAll(boundary)];
   if(matches.length){const b=matches.at(-1),tail=after.slice(b.index+b[0].length).trim();s=meta.test(tail)?before:tail;}
   else s=before;
 }
 return s===input?input:s.trim();
}
export function guardReplyItems(items){
 if(!Array.isArray(items))return items;
 const changed=items.map(it=>it?.kind==='text'&&typeof it.value==='string'?{...it,value:cleanFinalReply(it.value)}:it);
 return changed.filter(it=>it?.kind!=='text'||String(it.value||'').trim());
}
