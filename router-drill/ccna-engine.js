/* ccna-engine.js — CCNA 実習用の複数機器シミュレータ
 *
 * 構成
 *   1. アドレス計算（IPv4 / IPv6 / MAC / インタフェース名）
 *   2. コマンド文法：仕様文字列（例 "ip route <ip> <ip> {<ip>|<if>} [<n:1-255>]"）を木にして構文解析する
 *   3. Dev：ルータ・スイッチ・PC の設定（running-config に相当する状態）
 *   4. Net：配線・VLAN・トランク・EtherChannel・STP・OSPF・経路表・ping・NAT・DHCP をまとめて計算する
 *   5. Con：ルータ/スイッチのコンソール。PcCon：PC のコマンドプロンプト
 *
 * 画面側の Term（index.html で定義）に表示を任せる。外部には window.CCNA だけを公開する。
 * 実機の挙動を単純化している箇所には「単純化」とコメントを付けた。
 */
(function(){
"use strict";

/* ================= 1. アドレス計算 ================= */
function v4(s){ const m=/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s||''); if(!m) return null;
  const p=m.slice(1).map(Number); if(p.some(x=>x>255)) return null; return p[0]*16777216+p[1]*65536+p[2]*256+p[3]; }
const f4=n=>[n>>>24,(n>>>16)&255,(n>>>8)&255,n&255].join('.');
const len2m=l=>l<=0?0:(0xFFFFFFFF<<(32-l))>>>0;
function m2len(m){ let l=0; while(l<32 && ((m>>>(31-l))&1)) l++; return len2m(l)===m?l:-1; }
const and4=(a,b)=>(a&b)>>>0;
const inv4=a=>(~a)>>>0;
const hex4=n=>n.toString(16).padStart(4,'0');

function v6(s){
  if(!s||!/^[0-9a-f:]+$/i.test(s)||!s.includes(':')) return null;
  const dbl=s.split('::'); if(dbl.length>2) return null;
  const h=dbl[0]?dbl[0].split(':'):[], t=dbl.length===2&&dbl[1]?dbl[1].split(':'):[];
  let parts;
  if(dbl.length===1){ if(h.length!==8) return null; parts=h; }
  else { if(h.length+t.length>7) return null; parts=[...h,...Array(8-h.length-t.length).fill('0'),...t]; }
  let b=0n; for(const p of parts){ if(!/^[0-9a-f]{1,4}$/i.test(p)) return null; b=(b<<16n)|BigInt(parseInt(p,16)); }
  return b;
}
function f6(b){
  const g=[]; for(let i=7;i>=0;i--) g.push(Number((b>>BigInt(i*16))&0xFFFFn));
  let bs=-1,bl=0; for(let i=0;i<8;){ if(g[i]===0){ let j=i; while(j<8&&g[j]===0) j++; if(j-i>bl&&j-i>=2){ bs=i; bl=j-i; } i=j; } else i++; }
  const hx=x=>x.toString(16).toUpperCase();
  if(bs<0) return g.map(hx).join(':');
  return g.slice(0,bs).map(hx).join(':')+'::'+g.slice(bs+bl).map(hx).join(':');
}
const ALL128=(1n<<128n)-1n;
const M6=l=>l<=0?0n:((ALL128>>BigInt(128-l))<<BigInt(128-l));
function p6(s){ const m=/^([0-9a-f:]+)\/(\d{1,3})$/i.exec(s||''); if(!m) return null; const a=v6(m[1]), l=+m[2]; if(a==null||l>128) return null; return {a,l}; }
const isLL=a=>(a>>118n)===(0xFE80n>>6n);
function eui64(mac){ const h=mac.replace(/\./g,''); return BigInt('0x'+h.slice(0,6)+'fffe'+h.slice(6))^(1n<<57n); }
const macWin=m=>m.replace(/\./g,'').match(/../g).join('-').toUpperCase();

/* インタフェース名：省略形（g0/0/0、fa0/1、lo0、vl10、po1）を正式名にそろえる */
const IFT=[['GigabitEthernet','Gi'],['FastEthernet','Fa'],['Loopback','Lo'],['Vlan','Vl'],['Port-channel','Po'],['Serial','Se']];
function ifParse(s){
  const m=/^([a-z-]+?)\s*(\d+(?:\/\d+)*)(?:\.(\d+))?$/i.exec(String(s).trim()); if(!m) return null;
  const ty=m[1].toLowerCase(), c=IFT.filter(t=>t[0].toLowerCase().startsWith(ty)); if(c.length!==1) return null;
  const sub=m[3]!=null?'.'+m[3]:'';
  return {type:c[0][0],num:m[2],sub:m[3]!=null?+m[3]:null,full:c[0][0]+m[2]+sub,short:c[0][1]+m[2]+sub,exact:ty===c[0][0].toLowerCase()};
}
const shortIf=n=>{ const p=ifParse(n); return p?p.short:n; };
const cdpIf=n=>{ const p=ifParse(n); return p?p.short.replace(/^([A-Z][a-z])/,(x)=>({Gi:'Gig ',Fa:'Fas ',Lo:'Loo ',Vl:'Vla ',Po:'Por ',Se:'Ser '}[x]||x)):n; };
function ifOrder(a,b){
  const pa=ifParse(a), pb=ifParse(b); if(!pa||!pb) return a<b?-1:1;
  const ta=IFT.findIndex(t=>t[0]===pa.type), tb=IFT.findIndex(t=>t[0]===pb.type); if(ta!==tb) return ta-tb;
  const na=pa.num.split('/').map(Number), nb=pb.num.split('/').map(Number);
  for(let i=0;i<Math.max(na.length,nb.length);i++){ if((na[i]||0)!==(nb[i]||0)) return (na[i]||0)-(nb[i]||0); }
  return (pa.sub||0)-(pb.sub||0);
}
/* VLAN リスト "10,20,30-32" → 数値の配列 */
function vlist(s){ if(!/^\d+(-\d+)?(,\d+(-\d+)?)*$/.test(s)) return null; const out=[];
  for(const part of s.split(',')){ const [a,b]=part.split('-').map(Number); const e=b==null?a:b; if(a<1||e>4094||e<a) return null; for(let v=a;v<=e;v++) out.push(v); }
  return out; }
function vfmt(arr){ const a=[...new Set(arr)].sort((x,y)=>x-y), out=[]; for(let i=0;i<a.length;){ let j=i; while(j+1<a.length&&a[j+1]===a[j]+1) j++; out.push(j-i>=2?`${a[i]}-${a[j]}`:j>i?`${a[i]},${a[j]}`:`${a[i]}`); i=j+1; } return out.join(','); }

const pad2=n=>String(n).padStart(2,'0');
function logStamp(){ const d=new Date(); const mon=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][d.getMonth()];
  return `*${mon} ${String(d.getDate()).padStart(2,' ')} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}.${String(d.getMilliseconds()).padStart(3,'0')}`; }
function tokenize(s){ const out=[]; const re=/\S+/g; let m; while((m=re.exec(s))) out.push({s:m[0],i:m.index}); return out; }
const B64='./0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
function fakeHash(pw,type){ let h=2166136261,s=''; const salt=Array.from({length:type==='9'?14:4},(_,i)=>B64[(pw.length*7+i*13)%64]).join('');
  for(let i=0;i<(type==='9'?43:22);i++){ for(const ch of pw+salt+i){ h^=ch.charCodeAt(0); h=Math.imul(h,16777619)>>>0; } s+=B64[h%64]; }
  return type==='9'?`9 $9$${salt}$${s}`:`5 $1$${salt}$${s}`; }
const XLAT="dsfd;kfoA,.iyewrkldJKDHSUBsgvca69834ncxv9873254k;fg87";
function type7(pw){ const seed=pw.length%16; let o=pad2(seed); for(let i=0;i<pw.length;i++) o+=((pw.charCodeAt(i)^XLAT.charCodeAt((seed+i)%XLAT.length))).toString(16).toUpperCase().padStart(2,'0'); return o; }

/* ================= 2. コマンド文法 ================= */
/* 仕様文字列の記法
 *   word        キーワード（省略形で入力できる）
 *   {a|b c}     どれか1つ        [x y]   省略可
 *   <ip> <v6> <v6p> <n:1-255> <w>(任意の1語) <rest>(行末まで) <if>(インタフェース) <vl>(VLAN リスト) <mac>
 */
function gtok(s){ return s.match(/<[^>]+>|\{|\}|\[|\]|\||[^\s{}\[\]|]+/g)||[]; }
function gparse(toks){ let i=0;
  function seq(stop){ const out=[]; while(i<toks.length&&!stop.includes(toks[i])){ const t=toks[i];
    if(t==='{'){ i++; const alts=[seq(['|','}'])]; while(toks[i]==='|'){ i++; alts.push(seq(['|','}'])); } i++; out.push({alt:alts}); }
    else if(t==='['){ i++; const s=seq([']']); i++; out.push({alt:[s,[]]}); }
    else { out.push(t); i++; } } return out; }
  return seq([]); }
function gexpand(seq){ let acc=[[]]; for(const it of seq){ if(typeof it==='string') acc=acc.map(a=>a.concat([it]));
  else { const nx=[]; for(const a of acc) for(const alt of it.alt) for(const e of gexpand(alt)) nx.push(a.concat(e)); acc=nx; } } return acc; }
const gnode=()=>({kw:{},args:[],run:null});
function ginsert(root,toks,spec){ let n=root; for(const t of toks){
  if(t[0]==='<'){ let a=n.args.find(x=>x.t===t); if(!a){ a={t,node:gnode()}; n.args.push(a); n.args.sort((x,y)=>argRank(x.t)-argRank(y.t)); } n=a.node; }
  else { const k=t.toLowerCase(); n=n.kw[k]||(n.kw[k]=gnode()); } } n.run=spec; }
const argRank=t=>t==='<rest>'?9:t==='<w>'?8:t==='<if>'?5:1;
function argMatch(t,toks,i,strict){
  const tk=toks[i].s;
  if(t==='<ip>') return v4(tk)!=null?{v:tk,n:1}:null;
  if(t==='<v6>') return v6(tk)!=null?{v:tk,n:1}:null;
  if(t==='<v6p>') return p6(tk)?{v:tk,n:1}:null;
  if(t==='<w>') return {v:tk,n:1};
  if(t==='<vl>') return vlist(tk)?{v:tk,n:1}:null;
  if(t==='<mac>') return /^[0-9a-f]{4}\.[0-9a-f]{4}\.[0-9a-f]{4}$/i.test(tk)?{v:tk.toLowerCase(),n:1}:null;
  if(t==='<if>'){ let s=tk,n=1; if(/^[a-z-]+$/i.test(tk)&&toks[i+1]&&/^\d/.test(toks[i+1].s)){ s=tk+toks[i+1].s; n=2; }
    const p=ifParse(s); if(!p) return null; if(strict&&!p.exact) return {err:'abbrev',full:p.type}; return {v:p.full,n}; }
  const m=/^<n:(\d+)-(\d+)>$/.exec(t); if(m){ if(!/^\d+$/.test(tk)) return null; const x=+tk; return x>=+m[1]&&x<=+m[2]?{v:x,n:1}:null; }
  return null;
}
function gline(root,line,strict){
  const toks=tokenize(line); let n=root,i=0; const w=[],a=[];
  while(i<toks.length){
    const t=toks[i], low=t.s.toLowerCase();
    if(n.kw[low]){ w.push(low); n=n.kw[low]; i++; continue; }
    const km=Object.keys(n.kw).filter(k=>k.startsWith(low));
    let hit=null;
    for(const ar of n.args){
      if(ar.t==='<rest>'){ hit={ar,v:line.slice(t.i).replace(/\s+$/,''),n:toks.length-i}; break; }
      const r=argMatch(ar.t,toks,i,strict); if(r){ if(r.err) return {err:r.err,pos:t.i,full:r.full}; hit={ar,v:r.v,n:r.n}; break; }
    }
    const strongArg=hit&&!['<w>','<rest>'].includes(hit.ar.t);
    if(km.length===1&&!strongArg){ if(strict) return {err:'abbrev',pos:t.i,full:km[0]}; w.push(km[0]); n=n.kw[km[0]]; i++; continue; }
    if(km.length>1&&!strongArg) return {err:'ambiguous'};
    if(hit){ a.push(hit.v); n=hit.ar.node; i+=hit.n; continue; }
    return {err:'invalid',pos:t.i};
  }
  if(!n.run) return {err:'incomplete'};
  return {spec:n.run,w,a};
}
function gcomplete(root,text){
  if(!text.trim()||/\s$/.test(text)) return null;
  const toks=tokenize(text), last=toks[toks.length-1]; let n=root;
  for(let i=0;i<toks.length-1;i++){
    const low=toks[i].s.toLowerCase(); let nx=n.kw[low];
    if(!nx){ const km=Object.keys(n.kw).filter(k=>k.startsWith(low)); if(km.length===1) nx=n.kw[km[0]]; }
    if(nx){ n=nx; continue; }
    const ar=n.args.find(x=>x.t!=='<rest>'&&argMatch(x.t,toks,i,false)); if(ar){ n=ar.node; continue; }
    return null;
  }
  const head=text.slice(0,last.i), low=last.s.toLowerCase();
  if(n.args.some(x=>x.t==='<if>')){ const mm=/^([a-z-]+)(.*)$/i.exec(last.s); if(mm&&!Object.keys(n.kw).some(k=>k.startsWith(mm[1].toLowerCase()))){
    const c=IFT.filter(t=>t[0].toLowerCase().startsWith(mm[1].toLowerCase())); if(c.length===1) return head+c[0][0]+mm[2]; } }
  const c=Object.keys(n.kw).filter(k=>k.startsWith(low)); if(c.length!==1) return null;
  return head+c[0]+' ';
}

/* ================= 3. 機器 ================= */
const MODELS={
  ISR4331:{kind:'router',platform:'ISR4331/K9',hw:'ISR4331-3x1GE',ports:['GigabitEthernet0/0/0','GigabitEthernet0/0/1','GigabitEthernet0/0/2']},
  C2960:{kind:'switch',platform:'WS-C2960-24TT-L',hw:'Fast Ethernet',ports:[...Array.from({length:24},(_,i)=>'FastEthernet0/'+(i+1)),'GigabitEthernet0/1','GigabitEthernet0/2']},
  PC:{kind:'pc',platform:'PC',ports:['eth0']},
};
const newLine=()=>({pw:null,login:false,et:null,ls:false,ti:null,acl:null});
function newIf(name,d){
  const p=ifParse(name)||{type:''}, phys=d.M.ports.includes(name);
  return {name,phys,sub:p.sub,type:p.type,
    shut: d.kind==='router'?(phys):(p.type==='Vlan'),
    desc:null,ip:null,mask:null,dhcp:false,v6:[],ll:null,v6en:false,
    sw:{mode:'auto',access:1,voice:null,native:1,allowed:null,nonego:false},
    ps:{on:false,max:1,viol:'shutdown',sticky:false,macs:[],count:0},
    stp:{portfast:false,bpdu:null,guard:null},
    chan:null,helper:[],nat:null,acl:{in:null,out:null},
    ospf:{pid:null,area:null,cost:null,prio:1,net:null,hello:10,dead:40},
    encap:null,snoopTrust:false,arpTrust:false,trustAll:false,cdp:true,
    duplex:'auto',speed:'auto',errdis:null};
}
function newCfg(d){
  return {hostname:d.kind==='switch'?'Switch':'Router',secret:null,enpw:null,spe:false,lookup:true,domain:null,users:{},rsa:null,sshVer:null,banner:null,
    con:newLine(),vty:newLine(),vty2:null,
    vlans:new Map(d.kind==='switch'?[[1,'default']]:[]),routes:[],routes6:[],v6routing:false,ospf:null,
    acls:{},nat:{rules:[],pools:{}},dhcp:{excl:[],pools:{}},snoop:{on:false,vlans:new Set(),opt82:true},dai:new Set(),
    stp:{mode:'pvst',prio:{},pfDefault:false,bpduDefault:false},ntp:[],ntpMaster:null,logHosts:[],logTrap:null,
    cdp:true,lldp:false,snmp:[],defgw:null};
}
class Dev{
  constructor(name,model,idx){
    this.name=name; this.model=model; this.M=MODELS[model]; this.kind=this.M.kind; this.idx=idx;
    this.ifs={};
    if(this.kind==='pc'){ this.eth={name:'eth0',ip:null,mask:null,gw:null,dns:[],dhcp:false,v6:[],v6gw:null,v6auto:false,mac:`0050.7966.68${pad2(idx.toString(16))}`,shut:false,dhcpSrv:null}; this.ifs.eth0=this.eth; this.c={hostname:name}; return; }
    this.c=newCfg(this);
    this.M.ports.forEach(p=>this.ifs[p]=newIf(p,this));
    if(this.kind==='switch') this.ifs.Vlan1=newIf('Vlan1',this);
    this.saved=null;
  }
  mac(ifn){ const i=this.kind==='switch'&&ifn&&ifn.startsWith('Vlan')?0:Math.max(0,Object.keys(this.ifs).indexOf(ifn)+1);
    return (this.kind==='switch'?'0019.e8':'0c7e.4a')+pad2(this.idx.toString(16))+'.'+hex4(i*1); }
  get bmac(){ return this.mac(null); }
  ifNames(){ return Object.keys(this.ifs).sort(ifOrder); }
}

/* ACL のエントリ解析（標準・拡張） */
const TCPN={ftp:21,'ftp-data':20,telnet:23,smtp:25,domain:53,www:80,pop3:110,bgp:179};
const UDPN={domain:53,bootps:67,bootpc:68,tftp:69,ntp:123,snmp:161,snmptrap:162,syslog:514};
function parseAddr(toks,i){ const t=(toks[i]||'').toLowerCase();
  if(t==='any') return {a:0,w:0xFFFFFFFF,n:1};
  if(t==='host'){ const a=v4(toks[i+1]); return a==null?null:{a,w:0,n:2}; }
  const a=v4(toks[i]); if(a==null) return null; const w=v4(toks[i+1]);
  if(w!=null) return {a:and4(a,inv4(w)),w,n:2};
  return {a,w:0,n:1,implicitHost:true}; }
function parsePort(toks,i,proto){ const op=(toks[i]||'').toLowerCase(); if(!['eq','neq','lt','gt','range'].includes(op)) return {p:null,n:0};
  const names=proto==='udp'?UDPN:TCPN; const num=s=>{ if(s==null) return null; if(/^\d+$/.test(s)&&+s<=65535) return +s; const v=names[s.toLowerCase()]; return v==null?null:v; };
  if(op==='range'){ const a=num(toks[i+1]),b=num(toks[i+2]); if(a==null||b==null) return null; return {p:{op,a,b},n:3}; }
  const a=num(toks[i+1]); if(a==null) return null; return {p:{op,a},n:2}; }
function parseAce(type,text){
  const toks=text.trim().split(/\s+/); let i=0; const act=(toks[i++]||'').toLowerCase(); if(act!=='permit'&&act!=='deny') return null;
  const e={act,m:0};
  if(type==='std'){ const s=parseAddr(toks,i); if(!s) return null; if(s.implicitHost&&toks[i+1]!=null&&toks[i+1].toLowerCase()!=='log') return null; e.src=s; i+=s.n;
    if((toks[i]||'').toLowerCase()==='log'){ e.log=true; i++; } return i===toks.length?e:null; }
  let pr=(toks[i++]||'').toLowerCase(); if(!['ip','icmp','tcp','udp'].includes(pr)) return null; e.proto=pr;
  const s=parseAddr(toks,i); if(!s||s.implicitHost&&toks[i+1]&&v4(toks[i+1])==null&&!['any','host','eq','neq','lt','gt','range'].includes(toks[i+1].toLowerCase())) return null;
  if(s.implicitHost) return null; e.src=s; i+=s.n;
  if(pr==='tcp'||pr==='udp'){ const p=parsePort(toks,i,pr); if(!p) return null; e.sport=p.p; i+=p.n; }
  const d=parseAddr(toks,i); if(!d||d.implicitHost) return null; e.dst=d; i+=d.n;
  if(pr==='tcp'||pr==='udp'){ const p=parsePort(toks,i,pr); if(!p) return null; e.dport=p.p; i+=p.n; }
  if(pr==='icmp'&&['echo','echo-reply','unreachable','time-exceeded'].includes((toks[i]||'').toLowerCase())){ e.icmp=toks[i].toLowerCase(); i++; }
  if(pr==='tcp'&&(toks[i]||'').toLowerCase()==='established'){ e.est=true; i++; }
  if((toks[i]||'').toLowerCase()==='log'){ e.log=true; i++; }
  return i===toks.length?e:null;
}
function addrTxt(s,std){ if(s.w===0xFFFFFFFF) return 'any'; if(s.w===0) return std?f4(s.a):'host '+f4(s.a); return std?`${f4(s.a)}, wildcard bits ${f4(s.w)}`:`${f4(s.a)} ${f4(s.w)}`; }
function addrCfg(s){ if(s.w===0xFFFFFFFF) return 'any'; if(s.w===0) return 'host '+f4(s.a); return `${f4(s.a)} ${f4(s.w)}`; }
function portTxt(p,proto){ if(!p) return ''; const names=proto==='udp'?UDPN:TCPN; const nm=x=>Object.keys(names).find(k=>names[k]===x)||String(x);
  return p.op==='range'?` range ${nm(p.a)} ${nm(p.b)}`:` ${p.op} ${nm(p.a)}`; }
function aceTxt(type,e,forShow){
  if(e.remark!=null) return `remark ${e.remark}`;
  if(type==='std') return `${e.act} ${forShow?addrTxt(e.src,true):(e.src.w===0?f4(e.src.a):addrCfg(e.src))}${e.log?' log':''}`;
  return `${e.act} ${e.proto} ${addrCfg(e.src)}${portTxt(e.sport,e.proto)} ${addrCfg(e.dst)}${portTxt(e.dport,e.proto)}${e.icmp?' '+e.icmp:''}${e.est?' established':''}${e.log?' log':''}`;
}
const addrMatch=(s,ip)=>and4(ip,inv4(s.w))===and4(s.a,inv4(s.w));
function portMatch(p,x){ if(!p) return true; if(x==null) return false; if(p.op==='eq') return x===p.a; if(p.op==='neq') return x!==p.a; if(p.op==='lt') return x<p.a; if(p.op==='gt') return x>p.a; return x>=p.a&&x<=p.b; }
function aceMatch(type,e,pk){
  if(e.remark!=null) return false;
  if(type==='std') return addrMatch(e.src,pk.src);
  if(e.proto!=='ip'&&e.proto!==pk.proto) return false;
  if(!addrMatch(e.src,pk.src)||!addrMatch(e.dst,pk.dst)) return false;
  if(e.proto==='icmp'&&e.icmp&&e.icmp!==pk.icmp) return false;
  if(e.proto==='tcp'||e.proto==='udp'){ if(!portMatch(e.sport,pk.sport)||!portMatch(e.dport,pk.dport)) return false; if(e.est&&!pk.ack) return false; }
  return true;
}
const aclType=n=>{ n=+n; return (n>=1&&n<=99)||(n>=1300&&n<=1999)?'std':(n>=100&&n<=199)||(n>=2000&&n<=2699)?'ext':null; };

/* ================= 4. ネットワーク全体の計算 ================= */
const OSPF_CODES='Codes: L - local, C - connected, S - static, R - RIP, M - mobile, B - BGP\n       D - EIGRP, EX - EIGRP external, O - OSPF, IA - OSPF inter area \n       N1 - OSPF NSSA external type 1, N2 - OSPF NSSA external type 2\n       E1 - OSPF external type 1, E2 - OSPF external type 2\n       i - IS-IS, su - IS-IS summary, L1 - IS-IS level-1, L2 - IS-IS level-2\n       ia - IS-IS inter area, * - candidate default, U - per-user static route\n       o - ODR, P - periodic downloaded static route, H - NHRP, l - LISP\n       a - application route\n       + - replicated route, % - next hop override, p - overrides from PfR';
const LV=['emergencies','alerts','critical','errors','warnings','notifications','informational','debugging'];

class Net{
  constructor(){ this.devs={}; this.order=[]; this.links=[]; this.peer={}; this.st=null; this.prev=null; this.cons={}; this.rt={arp:{},nat:{},bind:{},snoopBind:{}}; this.quiet=true; this.pingId=1; this.areaWarned=new Set(); this.mismatchWarned=new Set(); }
  add(name,model){ const d=new Dev(name,model,this.order.length+1); this.devs[name]=d; this.order.push(name); return d; }
  link(a,b){ const [da,pa]=a.split(':'), [db,pb]=b.split(':'); const A={dev:da,port:this.devs[da].kind==='pc'?'eth0':ifParse(pa).full}, B={dev:db,port:this.devs[db].kind==='pc'?'eth0':ifParse(pb).full};
    this.links.push({a:A,b:B}); this.peer[A.dev+'|'+A.port]=B; this.peer[B.dev+'|'+B.port]=A; }
  peerOf(dev,port){ return this.peer[dev+'|'+port]||null; }
  log(dev,s){ if(this.quiet) return; const c=this.cons[dev]; if(c) c.logMsg(s); }

  /* ---------- 物理層・データリンク層 ---------- */
  speedMax(port){ return port.startsWith('Fast')?100:port==='eth0'?1000:1000; }
  physPort(dev,port){ const d=this.devs[dev]; return d.kind==='pc'?d.eth:d.ifs[port]; }
  compute(){
    const st={phys:{},ec:{},eff:{},uf:{},adj:{},ep:[],l3:{},rt4:{},rt6:{},ospf:{},stp:{},svi:{}};
    this.st=st;
    // 物理リンクの状態
    const admin=(dev,port)=>{ const o=this.physPort(dev,port); return !o.shut&&!o.errdis; };
    for(const name of this.order){ const d=this.devs[name];
      for(const port of (d.kind==='pc'?['eth0']:d.M.ports)){
        const o=this.physPort(name,port), pr=this.peerOf(name,port);
        const ad=admin(name,port); let line=false, speed=null, duplex=null, mism=false;
        if(ad&&pr&&admin(pr.dev,pr.port)){
          const q=this.physPort(pr.dev,pr.port);
          const sa=o.speed||'auto', sb=q.speed||'auto';
          if(sa!=='auto'&&sb!=='auto'&&sa!==sb) line=false;
          else { line=true; speed=sa!=='auto'?+sa:sb!=='auto'?+sb:Math.min(this.speedMax(port),this.speedMax(pr.port));
            const off=p=>(p.duplex||'auto')!=='auto'&&(p.speed||'auto')!=='auto';
            const effD=(p,r)=>(p.duplex||'auto')!=='auto'?p.duplex:off(r)?(speed<1000?'half':'full'):((r.duplex||'auto')!=='auto'?r.duplex:'full');
            duplex=effD(o,q); mism=duplex!==effD(q,o); }
        }
        st.phys[name+'|'+port]={admin:ad,line,speed,duplex,mism};
      }
    }
    // BPDU ガード：PortFast/BPDU ガードのポートにスイッチがつながると err-disabled
    for(const name of this.order){ const d=this.devs[name]; if(d.kind!=='switch') continue;
      for(const port of d.M.ports){ const o=d.ifs[port], ph=st.phys[name+'|'+port], pr=this.peerOf(name,port);
        const bg=o.stp.bpdu==='enable'||(o.stp.bpdu!=='disable'&&d.c.stp.bpduDefault&&(o.stp.portfast||d.c.stp.pfDefault&&this.effMode0(d,o)==='access'));
        if(bg&&ph.line&&pr&&this.devs[pr.dev].kind==='switch'){
          o.errdis='bpduguard'; ph.line=false; const q=st.phys[pr.dev+'|'+pr.port]; if(q) q.line=false;
          this.log(name,`${logStamp()}: %SPANTREE-2-BLOCK_BPDUGUARD: Received BPDU on port ${port} with BPDU Guard enabled. Disabling port.`);
          this.log(name,`${logStamp()}: %PM-4-ERR_DISABLE: bpduguard error detected on ${shortIf(port)}, putting ${shortIf(port)} in err-disable state`);
        } } }
    // EtherChannel
    for(const name of this.order){ const d=this.devs[name]; if(d.kind!=='switch') continue;
      for(const port of d.M.ports){ const o=d.ifs[port]; if(!o.chan) continue;
        const ph=st.phys[name+'|'+port], pr=this.peerOf(name,port); let flag='D';
        if(ph.line){ flag='I';
          const q=pr&&this.devs[pr.dev].kind==='switch'?this.devs[pr.dev].ifs[pr.port]:null;
          if(q&&q.chan){ const a=o.chan.mode,b=q.chan.mode; const lacp=['active','passive'],pagp=['desirable','auto'];
            const ok=(a==='on'&&b==='on')||(lacp.includes(a)&&lacp.includes(b)&&(a==='active'||b==='active'))||(pagp.includes(a)&&pagp.includes(b)&&(a==='desirable'||b==='desirable'));
            if(ok) flag='P'; } }
        st.ec[name+'|'+port]={id:o.chan.id,mode:o.chan.mode,flag};
      } }
    // 論理ポート（EtherChannel に束ねられたメンバーは Port-channel の設定で動く）
    const logical=(dev,port)=>{ const e=st.ec[dev+'|'+port]; if(e&&e.flag==='P') return 'Port-channel'+e.id; return port; };
    st.logical=logical;
    // Port-channel の状態
    for(const name of this.order){ const d=this.devs[name]; if(d.kind!=='switch') continue;
      for(const n of Object.keys(d.ifs)) if(n.startsWith('Port-channel')){ const id=+n.slice(12); 
        const mem=d.M.ports.filter(p=>st.ec[name+'|'+p]&&st.ec[name+'|'+p].id===id&&st.ec[name+'|'+p].flag==='P');
        st.phys[name+'|'+n]={admin:!d.ifs[n].shut,line:!d.ifs[n].shut&&mem.length>0,speed:mem.length?st.phys[name+'|'+mem[0]].speed*mem.length:null,duplex:'full',mism:false}; } }
    // トランクの実効モード（DTP の単純化）
    for(const name of this.order){ const d=this.devs[name]; if(d.kind!=='switch') continue;
      for(const port of [...d.M.ports,...Object.keys(d.ifs).filter(n=>n.startsWith('Port-channel'))]){
        const lp=port; const o=d.ifs[lp]; if(!o) continue;
        let pr=null;
        if(lp.startsWith('Port-channel')){ const mem=d.M.ports.find(p=>logical(name,p)===lp); if(mem){ const pp=this.peerOf(name,mem); if(pp) pr={dev:pp.dev,port:logical(pp.dev,pp.port)}; } }
        else { if(logical(name,port)!==port) continue; const pp=this.peerOf(name,port); if(pp) pr={dev:pp.dev,port:this.devs[pp.dev].kind==='switch'?logical(pp.dev,pp.port):pp.port}; }
        st.eff[name+'|'+lp]=this.effMode(d,o,pr);
      } }
    // L2：VLAN ごとの到達範囲（Union-Find）と隣接グラフ
    const uf={}; const find=x=>{ while(uf[x]!==undefined&&uf[x]!==x){ uf[x]=uf[uf[x]]!==undefined?uf[uf[x]]:uf[x]; x=uf[x]; } return x; };
    const unite=(a,b)=>{ if(uf[a]===undefined) uf[a]=a; if(uf[b]===undefined) uf[b]=b; const ra=find(a),rb=find(b); if(ra!==rb) uf[ra]=rb; };
    const adj={}; const addAdj=(u,v,pu,pv)=>{ (adj[u]||(adj[u]=[])).push({to:v,port:pu,toPort:pv}); (adj[v]||(adj[v]=[])).push({to:u,port:pv,toPort:pu}); };
    st.uf=uf; st.find=x=>uf[x]===undefined?x:find(x); st.adj=adj;
    const done=new Set();
    for(const L of this.links){
      const A=L.a, B=L.b; if(!st.phys[A.dev+'|'+A.port].line) continue;
      const la=this.devs[A.dev].kind==='switch'?logical(A.dev,A.port):A.port, lb=this.devs[B.dev].kind==='switch'?logical(B.dev,B.port):B.port;
      const key=[A.dev+'|'+la,B.dev+'|'+lb].sort().join('~'); if(done.has(key)) continue; done.add(key);
      const fa=this.frames(A.dev,la), fb=this.frames(B.dev,lb);
      for(const f of Object.keys(fa)) if(fb[f]){ unite(fa[f],fb[f]); addAdj(fa[f],fb[f],this.devs[A.dev].kind==='switch'?la:null,this.devs[B.dev].kind==='switch'?lb:null); }
    }
    // スイッチ内：SVI と VLAN
    for(const name of this.order){ const d=this.devs[name]; if(d.kind!=='switch') continue;
      for(const n of Object.keys(d.ifs)) if(n.startsWith('Vlan')){ const v=+n.slice(4), o=d.ifs[n];
        const active=d.c.vlans.has(v)&&this.vlanActive(name,v);
        st.svi[name+'|'+n]={admin:!o.shut,line:!o.shut&&active};
        if(!o.shut&&active){ unite('E|'+name+'|'+n,'S|'+name+'|'+v); addAdj('E|'+name+'|'+n,'S|'+name+'|'+v,null,'(svi)'); } } }
    // L3 インタフェースの一覧
    for(const name of this.order){ const d=this.devs[name], list=[];
      if(d.kind==='pc'){ const e=d.eth; list.push({ifn:'eth0',ip:e.ip?v4(e.ip):null,mask:e.mask?v4(e.mask):null,up:st.phys[name+'|eth0'].line,node:'E|'+name+'|eth0',v6:this.pcV6(d),ll:this.llOf(d,'eth0')}); }
      else for(const n of d.ifNames()){ const o=d.ifs[n]; if(d.kind==='switch'&&!n.startsWith('Vlan')) continue;
        const ss=this.ifStatus(name,n); list.push({ifn:n,ip:o.ip?v4(o.ip):null,mask:o.mask?v4(o.mask):null,up:ss.proto,node:'E|'+name+'|'+n,v6:o.v6.map(x=>({a:x.a,l:x.l})),ll:this.llOf(d,n),lo:n.startsWith('Loopback')}); }
      for(const x of list) x.dom=x.lo?null:st.find(x.node);
      st.l3[name]=list; }
    // SLAAC のアドレスはルータ側の一覧ができてから決まるので、PC の分を作り直す
    for(const name of this.order){ const d=this.devs[name]; if(d.kind==='pc') st.l3[name][0].v6=this.pcV6(d); }
    // 経路表
    for(const name of this.order){ const d=this.devs[name]; if(d.kind==='router'){ st.rt4[name]=this.connected4(name); st.rt6[name]=this.connected6(name); } }
    for(const name of this.order){ const d=this.devs[name]; if(d.kind==='router') this.statics(name); }
    this.ospf();
    for(const name of this.order){ const d=this.devs[name]; if(d.kind==='router'){ st.rt4[name]=this.select(st.rt4[name]); st.rt6[name]=this.select(st.rt6[name]); } }
    this.stpAll();
    this.events();
    this.quiet=false;
    return st;
  }
  effMode0(d,o){ return o.sw.mode==='access'?'access':o.sw.mode==='trunk'?'trunk':'access'; }
  effMode(d,o,pr){
    const m=o.sw.mode; if(m==='access') return 'access'; if(m==='trunk') return 'trunk';
    if(!pr) return 'access'; const pd=this.devs[pr.dev]; if(pd.kind!=='switch') return 'access';
    const q=pd.ifs[pr.port]; if(!q) return 'access'; const pm=q.sw.mode;
    if(pm==='access') return 'access';
    if(pm==='trunk') return q.sw.nonego?'access':'trunk';
    if(m==='desirable'&&(pm==='auto'||pm==='desirable')) return 'trunk';
    if(m==='auto'&&pm==='desirable') return 'trunk';
    return 'access';
  }
  allowedOn(d,o){ const all=o.sw.allowed==null; return v=>all||o.sw.allowed.has(v); }
  /* ポートが送受信するフレーム（u=タグなし、t10=VLAN10 のタグ付き）とつながる内部ノード */
  frames(dev,port){
    const d=this.devs[dev], out={};
    if(d.kind==='pc'){ out.u='E|'+dev+'|eth0'; return out; }
    if(d.kind==='router'){ const o=d.ifs[port];
      out.u='E|'+dev+'|'+port;
      for(const n of Object.keys(d.ifs)) if(n.startsWith(port+'.')){ const s=d.ifs[n]; if(s.shut||!s.encap) continue; if(s.encap.native) out.u='E|'+dev+'|'+n; else out['t'+s.encap.vlan]='E|'+dev+'|'+n; }
      return out; }
    const o=d.ifs[port], eff=this.st.eff[dev+'|'+port]||'access', has=v=>d.c.vlans.has(v);
    if(eff==='access'){ if(has(o.sw.access)) out.u='S|'+dev+'|'+o.sw.access; if(o.sw.voice&&has(o.sw.voice)) out['t'+o.sw.voice]='S|'+dev+'|'+o.sw.voice; return out; }
    const al=this.allowedOn(d,o);
    if(has(o.sw.native)&&al(o.sw.native)) out.u='S|'+dev+'|'+o.sw.native;
    for(const v of d.c.vlans.keys()) if(v!==o.sw.native&&al(v)) out['t'+v]='S|'+dev+'|'+v;
    return out;
  }
  vlanActive(dev,v){ const d=this.devs[dev], st=this.st;
    for(const p of d.M.ports){ if(!st.phys[dev+'|'+p].line) continue; const lp=st.logical(dev,p), o=d.ifs[lp], eff=st.eff[dev+'|'+lp];
      if(eff==='access'&&(o.sw.access===v||o.sw.voice===v)) return true;
      if(eff==='trunk'&&this.allowedOn(d,o)(v)) return true; }
    return false; }
  ifStatus(dev,n){ const d=this.devs[dev], o=d.ifs[n], st=this.st;
    if(d.kind==='pc'){ const ph=st.phys[dev+'|eth0']; return {line:ph.line,proto:ph.line,txt:ph.line?'up':'down'}; }
    if(n.startsWith('Loopback')) return o.shut?{line:false,proto:false,txt:'administratively down',ptxt:'down'}:{line:true,proto:true,txt:'up',ptxt:'up'};
    if(n.startsWith('Vlan')){ const s=st.svi[dev+'|'+n]||{admin:!o.shut,line:false}; return o.shut?{line:false,proto:false,txt:'administratively down',ptxt:'down'}:{line:true,proto:s.line,txt:'up',ptxt:s.line?'up':'down'}; }
    if(o.sub!=null){ const par=n.split('.')[0], ps=this.ifStatus(dev,par); if(o.shut) return {line:false,proto:false,txt:'administratively down',ptxt:'down'}; return ps; }
    const ph=st.phys[dev+'|'+n]; if(!ph) return {line:false,proto:false,txt:'down',ptxt:'down'};
    if(o.errdis) return {line:false,proto:false,txt:'down',ptxt:'down',err:true};
    if(!ph.admin) return {line:false,proto:false,txt:'administratively down',ptxt:'down'};
    return {line:ph.line,proto:ph.line,txt:ph.line?'up':'down',ptxt:ph.line?'up':'down'};
  }
  llOf(d,n){ if(d.kind==='pc'){ return (0xFE80n<<112n)|eui64(d.eth.mac); }
    const o=d.ifs[n]; if(!o) return null; if(o.ll) return o.ll; if(!o.v6.length&&!o.v6en) return null; return (0xFE80n<<112n)|eui64(d.mac(n.split('.')[0])); }
  pcV6(d){ const e=d.eth; const out=e.v6.map(x=>({a:x.a,l:x.l}));
    if(e.v6auto){ const ra=this.raFor(d); if(ra) out.push({a:ra.prefix|eui64(e.mac),l:64,slaac:true}); }
    return out; }
  raFor(pc){ // SLAAC：同じセグメントの IPv6 ルータが出す RA（/64 のプレフィクス）
    const st=this.st; if(!st||!st.l3[pc.name]) return null; const dom=st.find('E|'+pc.name+'|eth0');
    for(const name of this.order){ const d=this.devs[name]; if(d.kind!=='router'||!d.c.v6routing) continue;
      for(const x of st.l3[name]||[]){ if(!x.up||x.dom!==dom) continue; const g=x.v6.find(a=>a.l===64&&!isLL(a.a)); if(g) return {prefix:g.a&M6(64),router:name,ll:x.ll,ifn:x.ifn}; } }
    return null; }

  /* ---------- 経路表 ---------- */
  connected4(name){ const out=[];
    for(const x of this.st.l3[name]) if(x.up&&x.ip!=null){ const l=m2len(x.mask);
      out.push({code:'C',net:and4(x.ip,x.mask),len:l,ad:0,metric:0,hops:[{ifn:x.ifn}]});
      if(l<32) out.push({code:'L',net:x.ip,len:32,ad:0,metric:0,hops:[{ifn:x.ifn}]}); }
    const d=this.devs[name];
    for(const r of d.c.nat.rules) if(r.type==='static'){ /* 単純化：静的 NAT のグローバルアドレスは経路表には出さない */ }
    return out; }
  connected6(name){ const out=[];
    for(const x of this.st.l3[name]) if(x.up) for(const a of x.v6){ if(isLL(a.a)) continue;
      out.push({code:'C',net:a.a&M6(a.l),len:a.l,ad:0,metric:0,hops:[{ifn:x.ifn}],fam:6});
      out.push({code:'L',net:a.a,len:128,ad:0,metric:0,hops:[{ifn:x.ifn}],fam:6}); }
    return out; }
  statics(name){ const d=this.devs[name], st=this.st;
    for(const r of d.c.routes){ const ifUp=r.ifn?this.ifStatus(name,r.ifn).proto:true; if(!ifUp) continue;
      if(r.hop!=null&&!r.ifn){ const via=this.lpm(st.rt4[name],r.hop,4,true); if(!via) continue; }
      st.rt4[name].push({code:'S',net:r.net,len:r.len,ad:r.ad,metric:0,hops:[{ip:r.hop,ifn:r.ifn}],cfg:r}); }
    for(const r of d.c.routes6){ const ifUp=r.ifn?this.ifStatus(name,r.ifn).proto:true; if(!ifUp) continue;
      if(r.hop!=null&&!r.ifn){ if(isLL(r.hop)) continue; const via=this.lpm(st.rt6[name],r.hop,6,true); if(!via) continue; }
      st.rt6[name].push({code:'S',net:r.net,len:r.len,ad:r.ad,metric:0,hops:[{ip:r.hop,ifn:r.ifn}],fam:6,cfg:r}); }
  }
  select(list){ const by={};
    for(const r of list){ const k=r.code==='L'?'L|'+r.net+'/'+r.len:String(r.net)+'/'+r.len; const cur=by[k];
      if(!cur||r.ad<cur.ad||(r.ad===cur.ad&&r.metric<cur.metric)) by[k]={...r,hops:[...r.hops]};
      else if(r.ad===cur.ad&&r.metric===cur.metric&&r.code===cur.code&&r.code!=='C') cur.hops.push(...r.hops); }
    return Object.values(by); }
  lpm(table,dst,fam,noDefaultRecursion){ let best=null;
    for(const r of table||[]){ if(r.code==='L'&&false) continue;
      const hit=fam===6?((dst&M6(r.len))===r.net):(r.len===0||and4(dst,len2m(r.len))===r.net);
      if(hit&&(!best||r.len>best.len||(r.len===best.len&&r.ad<best.ad))) best=r; }
    return best; }

  /* ---------- OSPFv2（単一エリア） ---------- */
  ospfIfs(name){ const d=this.devs[name], o=d.c.ospf; if(!o) return [];
    const out=[];
    for(const x of this.st.l3[name]){ if(!x.up||x.ip==null) continue; const io=d.ifs[x.ifn];
      let area=null;
      if(io.ospf.pid===o.pid&&io.ospf.area!=null) area=io.ospf.area;
      else { const nets=o.nets.slice().sort((a,b)=>a.w-b.w); const n=nets.find(n=>and4(x.ip,inv4(n.w))===and4(n.net,inv4(n.w))); if(n) area=n.area; }
      if(area==null) continue;
      const passive=o.pdef?!o.nopassive.has(x.ifn):o.passive.has(x.ifn);
      const bw=x.ifn.startsWith('Fast')?100000:x.ifn.startsWith('Loopback')?8000000:1000000;
      const cost=io.ospf.cost||Math.max(1,Math.floor(o.refbw*1000/bw));
      const type=x.lo&&io.ospf.net!=='point-to-point'?'loop':(io.ospf.net||'broadcast');
      out.push({ifn:x.ifn,ip:x.ip,mask:x.mask,area,passive,cost,type,prio:io.ospf.prio,hello:io.ospf.hello,dead:io.ospf.dead,dom:x.dom,nbrs:[],role:null}); }
    return out; }
  ospfRid(name){ const d=this.devs[name], o=d.c.ospf; if(!o) return null; if(o.rid!=null) return o.rid;
    const l3=this.st.l3[name].filter(x=>x.up&&x.ip!=null);
    const lo=l3.filter(x=>x.lo).map(x=>x.ip), all=l3.map(x=>x.ip);
    const pick=o.cfgRid!=null?o.cfgRid:lo.length?Math.max(...lo):all.length?Math.max(...all):null;
    if(pick!=null) o.rid=pick; return o.rid; }
  ospf(){ const st=this.st; const R={};
    for(const name of this.order){ const d=this.devs[name]; if(d.kind!=='router'||!d.c.ospf) continue;
      const rid=this.ospfRid(name); if(rid==null) continue; R[name]={rid,ifs:this.ospfIfs(name),routes:[]}; }
    // 隣接関係
    const names=Object.keys(R);
    for(const a of names) for(const ia of R[a].ifs){ if(ia.passive||ia.type==='loop') continue;
      for(const b of names){ if(a===b) continue; for(const ib of R[b].ifs){ if(ib.passive||ib.type==='loop'||ib.dom!==ia.dom) continue;
        if(and4(ia.ip,ia.mask)!==and4(ib.ip,ib.mask)||ia.mask!==ib.mask) continue;
        if(ia.area!==ib.area){ const k=[a,ia.ifn,b].join('|'); if(!this.areaWarned.has(k)){ this.areaWarned.add(k); this.log(a,`${logStamp()}: %OSPF-4-ERRRCV: Received invalid packet: mismatched area ID from backbone area from ${f4(ib.ip)}, ${ia.ifn}`); } continue; }
        if(ia.hello!==ib.hello||ia.dead!==ib.dead) continue;
        if(R[a].rid===R[b].rid) continue;
        ia.nbrs.push({dev:b,rid:R[b].rid,ip:ib.ip,prio:ib.prio,ifb:ib,bad:ia.type!==ib.type}); } } }
    // DR/BDR の選出（単純化：優先度→ルータ ID の順で決め、後から参加した場合の非プリエンプトは扱わない）
    for(const a of names) for(const ia of R[a].ifs){ if(ia.type!=='broadcast') continue;
      const cands=[{rid:R[a].rid,prio:ia.prio,me:true},...ia.nbrs.map(n=>({rid:n.rid,prio:n.prio}))].filter(c=>c.prio>0).sort((x,y)=>y.prio-x.prio||y.rid-x.rid);
      ia.dr=cands[0]?cands[0].rid:null; ia.bdr=cands[1]?cands[1].rid:null;
      ia.role=ia.passive?'DR':ia.dr===R[a].rid?'DR':ia.bdr===R[a].rid?'BDR':'DROTHER';
      if(ia.passive) ia.dr=R[a].rid;
      for(const n of ia.nbrs){ n.role=n.rid===ia.dr?'DR':n.rid===ia.bdr?'BDR':'DROTHER'; n.state=(ia.role!=='DROTHER'||n.role!=='DROTHER')?'FULL':'2WAY'; } }
    for(const a of names) for(const ia of R[a].ifs) if(ia.type==='point-to-point'){ ia.role='P2P'; ia.nbrs.forEach(n=>{ n.role='-'; n.state='FULL'; }); }
    for(const a of names) for(const ia of R[a].ifs) if(ia.type==='loop') ia.role='LOOP';
    // SPF
    for(const s of names){
      const dist={[s]:0}, first={[s]:[]}, done=new Set();
      while(true){ let u=null; for(const k of Object.keys(dist)) if(!done.has(k)&&(u==null||dist[k]<dist[u])) u=k; if(u==null) break; done.add(u);
        for(const ia of R[u].ifs) for(const n of ia.nbrs){ if(n.state!=='FULL'||n.bad) continue; const back=R[n.dev].ifs.find(x=>x===n.ifb); if(!back||!back.nbrs.some(m=>m.dev===u&&m.state==='FULL')) continue;
          const nd=dist[u]+ia.cost; const hop=u===s?[{ip:n.ip,ifn:ia.ifn}]:first[u];
          if(dist[n.dev]===undefined||nd<dist[n.dev]){ dist[n.dev]=nd; first[n.dev]=[...hop]; }
          else if(nd===dist[n.dev]){ for(const h of hop) if(!first[n.dev].some(x=>x.ip===h.ip)) first[n.dev].push(h); } } }
      const best={};
      for(const x of Object.keys(dist)){ if(x===s) continue;
        for(const ia of R[x].ifs){ const net=ia.type==='loop'?ia.ip:and4(ia.ip,ia.mask), len=ia.type==='loop'?32:m2len(ia.mask);
          const k=net+'/'+len, m=dist[x]+ia.cost;
          if(!best[k]||m<best[k].metric) best[k]={code:'O',net,len,ad:110,metric:m,hops:[...first[x]]};
          else if(m===best[k].metric) for(const h of first[x]) if(!best[k].hops.some(y=>y.ip===h.ip)) best[k].hops.push(h); }
        const dx=this.devs[x].c.ospf.defo; if(dx){ const hasDef=(this.st.rt4[x]||[]).some(r=>r.len===0&&r.code!=='O');
          if(dx.always||hasDef){ const k='0/0'; const m=1; if(!best[k]||dist[x]<best[k].dd) best[k]={code:'O*E2',net:0,len:0,ad:110,metric:m,dd:dist[x],hops:[...first[x]]}; } } }
      R[s].routes=Object.values(best);
      st.rt4[s].push(...R[s].routes);
    }
    st.ospf=R;
  }

  /* ---------- STP（PVST+ / Rapid PVST+） ---------- */
  stpAll(){ const st=this.st; st.stp={};
    const sws=this.order.filter(n=>this.devs[n].kind==='switch');
    const vl=new Set(); sws.forEach(n=>this.devs[n].c.vlans.forEach((_,v)=>vl.add(v)));
    for(const v of vl){
      const part=sws.filter(n=>this.devs[n].c.vlans.has(v));
      const bid=n=>{ const d=this.devs[n]; const p=d.c.stp.prio[v]!=null?d.c.stp.prio[v]:32768; return {p:p+v,base:p,mac:d.bmac}; };
      const cmpB=(x,y)=>x.p-y.p||(x.mac<y.mac?-1:x.mac>y.mac?1:0);
      const ports={}; // 各スイッチの、この VLAN に参加しているポート
      for(const n of part){ const d=this.devs[n]; ports[n]=[];
        const lps=[...new Set(d.M.ports.filter(p=>st.phys[n+'|'+p].line).map(p=>st.logical(n,p)))];
        for(const lp of lps){ const o=d.ifs[lp], eff=st.eff[n+'|'+lp];
          const carry=eff==='access'?(o.sw.access===v):this.allowedOn(d,o)(v); if(!carry) continue;
          let peer=null; const mem=lp.startsWith('Port-channel')?d.M.ports.find(p=>st.logical(n,p)===lp):lp; const pp=this.peerOf(n,mem);
          if(pp&&this.devs[pp.dev].kind==='switch'&&part.includes(pp.dev)){ const lq=st.logical(pp.dev,pp.port); const eq=st.eff[pp.dev+'|'+lq], oq=this.devs[pp.dev].ifs[lq];
            const carryQ=eq==='access'?oq.sw.access===v:this.allowedOn(this.devs[pp.dev],oq)(v); if(carryQ) peer={dev:pp.dev,port:lq}; }
          const bw=lp.startsWith('Port-channel')?st.phys[n+'|'+lp].speed:st.phys[n+'|'+lp].speed;
          const cost=bw>=10000?2:bw>=2000?3:bw>=1000?4:bw>=200?12:19;
          const idx=lp.startsWith('Port-channel')?64+(+lp.slice(12)):d.M.ports.indexOf(lp)+1;
          ports[n].push({port:lp,peer,cost,pid:128*1000+idx,pidTxt:'128.'+idx,role:null,state:null,edge:!peer&&(o.stp.portfast||(d.c.stp.pfDefault&&eff==='access'))}); } }
      // 連結成分ごとにルートブリッジを決める
      const comp={}; let ci=0;
      for(const n of part){ if(comp[n]!=null) continue; const q=[n]; comp[n]=ci; while(q.length){ const x=q.pop(); for(const p of ports[x]) if(p.peer&&comp[p.peer.dev]==null){ comp[p.peer.dev]=ci; q.push(p.peer.dev); } } ci++; }
      const res={};
      for(let c=0;c<ci;c++){ const mem=part.filter(n=>comp[n]===c); const root=mem.slice().sort((a,b)=>cmpB(bid(a),bid(b)))[0];
        const dist={[root]:0}; let changed=true, guard=0;
        while(changed&&guard++<50){ changed=false; for(const x of mem) for(const p of ports[x]) if(p.peer&&dist[p.peer.dev]!=null){ const nd=dist[p.peer.dev]+p.cost; if(dist[x]==null||nd<dist[x]){ dist[x]=nd; changed=true; } } }
        for(const x of mem){ let rp=null;
          if(x!==root){ const cands=ports[x].filter(p=>p.peer&&dist[p.peer.dev]!=null).map(p=>{ const q=ports[p.peer.dev].find(y=>y.port===p.peer.port); return {p,c:dist[p.peer.dev]+p.cost,b:bid(p.peer.dev),qp:q?q.pid:0}; })
              .sort((a,b)=>a.c-b.c||cmpB(a.b,b.b)||a.qp-b.qp||a.p.pid-b.p.pid);
            for(const cd of cands){ if(this.devs[x].ifs[cd.p.port].stp.guard==='root'){ cd.p.role='Desg'; cd.p.state='BKN'; cd.p.inc='ROOT_Inc'; continue; } rp=cd.p; break; } }
          for(const p of ports[x]){ if(p.inc) continue;
            if(p===rp){ p.role='Root'; p.state='FWD'; continue; }
            if(!p.peer){ p.role='Desg'; p.state='FWD'; continue; }
            const q=ports[p.peer.dev].find(y=>y.port===p.peer.port);
            const me=[dist[x],bid(x),p.pid], th=[dist[p.peer.dev],bid(p.peer.dev),q?q.pid:0];
            const better=me[0]<th[0]||(me[0]===th[0]&&(cmpB(me[1],th[1])<0||(cmpB(me[1],th[1])===0&&me[2]<th[2])));
            if(better){ p.role='Desg'; p.state='FWD'; } else { p.role='Altn'; p.state='BLK'; } }
          res[x]={root,rootB:bid(root),me:bid(x),cost:dist[x]||0,rp,ports:ports[x]}; } }
      st.stp[v]=res;
    } }

  /* ---------- 状態変化のログ（リンク・OSPF 隣接・ネイティブ VLAN 不一致） ---------- */
  events(){ const st=this.st, cur={ifs:{},nb:{}};
    for(const name of this.order){ const d=this.devs[name]; if(d.kind==='pc') continue;
      for(const n of d.ifNames()){ const s=this.ifStatus(name,n); cur.ifs[name+'|'+n]={txt:s.txt,proto:s.proto}; } }
    for(const [name,r] of Object.entries(st.ospf)) for(const ia of r.ifs) for(const nb of ia.nbrs) if(nb.state==='FULL'||nb.state==='2WAY') cur.nb[name+'|'+ia.ifn+'|'+f4(nb.rid)]={ifn:ia.ifn,rid:nb.rid,pid:this.devs[name].c.ospf.pid,state:nb.state};
    const P=this.prev;
    if(P){
      for(const [k,v] of Object.entries(cur.ifs)){ const [name,n]=k.split('|'), o=P.ifs[k]; if(!o) continue;
        if(o.txt!==v.txt){ if(v.txt==='administratively down') this.log(name,`${logStamp()}: %LINK-5-CHANGED: Interface ${n}, changed state to administratively down`);
          else this.log(name,`${logStamp()}: %LINK-3-UPDOWN: Interface ${n}, changed state to ${v.txt}`); }
        if(o.proto!==v.proto&&!n.startsWith('Loopback')) this.log(name,`${logStamp()}: %LINEPROTO-5-UPDOWN: Line protocol on Interface ${n}, changed state to ${v.proto?'up':'down'}`); }
      for(const [k,v] of Object.entries(cur.nb)){ const name=k.split('|')[0]; if(!P.nb[k]&&v.state==='FULL') this.log(name,`${logStamp()}: %OSPF-5-ADJCHG: Process ${v.pid}, Nbr ${f4(v.rid)} on ${v.ifn} from LOADING to FULL, Loading Done`); }
      for(const [k,v] of Object.entries(P.nb)){ const name=k.split('|')[0]; if(!cur.nb[k]&&v.state==='FULL'&&this.devs[name].c.ospf) this.log(name,`${logStamp()}: %OSPF-5-ADJCHG: Process ${v.pid}, Nbr ${f4(v.rid)} on ${v.ifn} from FULL to DOWN, Neighbor Down: Interface down or detached`); }
    }
    // ネイティブ VLAN 不一致・デュプレックス不一致（CDP が検出してログを出す）
    for(const L of this.links){ const A=L.a,B=L.b; const da=this.devs[A.dev], db=this.devs[B.dev]; if(da.kind!=='switch'||db.kind!=='switch') continue;
      const ph=st.phys[A.dev+'|'+A.port]; if(!ph.line) continue;
      const la=st.logical(A.dev,A.port), lb=st.logical(B.dev,B.port);
      const k=[A.dev,la,B.dev,lb].join('|');
      if(st.eff[A.dev+'|'+la]==='trunk'&&st.eff[B.dev+'|'+lb]==='trunk'&&da.c.cdp&&db.c.cdp){ const na=da.ifs[la].sw.native, nb=db.ifs[lb].sw.native;
        if(na!==nb){ if(!this.mismatchWarned.has(k)){ this.mismatchWarned.add(k);
          this.log(A.dev,`${logStamp()}: %CDP-4-NATIVE_VLAN_MISMATCH: Native VLAN mismatch discovered on ${la} (${na}), with ${db.c.hostname} ${lb} (${nb}).`);
          this.log(B.dev,`${logStamp()}: %CDP-4-NATIVE_VLAN_MISMATCH: Native VLAN mismatch discovered on ${lb} (${nb}), with ${da.c.hostname} ${la} (${na}).`); } }
        else this.mismatchWarned.delete(k); }
      if(ph.mism&&da.c.cdp&&db.c.cdp){ const kk='dup|'+k; if(!this.mismatchWarned.has(kk)){ this.mismatchWarned.add(kk); const q=st.phys[B.dev+'|'+B.port];
        this.log(A.dev,`${logStamp()}: %CDP-4-DUPLEX_MISMATCH: duplex mismatch discovered on ${A.port} (${ph.duplex==='full'?'not half duplex':'half duplex'}), with ${db.c.hostname} ${B.port} (${q.duplex==='full'?'not half duplex':'half duplex'}).`); } }
    }
    this.prev=cur;
  }

  /* ---------- 転送（ping / traceroute / telnet / DHCP の共通部分） ---------- */
  ownsIp(name,ip,fam){ const l3=this.st.l3[name]||[];
    if(fam===6) return l3.some(x=>x.up&&(x.ll===ip||x.v6.some(a=>a.a===ip)));
    return l3.some(x=>x.up&&x.ip===ip); }
  ifAddr(name,ifn){ const x=(this.st.l3[name]||[]).find(y=>y.ifn===ifn); return x; }
  /* 同じ L2 範囲（ブロードキャストドメイン）で ip を持つ相手を探す＝ARP / ND の解決 */
  neighbor(name,ifn,ip,fam,opt){
    const me=this.ifAddr(name,ifn); if(!me||!me.up||me.dom==null) return null;
    for(const other of this.order){ if(other===name) continue;
      for(const x of this.st.l3[other]||[]){ if(!x.up||x.dom!==me.dom) continue;
        const hit=fam===6?(x.ll===ip||x.v6.some(a=>a.a===ip)):(x.ip===ip);
        if(hit){ if(fam===4&&!this.daiOk(me,x,name,other)) return null; return {dev:other,ifn:x.ifn}; } }
      // NAT のグローバルアドレスはルータの outside 側が ARP に代理応答する
      const d=this.devs[other]; if(fam===4&&d.kind==='router') for(const x of this.st.l3[other]||[]){ if(!x.up||x.dom!==me.dom||d.ifs[x.ifn].nat!=='outside') continue;
        if(this.natOwns(d,ip)) return {dev:other,ifn:x.ifn}; } }
    // プロキシ ARP：出口インタフェースだけを指定したスタティックルートでは、隣のルータが代わりに応答する（IOS の既定）
    if(fam===4) for(const other of this.order){ if(other===name||this.devs[other].kind!=='router') continue;
      for(const x of this.st.l3[other]||[]){ if(!x.up||x.dom!==me.dom||x.ip==null) continue;
        const r=this.lpm(this.st.rt4[other],ip,4); if(r&&r.len>0&&r.hops[0].ifn&&r.hops[0].ifn!==x.ifn&&(r.code!=='C'||r.hops[0].ifn!==x.ifn)) return {dev:other,ifn:x.ifn}; } }
    return null; }
  natOwns(d,ip){ for(const r of d.c.nat.rules){ if(r.type==='static'&&v4(r.global)===ip) return true; if(r.type==='pool'){ const p=d.c.nat.pools[r.pool]; if(p&&ip>=v4(p.start)&&ip<=v4(p.end)) return true; } } return false; }
  /* L2 の経路（スイッチのどのポートから入ってどのポートから出るか）を幅優先探索で求める */
  l2path(from,to){ const adj=this.st.adj; if(from===to) return [];
    const prev={[from]:null}, q=[from];
    while(q.length){ const u=q.shift(); for(const e of adj[u]||[]){ if(prev[e.to]!==undefined) continue; prev[e.to]={u,e}; if(e.to===to){ q.length=0; break; } q.push(e.to); } }
    if(prev[to]===undefined) return null;
    const steps=[]; let x=to; while(prev[x]){ steps.unshift({from:prev[x].u,to:x,outPort:prev[x].e.port,inPort:prev[x].e.toPort}); x=prev[x].u; }
    return steps; }
  /* ダイナミック ARP インスペクション：信頼されないポートから入る ARP は DHCP スヌーピングのバインディングと照合する */
  daiOk(a,b,na,nb){ const path=this.l2path(a.node,b.node); if(!path) return true;
    const chk=(steps,src,srcDev)=>{ for(const s of steps){ const m=/^S\|([^|]+)\|(\d+)$/.exec(s.to); if(!m) continue; const sw=this.devs[m[1]], v=+m[2];
      if(!sw.c.dai.has(v)) continue; const o=sw.ifs[s.inPort]; if(!o||o.arpTrust) continue;
      const bl=(this.rt.snoopBind[m[1]]||[]).find(x=>x.ip===src.ip&&x.vlan===v&&x.mac===this.macOfEp(srcDev,src.ifn));
      if(!bl){ this.log(m[1],`${logStamp()}: %SW_DAI-4-DHCP_SNOOPING_DENY: 1 Invalid ARPs (Req) on ${shortIf(s.inPort)}, vlan ${v}.([${this.macOfEp(srcDev,src.ifn)}/${f4(src.ip)}/0000.0000.0000/${f4(b.ip||0)}])`); return false; } } return true; };
    if(!chk(path,a,na)) return false;
    const back=this.l2path(b.node,a.node); return back?chk(back,b,nb):true; }
  macOfEp(dev,ifn){ const d=this.devs[dev]; return d.kind==='pc'?d.eth.mac:d.mac(ifn.split('.')[0]); }
  aclCheck(d,name,pk){ const a=d.c.acls[name]; if(!a) return true; // 存在しない ACL を適用した場合はすべて許可（IOS と同じ）
    for(const e of a.entries){ if(aceMatch(a.type,e,pk)){ if(!this.dry) e.m++; return e.act==='permit'; } }
    return false; }
  natOut(d,inIf,outIf,pk){ const io=d.ifs[inIf], oo=d.ifs[outIf]; if(!io||!oo||io.nat!=='inside'||oo.nat!=='outside') return;
    const tbl=this.rt.nat[d.name]||(this.rt.nat[d.name]=[]);
    const rules=[...d.c.nat.rules.filter(r=>r.type==='static'),...d.c.nat.rules.filter(r=>r.type!=='static')]; // 静的 NAT が動的 NAT/PAT より優先
    for(const r of rules){
      if(r.type==='static'){ if(v4(r.local)===pk.src){ pk.src=v4(r.global); return; } continue; }
      const acl=d.c.acls[r.list]; if(!acl) continue; let ok=false; for(const e of acl.entries){ if(aceMatch(acl.type,e,{...pk,src:pk.src})){ ok=e.act==='permit'; break; } } if(!ok) continue;
      const exist=tbl.find(t=>t.il===pk.src&&t.id===pk.id&&t.og===pk.dst); if(exist){ pk.src=exist.ig; return; }
      let ig=null;
      if(r.type==='if'){ const x=this.ifAddr(d.name,r.ifn); if(!x||x.ip==null) return; ig=x.ip; }
      else { const p=d.c.nat.pools[r.pool]; if(!p) return; const s=v4(p.start),e=v4(p.end);
        if(r.overload) ig=s; else { for(let a=s;a<=e;a++){ if(!tbl.some(t=>t.ig===a&&t.il!==pk.src)){ ig=a; break; } } if(ig==null) return; } }
      tbl.push({pro:pk.proto,il:pk.src,ig,id:pk.id,ol:pk.dst,og:pk.dst,port:pk.sport}); pk.src=ig; return; } }
  natIn(d,inIf,pk){ const io=d.ifs[inIf]; if(!io||io.nat!=='outside') return;
    const tbl=this.rt.nat[d.name]||[]; const t=tbl.find(x=>x.ig===pk.dst&&x.id===pk.id&&x.og===pk.src); if(t){ pk.dst=t.il; return; }
    for(const r of d.c.nat.rules) if(r.type==='static'&&v4(r.global)===pk.dst){ pk.dst=v4(r.local); return; } }
  arpMiss(name,ip){ const a=this.rt.arp[name]||(this.rt.arp[name]={}); if(a[ip]) return false; a[ip]=Date.now(); return true; }
  /* パケットを1つ送る。戻り値 {ok, dev(着いた機器), code('.'|'U'|'ttl'), at(止まった機器)} */
  fwd(srcName,pk,opt={}){
    let name=srcName, inIf=null, orig=true, loss=false; const trail=[];
    for(let hop=0;hop<40;hop++){
      const d=this.devs[name];
      if(d.kind==='pc'){
        if(!orig) return this.ownsIp(name,pk.dst,pk.fam)?{ok:true,dev:name,trail,loss}:{ok:false,code:'.',at:name,trail};
        const e=d.eth; let nh;
        if(pk.fam===4){ if(!e.ip) return {ok:false,code:'nosrc',at:name,trail}; const ip=v4(e.ip),m=v4(e.mask);
          nh=and4(ip,m)===and4(pk.dst,m)?pk.dst:(e.gw?v4(e.gw):null); if(nh==null) return {ok:false,code:'nogw',at:name,trail}; }
        else { const addrs=this.pcV6(d); const onlink=addrs.some(a=>(a.a&M6(a.l))===(pk.dst&M6(a.l)))||isLL(pk.dst);
          let gw=e.v6gw?v6(e.v6gw):null; if(!gw&&e.v6auto){ const ra=this.raFor(d); if(ra) gw=ra.ll; }
          nh=onlink?pk.dst:gw; if(nh==null) return {ok:false,code:'nogw',at:name,trail}; }
        const nb=this.neighbor(name,'eth0',nh,pk.fam); if(!nb) return {ok:false,code:'arp',at:name,trail};
        trail.push({dev:name,out:'eth0',nh}); name=nb.dev; inIf=nb.ifn; orig=false; continue;
      }
      if(inIf&&pk.fam===4&&d.kind==='router'){ const io=d.ifs[inIf];
        if(io.acl.in&&!this.aclCheck(d,io.acl.in,pk)) return {ok:false,code:'U',at:name,inIf,why:'acl',trail};
        this.natIn(d,inIf,pk); }
      if(this.ownsIp(name,pk.dst,pk.fam)) return {ok:true,dev:name,inIf,trail,loss};
      if(!orig){ if(d.kind==='switch') return {ok:false,code:'.',at:name,trail}; if(pk.fam===6&&!d.c.v6routing) return {ok:false,code:'.',at:name,trail};
        pk.ttl--; if(pk.ttl<=0) return {ok:false,code:'ttl',at:name,inIf,trail}; }
      let out,nh;
      if(d.kind==='switch'){ const l3=this.st.l3[name].filter(x=>x.up&&x.ip!=null); const c=l3.find(x=>and4(x.ip,x.mask)===and4(pk.dst,x.mask));
        if(c){ out=c.ifn; nh=pk.dst; } else { if(!d.c.defgw||!l3.length) return {ok:false,code:'.',at:name,trail}; const g=v4(d.c.defgw); const c2=l3.find(x=>and4(x.ip,x.mask)===and4(g,x.mask)); if(!c2) return {ok:false,code:'.',at:name,trail}; out=c2.ifn; nh=g; } }
      else {
        const tbl=pk.fam===6?this.st.rt6[name]:this.st.rt4[name]; const r=this.lpm(tbl,pk.dst,pk.fam);
        if(!r) return {ok:false,code:orig?'.':'U',at:name,inIf,why:'noroute',trail};
        const h=r.hops[0]; out=h.ifn; nh=h.ip;
        if(!out){ const r2=this.lpm(tbl,nh,pk.fam); if(!r2) return {ok:false,code:orig?'.':'U',at:name,trail}; out=r2.hops[0].ifn; if(r2.hops[0].ip!=null&&r2.code!=='C') nh=r2.hops[0].ip; }
        if(nh==null) nh=pk.dst; }
      if(orig&&pk.src==null){ const x=this.ifAddr(name,out); pk.src=pk.fam===6?(isLL(pk.dst)?x.ll:(x.v6.find(a=>!isLL(a.a))||{a:x.ll}).a):x.ip; }
      if(pk.fam===4&&d.kind==='router'){ if(inIf) this.natOut(d,inIf,out,pk);
        const oo=d.ifs[out]; if(!orig&&oo&&oo.acl.out&&!this.aclCheck(d,oo.acl.out,pk)) return {ok:false,code:'U',at:name,inIf,why:'acl',trail}; }
      const nb=this.neighbor(name,out,nh,pk.fam); if(!nb) return {ok:false,code:'.',at:name,why:'arp',trail};
      if(d.kind!=='pc'&&this.arpMiss(name,nh)&&!this.dry) loss=true;
      trail.push({dev:name,out,nh}); name=nb.dev; inIf=nb.ifn; orig=false;
    }
    return {ok:false,code:'.',at:name,trail};
  }
  /* 往復の確認。res: '!' 成功 / '.' 応答なし / 'U' 到達不能 */
  echo(src,dst,fam,o={}){
    const id=o.id||(this.pingId++);
    const pk={fam,src:o.src!=null?o.src:(this.devs[src].kind==='pc'?(fam===4?v4(this.devs[src].eth.ip||''):null):null),dst,ttl:o.ttl||255,proto:o.proto||'icmp',icmp:'echo',id,sport:o.sport,dport:o.dport};
    if(fam===6&&this.devs[src].kind==='pc'&&pk.src==null){ const a=this.pcV6(this.devs[src]).find(x=>!isLL(x.a)); pk.src=isLL(dst)?this.llOf(this.devs[src]):(a?a.a:this.llOf(this.devs[src])); }
    const r1=this.fwd(src,pk); if(!r1.ok) return {c:r1.code==='U'?'U':'.',r:r1,pk};
    if(r1.dev===src) return {c:'!',r:r1,pk,dest:src,hops:0};
    const rp={fam,src:pk.dst,dst:pk.src,ttl:255,proto:pk.proto,icmp:'echo-reply',id,sport:pk.dport,dport:pk.sport,ack:true};
    const r2=this.fwd(r1.dev,rp); if(!r2.ok||r2.dev!==src) return {c:r2.code==='U'?'U':'.',r:r2,pk,back:true};
    return {c:(r1.loss||r2.loss)?'.':'!',r:r1,r2,pk,dest:r1.dev,hops:r2.trail.filter(t=>this.devs[t.dev].kind==='router').length};
  }
  /* 採点用：状態を汚さずに到達性だけを調べる */
  snapshot(){ return {rt:structuredClone(this.rt),acl:this.order.map(n=>this.devs[n].kind==='pc'?null:Object.values(this.devs[n].c.acls).map(a=>a.entries.map(e=>e.m))),pc:this.order.map(n=>this.devs[n].kind==='pc'?{...this.devs[n].eth}:null),ps:this.order.map(n=>this.devs[n].kind==='switch'?Object.values(this.devs[n].ifs).map(o=>o.ps.macs.slice()):null),pid:this.pingId}; }
  restore(s){ this.rt=s.rt; this.pingId=s.pid; this.order.forEach((n,i)=>{ const d=this.devs[n];
    if(s.acl[i]) Object.values(d.c.acls).forEach((a,j)=>a.entries.forEach((e,k)=>{ if(s.acl[i][j]&&s.acl[i][j][k]!=null) e.m=s.acl[i][j][k]; }));
    if(s.pc[i]) Object.assign(d.eth,s.pc[i]);
    if(s.ps[i]) Object.values(d.ifs).forEach((o,j)=>{ o.ps.macs=s.ps[i][j]; }); }); }
  /* 状態を変えずに試す。fn の中で compute() し直してもよい（計算結果 st と prev も元に戻す） */
  dryRun(fn){ const snap=this.snapshot(), q=this.quiet, dr=this.dry, st=this.st, prev=this.prev; this.quiet=true; this.dry=true;
    try{ return fn(); } finally{ this.dry=dr; this.restore(snap); this.st=st; this.prev=prev; this.quiet=q; } }
  canPing(src,dstStr){ return this.dryRun(()=>this.pingRaw(src,dstStr)); }
  pingRaw(src,dstStr){ const fam=v4(dstStr)!=null?4:6, dst=fam===4?v4(dstStr):v6(dstStr); if(dst==null) return false;
    for(let i=0;i<3;i++){ if(this.echo(src,dst,fam).c==='!') return true; } return false; }
  /* 採点用：telnet / ssh でログインできるか（Con.remote と同じ条件）。'ok' か理由を返す */
  remoteCheck(src,ipS,proto,user,pw){ return this.dryRun(()=>{
    const ip=v4(ipS), tgt=this.order.find(n=>this.devs[n].kind!=='pc'&&this.ownsIp(n,ip,4)); if(!tgt) return 'unreachable';
    const port=proto==='ssh'?22:23; const r=this.echo(src,ip,4,{proto:'tcp',dport:port,sport:40001}); if(r.c!=='!') return 'unreachable';
    const c=this.devs[tgt].c, L=c.vty, ti=L.ti||['telnet','ssh']; if(!(ti.includes(proto)||ti.includes('all'))) return 'transport';
    if(L.acl){ const a=c.acls[L.acl]; if(a){ let ok=false; for(const e of a.entries){ if(aceMatch(a.type,e,{src:r.pk.src,dst:ip,proto:'tcp',dport:port})){ ok=e.act==='permit'; break; } } if(!ok) return 'acl'; } }
    if(proto==='ssh'){ if(!c.rsa) return 'nokey'; if(L.login!=='local') return 'nologinlocal'; const us=c.users[user]; return us&&us.v===pw?'ok':'auth'; }
    if(!L.login) return 'nologin'; if(L.login==='local'){ const us=c.users[user]; return us&&us.v===pw?'ok':'auth'; } return L.pw&&L.pw.v===pw?'ok':'auth'; }); }

  /* ポートセキュリティ：PC が送ったフレームの MAC を最初のスイッチのアクセスポートで学習する */
  learnMac(pcName){ const pc=this.devs[pcName]; const node='E|'+pcName+'|eth0'; const adj=this.st.adj[node]; if(!adj) return;
    for(const e of adj){ const m=/^S\|([^|]+)\|(\d+)$/.exec(e.to); if(!m) continue; const sw=this.devs[m[1]], o=sw.ifs[e.toPort]; if(!o||!o.ps.on) continue;
      if(o.ps.macs.some(x=>x.mac===pc.eth.mac)) continue;
      if(o.ps.macs.length>=o.ps.max){ o.ps.count++; if(o.ps.viol==='shutdown'){ o.errdis='psecure-violation'; this.log(m[1],`${logStamp()}: %PM-4-ERR_DISABLE: psecure-violation error detected on ${shortIf(e.toPort)}, putting ${shortIf(e.toPort)} in err-disable state`); this.compute(); }
        else if(o.ps.viol==='restrict') this.log(m[1],`${logStamp()}: %PORT_SECURITY-2-PSECURE_VIOLATION: Security violation occurred, caused by MAC address ${pc.eth.mac} on port ${e.toPort}.`); return false; }
      o.ps.macs.push({mac:pc.eth.mac,vlan:+m[2],sticky:o.ps.sticky}); }
    return true; }

  /* ---------- DHCP（サーバ・リレー・スヌーピング） ---------- */
  dhcpRequest(pcName){
    const pc=this.devs[pcName], node='E|'+pcName+'|eth0', dom=this.st.find(node), cands=[];
    if(!this.st.phys[pcName+'|eth0'].line) return {err:'media'};
    for(const name of this.order){ const d=this.devs[name]; if(d.kind!=='router') continue;
      for(const x of this.st.l3[name]){ if(!x.up||x.dom!==dom||x.ip==null) continue; const io=d.ifs[x.ifn];
        const pool=Object.entries(d.c.dhcp.pools).find(([k,p])=>p.net!=null&&and4(x.ip,p.mask)===p.net);
        if(pool) cands.push({server:name,pool:pool[0],gi:x.ip,via:{dev:name,ifn:x.ifn},relay:false});
        for(const h of io.helper){ const hip=v4(h); const r=this.dryRun(()=>{ const pk={fam:4,src:x.ip,dst:hip,ttl:255,proto:'udp',sport:67,dport:67,id:this.pingId++}; const a=this.fwd(name,pk); if(!a.ok) return null; const b=this.fwd(a.dev,{fam:4,src:hip,dst:x.ip,ttl:255,proto:'udp',sport:67,dport:67,id:pk.id}); return b.ok?a.dev:null; });
          if(!r) continue; const sd=this.devs[r]; const pl=Object.entries(sd.c.dhcp.pools).find(([k,p])=>p.net!=null&&and4(x.ip,p.mask)===p.net);
          if(pl) cands.push({server:r,pool:pl[0],gi:x.ip,via:{dev:name,ifn:x.ifn},relay:true}); } } }
    // DHCP スヌーピング：サーバ側からの応答が信頼されないポートに入ると破棄。Option 82 付きの要求はルータ側で破棄される
    for(const c of cands){
      const path=this.l2path('E|'+c.via.dev+'|'+c.via.ifn,node)||[]; let blocked=null, opt82=false;
      for(const s of path){ const m=/^S\|([^|]+)\|(\d+)$/.exec(s.to); if(!m) continue; const sw=this.devs[m[1]], v=+m[2];
        if(!sw.c.snoop.on||!sw.c.snoop.vlans.has(v)) continue; if(sw.c.snoop.opt82) opt82=true;
        const o=sw.ifs[s.inPort]; if(o&&!o.snoopTrust){ blocked={sw:m[1],port:s.inPort}; break; } }
      c.blocked=blocked; c.opt82=opt82&&!this.devs[c.via.dev].ifs[c.via.ifn].trustAll; }
    const ok=cands.find(c=>!c.blocked&&!c.opt82);
    if(!ok) return {err:'timeout',cands};
    const sd=this.devs[ok.server], p=sd.c.dhcp.pools[ok.pool];
    const used=new Set(); this.order.forEach(n=>(this.st.l3[n]||[]).forEach(x=>{ if(x.ip!=null) used.add(x.ip); }));
    const binds=this.rt.bind[ok.server]||(this.rt.bind[ok.server]=[]);
    const mine=binds.find(b=>b.mac===pc.eth.mac&&b.pool===ok.pool);
    let ip=mine?mine.ip:null;
    if(ip==null){ for(let a=p.net+1;a<p.net+inv4(p.mask);a++){ if(used.has(a)) continue; if(sd.c.dhcp.excl.some(([s,e])=>a>=s&&a<=e)) continue; if(binds.some(b=>b.ip===a)) continue; ip=a; break; } }
    if(ip==null) return {err:'exhausted',cands};
    if(!mine) binds.push({ip,mac:pc.eth.mac,pool:ok.pool,ifn:ok.via.ifn});
    const path=this.l2path('E|'+ok.via.dev+'|'+ok.via.ifn,node)||[];
    for(const s of path){ const m=/^S\|([^|]+)\|(\d+)$/.exec(s.to); if(!m) continue; const sw=this.devs[m[1]]; if(!sw.c.snoop.on||!sw.c.snoop.vlans.has(+m[2])) continue;
      const last=path[path.length-1]; const accessPort=path.filter(x=>x.to.startsWith('S|'+m[1]+'|')).pop();
      const port=(this.st.adj['E|'+pcName+'|eth0']||[]).find(e=>e.to===s.to); const bl=this.rt.snoopBind[m[1]]||(this.rt.snoopBind[m[1]]=[]);
      const pp=port?port.toPort:(accessPort?accessPort.outPort:null);
      const i=bl.findIndex(b=>b.mac===pc.eth.mac); const rec={mac:pc.eth.mac,ip,vlan:+m[2],port:pp}; if(i>=0) bl[i]=rec; else bl.push(rec); }
    return {ip,mask:p.mask,gw:p.gw[0]||null,dns:p.dns,server:ok.server,serverIp:ok.relay?null:ok.gi,pool:ok.pool,cands,relay:ok.relay};
  }
}

/* ================= 5. コマンド仕様 ================= */
/* モードの略号
 *  U ユーザEXEC  P 特権EXEC  C グローバル設定  R L3 インタフェース（ルータ・SVI・ループバック・サブインタフェース）
 *  S スイッチの L2 ポート / Port-channel  L ライン  V VLAN  O router ospf  A 名前付き ACL  D DHCP プール
 */
const SPECS=[];
const def=(modes,pat,fn,o={})=>SPECS.push(Object.assign({modes,pat,fn},o));

/* ---- EXEC ---- */
def('UP','enable',x=>x.c.enable());
def('P','disable',x=>{ x.s.mode='user'; });
def('UP','{exit|logout|quit}',x=>x.c.logout());
def('UP','ping <ip>',x=>x.c.ping(x.a[0],4));
def('UP','ping <ip> source <if>',x=>x.c.ping(x.a[0],4,{srcIf:x.a[1]}));
def('UP','ping <ip> source <ip>',x=>x.c.ping(x.a[0],4,{srcIp:x.a[1]}));
def('UP','ping {ipv6 <v6>|<v6>}',x=>x.c.ping(x.a[0],6));
def('UP','traceroute <ip>',x=>x.c.trace(x.a[0]));
def('UP','telnet <ip>',x=>x.c.remote('telnet',x.a[0]));
def('UP','ssh -l <w> <ip>',x=>x.c.remote('ssh',x.a[1],x.a[0]));
def('UP','ssh <ip>',x=>x.c.err('% No user specified nor available for SSH client'));
def('UP','terminal length <n:0-512>',()=>{});
def('UP','show ip interface brief',x=>x.c.showIpIntBr());
def('UP','show interfaces status',x=>x.c.showIntStatus(),{sw:true});
def('UP','show interfaces trunk',x=>x.c.showTrunk(),{sw:true});
def('UP','show interfaces <if> switchport',x=>x.c.showSwitchport(x.a[0]),{sw:true});
def('UP','show interfaces <if>',x=>x.c.showInt(x.a[0]));
def('UP','show vlan [brief]',x=>x.c.showVlan(x.w.includes('brief')),{sw:true});
def('UP','show ip route [{static|ospf|connected}]',x=>x.c.showRoute(x.w[3]));
def('UP','show ipv6 route',x=>x.c.showRoute6());
def('UP','show ipv6 interface brief',x=>x.c.showV6Br());
def('UP','show ip ospf neighbor',x=>x.c.showOspfNb());
def('UP','show ip ospf interface brief',x=>x.c.showOspfIfBr());
def('UP','show ip ospf',x=>x.c.showOspf());
def('UP','show ip protocols',x=>x.c.showProtocols());
def('UP','show {access-lists|ip access-lists}',x=>x.c.showAcl());
def('UP','show ip nat translations',x=>x.c.showNat());
def('UP','show ip dhcp binding',x=>x.c.showDhcpBind());
def('UP','show ip dhcp snooping',x=>x.c.showSnoop(),{sw:true});
def('UP','show ip dhcp snooping binding',x=>x.c.showSnoopBind(),{sw:true});
def('UP','show cdp neighbors',x=>x.c.showCdp());
def('UP','show lldp neighbors',x=>x.c.showLldp());
def('UP','show etherchannel summary',x=>x.c.showEc(),{sw:true});
def('UP','show spanning-tree [vlan <n:1-4094>]',x=>x.c.showStp(x.a[0]),{sw:true});
def('UP','show port-security',x=>x.c.showPs(),{sw:true});
def('UP','show port-security interface <if>',x=>x.c.showPsIf(x.a[0]),{sw:true});
def('UP','show mac address-table',x=>x.c.showMac(),{sw:true});
def('UP','show {arp|ip arp}',x=>x.c.showArp());
def('UP','show ip ssh',x=>x.c.showSsh());
def('UP','show ntp associations',x=>x.c.showNtp());
def('UP','show clock',x=>{ const d=new Date(); x.c.print(`*${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}.${String(d.getMilliseconds()).padStart(3,'0')} UTC ${d.toUTCString().slice(0,3)} ${d.toUTCString().slice(8,11)} ${d.getDate()} ${d.getFullYear()}`); });
def('UP','show version',x=>x.c.showVersion());
def('P','show running-config',x=>x.c.page(x.c.runCfg()),{run:true});
def('P','show running-config interface <if>',x=>x.c.showRunIf(x.a[0]));
def('P','show startup-config',x=>{ const s=x.d.saved; if(!s) x.c.print('startup-config is not present'); else x.c.page(`Using ${s.length} out of 33554432 bytes\n${s}`); });
def('P','configure terminal',x=>{ x.c.print('Enter configuration commands, one per line.  End with CNTL/Z.'); x.s.mode='config'; });
def('P','copy running-config startup-config',x=>x.c.ask('Destination filename [startup-config]? ',()=>x.c.save()));
def('P','write [memory]',x=>x.c.save());
def('P','clear ip ospf process',x=>x.c.ask('Reset ALL OSPF processes? [no]: ',v=>{ if(/^y/i.test(v.trim())&&x.d.c.ospf){ x.d.c.ospf.rid=null; x.c.net.compute(); } }));
def('P','clear ip nat translation *',x=>{ x.c.net.rt.nat[x.d.name]=[]; });
def('P','clear arp-cache',x=>{ x.c.net.rt.arp[x.d.name]={}; });

/* ---- グローバル設定 ---- */
def('C','hostname <w>',x=>{ if(!/^[A-Za-z][A-Za-z0-9-]*$/.test(x.a[0])) return x.c.err('% Hostname contains one or more illegal characters.'); x.d.c.hostname=x.a[0]; });
def('C','no hostname',x=>{ x.d.c.hostname=x.d.kind==='switch'?'Switch':'Router'; });
def('C','enable secret <rest>',x=>{ const v=x.c.pwArg(x.a[0]); if(v!=null) x.d.c.secret={v,h:fakeHash(v,'5')}; });
def('C','enable password <rest>',x=>{ const v=x.c.pwArg(x.a[0]); if(v!=null) x.d.c.enpw={v}; });
def('C','no enable {secret|password}',x=>{ if(x.w[2]==='secret') x.d.c.secret=null; else x.d.c.enpw=null; });
def('C','service password-encryption',x=>{ x.d.c.spe=true; });
def('C','no service password-encryption',x=>{ x.d.c.spe=false; });
def('C','{ip domain-lookup|ip domain lookup}',x=>{ x.d.c.lookup=true; });
def('C','no {ip domain-lookup|ip domain lookup}',x=>{ x.d.c.lookup=false; });
def('C','{ip domain name <w>|ip domain-name <w>}',x=>{ x.d.c.domain=x.a[0]; });
def('C','no {ip domain name|ip domain-name} [<w>]',x=>{ x.d.c.domain=null; });
def('C','username <w> [privilege <n:0-15>] {secret|password} <rest>',x=>{ const name=x.a[0], prv=x.w.includes('privilege')?x.a[1]:1, v=x.c.pwArg(x.a[x.a.length-1]); if(v==null) return;
  x.d.c.users[name]={priv:prv,type:x.w.includes('secret')?'secret':'password',v,h:fakeHash(v,'5')}; });
def('C','no username <w>',x=>{ delete x.d.c.users[x.a[0]]; });
def('C','crypto key generate rsa [general-keys] [modulus <n:360-4096>]',x=>x.c.genRsa(x.a[0]));
def('C','crypto key zeroize rsa',x=>{ x.d.c.rsa=null; });
def('C','ip ssh version {1|2}',x=>{ x.d.c.sshVer=+x.w[3]; });
def('C','no ip ssh version',x=>{ x.d.c.sshVer=null; });
def('C','banner motd <rest>',x=>x.c.banner(x.a[0]));
def('C','no banner motd',x=>{ x.d.c.banner=null; });
def('C','interface <if>',x=>x.c.enterIf(x.a[0]));
def('C','interface range <rest>',x=>x.c.enterRange(x.a[0]));
def('C','no interface <if>',x=>x.c.noIf(x.a[0]));
def('C','line console <n:0-0>',x=>{ x.s.mode='line'; x.s.sub={lines:['con']}; });
def('C','line vty <n:0-15> [<n:0-15>]',x=>{ const s=x.a[0], e=x.a[1]!=null?x.a[1]:s; if(e<s) return x.c.err('%Invalid line range'); const L=[]; if(s<=4) L.push('vty'); if(e>4){ L.push('vty2'); if(!x.d.c.vty2) x.d.c.vty2=newLine(); } x.s.mode='line'; x.s.sub={lines:L}; });
def('C','vlan <vl>',x=>{ if(x.d.kind!=='switch') return x.c.bad(); const vs=vlist(x.a[0]); if(vs.some(v=>v>=1002&&v<=1005)) return x.c.err('Default VLAN '+vs.find(v=>v>=1002&&v<=1005)+' may not have its name changed.');
  vs.forEach(v=>{ if(!x.d.c.vlans.has(v)) x.d.c.vlans.set(v,'VLAN'+String(v).padStart(4,'0')); }); x.s.mode='vlan'; x.s.sub={vlans:vs}; });
def('C','no vlan <vl>',x=>{ if(x.d.kind!=='switch') return x.c.bad(); vlist(x.a[0]).forEach(v=>{ if(v===1) x.c.err('%Default VLAN 1 may not be deleted.'); else x.d.c.vlans.delete(v); }); });
def('C','ip route <ip> <ip> {<ip>|<if>|<if> <ip>} [<n:1-255>]',x=>x.c.ipRoute(x,false));
def('C','no ip route <ip> <ip> [{<ip>|<if>|<if> <ip>}] [<n:1-255>]',x=>x.c.ipRoute(x,true));
def('C','ipv6 unicast-routing',x=>{ if(x.d.kind!=='router') return x.c.bad(); x.d.c.v6routing=true; });
def('C','no ipv6 unicast-routing',x=>{ x.d.c.v6routing=false; });
def('C','ipv6 route <v6p> {<v6>|<if>|<if> <v6>} [<n:1-255>]',x=>x.c.ipv6Route(x,false));
def('C','no ipv6 route <v6p> [{<v6>|<if>|<if> <v6>}] [<n:1-255>]',x=>x.c.ipv6Route(x,true));
def('C','router ospf <n:1-65535>',x=>x.c.routerOspf(x.a[0]));
def('C','no router ospf <n:1-65535>',x=>{ const o=x.d.c.ospf; if(o&&o.pid===x.a[0]) x.d.c.ospf=null; });
def('C','access-list <n:1-2699> <rest>',x=>x.c.numberedAcl(x.a[0],x.a[1]));
def('C','no access-list <n:1-2699>',x=>{ delete x.d.c.acls[String(x.a[0])]; });
def('C','ip access-list {standard|extended} <w>',x=>x.c.namedAcl(x.w[2],x.a[0]));
def('C','no ip access-list {standard|extended} <w>',x=>{ delete x.d.c.acls[x.a[0]]; });
def('C','ip nat inside source list <w> interface <if> [overload]',x=>x.c.natRule({type:'if',list:x.a[0],ifn:x.a[1],overload:x.w.includes('overload')}));
def('C','ip nat inside source list <w> pool <w> [overload]',x=>x.c.natRule({type:'pool',list:x.a[0],pool:x.a[1],overload:x.w.includes('overload')}));
def('C','ip nat inside source static <ip> <ip>',x=>x.c.natRule({type:'static',local:x.a[0],global:x.a[1]}));
def('C','no ip nat inside source {list <w> interface <if>|list <w> pool <w>} [overload]',x=>{ x.d.c.nat.rules=x.d.c.nat.rules.filter(r=>!(r.list===x.a[0]&&r.type!=='static')); });
def('C','no ip nat inside source static <ip> <ip>',x=>{ x.d.c.nat.rules=x.d.c.nat.rules.filter(r=>!(r.type==='static'&&r.local===x.a[0])); });
def('C','ip nat pool <w> <ip> <ip> {netmask <ip>|prefix-length <n:1-32>}',x=>{ if(x.d.kind!=='router') return x.c.bad(); const mask=x.w.includes('netmask')?x.a[3]:f4(len2m(x.a[3])); x.d.c.nat.pools[x.a[0]]={start:x.a[1],end:x.a[2],mask}; });
def('C','no ip nat pool <w>',x=>{ delete x.d.c.nat.pools[x.a[0]]; });
def('C','ip dhcp excluded-address <ip> [<ip>]',x=>{ const s=v4(x.a[0]), e=x.a[1]?v4(x.a[1]):s; x.d.c.dhcp.excl.push([s,e]); });
def('C','no ip dhcp excluded-address <ip> [<ip>]',x=>{ const s=v4(x.a[0]); x.d.c.dhcp.excl=x.d.c.dhcp.excl.filter(r=>r[0]!==s); });
def('C','ip dhcp pool <w>',x=>{ if(x.d.kind!=='router') return x.c.bad(); const p=x.d.c.dhcp.pools; if(!p[x.a[0]]) p[x.a[0]]={net:null,mask:null,gw:[],dns:[],domain:null,lease:null}; x.s.mode='dhcp'; x.s.sub={pool:x.a[0]}; });
def('C','no ip dhcp pool <w>',x=>{ delete x.d.c.dhcp.pools[x.a[0]]; });
def('C','ip dhcp snooping',x=>{ if(x.d.kind!=='switch') return x.c.bad(); x.d.c.snoop.on=true; });
def('C','no ip dhcp snooping',x=>{ x.d.c.snoop.on=false; });
def('C','ip dhcp snooping vlan <vl>',x=>{ if(x.d.kind!=='switch') return x.c.bad(); vlist(x.a[0]).forEach(v=>x.d.c.snoop.vlans.add(v)); });
def('C','no ip dhcp snooping vlan <vl>',x=>{ vlist(x.a[0]).forEach(v=>x.d.c.snoop.vlans.delete(v)); });
def('C','ip dhcp snooping information option',x=>{ x.d.c.snoop.opt82=true; });
def('C','no ip dhcp snooping information option',x=>{ if(x.d.kind!=='switch') return x.c.bad(); x.d.c.snoop.opt82=false; });
def('C','ip arp inspection vlan <vl>',x=>{ if(x.d.kind!=='switch') return x.c.bad(); vlist(x.a[0]).forEach(v=>x.d.c.dai.add(v)); });
def('C','no ip arp inspection vlan <vl>',x=>{ vlist(x.a[0]).forEach(v=>x.d.c.dai.delete(v)); });
def('C','spanning-tree mode {pvst|rapid-pvst|mst}',x=>{ if(x.d.kind!=='switch') return x.c.bad(); if(x.w[2]==='mst') return x.c.note('% このドリルでは MST は扱いません'); x.d.c.stp.mode=x.w[2]; });
def('C','spanning-tree vlan <vl> root {primary|secondary}',x=>{ if(x.d.kind!=='switch') return x.c.bad(); vlist(x.a[0]).forEach(v=>x.d.c.stp.prio[v]=x.w[3]==='primary'?24576:28672); });
def('C','spanning-tree vlan <vl> priority <n:0-61440>',x=>{ if(x.d.kind!=='switch') return x.c.bad(); const p=x.a[1]; if(p%4096){ x.c.print('% Bridge Priority must be in increments of 4096.\n% Allowed values are:\n  0     4096  8192  12288 16384 20480 24576 28672\n  32768 36864 40960 45056 49152 53248 57344 61440'); return; } vlist(x.a[0]).forEach(v=>x.d.c.stp.prio[v]=p); });
def('C','no spanning-tree vlan <vl> [{priority|root}]',x=>{ vlist(x.a[0]).forEach(v=>delete x.d.c.stp.prio[v]); });
def('C','spanning-tree portfast [edge] default',x=>{ if(x.d.kind!=='switch') return x.c.bad(); x.d.c.stp.pfDefault=true; x.c.portfastWarn(true); });
def('C','no spanning-tree portfast [edge] default',x=>{ x.d.c.stp.pfDefault=false; });
def('C','spanning-tree portfast [edge] bpduguard default',x=>{ if(x.d.kind!=='switch') return x.c.bad(); x.d.c.stp.bpduDefault=true; });
def('C','no spanning-tree portfast [edge] bpduguard default',x=>{ x.d.c.stp.bpduDefault=false; });
def('C','ntp server <ip>',x=>{ if(!x.d.c.ntp.includes(x.a[0])) x.d.c.ntp.push(x.a[0]); });
def('C','no ntp server <ip>',x=>{ x.d.c.ntp=x.d.c.ntp.filter(s=>s!==x.a[0]); });
def('C','ntp master [<n:1-15>]',x=>{ x.d.c.ntpMaster=x.a[0]||8; });
def('C','no ntp master',x=>{ x.d.c.ntpMaster=null; });
def('C','{logging host <ip>|logging <ip>}',x=>{ if(!x.d.c.logHosts.includes(x.a[0])) x.d.c.logHosts.push(x.a[0]); });
def('C','no {logging host <ip>|logging <ip>}',x=>{ x.d.c.logHosts=x.d.c.logHosts.filter(s=>s!==x.a[0]); });
def('C','logging trap {<n:0-7>|emergencies|alerts|critical|errors|warnings|notifications|informational|debugging}',x=>{ x.d.c.logTrap=x.a.length?LV[x.a[0]]:x.w[2]; });
def('C','no logging trap',x=>{ x.d.c.logTrap=null; });
def('C','cdp run',x=>{ x.d.c.cdp=true; });
def('C','no cdp run',x=>{ x.d.c.cdp=false; });
def('C','lldp run',x=>{ x.d.c.lldp=true; });
def('C','no lldp run',x=>{ x.d.c.lldp=false; });
def('C','snmp-server community <w> {ro|rw} [<w>]',x=>{ x.d.c.snmp=x.d.c.snmp.filter(s=>s.name!==x.a[0]); x.d.c.snmp.push({name:x.a[0],rw:x.w[2].toUpperCase(),acl:x.a[1]||null}); });
def('C','no snmp-server community <w>',x=>{ x.d.c.snmp=x.d.c.snmp.filter(s=>s.name!==x.a[0]); });
def('C','ip default-gateway <ip>',x=>{ if(x.d.kind!=='switch') return x.c.bad(); x.d.c.defgw=x.a[0]; });
def('C','no ip default-gateway',x=>{ x.d.c.defgw=null; });

/* ---- 設定モード共通 ---- */
def('CRSLVOAD','end',x=>x.c.cfgEnd());
def('C','exit',x=>x.c.cfgEnd());
def('RSLVOAD','exit',x=>{ x.s.mode='config'; x.s.sub={}; });

/* ---- インタフェース（L3） ---- */
const forIfs=fn=>x=>x.ifs.forEach(o=>fn(o,x));
def('RS','description <rest>',forIfs((o,x)=>{ o.desc=x.a[0].slice(0,200); }));
def('RS','no description [<rest>]',forIfs(o=>{ o.desc=null; }));
def('RS','shutdown',forIfs(o=>{ o.shut=true; }));
def('RS','no shutdown',forIfs(o=>{ o.shut=false; o.errdis=null; }));
def('R','ip address <ip> <ip>',x=>x.c.ipAddr(x.a[0],x.a[1]));
def('R','ip address dhcp',forIfs(o=>{ o.dhcp=true; o.ip=null; o.mask=null; }));
def('R','no ip address [<rest>]',forIfs(o=>{ o.ip=null; o.mask=null; o.dhcp=false; }));
def('R','ipv6 address <v6p> [eui-64]',x=>x.c.ipv6Addr(x.a[0],x.w.includes('eui-64')));
def('R','ipv6 address <v6> link-local',x=>{ x.ifs.forEach(o=>{ const a=v6(x.a[0]); if(!isLL(a)) return x.c.err('% Invalid link-local address'); o.ll=a; }); });
def('R','ipv6 enable',forIfs(o=>{ o.v6en=true; }));
def('R','no ipv6 address [<rest>]',forIfs(o=>{ o.v6=[]; o.ll=null; }));
def('R','ip helper-address <ip>',forIfs((o,x)=>{ if(!o.helper.includes(x.a[0])) o.helper.push(x.a[0]); }));
def('R','no ip helper-address [<ip>]',forIfs((o,x)=>{ o.helper=x.a[0]?o.helper.filter(h=>h!==x.a[0]):[]; }));
def('R','ip nat {inside|outside}',x=>{ if(x.d.kind!=='router') return x.c.bad(); x.ifs.forEach(o=>{ o.nat=x.w[2]; }); });
def('R','no ip nat {inside|outside}',forIfs(o=>{ o.nat=null; }));
def('R','ip access-group <w> {in|out}',x=>{ if(x.d.kind!=='router') return x.c.bad(); x.ifs.forEach(o=>{ o.acl[x.w[2]]=x.a[0]; }); });
def('R','no ip access-group [<w>] {in|out}',x=>{ x.ifs.forEach(o=>{ o.acl[x.w[x.w.length-1]]=null; }); });
def('R','ip ospf <n:1-65535> area {<n:0-4294967295>|<ip>}',x=>{ if(x.d.kind!=='router') return x.c.bad(); const ar=typeof x.a[1]==='number'?x.a[1]:v4(x.a[1]); x.ifs.forEach(o=>{ o.ospf.pid=x.a[0]; o.ospf.area=ar; }); if(!x.d.c.ospf) x.c.routerOspf(x.a[0],true); });
def('R','no ip ospf <n:1-65535> area [<rest>]',forIfs(o=>{ o.ospf.pid=null; o.ospf.area=null; }));
def('R','ip ospf cost <n:1-65535>',forIfs((o,x)=>{ o.ospf.cost=x.a[0]; }));
def('R','no ip ospf cost [<n:1-65535>]',forIfs(o=>{ o.ospf.cost=null; }));
def('R','ip ospf priority <n:0-255>',forIfs((o,x)=>{ o.ospf.prio=x.a[0]; }));
def('R','no ip ospf priority [<n:0-255>]',forIfs(o=>{ o.ospf.prio=1; }));
def('R','ip ospf network {point-to-point|broadcast}',forIfs((o,x)=>{ o.ospf.net=x.w[3]==='broadcast'?null:'point-to-point'; }));
def('R','no ip ospf network [<rest>]',forIfs(o=>{ o.ospf.net=null; }));
def('R','ip ospf hello-interval <n:1-65535>',forIfs((o,x)=>{ o.ospf.hello=x.a[0]; o.ospf.dead=x.a[0]*4; }));
def('R','ip ospf dead-interval <n:1-65535>',forIfs((o,x)=>{ o.ospf.dead=x.a[0]; }));
def('R','no ip ospf {hello-interval|dead-interval} [<n:1-65535>]',forIfs(o=>{ o.ospf.hello=10; o.ospf.dead=40; }));
def('R','ip dhcp relay information trust-all',forIfs(o=>{ o.trustAll=true; }));
def('R','no ip dhcp relay information trust-all',forIfs(o=>{ o.trustAll=false; }));
def('R','encapsulation dot1q <n:1-4094> [native]',x=>{ const o=x.ifs[0]; if(o.sub==null){ x.c.bad(); return; } o.encap={vlan:x.a[0],native:x.w.includes('native')}; });
def('R','no encapsulation dot1q [<rest>]',forIfs(o=>{ o.encap=null; }));
def('RS','duplex {auto|full|half}',x=>{ if(x.ifs.some(o=>!o.phys)) return x.c.bad(); x.ifs.forEach(o=>{ o.duplex=x.w[1]; }); });
def('RS','speed {10|100|1000|auto}',x=>{ if(x.ifs.some(o=>!o.phys)) return x.c.bad(); const sp=x.w[1]; if(sp==='1000'&&x.ifs.some(o=>o.name.startsWith('Fast'))) return x.c.bad(); x.ifs.forEach(o=>{ o.speed=sp; }); });
def('RS','no {duplex|speed}',x=>{ x.ifs.forEach(o=>{ o[x.w[1]]='auto'; }); });
def('RS','cdp enable',forIfs(o=>{ o.cdp=true; }));
def('RS','no cdp enable',forIfs(o=>{ o.cdp=false; }));
def('RS','lldp {transmit|receive}',()=>{});
def('RS','no lldp {transmit|receive}',()=>{});

/* ---- インタフェース（スイッチの L2 ポート） ---- */
def('S','switchport mode {access|trunk}',forIfs((o,x)=>{ o.sw.mode=x.w[2]; }));
def('S','switchport mode dynamic {auto|desirable}',forIfs((o,x)=>{ o.sw.mode=x.w[3]; }));
def('S','no switchport mode',forIfs(o=>{ o.sw.mode='auto'; }));
def('S','switchport access vlan <n:1-4094>',x=>x.c.accessVlan(x.a[0],'access'));
def('S','no switchport access vlan [<n:1-4094>]',forIfs(o=>{ o.sw.access=1; }));
def('S','switchport voice vlan <n:1-4094>',x=>x.c.accessVlan(x.a[0],'voice'));
def('S','no switchport voice vlan [<n:1-4094>]',forIfs(o=>{ o.sw.voice=null; }));
def('S','switchport trunk native vlan <n:1-4094>',forIfs((o,x)=>{ o.sw.native=x.a[0]; }));
def('S','no switchport trunk native vlan [<n:1-4094>]',forIfs(o=>{ o.sw.native=1; }));
def('S','switchport trunk allowed vlan <rest>',x=>x.c.allowed(x.a[0]));
def('S','no switchport trunk allowed vlan',forIfs(o=>{ o.sw.allowed=null; }));
def('S','switchport trunk encapsulation <rest>',x=>x.c.note('% このスイッチ（Catalyst 2960）は 802.1Q しか扱えないため、このコマンドはありません（3560 などの L3 スイッチでは必要）'));
def('S','switchport nonegotiate',forIfs(o=>{ o.sw.nonego=true; }));
def('S','no switchport nonegotiate',forIfs(o=>{ o.sw.nonego=false; }));
def('S','switchport port-security',x=>x.c.portSec(o=>{ o.ps.on=true; }));
def('S','no switchport port-security',forIfs(o=>{ o.ps.on=false; }));
def('S','switchport port-security maximum <n:1-132>',x=>x.c.portSec(o=>{ o.ps.max=x.a[0]; },true));
def('S','no switchport port-security maximum [<n:1-132>]',forIfs(o=>{ o.ps.max=1; }));
def('S','switchport port-security violation {protect|restrict|shutdown}',x=>x.c.portSec(o=>{ o.ps.viol=x.w[3]; },true));
def('S','no switchport port-security violation [<w>]',forIfs(o=>{ o.ps.viol='shutdown'; }));
def('S','switchport port-security mac-address sticky',x=>x.c.portSec(o=>{ o.ps.sticky=true; o.ps.macs.forEach(m=>m.sticky=true); },true));
def('S','no switchport port-security mac-address sticky',forIfs(o=>{ o.ps.sticky=false; o.ps.macs=o.ps.macs.filter(m=>!m.sticky); }));
def('S','switchport port-security mac-address <mac>',x=>x.c.portSec(o=>{ if(!o.ps.macs.some(m=>m.mac===x.a[0])) o.ps.macs.push({mac:x.a[0],vlan:o.sw.access,sticky:false,stat:true}); },true));
def('S','spanning-tree portfast [edge]',x=>{ x.ifs.forEach(o=>{ o.stp.portfast=true; }); x.c.portfastWarn(false); });
def('S','no spanning-tree portfast',forIfs(o=>{ o.stp.portfast=false; }));
def('S','spanning-tree bpduguard {enable|disable}',forIfs((o,x)=>{ o.stp.bpdu=x.w[2]; }));
def('S','no spanning-tree bpduguard',forIfs(o=>{ o.stp.bpdu=null; }));
def('S','spanning-tree guard {root|loop|none}',forIfs((o,x)=>{ o.stp.guard=x.w[2]==='none'?null:x.w[2]; }));
def('S','no spanning-tree guard [<w>]',forIfs(o=>{ o.stp.guard=null; }));
def('S','channel-group <n:1-48> mode {active|passive|on|desirable|auto}',x=>x.c.channel(x.a[0],x.w[2]));
def('S','no channel-group',forIfs(o=>{ o.chan=null; }));
def('S','ip dhcp snooping trust',forIfs(o=>{ o.snoopTrust=true; }));
def('S','no ip dhcp snooping trust',forIfs(o=>{ o.snoopTrust=false; }));
def('S','ip arp inspection trust',forIfs(o=>{ o.arpTrust=true; }));
def('S','no ip arp inspection trust',forIfs(o=>{ o.arpTrust=false; }));

/* ---- ライン ---- */
const forLines=fn=>x=>x.c.lineTargets().forEach(t=>fn(t,x));
def('L','password <rest>',x=>{ const v=x.c.pwArg(x.a[0]); if(v!=null) x.c.lineTargets().forEach(t=>{ t.pw={v}; }); });
def('L','no password',forLines(t=>{ t.pw=null; }));
def('L','login',x=>x.c.lineLogin());
def('L','login local',forLines(t=>{ t.login='local'; }));
def('L','no login',forLines(t=>{ t.login=false; }));
def('L','transport input <rest>',x=>x.c.transport(x.a[0]));
def('L','no transport input [<rest>]',forLines(t=>{ t.ti=null; }));
def('L','exec-timeout <n:0-35791> [<n:0-2147483>]',forLines((t,x)=>{ t.et=[x.a[0],x.a[1]||0]; }));
def('L','no exec-timeout',forLines(t=>{ t.et=null; }));
def('L','logging synchronous',forLines(t=>{ t.ls=true; }));
def('L','no logging synchronous',forLines(t=>{ t.ls=false; }));
def('L','access-class <w> in',forLines((t,x)=>{ t.acl=x.a[0]; }));
def('L','no access-class <w> in',forLines(t=>{ t.acl=null; }));

/* ---- VLAN ---- */
def('V','name <w>',x=>{ x.s.sub.vlans.forEach(v=>x.d.c.vlans.set(v,x.a[0])); });
def('V','no name',x=>{ x.s.sub.vlans.forEach(v=>x.d.c.vlans.set(v,'VLAN'+String(v).padStart(4,'0'))); });

/* ---- router ospf ---- */
def('O','router-id <ip>',x=>x.c.routerId(x.a[0]));
def('O','no router-id',x=>{ x.d.c.ospf.cfgRid=null; });
def('O','network <ip> <ip> area {<n:0-4294967295>|<ip>}',x=>{ const o=x.d.c.ospf, ar=typeof x.a[2]==='number'?x.a[2]:v4(x.a[2]); const w=v4(x.a[1]), net=and4(v4(x.a[0]),inv4(w));
  if(!o.nets.some(n=>n.net===net&&n.w===w)) o.nets.push({net,w,area:ar,raw:`${f4(net)} ${f4(w)} area ${x.a[2]}`}); });
def('O','no network <ip> <ip> area {<n:0-4294967295>|<ip>}',x=>{ const o=x.d.c.ospf, w=v4(x.a[1]), net=and4(v4(x.a[0]),inv4(w)); o.nets=o.nets.filter(n=>!(n.net===net&&n.w===w)); });
def('O','passive-interface <if>',x=>{ const o=x.d.c.ospf; if(!x.d.ifs[x.a[0]]) return x.c.bad(); if(o.pdef) o.nopassive.delete(x.a[0]); else o.passive.add(x.a[0]); });
def('O','no passive-interface <if>',x=>{ const o=x.d.c.ospf; if(o.pdef) o.nopassive.add(x.a[0]); else o.passive.delete(x.a[0]); });
def('O','passive-interface default',x=>{ const o=x.d.c.ospf; o.pdef=true; o.nopassive=new Set(); });
def('O','no passive-interface default',x=>{ const o=x.d.c.ospf; o.pdef=false; o.passive=new Set(); });
def('O','default-information originate [always]',x=>{ x.d.c.ospf.defo={always:x.w.includes('always')}; });
def('O','no default-information originate',x=>{ x.d.c.ospf.defo=null; });
def('O','auto-cost reference-bandwidth <n:1-4294967>',x=>{ x.d.c.ospf.refbw=x.a[0]; x.c.print('% OSPF: Reference bandwidth is changed.\n        Please ensure reference bandwidth is consistent across all routers.'); });
def('O','no auto-cost reference-bandwidth',x=>{ x.d.c.ospf.refbw=100; });

/* ---- 名前付き ACL ---- */
def('A','[<n:1-2147483647>] {permit|deny} <rest>',x=>x.c.aclEntry(x));
def('A','remark <rest>',x=>{ const a=x.d.c.acls[x.s.sub.acl]; a.entries.push({seq:x.c.nextSeq(a),remark:x.a[0],m:0}); });
def('A','no <n:1-2147483647>',x=>{ const a=x.d.c.acls[x.s.sub.acl]; a.entries=a.entries.filter(e=>e.seq!==x.a[0]); });

/* ---- DHCP プール ---- */
const pool=x=>x.d.c.dhcp.pools[x.s.sub.pool];
def('D','network <ip> <ip>',x=>{ const m=v4(x.a[1]); if(m2len(m)<0) return x.c.err('% Invalid network mask'); pool(x).net=and4(v4(x.a[0]),m); pool(x).mask=m; });
def('D','no network',x=>{ pool(x).net=null; pool(x).mask=null; });
def('D','default-router <ip> [<ip>]',x=>{ pool(x).gw=x.a.slice(); });
def('D','no default-router',x=>{ pool(x).gw=[]; });
def('D','dns-server <ip> [<ip>]',x=>{ pool(x).dns=x.a.slice(); });
def('D','no dns-server',x=>{ pool(x).dns=[]; });
def('D','domain-name <w>',x=>{ pool(x).domain=x.a[0]; });
def('D','lease <rest>',x=>{ pool(x).lease=x.a[0]; });

/* 仕様 → 木（モードごと）。no 系も通常の仕様として登録している */
const TREE={}; const MODE_KEYS={U:'user',P:'priv',C:'config',R:'ifR',S:'ifS',L:'line',V:'vlan',O:'router',A:'acl',D:'dhcp'};
for(const k of Object.values(MODE_KEYS)) TREE[k]=gnode();
for(const sp of SPECS){ for(const ch of sp.modes){ const t=TREE[MODE_KEYS[ch]]; for(const toks of gexpand(gparse(gtok(sp.pat)))) ginsert(t,toks,sp); } }

/* ================= 6. コンソール ================= */
const PROMPTS={user:'>',priv:'#',config:'(config)#',if:'(config-if)#',subif:'(config-subif)#',range:'(config-if-range)#',line:'(config-line)#',vlan:'(config-vlan)#',router:'(config-router)#',std:'(config-std-nacl)#',ext:'(config-ext-nacl)#',dhcp:'(dhcp-config)#'};
class Con{
  constructor(net,dev,term,strictFn){ this.net=net; this.home=dev; this.t=term; term.sim=this; this.strictFn=strictFn||(()=>false); this.timers=[]; this.onAfter=null; net.cons[dev.name]=this; this.reset(); }
  reset(){ this.timers.forEach(clearTimeout); this.timers=[]; this.sess=[{d:this.home,mode:'user',sub:{}}]; this.pending=null; this.busy=false; this.booting=false; this.moreQ=null; this.stats={cmds:0,errs:0}; this.lastRun=false; this.t.clear(); this.refresh(); }
  get s(){ return this.sess[this.sess.length-1]; }
  get d(){ return this.s.d; }
  /* 課題の初期設定を流し込む（画面には残さない）。失敗した行は開発者ツールのコンソールに出す */
  script(lines){ const s=this.s; s.mode='config'; s.sub={}; this.scripting=true;
    for(const l of lines){ this._pr=this.prompt(); const before=this.stats.errs; this.exec(l,this._pr); if(this.stats.errs>before) console.warn(`[${this.home.name}] 初期設定の失敗: ${l}`); this.pending=null; }
    this.scripting=false; s.mode='user'; s.sub={}; this.t.clear(); this.stats={cmds:0,errs:0}; this.refresh(); }
  strict(){ return !!this.strictFn(); }
  later(fn,ms){ const id=setTimeout(()=>{ this.timers=this.timers.filter(x=>x!==id); fn(); },ms); this.timers.push(id); }
  prompt(){ return this.d.c.hostname+PROMPTS[this.s.mode]; }
  refresh(){ const t=this.t; if(this.busy){ t.setPrompt(''); t.setMask(false); t.setBusy(true); return; } t.setBusy(false);
    if(this.pending){ t.setPrompt(this.pending.prompt); t.setMask(!!this.pending.mask); } else { t.setPrompt(this.prompt()); t.setMask(false); } }
  after(){ this.refresh(); if(this.onAfter) this.onAfter(this); }
  print(s,c){ this.t.print(s,c); }
  note(s){ this.t.print(s,'note'); this.stats.errs++; }
  err(s){ this.t.print(s,'err'); this.stats.errs++; }
  logMsg(s){ this.t.print(s,'log'); }
  ask(prompt,fn,o={}){ this.pending=Object.assign({prompt,fn},o); }
  page(text){ this.t.printLines(text.split('\n')); }
  submit(raw){
    if(this.busy) return;
    const p=this.pending;
    if(p){ this.pending=null; this.print(p.prompt+(p.mask?'':raw)); p.fn(raw); this.net.compute(); this.after(); return; }
    const pr=this.prompt(); this.print(pr+raw);
    if(raw.trim()){ this.stats.cmds++; this.lastRun=false; this.exec(raw,pr); this.net.compute(); }
    this.after();
  }
  treeOf(mode){ if(mode==='if'||mode==='subif'||mode==='range'){ const t=this.targets(); return t.some(o=>this.d.kind==='switch'&&!o.name.startsWith('Vlan')&&!o.name.startsWith('Loopback'))?'ifS':'ifR'; }
    if(mode==='std'||mode==='ext') return 'acl'; return mode; }
  exec(raw,pr){
    const line=raw.replace(/\s+$/,''); this._pr=pr; this._line=line;
    if(/\?$/.test(line)) return this.note('% このドリルでは ? ヘルプは使えません（実機では使えます）');
    const strict=this.strict(), s=this.s, inCfg=!['user','priv'].includes(s.mode); let m;
    if(inCfg&&(m=/^(\s*do)(\s+(\S.*))?$/i.exec(line))){
      if(!m[3]) return this.err('% Incomplete command.');
      const off=line.length-m[3].length; const r=gline(TREE.priv,m[3],strict);
      if(r.err){ if(r.pos!=null) r.pos+=off; return this.rep(r); }
      return this.run(r,line,true); }
    let r=gline(TREE[this.treeOf(s.mode)],line,strict);
    if(r.err&&inCfg&&s.mode!=='config'){ const r2=gline(TREE.config,line,strict); if(!r2.err){ s.mode='config'; s.sub={}; r=r2; } }
    if(r.err&&s.mode==='user'){ const r3=gline(TREE.priv,line,strict); if(!r3.err&&r3.spec.modes.includes('P')&&!r3.spec.modes.includes('U')){ r={err:'invalid',pos:tokenize(line)[0].i}; } }
    if(r.err){ if(!inCfg&&r.err==='invalid'&&r.pos===0){ const toks=tokenize(line); if(toks.length===1) return this.lookup(toks[0].s); } return this.rep(r); }
    this.run(r,line,false);
  }
  run(r,line,viaDo){
    const sp=r.spec; if(sp.sw&&this.d.kind!=='switch') return this.rep({err:'invalid',pos:tokenize(line).find(t=>t.s.toLowerCase()!=='do'&&t.s.toLowerCase()!=='show').i});
    if(viaDo&&!['P','UP'].includes(sp.modes)) return this.rep({err:'invalid',pos:0});
    if(sp.run) this.lastRun=true;
    try{ sp.fn({c:this,d:this.d,s:this.s,w:r.w,a:r.a,line,ifs:this.targets()}); }
    catch(e){ console.error(e); this.err('% （ドリル内部のエラー）'+e.message); }
  }
  bad(){ this.rep({err:'invalid',pos:(tokenize(this._line||'')[0]||{i:0}).i}); }
  rep(r){ const pr=this._pr||this.prompt();
    if(r.pos!=null&&['invalid','abbrev'].includes(r.err)) this.print(' '.repeat(pr.length+r.pos)+'^','err');
    if(r.err==='invalid') this.err("% Invalid input detected at '^' marker.");
    else if(r.err==='ambiguous') this.err(`% Ambiguous command:  "${(this._line||'').trim()}"`);
    else if(r.err==='incomplete') this.err('% Incomplete command.');
    else if(r.err==='abbrev') this.note(`% 省略形禁止モード: ${r.full} と最後まで入力してください`); }
  lookup(tok){
    if(!this.d.c.lookup){ this.err('% Unknown command or computer name, or unable to find computer address'); return; }
    this.print(`Translating "${tok}"...domain server (255.255.255.255)`); this.busy=true;
    this.later(()=>{ this.busy=false; this.err('% Unknown command or computer name, or unable to find computer address'); this.after(); },1800); }
  ctrlZ(){ if(this.busy||this.pending||['user','priv'].includes(this.s.mode)) return; this.print(this.prompt()+'^Z'); this.cfgEnd(); this.after(); }
  ctrlC(){ if(this.busy) return; if(this.pending){ const p=this.pending; this.pending=null; this.print(p.prompt+'^C'); this.after(); return; } this.print(this.prompt()+'^C'); this.after(); }
  skipBoot(){}
  moreKey(){}
  cfgEnd(){ this.s.mode='priv'; this.s.sub={}; if(this.sess.length===1) this.print(`${logStamp()}: %SYS-5-CONFIG_I: Configured from console by console`,'log'); }
  complete(text){ if(this.pending||this.busy) return null; let tree=TREE[this.treeOf(this.s.mode)], base=text, off='', m;
    if(!['user','priv'].includes(this.s.mode)&&(m=/^(\s*do\s+)(.*)$/i.exec(text))){ tree=TREE.priv; off=m[1]; base=m[2]; }
    const r=gcomplete(tree,base); if(r==null&&!['user','priv','config'].includes(this.s.mode)&&!off){ const r2=gcomplete(TREE.config,base); return r2==null?null:r2; }
    return r==null?null:off+r; }
  targets(){ const s=this.s; if(!s.sub.ifs) return []; return s.sub.ifs.map(n=>this.d.ifs[n]).filter(Boolean); }
  lineTargets(){ const c=this.d.c; return (this.s.sub.lines||[]).map(n=>n==='con'?c.con:n==='vty'?c.vty:c.vty2); }

  /* --- EXEC --- */
  enable(){ if(this.s.mode==='priv') return; const c=this.d.c, remote=this.sess.length>1;
    if(!c.secret&&!c.enpw){ if(remote){ this.err('% No password set'); return; } this.s.mode='priv'; return; }
    const tryN=n=>this.ask('Password: ',v=>{ const ok=c.secret?v===c.secret.v:v===c.enpw.v; if(ok){ this.s.mode='priv'; return; } if(n>=2){ this.err(c.secret?'% Bad secrets':'% Bad passwords'); return; } tryN(n+1); },{mask:true});
    tryN(0); }
  logout(){ if(this.sess.length>1){ const s=this.sess.pop(); this.print(''); this.print(`[Connection to ${s.remote.ip} closed by foreign host]`); return; }
    this.s.mode='user'; this.s.sub={}; this.t.printLines(['',`${this.d.c.hostname} con0 is now available`,'','','Press RETURN to get started.','']);
    this.ask('',()=>this.consoleLogin(),{kind:'press'}); }
  consoleLogin(){ const c=this.d.c; if(c.banner!=null){ this.print(''); this.print(c.banner); }
    const L=c.con; if(!L.login) return;
    if(L.login==='local'){ const u=n=>this.ask('Username: ',name=>this.ask('Password: ',pw=>{ const us=c.users[name]; if(us&&us.v===pw){ if(us.priv===15) this.s.mode='priv'; return; } this.print('% Login invalid'); this.print(''); if(n<2) u(n+1); else this.ask('',()=>this.consoleLogin(),{kind:'press'}); },{mask:true})); this.t.printLines(['','User Access Verification','']); u(0); return; }
    if(!L.pw) return; this.t.printLines(['','User Access Verification','']);
    const p=n=>this.ask('Password: ',v=>{ if(v===L.pw.v) return; if(n>=2){ this.err('% Bad passwords'); this.ask('',()=>this.consoleLogin(),{kind:'press'}); return; } p(n+1); },{mask:true}); p(0); }
  save(){ this.print('Building configuration...'); this.print('[OK]'); this.d.saved=this.runCfg(); }
  pwArg(raw){ let m; if((m=/^0\s+(\S.*)$/.exec(raw))) return m[1]; if(/^[5789]\s+\S/.test(raw)){ this.note('% このドリルでは暗号化済みの値の入力は扱いません'); return null; } return raw; }
  ping(dstS,fam,o={}){
    const net=this.net, dst=fam===4?v4(dstS):v6(dstS), me=this.d.name; if(dst==null) return this.err('% Unrecognized host or address, or protocol not running.');
    let src=null;
    if(o.srcIf){ const x=net.ifAddr(me,o.srcIf); if(!x||x.ip==null){ this.err('% Invalid source address- IP address not on any of our up interfaces'); return; } src=x.ip; }
    if(o.srcIp){ src=v4(o.srcIp); if(!net.ownsIp(me,src,4)){ this.err('% Invalid source address- IP address not on any of our up interfaces'); return; } }
    this.print('Type escape sequence to abort.');
    this.print(`Sending 5, 100-byte ICMP Echos to ${fam===4?f4(dst):f6(dst)}, timeout is 2 seconds:`);
    if(o.srcIf||o.srcIp) this.print(`Packet sent with a source address of ${f4(src)} `);
    const id=net.pingId++; let res='';
    for(let i=0;i<5;i++){ const r=net.echo(me,dst,fam,{id,src}); res+=r.c; }
    const okN=[...res].filter(c=>c==='!').length;
    this.busy=true; this.refresh(); let k=0;
    const step=()=>{ if(k<res.length){ k++; this.later(step,res[k-1]==='!'?60:380); return; }
      this.print(res); this.print(`Success rate is ${okN*20} percent (${okN}/5)${okN?', round-trip min/avg/max = 1/1/2 ms':''}`); this.busy=false; this.after(); };
    step(); }
  trace(dstS){
    const net=this.net, dst=v4(dstS), me=this.d.name;
    this.t.printLines(['Type escape sequence to abort.',`Tracing the route to ${dstS}`,'VRF info: (vrf in name/id, vrf out name/id)']);
    const lines=[]; let misses=0;
    for(let ttl=1;ttl<=30;ttl++){ const r=net.echo(me,dst,4,{ttl});
      if(r.c==='!'){ lines.push(`  ${ttl} ${dstS} 1 msec 1 msec 1 msec`); break; }
      if(r.r&&r.r.code==='ttl'){ const x=net.ifAddr(r.r.at,r.r.inIf); lines.push(`  ${ttl} ${x&&x.ip!=null?f4(x.ip):'*'} 1 msec 0 msec 1 msec`); misses=0; continue; }
      if(r.c==='U'){ const x=r.r&&r.r.at&&r.r.inIf?net.ifAddr(r.r.at,r.r.inIf):null; lines.push(`  ${ttl} ${x&&x.ip!=null?f4(x.ip):'*'} !A  !A  !A`); break; }
      lines.push(`  ${ttl}  *  *  * `); if(++misses>=4){ lines.push('（このドリルでは応答なしが4回続いたところで止めます。実機では Ctrl+Shift+6 で中断）'); break; } }
    this.t.printLines(lines); }
  remote(proto,ipS,user){
    const net=this.net, ip=v4(ipS), me=this.d.name;
    const tgt=net.order.find(n=>net.devs[n].kind!=='pc'&&net.ownsIp(n,ip,4));
    if(proto==='telnet') this.print(`Trying ${ipS} ... `);
    const port=proto==='ssh'?22:23;
    const reach=tgt&&net.dryRun(()=>{ const r=net.echo(me,ip,4,{proto:'tcp',dport:port,sport:40000+Math.floor(Math.random()*1000)}); return r.c==='!'?r:null; });
    if(!reach){ this.busy=true; this.refresh(); this.later(()=>{ this.busy=false; this.err(proto==='telnet'?'% Connection timed out; remote host not responding':'% Connection timed out; remote host not responding'); this.after(); },1500); return; }
    const td=net.devs[tgt], c=td.c, L=c.vty;
    const ti=L.ti||['telnet','ssh'];
    if(!(ti.includes(proto)||ti.includes('all'))){ this.err('% Connection refused by remote host'); return; }
    if(L.acl){ const a=c.acls[L.acl]; if(a){ let ok=false, hit=false; for(const e of a.entries){ if(aceMatch(a.type,e,{src:reach.pk.src,dst:ip,proto:'tcp',dport:port})){ e.m++; ok=e.act==='permit'; hit=true; break; } } if(!ok){ this.err('% Connection refused by remote host'); return; } } }
    const open=(mode)=>{ this.sess.push({d:td,mode,sub:{},remote:{ip:ipS,proto}}); };
    if(proto==='ssh'){
      if(!c.rsa){ this.err('% Connection refused by remote host'); return; }
      if(L.login!=='local'){ this.note('% このドリルでは SSH 接続には VTY 側の login local（ローカルユーザ認証）が必要です'); return; }
      const tryN=n=>this.ask('Password: ',pw=>{ const us=c.users[user]; if(us&&us.v===pw){ if(c.banner!=null){ this.print(''); this.print(c.banner); } open(us.priv===15?'priv':'user'); return; } if(n>=2){ this.err('% Authentication failed.'); return; } tryN(n+1); },{mask:true});
      tryN(0); return; }
    this.print(`Open`); if(c.banner!=null){ this.print(''); this.print(c.banner); }
    if(!L.login){ this.note('% VTY に login が設定されていません（実機では「Password required, but none set」で切断されます）'); this.print('[Connection to '+ipS+' closed by foreign host]'); return; }
    if(L.login==='local'){ this.t.printLines(['','User Access Verification','']); const u=n=>this.ask('Username: ',name=>this.ask('Password: ',pw=>{ const us=c.users[name]; if(us&&us.v===pw){ open(us.priv===15?'priv':'user'); return; } this.print('% Login invalid'); this.print(''); if(n<2) u(n+1); else this.print('[Connection to '+ipS+' closed by foreign host]'); },{mask:true})); u(0); return; }
    if(!L.pw){ this.print('Password required, but none set'); this.print(''); this.print('[Connection to '+ipS+' closed by foreign host]'); return; }
    this.t.printLines(['','User Access Verification','']);
    const p=n=>this.ask('Password: ',v=>{ if(v===L.pw.v){ open('user'); return; } if(n>=2){ this.err('% Bad passwords'); this.print('[Connection to '+ipS+' closed by foreign host]'); return; } p(n+1); },{mask:true}); p(0); }

  /* --- 設定 --- */
  banner(rest){ const d=rest[0], after=rest.slice(1), i=after.indexOf(d);
    if(i>=0){ this.d.c.banner=after.slice(0,i); return; }
    this.print(`Enter TEXT message.  End with the character '${d}'.`);
    const buf=after?[after]:[];
    const more=()=>this.ask('',v=>{ const j=v.indexOf(d); if(j>=0){ buf.push(v.slice(0,j)); this.d.c.banner=buf.join('\n'); } else { buf.push(v); more(); } },{kind:'banner'});
    more(); }
  genRsa(bits){ const c=this.d.c;
    if(c.hostname==='Router'||c.hostname==='Switch'){ this.err('% Please define a hostname other than Router.'); return; }
    if(!c.domain){ this.err('% Please define a domain-name first.'); return; }
    const go=b=>{ if(!(b>=360&&b<=4096)){ this.err('% Invalid modulus'); return; }
      this.print(`The name for the keys will be: ${c.hostname}.${c.domain}`);
      this.print(`% The key modulus size is ${b} bits`); this.print(`% Generating ${b} bit RSA keys, keys will be non-exportable...`); this.print('[OK] (elapsed time was 1 seconds)');
      c.rsa=b; if(!c.sshVer) this.print(`${logStamp()}: %SSH-5-ENABLED: SSH 1.99 has been enabled`,'log'); };
    if(bits!=null){ go(bits); return; }
    this.t.printLines([`The name for the keys will be: ${c.hostname}.${c.domain}`,'Choose the size of the key modulus in the range of 360 to 4096 for your','  General Purpose Keys. Choosing a key modulus greater than 512 may take','  a few minutes.','']);
    this.ask('How many bits in the modulus [1024]: ',v=>go(v.trim()===''?1024:+v.trim())); }
  enterIf(name){ const d=this.d, p=ifParse(name); let o=d.ifs[name];
    if(!o){
      const ok=(p.type==='Loopback'&&/^\d+$/.test(p.num))||(d.kind==='switch'&&p.type==='Vlan'&&/^\d+$/.test(p.num)&&+p.num>=1&&+p.num<=4094)||(d.kind==='switch'&&p.type==='Port-channel'&&/^\d+$/.test(p.num)&&+p.num>=1&&+p.num<=48)||(d.kind==='router'&&p.sub!=null&&d.ifs[name.split('.')[0]]&&d.ifs[name.split('.')[0]].phys);
      if(!ok) return this.bad();
      o=d.ifs[name]=newIf(name,d);
      if(p.type==='Loopback'||p.type==='Port-channel'||p.sub!=null) o.shut=false;
    }
    this.s.mode=p.sub!=null?'subif':'if'; this.s.sub={ifs:[name]}; }
  enterRange(rest){ const d=this.d, names=[];
    for(const part of rest.split(',')){ const m=/^\s*([a-z-]+)\s*(\d+\/)?(\d+\/)?(\d+)\s*(?:-\s*(\d+))?\s*$/i.exec(part); if(!m) return this.bad();
      const pref=(m[2]||'')+(m[3]||''); const a=+m[4], b=m[5]!=null?+m[5]:a; if(b<a) return this.bad();
      for(let i=a;i<=b;i++){ const p=ifParse(m[1]+pref+i); if(!p||!d.ifs[p.full]) return this.bad(); names.push(p.full); } }
    this.s.mode='range'; this.s.sub={ifs:names}; }
  noIf(name){ const d=this.d, o=d.ifs[name]; if(!o||o.phys||name==='Vlan1') return this.bad(); delete d.ifs[name]; }
  ipAddr(ipS,mS){ const ip=v4(ipS), m=v4(mS), d=this.d, o=this.targets()[0];
    if(this.d.kind==='switch'&&!o.name.startsWith('Vlan')&&!o.name.startsWith('Loopback')) return this.bad();
    if(m===0||m2len(m)<0||(m2len(m)<31&&(and4(ip,inv4(m))===0||and4(ip,inv4(m))===inv4(m)))){ this.err(`Bad mask 0x${(m>>>0).toString(16).toUpperCase()} for address ${ipS}`); return; }
    for(const [n,x] of Object.entries(d.ifs)){ if(n===o.name||!x.ip) continue; const om=v4(x.mask), mm=Math.min(m,om)>>>0;
      if(and4(v4(x.ip),mm)===and4(ip,mm)){ this.err(`% ${f4(and4(ip,m))} overlaps with ${n}`); return; } }
    o.ip=ipS; o.mask=mS; o.dhcp=false; }
  ipv6Addr(s,eui){ const p=p6(s), o=this.targets()[0], d=this.d; let a=p.a;
    if(eui){ if(p.l>64) return this.err('% Prefix length must be 64 or less for EUI-64'); a=(p.a&M6(64))|eui64(d.mac(o.name.split('.')[0])); }
    if(isLL(a)) return this.err('% Use "ipv6 address ... link-local" for link-local addresses');
    if(!o.v6.some(x=>x.a===a&&x.l===p.l)) o.v6.push({a,l:p.l,eui}); }
  ipRoute(x,no){ const d=this.d; if(d.kind!=='router') return this.bad();
    const net=v4(x.a[0]), m=v4(x.a[1]); if(m2len(m)<0) return this.err('%Inconsistent address and mask');
    if(and4(net,m)!==net){ this.err('%Inconsistent address and mask'); return; }
    let hop=null, ifn=null, ad=1; for(const v of x.a.slice(2)){ if(typeof v==='number') ad=v; else if(v4(v)!=null) hop=v4(v); else ifn=v; }
    if(ifn&&!d.ifs[ifn]) return this.bad();
    const same=r=>r.net===net&&r.len===m2len(m)&&(no?((hop==null||r.hop===hop)&&(ifn==null||r.ifn===ifn)):(r.hop===hop&&r.ifn===ifn));
    if(no){ d.c.routes=d.c.routes.filter(r=>!same(r)); return; }
    const ex=d.c.routes.find(same); if(ex){ ex.ad=ad; return; }
    d.c.routes.push({net,len:m2len(m),hop,ifn,ad}); }
  ipv6Route(x,no){ const d=this.d; if(d.kind!=='router') return this.bad();
    const p=p6(x.a[0]); const net=p.a&M6(p.l); let hop=null,ifn=null,ad=1;
    for(const v of x.a.slice(1)){ if(typeof v==='number') ad=v; else if(v6(v)!=null) hop=v6(v); else ifn=v; }
    if(hop!=null&&isLL(hop)&&!ifn&&!no){ this.err('% Interface has to be specified for a link-local nexthop'); return; }
    const same=r=>r.net===net&&r.len===p.l&&(no?((hop==null||r.hop===hop)&&(ifn==null||r.ifn===ifn)):(r.hop===hop&&r.ifn===ifn));
    if(no){ d.c.routes6=d.c.routes6.filter(r=>!same(r)); return; }
    if(!d.c.v6routing) this.note('% 注意: ipv6 unicast-routing が無効です。経路は設定されますが、このルータは IPv6 パケットを転送しません');
    const ex=d.c.routes6.find(same); if(ex){ ex.ad=ad; return; } d.c.routes6.push({net,len:p.l,hop,ifn,ad}); }
  routerOspf(pid,silent){ const d=this.d; if(d.kind!=='router') return this.bad();
    if(d.c.ospf&&d.c.ospf.pid!==pid){ this.note('% このドリルでは OSPF プロセスは1つだけ扱います（既存: '+d.c.ospf.pid+'）'); return; }
    if(!d.c.ospf) d.c.ospf={pid,rid:null,cfgRid:null,nets:[],passive:new Set(),nopassive:new Set(),pdef:false,defo:null,refbw:100};
    if(!silent){ this.s.mode='router'; this.s.sub={}; } }
  routerId(ipS){ const o=this.d.c.ospf, ip=v4(ipS); o.cfgRid=ip;
    const st=this.net.st&&this.net.st.ospf[this.d.name]; const hasNb=st&&st.ifs.some(i=>i.nbrs.length);
    if(o.rid!=null&&o.rid!==ip&&hasNb){ this.print('% OSPF: Reload or use "clear ip ospf process" command, for this to take effect'); o.pendingRid=true; return; }
    o.rid=ip; }
  numberedAcl(n,rest){ const d=this.d, type=aclType(n); if(!type) return this.bad(); const key=String(n);
    const a=d.c.acls[key]||{type,numbered:true,entries:[]};
    const r=rest.trim();
    if(/^remark\s/i.test(r)){ a.entries.push({seq:this.nextSeq(a),remark:r.replace(/^remark\s+/i,''),m:0}); d.c.acls[key]=a; return; }
    const e=parseAce(type,r); if(!e){ this.rep({err:'invalid',pos:(this._line||'').indexOf(rest)}); return; }
    e.seq=this.nextSeq(a); a.entries.push(e); d.c.acls[key]=a; }
  namedAcl(kind,name){ const d=this.d, type=kind==='standard'?'std':'ext';
    if(/^\d+$/.test(name)&&aclType(name)!==type) return this.bad();
    const a=d.c.acls[name]; if(a&&a.type!==type){ this.err(`% ${name} access list type mismatch`); return; }
    if(!a) d.c.acls[name]={type,numbered:/^\d+$/.test(name),entries:[]};
    this.s.mode=type; this.s.sub={acl:name}; }
  nextSeq(a){ return a.entries.length?Math.max(...a.entries.map(e=>e.seq))+10:10; }
  aclEntry(x){ const a=this.d.c.acls[x.s.sub.acl]; const seq=typeof x.a[0]==='number'?x.a[0]:null; const rest=x.a[x.a.length-1];
    const act=x.w.find(w=>w==='permit'||w==='deny'); const e=parseAce(a.type,act+' '+rest); if(!e) return this.rep({err:'invalid',pos:(this._line||'').indexOf(rest)});
    e.seq=seq!=null?seq:this.nextSeq(a); if(a.entries.some(y=>y.seq===e.seq)){ this.err('% Duplicate sequence number'); return; }
    a.entries.push(e); a.entries.sort((p,q)=>p.seq-q.seq); }
  natRule(r){ const d=this.d; if(d.kind!=='router') return this.bad();
    if(r.type==='pool'&&!d.c.nat.pools[r.pool]) this.note(`% 注意: プール ${r.pool} はまだ定義されていません（ip nat pool で作成）`);
    d.c.nat.rules=d.c.nat.rules.filter(x=>!(x.type===r.type&&(r.type==='static'?x.local===r.local:x.list===r.list)));
    d.c.nat.rules.push(r); }
  accessVlan(v,kind){ this.targets().forEach(o=>{ if(kind==='access') o.sw.access=v; else o.sw.voice=v; });
    if(!this.d.c.vlans.has(v)){ this.print(`% Access VLAN does not exist. Creating vlan ${v}`); this.d.c.vlans.set(v,'VLAN'+String(v).padStart(4,'0')); } }
  allowed(rest){ const t=rest.trim().split(/\s+/); const ifs=this.targets();
    for(const o of ifs){ const cur=o.sw.allowed?new Set(o.sw.allowed):new Set(Array.from({length:4094},(_,i)=>i+1));
      const kw=t[0].toLowerCase();
      if(kw==='all'){ o.sw.allowed=null; continue; } if(kw==='none'){ o.sw.allowed=new Set(); continue; }
      if(['add','remove','except'].includes(kw)){ const l=vlist(t[1]||''); if(!l) return this.bad();
        if(kw==='add') l.forEach(v=>cur.add(v)); if(kw==='remove') l.forEach(v=>cur.delete(v));
        o.sw.allowed=kw==='except'?new Set(Array.from({length:4094},(_,i)=>i+1).filter(v=>!l.includes(v))):cur; if(o.sw.allowed.size===4094) o.sw.allowed=null; continue; }
      const l=vlist(t[0]); if(!l||t.length>1) return this.bad(); o.sw.allowed=new Set(l); } }
  portSec(fn,needOn){ const ifs=this.targets();
    if(ifs.some(o=>this.net.st&&this.net.st.eff[this.d.name+'|'+o.name]!=='access'&&o.sw.mode!=='access')){ this.err('Command rejected: '+ifs[0].name+' is a dynamic port.'); return; }
    ifs.forEach(fn); }
  portfastWarn(global){ this.t.printLines(['%Warning: portfast should only be enabled on ports connected to a single',' host. Connecting hubs, concentrators, switches, bridges, etc... to this',' interface  when portfast is enabled, can cause temporary bridging loops.',' Use with CAUTION','',global?'%Portfast has been configured on all non-trunking ports':'%Portfast has been configured on '+this.targets().map(o=>o.name).join(', ')+' but will only',...(global?[]:[' have effect when the interface is in a non-trunking mode.'])]); }
  channel(id,mode){ const d=this.d; const po='Port-channel'+id;
    const cur=Object.values(d.ifs).find(o=>o.chan&&o.chan.id===id); const lacp=['active','passive'], pagp=['desirable','auto'];
    if(cur){ const pr=x=>lacp.includes(x)?'lacp':pagp.includes(x)?'pagp':'on'; if(pr(cur.chan.mode)!==pr(mode)){ this.err('Command rejected (Channel protocol mismatch for interface '+this.targets()[0].name+' in group '+id+'): the interface can not be added to the channel group'); return; } }
    if(!d.ifs[po]){ const o=newIf(po,d); o.shut=false; const src=this.targets()[0]; o.sw={...src.sw,allowed:src.sw.allowed?new Set(src.sw.allowed):null}; d.ifs[po]=o; this.print(`Creating a port-channel interface ${po}`); }
    this.targets().forEach(o=>{ o.chan={id,mode}; }); }
  lineLogin(){ for(const n of this.s.sub.lines){ const t=n==='con'?this.d.c.con:n==='vty'?this.d.c.vty:this.d.c.vty2; t.login='line';
      if(!t.pw){ const nums=n==='con'?[0]:n==='vty'?[1,2,3,4,5]:[6]; nums.forEach(x=>this.print(`% Login disabled on line ${x}, until 'password' is set`)); } } }
  transport(rest){ const KW=['all','none','ssh','telnet'], out=[];
    for(const w of rest.trim().split(/\s+/)){ const low=w.toLowerCase(); const c=KW.filter(k=>k.startsWith(low)); const hit=KW.includes(low)?low:c.length===1?c[0]:null;
      if(!hit||(this.strict()&&hit!==low)) return this.bad(); if(!out.includes(hit)) out.push(hit); }
    const v=out.includes('all')?['all']:out.includes('none')?['none']:['telnet','ssh'].filter(k=>out.includes(k));
    this.lineTargets().forEach(t=>{ t.ti=v; }); }

  /* --- show --- */
  showIpIntBr(){ const d=this.d, L=['Interface              IP-Address      OK? Method Status                Protocol'];
    for(const n of d.ifNames()){ const o=d.ifs[n], s=this.net.ifStatus(d.name,n);
      L.push(n.padEnd(23)+(o.ip||(o.dhcp?'unassigned':'unassigned')).padEnd(16)+'YES '+(o.ip?'manual':o.dhcp?'DHCP  ':'unset ').padEnd(7)+s.txt.padEnd(22)+(s.ptxt||s.txt)); }
    this.page(L.join('\n')); }
  showIntStatus(){ const d=this.d, st=this.net.st, L=['Port      Name               Status       Vlan       Duplex  Speed Type'];
    for(const n of d.M.ports){ const o=d.ifs[n], ph=st.phys[d.name+'|'+n], lp=st.logical(d.name,n), eff=st.eff[d.name+'|'+lp];
      const status=o.errdis?'err-disabled':!ph.admin?'disabled':ph.line?'connected':'notconnect';
      const vl=st.ec[d.name+'|'+n]&&st.ec[d.name+'|'+n].flag==='P'?(eff==='trunk'?'trunk':String(d.ifs[lp].sw.access)):eff==='trunk'?'trunk':(d.c.vlans.has(o.sw.access)?String(o.sw.access):'inactive');
      const dup=ph.line?(o.duplex==='auto'?'a-':'')+ph.duplex:'auto', sp=ph.line?(o.speed==='auto'?'a-':'')+ph.speed:'auto';
      L.push(shortIf(n).padEnd(10)+(o.desc||'').slice(0,18).padEnd(19)+status.padEnd(13)+vl.padEnd(11)+dup.padStart(6)+' '+sp.padStart(6)+' '+(n.startsWith('Fast')?'10/100BaseTX':'10/100/1000BaseTX')); }
    this.page(L.join('\n')); }
  trunkPorts(){ const d=this.d, st=this.net.st, out=[];
    for(const lp of d.ifNames()){ if(lp.startsWith('Vlan')||lp.startsWith('Loopback')) continue; const o=d.ifs[lp];
      if(!lp.startsWith('Port-channel')&&st.logical(d.name,lp)!==lp) continue;
      const line=lp.startsWith('Port-channel')?(st.phys[d.name+'|'+lp]||{}).line:st.phys[d.name+'|'+lp].line;
      if(line&&st.eff[d.name+'|'+lp]==='trunk') out.push(lp); }
    return out; }
  showTrunk(){ const d=this.d, st=this.net.st, tp=this.trunkPorts(); if(!tp.length) return;
    const al=o=>{ const all=o.sw.allowed==null; return all?'1-4094':vfmt([...o.sw.allowed])||'none'; };
    const act=o=>vfmt([...d.c.vlans.keys()].filter(v=>this.net.allowedOn(d,o)(v)&&!(v>=1002&&v<=1005)))||'none';
    const fwd=lp=>{ const o=d.ifs[lp]; return vfmt([...d.c.vlans.keys()].filter(v=>this.net.allowedOn(d,o)(v)&&!(v>=1002&&v<=1005)&&!((st.stp[v]||{})[d.name]&&((st.stp[v][d.name].ports.find(p=>p.port===lp)||{}).state==='BLK'))))||'none'; };
    const L=['','Port        Mode             Encapsulation  Status        Native vlan'];
    tp.forEach(lp=>{ const o=d.ifs[lp]; L.push(shortIf(lp).padEnd(12)+(o.sw.mode==='trunk'?'on':o.sw.mode).padEnd(17)+'802.1q'.padEnd(15)+'trunking'.padEnd(14)+o.sw.native); });
    L.push('','Port        Vlans allowed on trunk'); tp.forEach(lp=>L.push(shortIf(lp).padEnd(12)+al(d.ifs[lp])));
    L.push('','Port        Vlans allowed and active in management domain'); tp.forEach(lp=>L.push(shortIf(lp).padEnd(12)+act(d.ifs[lp])));
    L.push('','Port        Vlans in spanning tree forwarding state and not pruned'); tp.forEach(lp=>L.push(shortIf(lp).padEnd(12)+fwd(lp)));
    this.page(L.join('\n')); }
  showSwitchport(n){ const d=this.d, o=d.ifs[n]; if(!o||n.startsWith('Vlan')) return this.bad(); const st=this.net.st, eff=st.eff[d.name+'|'+st.logical(d.name,n)]||'access';
    const adm={access:'static access',trunk:'trunk',auto:'dynamic auto',desirable:'dynamic desirable'}[o.sw.mode];
    const vn=v=>`${v} (${d.c.vlans.get(v)||'Inactive'})`;
    this.page([`Name: ${shortIf(n)}`,'Switchport: Enabled',`Administrative Mode: ${adm}`,`Operational Mode: ${st.phys[d.name+'|'+n]&&!st.phys[d.name+'|'+n].line?'down':eff==='trunk'?'trunk':'static access'}`,
      'Administrative Trunking Encapsulation: dot1q',`Negotiation of Trunking: ${o.sw.nonego||o.sw.mode==='access'?'Off':'On'}`,`Access Mode VLAN: ${vn(o.sw.access)}`,`Trunking Native Mode VLAN: ${vn(o.sw.native)}`,
      `Voice VLAN: ${o.sw.voice?vn(o.sw.voice):'none'}`,`Trunking VLANs Enabled: ${o.sw.allowed==null?'ALL':vfmt([...o.sw.allowed])||'NONE'}`].join('\n')); }
  showInt(n){ const d=this.d, o=d.ifs[n]; if(!o) return this.bad(); const s=this.net.ifStatus(d.name,n), ph=this.net.st.phys[d.name+'|'+n]||{};
    const mism=ph.mism&&ph.line, half=ph.duplex==='half';
    const L=[`${n} is ${o.errdis?'down':s.txt}, line protocol is ${s.ptxt||s.txt}${o.errdis?' (err-disabled)':''} `,`  Hardware is ${n.startsWith('Loop')?'Loopback':n.startsWith('Vlan')?'EtherSVI':d.M.hw}, address is ${d.mac(n.split('.')[0])} (bia ${d.mac(n.split('.')[0])})`];
    if(o.desc) L.push(`  Description: ${o.desc}`); if(o.ip) L.push(`  Internet address is ${o.ip}/${m2len(v4(o.mask))}`);
    L.push(`  MTU 1500 bytes, BW ${n.startsWith('Fast')?100000:1000000} Kbit/sec, DLY 10 usec,`,'     reliability 255/255, txload 1/255, rxload 1/255','  Encapsulation '+(o.encap?`802.1Q Virtual LAN, Vlan ID  ${o.encap.vlan}.`:'ARPA, loopback not set'));
    if(o.phys) L.push(`  ${ph.line?(half?'Half':'Full')+'-duplex, '+ph.speed+'Mb/s':'Auto-duplex, Auto-speed'}, media type is 10/100${n.startsWith('Fast')?'':'/1000'}BaseTX`);
    const e=mism&&!half?137:0, lc=mism&&half?58:0;
    L.push('  5 minute input rate 0 bits/sec, 0 packets/sec','  5 minute output rate 0 bits/sec, 0 packets/sec',`     ${1520+e} packets input, ${195022+e*64} bytes, 0 no buffer`,`     Received 312 broadcasts (0 IP multicasts)`,
      `     ${e?Math.floor(e/3):0} runts, 0 giants, 0 throttles`,`     ${e} input errors, ${e?e-Math.floor(e/3):0} CRC, 0 frame, 0 overrun, 0 ignored`,`     1880 packets output, 230012 bytes, 0 underruns`,`     0 output errors, ${lc?lc*3:0} collisions, 1 interface resets`,`     0 unknown protocol drops`,`     0 babbles, ${lc} late collision, ${lc?12:0} deferred`);
    this.page(L.join('\n')); }
  showVlan(brief){ const d=this.d, st=this.net.st, L=['','VLAN Name                             Status    Ports','---- -------------------------------- --------- -------------------------------'];
    const ids=[...d.c.vlans.keys()].sort((a,b)=>a-b);
    for(const v of ids){ const ports=d.M.ports.filter(p=>{ const lp=st.logical(d.name,p); if(lp!==p) return false; const o=d.ifs[p]; return st.eff[d.name+'|'+p]!=='trunk'&&(o.sw.access===v||o.sw.voice===v); }).map(shortIf);
      Object.keys(d.ifs).filter(n=>n.startsWith('Port-channel')&&st.eff[d.name+'|'+n]!=='trunk'&&d.ifs[n].sw.access===v).forEach(n=>ports.push(shortIf(n)));
      const chunks=[]; let cur=''; for(const p of ports){ const add=cur?cur+', '+p:p; if(add.length>31){ chunks.push(cur+','); cur=p; } else cur=add; } if(cur||!chunks.length) chunks.push(cur);
      L.push(String(v).padEnd(5)+d.c.vlans.get(v).slice(0,32).padEnd(33)+'active    '+chunks[0]); chunks.slice(1).forEach(c=>L.push(' '.repeat(48)+c)); }
    ['1002 fddi-default','1003 token-ring-default','1004 fddinet-default','1005 trnet-default'].forEach(s=>{ const [n,...r]=s.split(' '); L.push(n.padEnd(5)+r.join(' ').padEnd(33)+'act/unsup '); });
    this.page(L.join('\n')); }
  routeLines(list,fam){ const L=[];
    if(fam===4){
      const def=list.filter(r=>r.len===0).sort((a,b)=>a.ad-b.ad)[0];
      L.push(...OSPF_CODES.split('\n'),'',def?`Gateway of last resort is ${def.hops[0].ip!=null?f4(def.hops[0].ip):'0.0.0.0'} to network 0.0.0.0`:'Gateway of last resort is not set','');
      const sorted=list.slice().sort((a,b)=>a.net-b.net||a.len-b.len);
      const cls=n=>{ const f=n>>>24; return f<128?8:f<192?16:24; };
      const groups=[]; for(const r of sorted){ const cl=r.len===0?0:cls(r.net), maj=and4(r.net,len2m(cl)); let g=groups.find(x=>x.maj===maj&&x.cl===cl); if(!g){ g={maj,cl,rs:[]}; groups.push(g); } g.rs.push(r); }
      const fmt=r=>{ const code=r.code==='S'&&r.len===0?'S*':r.code; const pre=code.padEnd(9);
        const pfx=`${f4(r.net)}/${r.len}`;
        if(r.code==='C'||r.code==='L') return [pre+`${pfx} is directly connected, ${r.hops[0].ifn}`];
        if(r.code==='S'){ return r.hops.map((h,i)=>(i?' '.repeat(9+pfx.length+1):pre+pfx+' ')+`[${r.ad}/0]`+(h.ip!=null?` via ${f4(h.ip)}`:'')+(h.ifn?(h.ip!=null?`, ${h.ifn}`:` is directly connected, ${h.ifn}`):'')); }
        return r.hops.map((h,i)=>(i?' '.repeat(9+pfx.length+1):pre+pfx+' ')+`[${r.ad}/${r.metric}] via ${f4(h.ip)}, 00:0${(r.metric%6)}:1${r.metric%10}, ${h.ifn}`); };
      for(const g of groups){ const subs=g.rs.filter(r=>r.len>g.cl);
        if(subs.length&&g.cl){ const masks=new Set(subs.map(r=>r.len)); L.push(masks.size>1?`      ${f4(g.maj)}/${g.cl} is variably subnetted, ${subs.length} subnets, ${masks.size} masks`:`      ${f4(g.maj)}/${[...masks][0]} is subnetted, ${subs.length} subnets`); }
        for(const r of g.rs) L.push(...fmt(r)); }
      return L; }
    L.push(`IPv6 Routing Table - default - ${list.length+1} entries`,'Codes: C - Connected, L - Local, S - Static, U - Per-user Static route','       B - BGP, R - RIP, H - NHRP, I1 - ISIS L1, I2 - ISIS L2','       IA - ISIS interarea, IS - ISIS summary, D - EIGRP, EX - EIGRP external','       O - OSPF Intra, OI - OSPF Inter, OE1 - OSPF ext 1, OE2 - OSPF ext 2','       ls - LISP site, ld - LISP dyn-EID, a - Application');
    for(const r of list.slice().sort((a,b)=>(a.net<b.net?-1:a.net>b.net?1:a.len-b.len))){ L.push(`${r.code.padEnd(3)} ${f6(r.net)}/${r.len} [${r.ad}/${r.metric}]`);
      for(const h of r.hops) L.push(r.code==='C'?`     via ${h.ifn}, directly connected`:r.code==='L'?`     via ${h.ifn}, receive`:`     via ${h.ip!=null?f6(h.ip):''}${h.ip!=null&&h.ifn?', ':''}${h.ifn||''}`); }
    L.push('L   FF00::/8 [0/0]','     via Null0, receive');
    return L; }
  showRoute(filter){ const d=this.d; if(d.kind!=='router'){ const gw=d.c.defgw; this.print(gw?`Default gateway is ${gw}\n\nHost               Gateway           Last Use    Total Uses  Interface\nICMP redirect cache is empty`:'Default gateway is not set\n\nHost               Gateway           Last Use    Total Uses  Interface\nICMP redirect cache is empty'); return; }
    let list=this.net.st.rt4[d.name]||[]; if(filter){ const f={static:['S'],ospf:['O','O*E2'],connected:['C','L']}[filter]; list=list.filter(r=>f.includes(r.code)); }
    this.page(this.routeLines(list,4).join('\n')); }
  showRoute6(){ const d=this.d; if(d.kind!=='router') return this.bad(); this.page(this.routeLines(this.net.st.rt6[d.name]||[],6).join('\n')); }
  showV6Br(){ const d=this.d, L=[];
    for(const n of d.ifNames()){ const o=d.ifs[n]; if(d.kind==='switch'&&!n.startsWith('Vlan')) continue; const s=this.net.ifStatus(d.name,n), ll=this.net.llOf(d,n);
      L.push(`${n.padEnd(23)}[${s.txt==='administratively down'?'administratively down':s.txt}/${s.ptxt||s.txt}]`);
      if(!ll&&!o.v6.length) L.push('    unassigned'); else { if(ll) L.push('    '+f6(ll)); o.v6.forEach(a=>L.push('    '+f6(a.a))); } }
    this.page(L.join('\n')); }
  showOspfNb(){ const r=this.net.st.ospf[this.d.name]; if(!r) return;
    const L=['','Neighbor ID     Pri   State           Dead Time   Address         Interface'];
    for(const ia of r.ifs) for(const n of ia.nbrs){ const state=`${n.state}/${n.role==='-'?' -':n.role}`;
      L.push(f4(n.rid).padEnd(16)+String(n.prio).padStart(3)+'   '+state.padEnd(16)+'00:00:3'+(n.rid%10)+'    '+f4(n.ip).padEnd(16)+ia.ifn); }
    this.page(L.join('\n')); }
  showOspfIfBr(){ const r=this.net.st.ospf[this.d.name]; if(!r) return;
    const L=['Interface    PID   Area            IP Address/Mask    Cost  State Nbrs F/C'];
    for(const ia of r.ifs){ const full=ia.nbrs.filter(n=>n.state==='FULL').length;
      L.push(shortIf(ia.ifn).padEnd(13)+String(this.d.c.ospf.pid).padEnd(6)+String(ia.area).padEnd(16)+`${f4(ia.ip)}/${m2len(ia.mask)}`.padEnd(19)+String(ia.cost).padEnd(6)+(ia.role||'DOWN').padEnd(6)+`${full}/${ia.nbrs.length}`); }
    this.page(L.join('\n')); }
  showOspf(){ const o=this.d.c.ospf, r=this.net.st.ospf[this.d.name]; if(!o) return; this.page([` Routing Process "ospf ${o.pid}" with ID ${r?f4(r.rid):'0.0.0.0'}`,' Start time: 00:01:12.345, Time elapsed: 00:12:34.567',' Supports only single TOS(TOS0) routes',' Supports opaque LSA',` Reference bandwidth unit is ${o.refbw} mbps`,`    Area BACKBONE(0)`,`        Number of interfaces in this area is ${r?r.ifs.length:0}`].join('\n')); }
  showProtocols(){ const d=this.d, o=d.c.ospf; if(!o) return; const r=this.net.st.ospf[d.name];
    const L=['*** IP Routing is NSF aware ***','',`Routing Protocol is "ospf ${o.pid}"`,'  Outgoing update filter list for all interfaces is not set','  Incoming update filter list for all interfaces is not set',`  Router ID ${r?f4(r.rid):'0.0.0.0'}`,'  Number of areas in this router is 1. 1 normal 0 stub 0 nssa','  Maximum path: 4','  Routing for Networks:'];
    o.nets.forEach(n=>L.push(`    ${n.raw}`));
    const ifa=Object.values(d.ifs).filter(i=>i.ospf.pid===o.pid&&i.ospf.area!=null); if(ifa.length){ L.push('  Routing on Interfaces Configured Explicitly (Area 0):'); ifa.forEach(i=>L.push(`    ${i.name}`)); }
    const pas=o.pdef?d.ifNames().filter(n=>!o.nopassive.has(n)):[...o.passive]; if(pas.length){ L.push('  Passive Interface(s):'); pas.forEach(n=>L.push(`    ${n}`)); }
    L.push('  Routing Information Sources:','    Gateway         Distance      Last Update');
    if(r) for(const ia of r.ifs) for(const n of ia.nbrs) L.push(`    ${f4(n.rid).padEnd(16)}     110      00:02:1${n.rid%10}`);
    L.push('  Distance: (default is 110)'); this.page(L.join('\n')); }
  showAcl(){ const d=this.d, L=[];
    const keys=Object.keys(d.c.acls).sort((a,b)=>{ const na=/^\d+$/.test(a), nb=/^\d+$/.test(b); return na&&nb?a-b:na?-1:nb?1:a<b?-1:1; });
    for(const k of keys){ const a=d.c.acls[k]; L.push(`${a.type==='std'?'Standard':'Extended'} IP access list ${k}`);
      for(const e of a.entries) if(e.remark==null) L.push(`    ${e.seq} ${aceTxt(a.type,e,true)}${e.m?` (${e.m} match${e.m>1?'es':''})`:''}`); }
    this.page(L.join('\n')); }
  showNat(){ const d=this.d, tbl=this.net.rt.nat[d.name]||[], L=['Pro  Inside global         Inside local          Outside local         Outside global'];
    for(const t of tbl) L.push(`${t.pro.padEnd(5)}${(f4(t.ig)+':'+(t.port||t.id)).padEnd(22)}${(f4(t.il)+':'+(t.port||t.id)).padEnd(22)}${(f4(t.ol)+':'+(t.port||t.id)).padEnd(22)}${f4(t.og)}:${t.port||t.id}`);
    for(const r of d.c.nat.rules) if(r.type==='static') L.push(`---  ${r.global.padEnd(22)}${r.local.padEnd(22)}${'---'.padEnd(22)}---`);
    L.push(`Total number of translations: ${tbl.length+d.c.nat.rules.filter(r=>r.type==='static').length}`); this.page(L.join('\n')); }
  showDhcpBind(){ const b=this.net.rt.bind[this.d.name]||[]; const L=['Bindings from all pools not associated with VRF:','IP address      Client-ID/              Lease expiration        Type       State      Interface','                Hardware address/','                User name'];
    for(const x of b) L.push(f4(x.ip).padEnd(16)+('01'+x.mac.replace(/\./g,'')).replace(/(.{4})(?=.)/g,'$1.').padEnd(24)+'Dec 10 2026 09:00 AM    Automatic  Active     '+x.ifn);
    this.page(L.join('\n')); }
  showSnoop(){ const c=this.d.c, L=[`Switch DHCP snooping is ${c.snoop.on?'enabled':'disabled'}`,`DHCP snooping is configured on following VLANs:`,vfmt([...c.snoop.vlans])||'none',`DHCP snooping is operational on following VLANs:`,c.snoop.on?(vfmt([...c.snoop.vlans].filter(v=>c.vlans.has(v)))||'none'):'none',
    `Insertion of option 82 is ${c.snoop.opt82?'enabled':'disabled'}`,'Interface                  Trusted    Allow option    Rate limit (pps)','-----------------------    -------    ------------    ----------------'];
    for(const n of this.d.ifNames()){ const o=this.d.ifs[n]; if(o.snoopTrust) L.push(n.padEnd(27)+'yes        yes             unlimited'); }
    this.page(L.join('\n')); }
  showSnoopBind(){ const b=this.net.rt.snoopBind[this.d.name]||[]; const L=['MacAddress          IpAddress        Lease(sec)  Type           VLAN  Interface','------------------  ---------------  ----------  -------------  ----  --------------------'];
    for(const x of b) L.push(x.mac.replace(/\./g,'').match(/../g).join(':').toUpperCase().padEnd(20)+f4(x.ip).padEnd(17)+'86393       dhcp-snooping  '+String(x.vlan).padEnd(6)+(x.port||''));
    L.push(`Total number of bindings: ${b.length}`); this.page(L.join('\n')); }
  nbList(kind){ const d=this.d, out=[];
    for(const n of d.ifNames()){ const pr=this.net.peerOf(d.name,n); if(!pr) continue; const ph=this.net.st.phys[d.name+'|'+n]; if(!ph||!ph.line) continue;
      const pd=this.net.devs[pr.dev]; if(pd.kind==='pc') continue;
      if(kind==='cdp'){ if(!d.c.cdp||!pd.c.cdp||!d.ifs[n].cdp||!pd.ifs[pr.port].cdp) continue; }
      else if(!d.c.lldp||!pd.c.lldp) continue;
      out.push({id:pd.c.hostname,loc:n,cap:pd.kind==='router'?'R B S I':'S I',plat:pd.M.platform,port:pr.port}); }
    return out; }
  showCdp(){ if(!this.d.c.cdp){ this.err('% CDP is not enabled'); return; }
    const L=['Capability Codes: R - Router, T - Trans Bridge, B - Source Route Bridge','                  S - Switch, H - Host, I - IGMP, r - Repeater, P - Phone,','                  D - Remote, C - CVTA, M - Two-port Mac Relay','','Device ID        Local Intrfce     Holdtme    Capability  Platform  Port ID'];
    const nb=this.nbList('cdp'); nb.forEach(x=>L.push(x.id.padEnd(17)+cdpIf(x.loc).padEnd(18)+'162'.padEnd(11)+x.cap.padStart(10).padEnd(12)+x.plat.slice(0,9).padEnd(10)+cdpIf(x.port)));
    L.push('',`Total cdp entries displayed : ${nb.length}`); this.page(L.join('\n')); }
  showLldp(){ if(!this.d.c.lldp){ this.err('% LLDP is not enabled'); return; }
    const L=['Capability codes:','    (R) Router, (B) Bridge, (T) Telephone, (C) DOCSIS Cable Device','    (W) WLAN Access Point, (P) Repeater, (S) Station, (O) Other','','Device ID           Local Intf     Hold-time  Capability      Port ID'];
    const nb=this.nbList('lldp'); nb.forEach(x=>L.push(x.id.padEnd(20)+shortIf(x.loc).padEnd(15)+'120'.padEnd(11)+(x.cap.startsWith('R')?'R':'B').padEnd(16)+shortIf(x.port)));
    L.push('',`Total entries displayed: ${nb.length}`); this.page(L.join('\n')); }
  showEc(){ const d=this.d, st=this.net.st; const groups={};
    for(const p of d.M.ports){ const e=st.ec[d.name+'|'+p]; if(e) (groups[e.id]||(groups[e.id]=[])).push({p,e}); }
    const L=['Flags:  D - down        P - bundled in port-channel','        I - stand-alone s - suspended','        H - Hot-standby (LACP only)','        R - Layer3      S - Layer2','        U - in use      f - failed to allocate aggregator','','        M - not in use, minimum links not met','        u - unsuitable for bundling','        w - waiting to be aggregated','        d - default port','',
      `Number of channel-groups in use: ${Object.keys(groups).length}`,`Number of aggregators:           ${Object.keys(groups).length}`,'','Group  Port-channel  Protocol    Ports','------+-------------+-----------+-----------------------------------------------'];
    for(const [id,ms] of Object.entries(groups)){ const up=ms.some(m=>m.e.flag==='P'); const mode=ms[0].e.mode; const proto=['active','passive'].includes(mode)?'LACP':['desirable','auto'].includes(mode)?'PAgP':'-';
      L.push(String(id).padEnd(7)+`Po${id}(S${up?'U':'D'})`.padEnd(14)+proto.padStart(6).padEnd(12)+ms.map(m=>`${shortIf(m.p)}(${m.e.flag})`).join('    ')); }
    this.page(L.join('\n')); }
  showStp(vl){ const d=this.d, st=this.net.st, L=[]; const vs=vl!=null?[vl]:Object.keys(st.stp).map(Number).sort((a,b)=>a-b);
    let any=false;
    for(const v of vs){ const r=(st.stp[v]||{})[d.name]; if(!r||!r.ports.length) continue; any=true;
      const isRoot=r.root===d.name; const proto=d.c.stp.mode==='rapid-pvst'?'rstp':'ieee';
      L.push('',`VLAN${String(v).padStart(4,'0')}`,`  Spanning tree enabled protocol ${proto}`,`  Root ID    Priority    ${r.rootB.p}`,`             Address     ${r.rootB.mac}`);
      if(isRoot) L.push('             This bridge is the root'); else L.push(`             Cost        ${r.cost}`,`             Port        ${r.rp?(r.rp.pidTxt.split('.')[1]+' ('+r.rp.port+')'):''}`);
      L.push('             Hello Time   2 sec  Max Age 20 sec  Forward Delay 15 sec','',`  Bridge ID  Priority    ${r.me.p}  (priority ${r.me.base} sys-id-ext ${v})`,`             Address     ${r.me.mac}`,'             Hello Time   2 sec  Max Age 20 sec  Forward Delay 15 sec','             Aging Time  300 sec','',
        'Interface           Role Sts Cost      Prio.Nbr Type','------------------- ---- --- --------- -------- --------------------------------');
      for(const p of r.ports.slice().sort((a,b)=>ifOrder(a.port,b.port))) L.push(shortIf(p.port).padEnd(20)+p.role.padEnd(5)+p.state+(p.inc?'*':' ')+String(p.cost).padEnd(10)+p.pidTxt.padEnd(9)+(p.edge?'P2p Edge':'P2p')+(p.inc?' *ROOT_Inc':'')); }
    if(!any&&vl!=null) this.print(`Spanning tree instance(s) for vlan ${vl} does not exist.`); else this.page(L.join('\n')); }
  showPs(){ const d=this.d, L=['Secure Port  MaxSecureAddr  CurrentAddr  SecurityViolation  Security Action','                (Count)       (Count)          (Count)','---------------------------------------------------------------------------'];
    for(const n of d.ifNames()){ const o=d.ifs[n]; if(!o.ps.on) continue; L.push(shortIf(n).padStart(11)+String(o.ps.max).padStart(15)+String(o.ps.macs.length).padStart(13)+String(o.ps.count).padStart(19)+'         '+o.ps.viol[0].toUpperCase()+o.ps.viol.slice(1)); }
    L.push('---------------------------------------------------------------------------'); this.page(L.join('\n')); }
  showPsIf(n){ const o=this.d.ifs[n]; if(!o) return this.bad(); const ps=o.ps, last=ps.macs[ps.macs.length-1];
    this.page([`Port Security              : ${ps.on?'Enabled':'Disabled'}`,`Port Status                : ${!ps.on?'Secure-down':o.errdis?'Secure-shutdown':this.net.st.phys[this.d.name+'|'+n].line?'Secure-up':'Secure-down'}`,`Violation Mode             : ${ps.viol[0].toUpperCase()+ps.viol.slice(1)}`,'Aging Time                 : 0 mins','Aging Type                 : Absolute','SecureStatic Address Aging : Disabled',
      `Maximum MAC Addresses      : ${ps.max}`,`Total MAC Addresses        : ${ps.macs.length}`,`Configured MAC Addresses   : ${ps.macs.filter(m=>m.stat).length}`,`Sticky MAC Addresses       : ${ps.macs.filter(m=>m.sticky).length}`,`Last Source Address:Vlan   : ${last?last.mac+':'+last.vlan:'0000.0000.0000:0'}`,`Security Violation Count   : ${ps.count}`].join('\n')); }
  showMac(){ const d=this.d, st=this.net.st, L=['          Mac Address Table','-------------------------------------------','','Vlan    Mac Address       Type        Ports','----    -----------       --------    -----']; let n=0;
    for(const v of [...d.c.vlans.keys()].sort((a,b)=>a-b)){ const node='S|'+d.name+'|'+v; if(!st.adj[node]) continue;
      for(const name of this.net.order){ if(name===d.name) continue; for(const x of st.l3[name]||[]){ if(!x.up||x.lo||st.find(x.node)!==st.find(node)) continue; const p=this.net.l2path(node,x.node); if(!p||!p.length||!p[0].outPort) continue;
        const o=d.ifs[p[0].outPort]; const sec=o&&o.ps.on&&o.ps.macs.some(m=>m.mac===this.net.macOfEp(name,x.ifn));
        L.push(String(v).padStart(4)+'    '+this.net.macOfEp(name,x.ifn)+'    '+(sec?'STATIC  ':'DYNAMIC ')+'    '+shortIf(p[0].outPort)); n++; } } }
    L.push(`Total Mac Addresses for this criterion: ${n}`); this.page(L.join('\n')); }
  showArp(){ const d=this.d, L=['Protocol  Address          Age (min)  Hardware Addr   Type   Interface'], rows=[];
    for(const x of this.net.st.l3[d.name]||[]) if(x.up&&x.ip!=null&&!x.lo) rows.push([x.ip,'-',d.mac(x.ifn.split('.')[0]),x.ifn]);
    for(const ipS of Object.keys(this.net.rt.arp[d.name]||{})){ const ip=+ipS; for(const x of this.net.st.l3[d.name]||[]){ if(!x.up||x.ip==null||and4(x.ip,x.mask)!==and4(ip,x.mask)) continue; const nb=this.net.neighbor(d.name,x.ifn,ip,4); if(nb) rows.push([ip,'0',this.net.macOfEp(nb.dev,nb.ifn),x.ifn]); break; } }
    rows.sort((a,b)=>a[0]-b[0]).forEach(r=>L.push('Internet  '+f4(r[0]).padEnd(17)+String(r[1]).padStart(9)+'   '+r[2]+'  ARPA   '+r[3]));
    this.page(L.join('\n')); }
  showSsh(){ const c=this.d.c; if(!c.rsa){ this.page('SSH Disabled - version 1.99\n%Please create RSA keys to enable SSH (and of atleast 768 bits for SSH v2).\nAuthentication methods:publickey,keyboard-interactive,password\nAuthentication timeout: 120 secs; Authentication retries: 3'); return; }
    this.page(`SSH Enabled - version ${c.sshVer===2?'2.0':c.sshVer===1?'1.5':'1.99'}\nAuthentication methods:publickey,keyboard-interactive,password\nAuthentication timeout: 120 secs; Authentication retries: 3\nMinimum expected Diffie Hellman key size : 2048 bits\nIOS Keys in SECSH format(ssh-rsa, base64 encoded): ${c.hostname}.${c.domain}`); }
  showNtp(){ const c=this.d.c; const L=['  address         ref clock       st   when   poll reach  delay  offset   disp'];
    for(const s of c.ntp){ const ok=this.net.canPing(this.d.name,s); L.push(`${ok?'*~':' ~'}${s.padEnd(16)}${ok?'127.127.1.1':'.INIT.'}`.padEnd(32)+(ok?'  3   ':' 16   ')+' 12     64   '+(ok?'377':'  0')+'  1.000  0.250  0.125'); }
    L.push(' * sys.peer, # selected, + candidate, - outlyer, x falseticker, ~ configured'); this.page(L.join('\n')); }
  showVersion(){ const d=this.d; this.page(d.kind==='router'?`Cisco IOS XE Software, Version 16.09.04\nCisco IOS Software [Fuji], ISR Software (X86_64_LINUX_IOSD-UNIVERSALK9-M), Version 16.9.4, RELEASE SOFTWARE (fc2)\n\n${d.c.hostname} uptime is 12 minutes\n\ncisco ${d.M.platform} (1RU) processor with 1795979K/6147K bytes of memory.\n3 Gigabit Ethernet interfaces\nConfiguration register is 0x2102`:
    `Cisco IOS Software, C2960 Software (C2960-LANBASEK9-M), Version 15.2(7)E2, RELEASE SOFTWARE (fc3)\n\n${d.c.hostname} uptime is 12 minutes\n\ncisco WS-C2960-24TT-L (PowerPC405) processor with 65536K bytes of memory.\n24 FastEthernet interfaces\n2 Gigabit Ethernet interfaces\nBase ethernet MAC Address       : ${d.bmac.replace(/\./g,'').match(/../g).join(':').toUpperCase()}\nConfiguration register is 0xF`); }
  showRunIf(n){ const blk=this.ifCfg(n); if(!blk) return this.bad(); this.page(`Building configuration...\n\nCurrent configuration : ${blk.join('\n').length} bytes\n!\n${blk.join('\n')}\nend`); }

  /* --- running-config --- */
  ifCfg(n){ const d=this.d, o=d.ifs[n]; if(!o) return null; const L=[`interface ${n}`];
    if(o.desc!=null) L.push(` description ${o.desc}`);
    if(d.kind==='switch'&&!n.startsWith('Vlan')&&!n.startsWith('Loopback')){
      if(o.sw.access!==1) L.push(` switchport access vlan ${o.sw.access}`);
      if(o.sw.native!==1) L.push(` switchport trunk native vlan ${o.sw.native}`);
      if(o.sw.allowed!=null) L.push(` switchport trunk allowed vlan ${vfmt([...o.sw.allowed])||'none'}`);
      if(o.sw.mode!=='auto') L.push(` switchport mode ${o.sw.mode==='desirable'?'dynamic desirable':o.sw.mode}`);
      if(o.sw.nonego) L.push(' switchport nonegotiate');
      if(o.sw.voice) L.push(` switchport voice vlan ${o.sw.voice}`);
      if(o.ps.max!==1) L.push(` switchport port-security maximum ${o.ps.max}`);
      if(o.ps.viol!=='shutdown') L.push(` switchport port-security violation ${o.ps.viol}`);
      if(o.ps.sticky) L.push(' switchport port-security mac-address sticky');
      o.ps.macs.filter(m=>m.sticky).forEach(m=>L.push(` switchport port-security mac-address sticky ${m.mac}`));
      o.ps.macs.filter(m=>m.stat).forEach(m=>L.push(` switchport port-security mac-address ${m.mac}`));
      if(o.ps.on) L.push(' switchport port-security');
      if(o.ip) L.push(` ip address ${o.ip} ${o.mask}`);
      if(o.arpTrust) L.push(' ip arp inspection trust');
      if(o.speed!=='auto') L.push(` speed ${o.speed}`); if(o.duplex!=='auto') L.push(` duplex ${o.duplex}`);
      if(o.chan) L.push(` channel-group ${o.chan.id} mode ${o.chan.mode}`);
      if(!o.cdp) L.push(' no cdp enable');
      if(o.stp.portfast) L.push(' spanning-tree portfast');
      if(o.stp.bpdu) L.push(` spanning-tree bpduguard ${o.stp.bpdu}`);
      if(o.stp.guard) L.push(` spanning-tree guard ${o.stp.guard}`);
      if(o.snoopTrust) L.push(' ip dhcp snooping trust');
      if(o.shut) L.push(' shutdown');
      return L; }
    if(o.encap) L.push(` encapsulation dot1Q ${o.encap.vlan}${o.encap.native?' native':''}`);
    L.push(o.ip?` ip address ${o.ip} ${o.mask}`:o.dhcp?' ip address dhcp':' no ip address');
    o.helper.forEach(h=>L.push(` ip helper-address ${h}`));
    if(o.acl.in) L.push(` ip access-group ${o.acl.in} in`); if(o.acl.out) L.push(` ip access-group ${o.acl.out} out`);
    if(o.nat) L.push(` ip nat ${o.nat}`);
    if(o.trustAll) L.push(' ip dhcp relay information trust-all');
    if(o.ospf.net) L.push(` ip ospf network ${o.ospf.net}`);
    if(o.ospf.hello!==10) L.push(` ip ospf hello-interval ${o.ospf.hello}`);
    if(o.ospf.dead!==o.ospf.hello*4) L.push(` ip ospf dead-interval ${o.ospf.dead}`);
    if(o.ospf.prio!==1) L.push(` ip ospf priority ${o.ospf.prio}`);
    if(o.ospf.pid!=null) L.push(` ip ospf ${o.ospf.pid} area ${o.ospf.area}`);
    if(o.ospf.cost!=null) L.push(` ip ospf cost ${o.ospf.cost}`);
    if(o.shut) L.push(' shutdown');
    if(o.phys){ if(o.speed!=='auto') L.push(` speed ${o.speed}`); if(o.duplex!=='auto') L.push(` duplex ${o.duplex}`); L.push(' negotiation auto'); }
    if(!o.cdp) L.push(' no cdp enable');
    if(o.ll) L.push(` ipv6 address ${f6(o.ll)} link-local`);
    o.v6.forEach(a=>L.push(a.eui?` ipv6 address ${f6(a.a&M6(64))}/${a.l} eui-64`:` ipv6 address ${f6(a.a)}/${a.l}`));
    if(o.v6en) L.push(' ipv6 enable');
    return L; }
  runCfg(){ const d=this.d, c=d.c, L=[], pw=p=>c.spe?`7 ${type7(p.v)}`:p.v, R=d.kind==='router';
    L.push('!',R?'version 16.9':'version 15.2','no service pad','service timestamps debug datetime msec','service timestamps log datetime msec');
    L.push(c.spe?'service password-encryption':'no service password-encryption');
    if(R) L.push('platform qfp utilization monitor load 80','no platform punt-keepalive disable-kernel-core');
    L.push('!',`hostname ${c.hostname}`,'!','boot-start-marker','boot-end-marker','!');
    if(c.banner!=null&&false) L.push('');
    if(c.secret) L.push(`enable secret ${c.secret.h}`); if(c.enpw) L.push(`enable password ${pw(c.enpw)}`);
    for(const [u,x] of Object.entries(c.users)) L.push(`username ${u}${x.priv!==1?' privilege '+x.priv:''} ${x.type==='secret'?'secret '+x.h:'password '+pw(x)}`);
    L.push('no aaa new-model'); if(!R) L.push('system mtu routing 1500');
    if(!c.lookup) L.push('no ip domain lookup'); if(c.domain) L.push(`ip domain name ${c.domain}`);
    for(const [s,e] of c.dhcp.excl) L.push(`ip dhcp excluded-address ${f4(s)}${e!==s?' '+f4(e):''}`);
    for(const [n,p] of Object.entries(c.dhcp.pools)){ L.push('!',`ip dhcp pool ${n}`); if(p.net!=null) L.push(` network ${f4(p.net)} ${f4(p.mask)}`); if(p.gw.length) L.push(` default-router ${p.gw.join(' ')}`); if(p.dns.length) L.push(` dns-server ${p.dns.join(' ')}`); if(p.domain) L.push(` domain-name ${p.domain}`); if(p.lease) L.push(` lease ${p.lease}`); }
    if(c.snoop.on||c.snoop.vlans.size){ if(c.snoop.vlans.size) L.push(`ip dhcp snooping vlan ${vfmt([...c.snoop.vlans])}`); if(!c.snoop.opt82) L.push('no ip dhcp snooping information option'); if(c.snoop.on) L.push('ip dhcp snooping'); }
    if(c.dai.size) L.push(`ip arp inspection vlan ${vfmt([...c.dai])}`);
    if(c.v6routing) L.push('ipv6 unicast-routing');
    L.push('!','!');
    if(!R){ L.push(`spanning-tree mode ${c.stp.mode}`); if(c.stp.pfDefault) L.push('spanning-tree portfast default'); if(c.stp.bpduDefault) L.push('spanning-tree portfast bpduguard default'); L.push('spanning-tree extend system-id');
      for(const [v,p] of Object.entries(c.stp.prio).sort((a,b)=>a[0]-b[0])) L.push(`spanning-tree vlan ${v} priority ${p}`); L.push('!','vlan internal allocation policy ascending','!'); }
    if(!c.lldp) {} else L.push('lldp run');
    if(!c.cdp) L.push('no cdp run');
    if(c.ssh) {}
    L.push('!');
    for(const n of d.ifNames()){ L.push(...this.ifCfg(n),'!'); }
    if(c.ospf){ const o=c.ospf; L.push(`router ospf ${o.pid}`); if(o.cfgRid!=null) L.push(` router-id ${f4(o.cfgRid)}`); if(o.refbw!==100) L.push(` auto-cost reference-bandwidth ${o.refbw}`);
      if(o.pdef){ L.push(' passive-interface default'); [...o.nopassive].sort(ifOrder).forEach(n=>L.push(` no passive-interface ${n}`)); } else [...o.passive].sort(ifOrder).forEach(n=>L.push(` passive-interface ${n}`));
      o.nets.forEach(n=>L.push(` network ${n.raw}`)); if(o.defo) L.push(` default-information originate${o.defo.always?' always':''}`); L.push('!'); }
    if(R) L.push('ip forward-protocol nd','no ip http server','ip http secure-server');
    else if(c.defgw) L.push(`ip default-gateway ${c.defgw}`);
    for(const [n,p] of Object.entries(c.nat.pools)) L.push(`ip nat pool ${n} ${p.start} ${p.end} netmask ${p.mask}`);
    for(const r of c.nat.rules) L.push(r.type==='static'?`ip nat inside source static ${r.local} ${r.global}`:`ip nat inside source list ${r.list} ${r.type==='if'?'interface '+r.ifn:'pool '+r.pool}${r.overload?' overload':''}`);
    for(const r of c.routes) L.push(`ip route ${f4(r.net)} ${f4(len2m(r.len))}${r.ifn?' '+r.ifn:''}${r.hop!=null?' '+f4(r.hop):''}${r.ad!==1?' '+r.ad:''}`);
    if(c.sshVer) L.push(`ip ssh version ${c.sshVer}`);
    L.push('!');
    for(const [k,a] of Object.entries(c.acls)) if(!a.numbered){ L.push(`ip access-list ${a.type==='std'?'standard':'extended'} ${k}`); a.entries.forEach(e=>L.push(` ${R?e.seq+' ':''}${aceTxt(a.type,e,false)}`)); L.push('!'); }
    for(const h of c.logHosts) L.push(`logging host ${h}`); if(c.logTrap) L.push(`logging trap ${c.logTrap}`);
    for(const k of Object.keys(c.acls).filter(k=>c.acls[k].numbered).sort((a,b)=>a-b)){ const a=c.acls[k]; a.entries.forEach(e=>L.push(`access-list ${k} ${aceTxt(a.type,e,false)}`)); }
    for(const r of c.routes6) L.push(`ipv6 route ${f6(r.net)}/${r.len}${r.ifn?' '+r.ifn:''}${r.hop!=null?' '+f6(r.hop):''}${r.ad!==1?' '+r.ad:''}`);
    for(const s of c.snmp) L.push(`snmp-server community ${s.name} ${s.rw}${s.acl?' '+s.acl:''}`);
    L.push('!');
    if(R) L.push('control-plane','!');
    if(c.banner!=null) L.push(`banner motd ^C${c.banner}^C`);
    L.push('!');
    const blk=(hdr,o,extra)=>{ L.push(hdr); if(o.et&&!(o.et[0]===10&&o.et[1]===0)) L.push(` exec-timeout ${o.et[0]} ${o.et[1]}`); if(o.acl) L.push(` access-class ${o.acl} in`);
      if(o.pw) L.push(` password ${pw(o.pw)}`); if(o.ls) L.push(' logging synchronous'); if(o.login==='line') L.push(' login'); if(o.login==='local') L.push(' login local');
      if(o.ti) L.push(` transport input ${o.ti.join(' ')}`); extra.forEach(x=>L.push(x)); };
    blk('line con 0',c.con,R?[' stopbits 1']:[]);
    if(R) L.push('line aux 0',' stopbits 1');
    blk('line vty 0 4',c.vty,[]);
    blk('line vty 5 15',c.vty2||newLine(),[]);
    L.push('!'); for(const s of c.ntp) L.push(`ntp server ${s}`); if(c.ntpMaster) L.push(`ntp master ${c.ntpMaster}`);
    L.push('!','end','');
    return `Building configuration...\n\nCurrent configuration : ${L.join('\n').length} bytes\n`+L.join('\n'); }
}

/* ================= PC のコマンドプロンプト ================= */
class PcCon{
  constructor(net,dev,term){ this.net=net; this.d=dev; this.home=dev; this.t=term; term.sim=this; this.timers=[]; this.onAfter=null; net.cons[dev.name]=this; this.reset(); }
  reset(){ this.timers.forEach(clearTimeout); this.timers=[]; this.pending=null; this.busy=false; this.booting=false; this.stats={cmds:0,errs:0}; this.t.clear(); this.refresh(); }
  get sess(){ return [{}]; }
  prompt(){ return 'C:\\>'; }
  refresh(){ this.t.setBusy(this.busy); this.t.setPrompt(this.busy?'':this.prompt()); this.t.setMask(false); }
  after(){ this.refresh(); if(this.onAfter) this.onAfter(this); }
  print(s,c){ this.t.print(s,c); }
  note(s){ this.t.print(s,'note'); }
  logMsg(){}
  later(fn,ms){ const id=setTimeout(()=>{ this.timers=this.timers.filter(x=>x!==id); fn(); },ms); this.timers.push(id); }
  ctrlZ(){} ctrlC(){ if(!this.busy) { this.print(this.prompt()+'^C'); this.after(); } } skipBoot(){} moreKey(){}
  complete(text){ const c=['ipconfig','ipconfig /all','ipconfig /renew','ipconfig /release','ping','tracert'].filter(x=>x.startsWith(text.toLowerCase())); return c.length===1?c[0]:null; }
  submit(raw){ if(this.busy) return; this.print(this.prompt()+raw); const line=raw.trim(); if(line){ this.stats.cmds++; this.exec(line); this.net.compute(); } this.after(); }
  exec(line){ const t=line.split(/\s+/), cmd=t[0].toLowerCase(), e=this.d.eth;
    if(cmd==='ipconfig'){ const opt=(t[1]||'').toLowerCase();
      if(opt==='/renew'){ if(!e.dhcp){ this.print('\nこのドリルの PC は固定 IP です（DHCP が有効な PC でだけ使えます）\n'); return; }
        const r=this.net.dhcpRequest(this.d.name);
        if(r.err){ e.ip=`169.254.${(this.d.idx*37)%254+1}.${(this.d.idx*91)%254+1}`; e.mask='255.255.0.0'; e.gw=null; e.dhcpSrv=null;
          this.busy=true; this.refresh(); this.later(()=>{ this.busy=false; this.print('\nAn error occurred while renewing interface Ethernet0 : unable to contact your DHCP server. Request has timed out.\n'); this.after(); },1600); return; }
        e.ip=f4(r.ip); e.mask=f4(r.mask); e.gw=r.gw; e.dns=r.dns; e.dhcpSrv=r.relay?'(relay)':r.serverIp!=null?f4(r.serverIp):null; e.dhcpSrvName=r.server; this.net.learnMac(this.d.name);
        this.ipconfig(false); return; }
      if(opt==='/release'){ e.ip=null; e.mask=null; e.gw=null; e.dhcpSrv=null; this.ipconfig(false); return; }
      this.ipconfig(opt==='/all'); return; }
    if(cmd==='ping'){ const tgt=t.filter(x=>!x.startsWith('-'))[1]; if(!tgt){ this.print('\nUsage: ping target_name\n'); return; } this.ping(tgt); return; }
    if(cmd==='tracert'){ if(!t[1]){ this.print('\nUsage: tracert target_name\n'); return; } this.tracert(t[1]); return; }
    if(cmd==='netsh'){ this.netsh(line); return; }
    if(cmd==='help'||cmd==='?'){ this.t.printLines(['使えるコマンド:','  ipconfig  ipconfig /all  ipconfig /renew  ipconfig /release','  ping <IPv4|IPv6>  tracert <IPv4>','  netsh interface ip set address "Ethernet0" static <IP> <マスク> [<ゲートウェイ>]','  netsh interface ip set address "Ethernet0" dhcp']); return; }
    this.print(`'${t[0]}' is not recognized as an internal or external command,\noperable program or batch file.`); }
  /* Windows の netsh で IPv4 の設定を変える（固定 IP / DHCP） */
  netsh(line){ const e=this.d.eth;
    const m=/^netsh\s+interface\s+(?:ip|ipv4)\s+set\s+address\s+(?:name=)?("[^"]+"|\S+)\s+(?:source=)?(static|dhcp)(?:\s+(?:address=)?(\S+)\s+(?:mask=)?(\S+)(?:\s+(?:gateway=)?(\S+))?)?\s*$/i.exec(line);
    if(!m){ this.print('The syntax supplied for this command is not valid. Check help for the correct syntax.'); this.print('例: netsh interface ip set address "Ethernet0" static 192.168.1.10 255.255.255.0 192.168.1.1'); return; }
    if(!/^"?Ethernet0"?$/i.test(m[1])){ this.print('The filename, directory name, or volume label syntax is incorrect.'); return; }
    if(m[2].toLowerCase()==='dhcp'){ e.dhcp=true; e.ip=null; e.mask=null; e.gw=null; this.print(''); return; }
    const ip=v4(m[3]||''), mk=v4(m[4]||''), gw=m[5]?v4(m[5]):null;
    if(ip==null||mk==null||m2len(mk)<0||(m[5]&&gw==null)){ this.print('The parameter is incorrect.'); return; }
    e.dhcp=false; e.ip=m[3]; e.mask=m[4]; e.gw=m[5]||null; e.dhcpSrv=null; this.print(''); }
  ipconfig(all){ const e=this.d.eth, ll=this.net.llOf(this.d), v6s=this.net.pcV6(this.d).filter(a=>!isLL(a.a));
    const L=['','Windows IP Configuration',''];
    if(all) L.push(`   Host Name . . . . . . . . . . . . : ${this.d.name}`,'');
    L.push('','Ethernet adapter Ethernet0:','');
    if(!this.net.st.phys[this.d.name+'|eth0'].line){ L.push('   Media State . . . . . . . . . . . : Media disconnected',''); this.t.printLines(L); return; }
    L.push('   Connection-specific DNS Suffix  . : ');
    if(all) L.push(`   Physical Address. . . . . . . . . : ${macWin(e.mac)}`,`   DHCP Enabled. . . . . . . . . . . : ${e.dhcp?'Yes':'No'}`);
    v6s.forEach(a=>L.push(`   IPv6 Address. . . . . . . . . . . : ${f6(a.a).toLowerCase()}`));
    L.push(`   Link-local IPv6 Address . . . . . : ${f6(ll).toLowerCase()}%12`);
    if(e.ip){ L.push(e.ip.startsWith('169.254')?`   Autoconfiguration IPv4 Address. . : ${e.ip}`:`   IPv4 Address. . . . . . . . . . . : ${e.ip}`,`   Subnet Mask . . . . . . . . . . . : ${e.mask}`); }
    const gw6=e.v6gw||(e.v6auto&&this.net.raFor(this.d)?f6(this.net.raFor(this.d).ll).toLowerCase()+'%12':null);
    L.push(`   Default Gateway . . . . . . . . . : ${gw6?gw6:''}${gw6&&e.gw?'\n                                       ':''}${e.gw||''}`);
    if(all&&e.dhcp) L.push(`   DHCP Server . . . . . . . . . . . : ${e.dhcpSrv||''}`);
    if(all&&e.dns&&e.dns.length) L.push(`   DNS Servers . . . . . . . . . . . : ${e.dns.join('\n                                       ')}`);
    L.push(''); this.t.printLines(L); }
  ping(tgt){ const net=this.net, fam=v4(tgt)!=null?4:v6(tgt)!=null?6:0; if(!fam){ this.print(`Ping request could not find host ${tgt}. Please check the name and try again.`); return; }
    const dst=fam===4?v4(tgt):v6(tgt); const e=this.d.eth;
    if(fam===4&&!e.ip){ this.print('\nPING: transmit failed. General failure.\n'); return; }
    const lines=['',`Pinging ${tgt} with 32 bytes of data:`]; let ok=0;
    for(let i=0;i<4;i++){ const r=net.echo(this.d.name,dst,fam);
      if(r.c==='!'){ ok++; const ttl=(net.devs[r.dest].kind==='pc'?128:255)-r.hops; lines.push(`Reply from ${tgt}: bytes=32 time<1ms TTL=${ttl}`); }
      else if(r.r&&(r.r.code==='arp')&&r.r.at===this.d.name){ lines.push(`Reply from ${e.ip||'::'}: Destination host unreachable.`); }
      else if(r.c==='U'){ const x=r.r.inIf?net.ifAddr(r.r.at,r.r.inIf):null; lines.push(`Reply from ${x&&x.ip!=null?f4(x.ip):tgt}: Destination net unreachable.`); }
      else if(r.r&&r.r.code==='nogw') lines.push('PING: transmit failed. General failure.');
      else lines.push('Request timed out.'); }
    if(ok) net.learnMac(this.d.name);
    const lost=4-ok;
    lines.push('',`Ping statistics for ${tgt}:`,`    Packets: Sent = 4, Received = ${lines.filter(l=>l.startsWith('Reply')).length}, Lost = ${lost} (${lost*25}% loss),`,'');
    this.busy=true; this.refresh(); let k=0;
    const step=()=>{ if(k<lines.length){ this.print(lines[k]); const slow=/timed out/.test(lines[k]); k++; this.later(step,slow?500:80); return; } this.busy=false; this.after(); };
    step(); }
  tracert(tgt){ const net=this.net, dst=v4(tgt); if(dst==null){ this.print(`Unable to resolve target system name ${tgt}.`); return; }
    const L=['',`Tracing route to ${tgt} over a maximum of 30 hops`,'']; let miss=0;
    for(let ttl=1;ttl<=30;ttl++){ const r=net.echo(this.d.name,dst,4,{ttl}); const h=String(ttl).padStart(3);
      if(r.c==='!'){ L.push(`${h}    <1 ms    <1 ms    <1 ms  ${tgt}`); break; }
      if(r.r&&r.r.code==='ttl'){ const x=net.ifAddr(r.r.at,r.r.inIf); L.push(`${h}    <1 ms    <1 ms    <1 ms  ${x&&x.ip!=null?f4(x.ip):'*'}`); miss=0; continue; }
      if(r.c==='U'){ L.push(`${h}    <1 ms    <1 ms    <1 ms  ${tgt}  reports: Destination net unreachable.`); break; }
      L.push(`${h}     *        *        *     Request timed out.`); if(++miss>=4){ L.push('（このドリルでは応答なしが4回続いたところで止めます）'); break; } }
    L.push('','Trace complete.'); this.t.printLines(L); }
}

window.CCNA={Net,Con,PcCon,v4,f4,v6,f6,p6,m2len,len2m,and4,inv4,isLL,eui64,vlist,vfmt,ifParse,shortIf,aclType,aceMatch,TREE,gline};
})();
