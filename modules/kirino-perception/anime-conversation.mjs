// Conversation-local focus; public facts are separate from the user's utterances.
const norm = s => String(s||'').normalize('NFKC').toLowerCase().replace(/[\p{P}\p{Z}\s]/gu,'');
const digits = '零一二三四五六七八九';
export function episodeNumber(q) {
 const raw=String(q||'').match(/第\s*([0-9]{1,3}|[零一二三四五六七八九十百两]{1,4})\s*(?:集|话|話)(?!剧)/u)?.[1];
 if(!raw)return null;
 let n=Number(raw);
 if(!Number.isFinite(n)){const s=raw.replace(/两/g,'二');let total=0,cur=0;for(const c of s){if(c==='百'||c==='十'){total+=(cur||1)*(c==='百'?100:10);cur=0;}else cur=digits.indexOf(c);}n=total+cur;}
 return Number.isInteger(n)&&n>=1&&n<=300?n:null;
}
const selfFacts=[
 {name:'黑猫',aliases:['五更琉璃','黒猫','Kuroneko','Ruri Gokou','琉璃'],detail:'在宅友线下聚会认识桐乃，参与同人社团并经营个人博客，常穿哥特洛丽塔服装，直言且有中二风格。',url:'https://www.oreimo-anime.com/1st/chara/kuroneko.html'},
 {name:'新垣绫濑',aliases:['绫濑','綾瀬','新垣あやせ','あやせ','Ayase Aragaki','Ayase','小天使'],detail:'桐乃的同班好友，两人也都是杂志模特；她待人开朗礼貌，不过对某些事情容易先入为主。',url:'https://www.oreimo-anime.com/1st/chara/ayase.html'},
 {name:'沙织',aliases:['纱织','沙織','沙織・バジーナ','Saori'],detail:'宅友网络社区的管理者，在聚会时主动照顾不合群的桐乃和黑猫。',url:'https://www.oreimo-anime.com/1st/chara/saori.html'}
];
const selfEpisodes={
 7:{title:'第一季第7话',summary:'京介回家见到来欣赏梅露露的黑猫；桐乃和黑猫针对各自创作产生争执，京介听双方意见试图调解。',url:'https://www.oreimo-anime.com/1st/story/07.html'},
 10:{title:'第一季第10话',summary:'绫濑请京介帮忙挑桐乃会喜欢的礼物，黑猫和沙织也陪京介在秋叶原寻找，最终由黑猫找到合适的礼物线索。',url:'https://www.oreimo-anime.com/1st/story/10.html'}
};
export function reviewedEpisode(item,n) {
 return item?.selfCanon&&(!item.animeFact||item.animeFact.year===2010)&&selfEpisodes[n]?{...selfEpisodes[n],episode:n,season:1,source:'动画官方网站（第一季）'}:null;
}
function characters(item) {
 const local=item?.selfCanon?selfFacts:[];
 const rows=(item?.animeFact?.characters||[]).map(c=>({...c,aliases:[c.alternate,...(c.aliases||[])].filter(Boolean),url:item.animeFact.url}));
 // Keep independently verified local profiles even if an upstream description is unavailable.
 const covered=new Set(local.flatMap(c=>[c.name,...c.aliases]).map(norm));
 return [...local,...rows.filter(c=>!covered.has(norm(c.name))&&!c.aliases.some(x=>covered.has(norm(x))))];
}
export function focusCharacters(item,q) {
 const raw=norm(q), rows=characters(item), hits=[];
 for(const c of rows) {
   const aliases=[c.name,...(c.aliases||[])].map(norm).filter(a=>a.length>=2);
   const len=Math.max(0,...aliases.filter(a=>raw.includes(a)).map(a=>a.length));
   if(len)hits.push({c,len});
 }
 return hits.sort((a,b)=>b.len-a.len).slice(0,3).map(x=>x.c);
}
export function withAnimeFocus(item,q) {
 const chosen=focusCharacters(item,q);return chosen.length===1?{...item,activeCharacter:chosen[0].name}:chosen.length>1?{...item,activeCharacter:null}:item;
}
export function animeFollowup(item,q) {
 if(item?.kind!=='anime')return false;
 if(episodeNumber(q)||focusCharacters(item,q).length)return true;
 const raw=String(q||'').trim();
 if((item.people||[]).some(n=>String(n).length>=2&&raw.includes(n)))return true;
 return /^(?:(?:那|哪|那么|所以|但|不过|还有)[，,\s]*)?(?:(?:你|桐乃|她|他|我)[，,\s]*)?(?:最喜欢谁|喜欢谁|哪个角色|哪里好|哪里不好|有什么好|哪一幕|哪一段|为什么|为啥|怎么看|怎么说|说说|说下|讲讲|然后呢|再聊|再说|说说理由|我不同意|不喜欢她|不喜欢他|喜欢她|喜欢他|懂什么|你之前|你刚才)/u.test(raw);
}
export function enrichedAnime(item,fact) {
 const base=item||{}, people=[...(base.people||[]),...(fact.characters||[]).flatMap(c=>[c.name,c.alternate,...(c.aliases||[])])].filter(Boolean);
 return {...base,kind:'anime',title:base.title||fact.title,search:fact.native||base.search||fact.title,people:[...new Set(people)],animeFact:fact,retrieved:true,official:base.official||fact.url,focus:fact.overview||base.focus||''};
}
export function animeFocusText(item,q,{inherited=false}={}) {
 let chars=focusCharacters(item,q);const all=characters(item);
 if(!chars.length&&item?.activeCharacter&&/她|他|这个人|那个人|这角色|为什么|哪里好|怎么说|说下|讲讲/u.test(q)&&!episodeNumber(q))chars=all.filter(x=>x.name===item.activeCharacter).slice(0,1);
 if(chars.length)return '【当前角色依据】'+chars.map(c=>c.name+'：'+(c.detail||'仅核实角色身份')+'（'+c.url+'）').join('；')+'。围绕这个人给具体的个人看法，别重复上一轮举过的例子。角色是虚构人物，假想和玩笑不要转成现实中的约会计划。';
 const isPick=/喜欢谁|哪个角色|最喜欢|哪位|角色里/u.test(q);
 const selected=isPick?all.filter(c=>c.detail).slice(0,5):[];
 if(selected.length)return '【本作角色依据】'+selected.map(c=>c.name+'：'+c.detail+'（'+c.url+'）').join('；')+'。只挑自己有观点的一两个人聊，不罗列简介。';
 if(item?.animeFact?.overview)return '【本作背景】'+item.animeFact.overview+'。'+(inherited?'沿着刚才的问题接话，不重述作品简介。':'');
 if(item?.selfCanon)return '【本作背景】桐乃是京介的妹妹，作为资深宅与黑猫、沙织成为朋友，也与同学绫濑关系密切。没有当前人物或场景的新证据时，不把固定的一幕重复当答案。';
 return '';
}
