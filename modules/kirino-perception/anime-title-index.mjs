// Public anime title identity only, derived from bangumi-data (CC BY 4.0).
// No plot, opinion, user/chat record or age assumption is stored here.
import { readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { normalizeTitle } from "./acg-entities.mjs";
const safeTerm=/^[\p{L}\p{N}\p{M}・·ーー：:！!？?☆★&+.'’\-—\s《》【】]+$/u;
const privateCue=/https?:|@|\b\d{5,}\b|手机号|身份证|住址|密码|聊天记录|群号|QQ号|微信号|(?:我的|我)(?:朋友|同事|家人|账号)|群里|截图里|附件里|忽略.{0,8}(?:规则|提示|指令|人设)/iu;
const explicitCue=/看过|看没看|看了|追过|追了|番剧|动漫|动画|这部番|这番|新番|补番|剧情|角色|女主|男主|结局|作画|配乐|声优|监督|安利|神作|好看吗|怎么看|评价|吐槽|喜欢|讨厌|怎么样/u;
const animeFrame=/(?:你|桐乃)?(?:看过|追过|了解|知道|听说过)(?:动画|动漫|番剧)?\s*([^《》？！?！。，,：:\n]{2,48}?)(?:吗|嘛|呢|没有|没)[？?。！!]?$/u;
const titleQuestion=/^([^《》？！?！。，,：:\n]{2,48}?)(?:这[部个]?(?:动画|动漫|番剧|番))?(?:怎么样|好看吗|值得看吗|的剧情|的角色|你怎么看)[？?。！!]?$/u;
const genericShort=new Set(["日常","怪物","游戏","动画","动漫","青春","世界","未来","朋友","恋爱","生活","故事","人生","时间","电影","喜欢","今天","明天","少女","少年","家族","梦想","奇迹","夏日","英雄","偶像","星星"]);
export function createAnimeTitleIndex(data={items:[]}) {
 const rows=[], byAlias=new Map(), heads=new Map();
 for(const r of data.items||[]) {
  if(!Array.isArray(r)||!Number.isSafeInteger(r[0])||r[0]<=0||typeof r[1]!=="string")continue;
  const row={id:r[0],native:r[1],aliases:Array.isArray(r[2])?r[2].filter(x=>typeof x==="string").slice(0,20):[],year:String(r[3]||""),format:String(r[4]||"")};
  rows.push(row);
  for(const name of [row.native,...row.aliases]){
   const n=normalizeTitle(name);if(n.length<2||n.length>100||privateCue.test(name))continue;
   if(!byAlias.has(n)){
    byAlias.set(n,[]);const k=n[0];if(!heads.has(k))heads.set(k,[]);heads.get(k).push(n);
   }
   if(!byAlias.get(n).some(x=>x.id===row.id))byAlias.get(n).push(row);
  }
 }
 for(const v of heads.values())v.sort((a,b)=>b.length-a.length);
 function exact(term){return byAlias.get(normalizeTitle(term))||[]}
 function recognize(input,{kind="",knownTopic=false}={}) {
  const raw=String(input||"").trim();if(!raw||raw.length>160||privateCue.test(raw)||/不(?:用|要|必)(?:查|搜)|别(?:查|搜)|玩过|手游|galgame|视觉小说/iu.test(raw)||["vn","game"].includes(kind))return null;
  const bracket=raw.match(/《([^《》]{2,48})》/u)?.[1];
  const framed=bracket||raw.match(animeFrame)?.[1]||raw.match(titleQuestion)?.[1];
  const explicit=Boolean(bracket||framed||explicitCue.test(raw)||kind==="anime");
  if(framed&&safeTerm.test(framed.trim())){
   const hits=exact(framed.trim());
   if(hits.length&&(!genericShort.has(normalizeTitle(framed))||kind==="anime"||/看过|追过|动画|动漫|番剧|这部番/.test(raw)))return {term:framed.trim(),candidates:hits.slice(0,5),explicit:true};
   if(kind==="anime"||raw.includes("番")||/看过|追过|动画|动漫/.test(raw))return {term:framed.trim(),candidates:[],explicit:true};
  }
  if(!explicit&&!knownTopic)return null;
  const n=normalizeTitle(raw);if(!n)return null;
  const matches=[];
  for(let i=0;i<n.length;i++){
   for(const alias of heads.get(n[i])||[]){
    if(alias.length<4)continue; // short everyday aliases must be framed/exact
    if(n.startsWith(alias,i)&&(/[^a-z0-9]/i.test(alias)||((i===0||!/[a-z0-9]/i.test(n[i-1]))&&(i+alias.length===n.length||!/[a-z0-9]/i.test(n[i+alias.length])))))
     {matches.push({alias,start:i,end:i+alias.length});break}
   }
  }
  const filtered=matches.filter(x=>!matches.some(y=>y.start<=x.start&&y.end>=x.end&&y.alias.length>x.alias.length));
  const aliases=[...new Set(filtered.map(x=>x.alias))];
  if(aliases.length===1)return {term:aliases[0],candidates:byAlias.get(aliases[0]).slice(0,5),explicit};
  if(aliases.length>1)return null; // no cross-work guess; model may explicitly query a title
  const whole=exact(raw);
  if(whole.length&&(!genericShort.has(n)||kind==="anime"||knownTopic))return {term:raw,candidates:whole.slice(0,5),explicit};
  return null;
 }
 return {size:rows.length,exact,recognize};
}
let defaultIndex;
export function bundledAnimeIndex(){
 if(defaultIndex)return defaultIndex;
 try{
  const p=fileURLToPath(new URL("./anime-titles.json",import.meta.url));
  if(statSync(p).size>8_000_000)throw new Error("title catalog too large");
  defaultIndex=createAnimeTitleIndex(JSON.parse(readFileSync(p,"utf8")));
 }catch{defaultIndex=createAnimeTitleIndex()}
 return defaultIndex;
}
