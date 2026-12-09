/* Linux 基本操作ドリルと Linux 完走コースで共有する、疑似 Linux 環境（シェル・ファイルシステム・コマンド・シミュレーター）。
   linux-drill/index.html と linux-course/index.html から読み込む。 */
"use strict";
/* ================= 疑似 Linux 環境 =================
   RHEL 系のディストリビューションを想定する。LANG=C.UTF-8 なので、メッセージは英語、並べ替えはバイト順。
   ファイルシステム、ユーザー、プロセス、サービスをすべてメモリ上に持ち、シェルの解析と展開も自前で行う。
   メッセージの文言は GNU coreutils / findutils / grep / sed / tar の実物の出力に合わせている。 */
const HOST='server1';
const DAY=86400000;
const JST=9*3600000;              // 表示はすべて日本時間
const MON=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const WDAY=['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
const pad2=n=>String(n).padStart(2,'0');
const byteLen=s=>new TextEncoder().encode(s).length;
const jst=t=>new Date(t+JST);     // UTC の getter で日本時間の値を取り出す
function fmtStamp(t){ const d=jst(t); return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth()+1)}-${pad2(d.getUTCDate())} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`; }

/* 練習用のエラー。シェルが受け取ってメッセージを表示する */
class Unsup extends Error{}                       // 実機では動くが、このドリルでは扱わないもの
class ShErr extends Error{ constructor(msg,code){ super(msg); this.code=code==null?1:code; } }
class Usage extends Error{ constructor(msg,code){ super(msg); this.code=code==null?1:code; } }
class Ctl extends Error{ constructor(kind,st){ super(kind); this.kind=kind; this.st=st; } }   // 関数の return
const usage=(cmd,m,code)=>new Usage(`${cmd}: ${m}\nTry '${cmd} --help' for more information.`,code);

/* ================= 仮想ファイルシステム ================= */
const ERRS={ENOENT:'No such file or directory',ENOTDIR:'Not a directory',EACCES:'Permission denied',EISDIR:'Is a directory',EEXIST:'File exists',
  ELOOP:'Too many levels of symbolic links',ENOTEMPTY:'Directory not empty',EPERM:'Operation not permitted',EINVAL:'Invalid argument',ECLOBBER:'cannot overwrite existing file'};
class FsErr extends Error{ constructor(code){ super(ERRS[code]); this.code=code; } }
let inoSeq=33554500;
/* type: f=ファイル d=ディレクトリ l=シンボリックリンク c/b=デバイス
   ファイルの中身は data（文字列）。圧縮ファイルやアーカイブ、実行ファイルは bin に構造のまま持つ */
class Node{
  constructor(type,mode,uid,gid,t){ this.type=type; this.mode=mode; this.uid=uid; this.gid=gid; this.mtime=t; this.ino=inoSeq++; this.nlink=type==='d'?2:1;
    if(type==='d') this.kids=new Map(); else if(type==='l') this.target=''; else { this.data=''; this.bin=null; } }
}
/* bin の形： {kind:'elf',cmd} / {kind:'tar',entries} / {kind:'gz'|'bz2'|'xz', name, inner}。inner は {kind:'text',data} かアーカイブ */
const COMP={gz:{ext:'.gz',rate:.35,head:40},bz2:{ext:'.bz2',rate:.33,head:50},xz:{ext:'.xz',rate:.3,head:60}};
function binSize(b){
  if(b.kind==='elf') return 30000+((b.cmd.length*7919)%90000);
  if(b.kind==='text') return byteLen(b.data);
  if(b.kind==='enc') return encLen(b.enc,b.inner.data);
  if(b.kind==='tar'){ const raw=b.entries.reduce((s,e)=>s+512+(e.type==='f'?Math.ceil(e.size/512)*512:0),0)+1024; return Math.ceil(raw/10240)*10240; }
  return Math.max(COMP[b.kind].head,Math.round(binSize(b.inner)*COMP[b.kind].rate)+COMP[b.kind].head);
}
/* fake は中身を持たずに大きさだけを見せるファイル（コースの「ディスクがいっぱい」で使う） */
function sizeOf(n){ if(n.fake!=null) return n.fake; if(n.type==='d') return 4096; if(n.type==='l') return byteLen(n.target); if(n.type==='c'||n.type==='b') return 0; return n.bin?binSize(n.bin):byteLen(n.data); }
/* iconv で UTF-8 以外にしたファイル（bin.kind==='enc'）のバイト数。日本語の 1 文字は SJIS・EUC-JP で 2 バイト、UTF-16 は全文字 2 バイト＋先頭の BOM */
function encLen(enc,t){ const n=[...t].length, wide=[...t].filter(ch=>ch.charCodeAt(0)>127).length;
  if(enc==='UTF-16') return 2+2*n; if(enc==='UTF-16LE') return 2*n; if(enc==='ISO-2022-JP') return n+wide+6*(t.match(/[^\x00-\x7f]+/g)||[]).length; return n+wide; }
/* 中身を文字列として読む。バイナリは文字化けした列を返す */
function textOf(n){ if(n.type==='c'||n.type==='b') return ''; if(!n.bin) return n.data;
  /* UTF-8 の端末で読むと、日本語の部分だけ化ける。化けたバイトは ? 1 文字で表し、文字数がバイト数と一致するようにする（wc -c が実物と合う） */
  if(n.bin.kind==='enc'){ const t=n.bin.inner.data, e=n.bin.enc;
    if(/^UTF-16/.test(e)) return (e==='UTF-16'?'??':'')+[...t].map(ch=>ch.charCodeAt(0)<128?ch+'\u0000':'??').join('');
    if(e==='ISO-2022-JP') return t.replace(/[^\x00-\x7f]+/g,m=>'\u001b$B'+'??'.repeat([...m].length)+'\u001b(B');   // 日本語の前後に切り替えの印（エスケープシーケンス）が入る
    return [...t].map(ch=>ch.charCodeAt(0)<128?ch:'??').join(''); }
  const seed=binSize(n.bin); let s=n.bin.kind==='elf'?'\u007fELF\u0002\u0001\u0001':n.bin.kind==='gz'?'\u001f�\b\u0000':n.bin.kind==='bz2'?'BZh91AY&SY':n.bin.kind==='xz'?'�7zXZ\u0000':'';
  if(n.bin.kind==='tar') s=(n.bin.entries[0]||{name:''}).name+'\u0000'.repeat(4)+'0000644\u00000001750\u0000';
  for(let i=0;i<48;i++) s+=((seed*(i+3))%7<3)?'�':String.fromCharCode(33+((seed>>(i%13))+i*31)%90);
  return s; }

class FS{
  constructor(now){ this.now=now; this.root=new Node('d',0o555,0,0,now()); }
  /* 権限の判定。b は 4=読み 2=書き 1=実行。root は実行ビットが 1 つもないファイルだけ実行できない */
  can(n,c,b){
    if(c.uid===0){ if(b!==1) return true; return n.type==='d'||(n.mode&0o111)!==0; }
    const m=n.uid===c.uid?(n.mode>>6):c.gids.includes(n.gid)?(n.mode>>3):n.mode; return (m&b)!==0; }
  /* 削除・名前変更の可否。スティッキービットのあるディレクトリでは、所有者か root だけが消せる */
  canUnlink(dir,n,c){ return !this.unlinkErr(dir,n,c); }
  /* 消せない理由。ディレクトリの権限不足は EACCES、スティッキービットによる拒否は EPERM になる */
  unlinkErr(dir,n,c){ if(!this.can(dir,c,2)||!this.can(dir,c,1)) return ERRS.EACCES;
    if((dir.mode&0o1000)&&c.uid!==0&&n.uid!==c.uid&&dir.uid!==c.uid) return ERRS.EPERM; return null; }
  /* カレントディレクトリは物理パス（リンクを含まない絶対パス）で持つ。たどるときは権限を見ない */
  walkRaw(abs){ const st=[{n:this.root,name:''}]; for(const c of abs.split('/').filter(Boolean)){ const top=st[st.length-1].n; const ch=top.type==='d'&&top.kids.get(c); if(!ch) return null; st.push({n:ch.mnt||ch,name:c}); } return st; }
  /* パスの解決。最後の要素が無いときは node=null で、作成先の dir と name を返す */
  resolve(path,cwd,cred,follow=true){
    if(path==='') throw new FsErr('ENOENT');
    let st=path[0]==='/'?[{n:this.root,name:''}]:this.walkRaw(cwd);
    if(!st) throw new FsErr('ENOENT');
    const trail=path.length>1&&path.endsWith('/');
    let q=path.split('/').filter(Boolean), hops=0;
    for(let i=0;i<q.length;i++){
      const c=q[i], last=i===q.length-1, cur=st[st.length-1].n;
      if(cur.type!=='d') throw new FsErr('ENOTDIR');
      if(!this.can(cur,cred,1)) throw new FsErr('EACCES');
      if(c==='.') continue;
      if(c==='..'){ if(st.length>1) st.pop(); continue; }
      const ch=cur.kids.get(c);
      if(!ch){ if(last){ const base=st.slice(1).map(x=>x.name).join('/'); return {node:null,dir:cur,name:c,abs:'/'+(base?base+'/':'')+c,st}; } throw new FsErr('ENOENT'); }
      if(ch.type==='l'&&(!last||follow||trail)){
        if(++hops>40) throw new FsErr('ELOOP');
        if(ch.target[0]==='/') st=[{n:this.root,name:''}];
        q=[...ch.target.split('/').filter(Boolean),...q.slice(i+1)]; i=-1; continue;
      }
      st.push({n:ch.mnt||ch,name:c});   // マウントポイントなら、マウントしたファイルシステムの中へ入る
    }
    const top=st[st.length-1];
    if(trail&&top.n.type!=='d') throw new FsErr('ENOTDIR');
    return {node:top.n,dir:st.length>1?st[st.length-2].n:this.root,name:top.name,abs:'/'+st.slice(1).map(x=>x.name).join('/'),st};
  }
  /* 権限を見ずに取得する（採点と準備用） */
  get(abs,follow=true){ try{ const r=this.resolve(abs,'/',ROOT,follow); return r.node; }catch(e){ if(e instanceof FsErr) return null; throw e; } }
  add(dir,name,n){ dir.kids.set(name,n); if(n.type==='d') dir.nlink++; dir.mtime=this.now(); }
  drop(dir,name){ const n=dir.kids.get(name); dir.kids.delete(name); if(n.type==='d') dir.nlink--; n.nlink--; dir.mtime=this.now(); return n; }
}
const ROOT={uid:0,gid:0,gids:[0],name:'root'};

/* ================= シェルの字句解析と構文解析 =================
   語は引用符を含んだ元の文字列のまま持ち、実行の直前に展開する（bash と同じ順序で展開するため） */
function matchParen(s,i){ let d=0, q=null;
  for(;i<s.length;i++){ const c=s[i];
    if(q){ if(c===q) q=null; else if(c==='\\'&&q==='"') i++; continue; }
    if(c==='\\'){ i++; continue; } if(c==="'"||c==='"'){ q=c; continue; }
    if(c==='(') d++; else if(c===')'){ d--; if(d===0) return i; } }
  return -1; }
function lexShell(src){
  const toks=[]; let cur=null, i=0, start=0; const n=src.length;
  /* 各トークンに行番号を付ける（スクリプトのエラーは「名前: line 行番号:」で始まるため） */
  const lineAt=k=>{ let l=1; for(let j=0;j<k;j++) if(src[j]==='\n') l++; return l; };
  const flush=()=>{ if(cur!==null){ toks.push({t:'w',raw:cur,line:lineAt(start)}); cur=null; } };
  const add=s=>{ if(cur===null) start=i; cur=(cur??'')+s; };
  while(i<n){
    const c=src[i];
    if(cur===null&&c==='#'){ while(i<n&&src[i]!=='\n') i++; continue; }
    if(c===' '||c==='\t'){ flush(); i++; continue; }
    if(c==='\n'){ flush(); toks.push({t:'op',v:'\n'}); i++; continue; }
    if(c==='>'||c==='<'||(c==='&'&&src[i+1]==='>')){
      let fd=null; if(cur!==null){ if(/^\d+$/.test(cur)){ fd=+cur; cur=null; } else flush(); }
      const m=/^(&>>|&>|>>|>&|<&|>\||<<<|<<|>|<)/.exec(src.slice(i))[0]; i+=m.length;
      if(m==='>&'||m==='<&'){ const d=/^(\d+|-)/.exec(src.slice(i));
        if(d){ toks.push({t:'r',op:'dup',fd:fd??(m==='>&'?1:0),to:d[1]}); i+=d[0].length; continue; }
        toks.push({t:'r',op:'&>',fd:null}); continue; }
      toks.push({t:'r',op:m==='>|'?'>':m,fd,force:m==='>|'}); continue;
    }
    if('|&;()'.includes(c)){ flush(); const two=src.slice(i,i+2);
      if(two==='||'||two==='&&'||two===';;'){ toks.push({t:'op',v:two}); i+=2; } else { toks.push({t:'op',v:c}); i++; } continue; }
    if(c==="'"){ const j=src.indexOf("'",i+1); if(j<0) return {incomplete:"'"}; add(src.slice(i,j+1)); i=j+1; continue; }
    if(c==='"'){ let j=i+1;
      while(j<n&&src[j]!=='"'){ if(src[j]==='\\') j++; else if(src[j]==='$'&&src[j+1]==='('){ const e=matchParen(src,j+1); if(e<0) return {incomplete:')'}; j=e; }
        else if(src[j]==='`'){ const e=src.indexOf('`',j+1); if(e<0) return {incomplete:'`'}; j=e; } j++; }
      if(j>=n) return {incomplete:'"'}; add(src.slice(i,j+1)); i=j+1; continue; }
    if(c==='\\'){ if(i+1>=n) return {incomplete:'\\'}; if(src[i+1]==='\n'){ i+=2; continue; } add(src.slice(i,i+2)); i+=2; continue; }
    if(c==='$'&&src[i+1]==='('){ const e=matchParen(src,i+1); if(e<0) return {incomplete:')'}; add(src.slice(i,e+1)); i=e+1; continue; }
    if(c==='$'&&src[i+1]==='{'){ const e=src.indexOf('}',i); if(e<0) return {incomplete:'}'}; add(src.slice(i,e+1)); i=e+1; continue; }
    if(c==='`'){ const e=src.indexOf('`',i+1); if(e<0) return {incomplete:'`'}; add(src.slice(i,e+1)); i=e+1; continue; }
    add(c); i++;
  }
  flush();
  const last=toks[toks.length-1];
  if(last&&last.t==='op'&&['|','&&','||'].includes(last.v)) return {incomplete:last.v};
  return {toks};
}
/* 構文木
   リスト： [{op:';'|'&&'|'||', neg, bg, cmds:[コマンド…]}]   cmds はパイプでつながったコマンドの並び
   コマンド：単純なもの {words:[生の語], redirs:[…]}、または制御構文 {kind:'if'|'for'|'while'|'until'|'case'|'group'|'sub'|'func', …, redirs}
   入力が途中で終わっている（if の fi がまだない など）ときは Incomplete を投げる。対話では続きを待つ > を出す */
class Incomplete extends Error{}
const CLOSERS=new Set(['then','elif','else','fi','do','done','esac','}','in']);
function parseShell(toks){
  let i=0;
  const syn=t=>{ throw new ShErr(`bash: syntax error near unexpected token \`${t==='\n'||t==null?'newline':t}'`,2); };
  const tokText=t=>t?(t.t==='op'?t.v:t.t==='r'?(t.op==='dup'?'>&':t.op):t.raw):null;
  const peek=()=>toks[i], isOp=(t,v)=>!!t&&t.t==='op'&&t.v===v, isW=(t,v)=>!!t&&t.t==='w'&&t.raw===v;
  const lastLine=()=>{ for(let j=i;j>=0;j--) if(toks[j]&&toks[j].line) return toks[j].line; return 1; };
  const skipNL=()=>{ while(isOp(peek(),'\n')) i++; };
  const need=()=>{ if(i>=toks.length) throw new Incomplete(); };
  const expectW=w=>{ need(); if(!isW(peek(),w)) syn(tokText(peek())); i++; };
  function redirs(c){
    while(i<toks.length&&toks[i].t==='r'){ const t=toks[i];
      if(t.op==='<<'||t.op==='<<<') throw new Unsup('ヒアドキュメント（<< と <<<）');
      if(t.op==='dup'){ c.redirs.push(t); i++; continue; }
      const nx=toks[i+1]; if(!nx||nx.t!=='w') syn(tokText(nx));
      c.redirs.push({op:t.op,fd:t.fd,force:t.force,target:nx.raw}); i+=2; }
    return c; }
  function simple(){ const c={words:[],redirs:[],line:(peek()&&peek().line)||lastLine()};
    while(i<toks.length){ const t=toks[i];
      if(t.t==='w'){ c.words.push(t.raw); i++; continue; }
      if(t.t==='r'){ redirs(c); continue; }
      break; }
    if(!c.words.length&&!c.redirs.length) syn(tokText(peek()));
    return c; }
  /* 区切りの予約語（stop）か ) か ;; か入力の終わりまでを 1 つのリストとして読む */
  function list(stop){
    const items=[]; let op=';';
    for(;;){
      skipNL(); const t=peek();
      if(!t||isOp(t,')')||isOp(t,';;')) return items;
      if(t.t==='w'&&stop.has(t.raw)) return items;
      if(t.t==='w'&&CLOSERS.has(t.raw)) syn(t.raw);
      if(t.t==='op'&&t.v!=='('&&t.v!=='!') syn(t.v);
      const pl=pipeline(); pl.op=op; items.push(pl);
      const s=peek();
      if(!s) return items;
      if(isOp(s,'&')){ pl.bg=true; i++; op=';'; continue; }
      if(isOp(s,'&&')||isOp(s,'||')){ op=s.v; i++; skipNL(); need(); continue; }
      if(isOp(s,';')||isOp(s,'\n')){ op=';'; i++; continue; }
      if(isOp(s,')')||isOp(s,';;')) return items;
      syn(tokText(s));
    } }
  function pipeline(){
    let neg=false; if(isW(peek(),'!')){ neg=true; i++; }
    const cmds=[command()];
    while(isOp(peek(),'|')){ i++; skipNL(); need(); cmds.push(command()); }
    return {cmds,neg}; }
  const body=(stop,what)=>{ const l=list(new Set(stop)); if(!l.length){ need(); syn(tokText(peek())); } return l; };
  function command(){
    const t=peek();
    if(isOp(t,'(')){ i++; const b=body([')']); need(); if(!isOp(peek(),')')) syn(tokText(peek())); i++; return redirs({kind:'sub',body:b,redirs:[]}); }
    if(t.t!=='w') syn(tokText(t));
    switch(t.raw){
      case 'if': { i++; const clauses=[]; let els=null;
        for(;;){ const cond=body(['then']); expectW('then'); const b=body(['elif','else','fi']); clauses.push({cond,body:b});
          need(); if(isW(peek(),'elif')){ i++; continue; }
          if(isW(peek(),'else')){ i++; els=body(['fi']); } expectW('fi'); break; }
        return redirs({kind:'if',clauses,els,redirs:[]}); }
      case 'for': { i++; need(); const nm=peek(); if(nm.t!=='w'||!/^[A-Za-z_][A-Za-z0-9_]*$/.test(nm.raw)){ if(isOp(nm,'(')) throw new Unsup('for (( )) の形'); syn(tokText(nm)); } i++;
        let words=null; skipNL(); need();
        if(isW(peek(),'in')){ i++; words=[]; while(peek()&&peek().t==='w'){ words.push(peek().raw); i++; } need(); if(isOp(peek(),';')||isOp(peek(),'\n')) i++; else syn(tokText(peek())); }
        else if(isOp(peek(),';')) i++;
        skipNL(); expectW('do'); const b=body(['done']); expectW('done');
        return redirs({kind:'for',name:nm.raw,words,body:b,redirs:[]}); }
      case 'while': case 'until': { i++; const cond=body(['do']); expectW('do'); const b=body(['done']); expectW('done');
        return redirs({kind:t.raw,cond,body:b,redirs:[]}); }
      case 'case': { i++; need(); const w=peek(); if(w.t!=='w') syn(tokText(w)); i++; skipNL(); expectW('in'); const clauses=[];
        for(;;){ skipNL(); need(); if(isW(peek(),'esac')){ i++; break; }
          if(isOp(peek(),'(')) i++;
          const pats=[]; for(;;){ need(); const p=peek(); if(p.t!=='w') syn(tokText(p)); pats.push(p.raw); i++; need(); if(isOp(peek(),'|')){ i++; continue; } break; }
          if(!isOp(peek(),')')) syn(tokText(peek())); i++;
          const b=list(new Set(['esac'])); clauses.push({pats,body:b});
          skipNL(); need(); if(isOp(peek(),';;')){ i++; continue; } if(isW(peek(),'esac')){ i++; break; } syn(tokText(peek())); }
        return redirs({kind:'case',word:w.raw,clauses,redirs:[]}); }
      case '{': { i++; const b=body(['}']); expectW('}'); return redirs({kind:'group',body:b,redirs:[]}); }
      case 'function': { i++; need(); const nm=peek(); if(nm.t!=='w') syn(tokText(nm)); i++;
        if(isOp(peek(),'(')){ i++; if(!isOp(peek(),')')) syn(tokText(peek())); i++; }
        skipNL(); need(); return {kind:'func',name:nm.raw,body:command(),redirs:[]}; }
      case '[[': throw new Unsup('[[ ]] による条件式（このドリルでは [ ] か test を使ってください）');
    }
    /* name() { … } の関数定義 */
    if(/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(t.raw)&&isOp(toks[i+1],'(')&&isOp(toks[i+2],')')){ i+=3; skipNL(); need(); return {kind:'func',name:t.raw,body:command(),redirs:[]}; }
    if(isOp(toks[i+1],'(')) syn('(');
    return simple();
  }
  const items=list(new Set());
  if(i<toks.length) syn(tokText(peek()));
  return items;
}
/* 構文木の中の単純なコマンドをすべてたどる（パスワードを聞く準備で使う） */
function eachSimple(items,fn){
  const lists=c=>c.kind==='if'?[...c.clauses.flatMap(x=>[x.cond,x.body]),c.els||[]]:c.kind==='case'?c.clauses.map(x=>x.body):c.kind==='func'?[]:c.kind?[c.cond||[],c.body]:[];
  for(const it of items) for(const c of it.cmds){ if(!c.kind) fn(c); else for(const l of lists(c)) eachSimple(l,fn); } }

/* ================= 語の展開 =================
   順序は bash と同じ：ブレース展開 → チルダ・変数・コマンド置換 → 単語分割 → パス名展開（グロブ） → 引用符の除去 */
function splitTopComma(s){ const out=[]; let d=0, q=null, last=0;
  for(let i=0;i<s.length;i++){ const c=s[i];
    if(q){ if(c===q) q=null; continue; } if(c==='\\'){ i++; continue; } if(c==="'"||c==='"'){ q=c; continue; }
    if(c==='{') d++; else if(c==='}') d--; else if(c===','&&d===0){ out.push(s.slice(last,i)); last=i+1; } }
  out.push(s.slice(last)); return out; }
function braceExpand(raw){
  let depth=0, start=-1, q=null;
  for(let i=0;i<raw.length;i++){ const c=raw[i];
    if(q){ if(c===q) q=null; else if(c==='\\'&&q==='"') i++; continue; }
    if(c==='\\'){ i++; continue; }
    if(c==="'"||c==='"'){ q=c; continue; }
    if(c==='$'&&raw[i+1]==='{'){ const e=raw.indexOf('}',i); if(e>0){ i=e; continue; } }
    if(c==='{'){ if(depth===0) start=i; depth++; }
    else if(c==='}'&&depth>0){ depth--; if(depth!==0) continue;
      const inner=raw.slice(start+1,i), pre=raw.slice(0,start), post=raw.slice(i+1);
      let alts=null; const parts=splitTopComma(inner);
      if(parts.length>1) alts=parts;
      else { let m=/^(-?\d+)\.\.(-?\d+)$/.exec(inner);
        if(m){ const a=+m[1], b=+m[2], w=(/^-?0\d/.test(m[1])||/^-?0\d/.test(m[2]))?Math.max(m[1].length,m[2].length):0; alts=[];
          for(let k=a;a<=b?k<=b:k>=b;k+=a<=b?1:-1) alts.push(w?String(k).padStart(w,'0'):String(k)); }
        else if((m=/^([A-Za-z])\.\.([A-Za-z])$/.exec(inner))){ const a=m[1].charCodeAt(0), b=m[2].charCodeAt(0); alts=[]; for(let k=a;a<=b?k<=b:k>=b;k+=a<=b?1:-1) alts.push(String.fromCharCode(k)); } }
      if(alts) return alts.flatMap(a=>braceExpand(pre+a+post));
      return braceExpand(post).map(r=>raw.slice(0,i+1)+r);
    }
  }
  return [raw];
}
/* $(( )) の整数の計算。+ - * / % と括弧、変数名に対応する */
function arith(src,env){
  const t=src.match(/\d+|[A-Za-z_][A-Za-z0-9_]*|\$?[A-Za-z_][A-Za-z0-9_]*|[-+*/%()]|\S/g)||[]; let i=0;
  const bad=()=>{ throw new ShErr(`bash: ${src.trim()}: syntax error in expression (error token is "${t.slice(i).join(' ')}")`); };
  const atom=()=>{ const x=t[i++]; if(x==null) bad();
    if(x==='('){ const v=sum(); if(t[i++]!==')') bad(); return v; }
    if(x==='-') return -atom(); if(x==='+') return atom();
    if(/^\d+$/.test(x)) return parseInt(x,10);
    if(/^\$?[A-Za-z_]/.test(x)){ const v=env.get(x.replace(/^\$/,'')); return /^\s*-?\d+\s*$/.test(v)?parseInt(v,10):0; }
    i--; bad(); };
  const prod=()=>{ let v=atom(); while(['*','/','%'].includes(t[i])){ const op=t[i++], r=atom();
    if((op==='/'||op==='%')&&r===0) throw new ShErr(`bash: ${src.trim()}: division by 0 (error token is "${String(r)}")`);
    v=op==='*'?v*r:op==='/'?Math.trunc(v/r):v%r; } return v; };
  const sum=()=>{ let v=prod(); while(t[i]==='+'||t[i]==='-'){ const op=t[i++], r=prod(); v=op==='+'?v+r:v-r; } return v; };
  const v=sum(); if(i<t.length) bad(); return v;
}
/* $… の読み取り。戻り値 {v:値, end:次の位置}。$ の後が変数でなければ null（$ をそのまま文字として扱う） */
function readDollar(raw,i,env){
  const nx=raw[i+1];
  if(nx==='('){ const e=matchParen(raw,i+1); const inner=raw.slice(i+2,e);
    if(inner.startsWith('(')&&inner.endsWith(')')) return {v:String(arith(inner.slice(1,-1),env)),end:e+1};
    return {v:env.subst(inner),end:e+1}; }
  if(nx==='{'){ const e=raw.indexOf('}',i); const body=raw.slice(i+2,e);
    if(/^#[A-Za-z_][A-Za-z0-9_]*$/.test(body)) return {v:String([...env.get(body.slice(1))].length),end:e+1};
    if(/^([A-Za-z_][A-Za-z0-9_]*|\d+|[?$#@*])$/.test(body)) return {v:env.get(body),end:e+1};
    throw new ShErr(`bash: \${${body}}: bad substitution`); }
  let m=/^[A-Za-z_][A-Za-z0-9_]*/.exec(raw.slice(i+1));
  if(m) return {v:env.get(m[0]),end:i+1+m[0].length};
  if(nx&&/[0-9?$#@*!-]/.test(nx)) return {v:env.get(nx),end:i+2};
  return null;
}
/* 1 語を展開して「欄」の配列を返す。欄は文字ごとに、グロブとして働くか（引用符の外か）を持つ */
function expandWord(raw,env,nosplit){
  if(raw==='"$@"') return env.pos().map(s=>({c:[...s],a:[...s].map(()=>false)}));
  const fields=[]; let cur=null;
  const touch=()=>{ if(!cur) cur={c:[],a:[]}; };
  const push=(ch,act)=>{ touch(); cur.c.push(ch); cur.a.push(act); };
  const end=()=>{ if(cur){ fields.push(cur); cur=null; } };
  const addExp=(val,quoted)=>{ if(quoted||nosplit){ touch(); for(const ch of val) push(ch,false); return; }
    for(const p of val.split(/([ \t\n]+)/)){ if(/^[ \t\n]+$/.test(p)) end(); else for(const ch of p) push(ch,true); } };
  let i=0; const n=raw.length;
  const tm=/^~([A-Za-z0-9_.-]*)(?=\/|$)/.exec(raw);
  if(tm){ const h=tm[1]?env.homeOf(tm[1]):env.get('HOME'); if(h!=null){ touch(); for(const ch of h) push(ch,false); i=tm[0].length; } }
  while(i<n){ const c=raw[i];
    if(c==="'"){ const j=raw.indexOf("'",i+1); touch(); for(const ch of raw.slice(i+1,j)) push(ch,false); i=j+1; continue; }
    if(c==='"'){ touch(); i++;
      while(i<n&&raw[i]!=='"'){ const d=raw[i];
        if(d==='\\'&&'$`"\\'.includes(raw[i+1])){ push(raw[i+1],false); i+=2; continue; }
        if(d==='$'){ const r=readDollar(raw,i,env); if(r){ addExp(r.v,true); i=r.end; continue; } }
        if(d==='`'){ const e=raw.indexOf('`',i+1); addExp(env.subst(raw.slice(i+1,e)),true); i=e+1; continue; }
        push(d,false); i++; }
      i++; continue; }
    if(c==='\\'){ push(raw[i+1],false); i+=2; continue; }
    if(c==='$'){ const r=readDollar(raw,i,env); if(r){ addExp(r.v,false); i=r.end; continue; } }
    if(c==='`'){ const e=raw.indexOf('`',i+1); addExp(env.subst(raw.slice(i+1,e)),false); i=e+1; continue; }
    push(c,!nosplit); i++;
  }
  end();
  return fields;
}
const expandOne=(raw,env)=>expandWord(raw,env,true).map(f=>f.c.join('')).join(' ');
/* グロブのパターンを正規表現にする。act=false の文字（引用符の中）は普通の文字として扱う */
const POSIX_CLASS={alpha:'A-Za-z',digit:'0-9',alnum:'A-Za-z0-9',upper:'A-Z',lower:'a-z',space:' \\t\\n\\r\\f\\v',blank:' \\t',punct:'!-\\/:-@\\[-`{-~',xdigit:'0-9A-Fa-f'};
const reEsc=s=>s.replace(/[.*+?^${}()|[\]\\\/]/g,'\\$&');
function globRe(cs,as){
  let re='^';
  for(let k=0;k<cs.length;k++){ const ch=cs[k], act=as?as[k]:true;
    if(act&&ch==='*'){ re+='[^/]*'; continue; }
    if(act&&ch==='?'){ re+='[^/]'; continue; }
    if(act&&ch==='['){ let j=k+1; if(cs[j]==='!'||cs[j]==='^') j++; if(cs[j]===']') j++;
      while(j<cs.length&&cs[j]!==']'){ if(cs[j]==='['&&cs[j+1]===':'){ const e=cs.indexOf(']',j+2); if(e>0) j=e; } j++; }
      if(j<cs.length){ let body=cs.slice(k+1,j).join(''), neg=false; if(body[0]==='!'||body[0]==='^'){ neg=true; body=body.slice(1); }
        body=body.replace(/\\/g,'\\\\').replace(/\[:(\w+):\]/g,(m,n)=>POSIX_CLASS[n]||'').replace(/^\]/,'\\]');
        re+='['+(neg?'^':'')+body+']'; k=j; continue; } }
    re+=reEsc(ch); }
  return new RegExp(re+'$');
}
const hasGlob=(cs,as)=>cs.some((ch,k)=>(as?as[k]:true)&&(ch==='*'||ch==='?'||ch==='['));
function globField(f,ctx){
  const s=f.c.join('');
  if(!hasGlob(f.c,f.a)) return [s];
  const comps=[]; let cc=[], ca=[];
  f.c.forEach((ch,k)=>{ if(ch==='/'){ comps.push([cc,ca]); cc=[]; ca=[]; } else { cc.push(ch); ca.push(f.a[k]); } });
  comps.push([cc,ca]);
  const abs=s[0]==='/';
  let paths=[abs?'/':''];
  const join=(p,n)=>p===''?n:p==='/'?'/'+n:p+'/'+n;
  comps.forEach(([cs,as],k)=>{ if(k===0&&abs) return; if(!cs.length) return;
    if(!hasGlob(cs,as)){ const lit=cs.join(''); paths=paths.map(p=>join(p,lit)); return; }
    const re=globRe(cs,as), dot=cs[0]==='.'; const next=[];
    for(const p of paths){ let r; try{ r=ctx.res(p===''?'.':p); }catch(e){ continue; }
      if(!r.node||r.node.type!=='d'||!ctx.fs.can(r.node,ctx.cred,4)) continue;
      for(const name of [...r.node.kids.keys()].sort(byteCmp)){ if(name[0]==='.'&&!dot) continue; if(re.test(name)) next.push(join(p,name)); } }
    paths=next; });
  const hits=paths.filter(p=>{ try{ const r=ctx.res(p,false); return !!r.node; }catch(e){ return false; } });
  return hits.length?hits:[s];
}
const byteCmp=(a,b)=>a<b?-1:a>b?1:0;

/* ================= 出力先（標準出力・標準エラー・パイプ・ファイル） ================= */
const bufSink=()=>{ const o={tty:false,buf:'',write(s){ o.buf+=s; }}; return o; };
const nullSink={tty:false,write(){}};
function fileSink(fs,node){ return {tty:false,node,write(s){ if(!s) return; node.data+=s; node.bin=null; node.mtime=fs.now(); }}; }

/* ================= シェル ================= */
class Shell{
  fork(){ const s=Object.assign(new Shell(),this); s.vars=new Map([...this.vars].map(([k,v])=>[k,{...v}])); s.aliases=new Map(this.aliases);
    s.funcs=new Map(this.funcs||[]); s.traps={...(this.traps||{})}; s.localStack=[]; s.jump=null; return s; }
  /* 関数・ローカル変数・トラップなど、スクリプト用の状態を初期化する */
  initScript(){ this.funcs=this.funcs||new Map(); this.traps=this.traps||{}; this.localStack=this.localStack||[]; this.loopDepth=0; this.funcDepth=0; this.condDepth=0; this.jump=null; return this; }
  get(k){ const e=this.vars.get(k); return e?e.v:''; }
  set(k,v,x){ const e=this.vars.get(k); this.vars.set(k,{v,x:x??(e?e.x:false)}); }
}
/* コマンドに渡す実行時の情報 */
class Ctx{
  constructor(sim,sh,argv,io,av,cnode,name){ this.sim=sim; this.sh=sh; this.argv=argv; this.io=io; this.av=av||[]; this.cnode=cnode; this.name=name; this.fs=sim.fs; this.cred=sh.cred; }
  out(s){ this.io.stdout.write(s); }
  err(s){ this.io.stderr.write(s); }
  get tty(){ return !!this.io.stdout.tty; }
  res(p,follow=true){ return this.fs.resolve(p,this.sh.cwd,this.cred,follow); }
  /* 見つからないときも例外にせず {err} を返す */
  look(p,follow=true){ try{ const r=this.res(p,follow); if(!r.node) return {err:new FsErr('ENOENT'),r}; return r; }catch(e){ if(e instanceof FsErr) return {err:e}; throw e; } }
  /* 標準入力の残りをすべて読む。パイプやリダイレクトの入力は {s, pos}（読んだ位置を覚え、while read で 1 行ずつ読めるようにする） */
  stdin(){ const s=this.io.stdin; if(s==null){ this.sim.ttyWait(this.name); return ''; } if(typeof s==='string') return s; const r=s.s.slice(s.pos); s.pos=s.s.length; return r; }
  read(p){ if(p==='-') return this.stdin(); const r=this.res(p); if(!r.node) throw new FsErr('ENOENT'); if(r.node.type==='d') throw new FsErr('EISDIR'); if(!this.can(r.node,4)) throw new FsErr('EACCES'); return textOf(r.node); }
  create(r,type,mode){ return this.sim.create(r,type,this.sh,mode); }
  can(n,b){ return this.fs.can(n,this.cred,b); }
  owner(n){ return this.cred.uid===0||n.uid===this.cred.uid; }
}
/* GNU 形式のオプション解析。オプションは引数の途中に置いてもよい（-- 以降は除く） */
function getopt(cmd,args,spec,long={},code=1){
  const o={}, rest=[];
  for(let i=0;i<args.length;i++){ const a=args[i];
    if(a==='--'){ rest.push(...args.slice(i+1)); break; }
    if(a.startsWith('--')){ const eq=a.indexOf('='), k=eq<0?a.slice(2):a.slice(2,eq); const m=long[k];
      if(m==null) throw usage(cmd,`unrecognized option '${a}'`,code);
      if(m.endsWith(':')){ const key=m.slice(0,-1); const v=eq<0?args[++i]:a.slice(eq+1); if(v==null) throw usage(cmd,`option '--${k}' requires an argument`,code); o[key]=v; (o['@'+key]=o['@'+key]||[]).push(v); }
      else o[m]=(o[m]||0)+1;
      continue; }
    if(a[0]==='-'&&a.length>1){
      for(let j=1;j<a.length;j++){ const ch=a[j], p=spec.indexOf(ch);
        if(p<0||ch===':') throw usage(cmd,`invalid option -- '${ch}'`,code);
        if(spec[p+1]===':'){ const v=j+1<a.length?a.slice(j+1):args[++i]; if(v==null) throw usage(cmd,`option requires an argument -- '${ch}'`,code); o[ch]=v; (o['@'+ch]=o['@'+ch]||[]).push(v); break; }
        o[ch]=(o[ch]||0)+1; }
      continue; }
    rest.push(a); }
  return {o,args:rest};
}
const basename=p=>{ const s=p.replace(/\/+$/,''); return s===''?'/':s.slice(s.lastIndexOf('/')+1); };
const dirname=p=>{ const s=p.replace(/\/+$/,''); const i=s.lastIndexOf('/'); return i<0?'.':i===0?'/':s.slice(0,i); };
const joinP=(a,b)=>a.endsWith('/')?a+b:a+'/'+b;
const oct4=m=>(m&0o7777).toString(8).padStart(4,'0');
function linesOf(t){ if(t==='') return {ls:[],nl:true}; const nl=t.endsWith('\n'); const ls=(nl?t.slice(0,-1):t).split('\n'); return {ls,nl}; }
const unlines=(ls,nl=true)=>ls.length?ls.join('\n')+(nl?'\n':''):'';
function modeStr(n){ let s={f:'-',d:'d',l:'l',c:'c',b:'b'}[n.type]; const m=n.mode;
  for(const [sh,bit,ch] of [[6,0o4000,'s'],[3,0o2000,'s'],[0,0o1000,'t']]){ const b=(m>>sh)&7; s+=(b&4?'r':'-')+(b&2?'w':'-'); const x=b&1; s+=(m&bit)?(x?ch:ch.toUpperCase()):(x?'x':'-'); }
  return s; }
/* ls の日時。半年以内なら時刻、それより前なら年を出す */
function lsDate(t,now){ const d=jst(t); const recent=now-t<182*DAY&&t<=now+3600000;
  return `${MON[d.getUTCMonth()]} ${String(d.getUTCDate()).padStart(2)} `+(recent?`${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`:` ${d.getUTCFullYear()}`); }
function human(n){ if(n<1024) return String(n); const u='KMGT'; let v=n, k=-1; do{ v/=1024; k++; }while(v>=1024&&k<3);
  const r=Math.ceil(v*10)/10; return r<10?r.toFixed(1)+u[k]:Math.ceil(v)+u[k]; }
/* 端末に出すときの複数列表示（GNU ls と同じく、縦に並べてから横へ） */
function columns(names,width=80){
  const n=names.length; if(!n) return ''; const L=names.map(s=>[...s].length);
  for(let cols=Math.min(n,Math.max(1,Math.floor(width/3)));cols>=1;cols--){
    const rows=Math.ceil(n/cols), rc=Math.ceil(n/rows), w=[];
    for(let ci=0;ci<rc;ci++){ let m=0; for(let r=0;r<rows;r++){ const k=ci*rows+r; if(k<n) m=Math.max(m,L[k]); } w.push(m); }
    if(w.reduce((a,b)=>a+b,0)+2*(rc-1)<=width||cols===1){
      const out=[]; for(let r=0;r<rows;r++){ let line=''; for(let ci=0;ci<rc;ci++){ const k=ci*rows+r; if(k>=n) continue; const last=(ci+1)*rows+r>=n; line+=last?names[k]:names[k]+' '.repeat(w[ci]-L[k]+2); } out.push(line); }
      return out.join('\n')+'\n'; } }
}
/* chmod の権限指定を適用する。数値（640）と記号（u+x,g-w,o=r,+t など）の両方。不正なら null */
function applyMode(spec,cur,isDir,umask){
  if(/^[0-7]{1,5}$/.test(spec)){ let m=parseInt(spec,8)&0o7777;
    /* GNU chmod は、ディレクトリの SUID/SGID を 4 桁以下の数値指定では消さない */
    if(isDir&&spec.length<5) m|=cur&0o6000; return m; }
  let m=cur;
  for(const cl of spec.split(',')){
    const mm=/^([ugoa]*)((?:[-+=][rwxXst]*)+)$/.exec(cl); if(!mm) return null;
    const noWho=!mm[1]; const W=new Set((mm[1]||'a').replace(/a/g,'ugo').split(''));
    for(const [,op,perms] of mm[2].matchAll(/([-+=])([rwxXst]*)/g)){
      let bits=0;
      for(const p of perms){
        const x=p==='x'||(p==='X'&&(isDir||(cur&0o111)));
        if(p==='r'||p==='w'||x){ const b=p==='r'?4:p==='w'?2:1; if(W.has('u')) bits|=b<<6; if(W.has('g')) bits|=b<<3; if(W.has('o')) bits|=b; }
        else if(p==='s'){ if(W.has('u')) bits|=0o4000; if(W.has('g')) bits|=0o2000; }
        else if(p==='t'){ if(W.has('o')) bits|=0o1000; } }
      if(noWho) bits&=~umask;   // 対象を書かないと umask で隠したビットは変えない
      const mask=(W.has('u')?0o4700:0)|(W.has('g')?0o2070:0)|(W.has('o')?0o1007:0);
      if(op==='+') m|=bits; else if(op==='-') m&=~bits; else m=(m&~mask)|bits;
    } }
  return m;
}
/* POSIX の正規表現（BRE / ERE）を JavaScript の正規表現の文字列にする */
function posixRe(p,ere){
  let out='', i=0;
  while(i<p.length){ const ch=p[i];
    if(ch==='\\'){ const nx=p[i+1]; if(nx==null) throw new ShErr('Trailing backslash');
      if('(){}|+?'.includes(nx)){ out+=ere?'\\'+nx:nx; i+=2; continue; }
      if(nx==='<'||nx==='>'){ out+='\\b'; i+=2; continue; }
      if(/[0-9wWsSbB]/.test(nx)){ out+='\\'+nx; i+=2; continue; }
      out+=reEsc(nx); i+=2; continue; }
    if(ch==='['){ let j=i+1; if(p[j]==='^') j++; if(p[j]===']') j++;
      while(j<p.length&&p[j]!==']'){ if(p[j]==='['&&p[j+1]===':'){ const e=p.indexOf(':]',j+2); if(e>0){ j=e+2; continue; } } j++; }
      if(j>=p.length) throw new ShErr('Unmatched [, [^, [:, [., or [=');
      let body=p.slice(i+1,j), neg=''; if(body[0]==='^'){ neg='^'; body=body.slice(1); }
      body=body.replace(/\\/g,'\\\\').replace(/\[:(\w+):\]/g,(m,n)=>POSIX_CLASS[n]||'').replace(/^\]/,'\\]').replace(/\[(?!:)/g,'\\[');
      out+='['+neg+body+']'; i=j+1; continue; }
    if(!ere&&'(){}|+?'.includes(ch)){ out+='\\'+ch; i++; continue; }
    if(ch==='*'&&(out===''||out==='^'||(ere&&/[(|]$/.test(out)))){ out+='\\*'; i++; continue; }
    if(ch==='/'){ out+='\\/'; i++; continue; }
    out+=ch; i++; }
  return out;
}
function makeRe(c,p,ere,flags){ try{ return new RegExp(posixRe(p,ere),flags); }catch(e){ if(e instanceof ShErr) throw new ShErr(`${c}: ${e.message}`,2); throw new ShErr(`${c}: Invalid regular expression`,2); } }

const CMDS={}, BUILTIN={};
const def=(names,dir,fn)=>names.split(' ').forEach(n=>{ CMDS[n]={dir,fn}; });
const B=(names,fn)=>names.split(' ').forEach(n=>{ BUILTIN[n]=fn; });

/* ---- 場所の移動と確認 ---- */
B('cd',c=>{
  const a=c.argv.slice(1).filter(x=>x!=='-P'&&x!=='-L'); const sh=c.sh;
  if(a.length>1){ c.err('bash: cd: too many arguments\n'); return 1; }
  let p=a[0], show=false;
  if(p==null||p===''){ p=sh.get('HOME'); if(!p){ c.err('bash: cd: HOME not set\n'); return 1; } }
  if(p==='-'){ p=sh.get('OLDPWD'); if(!p){ c.err('bash: cd: OLDPWD not set\n'); return 1; } show=true; }
  const r=c.look(p);
  if(r.err){ c.err(`bash: cd: ${p}: ${r.err.message}\n`); return 1; }
  if(r.node.type!=='d'){ c.err(`bash: cd: ${p}: Not a directory\n`); return 1; }
  if(!c.can(r.node,1)){ c.err(`bash: cd: ${p}: Permission denied\n`); return 1; }
  sh.set('OLDPWD',sh.cwd); sh.cwd=r.abs; sh.set('PWD',r.abs); if(show) c.out(r.abs+'\n');
});
B('pwd',c=>{ c.out(c.sh.cwd+'\n'); });
def('pwd','/usr/bin',c=>{ c.out(c.sh.cwd+'\n'); });

def('ls','/usr/bin',c=>{
  const {o,args}=getopt('ls',c.argv.slice(1),'aAldihRrtS1F',{all:'a','almost-all':'A',directory:'d',inode:'i','human-readable':'h',recursive:'R',reverse:'r',classify:'F'},2);
  const sim=c.sim, now=c.fs.now(); let st=0;
  const ops=args.length?args:['.'], files=[], dirs=[];
  for(const p of ops){ const r=c.look(p,!(o.l||o.d||o.F));
    if(r.err){ c.err(`ls: cannot access '${p}': ${r.err.message}\n`); st=2; continue; }
    (r.node.type==='d'&&!o.d?dirs:files).push({name:p,n:r.node}); }
  const sortE=a=>{ a.sort((x,y)=>o.t?(y.n.mtime-x.n.mtime)||byteCmp(x.name,y.name):o.S?(sizeOf(y.n)-sizeOf(x.n))||byteCmp(x.name,y.name):byteCmp(x.name,y.name)); if(o.r) a.reverse(); return a; };
  const suffix=n=>!o.F?'':n.type==='d'?'/':n.type==='l'?'@':(n.mode&0o111)?'*':'';
  const show=list=>{
    if(!list.length) return;
    if(o.l){
      const rows=list.map(({name,n})=>({ino:String(n.ino),mode:modeStr(n),nl:String(n.nlink),own:sim.uname(n.uid),grp:sim.gname(n.gid),
        size:(n.type==='c'||n.type==='b')?`${n.dev[0]}, ${n.dev[1]}`:o.h?human(sizeOf(n)):String(sizeOf(n)),date:lsDate(n.mtime,now),
        name:name+(n.type==='l'?' -> '+n.target:suffix(n))}));
      const w=k=>Math.max(...rows.map(r=>r[k].length));
      const W={ino:w('ino'),nl:w('nl'),own:w('own'),grp:w('grp'),size:w('size')};
      c.out(rows.map(r=>(o.i?r.ino.padStart(W.ino)+' ':'')+`${r.mode} ${r.nl.padStart(W.nl)} ${r.own.padEnd(W.own)} ${r.grp.padEnd(W.grp)} ${r.size.padStart(W.size)} ${r.date} ${r.name}`).join('\n')+'\n');
      return; }
    const names=list.map(({name,n})=>(o.i?n.ino+' ':'')+name+suffix(n));
    c.out(c.tty&&!o['1']?columns(names):names.join('\n')+'\n');
  };
  const listDir=(p,n)=>{
    if(!c.can(n,4)){ c.err(`ls: cannot open directory '${p}': Permission denied\n`); st=2; return; }
    const list=[...n.kids].filter(([k])=>o.a||o.A||k[0]!=='.').map(([k,v])=>({name:k,n:v}));
    if(o.a){ const up=c.look(joinP(p,'..')); list.push({name:'.',n},{name:'..',n:up.err?n:up.node}); }
    sortE(list);
    if(o.l){ const tot=list.reduce((s,{n:x})=>s+(x.type==='f'?Math.ceil(sizeOf(x)/4096)*4:x.type==='d'?4:0),0); c.out(`total ${o.h?human(tot*1024):tot}\n`); }
    show(list);
    if(o.R) for(const e of list){ if(e.n.type!=='d'||e.name==='.'||e.name==='..') continue; const sub=joinP(p,e.name); c.out(`\n${sub}:\n`); listDir(sub,e.n); }
  };
  show(sortE(files));
  const many=ops.length>1||o.R;
  sortE(dirs).forEach((d,k)=>{ if(files.length||k>0) c.out('\n'); if(many) c.out(`${d.name}:\n`); listDir(d.name,d.n); });
  return st;
});

/* ---- ファイルとディレクトリの操作 ---- */
def('mkdir','/usr/bin',c=>{
  const {o,args}=getopt('mkdir',c.argv.slice(1),'pvm:',{parents:'p',verbose:'v','mode:':'m'});
  if(!args.length) throw usage('mkdir','missing operand');
  let mode=null; if(o.m!=null){ mode=applyMode(o.m,0o777,true,0); if(mode==null){ c.err(`mkdir: invalid mode ‘${o.m}’\n`); return 1; } }
  let st=0; const made=[];
  const mk=(r,m)=>{ const n=c.create(r,'d',m); made.push(r.abs); if(o.v) c.out(`mkdir: created directory '${r.shown}'\n`); return n; };
  for(const p of args){
    try{
      if(o.p){
        const comps=p.split('/').filter(Boolean); let cur=p[0]==='/'?'/':'';
        comps.forEach((comp,k)=>{ cur=cur===''?comp:cur==='/'?'/'+comp:cur+'/'+comp;
          let r; try{ r=c.res(cur); }catch(e){ if(e instanceof FsErr) throw Object.assign(e,{at:cur}); throw e; }
          if(r.node){ if(r.node.type!=='d') throw Object.assign(new FsErr('ENOTDIR'),{at:cur}); return; }
          r.shown=cur; try{ mk(r,k===comps.length-1?mode:null); }catch(e){ throw Object.assign(e,{at:cur}); } });
      } else {
        const r=c.res(p,false); if(r.node) throw new FsErr('EEXIST'); r.shown=p; mk(r,mode);
      }
    }catch(e){ if(!(e instanceof FsErr)) throw e; c.err(`mkdir: cannot create directory ‘${e.at||p}’: ${e.message}\n`); st=1; }
  }
  c.sim.flags.mkdirs.push(made);
  return st;
});
def('rmdir','/usr/bin',c=>{
  const {o,args}=getopt('rmdir',c.argv.slice(1),'pv',{parents:'p',verbose:'v'});
  if(!args.length) throw usage('rmdir','missing operand');
  let st=0;
  const rm1=p=>{ const b=basename(p); if(b==='.'||b==='..') throw new FsErr('EINVAL');
    const r=c.res(p,false); if(!r.node) throw new FsErr('ENOENT'); if(r.node.type!=='d') throw new FsErr('ENOTDIR');
    if(r.node.kids.size) throw new FsErr('ENOTEMPTY'); if(!c.fs.canUnlink(r.dir,r.node,c.cred)) throw new FsErr('EACCES');
    c.fs.drop(r.dir,r.name); if(o.v) c.out(`rmdir: removing directory, '${p}'\n`); };
  for(const p of args){ try{ rm1(p); if(o.p){ let q=dirname(p); while(q!=='.'&&q!=='/'){ rm1(q); q=dirname(q); } } }
    catch(e){ if(!(e instanceof FsErr)) throw e; c.err(`rmdir: failed to remove '${p}': ${e.message}\n`); st=1; } }
  return st;
});
def('touch','/usr/bin',c=>{
  const {args}=getopt('touch',c.argv.slice(1),'acm',{});
  if(!args.length) throw usage('touch','missing file operand');
  let st=0;
  for(const p of args){ try{ const r=c.res(p);
      if(r.node){ if(!c.owner(r.node)&&!c.can(r.node,2)) throw new FsErr('EACCES'); r.node.mtime=c.fs.now(); }
      else c.create(r,'f');
    }catch(e){ if(!(e instanceof FsErr)) throw e; c.err(`touch: cannot touch '${p}': ${e.message}\n`); st=1; } }
  return st;
});
def('rm','/usr/bin',c=>{
  const {o,args}=getopt('rm',c.argv.slice(1),'rRfivd',{recursive:'r',force:'f',verbose:'v',dir:'d','no-preserve-root':'P'});
  const rec=o.r||o.R;
  if(!args.length){ if(o.f) return 0; throw usage('rm','missing operand'); }
  if(o.i) throw new Unsup('rm の -i（1 件ずつの確認）');
  let st=0;
  const kind=n=>n.type==='d'?'directory':n.type==='l'?'symbolic link':sizeOf(n)?'regular file':'regular empty file';
  const del=(p,dir,name,n)=>{
    if(n.type==='d'){
      if(!rec&&!o.d){ c.err(`rm: cannot remove '${p}': Is a directory\n`); st=1; return false; }
      if(rec){ if(!c.can(n,4)||!c.can(n,1)){ c.err(`rm: cannot remove '${p}': Permission denied\n`); st=1; return false; }
        let ok=true; for(const [k,v] of [...n.kids]) ok=del(joinP(p,k),n,k,v)&&ok; if(!ok) return false; }
      else if(n.kids.size){ c.err(`rm: cannot remove '${p}': Directory not empty\n`); st=1; return false; }
    }
    const ue=c.fs.unlinkErr(dir,n,c.cred);
    if(n.type!=='d'&&!o.f&&n.type!=='l'&&!c.can(n,2)&&c.io.stdin==null){
      /* 実機は書き込み禁止のファイルを消す前に確認を求める。このドリルでは答えられないので消さない */
      c.err(`rm: remove write-protected ${kind(n)} '${p}'? `);
      c.sim.note(ue===ERRS.EPERM?'% このドリルでは確認に答えられないため、削除しませんでした。なお、このディレクトリにはスティッキービットがあり、y と答えても他人のファイルは消せません（Operation not permitted）'
        :'% このドリルでは確認に答えられないため、削除しませんでした。確認なしで消すなら -f を付けます');
      st=1; return false; }
    if(ue){ c.err(`rm: cannot remove '${p}': ${ue}\n`); st=1; return false; }
    c.fs.drop(dir,name); if(o.v) c.out(n.type==='d'?`removed directory '${p}'\n`:`removed '${p}'\n`); return true; };
  for(const p of args){
    const b=basename(p);
    if(b==='.'||b==='..'){ c.err(`rm: refusing to remove '.' or '..' directory: skipping '${p}'\n`); st=1; continue; }
    const r=c.look(p,false);
    if(r.err){ if(!o.f){ c.err(`rm: cannot remove '${p}': ${r.err.message}\n`); st=1; } continue; }
    if(r.abs==='/'){ if(rec&&!o.P){ c.err("rm: it is dangerous to operate recursively on '/'\nrm: use --no-preserve-root to override this failsafe\n"); st=1; continue; } }
    del(p,r.dir,r.name,r.node);
  }
  return st;
});
/* 中身ごと複製する（ハードリンクは複製しない） */
function cloneTree(c,src,dst,preserve,links){
  const n=new Node(src.type,src.mode,c.cred.uid,c.cred.gid,c.fs.now());
  if(!preserve) n.mode=src.type==='l'?0o777:src.mode&~c.sh.umask&0o7777;
  if(preserve){ n.mtime=src.mtime; if(c.cred.uid===0){ n.uid=src.uid; n.gid=src.gid; } }
  if(src.type==='f'){ n.data=src.data; n.bin=src.bin?structuredClone(src.bin):null; }
  if(src.type==='l') n.target=src.target;
  if(src.dev) n.dev=src.dev;
  return n;
}
function copyInto(c,o,sp,sn,dp,rDest){
  /* rDest: 作成先の resolve 結果（node があれば上書き） */
  const rec=o.r||o.R||o.a, pres=o.p||o.a;
  if(sn.type==='d'){
    if(!rec){ c.err(`cp: -r not specified; omitting directory '${sp}'\n`); return false; }
    if(!c.can(sn,4)||!c.can(sn,1)){ c.err(`cp: cannot access '${sp}': Permission denied\n`); return false; }
    let dn=rDest.node;
    if(dn&&dn.type!=='d'){ c.err(`cp: cannot overwrite non-directory '${dp}' with directory '${sp}'\n`); return false; }
    if(!dn){ dn=cloneTree(c,sn,null,pres); if(!c.can(rDest.dir,2)){ c.err(`cp: cannot create directory '${dp}': Permission denied\n`); return false; }
      if(!pres&&(rDest.dir.mode&0o2000)){ dn.gid=rDest.dir.gid; dn.mode|=0o2000; }
      c.fs.add(rDest.dir,rDest.name,dn); }
    let ok=true;
    for(const [k,v] of [...sn.kids]){ const sub=v; const rr={node:dn.kids.get(k)||null,dir:dn,name:k};
      ok=copyInto(c,{...o,deref:false},joinP(sp,k),sub.type==='l'&&!o.a&&o.deref?sub:sub,joinP(dp,k),rr)&&ok; }
    if(o.v) c.out(`'${sp}' -> '${dp}'\n`);
    return ok;
  }
  if(sn.type!=='l'||!rec){ if(!c.can(sn,4)){ c.err(`cp: cannot open '${sp}' for reading: Permission denied\n`); return false; } }
  if(rDest.node){
    if(rDest.node===sn){ c.err(`cp: '${sp}' and '${dp}' are the same file\n`); return false; }
    if(rDest.node.type==='d'){ c.err(`cp: cannot overwrite directory '${dp}' with non-directory\n`); return false; }
    if(!c.can(rDest.node,2)){ if(!o.f){ c.err(`cp: cannot create regular file '${dp}': Permission denied\n`); return false; }
      if(!c.fs.canUnlink(rDest.dir,rDest.node,c.cred)){ c.err(`cp: cannot remove '${dp}': Permission denied\n`); return false; }
      c.fs.drop(rDest.dir,rDest.name); rDest.node=null; }
  }
  if(rDest.node){ const d=rDest.node; d.data=sn.data; d.bin=sn.bin?structuredClone(sn.bin):null; d.mtime=pres?sn.mtime:c.fs.now(); if(pres) d.mode=sn.mode; }
  else { if(!c.can(rDest.dir,2)){ c.err(`cp: cannot create regular file '${dp}': Permission denied\n`); return false; }
    const n=cloneTree(c,sn,null,pres); if(!pres&&(rDest.dir.mode&0o2000)) n.gid=rDest.dir.gid; c.fs.add(rDest.dir,rDest.name,n); }
  if(o.v) c.out(`'${sp}' -> '${dp}'\n`);
  return true;
}
def('cp','/usr/bin',c=>{
  const {o,args}=getopt('cp',c.argv.slice(1),'rRapfviP',{recursive:'r',archive:'a',force:'f',verbose:'v',preserve:'p'});
  if(o.i) throw new Unsup('cp の -i（上書きの確認）');
  if(!args.length) throw usage('cp','missing file operand');
  if(args.length===1) throw usage('cp',`missing destination file operand after '${args[0]}'`);
  const dest=args[args.length-1], srcs=args.slice(0,-1);
  const dr=c.look(dest);
  const intoDir=!dr.err&&dr.node.type==='d';
  if(srcs.length>1&&!intoDir){ c.err(`cp: target '${dest}' is not a directory\n`); return 1; }
  let st=0;
  for(const sp of srcs){
    const sr=c.look(sp,!(o.a||o.P)&&!((o.r||o.R)&&false));
    if(sr.err){ c.err(`cp: cannot stat '${sp}': ${sr.err.message}\n`); st=1; continue; }
    let dp=dest, rd;
    if(!intoDir&&dest.endsWith('/')&&dr.err){ c.err(`cp: cannot create regular file '${dest}': Not a directory\n`); st=1; continue; }
    try{ if(intoDir){ dp=joinP(dest,basename(sp)); } rd=c.res(dp,true); }catch(e){ if(!(e instanceof FsErr)) throw e; c.err(`cp: cannot create regular file '${dp}': ${e.message}\n`); st=1; continue; }
    if(sr.node.type==='d'&&rd.st&&rd.st.some(x=>x.n===sr.node)){ c.err(`cp: cannot copy a directory, '${sp}', into itself, '${dp}'\n`); st=1; continue; }
    if(!copyInto(c,o,sp,sr.node,dp,rd)) st=1;
  }
  return st;
});
def('mv','/usr/bin',c=>{
  const {o,args}=getopt('mv',c.argv.slice(1),'fvin',{force:'f',verbose:'v'});
  if(o.i) throw new Unsup('mv の -i（上書きの確認）');
  if(!args.length) throw usage('mv','missing file operand');
  if(args.length===1) throw usage('mv',`missing destination file operand after '${args[0]}'`);
  const dest=args[args.length-1], srcs=args.slice(0,-1);
  const dr=c.look(dest);
  const intoDir=!dr.err&&dr.node.type==='d';
  if(srcs.length>1&&!intoDir){ c.err(`mv: target '${dest}' is not a directory\n`); return 1; }
  let st=0;
  for(const sp of srcs){
    const sr=c.look(sp,false);
    if(sr.err){ c.err(`mv: cannot stat '${sp}': ${sr.err.message}\n`); st=1; continue; }
    const dp=intoDir?joinP(dest,basename(sp)):dest;
    let rd; try{ rd=c.res(dp,false); }catch(e){ if(!(e instanceof FsErr)) throw e; c.err(`mv: cannot move '${sp}' to '${dp}': ${e.message}\n`); st=1; continue; }
    if(rd.node===sr.node){ c.err(`mv: '${sp}' and '${dp}' are the same file\n`); st=1; continue; }
    if(sr.node.type==='d'&&rd.st.some(x=>x.n===sr.node)){ c.err(`mv: cannot move '${sp}' to a subdirectory of itself, '${dp}'\n`); st=1; continue; }
    const ue=c.fs.unlinkErr(sr.dir,sr.node,c.cred)||(c.can(rd.dir,2)?null:ERRS.EACCES);
    if(ue){ c.err(`mv: cannot move '${sp}' to '${dp}': ${ue}\n`); st=1; continue; }
    if(rd.node){
      if(rd.node.type==='d'&&sr.node.type!=='d'){ c.err(`mv: cannot overwrite directory '${dp}' with non-directory\n`); st=1; continue; }
      if(rd.node.type!=='d'&&sr.node.type==='d'){ c.err(`mv: cannot overwrite non-directory '${dp}' with directory '${sp}'\n`); st=1; continue; }
      if(rd.node.type==='d'&&rd.node.kids.size){ c.err(`mv: cannot move '${sp}' to '${dp}': Directory not empty\n`); st=1; continue; }
      if(!c.fs.canUnlink(rd.dir,rd.node,c.cred)){ c.err(`mv: cannot move '${sp}' to '${dp}': Permission denied\n`); st=1; continue; }
      c.fs.drop(rd.dir,rd.name);
    }
    /* 同じファイルシステム内の移動なので、i ノードは変わらない */
    const n=sr.node; sr.dir.kids.delete(sr.name); if(n.type==='d') sr.dir.nlink--; sr.dir.mtime=c.fs.now();
    c.fs.add(rd.dir,rd.name,n);
    if(o.v) c.out(`renamed '${sp}' -> '${dp}'\n`);
  }
  return st;
});
def('ln','/usr/bin',c=>{
  const {o,args}=getopt('ln',c.argv.slice(1),'sfvn',{symbolic:'s',force:'f',verbose:'v'});
  if(!args.length) throw usage('ln','missing file operand');
  const targets=args.length===1?args:args.slice(0,-1);
  let dest=args.length===1?'.':args[args.length-1];
  const dr=c.look(dest);
  const intoDir=!dr.err&&dr.node.type==='d'&&!(o.n&&dr.node);
  if(targets.length>1&&!intoDir){ c.err(`ln: target '${dest}' is not a directory\n`); return 1; }
  let st=0; const what=o.s?'symbolic link':'hard link';
  for(const t of targets){
    const lp=intoDir?joinP(dest,basename(t)):dest;
    let src=null;
    if(!o.s){ const sr=c.look(t); if(sr.err){ c.err(`ln: failed to access '${t}': ${sr.err.message}\n`); st=1; continue; }
      if(sr.node.type==='d'){ c.err(`ln: ${t}: hard link not allowed for directory\n`); st=1; continue; } src=sr.node; }
    let r; try{ r=c.res(lp,false); }catch(e){ if(!(e instanceof FsErr)) throw e; c.err(`ln: failed to create ${what} '${lp}': ${e.message}\n`); st=1; continue; }
    if(r.node){ if(!o.f){ c.err(`ln: failed to create ${what} '${lp}': File exists\n`); st=1; continue; }
      if(r.node.type==='d'){ c.err(`ln: ${lp}: cannot overwrite directory\n`); st=1; continue; }
      if(!c.fs.canUnlink(r.dir,r.node,c.cred)){ c.err(`ln: cannot remove '${lp}': Permission denied\n`); st=1; continue; }
      c.fs.drop(r.dir,r.name); }
    if(!c.can(r.dir,2)){ c.err(`ln: failed to create ${what} '${lp}': Permission denied\n`); st=1; continue; }
    if(o.s){ const n=c.create(r,'l'); n.target=t; }
    else { c.fs.add(r.dir,r.name,src); src.nlink++; }
    if(o.v) c.out(`'${lp}' ${o.s?'->':'=>'} '${t}'\n`);
  }
  return st;
});
def('readlink','/usr/bin',c=>{
  const {o,args}=getopt('readlink',c.argv.slice(1),'fe',{});
  if(!args.length) throw usage('readlink','missing operand'); let st=0;
  for(const p of args){ if(o.f||o.e){ const r=c.look(p); if(r.err){ st=1; continue; } c.out(r.abs+'\n'); continue; }
    const r=c.look(p,false); if(r.err||r.node.type!=='l'){ st=1; continue; } c.out(r.node.target+'\n'); }
  return st;
});

/* ---- 中身を見る ---- */
/* ファイル（なければ標準入力）を順に読む。読めないときは fmt でメッセージを作って続ける */
function eachInput(c,files,fmt,fn){
  let st=0; const list=files.length?files:['-'];
  for(const f of list){ let t;
    try{ t=c.read(f); }catch(e){ if(!(e instanceof FsErr)) throw e; c.err(fmt(f,e)+'\n'); st=1; continue; }
    fn(t,f); }
  return st;
}
def('cat','/usr/bin',c=>{
  const {o,args}=getopt('cat',c.argv.slice(1),'nbEAsv',{number:'n','number-nonblank':'b','show-ends':'E','show-all':'A'});
  let k=0; const outNode=c.io.stdout.node;
  return eachInput(c,args,(f,e)=>`cat: ${f}: ${e.message}`,(t,f)=>{
    if(outNode&&f!=='-'){ const r=c.look(f); if(!r.err&&r.node===outNode&&t!==''){ c.err(`cat: ${f}: input file is output file\n`); return; } }
    if(!o.n&&!o.b&&!o.E&&!o.A){ c.out(t); return; }
    const {ls,nl}=linesOf(t);
    c.out(unlines(ls.map(l=>{ let s=(o.E||o.A)?l+'$':l; if(o.b?l!=='':o.n){ k++; s=String(k).padStart(6)+'\t'+s; } return s; }),nl));
  });
});
for(const nm of ['less','more']) def(nm,'/usr/bin',c=>{
  c.sim.note(`% ${nm} は 1 画面ずつ表示するコマンドです（実機ではスペースで次へ、q で終了）。このドリルでは全体を一度に表示します`);
  return eachInput(c,c.argv.slice(1).filter(x=>!x.startsWith('-')),(f,e)=>`${f}: ${e.message}`,t=>c.out(t)); });
function headTail(c,tail){
  const nm=tail?'tail':'head';
  const a=c.argv.slice(1).map(x=>/^-\d+$/.test(x)?'-n'+x.slice(1):x);
  const {o,args}=getopt(nm,a,'n:c:qvf',{'lines:':'n','bytes:':'c',quiet:'q',verbose:'v',follow:'f'});
  let n=10, from=false, allBut=false;
  if(o.n!=null){ const m=/^([+-]?)(\d+)$/.exec(o.n); if(!m){ c.err(`${nm}: invalid number of lines: ‘${o.n}’\n`); return 1; } n=+m[2]; from=tail&&m[1]==='+'; allBut=!tail&&m[1]==='-'; }
  const files=args.length?args:['-']; const hdr=(files.length>1&&!o.q)||o.v; let first=true, st=0;
  for(const f of files){ let t;
    try{ t=c.read(f); }catch(e){ if(!(e instanceof FsErr)) throw e;
      c.err(e.code==='EISDIR'?`${nm}: error reading '${f}': Is a directory\n`:`${nm}: cannot open '${f}' for reading: ${e.message}\n`); st=1; continue; }
    if(hdr){ c.out((first?'':'\n')+`==> ${f==='-'?'standard input':f} <==\n`); } first=false;
    if(o.c!=null){ const b=+o.c; c.out(tail?t.slice(-b):t.slice(0,b)); continue; }
    const {ls,nl}=linesOf(t);
    let sel; if(tail) sel=from?ls.slice(Math.max(0,n-1)):ls.slice(Math.max(0,ls.length-n)); else sel=allBut?ls.slice(0,Math.max(0,ls.length-n)):ls.slice(0,n);
    const endsAtLast=sel.length&&(tail||sel.length===ls.length);
    c.out(unlines(sel,endsAtLast?nl:true));
  }
  if(tail&&o.f) c.sim.note('% tail -f は追記を待ち続けるコマンドです（実機では Ctrl+C で止めます）。このドリルでは今ある分だけを表示しました');
  return st;
}
def('head','/usr/bin',c=>headTail(c,false));
def('tail','/usr/bin',c=>headTail(c,true));
def('wc','/usr/bin',c=>{
  const {o,args}=getopt('wc',c.argv.slice(1),'lwcm',{lines:'l',words:'w',bytes:'c',chars:'m'});
  const sel=(o.l||o.w||o.c||o.m)?['l','w','m','c'].filter(k=>o[k]):['l','w','c'];
  const rows=[], tot={l:0,w:0,c:0,m:0}; let st=0, stdinUsed=false, fileBytes=0;
  const files=args.length?args:['-'];
  for(const f of files){ let t;
    try{ t=c.read(f); }catch(e){ if(!(e instanceof FsErr)) throw e; c.err(`wc: ${f}: ${e.message}\n`); st=1; if(e.code==='EISDIR') rows.push({l:0,w:0,c:0,m:0,name:f}); continue; }
    if(f==='-') stdinUsed=true; else fileBytes+=byteLen(t);
    const r={l:(t.match(/\n/g)||[]).length,w:(t.match(/\S+/g)||[]).length,c:byteLen(t),m:[...t].length,name:args.length?f:''};
    for(const k in tot) tot[k]+=r[k]; rows.push(r); }
  if(rows.length>1) rows.push({...tot,name:'total'});
  /* 桁幅の決め方は GNU wc に合わせる。標準入力があると 7 桁、数える項目が 1 つでファイルも 1 つなら幅なし */
  let w=stdinUsed?7:String(fileBytes).length;
  if(sel.length===1&&rows.length===1) w=1;
  c.out(rows.map(r=>sel.map(k=>String(r[k]).padStart(w)).join(' ')+(r.name?' '+r.name:'')).join('\n')+(rows.length?'\n':''));
  return st;
});
def('sort','/usr/bin',c=>{
  const {o,args}=getopt('sort',c.argv.slice(1),'nrufbsk:t:o:hM',{reverse:'r',unique:'u','numeric-sort':'n','ignore-case':'f','key:':'k','field-separator:':'t','output:':'o'},2);
  if(o.t!=null&&o.t.length!==1){ c.err(`sort: multi-character tab ‘${o.t}’\n`); return 2; }
  const keys=(o['@k']||[]).map(s=>{ const m=/^(\d+)(?:\.(\d+))?([bfnr]*)(?:,(\d+)(?:\.(\d+))?([bfnr]*))?$/.exec(s); if(!m) throw new Usage(`sort: invalid number at field start: invalid count at start of ‘${s}’`,2);
    const fl=(m[3]||'')+(m[6]||''); return {f1:+m[1],c1:+(m[2]||1),f2:m[4]?+m[4]:null,fl:fl||null}; });
  let text=''; const st=eachInput(c,args,(f,e)=>`sort: cannot read: ${f}: ${e.message}`,t=>{ text+=t&&!t.endsWith('\n')?t+'\n':t; });
  if(st) return 2;
  const lines=linesOf(text).ls;
  const starts=l=>{ if(o.t!=null){ const r=[0]; for(let i=0;i<l.length;i++) if(l[i]===o.t) r.push(i+1); return r; } const r=[]; const re=/[ \t]*[^ \t]+/g; let m; while((m=re.exec(l))) r.push(m.index); return r.length?r:[0]; };
  const keyOf=(l,k)=>{ const s=starts(l); if(k.f1>s.length) return ''; const a=s[k.f1-1]+(k.c1-1);
    let b=l.length; if(k.f2!=null&&k.f2<s.length) b=o.t!=null?s[k.f2]-1:s[k.f2]; return l.slice(a,Math.max(a,b)); };
  const num=s=>{ const m=/^\s*([-+]?\d*\.?\d+)/.exec(s); return m?parseFloat(m[1]):0; };
  const cmpKey=(x,y,fl)=>{ const n=fl.includes('n'), f=fl.includes('f'), b=fl.includes('b');
    let r; if(n) r=num(x)-num(y); else { if(b){ x=x.replace(/^\s+/,''); y=y.replace(/^\s+/,''); } if(f||o.f){ x=x.toUpperCase(); y=y.toUpperCase(); } r=byteCmp(x,y); }
    return fl.includes('r')?-r:r; };
  const gfl=(o.n?'n':'')+(o.r?'r':'')+(o.b?'b':'');
  const ks=keys.length?keys:[{f1:1,c1:1,f2:null,fl:null,whole:true}];
  const cmp=(x,y)=>{ for(const k of ks){ const r=k.whole?cmpKey(x,y,gfl):cmpKey(keyOf(x,k),keyOf(y,k),k.fl||gfl); if(r) return r; }
    if(o.u||o.s) return 0; const r=byteCmp(x,y); return o.r?-r:r; };
  let out=lines.slice().sort(cmp);
  if(o.u) out=out.filter((l,i)=>i===0||cmp(out[i-1],l)!==0);
  const res=unlines(out);
  if(o.o!=null){ try{ c.sim.openWrite(o.o,c.sh,false).write(res); }catch(e){ if(!(e instanceof FsErr)) throw e; c.err(`sort: open failed: ${o.o}: ${e.message}\n`); return 2; } return 0; }
  c.out(res);
});
def('uniq','/usr/bin',c=>{
  const {o,args}=getopt('uniq',c.argv.slice(1),'cdui',{count:'c','repeated':'d',unique:'u','ignore-case':'i'});
  let text=''; const st=eachInput(c,args.slice(0,1),(f,e)=>`uniq: ${f}: ${e.message}`,t=>{ text=t; }); if(st) return 1;
  const ls=linesOf(text).ls, groups=[];
  for(const l of ls){ const g=groups[groups.length-1]; if(g&&(o.i?g.l.toLowerCase()===l.toLowerCase():g.l===l)) g.n++; else groups.push({l,n:1}); }
  c.out(unlines(groups.filter(g=>o.d?g.n>1:o.u?g.n===1:true).map(g=>o.c?String(g.n).padStart(7)+' '+g.l:g.l)));
});
/* 1,3-5,7- のような範囲指定 */
function rangeList(s){ const rs=s.split(',').map(p=>{ const m=/^(\d*)(-?)(\d*)$/.exec(p); if(!m||(!m[1]&&!m[3])) return null; const a=m[1]?+m[1]:1, b=m[2]?(m[3]?+m[3]:Infinity):a; return [a,b]; });
  if(rs.some(r=>!r||r[0]<1)) return null; return k=>rs.some(([a,b])=>k>=a&&k<=b); }
def('cut','/usr/bin',c=>{
  const {o,args}=getopt('cut',c.argv.slice(1),'d:f:c:b:s',{'delimiter:':'d','fields:':'f','characters:':'c','bytes:':'b','only-delimited':'s','output-delimiter:':'O'});
  const list=o.f??o.c??o.b;
  if(list==null) throw usage('cut','you must specify a list of bytes, characters, or fields');
  if(o.d!=null&&o.d.length!==1){ c.err('cut: the delimiter must be a single character\nTry \'cut --help\' for more information.\n'); return 1; }
  const inR=rangeList(list); if(!inR){ c.err(`cut: invalid field range\nTry 'cut --help' for more information.\n`); return 1; }
  const d=o.d??'\t', od=o.O??d;
  return eachInput(c,args,(f,e)=>`cut: ${f}: ${e.message}`,t=>{
    const {ls,nl}=linesOf(t); const out=[];
    for(const l of ls){
      if(o.f!=null){ if(!l.includes(d)){ if(!o.s) out.push(l); continue; } out.push(l.split(d).filter((x,k)=>inR(k+1)).join(od)); }
      else out.push([...l].filter((x,k)=>inR(k+1)).join(''));
    }
    c.out(unlines(out,nl||true)); });
});
/* tr の文字集合。a-z の範囲、[:lower:] などのクラス、\n などのエスケープ */
function trSet(s){ const out=[]; let i=0;
  const esc=ch=>({n:'\n',t:'\t',r:'\r','\\':'\\'})[ch]??ch;
  while(i<s.length){
    const cm=/^\[:(\w+):\]/.exec(s.slice(i));
    if(cm){ const r={lower:'a-z',upper:'A-Z',digit:'0-9',alpha:'A-Za-z',alnum:'0-9A-Za-z',space:' \t\n\r\f\v',blank:' \t'}[cm[1]]; if(r==null) return null; out.push(...trSet(r)); i+=cm[0].length; continue; }
    let ch=s[i]; if(ch==='\\'&&i+1<s.length){ ch=esc(s[i+1]); i+=2; } else i++;
    if(s[i]==='-'&&i+1<s.length){ let e=s[i+1]; i+=2; if(e==='\\'&&i<s.length){ e=esc(s[i]); i++; } for(let k=ch.charCodeAt(0);k<=e.charCodeAt(0);k++) out.push(String.fromCharCode(k)); continue; }
    out.push(ch); }
  return out; }
def('tr','/usr/bin',c=>{
  const {o,args}=getopt('tr',c.argv.slice(1),'dsc',{delete:'d','squeeze-repeats':'s'});
  if(!args.length) throw usage('tr','missing operand');
  const need=o.d&&!o.s?1:o.s&&!o.d&&args.length===1?1:2;
  if(args.length<need) throw usage('tr',`missing operand after ‘${args[args.length-1]}’`);
  if(args.length>need) throw usage('tr',`extra operand ‘${args[need]}’`);
  const s1=trSet(args[0]), s2=args[1]!=null?trSet(args[1]):null;
  if(!s1||(args[1]!=null&&!s2)){ c.err('tr: invalid character class\n'); return 1; }
  let t=c.stdin(), out='';
  if(o.d){ const del=new Set(s1); for(const ch of t) if(!del.has(ch)) out+=ch; }
  else if(s2){ const map=new Map(); s1.forEach((ch,k)=>map.set(ch,s2[Math.min(k,s2.length-1)])); for(const ch of t) out+=map.has(ch)?map.get(ch):ch; }
  else out=t;
  if(o.s){ const sq=new Set(s2&&!o.d?s2:s1); let r='', prev=null; for(const ch of out){ if(ch===prev&&sq.has(ch)) continue; r+=ch; prev=ch; } out=r; }
  c.out(out);
});
def('nl','/usr/bin',c=>{
  const {o,args}=getopt('nl',c.argv.slice(1),'b:',{});
  let k=0;
  return eachInput(c,args,(f,e)=>`nl: ${f}: ${e.message}`,t=>{ const {ls,nl}=linesOf(t);
    c.out(unlines(ls.map(l=>(l===''&&o.b!=='a')?'       ':String(++k).padStart(6)+'\t'+l),nl)); });
});
def('grep egrep fgrep','/usr/bin',c=>{
  const {o,args}=getopt('grep',c.argv.slice(1),'ivnclLhHrRwxoqsEFe:',{'ignore-case':'i','invert-match':'v','line-number':'n',count:'c','files-with-matches':'l',recursive:'r','extended-regexp':'E','fixed-strings':'F','word-regexp':'w','line-regexp':'x','only-matching':'o',quiet:'q','regexp:':'e',color:'K','color=auto':'K'},2);
  if(c.name==='egrep') o.E=1; if(c.name==='fgrep') o.F=1;
  let pats=o['@e']; const files=args.slice();
  if(!pats){ if(!files.length){ c.err("Usage: grep [OPTION]... PATTERNS [FILE]...\nTry 'grep --help' for more information.\n"); return 2; } pats=[files.shift()]; }
  pats=pats.flatMap(p=>p.split('\n'));
  let body=pats.map(p=>o.F?reEsc(p):posixRe(p,!!o.E)).map(s=>o.x?`^(?:${s})$`:o.w?`(?<![A-Za-z0-9_])(?:${s})(?![A-Za-z0-9_])`:`(?:${s})`).join('|');
  let re; try{ re=new RegExp(body,(o.i?'i':'')+'g'); }catch(e){ c.err('grep: Invalid regular expression\n'); return 2; }
  const rec=o.r||o.R;
  const list=[]; let st=2, any=false, errs=false;
  const addPath=(p,top)=>{ const r=c.look(p,top||!!o.R);
    if(r.err){ if(!o.s) c.err(`grep: ${p}: ${r.err.message}\n`); errs=true; return; }
    if(r.node.type==='d'){ if(!rec){ if(!o.s) c.err(`grep: ${p}: Is a directory\n`); errs=true; return; }
      if(!c.can(r.node,4)||!c.can(r.node,1)){ c.err(`grep: ${p}: Permission denied\n`); errs=true; return; }
      for(const k of r.node.kids.keys()) addPath(joinP(p,k),false); return; }
    if(r.node.type==='l') return;
    list.push(p); };
  if(!files.length) list.push(rec?null:'-'); else files.forEach(p=>addPath(p,true));
  if(list[0]===null){ list.length=0; addPath('.',true); list.forEach((p,i)=>{ list[i]=p.replace(/^\.\//,''); }); }
  const multi=(list.length>1||rec)&&!o.h||o.H;
  for(const f of list){ let t, node=null;
    try{ if(f==='-') t=c.stdin(); else { const r=c.res(f); node=r.node; if(!c.can(node,4)) throw new FsErr('EACCES'); t=textOf(node); } }
    catch(e){ if(!(e instanceof FsErr)) throw e; if(!o.s) c.err(`grep: ${f}: ${e.message}\n`); errs=true; continue; }
    const name=f==='-'?'(standard input)':f;
    if(node&&node.bin){ re.lastIndex=0; if(!o.v&&re.test(t)){ any=true; if(!o.q&&!o.c&&!o.l) c.out(`grep: ${name}: binary file matches\n`); else if(o.l) c.out(name+'\n'); } else if(o.c) c.out((multi?name+':':'')+'0\n'); continue; }
    const {ls}=linesOf(t); let cnt=0;
    ls.forEach((l,k)=>{ re.lastIndex=0; const hit=re.test(l)!==!!o.v; if(!hit) return; cnt++; any=true;
      if(o.q||o.c||o.l||o.L) return;
      const pre=(multi?name+':':'')+(o.n?(k+1)+':':'');
      if(o.o&&!o.v){ re.lastIndex=0; for(const m of l.matchAll(re)) if(m[0]) c.out(pre+m[0]+'\n'); } else c.out(pre+l+'\n'); });
    if(o.q) continue;
    if(o.c) c.out((multi?name+':':'')+cnt+'\n');
    if(o.l&&cnt) c.out(name+'\n');
    if(o.L&&!cnt) c.out(name+'\n');
  }
  st=any?0:1; if(errs&&!(o.q&&any)) st=2;
  return st;
});
/* sed：アドレス（行番号・$・/正規表現/・範囲）と、s・d・p・q・= に対応する */
function parseSed(c,script,ere){
  const cmds=[]; let i=0; const S=script; const n=S.length;
  const bad=m=>{ throw new ShErr(`sed: -e expression #1, char ${Math.min(i+1,n)}: ${m}`); };
  const readRe=d=>{ let s=''; i++; while(i<n&&S[i]!==d){ if(S[i]==='\\'&&S[i+1]===d){ s+=d; i+=2; continue; } if(S[i]==='\\'){ s+=S[i]+S[i+1]; i+=2; continue; } s+=S[i++]; } if(i>=n) return null; i++; return s; };
  const addr=()=>{ if(/\d/.test(S[i]||'')){ const m=/^\d+/.exec(S.slice(i)); i+=m[0].length; return {line:+m[0]}; }
    if(S[i]==='$'){ i++; return {last:true}; }
    if(S[i]==='/'){ const r=readRe('/'); if(r==null) bad('unterminated address regex'); let fl=''; if(S[i]==='I'){ fl='i'; i++; } return {re:makeRe('sed',r,ere,fl)}; }
    return null; };
  while(i<n){
    while(i<n&&/[\s;]/.test(S[i])) i++; if(i>=n) break;
    const cm={a1:addr(),a2:null,neg:false,active:false};
    if(cm.a1&&S[i]===','){ i++; cm.a2=addr(); if(!cm.a2) bad('unexpected `,\''); }
    while(S[i]===' ') i++;
    if(S[i]==='!'){ cm.neg=true; i++; }
    const op=S[i++]; cm.op=op;
    if(op==='s'){ const d=S[i]; if(!d) bad("unterminated `s' command"); const pat=readRe(d); if(pat==null) bad("unterminated `s' command"); i--; const rep=readRe(d); if(rep==null) bad("unterminated `s' command");
      let fl=''; while(i<n&&/[gpiI0-9]/.test(S[i])) fl+=S[i++];
      cm.g=fl.includes('g'); cm.p=fl.includes('p'); const nth=/\d+/.exec(fl); cm.nth=nth?+nth[0]:0;
      cm.re=makeRe('sed',pat,ere,/[iI]/.test(fl)?'gi':'g');
      /* 置換文字列：& は一致した部分、\1〜\9 はグループ、\n は改行 */
      cm.rep=[]; for(let k=0;k<rep.length;k++){ const ch=rep[k];
        if(ch==='\\'&&k+1<rep.length){ const nx=rep[++k]; cm.rep.push(/\d/.test(nx)?{g:+nx}:nx==='n'?'\n':nx); }
        else if(ch==='&') cm.rep.push({g:0}); else cm.rep.push(ch); }
    } else if('dpq='.includes(op)&&op){ }
    else if(op==='a'||op==='i'||op==='c'){ let t=S.slice(i).replace(/^\\?\s*/,''); i=n; cm.text=t; }
    else { i--; bad(`unknown command: \`${op}'`); }
    cmds.push(cm);
  }
  return cmds;
}
function runSed(cmds,lines,quiet){
  const out=[]; let quit=false;
  const hit=(a,l,k,last)=>a.line!=null?k===a.line:a.last?last:a.re.test(l);
  lines.forEach((l,idx)=>{ if(quit) return; const k=idx+1, last=idx===lines.length-1; let ps=l, del=false; const before=[], after=[];
    for(const cm of cmds){
      let sel=true;
      if(cm.a1&&!cm.a2) sel=hit(cm.a1,ps,k,last);
      else if(cm.a2){ if(!cm.active){ if(hit(cm.a1,ps,k,last)){ sel=true; cm.active=!(cm.a2.line!=null&&cm.a2.line<=k); } else sel=false; }
        else { sel=true; if(hit(cm.a2,ps,k,last)||(cm.a2.line!=null&&k>=cm.a2.line)) cm.active=false; } }
      if(cm.neg) sel=!sel; if(!sel) continue;
      if(cm.op==='d'){ del=true; break; }
      if(cm.op==='p') out.push(ps);
      if(cm.op==='=') out.push(String(k));
      if(cm.op==='q'){ quit=true; break; }
      if(cm.op==='a') after.push(cm.text); if(cm.op==='i') before.push(cm.text); if(cm.op==='c'){ before.push(cm.text); del=true; break; }
      if(cm.op==='s'){ let cnt=0, done=false; cm.re.lastIndex=0;
        let did=false;
        const r=ps.replace(cm.re,(...m)=>{ cnt++; if(done) return m[0]; if(cm.nth&&cnt<cm.nth) return m[0]; if(!cm.g) done=true; did=true;
          return cm.rep.map(x=>typeof x==='string'?x:(m[x.g]??'')).join(''); });
        if(did){ ps=r; if(cm.p) out.push(ps); } }
    }
    out.push(...before); if(!del&&!quiet) out.push(ps); out.push(...after); });
  return out;
}
def('sed','/usr/bin',c=>{
  const a=c.argv.slice(1).map(x=>x==='--in-place'?'-i':x);
  let inplace=null; const rest=[], scripts=[]; let quiet=false, ere=false;
  for(let i=0;i<a.length;i++){ const x=a[i];
    if(/^-i/.test(x)){ inplace=x.slice(2); continue; }
    if(x==='-e'){ scripts.push(a[++i]); continue; }
    if(x==='-n'){ quiet=true; continue; } if(x==='-E'||x==='-r'){ ere=true; continue; }
    if(/^-[nEr]+$/.test(x)){ if(x.includes('n')) quiet=true; if(/[Er]/.test(x)) ere=true; continue; }
    if(x.startsWith('-')&&x!=='-') throw usage('sed',`invalid option -- '${x[1]}'`);
    rest.push(x); }
  if(!scripts.length){ if(!rest.length){ c.err('Usage: sed [OPTION]... {script-only-if-no-other-script} [input-file]...\n'); return 1; } scripts.push(rest.shift()); }
  const cmds=parseSed(c,scripts.join('\n'),ere);
  if(inplace!==null){
    if(!rest.length){ c.err('sed: no input files\n'); return 1; } let st=0;
    for(const f of rest){ const r=c.look(f);
      if(r.err){ c.err(`sed: can't read ${f}: ${r.err.message}\n`); st=2; continue; }
      if(r.node.type!=='f'){ c.err(`sed: couldn't edit ${f}: not a regular file\n`); st=4; continue; }
      if(!c.can(r.node,4)||!c.can(r.dir,2)){ c.err(`sed: couldn't open temporary file ${dirname(f)}/sedXXXXXX: Permission denied\n`); st=4; continue; }
      cmds.forEach(x=>x.active=false);
      const {ls,nl}=linesOf(textOf(r.node));
      if(inplace){ const br=c.res(f+inplace,false); const b=br.node||c.create(br,'f'); b.data=r.node.data; b.bin=null; b.mode=r.node.mode; }
      r.node.data=unlines(runSed(cmds,ls,quiet),nl); r.node.bin=null; r.node.mtime=c.fs.now(); }
    return st;
  }
  let text='', st=0;
  for(const f of rest.length?rest:['-']){ try{ const t=c.read(f); text+=t&&!t.endsWith('\n')?t+'\n':t; }
    catch(e){ if(!(e instanceof FsErr)) throw e; c.err(e.code==='EISDIR'?`sed: read error on ${f}: Is a directory\n`:`sed: can't read ${f}: ${e.message}\n`); st=2; } }
  c.out(unlines(runSed(cmds,linesOf(text).ls,quiet)));
  return st;
});
def('tee','/usr/bin',c=>{
  const {o,args}=getopt('tee',c.argv.slice(1),'a',{append:'a'});
  const t=c.stdin(); let st=0;
  for(const f of args){ try{ c.sim.openWrite(f,c.sh,!!o.a).write(t); }catch(e){ if(!(e instanceof FsErr)) throw e; c.err(`tee: ${f}: ${e.message}\n`); st=1; } }
  c.out(t); return st;
});

/* ---- 探す ---- */
def('find','/usr/bin',c=>{
  const a=c.argv.slice(1); let i=0; const paths=[];
  while(i<a.length&&!(a[i].startsWith('-')&&a[i].length>1)&&a[i]!=='('&&a[i]!=='!'){ paths.push(a[i]); i++; }
  if(!paths.length) paths.push('.');
  const now=c.fs.now(); let maxd=Infinity, mind=0, hasAction=false, depthFirst=false, lastPred=null; const execs=[];
  const T=a.slice(i); let k=0;
  const need=p=>{ if(k>=T.length) throw new Usage(`find: missing argument to \`${p}'`); return T[k++]; };
  const del=x=>{ if(x.n.type==='d'&&x.n.kids.size){ c.err(`find: cannot delete ‘${x.p}’: Directory not empty\n`); return false; }
    if(!x.dir||!c.fs.canUnlink(x.dir,x.n,c.cred)){ c.err(`find: cannot delete ‘${x.p}’: Permission denied\n`); return false; }
    c.fs.drop(x.dir,x.name); return true; };
  function primary(){
    const t=T[k++]; const prev=lastPred; lastPred=t;
    switch(t){
      case '(': { const e=orE(); if(T[k++]!==')') throw new Usage("find: invalid expression; I was expecting to find a ')' somewhere but did not see one."); return e; }
      case '!': case '-not': { const e=primary(); return x=>!e(x); }
      case '-name': case '-iname': { const p=need(t); const ci=t==='-iname'; const re=globRe([...(ci?p.toLowerCase():p)]); return x=>re.test(ci?x.base.toLowerCase():x.base); }
      case '-path': { const p=need(t); const re=new RegExp(globRe([...p]).source.replace(/\[\^\/\]\*/g,'.*').replace(/\[\^\/\]/g,'.')); return x=>re.test(x.p); }
      case '-type': { const v=need(t); if(!/^[fdlcb]$/.test(v)) throw new Usage(`find: Unknown argument to -type: ${v}`); return x=>x.n.type===v; }
      case '-size': { const v=need(t); const m=/^([+-]?)(\d+)([bckMG]?)$/.exec(v); if(!m) throw new Usage(`find: invalid argument \`${v}' to \`-size'`);
        const unit={b:512,'':512,c:1,k:1024,M:1048576,G:1073741824}[m[3]], N=+m[2];
        return x=>{ const u=Math.ceil(sizeOf(x.n)/unit); return m[1]==='+'?u>N:m[1]==='-'?u<N:u===N; }; }
      case '-mtime': case '-mmin': { const v=need(t); const m=/^([+-]?)(\d+)$/.exec(v); if(!m) throw new Usage(`find: invalid argument \`${v}' to \`${t}'`);
        const per=t==='-mtime'?DAY:60000, N=+m[2];
        return x=>{ const age=Math.floor((now-x.n.mtime)/per); return m[1]==='+'?age>N:m[1]==='-'?age<N:age===N; }; }
      case '-user': { const v=need(t); const u=c.sim.user(v)||(/^\d+$/.test(v)?{uid:+v}:null); if(!u) throw new Usage(`find: '${v}' is not the name of a known user`); return x=>x.n.uid===u.uid; }
      case '-group': { const v=need(t); const g=c.sim.group(v)||(/^\d+$/.test(v)?{gid:+v}:null); if(!g) throw new Usage(`find: '${v}' is not the name of an existing group`); return x=>x.n.gid===g.gid; }
      case '-perm': { const v=need(t); let s=v, kind='='; if(s[0]==='-'||s[0]==='/'){ kind=s[0]; s=s.slice(1); }
        const m=applyMode(s,0,false,0); if(m==null) throw new Usage(`find: invalid mode '${v}'`);
        return x=>{ const p=x.n.mode&0o7777; return kind==='='?p===m:kind==='-'?(p&m)===m:(m===0||(p&m)!==0); }; }
      case '-newer': { const v=need(t); const r=c.look(v); if(r.err) throw new Usage(`find: '${v}': ${r.err.message}`); const tm=r.node.mtime; return x=>x.n.mtime>tm; }
      case '-empty': return x=>x.n.type==='d'?x.n.kids.size===0:x.n.type==='f'&&sizeOf(x.n)===0;
      case '-maxdepth': { const v=need(t); if(!/^\d+$/.test(v)) throw new Usage(`find: Expected a positive decimal integer argument to -maxdepth, but got '${v}'`); maxd=+v; return ()=>true; }
      case '-mindepth': { const v=need(t); mind=+v; return ()=>true; }
      case '-print': hasAction=true; return x=>{ c.out(x.p+'\n'); return true; };
      case '-delete': hasAction=true; depthFirst=true; return x=>del(x);
      case '-ls': hasAction=true; return x=>{ c.out(`${String(x.n.ino).padStart(9)} ${String(Math.ceil(sizeOf(x.n)/4096)*4).padStart(6)} ${modeStr(x.n)} ${String(x.n.nlink).padStart(3)} ${c.sim.uname(x.n.uid).padEnd(8)} ${c.sim.gname(x.n.gid).padEnd(8)} ${String(sizeOf(x.n)).padStart(8)} ${lsDate(x.n.mtime,now)} ${x.p}${x.n.type==='l'?' -> '+x.n.target:''}\n`); return true; };
      case '-exec': case '-ok': { if(t==='-ok') throw new Unsup('find の -ok（1 件ずつの確認）'); hasAction=true; const cmd=[];
        while(k<T.length&&T[k]!==';'&&!(T[k]==='+'&&T[k-1]==='{}')) cmd.push(T[k++]);
        if(k>=T.length||!cmd.length) throw new Usage(`find: missing argument to \`${t}'`);
        const plus=T[k]==='+'; k++;
        const run=argv=>{ if(!argv[0].includes('/')&&!c.sim.which(argv[0],c.sh)){ c.err(`find: '${argv[0]}': No such file or directory\n`); return 1; }
          return c.sim.runArgv(argv,c.sh,{stdin:'',stdout:c.io.stdout,stderr:c.io.stderr},[],null,true); };
        if(plus){ const ex={cmd,list:[],run}; execs.push(ex); return x=>{ ex.list.push(x.p); return true; }; }
        return x=>run(cmd.map(w=>w.split('{}').join(x.p)))===0; }
      default:
        if(t&&t.startsWith('-')) throw new Usage(`find: unknown predicate \`${t}'`);
        throw new Usage(`find: paths must precede expression: \`${t}'`+(['-name','-iname','-path'].includes(T[k-3])?`\nfind: possible unquoted pattern after predicate \`${T[k-3]}'?`:''));
    }
  }
  function andE(){ let e=primary(); while(k<T.length&&!['-o','-or',')'].includes(T[k])){ if(T[k]==='-a'||T[k]==='-and') k++; const r=primary(), l=e; e=x=>l(x)&&r(x); } return e; }
  function orE(){ let e=andE(); while(T[k]==='-o'||T[k]==='-or'){ k++; const r=andE(), l=e; e=x=>l(x)||r(x); } return e; }
  let expr=T.length?orE():()=>true;
  if(k<T.length) throw new Usage(`find: paths must precede expression: \`${T[k]}'`);
  if(!hasAction){ const e=expr; expr=x=>{ if(e(x)) c.out(x.p+'\n'); return true; }; }
  let st=0;
  const visit=(p,n,depth,dir,name)=>{
    const x={p,n,base:depth===0?basename(p):name,dir,name};
    if(!depthFirst&&depth>=mind) expr(x);
    if(n.type==='d'&&depth<maxd){
      if(!c.can(n,4)||!c.can(n,1)){ c.err(`find: ‘${p}’: Permission denied\n`); st=1; }
      else for(const [k2,v] of [...n.kids]) visit(joinP(p,k2),v,depth+1,n,k2); }
    if(depthFirst&&depth>=mind) expr(x); };
  for(const p of paths){ const r=c.look(p,false); if(r.err){ c.err(`find: ‘${p}’: ${r.err.message}\n`); st=1; continue; } visit(p,r.node,0,r.dir,r.name); }
  for(const ex of execs) if(ex.list.length) ex.run([...ex.cmd.filter(w=>w!=='{}'),...ex.list]);
  return st;
});
def('xargs','/usr/bin',c=>{
  const a=c.argv.slice(1); const o={}; let i=0;
  for(;i<a.length&&a[i].startsWith('-');i++){ const x=a[i];
    if(x==='-n'){ o.n=+a[++i]; continue; } if(/^-n\d+$/.test(x)){ o.n=+x.slice(2); continue; }
    if(x==='-I'){ o.I=a[++i]; continue; } if(x==='-r'||x==='--no-run-if-empty'){ o.r=1; continue; } if(x==='-0'){ o.z=1; continue; }
    throw usage('xargs',`invalid option -- '${x[1]}'`); }
  const cmd=a.length>i?a.slice(i):['echo'];
  const input=c.stdin();
  if(!cmd[0].includes('/')&&!c.sim.which(cmd[0],c.sh)){ c.err(`xargs: ${cmd[0]}: No such file or directory\n`); return 127; }
  const run=extra=>c.sim.runArgv([...cmd,...extra],c.sh,{stdin:'',stdout:c.io.stdout,stderr:c.io.stderr},[],null,true);
  let st=0;
  if(o.I){ for(const l of input.split('\n').filter(x=>x.trim())){ if(c.sim.runArgv(cmd.map(w=>w.split(o.I).join(l.trim())),c.sh,{stdin:'',stdout:c.io.stdout,stderr:c.io.stderr},[],null,true)) st=123; } return st; }
  const items=o.z?input.split('\0').filter(Boolean):(input.match(/'[^']*'|"[^"]*"|(?:\\.|[^\s'"])+/g)||[]).map(s=>s.replace(/^['"]|['"]$/g,'').replace(/\\(.)/g,'$1'));
  if(!items.length){ if(o.r) return 0; return run([])?123:0; }
  const n=o.n||items.length;
  for(let k=0;k<items.length;k+=n) if(run(items.slice(k,k+n))) st=123;
  return st;
});
def('which','/usr/bin',c=>{
  const args=c.argv.slice(1).filter(x=>!x.startsWith('-')); let st=0;
  for(const nm of args){ const f=c.sim.which(nm,c.sh); if(f) c.out(f.path+'\n'); else { c.err(`/usr/bin/which: no ${nm} in (${c.sh.get('PATH')})\n`); st=1; } }
  return st;
});
def('whereis','/usr/bin',c=>{
  for(const nm of c.argv.slice(1).filter(x=>!x.startsWith('-'))){ const f=c.sim.which(nm,c.sh); const sec=f&&/sbin/.test(f.path)?8:1;
    c.out(f?`${nm}: ${f.path} /usr/share/man/man${sec}/${nm}.${sec}.gz\n`:`${nm}:\n`); }
});
B('type',c=>{
  const a=c.argv.slice(1), t=a[0]==='-t'; const names=a.filter(x=>!x.startsWith('-')); let st=0;
  for(const nm of names){
    if(c.sh.aliases.has(nm)){ c.out(t?'alias\n':`${nm} is aliased to \`${c.sh.aliases.get(nm)}'\n`); continue; }
    if(c.sh.funcs&&c.sh.funcs.has(nm)){ c.out(t?'function\n':`${nm} is a function\n`); continue; }
    if(BUILTIN[nm]){ c.out(t?'builtin\n':`${nm} is a shell builtin\n`); continue; }
    const f=c.sim.which(nm,c.sh); if(f){ c.out(t?'file\n':`${nm} is ${f.path}\n`); continue; }
    if(!t) c.err(`bash: type: ${nm}: not found\n`); st=1; }
  return st;
});
def('file','/usr/bin',c=>{
  const args=c.argv.slice(1).filter(x=>!x.startsWith('-'));
  if(!args.length){ c.err('Usage: file [-bcdEhikLlNnprsSvzZ0] [--apple] [--extension] [--mime-encoding]\n'); return 1; }
  const W=Math.max(...args.map(a=>a.length+1))+1;
  const desc=n=>{ if(n.type==='d') return 'directory'; if(n.type==='l') return `symbolic link to ${n.target}`; if(n.type==='c') return `character special (${n.dev.join('/')})`; if(n.type==='b') return `block special (${n.dev.join('/')})`;
    const b=n.bin; if(b){ if(b.kind==='elf') return 'ELF 64-bit LSB pie executable, x86-64, version 1 (SYSV), dynamically linked, interpreter /lib64/ld-linux-x86-64.so.2, for GNU/Linux 3.2.0, stripped';
      if(b.kind==='tar') return 'POSIX tar archive (GNU)';
      if(b.kind==='gz') return `gzip compressed data, ${b.name?`was "${b.name}", `:''}last modified: ${new Date(n.mtime).toUTCString().replace(/^\w+, /,'').replace(' GMT','')}, from Unix, original size modulo 2^32 ${binSize(b.inner)}`;
      if(b.kind==='enc') return b.enc==='UTF-16'?'Little-endian UTF-16 Unicode text':b.enc==='UTF-16LE'?'data':b.enc==='SHIFT_JIS'||b.enc==='CP932'?'Non-ISO extended-ASCII text':b.enc==='ISO-2022-JP'?'ASCII text, with escape sequences':'ISO-8859 text';
      if(b.kind==='bz2') return 'bzip2 compressed data, block size = 900k'; if(b.kind==='xz') return 'XZ compressed data, checksum CRC64'; }
    const t=n.data; if(t==='') return 'empty';
    const kind=/[^\x00-\x7f]/.test(t)?'Unicode text, UTF-8 text':'ASCII text';
    if(/^#!\s*\/(usr\/)?bin\/bash/.test(t)) return 'Bourne-Again shell script, '+kind+' executable';
    if(/^#!\s*\/(usr\/)?bin\/sh/.test(t)) return 'POSIX shell script, '+kind+' executable';
    return kind; };
  for(const p of args){ const r=c.look(p,false);
    const d=r.err?`cannot open \`${p}' (${r.err.message})`:(r.node.type==='f'&&!c.can(r.node,4))?'regular file, no read permission':desc(r.node);
    c.out((p+':').padEnd(W)+d+'\n'); }
});
def('stat','/usr/bin',c=>{
  const a=c.argv.slice(1); let fmt=null; const args=[];
  for(let i=0;i<a.length;i++){ if(a[i]==='-c'||a[i]==='--format'){ fmt=a[++i]; continue; } if(a[i].startsWith('--format=')){ fmt=a[i].slice(9); continue; } if(!a[i].startsWith('-')) args.push(a[i]); }
  if(!args.length) throw usage('stat','missing operand'); let st=0;
  if(fmt!=null){ for(const p of args){ const r=c.look(p,false); if(r.err){ c.err(`stat: cannot statx '${p}': ${r.err.message}\n`); st=1; continue; } const n=r.node;
      c.out(fmt.replace(/%([aAUGugsnih%])/g,(m,k)=>({a:(n.mode&0o7777).toString(8),A:modeStr(n),U:c.sim.uname(n.uid),G:c.sim.gname(n.gid),u:n.uid,g:n.gid,s:sizeOf(n),n:p,i:n.ino,h:n.nlink,'%':'%'})[k])+'\n'); }
    return st; }
  const ts=t=>{ const d=jst(t); return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth()+1)}-${pad2(d.getUTCDate())} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}.000000000 +0900`; };
  for(const p of args){ const r=c.look(p,false); if(r.err){ c.err(`stat: cannot statx '${p}': ${r.err.message}\n`); st=1; continue; }
    const n=r.node, size=sizeOf(n), kind=n.type==='d'?'directory':n.type==='l'?'symbolic link':n.type==='c'?'character special file':size?'regular file':'regular empty file';
    c.out(`  File: ${p}${n.type==='l'?' -> '+n.target:''}\n  Size: ${String(size).padEnd(10)}\tBlocks: ${String(Math.ceil(size/4096)*8).padEnd(10)} IO Block: 4096   ${kind}\n`+
      `Device: fd00h/64768d\tInode: ${String(n.ino).padEnd(11)} Links: ${n.nlink}\n`+
      `Access: (${oct4(n.mode)}/${modeStr(n)})  Uid: (${String(n.uid).padStart(5)}/${c.sim.uname(n.uid).padStart(8)})   Gid: (${String(n.gid).padStart(5)}/${c.sim.gname(n.gid).padStart(8)})\n`+
      `Access: ${ts(n.mtime)}\nModify: ${ts(n.mtime)}\nChange: ${ts(n.mtime)}\n Birth: ${ts(n.mtime)}\n`); }
  return st;
});
def('du','/usr/bin',c=>{
  const {o,args}=getopt('du',c.argv.slice(1),'shac',{summarize:'s','human-readable':'h',all:'a',total:'c'});
  const fmt=k=>o.h?(k===0?'0':human(k*1024)):String(k); let st=0, total=0;
  const walk=(p,n,depth)=>{ if(n.type!=='d'){ const k=n.type==='f'?Math.ceil(sizeOf(n)/4096)*4:0; if(depth===0||o.a) c.out(`${fmt(k)}\t${p}\n`); return k; }
    let k=4; if(!c.can(n,4)||!c.can(n,1)){ c.err(`du: cannot read directory '${p}': Permission denied\n`); st=1; }
    else for(const [nm,v] of n.kids) k+=walk(joinP(p,nm),v,depth+1);
    if(!o.s||depth===0) c.out(`${fmt(k)}\t${p}\n`); return k; };
  for(const p of args.length?args:['.']){ const r=c.look(p); if(r.err){ c.err(`du: cannot access '${p}': ${r.err.message}\n`); st=1; continue; } total+=walk(p,r.node,0); }
  if(o.c) c.out(`${fmt(total)}\ttotal\n`);
  return st;
});

/* ---- 権限と所有者 ---- */
def('chmod','/usr/bin',c=>{
  let rec=false, verbose=false; const rest=[];
  for(const x of c.argv.slice(1)){
    if(x==='-R'||x==='--recursive'){ rec=true; continue; } if(x==='-v'||x==='--verbose'){ verbose=true; continue; }
    if(/^-[rwxXst]+$/.test(x)&&!rest.length){ rest.push(x); continue; }   // chmod -w file のような記号の指定
    if(/^-[Rvcf]+$/.test(x)){ if(x.includes('R')) rec=true; if(x.includes('v')) verbose=true; continue; }
    if(x.startsWith('-')&&x.length>1&&!rest.length) throw usage('chmod',`invalid option -- '${x[1]}'`);
    rest.push(x); }
  if(!rest.length) throw usage('chmod','missing operand');
  const spec=rest[0], ops=rest.slice(1);
  if(applyMode(spec,0o644,false,0)==null){ c.err(`chmod: invalid mode: ‘${spec}’\nTry 'chmod --help' for more information.\n`); return 1; }
  if(!ops.length) throw usage('chmod',`missing operand after ‘${spec}’`);
  let st=0;
  const one=(p,n)=>{ if(!c.owner(n)){ c.err(`chmod: changing permissions of '${p}': Operation not permitted\n`); st=1; return; }
    let m=applyMode(spec,n.mode,n.type==='d',c.sh.umask);
    if(c.cred.uid!==0&&n.type!=='d'&&(m&0o2000)&&!c.cred.gids.includes(n.gid)) m&=~0o2000;   // 自分が属さないグループの SGID は付かない
    if(verbose) c.out(`mode of '${p}' changed from ${oct4(n.mode)} (${modeStr(n).slice(1)}) to ${oct4(m)} (${modeStr({type:n.type,mode:m}).slice(1)})\n`);
    n.mode=m; };
  const walk=(p,n)=>{ one(p,n); if(rec&&n.type==='d'){ if(!c.can(n,4)||!c.can(n,1)){ c.err(`chmod: cannot read directory '${p}': Permission denied\n`); st=1; return; }
    for(const [k,v] of n.kids) if(v.type!=='l') walk(joinP(p,k),v); } };
  for(const p of ops){ const r=c.look(p); if(r.err){ c.err(`chmod: cannot access '${p}': ${r.err.message}\n`); st=1; continue; } walk(p,r.node); }
  return st;
});
function chownCore(c,nm,ops,uid,gid,rec,verbose){
  let st=0;
  const one=(p,n)=>{
    const self=c.cred.uid===0;
    const okU=uid==null||self||uid===n.uid;
    const okG=gid==null||self||(n.uid===c.cred.uid&&c.cred.gids.includes(gid));
    if(!okU||!okG){ c.err(nm==='chgrp'?`chgrp: changing group of '${p}': Operation not permitted\n`:`chown: changing ownership of '${p}': Operation not permitted\n`); st=1; return; }
    const changed=(uid!=null&&uid!==n.uid)||(gid!=null&&gid!==n.gid);
    if(uid!=null) n.uid=uid; if(gid!=null) n.gid=gid;
    if(changed&&n.type==='f'&&(n.mode&0o111)) n.mode&=~0o6000;   // 実行ファイルの所有者を変えると SUID/SGID は外れる
    if(verbose&&changed) c.out(`changed ownership of '${p}'\n`); };
  const walk=(p,n)=>{ one(p,n); if(rec&&n.type==='d'&&c.can(n,4)&&c.can(n,1)) for(const [k,v] of n.kids) walk(joinP(p,k),v); };
  for(const p of ops){ const r=c.look(p); if(r.err){ c.err(`${nm}: cannot access '${p}': ${r.err.message}\n`); st=1; continue; } walk(p,r.node); }
  return st;
}
def('chown','/usr/bin',c=>{
  const {o,args}=getopt('chown',c.argv.slice(1),'Rvhcf',{recursive:'R',verbose:'v'});
  if(!args.length) throw usage('chown','missing operand');
  if(args.length<2) throw usage('chown',`missing operand after ‘${args[0]}’`);
  const spec=args[0], m=/^([^:.]*)(?:[:.](.*))?$/.exec(spec); let uid=null, gid=null;
  if(m[1]){ const u=c.sim.user(m[1])||(/^\d+$/.test(m[1])?{uid:+m[1],gid:null}:null); if(!u){ c.err(`chown: invalid user: ‘${spec}’\n`); return 1; } uid=u.uid; if(m[2]==='') gid=u.gid; }
  if(m[2]){ const g=c.sim.group(m[2])||(/^\d+$/.test(m[2])?{gid:+m[2]}:null); if(!g){ c.err(`chown: invalid group: ‘${spec}’\n`); return 1; } gid=g.gid; }
  return chownCore(c,'chown',args.slice(1),uid,gid,!!o.R,!!o.v);
});
def('chgrp','/usr/bin',c=>{
  const {o,args}=getopt('chgrp',c.argv.slice(1),'Rvhcf',{recursive:'R',verbose:'v'});
  if(!args.length) throw usage('chgrp','missing operand');
  if(args.length<2) throw usage('chgrp',`missing operand after ‘${args[0]}’`);
  const g=c.sim.group(args[0])||(/^\d+$/.test(args[0])?{gid:+args[0]}:null); if(!g){ c.err(`chgrp: invalid group: ‘${args[0]}’\n`); return 1; }
  return chownCore(c,'chgrp',args.slice(1),null,g.gid,!!o.R,!!o.v);
});
B('umask',c=>{
  const a=c.argv.slice(1);
  if(a[0]==='-S'){ const m=~c.sh.umask&0o777, f=b=>(b&4?'r':'')+(b&2?'w':'')+(b&1?'x':''); c.out(`u=${f(m>>6&7)},g=${f(m>>3&7)},o=${f(m&7)}\n`); return 0; }
  if(!a.length){ c.out(oct4(c.sh.umask)+'\n'); return 0; }
  if(!/^[0-7]{1,4}$/.test(a[0])){ c.err(`bash: umask: ${a[0]}: octal number out of range\n`); return 1; }
  c.sh.umask=parseInt(a[0],8)&0o777; return 0;
});

/* ---- ユーザーとグループ ---- */
def('id','/usr/bin',c=>{
  const {o,args}=getopt('id',c.argv.slice(1),'ugGnr',{user:'u',group:'g',groups:'G',name:'n'});
  const sim=c.sim; let cr;
  if(args[0]){ if(!sim.user(args[0])){ c.err(`id: ‘${args[0]}’: no such user\n`); return 1; } cr=sim.credOf(args[0]); } else cr=c.cred;
  sim.flags.ids.push(args[0]||c.sh.user);
  if(o.u){ c.out((o.n?sim.uname(cr.uid):cr.uid)+'\n'); return 0; }
  if(o.g){ c.out((o.n?sim.gname(cr.gid):cr.gid)+'\n'); return 0; }
  if(o.G){ c.out(cr.gids.map(g=>o.n?sim.gname(g):g).join(' ')+'\n'); return 0; }
  c.out(`uid=${cr.uid}(${sim.uname(cr.uid)}) gid=${cr.gid}(${sim.gname(cr.gid)}) groups=${cr.gids.map(g=>`${g}(${sim.gname(g)})`).join(',')}\n`);
});
def('whoami','/usr/bin',c=>{ c.out(c.sim.uname(c.cred.uid)+'\n'); });
def('groups','/usr/bin',c=>{
  const a=c.argv.slice(1); const sim=c.sim;
  if(!a.length){ c.out(c.cred.gids.map(g=>sim.gname(g)).join(' ')+'\n'); return 0; }
  let st=0; for(const u of a){ if(!sim.user(u)){ c.err(`groups: ‘${u}’: no such user\n`); st=1; continue; } c.out(`${u} : ${sim.credOf(u).gids.map(g=>sim.gname(g)).join(' ')}\n`); } return st;
});
def('who','/usr/bin',c=>{ c.out(`student  pts/0        ${fmtStamp(c.sim.loginAt)} (192.168.10.1)\n`); });
const needRoot=(c,prog,file='passwd')=>{ if(c.cred.uid===0) return false; c.err(`${prog}: Permission denied.\n${prog}: cannot lock /etc/${file}; try again later.\n`); return true; };
def('useradd','/usr/sbin',c=>{
  const {o,args}=getopt('useradd',c.argv.slice(1),'mMd:s:u:g:G:c:N',{'create-home':'m','no-create-home':'M','home-dir:':'d','shell:':'s','uid:':'u','gid:':'g','groups:':'G','comment:':'c'},2);
  if(needRoot(c,'useradd')) return 1;
  if(args.length!==1){ c.err(USERADD_USAGE); return 2; }
  const sim=c.sim, name=args[0];
  if(!/^[a-z_][a-z0-9_-]*$/.test(name)){ c.err(`useradd: invalid user name '${name}'\n`); return 3; }
  if(sim.user(name)){ c.err(`useradd: user '${name}' already exists\n`); return 9; }
  const extra=o.G?o.G.split(','):[];
  for(const g of [...(o.g?[o.g]:[]),...extra]) if(!sim.group(g)&&!(/^\d+$/.test(g)&&sim.groups().some(x=>x.gid===+g))){ c.err(`useradd: group '${g}' does not exist\n`); return 6; }
  const users=sim.users(), groups=sim.groups();
  let uid=o.u!=null?+o.u:Math.max(999,...users.filter(u=>u.uid>=1000&&u.uid<60000).map(u=>u.uid))+1;
  if(o.u!=null&&users.some(u=>u.uid===uid)){ c.err(`useradd: UID ${uid} is not unique\n`); return 4; }
  let gid;
  if(o.g){ const g=sim.group(o.g)||groups.find(x=>x.gid===+o.g); gid=g.gid; }
  else { if(sim.group(name)){ c.err(`useradd: group ${name} exists - if you want to add this user to that group, use -g.\n`); return 9; }
    gid=groups.some(g=>g.gid===uid)?Math.max(999,...groups.filter(g=>g.gid>=1000&&g.gid<60000).map(g=>g.gid))+1:uid;
    sim.setEtc('group',[...sim.etc('group'),`${name}:x:${gid}:`]); sim.setEtc('gshadow',[...sim.etc('gshadow'),`${name}:!::`]); }
  const home=o.d||'/home/'+name, shell=o.s||'/bin/bash';
  sim.setEtc('passwd',[...sim.etc('passwd'),`${name}:x:${uid}:${gid}:${o.c||''}:${home}:${shell}`]);
  sim.setEtc('shadow',[...sim.etc('shadow'),`${name}:!!:${Math.floor(c.fs.now()/DAY)}:0:99999:7:::`]);
  for(const g of extra) sim.addMember(g,name);
  if(!o.M){ const hr=c.look(home);
    if(!hr.err){ c.err(`useradd: warning: the home directory ${home} already exists.\nuseradd: Not copying any file from skel directory into it.\n`); }
    else { const r=c.res(home,false); const h=new Node('d',0o700,uid,gid,c.fs.now()); c.fs.add(r.dir,r.name,h);
      const skel=c.fs.get('/etc/skel'); for(const [k,v] of skel.kids){ const n=new Node('f',0o644,uid,gid,v.mtime); n.data=v.data; c.fs.add(h,k,n); } } }
  /* メールボックスも作る。userdel を -r なしで実行した後に同じ名前で作ると、残っていたものと重なる */
  const spool=c.fs.get('/var/spool/mail');
  if(spool.kids.has(name)) c.err('Creating mailbox file: File exists\n');
  else c.fs.add(spool,name,new Node('f',0o660,uid,12,c.fs.now()));
  sim.flags.useradd.push(name);
  sim.syslog('useradd',`new user: name=${name}, UID=${uid}, GID=${gid}, home=${home}, shell=${shell}, from=/dev/pts/0`,{facility:'authpriv'});
});
def('usermod','/usr/sbin',c=>{
  const {o,args}=getopt('usermod',c.argv.slice(1),'aG:g:s:c:d:mLUl:',{append:'a','groups:':'G','gid:':'g','shell:':'s','comment:':'c',lock:'L',unlock:'U'},2);
  if(needRoot(c,'usermod')) return 1;
  const sim=c.sim, name=args[0];
  if(o.a&&o.G==null){ c.err('usermod: -a flag is only allowed with the -G flag\n'+USERMOD_USAGE); return 2; }
  if(!name){ c.err(USERMOD_USAGE); return 2; }
  if(!sim.user(name)){ c.err(`usermod: user '${name}' does not exist\n`); return 6; }
  if(o.G!=null){ const gs=o.G.split(',').filter(Boolean);
    for(const g of gs) if(!sim.group(g)){ c.err(`usermod: group '${g}' does not exist\n`); return 6; }
    /* -a がないと「指定したグループだけ」に置き換わる。今までの補助グループからは外れる */
    if(!o.a) sim.setEtc('group',sim.etc('group').map(l=>{ const f=l.split(':'); const m=f[3]?f[3].split(','):[]; f[3]=m.filter(x=>x!==name).join(','); return f.join(':'); }));
    for(const g of gs) sim.addMember(g,name); }
  const edit=(i,v)=>sim.setEtc('passwd',sim.etc('passwd').map(l=>{ const f=l.split(':'); if(f[0]===name) f[i]=v; return f.join(':'); }));
  if(o.g!=null){ const g=sim.group(o.g); if(!g){ c.err(`usermod: group '${o.g}' does not exist\n`); return 6; } edit(3,String(g.gid)); }
  if(o.s!=null) edit(6,o.s); if(o.c!=null) edit(4,o.c);
  if(o.L) sim.lockPw(name,true); if(o.U) sim.lockPw(name,false);
  if(o.d!=null) edit(5,o.d);
  if(o.G==null&&o.g==null&&o.s==null&&o.c==null&&!o.L&&!o.U&&o.d==null) c.out('usermod: no changes\n');
});
def('userdel','/usr/sbin',c=>{
  const {o,args}=getopt('userdel',c.argv.slice(1),'rf',{remove:'r',force:'f'},2);
  if(needRoot(c,'userdel')) return 1;
  const sim=c.sim, name=args[0]; if(!name){ c.err('Usage: userdel [options] LOGIN\n'); return 2; }
  const u=sim.user(name); if(!u){ c.err(`userdel: user '${name}' does not exist\n`); return 6; }
  sim.setEtc('passwd',sim.etc('passwd').filter(l=>l.split(':')[0]!==name));
  sim.setEtc('shadow',sim.etc('shadow').filter(l=>l.split(':')[0]!==name));
  sim.setEtc('group',sim.etc('group').filter(l=>{ const f=l.split(':'); return !(f[0]===name&&+f[2]===u.gid); }).map(l=>{ const f=l.split(':'); f[3]=(f[3]?f[3].split(','):[]).filter(x=>x!==name).join(','); return f.join(':'); }));
  if(o.r){ const r=c.look(u.home,false); if(!r.err){ c.fs.drop(r.dir,r.name); } else c.err(`userdel: ${u.home} home directory (${u.home}) not found\n`);
    const spool=c.fs.get('/var/spool/mail'); if(spool.kids.has(name)) c.fs.drop(spool,name); }
});
def('groupadd','/usr/sbin',c=>{
  const {o,args}=getopt('groupadd',c.argv.slice(1),'g:r',{'gid:':'g'},2);
  if(needRoot(c,'groupadd','group')) return 1;
  const sim=c.sim, name=args[0]; if(!name){ c.err('Usage: groupadd [options] GROUP\n'); return 2; }
  if(sim.group(name)){ c.err(`groupadd: group '${name}' already exists\n`); return 9; }
  const gs=sim.groups(); const gid=o.g!=null?+o.g:Math.max(999,...gs.filter(g=>g.gid>=1000&&g.gid<60000).map(g=>g.gid))+1;
  if(gs.some(g=>g.gid===gid)){ c.err(`groupadd: GID '${gid}' already exists\n`); return 4; }
  sim.setEtc('group',[...sim.etc('group'),`${name}:x:${gid}:`]);
});
def('groupdel','/usr/sbin',c=>{
  if(needRoot(c,'groupdel','group')) return 1;
  const sim=c.sim, name=c.argv[1]; const g=name&&sim.group(name); if(!g){ c.err(`groupdel: group '${name}' does not exist\n`); return 6; }
  const u=sim.users().find(x=>x.gid===g.gid); if(u){ c.err(`groupdel: cannot remove the primary group of user '${u.name}'\n`); return 8; }
  sim.setEtc('group',sim.etc('group').filter(l=>l.split(':')[0]!==name));
});
def('gpasswd','/usr/bin',c=>{
  const a=c.argv.slice(1); if(c.cred.uid!==0){ c.err('gpasswd: Permission denied.\n'); return 1; }
  if((a[0]==='-a'||a[0]==='-d')&&a.length===3){ const sim=c.sim; if(!sim.user(a[1])){ c.err(`gpasswd: user '${a[1]}' does not exist\n`); return 3; } if(!sim.group(a[2])){ c.err(`gpasswd: group '${a[2]}' does not exist in /etc/group\n`); return 3; }
    if(a[0]==='-a'){ sim.addMember(a[2],a[1]); c.out(`Adding user ${a[1]} to group ${a[2]}\n`); }
    else { sim.setEtc('group',sim.etc('group').map(l=>{ const f=l.split(':'); if(f[0]===a[2]) f[3]=(f[3]?f[3].split(','):[]).filter(x=>x!==a[1]).join(','); return f.join(':'); })); c.out(`Removing user ${a[1]} from group ${a[2]}\n`); }
    return 0; }
  throw new Unsup('この形の gpasswd');
});
def('passwd','/usr/bin',c=>{
  const a=c.argv.slice(1), sim=c.sim; const flags=a.filter(x=>x.startsWith('-')), names=a.filter(x=>!x.startsWith('-'));
  const me=sim.uname(c.cred.uid), target=names[0]||me;
  if(names[0]&&c.cred.uid!==0){ c.err('passwd: Only root can specify a user name.\n'); return 1; }
  if(!sim.user(target)){ c.err(`passwd: Unknown user name '${target}'.\n`); return 1; }
  if(flags.some(f=>/[lu]/.test(f))){ if(c.cred.uid!==0){ c.err('passwd: Only root can do that.\n'); return 1; } const lock=flags.some(f=>f.includes('l'));
    c.out(`${lock?'Locking':'Unlocking'} password for user ${target}.\n`);
    /* ロックを外すとパスワードが空になる場合は、-f がないと外さない */
    if(!lock&&sim.shadowOf(target).split(':')[1].replace(/^!+/,'')===''&&!flags.some(f=>f.includes('f'))){ c.err('passwd: Warning: unlocked password would be empty.\n'); c.out('passwd: Unsafe operation (use -f to force)\n'); return 1; }
    sim.lockPw(target,lock); c.out('passwd: Success\n'); return 0; }
  if(flags.some(f=>f.includes('S'))){ const h=sim.shadowOf(target).split(':')[1]; c.out(`${target} ${h.startsWith('!')?'LK':h==='*'?'NP':'PS'} ${new Date(c.fs.now()).toISOString().slice(0,10)} 0 99999 7 -1 (${h.startsWith('!')?'Password locked.':'Password set, SHA512 crypt.'})\n`); return 0; }
  const pw=c.cnode&&c.cnode.pre&&c.cnode.pre.pw;
  if(!pw||pw.bad){ c.err('passwd: Authentication token manipulation error\n'); return 1; }
  if(pw.result==='exhausted') return 1;
  if(pw.result==='empty'){ c.err('No password has been supplied.\npasswd: Authentication token manipulation error\n'); return 1; }
  if(pw.result!=='ok'){ c.err('passwd: Authentication token manipulation error\n'); return 1; }
  sim.setPw(target,pw.n1); sim.syslog('passwd',`pam_unix(passwd:chauthtok): password changed for ${target}`,{facility:'authpriv',prio:5});
  c.out('passwd: all authentication tokens updated successfully.\n');
});
def('su','/usr/bin',c=>{
  const a=c.argv.slice(1); let login=false, cmd=null, user=null;
  for(let i=0;i<a.length;i++){ const x=a[i];
    if(x==='-'||x==='-l'||x==='--login') login=true; else if(x==='-c') cmd=a[++i];
    else if(x.startsWith('-')) throw usage('su',`invalid option -- '${x.slice(1,2)}'`); else if(user==null) user=x; }
  user=user||'root'; const sim=c.sim;
  if(!sim.user(user)){ c.err(`su: user ${user} does not exist or the user entry does not contain all the required fields\n`); return 1; }
  const svc=`su${login?'-l':''}`, me=sim.uname(c.cred.uid);
  if(c.cred.uid!==0){ const pre=c.cnode&&c.cnode.pre; if(!pre||!pre.auth){
    sim.syslog('su',`pam_unix(${svc}:auth): authentication failure; logname=${me} uid=${c.cred.uid} euid=0 tty=/dev/pts/0 ruser=${me} rhost=  user=${user}`,{facility:'authpriv',prio:5});
    c.err('su: Authentication failure\n'); return 1; } }
  sim.syslog('su',`pam_unix(${svc}:session): session opened for user ${user}(uid=${sim.user(user).uid}) by ${me}(uid=${c.cred.uid})`,{facility:'authpriv'});
  const nsh=sim.makeShell(user,{login,from:c.sh,io:c.io});
  if(cmd!=null) return sim.runIn(cmd,nsh,c.io);
  sim.pushShell(nsh,c.io);
});
def('sudo','/usr/bin',c=>{
  const a=c.argv.slice(1), sim=c.sim; let user='root', mode=null, i=0;
  for(;i<a.length&&a[i].startsWith('-');i++){ const x=a[i];
    if(x==='-u'){ user=a[++i]; continue; } if(x==='--'){ i++; break; }
    if(x==='-i'||x==='-s'||x==='-l'){ mode=x[1]; continue; }
    if(x==='-k'){ delete sim.sudoOk[c.sh.user]; if(a.length===1) return 0; continue; }
    c.err(`sudo: invalid option -- '${x.slice(1,2)}'\nusage: sudo -h | -K | -k | -V\n`); return 1; }
  const cmd=a.slice(i);
  if(!cmd.length&&!mode){ c.err('usage: sudo -h | -K | -k | -V\nusage: sudo -v [-ABkNnS] [-g group] [-h host] [-p prompt] [-u user]\nusage: sudo -l [-ABkNnS] [-g group] [-h host] [-p prompt] [-U user] [-u user] [command [arg ...]]\nusage: sudo [-ABbEHkNnPS] [-r role] [-t type] [-C num] [-D directory] [-g group] [-h host] [-p prompt] [-R directory] [-T timeout] [-u user] [VAR=value] [-i | -s] [command [arg ...]]\n'); return 1; }
  if(c.cred.uid!==0){
    const pre=c.cnode&&c.cnode.pre;
    const logBase=`${c.sh.user} : %s ; TTY=pts/0 ; PWD=${c.sh.cwd} ; USER=${user} ; COMMAND=${cmd.length?cmd.join(' '):'/bin/bash'}`;
    if(!(pre&&pre.auth)&&!sim.sudoOk[c.sh.user]){
      if(pre&&pre.auth===false) sim.syslog('sudo',logBase.replace('%s','3 incorrect password attempts'),{facility:'authpriv',prio:1});
      c.err(pre&&pre.auth===false?'sudo: 3 incorrect password attempts\n':'sudo: a terminal is required to read the password; either use the -S option to read from standard input or configure an askpass helper\n'); return 1; }
    if(!sim.inSudoers(c.sh.user)){ sim.syslog('sudo',logBase.replace('%s','user NOT in sudoers'),{facility:'authpriv',prio:1}); c.err(`${c.sh.user} is not in the sudoers file.\n`); return 1; } }
  if(!sim.user(user)){ c.err(`sudo: unknown user ${user}\nsudo: error initializing audit plugin sudoers_audit\n`); return 1; }
  /* sudo の実行はすべて認証のログ（/var/log/secure、journalctl）に残る */
  if(mode!=='l'){ const f=cmd.length&&!cmd[0].includes('/')&&sim.which(cmd[0],sim.makeShell(user,{sudo:true,from:c.sh}));
    sim.syslog('sudo',`${c.sh.user} : TTY=pts/0 ; PWD=${c.sh.cwd} ; USER=${user} ; COMMAND=${cmd.length?[f?f.path:cmd[0],...cmd.slice(1)].join(' '):'/bin/bash'}`,{facility:'authpriv',prio:5}); }
  if(mode==='l'){ const me=c.sh.user;
    c.out(`Matching Defaults entries for ${me} on ${HOST}:\n    !visiblepw, always_set_home, match_group_by_gid, always_query_group_plugin,\n    env_reset, env_keep="COLORS DISPLAY HOSTNAME HISTSIZE KDEDIR LS_COLORS",\n    env_keep+="MAIL PS1 PS2 QTDIR USERNAME LANG LC_ADDRESS LC_CTYPE",\n    env_keep+="LC_COLLATE LC_IDENTIFICATION LC_MEASUREMENT LC_MESSAGES",\n    env_keep+="LC_MONETARY LC_NAME LC_NUMERIC LC_PAPER LC_TELEPHONE",\n    env_keep+="LC_TIME LC_ALL LANGUAGE LINGUAS _XKB_CHARSET XAUTHORITY",\n    secure_path=/sbin\\:/bin\\:/usr/sbin\\:/usr/bin\n\nUser ${me} may run the following commands on ${HOST}:\n    (ALL) ALL\n`); return 0; }
  const nsh=sim.makeShell(user,{login:mode==='i',from:c.sh,sudo:true,io:c.io});
  if(mode&&!cmd.length){ sim.pushShell(nsh,c.io); return 0; }
  if(mode) return sim.runIn(cmd.join(' '),nsh,c.io);
  /* sudo はコマンドを secure_path から探す。cd などシェルの組み込みコマンドは実行できない */
  if(!cmd[0].includes('/')&&!sim.which(cmd[0],nsh)){ c.err(`sudo: ${cmd[0]}: command not found\n`); return 1; }
  return sim.runArgv(cmd,nsh,c.io,[],c.cnode,true);
});
B('exit logout',c=>{
  const sim=c.sim, sh=c.sh; const code=c.argv[1]!=null?(parseInt(c.argv[1],10)&255):sh.status;
  if(c.name==='logout'&&!sh.login&&!sh.isScript){ c.err('bash: logout: not login shell: use `exit\'\n'); return 1; }
  if(sh.isScript||sh.isSub){ sh.exitReq=code; return code; }
  if(sim.shells.length>1&&sim.shells[sim.shells.length-1]===sh){ sim.popShell(); c.out(sh.login?'logout\n':'exit\n'); return code; }
  c.out('logout\n'); sim.note('% 最初のログインシェルなので、このドリルでは接続を閉じません'); return 0;
});

/* ---- アーカイブと圧縮 ---- */
function unwrapArc(b){ const layers=[]; while(b&&COMP[b.kind]){ layers.push(b.kind); b=b.inner; } return {layers,core:b}; }
def('tar','/usr/bin',c=>{
  let a=c.argv.slice(1); const old=a.length&&!a[0].startsWith('-')&&/^[A-Za-z]+$/.test(a[0]); if(old) a=['-'+a[0],...a.slice(1)];
  const tryMsg="Try 'tar --help' or 'tar --usage' for more information.";
  let o, args;
  try{ ({o,args}=getopt('tar',a,'cxtvf:zjJC:pP',{create:'c',extract:'x',list:'t',verbose:'v','file:':'f',gzip:'z',bzip2:'j',xz:'J','directory:':'C','preserve-permissions':'p'},2)); }
  catch(e){ const m=/requires an argument -- '(.)'/.exec(e.message); if(old&&m){ c.err(`tar: Old option '${m[1]}' requires an argument.\n${tryMsg}\n`); return 2; } throw e; }
  const modes=['c','x','t'].filter(k=>o[k]);
  if(modes.length!==1){ c.err(modes.length?`tar: You may not specify more than one '-Acdtrux', '--delete' or  '--test-label' option\n${tryMsg}\n`:`tar: You must specify one of the '-Acdtrux', '--delete' or '--test-label' options\n${tryMsg}\n`); return 2; }
  const comp=o.z?'gz':o.j?'bz2':o.J?'xz':null, sim=c.sim;
  if(o.c&&!args.length){ c.err(`tar: Cowardly refusing to create an empty archive\n${tryMsg}\n`); return 2; }
  if(o.f==null&&(o.c?c.tty:c.io.stdin==null)){ c.err(o.c?'tar: Refusing to write archive contents to terminal (missing -f option?)\ntar: Error is not recoverable: exiting now\n':'tar: Refusing to read archive contents from terminal (missing -f option?)\ntar: Error is not recoverable: exiting now\n'); return 2; }
  if(o.f==null) throw new Unsup('-f を付けない tar（標準入出力を使う形）');
  let base=c.sh.cwd;
  if(o.C!=null){ const r=c.look(o.C); if(r.err||r.node.type!=='d'){ c.err(`tar: ${o.C}: Cannot open: ${r.err?r.err.message:'Not a directory'}\ntar: Error is not recoverable: exiting now\n`); return 2; } base=r.abs; }
  const sub=c.sh.fork(); sub.cwd=base; const cc=new Ctx(sim,sub,c.argv,c.io,[],null,'tar');
  if(o.c){
    if(!args.length){ c.err(`tar: Cowardly refusing to create an empty archive\n${tryMsg}\n`); return 2; }
    const entries=[], errs=[]; let stripped=false;
    for(const p of args){
      const r=cc.look(p,false); if(r.err){ errs.push(`tar: ${p}: Cannot stat: ${r.err.message}`); continue; }
      let name=p.replace(/^\/+/,''); if(name!==p) stripped=true; name=name.replace(/\/+$/,'')||'.';
      const walk=(nm,n)=>{
        const e={name:nm,type:n.type,mode:n.mode,uid:n.uid,gid:n.gid,mtime:n.mtime,user:sim.uname(n.uid),group:sim.gname(n.gid),size:0};
        if(n.type==='f'){ if(!cc.can(n,4)){ errs.push(`tar: ${nm}: Cannot open: Permission denied`); return; } e.data=n.data; e.bin=n.bin?structuredClone(n.bin):null; e.size=sizeOf(n); }
        else if(n.type==='l') e.target=n.target;
        else if(n.type!=='d') return;
        entries.push(e); if(o.v) c.out(nm+(n.type==='d'?'/':'')+'\n');
        if(n.type==='d'){ if(!cc.can(n,4)||!cc.can(n,1)){ errs.push(`tar: ${nm}: Cannot open: Permission denied`); return; } for(const [k,v] of n.kids) walk(nm==='.'?k:nm+'/'+k,v); } };
      walk(name,r.node);
    }
    if(stripped) c.err("tar: Removing leading `/' from member names\n");
    let bin={kind:'tar',entries}; if(comp) bin={kind:comp,name:'',inner:bin};
    let sink; try{ sink=sim.openWrite(o.f,c.sh,false); }catch(e){ if(!(e instanceof FsErr)) throw e; c.err(`tar: ${o.f}: Cannot open: ${e.message}\ntar: Error is not recoverable: exiting now\n`); return 2; }
    if(sink.node){ sink.node.bin=bin; sink.node.data=''; sink.node.mtime=c.fs.now(); }
    sim.flags.tars.push({file:o.f,comp});
    if(errs.length){ c.err(errs.join('\n')+'\ntar: Exiting with failure status due to previous errors\n'); return 2; }
    return 0;
  }
  /* 展開と一覧。GNU tar は読むときに圧縮形式を自動で判別するので、z を付けなくても読める */
  const r=c.look(o.f);
  if(r.err){ c.err(comp?`tar (child): ${o.f}: Cannot open: ${r.err.message}\ntar (child): Error is not recoverable: exiting now\ntar: Child returned status 2\ntar: Error is not recoverable: exiting now\n`:`tar: ${o.f}: Cannot open: ${r.err.message}\ntar: Error is not recoverable: exiting now\n`); return 2; }
  if(!c.can(r.node,4)){ c.err(`tar: ${o.f}: Cannot open: Permission denied\ntar: Error is not recoverable: exiting now\n`); return 2; }
  const {layers,core}=unwrapArc(r.node.bin);
  if(comp&&layers[0]!==comp){ c.err({gz:'\ngzip: stdin: not in gzip format\ntar: Child returned status 1\n',bz2:'bzip2: (stdin) is not a bzip2 file.\ntar: Child returned status 2\n',xz:'xz: (stdin): File format not recognized\ntar: Child returned status 1\n'}[comp]+'tar: Error is not recoverable: exiting now\n'); return 2; }
  if(!core||core.kind!=='tar'){ c.err('tar: This does not look like a tar archive\ntar: Exiting with failure status due to previous errors\n'); return 2; }
  const want=args.map(x=>x.replace(/\/+$/,''));
  const sel=core.entries.filter(e=>!want.length||want.some(w=>e.name===w||e.name.startsWith(w+'/')));
  if(o.t){
    for(const e of sel){ const nm=e.name+(e.type==='d'?'/':'');
      if(!o.v){ c.out(nm+'\n'); continue; }
      const ug=`${e.user}/${e.group}`, sz=String(e.size); const pad=' '.repeat(Math.max(1,19-ug.length-sz.length));
      c.out(`${modeStr({type:e.type,mode:e.mode})} ${ug}${pad}${sz} ${fmtStamp(e.mtime)} ${nm}${e.type==='l'?' -> '+e.target:''}\n`); }
    const miss=want.filter(w=>!core.entries.some(e=>e.name===w||e.name.startsWith(w+'/')));
    if(miss.length){ c.err(miss.map(m=>`tar: ${m}: Not found in archive`).join('\n')+'\ntar: Exiting with failure status due to previous errors\n'); return 2; }
    return 0;
  }
  let st=0;
  for(const e of sel){
    if(o.v) c.out(e.name+(e.type==='d'?'/':'')+'\n');
    try{
      const parts=e.name.split('/'); let dir='';
      for(const p of parts.slice(0,-1)){ dir=dir?dir+'/'+p:p; const dr=cc.res(dir); if(!dr.node) cc.create(dr,'d'); else if(dr.node.type!=='d') throw new FsErr('ENOTDIR'); }
      const t=cc.res(e.name,false);
      const keep=c.cred.uid===0||o.p;
      const mode=keep?e.mode:e.mode&~c.sh.umask;
      let n=t.node;
      if(e.type==='d'){ if(!n) n=cc.create(t,'d'); n.mode=mode; }
      else { if(n){ if(n.type==='d') throw new FsErr('EISDIR'); if(!cc.can(t.dir,2)) throw new FsErr('EACCES'); c.fs.drop(t.dir,t.name); }
        n=cc.create(t,e.type==='l'?'l':'f');
        if(e.type==='l') n.target=e.target; else { n.data=e.data; n.bin=e.bin?structuredClone(e.bin):null; n.mode=mode; } }
      n.mtime=e.mtime; if(c.cred.uid===0){ n.uid=e.uid; n.gid=e.gid; }
    }catch(err){ if(!(err instanceof FsErr)) throw err; c.err(`tar: ${e.name}: Cannot open: ${err.message}\n`); st=2; }
  }
  sim.flags.untars.push({file:o.f,base});
  if(st) c.err('tar: Exiting with failure status due to previous errors\n');
  return st;
});
function compressor(kind,prog){ return c=>{
  const nm=c.name, ext=COMP[kind].ext;
  const {o,args}=getopt(nm,c.argv.slice(1),'dkcfvt',{decompress:'d',keep:'k',stdout:'c',force:'f',verbose:'v'});
  const D=o.d||/^(gunzip|bunzip2|unxz|zcat|bzcat|xzcat)$/.test(nm), C=o.c||/cat$/.test(nm);
  const missing=p=>prog==='bzip2'?`bzip2: Can't open input file ${p}: No such file or directory.`:`${prog}: ${p}: No such file or directory`;
  if(!args.length){
    if(!D&&c.tty&&!o.f){ c.err(`${prog}: compressed data not written to a terminal. Use -f to force compression.\nFor help, type: ${prog} -h\n`); return 1; }
    throw new Unsup(`標準入力を使う ${nm}`); }
  let st=0;
  for(const p of args){
    const r=c.look(p,false); if(r.err){ c.err((r.err.code==='ENOENT'?missing(p):`${prog}: ${p}: ${r.err.message}`)+'\n'); st=1; continue; }
    const n=r.node;
    if(n.type==='d'){ c.err(`${prog}: ${p} is a directory -- ignored\n`); st=2; continue; }
    if(!c.can(n,4)){ c.err(`${prog}: ${p}: Permission denied\n`); st=1; continue; }
    if(!D){
      if(p.endsWith(ext)){ c.err(`${prog}: ${p} already has ${ext} suffix -- unchanged\n`); st=2; continue; }
      const bin={kind,name:basename(p),inner:n.bin?n.bin:{kind:'text',data:n.data}};
      if(C){ c.out(textOf({type:'f',bin})); continue; }
      const dr=c.res(p+ext,false);
      if(dr.node&&!o.f){ c.err(`${prog}: ${p}${ext} already exists; not overwritten\n`); st=2; continue; }
      if(!c.can(dr.dir,2)){ c.err(`${prog}: ${p}${ext}: Permission denied\n`); st=1; continue; }
      if(dr.node) c.fs.drop(dr.dir,dr.name);
      const z=c.create(dr,'f'); z.bin=bin; z.mode=n.mode; z.mtime=n.mtime;
      if(o.v) c.out(`${p}:\t${(100-COMP[kind].rate*100).toFixed(1)}% -- replaced with ${p}${ext}\n`);
      if(!o.k) c.fs.drop(r.dir,r.name);
    } else {
      if(!p.endsWith(ext)){ c.err(`${prog}: ${p}: unknown suffix -- ignored\n`); st=2; continue; }
      if(!n.bin||n.bin.kind!==kind){ c.err(`${prog}: ${p}: not in ${prog} format\n`); st=1; continue; }
      const inner=n.bin.inner;
      if(C){ c.out(inner.kind==='text'?inner.data:textOf({type:'f',bin:inner})); continue; }
      const outP=p.slice(0,-ext.length); const dr=c.res(outP,false);
      if(dr.node&&!o.f){ c.err(`${prog}: ${outP} already exists; not overwritten\n`); st=2; continue; }
      if(dr.node) c.fs.drop(dr.dir,dr.name);
      const z=c.create(dr,'f'); if(inner.kind==='text') z.data=inner.data; else z.bin=inner; z.mode=n.mode; z.mtime=n.mtime;
      if(!o.k) c.fs.drop(r.dir,r.name);
    }
  }
  return st; }; }
def('gzip gunzip zcat','/usr/bin',compressor('gz','gzip'));
def('bzip2 bunzip2 bzcat','/usr/bin',compressor('bz2','bzip2'));
def('xz unxz xzcat','/usr/bin',compressor('xz','xz'));

/* ---- プロセスとサービス ---- */
const SIGS={HUP:1,INT:2,QUIT:3,KILL:9,USR1:10,USR2:12,TERM:15,CONT:18,STOP:19};
def('ps','/usr/bin',c=>{
  const a=c.argv.slice(1).join(' ').trim(), sim=c.sim, P=sim.procList(c.sh);
  const time=p=>p.time||'00:00:00';
  if(!a){ const mine=P.filter(p=>p.tty==='pts/0'&&p.uid===c.cred.uid);
    c.out('    PID TTY          TIME CMD\n'+mine.map(p=>`${String(p.pid).padStart(7)} ${p.tty.padEnd(8)} ${time(p)} ${p.cmd.split(' ')[0].replace(/^-/,'').split('/').pop()}`).join('\n')+'\n'); return 0; }
  if(/^-?aux$/.test(a)||a==='ax'||a==='-ax'){
    c.out('USER         PID %CPU %MEM    VSZ   RSS TTY      STAT START   TIME COMMAND\n'+P.map(p=>`${sim.uname(p.uid).slice(0,8).padEnd(8)} ${String(p.pid).padStart(7)} ${p.cpu.padStart(4)} ${p.mem.padStart(4)} ${String(p.vsz).padStart(6)} ${String(p.rss).padStart(5)} ${p.tty.padEnd(8)} ${p.stat.padEnd(4)} ${p.start.padStart(5)} ${time(p).replace(/^00:0?/,'').padStart(6)} ${p.cmd}`).join('\n')+'\n'); return 0; }
  if(/^-e(f|F)?$/.test(a)||a==='-ef'||a==='-A'){
    c.out('UID          PID    PPID  C STIME TTY          TIME CMD\n'+P.map(p=>`${sim.uname(p.uid).slice(0,8).padEnd(8)} ${String(p.pid).padStart(7)} ${String(p.ppid).padStart(7)}  0 ${p.start.padStart(5)} ${p.tty.padEnd(8)} ${time(p)} ${p.cmd}`).join('\n')+'\n'); return 0; }
  throw new Unsup(`ps ${a} の形`);
});
B('kill',c=>{
  const a=c.argv.slice(1), sim=c.sim; let sig=15, i=0;
  if(a[0]==='-l'){ c.out(' 1) SIGHUP\t 2) SIGINT\t 3) SIGQUIT\t 4) SIGILL\t 5) SIGTRAP\n 6) SIGABRT\t 7) SIGBUS\t 8) SIGFPE\t 9) SIGKILL\t10) SIGUSR1\n11) SIGSEGV\t12) SIGUSR2\t13) SIGPIPE\t14) SIGALRM\t15) SIGTERM\n16) SIGSTKFLT\t17) SIGCHLD\t18) SIGCONT\t19) SIGSTOP\t20) SIGTSTP\n'); return 0; }
  const parseSig=s=>{ if(/^\d+$/.test(s)) return +s; const k=s.toUpperCase().replace(/^SIG/,''); return SIGS[k]??null; };
  if(a[0]==='-s'||a[0]==='-n'){ sig=parseSig(a[1]||''); i=2; } else if(a[0]&&a[0].startsWith('-')&&a[0].length>1){ sig=parseSig(a[0].slice(1)); i=1; }
  if(sig==null){ c.err(`bash: kill: ${a[i-1]}: invalid signal specification\n`); return 1; }
  const pids=a.slice(i); if(!pids.length){ c.err('kill: usage: kill [-s sigspec | -n signum | -sigspec] pid | jobspec ... or kill -l [sigspec]\n'); return 2; }
  let st=0;
  for(const s of pids){
    if(!/^\d+$/.test(s)){ c.err(`bash: kill: ${s}: arguments must be process or job IDs\n`); st=1; continue; }
    const r=sim.signal(+s,sig,c.cred); if(r){ c.err(`bash: kill: (${s}) - ${r}\n`); st=1; } }
  return st;
});
def('kill','/usr/bin',c=>BUILTIN.kill(c));
def('pgrep pkill','/usr/bin',c=>{
  const {o,args}=getopt(c.name,c.argv.slice(1),'lu:fx',{});
  if(!args.length){ c.err(`${c.name}: no matching criteria specified\nTry \`${c.name} --help' for more information.\n`); return 2; }
  const sim=c.sim, re=makeRe(c.name,args[0],true,''); const u=o.u?sim.user(o.u):null;
  const hits=sim.procList(c.sh).filter(p=>!p.transient&&(o.f?re.test(p.cmd):re.test(p.name))&&(!u||p.uid===u.uid));
  if(!hits.length) return 1;
  if(c.name==='pgrep'){ c.out(hits.map(p=>o.l?`${p.pid} ${p.name}`:String(p.pid)).join('\n')+'\n'); return 0; }
  let st=0; for(const p of hits){ const r=sim.signal(p.pid,15,c.cred); if(r){ c.err(`pkill: killing pid ${p.pid} failed: ${r}\n`); st=1; } } return st;
});
def('sleep','/usr/bin',c=>{ const a=c.argv[1]; if(a==null) throw usage('sleep','missing operand'); if(!/^\d+(\.\d+)?[smhd]?$/.test(a)){ c.err(`sleep: invalid time interval ‘${a}’\nTry 'sleep --help' for more information.\n`); return 1; } });
def('systemctl','/usr/bin',c=>{
  const a=c.argv.slice(1).filter(x=>x!=='--no-pager'), sim=c.sim;
  const now=a.includes('--now'); const args=a.filter(x=>x!=='--now'&&!x.startsWith('--type')&&x!=='-t');
  const verb=args[0]||'list-units', units=args.slice(1).map(u=>u.replace(/\.service$/,''));
  const wants='/etc/systemd/system/multi-user.target.wants/';
  const enabled=s=>!!c.fs.get(wants+s+'.service',false);
  const root=c.cred.uid===0;
  const deny=(what,u)=>{ c.err(u?`Failed to ${what} ${u}.service: Interactive authentication required.\nSee system logs and 'systemctl status ${u}.service' for details.\n`:`Failed to ${what} unit: Interactive authentication required.\n`); return 1; };
  const known=u=>{ if(sim.svcs[u]) return true; c.err(`Unit ${u}.service could not be found.\n`); return false; };
  /* mask は /etc/systemd/system/名前.service を /dev/null へのリンクにして、手動でも依存関係からでも起動できなくする */
  const maskPath=u=>`/etc/systemd/system/${u}.service`;
  const masked=u=>{ const n=c.fs.get(maskPath(u),false); return !!n&&n.type==='l'&&n.target==='/dev/null'; };
  const TARGETS=['multi-user','graphical','rescue','emergency','poweroff','reboot'];
  switch(verb){
    case 'status': { let st=0; for(const u of units){ const s=sim.svcs[u]; if(!s){ c.err(`Unit ${u}.service could not be found.\n`); st=4; continue; }
        const en=enabled(u)?'enabled':'disabled';
        if(masked(u)){ c.out(`${s.active?'●':'○'} ${u}.service\n     Loaded: masked (Reason: Unit ${u}.service is masked.)\n     Active: `+(s.active?`active (running) since ${WDAY[jst(s.since).getUTCDay()]} ${fmtStamp(s.since)}:00 JST\n`:'inactive (dead)\n')); if(!s.active) st=3; continue; }
        c.out(`${s.active?'●':'○'} ${u}.service - ${s.desc}\n     Loaded: loaded (/usr/lib/systemd/system/${u}.service; ${en}; preset: ${s.preset})\n     Active: `+
          (s.active?`active (running) since ${WDAY[jst(s.since).getUTCDay()]} ${fmtStamp(s.since)}:00 JST\n`:'inactive (dead)\n')+
          (s.docs?`       Docs: ${s.docs.join('\n             ')}\n`:'')+(s.active?`   Main PID: ${s.pid} (${s.bin})\n`:'')+(u===units[units.length-1]?'':'\n'));
        if(!s.active) st=3; } return st; }
    case 'is-active': { let st=0; for(const u of units){ const s=sim.svcs[u]; c.out((s&&s.active?'active':'inactive')+'\n'); if(!(s&&s.active)) st=3; } return st; }
    case 'is-enabled': { let st=0; for(const u of units){ if(!sim.svcs[u]){ c.err(`Failed to get unit file state for ${u}.service: No such file or directory\n`); st=1; continue; } if(masked(u)){ c.out('masked\n'); st=1; continue; } const e=enabled(u); c.out((e?'enabled':'disabled')+'\n'); if(!e) st=1; } return st; }
    case 'start': case 'stop': case 'restart': case 'reload': {
      for(const u of units){ if(!sim.svcs[u]){ c.err(`Failed to ${verb} ${u}.service: Unit ${u}.service not found.\n`); return 5; } if(!root) return deny(verb,u);
        if(verb!=='stop'&&masked(u)){ c.err(`Failed to ${verb} ${u}.service: Unit ${u}.service is masked.\n`); return 1; }
        sim.setActive(u,verb!=='stop'); }
      return 0; }
    case 'enable': case 'disable': {
      for(const u of units) if(!sim.svcs[u]){ c.err(`Failed to ${verb} unit: Unit file ${u}.service does not exist.\n`); return 1; }
      if(!root) return deny(verb);
      for(const u of units) if(verb==='enable'&&masked(u)){ c.err(`Failed to enable unit: Unit file ${maskPath(u)} is masked.\n`); return 1; }
      for(const u of units){ const dir=c.fs.get(wants);
        if(verb==='enable'&&!enabled(u)){ const n=new Node('l',0o777,0,0,c.fs.now()); n.target=`/usr/lib/systemd/system/${u}.service`; c.fs.add(dir,u+'.service',n); c.err(`Created symlink ${wants}${u}.service → /usr/lib/systemd/system/${u}.service.\n`); }
        if(verb==='disable'&&enabled(u)){ c.fs.drop(dir,u+'.service'); c.err(`Removed "${wants}${u}.service".\n`); }
        if(now) sim.setActive(u,verb==='enable'); }
      return 0; }
    case 'list-units': case 'list-unit-files': {
      const names=Object.keys(sim.svcs).sort();
      if(verb==='list-unit-files'){ c.out('UNIT FILE          STATE    PRESET\n'+names.map(u=>`${(u+'.service').padEnd(18)} ${(enabled(u)?'enabled':'disabled').padEnd(8)} ${sim.svcs[u].preset}`).join('\n')+`\n\n${names.length} unit files listed.\n`); return 0; }
      const act=names.filter(u=>sim.svcs[u].active);
      c.out('  UNIT               LOAD   ACTIVE SUB     DESCRIPTION\n'+act.map(u=>`  ${(u+'.service').padEnd(18)} loaded active running ${sim.svcs[u].desc}`).join('\n')+`\n\nLOAD   = Reflects whether the unit definition was properly loaded.\nACTIVE = The high-level unit activation state, i.e. generalization of SUB.\nSUB    = The low-level unit activation state, values depend on unit type.\n${act.length} loaded units listed.\n`); return 0; }
    case 'mask': case 'unmask': {
      if(!root) return deny(verb);   // 権限の確認が先（実物で確認）
      for(const u of units) if(!sim.svcs[u]&&verb==='mask'){ c.err(`Failed to mask unit: Unit file ${u}.service does not exist.\n`); return 1; }
      if(!root) return deny(verb);
      for(const u of units){ const dir=c.fs.get('/etc/systemd/system');
        if(verb==='mask'&&!masked(u)){ const n=new Node('l',0o777,0,0,c.fs.now()); n.target='/dev/null'; c.fs.add(dir,u+'.service',n); c.err(`Created symlink ${maskPath(u)} → /dev/null.\n`); if(now) sim.setActive(u,false); }
        if(verb==='unmask'&&masked(u)){ c.fs.drop(dir,u+'.service'); c.err(`Removed "${maskPath(u)}".\n`); } }
      return 0; }
    /* 起動したときに目指す状態（ターゲット）。/etc/systemd/system/default.target がどのターゲットへのリンクかで決まる */
    case 'get-default': { const n=c.fs.get('/etc/systemd/system/default.target',false); c.out((n&&n.type==='l'?basename(n.target):'multi-user.target')+'\n'); return 0; }
    case 'set-default': { const t=(units[0]||'').replace(/\.target$/,'');
      if(!t){ c.err('Too few arguments.\n'); return 1; }
      if(!TARGETS.includes(t)){ c.err(`Failed to set default target: Unit file ${t}.target does not exist.\n`); return 1; }
      if(!root) return deny('set default target');
      const dir=c.fs.get('/etc/systemd/system'), old=c.fs.get('/etc/systemd/system/default.target',false);
      if(old){ if(old.target===`/usr/lib/systemd/system/${t}.target`) return 0; c.fs.drop(dir,'default.target'); c.err('Removed "/etc/systemd/system/default.target".\n'); }
      const n=new Node('l',0o777,0,0,c.fs.now()); n.target=`/usr/lib/systemd/system/${t}.target`; c.fs.add(dir,'default.target',n);
      c.err(`Created symlink /etc/systemd/system/default.target → /usr/lib/systemd/system/${t}.target.\n`); return 0; }
    case 'isolate': { const t=(units[0]||'').replace(/\.target$/,'');
      if(!TARGETS.includes(t)){ c.err(`Failed to start ${t}.target: Unit ${t}.target not found.\n`); return 5; }
      if(!root) return deny('start',t);
      if(t==='multi-user') return 0;
      if(t==='graphical'){ sim.note('% graphical.target に切り替えました。このサーバーには GUI（gdm）が入っていないため、見た目は変わりません'); return 0; }
      sim.note(`% ${t}.target への切り替えは、今の接続が切れたり電源が切れたりするため、このドリルでは実行しません`); return 0; }
    case 'list-timers': {
      const T=c.fs.now(), H=3600000, M=60000;
      const rel=ms=>{ const m=Math.round(Math.abs(ms)/M); return m>=60?`${Math.floor(m/60)}h${m%60?' '+m%60+'min':''}`:`${m}min`; };
      const st=t=>{ const d=jst(t); return `${WDAY[d.getUTCDay()]} ${d.getUTCFullYear()}-${pad2(d.getUTCMonth()+1)}-${pad2(d.getUTCDate())} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())} JST`; };
      const midnight=Math.ceil((T+9*H)/(24*H))*24*H-9*H;
      const rows=[[T+42*M,T-18*M,'dnf-makecache'],[midnight,midnight-24*H,'logrotate'],[T+19*H,T-5*H,'systemd-tmpfiles-clean']].sort((x,y)=>x[0]-y[0])
        .map(([n,l,u])=>[st(n),rel(n-T)+' left',st(l),rel(T-l)+' ago',u+'.timer',u+'.service']);
      const all=[['NEXT','LEFT','LAST','PASSED','UNIT','ACTIVATES'],...rows], w=all[0].map((_,i)=>Math.max(...all.map(r=>r[i].length)));
      c.out(all.map(r=>r.map((x,i)=>i===5?x:x.padEnd(w[i])).join(' ')).join('\n')+`\n\n${rows.length} timers listed.\nPass --all to see loaded but inactive timers, too.\n`); return 0; }
    default: throw new Unsup(`systemctl ${verb}`);
  }
});

/* ---- ネットワークとシステムの情報（表示だけ） ---- */
def('seq','/usr/bin',c=>{ const a=c.argv.slice(1).map(Number); if(!a.length||a.some(isNaN)) throw usage('seq','missing operand');
  const [f,inc,l]=a.length===1?[1,1,a[0]]:a.length===2?[a[0],1,a[1]]:a; const out=[]; for(let x=f;inc>0?x<=l:x>=l;x+=inc){ out.push(String(x)); if(out.length>10000) break; } c.out(unlines(out)); });
def('basename','/usr/bin',c=>{ const a=c.argv.slice(1); if(!a.length) throw usage('basename','missing operand'); let b=basename(a[0]); if(a[1]&&b.endsWith(a[1])&&b!==a[1]) b=b.slice(0,-a[1].length); c.out(b+'\n'); });
def('dirname','/usr/bin',c=>{ const a=c.argv.slice(1); if(!a.length) throw usage('dirname','missing operand'); c.out(a.map(dirname).join('\n')+'\n'); });
def('clear','/usr/bin',c=>{ c.sim.clearReq=true; });
def('true','/usr/bin',()=>0); def('false','/usr/bin',()=>1);
B('true',()=>0); B('false',()=>1);

/* ---- シェルの組み込みコマンド ---- */
function echoArgs(a){ let n=false, e=false, i=0; for(;i<a.length&&/^-[neE]+$/.test(a[i]);i++){ if(a[i].includes('n')) n=true; if(a[i].includes('e')) e=true; if(a[i].includes('E')) e=false; }
  let s=a.slice(i).join(' '); let stop=false;
  if(e) s=s.replace(/\\([\\abfnrtvc0]|x[0-9a-fA-F]{1,2})/g,(m,k)=>{ if(stop) return ''; if(k==='c'){ stop=true; return ''; } return ({'\\':'\\',a:'\x07',b:'\b',f:'\f',n:'\n',r:'\r',t:'\t',v:'\v','0':'\0'})[k]??String.fromCharCode(parseInt(k.slice(1),16)); });
  return s+(n||stop?'':'\n'); }
B('echo',c=>{ c.out(echoArgs(c.argv.slice(1))); });
def('echo','/usr/bin',c=>{ c.out(echoArgs(c.argv.slice(1))); });
function printfFmt(a){
  const fmt=a[0]??''; let args=a.slice(1), out='';
  const esc=s=>s.replace(/\\([\\nt"])/g,(m,k)=>({n:'\n',t:'\t','\\':'\\','"':'"'})[k]);
  do{ out+=esc(fmt).replace(/%(-?\d*)(?:\.(\d+))?([sdifxoc%])/g,(m,w,p,k)=>{ if(k==='%') return '%'; let v=args.length?args.shift():'';
      if(k==='d'||k==='i') v=String(parseInt(v,10)||0); else if(k==='f') v=(parseFloat(v)||0).toFixed(p==null?6:+p); else if(k==='x') v=(parseInt(v,10)||0).toString(16); else if(k==='o') v=(parseInt(v,10)||0).toString(8); else if(k==='c') v=String(v)[0]||''; else if(p!=null) v=String(v).slice(0,+p);
      v=String(v); const width=Math.abs(parseInt(w||'0',10)); return w.startsWith('-')?v.padEnd(width):v.padStart(width); });
  }while(args.length&&/%[-\d.]*[sdifxoc]/.test(fmt));
  return out; }
B('printf',c=>{ if(c.argv.length<2){ c.err('printf: usage: printf [-v var] format [arguments]\n'); return 2; } c.out(printfFmt(c.argv.slice(1))); });
def('printf','/usr/bin',c=>{ c.out(printfFmt(c.argv.slice(1))); });
B('export',c=>{ const a=c.argv.slice(1), sh=c.sh; const un=a[0]==='-n'; const list=a.filter(x=>x!=='-n'&&x!=='-p');
  if(!list.length){ c.out([...sh.vars].filter(([,v])=>v.x).sort((x,y)=>byteCmp(x[0],y[0])).map(([k,v])=>`declare -x ${k}="${v.v}"`).join('\n')+'\n'); return 0; }
  let st=0; for(const x of list){ const m=/^([A-Za-z_][A-Za-z0-9_]*)(?:=(.*))?$/s.exec(x); if(!m){ c.err(`bash: export: \`${x}': not a valid identifier\n`); st=1; continue; }
    if(m[2]!=null) sh.vars.set(m[1],{v:m[2],x:!un}); else { const e=sh.vars.get(m[1]); if(e) e.x=!un; else if(!un) sh.vars.set(m[1],{v:'',x:true,unset:true}); } }
  return st; });
B('unset',c=>{ const a=c.argv.slice(1), f=a[0]==='-f'; for(const x of a) if(!x.startsWith('-')){ if(f) c.sh.funcs.delete(x); else c.sh.vars.delete(x); } });
B('alias',c=>{ const a=c.argv.slice(1), sh=c.sh;
  if(!a.length||a[0]==='-p'){ c.out([...sh.aliases].sort((x,y)=>byteCmp(x[0],y[0])).map(([k,v])=>`alias ${k}='${v}'`).join('\n')+(sh.aliases.size?'\n':'')); return 0; }
  let st=0; for(const x of a){ const i=x.indexOf('='); if(i<0){ if(sh.aliases.has(x)) c.out(`alias ${x}='${sh.aliases.get(x)}'\n`); else { c.err(`bash: alias: ${x}: not found\n`); st=1; } continue; } sh.aliases.set(x.slice(0,i),x.slice(i+1)); }
  return st; });
B('unalias',c=>{ let st=0; for(const x of c.argv.slice(1)){ if(x==='-a'){ c.sh.aliases.clear(); continue; } if(!c.sh.aliases.delete(x)){ c.err(`bash: unalias: ${x}: not found\n`); st=1; } } return st; });
def('env printenv','/usr/bin',c=>{ const a=c.argv.slice(1), vars=[...c.sh.vars].filter(([,v])=>v.x&&!v.unset);
  if(c.name==='printenv'&&a.length){ let st=0; for(const k of a){ const e=c.sh.vars.get(k); if(e&&e.x) c.out(e.v+'\n'); else st=1; } return st; }
  if(c.name==='env'&&a.length) throw new Unsup('env に続けてコマンドを指定する形');
  c.out(vars.map(([k,v])=>`${k}=${v.v}`).join('\n')+'\n'); });
B('history',c=>{ const sim=c.sim, a=c.argv.slice(1);
  if(a[0]==='-c'){ sim.hist.length=0; return 0; }
  const n=a[0]&&/^\d+$/.test(a[0])?+a[0]:sim.hist.length; const start=sim.hist.length-n;
  c.out(sim.hist.slice(start).map((h,k)=>`${String(start+k+1).padStart(5)}  ${h}`).join('\n')+(n?'\n':'')); });
B('source .',c=>{ const f=c.argv[1]; if(f==null){ c.err(`bash: ${c.name}: filename argument required\n${c.name}: usage: ${c.name} filename [arguments]\n`); return 2; }
  let t; try{ t=c.read(f); }catch(e){ if(!(e instanceof FsErr)) throw e; c.err(`bash: ${f}: ${e.message}\n`); return 1; }
  return c.sim.runIn(t,c.sh,c.io,true); });
def('bash sh','/usr/bin',c=>{ let a=c.argv.slice(1); const sim=c.sim;
  /* -x：実行するコマンドを表示、-n：文法だけ確かめて実行しない、-e：失敗したら終える */
  const opt={}; while(a.length&&/^-[xnev]+$/.test(a[0])){ const f=a.shift(); if(f.includes('x')) opt.xtrace=true; if(f.includes('n')) opt.noexec=true; if(f.includes('e')) opt.errexit=true;
    if(f.includes('v')) sim.note('% bash -v（読んだ行の表示）は、このドリルでは表示を省略します'); }
  if(a[0]==='-c'){ if(a[1]==null){ c.err(`${c.name}: -c: option requires an argument\n`); return 2; }
    /* 子のシェルには export した変数だけが渡る */
    const sub=c.sh.fork(); sub.vars=new Map([...c.sh.vars].filter(([,v])=>v.x).map(([k,v])=>[k,{...v}])); for(const [k,v] of c.av) sub.vars.set(k,{v,x:true});
    sub.aliases=new Map(); sub.funcs=new Map(); sub.isSub=true; sub.pos=a.slice(3); sub.xtrace=!!opt.xtrace; sub.errexit=!!opt.errexit; sub.initScript();
    return opt.noexec?0:sim.runIn(a[1],sub,c.io); }
  if(a.length){ let t; try{ t=c.read(a[0]); }catch(e){ if(!(e instanceof FsErr)) throw e; c.err(`${c.name}: ${a[0]}: ${e.message}\n`); return 127; }
    return sim.runScript(t,a[0],a,c.sh,c.io,c.av,opt); }
  const nsh=sim.makeShell(c.sh.user,{login:false,from:c.sh,keepCred:c.cred}); nsh.via='bash'; sim.pushShell(nsh,c.io); });
/* test と [ ：ファイルの判定、文字列と整数の比較 */
function testEval(c,a){
  if(!a.length) return false;
  if(a[0]==='!') return !testEval(c,a.slice(1));
  const ia=a.indexOf('-a'), io=a.indexOf('-o');
  if(io>0) return testEval(c,a.slice(0,io))||testEval(c,a.slice(io+1));
  if(ia>0) return testEval(c,a.slice(0,ia))&&testEval(c,a.slice(ia+1));
  if(a.length===1) return a[0]!=='';
  if(a.length===2){ const [op,v]=a; const r=()=>c.look(v); const f=()=>{ const x=r(); return x.err?null:x.node; };
    switch(op){ case '-z': return v===''; case '-n': return v!=='';
      case '-e': return !!f(); case '-f': return f()?.type==='f'; case '-d': return f()?.type==='d';
      case '-L': case '-h': { const x=c.look(v,false); return !x.err&&x.node.type==='l'; }
      case '-r': { const n=f(); return !!n&&c.can(n,4); } case '-w': { const n=f(); return !!n&&c.can(n,2); } case '-x': { const n=f(); return !!n&&c.can(n,1); }
      case '-s': { const n=f(); return !!n&&sizeOf(n)>0; }
      default: throw new ShErr(`bash: test: ${op}: unary operator expected`,2); } }
  if(a.length===3){ const [x,op,y]=a;
    if(op==='='||op==='==') return x===y; if(op==='!=') return x!==y;
    const num=v=>{ if(!/^\s*-?\d+\s*$/.test(v)) throw new ShErr(`bash: test: ${v}: integer expression expected`,2); return parseInt(v,10); };
    switch(op){ case '-eq': return num(x)===num(y); case '-ne': return num(x)!==num(y); case '-lt': return num(x)<num(y); case '-le': return num(x)<=num(y); case '-gt': return num(x)>num(y); case '-ge': return num(x)>=num(y); }
    throw new ShErr(`bash: test: ${op}: binary operator expected`,2); }
  throw new ShErr('bash: test: too many arguments',2);
}
B('test',c=>testEval(c,c.argv.slice(1))?0:1);

/* ---- スクリプト用の組み込みコマンド ---- */
B(':',()=>0);
for(const k of ['break','continue']) B(k,c=>{
  const n=c.argv[1]!=null?parseInt(c.argv[1],10):1;
  if(!(n>=1)){ c.err(`bash: ${k}: ${c.argv[1]}: loop count out of range\n`); return 1; }
  if(!c.sh.loopDepth){ c.err(`bash: ${k}: only meaningful in a \`for', \`while', or \`until' loop\n`); return 0; }
  c.sh.jump={kind:k,n:Math.min(n,c.sh.loopDepth)}; return 0; });
B('return',c=>{ const st=c.argv[1]!=null?(parseInt(c.argv[1],10)&255):c.sh.status;
  if(!c.sh.funcDepth){ c.err("bash: return: can only `return' from a function or sourced script\n"); return 1; }
  throw new Ctl('return',st); });
B('shift',c=>{ const n=c.argv[1]!=null?parseInt(c.argv[1],10):1;
  if(!(n>=0)){ c.err(`bash: shift: ${c.argv[1]}: numeric argument required\n`); return 1; }
  if(n>c.sh.pos.length) return 1; c.sh.pos=c.sh.pos.slice(n); return 0; });
B('local',c=>{
  if(!c.sh.funcDepth){ c.err('bash: local: can only be used in a function\n'); return 1; }
  const top=c.sh.localStack[c.sh.localStack.length-1]; let st=0;
  for(const x of c.argv.slice(1)){ const m=/^([A-Za-z_][A-Za-z0-9_]*)(?:=([\s\S]*))?$/.exec(x);
    if(!m){ c.err(`bash: local: \`${x}': not a valid identifier\n`); st=1; continue; }
    if(!top.has(m[1])) top.set(m[1],c.sh.vars.has(m[1])?{...c.sh.vars.get(m[1])}:null);   // 関数を抜けるときに元へ戻す
    c.sh.vars.set(m[1],{v:m[2]??'',x:false}); }
  return st; });
/* read：標準入力から 1 行読んで変数に入れる。変数が複数なら空白で分け、最後の変数に残りをすべて入れる */
B('read',c=>{
  const a=c.argv.slice(1); let raw=false, prompt=null; const names=[];
  for(let i=0;i<a.length;i++){ const x=a[i];
    if(/^-[rp]+$/.test(x)){ if(x.includes('r')) raw=true; if(x.includes('p')) prompt=a[++i]??''; continue; }
    if(x.startsWith('-')){ c.err(`bash: read: ${x}: invalid option\nread: usage: read [-ers] [-a array] [-d delim] [-i text] [-n nchars] [-N nchars] [-p prompt] [-t timeout] [-u fd] [name ...]\n`); return 2; }
    names.push(x); }
  if(!names.length) names.push('REPLY');
  const s=c.io.stdin; let line;
  if(s==null){ if(prompt!=null) c.err(prompt); c.sim.ttyWait('read'); line=''; }
  else if(typeof s==='string'){ if(s==='') { names.forEach(n=>c.sh.set(n,'')); return 1; } line=s.split('\n')[0]; }
  else { if(s.pos>=s.s.length){ names.forEach(n=>c.sh.set(n,'')); return 1; }
    const e=s.s.indexOf('\n',s.pos); line=e<0?s.s.slice(s.pos):s.s.slice(s.pos,e); s.pos=e<0?s.s.length:e+1; }
  if(!raw) line=line.replace(/\\(.)/g,'$1');
  let rest=line.replace(/^[ \t]+/,'');
  names.forEach((n,k)=>{ if(k===names.length-1){ c.sh.set(n,rest.replace(/[ \t]+$/,'')); return; }
    const m=/^(\S*)[ \t]*/.exec(rest); c.sh.set(n,m[1]); rest=rest.slice(m[0].length); });
  return 0; });
B('trap',c=>{
  const a=c.argv.slice(1), SIG=['EXIT','HUP','INT','QUIT','TERM','ERR','DEBUG','RETURN','USR1','USR2'];
  if(!a.length||a[0]==='-p'){ for(const [k,v] of Object.entries(c.sh.traps)) c.out(`trap -- '${v.replace(/'/g,"'\\''")}' ${k}\n`); return 0; }
  if(a[0]==='-l'){ c.out(' 1) SIGHUP\t 2) SIGINT\t 3) SIGQUIT\t 9) SIGKILL\t15) SIGTERM\n'); return 0; }
  const cmd=a[0], sigs=a.slice(1).map(s=>s.toUpperCase().replace(/^SIG/,'')).map(s=>s==='0'?'EXIT':s==='1'?'HUP':s==='2'?'INT':s==='15'?'TERM':s);
  if(!sigs.length){ c.err('trap: usage: trap [-lp] [[arg] signal_spec ...]\n'); return 2; }
  for(const s of sigs){ if(!SIG.includes(s)){ c.err(`bash: trap: ${s}: invalid signal specification\n`); return 1; }
    if(cmd==='-') delete c.sh.traps[s]; else c.sh.traps[s]=cmd; }
  return 0; });
B('set',c=>{
  const a=c.argv.slice(1), sh=c.sh;
  if(!a.length){ c.out([...sh.vars].sort((x,y)=>byteCmp(x[0],y[0])).map(([k,v])=>`${k}=${/[\s'"$\\;&|<>()]/.test(v.v)?`'${v.v.replace(/'/g,"'\\''")}'`:v.v}`).join('\n')+'\n'); return 0; }
  const OPT={noclobber:'noclobber',xtrace:'xtrace',errexit:'errexit'};
  for(let i=0;i<a.length;i++){ const x=a[i];
    if(x==='--'){ sh.pos=a.slice(i+1); return 0; }
    if(x==='-o'||x==='+o'){ const nm=a[++i], on=x==='-o';
      if(nm==null){ c.out(Object.keys(OPT).map(k=>`${k.padEnd(15)}${sh[k]?'on':'off'}`).join('\n')+'\n'); continue; }
      if(!OPT[nm]){ c.err(`bash: set: ${nm}: invalid option name\n`); return 1; } sh[nm]=on; continue; }
    if(/^[-+][A-Za-z]+$/.test(x)){ const on=x[0]==='-';
      for(const f of x.slice(1)){ if(f==='x') sh.xtrace=on; else if(f==='e') sh.errexit=on; else if(f==='C') sh.noclobber=on; else if('uvhmB'.includes(f)){}
        else { c.err(`bash: set: ${x[0]}${f}: invalid option\nset: usage: set [-abefhkmnptuvxBCEHPT] [-o option-name] [--] [-] [arg ...]\n`); return 2; } }
      continue; }
    sh.pos=a.slice(i); return 0; }
  return 0; });
B('wait',()=>0);
B('jobs',()=>0);   // バックグラウンドのジョブは、このドリルではすぐに終わっているので一覧は空
for(const k of ['fg','bg']) B(k,c=>{ c.err(`bash: ${k}: current: no such job\n`); return 1; });
B('builtin',c=>{ const n=c.argv[1]; if(n==null) return 0; const f=BUILTIN[n]; if(!f){ c.err(`bash: builtin: ${n}: not a shell builtin\n`); return 1; } c.argv=c.argv.slice(1); c.name=n; return f(c); });
def('getent','/usr/bin',c=>{
  const [db,key]=c.argv.slice(1); const sim=c.sim;
  const lines=db==='passwd'?sim.etc('passwd'):db==='group'?sim.etc('group'):db==='hosts'?linesOf(textOf(c.fs.get('/etc/hosts'))).ls.filter(l=>l&&!l.startsWith('#')):null;
  if(!lines){ c.err(db?`Unknown database: ${db}\nTry \`getent --help' or \`getent --usage' for more information.\n`:'getent: wrong number of arguments\nTry `getent --help\' or `getent --usage\' for more information.\n'); return db?1:1; }
  if(key==null){ c.out(unlines(lines)); return 0; }
  const hit=lines.filter(l=>db==='hosts'?l.split(/\s+/).includes(key):(l.split(':')[0]===key||l.split(':')[2]===key));
  if(!hit.length) return 2; c.out(unlines(db==='hosts'?hit.map(l=>{ const f=l.split(/\s+/); return f[0].padEnd(15)+' '+f.slice(1).join(' '); }):hit));
});
const USERADD_USAGE=`Usage: useradd [options] LOGIN
       useradd -D
       useradd -D [options]

Options:
      --badname                 do not check for bad names
  -b, --base-dir BASE_DIR       base directory for the home directory of the
                                new account
      --btrfs-subvolume-home    use BTRFS subvolume for home directory
  -c, --comment COMMENT         GECOS field of the new account
  -d, --home-dir HOME_DIR       home directory of the new account
  -D, --defaults                print or change default useradd configuration
  -e, --expiredate EXPIRE_DATE  expiration date of the new account
  -f, --inactive INACTIVE       password inactivity period of the new account
  -g, --gid GROUP               name or ID of the primary group of the new
                                account
  -G, --groups GROUPS           list of supplementary groups of the new
                                account
  -h, --help                    display this help message and exit
  -k, --skel SKEL_DIR           use this alternative skeleton directory
  -K, --key KEY=VALUE           override /etc/login.defs defaults
  -l, --no-log-init             do not add the user to the lastlog and
                                faillog databases
  -m, --create-home             create the user's home directory
  -M, --no-create-home          do not create the user's home directory
  -N, --no-user-group           do not create a group with the same name as
                                the user
  -o, --non-unique              allow to create users with duplicate
                                (non-unique) UID
  -p, --password PASSWORD       encrypted password of the new account
  -r, --system                  create a system account
  -R, --root CHROOT_DIR         directory to chroot into
  -P, --prefix PREFIX_DIR       prefix directory where are located the /etc/* files
  -s, --shell SHELL             login shell of the new account
  -u, --uid UID                 user ID of the new account
  -U, --user-group              create a group with the same name as the user
  -Z, --selinux-user SEUSER     use a specific SEUSER for the SELinux user mapping

`;
const USERMOD_USAGE=`Usage: usermod [options] LOGIN

Options:
  -b, --badname                 allow bad names
  -c, --comment COMMENT         new value of the GECOS field
  -d, --home HOME_DIR           new home directory for the user account
  -e, --expiredate EXPIRE_DATE  set account expiration date to EXPIRE_DATE
  -f, --inactive INACTIVE       set password inactive after expiration
                                to INACTIVE
  -g, --gid GROUP               force use GROUP as new primary group
  -G, --groups GROUPS           new list of supplementary GROUPS
  -a, --append                  append the user to the supplemental GROUPS
                                mentioned by the -G option without removing
                                the user from other groups
  -h, --help                    display this help message and exit
  -l, --login NEW_LOGIN         new value of the login name
  -L, --lock                    lock the user account
  -m, --move-home               move contents of the home directory to the
                                new location (use only with -d)
  -o, --non-unique              allow using duplicate (non-unique) UID
  -p, --password PASSWORD       use encrypted password for the new password
  -R, --root CHROOT_DIR         directory to chroot into
  -P, --prefix PREFIX_DIR       prefix directory where are located the /etc/* files
  -s, --shell SHELL             new login shell for the user account
  -u, --uid UID                 new UID for the user account
  -U, --unlock                  unlock the user account
  -v, --add-subuids FIRST-LAST  add range of subordinate uids
  -V, --del-subuids FIRST-LAST  remove range of subordinate uids
  -w, --add-subgids FIRST-LAST  add range of subordinate gids
  -W, --del-subgids FIRST-LAST  remove range of subordinate gids
  -Z, --selinux-user SEUSER     new SELinux user mapping for the user account

`;
B('[',c=>{ const a=c.argv.slice(1); if(a[a.length-1]!==']'){ c.err("bash: [: missing `]'\n"); return 2; } return testEval(c,a.slice(0,-1))?0:1; });
def('test','/usr/bin',c=>testEval(c,c.argv.slice(1))?0:1);

/* 実機にはあるが、画面だけでは扱いにくいコマンド。案内だけを出す */
/* ================= LinuC Version 11.0 の範囲に合わせて足したコマンド（ネットワーク・転送・SSH） =================
   ネットワークは、このサーバー（192.168.10.20）、ゲートウェイ（192.168.10.1）、DB サーバー db1（192.168.10.30）だけがある構成。
   インターネットには出られない。名前は /etc/hosts → DNS（192.168.10.1 が example.lan を管理）の順に引く */
const DNS_ZONE={'server1.example.lan':'192.168.10.20','db1.example.lan':'192.168.10.30','gw.example.lan':'192.168.10.1','www.example.lan':'192.168.10.20'};
const REACH=new Set(['192.168.10.1','192.168.10.30']);
const OPEN_PORTS={'192.168.10.1':[53],'192.168.10.30':[5432]};   // db1 は PostgreSQL（5432）だけを開けている。SSH で入れるのはこのサーバー自身だけ
const myAddrs=sim=>['127.0.0.1',...(sim.net.ens160.up?sim.net.ens160.addrs.map(a=>a.split('/')[0]):[])];
const isSelf=(sim,ip)=>ip==='::1'||myAddrs(sim).includes(ip);
function dnsLookup(name){ const n=name.replace(/\.$/,''); return DNS_ZONE[n]||null; }
function lookupHost(sim,name){
  if(/^\d+\.\d+\.\d+\.\d+$/.test(name)) return name;
  if(name==='localhost'||name==='localhost.localdomain') return '127.0.0.1';
  for(const l of linesOf(textOf(sim.fs.get('/etc/hosts')||{type:'f',data:''})).ls){ const f=l.replace(/#.*/,'').trim().split(/\s+/); if(f.length>1&&!f[0].includes(':')&&f.slice(1).includes(name)) return f[0]; }
  if(name===sim.hostname) return '192.168.10.20';
  return dnsLookup(name.includes('.')?name:name+'.example.lan');
}
/* そのホストのそのポートで、待ち受けているか */
function portOpen(sim,ip,port){
  if(isSelf(sim,ip)){ if(port===22) return sim.svcs.sshd.active; if(port===80) return sim.svcs.httpd.active; return false; }
  return (OPEN_PORTS[ip]||[]).includes(port); }
const fmt3=x=>x.toFixed(3);

def('ping','/usr/bin',c=>{
  const a=c.argv.slice(1); let count=null, host=null;
  for(let i=0;i<a.length;i++){ const x=a[i];
    if(x==='-c'){ count=parseInt(a[++i],10); continue; } if(/^-c\d+$/.test(x)){ count=+x.slice(2); continue; }
    if(x==='-q'||x==='-n'||x==='-4') continue;
    if(x.startsWith('-')){ c.err(`ping: invalid option -- '${x[1]}'\n`); return 2; }
    host=x; }
  if(!host){ c.err('ping: usage error: Destination address required\n'); return 1; }
  if(!(count>0)&&count!=null){ c.err(`ping: invalid argument: '${a[a.indexOf('-c')+1]}': out of range: 1 <= value <= 9223372036854775807\n`); return 1; }
  const ip=lookupHost(c.sim,host);
  if(!ip){ c.err(`ping: ${host}: Name or service not known\n`); return 2; }
  if(count==null){ count=4; c.sim.note('% 実機の ping は Ctrl+C で止めるまで送り続けます。このドリルでは 4 回で止めました（回数は -c で指定します）'); }
  const self=isSelf(c.sim,ip), ok=self||REACH.has(ip), local=/^192\.168\.10\./.test(ip)||self;
  const shown=`${host} (${ip})`, from=host===ip?ip:`${host==='localhost'?'localhost':host} (${ip})`;
  c.out(`PING ${shown} 56(84) bytes of data.\n`);
  const t=[];
  if(ok) for(let k=1;k<=count;k++){ const v=self?0.031+0.006*(k%4):0.352+0.041*((k*7)%5); t.push(v); c.out(`64 bytes from ${from}: icmp_seq=${k} ttl=64 time=${fmt3(v)} ms\n`); }
  else if(local) for(let k=1;k<=count;k+=3) c.out(`From 192.168.10.20 icmp_seq=${k} Destination Host Unreachable\n`);
  const time=(count-1)*1001+(ok?2:40);
  c.out(`\n--- ${host} ping statistics ---\n`);
  if(ok){ const mn=Math.min(...t), mx=Math.max(...t), av=t.reduce((s,x)=>s+x,0)/t.length, md=Math.sqrt(t.reduce((s,x)=>s+(x-av)**2,0)/t.length);
    c.out(`${count} packets transmitted, ${count} received, 0% packet loss, time ${time}ms\nrtt min/avg/max/mdev = ${fmt3(mn)}/${fmt3(av)}/${fmt3(mx)}/${fmt3(md)} ms\n`); return 0; }
  c.out(local?`${count} packets transmitted, 0 received, +${count} errors, 100% packet loss, time ${time}ms\n`:`${count} packets transmitted, 0 received, 100% packet loss, time ${time}ms\n`);
  if(local) c.out('pipe 3\n');
  return 1;
});
def('host','/usr/bin',c=>{
  const a=c.argv.slice(1).filter(x=>!x.startsWith('-')); const name=a[0];
  if(!name){ c.err('Usage: host [-aCdilrTvVw] [-c class] [-N ndots] [-t type] [-W time]\n            [-R number] [-m flag] [-p port] hostname [server]\n'); return 1; }
  if(/^\d+\.\d+\.\d+\.\d+$/.test(name)){ const hit=Object.entries(DNS_ZONE).find(([,v])=>v===name), rev=name.split('.').reverse().join('.')+'.in-addr.arpa';
    if(hit){ c.out(`${rev} domain name pointer ${hit[0]}.\n`); return 0; } c.out(`Host ${rev} not found: 3(NXDOMAIN)\n`); return 1; }
  /* host は /etc/hosts を見ず、DNS だけに問い合わせる。短い名前には /etc/resolv.conf の search を付ける */
  const fq=name.includes('.')?name:name+'.example.lan', ip=dnsLookup(fq);
  if(ip){ c.out(`${fq} has address ${ip}\n`); return 0; }
  c.out(`Host ${name} not found: 3(NXDOMAIN)\n`); return 1;
});
def('dig','/usr/bin',c=>{
  const a=c.argv.slice(1), short=a.includes('+short'), name=(a.find(x=>!x.startsWith('+')&&!x.startsWith('-')&&!x.startsWith('@'))||'.');
  const fq=name.replace(/\.$/,''), ip=dnsLookup(fq), id=10000+((fq.length*7919)%50000);
  if(short){ if(ip) c.out(ip+'\n'); return 0; }
  const d=jst(c.fs.now());
  c.out(`\n; <<>> DiG 9.16.23-RH <<>> ${a.join(' ')}\n;; global options: +cmd\n;; Got answer:\n;; ->>HEADER<<- opcode: QUERY, status: ${ip?'NOERROR':'NXDOMAIN'}, id: ${id}\n`+
    `;; flags: qr${fq.endsWith('example.lan')?' aa':''} rd ra; QUERY: 1, ANSWER: ${ip?1:0}, AUTHORITY: ${ip?0:1}, ADDITIONAL: 1\n\n;; OPT PSEUDOSECTION:\n; EDNS: version: 0, flags:; udp: 1232\n;; QUESTION SECTION:\n;${fq}.\t\t\tIN\tA\n\n`+
    (ip?`;; ANSWER SECTION:\n${fq}.\t3600\tIN\tA\t${ip}\n\n`:`;; AUTHORITY SECTION:\n${fq.endsWith('example.lan')?'example.lan.\t\t3600\tIN\tSOA\tgw.example.lan. admin.example.lan. 2026120901 3600 600 86400 3600':'.\t\t\t86400\tIN\tSOA\ta.root-servers.net. nstld.verisign-grs.com. 2026120900 1800 900 604800 86400'}\n\n`)+
    `;; Query time: 1 msec\n;; SERVER: 192.168.10.1#53(192.168.10.1)\n;; WHEN: ${WDAY[d.getUTCDay()]} ${MON[d.getUTCMonth()]} ${pad2(d.getUTCDate())} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())} JST ${d.getUTCFullYear()}\n;; MSG SIZE  rcvd: ${ip?60:104}\n\n`);
  return 0;
});
def('tracepath','/usr/bin',c=>{
  const host=c.argv.slice(1).find(x=>!x.startsWith('-')); if(!host){ c.err('Usage: tracepath [-4] [-6] [-n] [-b] [-l <len>] [-p port] <destination>\n'); return 255; }
  const ip=lookupHost(c.sim,host); if(!ip){ c.err(`tracepath: ${host}: Name or service not known\n`); return 255; }
  c.out(' 1?: [LOCALHOST]                      pmtu 1500\n');
  if(isSelf(c.sim,ip)||REACH.has(ip)){ c.out(` 1:  ${host.padEnd(51)}0.412ms reached\n     Resume: pmtu 1500 hops 1 back 1 \n`); return 0; }
  c.out(' 1:  _gateway                                              0.402ms \n 2:  no reply\n 3:  no reply\n     Too many hops: pmtu 1500\n     Resume: pmtu 1500 \n');
  c.sim.note('% このドリルはインターネットに出られないので、ゲートウェイより先は応答がありません（実機では 30 段まで試します）'); return 0;
});
def('traceroute','/usr/bin',c=>{
  const host=c.argv.slice(1).find(x=>!x.startsWith('-')); if(!host){ c.err('Usage:\n  traceroute [ -46dFITnreAUDV ] [ -f first_ttl ] [ -g gate,... ] [ -i device ] [ -m max_ttl ] [ -N squeries ] [ -p port ] [ -t tos ] [ -l flow_label ] [ -w MAX,HERE,NEAR ] [ -q nqueries ] [ -s src_addr ] [ -z sendwait ] [ --fwmark=num ] host [ packetlen ]\n'); return 2; }
  const ip=lookupHost(c.sim,host); if(!ip){ c.err(`${host}: Name or service not known\nCannot handle "host" cmdline arg \`${host}' on position 1 (argc 1)\n`); return 2; }
  c.out(`traceroute to ${host} (${ip}), 30 hops max, 60 byte packets\n`);
  if(isSelf(c.sim,ip)||REACH.has(ip)){ c.out(` 1  ${host} (${ip})  0.412 ms  0.388 ms  0.371 ms\n`); return 0; }
  c.out(' 1  _gateway (192.168.10.1)  0.402 ms  0.385 ms  0.377 ms\n 2  * * *\n 3  * * *\n');
  c.sim.note('% このドリルはインターネットに出られないので、ゲートウェイより先は * になります（実機では 30 段まで続きます）'); return 0;
});
def('nc ncat','/usr/bin',c=>{
  const a=c.argv.slice(1); const fl=a.filter(x=>x.startsWith('-')).join(''), rest=a.filter(x=>!x.startsWith('-'));
  const v=fl.includes('v'), z=fl.includes('z');
  if(rest.length<2){ c.err('Ncat: You must specify a host to connect to. QUITTING.\n'); return 2; }
  const ip=lookupHost(c.sim,rest[0]), port=parseInt(rest[1],10);
  if(v) c.err('Ncat: Version 7.92 ( https://nmap.org/ncat )\n');
  if(!ip){ c.err(`Ncat: Could not resolve hostname "${rest[0]}": Name or service not known. QUITTING.\n`); return 2; }
  if(!isSelf(c.sim,ip)&&!REACH.has(ip)){ c.err('Ncat: TIMEOUT.\n'); return 1; }
  if(!portOpen(c.sim,ip,port)){ c.err('Ncat: Connection refused.\n'); return 1; }
  if(v) c.err(`Ncat: Connected to ${ip}:${port}.\n`);
  if(!z) throw new Unsup('nc での対話的な送受信（-z で接続できるかだけを確かめてください）');
  if(v) c.err('Ncat: 0 bytes sent, 0 bytes received in 0.02 seconds.\n');
  return 0;
});
/* nmcli：NetworkManager の接続（プロファイル）と、実際の装置の状態を分けて持つ。modify は設定だけを変え、up で反映する */
def('nmcli','/usr/bin',c=>{
  const a=c.argv.slice(1), sim=c.sim; const obj=(a[0]||'general'), verb=a[1];
  const is=(x,full)=>full.startsWith(x)&&x.length>0;
  if(is(obj,'general')){ c.out('STATE      CONNECTIVITY  WIFI-HW  WIFI     WWAN-HW  WWAN    \nconnected  limited       missing  enabled  missing  enabled \n'); return 0; }
  if(is(obj,'device')){ if(!verb||is(verb,'status')){ c.out(`DEVICE  TYPE      STATE                   CONNECTION \nens160  ethernet  ${sim.net.ens160.up?'connected              ':'disconnected           '}  ${sim.net.ens160.up?'ens160':'--    '}     \nlo      loopback  connected (externally)  lo         \n`); return 0; }
    if(is(verb,'show')){ const e=sim.net.ens160; c.out(`GENERAL.DEVICE:                         ens160\nGENERAL.TYPE:                           ethernet\nGENERAL.HWADDR:                         ${e.mac.toUpperCase()}\nGENERAL.STATE:                          ${e.up?'100 (connected)':'30 (disconnected)'}\n`+e.addrs.map((x,k)=>`IP4.ADDRESS[${k+1}]:                         ${x}\n`).join('')+`IP4.GATEWAY:                            ${sim.net.gw||'--'}\nIP4.DNS[1]:                             ${sim.nm.ens160['ipv4.dns']}\n`); return 0; } }
  if(is(obj,'connection')){
    const p=sim.nm.ens160;
    if(!verb||is(verb,'show')){ const name=a[2];
      if(!name){ c.out('NAME    UUID                                  TYPE      DEVICE \nens160  5fb06bd0-0bb0-7ffb-45f1-d6edd65f3e03  ethernet  '+(sim.net.ens160.up?'ens160':'--    ')+' \nlo      0d7e2ae6-9d3a-4c4c-8a3b-5d39d7c7e2a1  loopback  lo     \n'); return 0; }
      if(name!=='ens160'){ c.err(`Error: ${name} - no such connection profile.\n`); return 10; }
      c.out(`connection.id:                          ens160\nconnection.uuid:                        5fb06bd0-0bb0-7ffb-45f1-d6edd65f3e03\nconnection.type:                        802-3-ethernet\nconnection.interface-name:              ens160\nconnection.autoconnect:                 ${p['connection.autoconnect']}\n`+
        `ipv4.method:                            ${p['ipv4.method']}\nipv4.dns:                               ${p['ipv4.dns']}\nipv4.addresses:                         ${p['ipv4.addresses']}\nipv4.gateway:                           ${p['ipv4.gateway']}\n`); return 0; }
    if(is(verb,'modify')||is(verb,'up')||is(verb,'down')){
      const name=a[2]; if(name!=='ens160'){ c.err(`Error: unknown connection '${name}'.\n`); return 10; }
      if(c.cred.uid!==0){ c.err(is(verb,'modify')?`Error: Failed to modify connection 'ens160': Not authorized to modify connection\n`:`Error: Connection activation failed: Not authorized to control networking.\n`); return 1; }
      if(is(verb,'modify')){ const kv=a.slice(3); if(!kv.length||kv.length%2){ c.err('Error: <setting>.<property> argument is missing.\n'); return 2; }
        for(let k=0;k<kv.length;k+=2){ let key=kv[k]; const plus=key.startsWith('+'); key=key.replace(/^[+-]/,'');
          const alias={'ip4':'ipv4.addresses','gw4':'ipv4.gateway','ipv4.address':'ipv4.addresses','autoconnect':'connection.autoconnect'}; key=alias[key]||key;
          if(!(key in p)&&!['ipv4.addresses','ipv4.gateway','ipv4.dns','ipv4.method','connection.autoconnect'].includes(key)){ c.err(`Error: invalid property '${key.split('.')[1]||key}': unknown property.\n`); return 2; }
          if(key==='ipv4.addresses'&&!/^\d+\.\d+\.\d+\.\d+\/\d+(,\s*\d+\.\d+\.\d+\.\d+\/\d+)*$/.test(kv[k+1])){ c.err(`Error: failed to modify ipv4.addresses: invalid IP address: Invalid IPv4 address '${kv[k+1]}'.\n`); return 2; }
          p[key]=plus&&p[key]?p[key]+','+kv[k+1]:kv[k+1]; }
        return 0; }
      if(is(verb,'up')){ const e=sim.net.ens160; e.up=true; e.addrs=p['ipv4.addresses'].split(',').map(s=>s.trim()); sim.net.gw=p['ipv4.gateway']||null;
        const r=sim.fs.get('/etc/resolv.conf'); if(r) r.data=`# Generated by NetworkManager\nsearch example.lan\nnameserver ${p['ipv4.dns']}\n`;
        sim.syslog('NetworkManager',`<info>  [${(c.fs.now()/1000).toFixed(4)}] device (ens160): Activation: successful, device activated.`,{pid:812});
        c.out('Connection successfully activated (D-Bus active path: /org/freedesktop/NetworkManager/ActiveConnection/3)\n'); return 0; }
      sim.net.ens160.up=false; c.out("Connection 'ens160' successfully deactivated (D-Bus active path: /org/freedesktop/NetworkManager/ActiveConnection/3)\n"); return 0; }
  }
  throw new Unsup(`nmcli ${a.join(' ')}`);
});
def('ip','/usr/sbin',c=>{
  let a=c.argv.slice(1); const brief=a.includes('-br'), only4=a.includes('-4'); a=a.filter(x=>!x.startsWith('-'));
  const sim=c.sim, e=sim.net.ens160, obj=a[0]||'', verb=a[1]||'show';
  const pre=(x,w)=>w.startsWith(x)&&x.length>0;
  const need=()=>{ if(c.cred.uid!==0){ c.err('RTNETLINK answers: Operation not permitted\n'); return true; } return false; };
  if(pre(obj,'address')||obj==='a'){
    if(pre(verb,'add')||pre(verb,'del')){ if(need()) return 2; const addr=a[2], di=a.indexOf('dev'); if(!addr||di<0||a[di+1]!=='ens160'){ c.err('Cannot find device "'+(a[di+1]||'')+'"\n'); return 1; }
      if(pre(verb,'add')){ if(e.addrs.includes(addr)){ c.err('RTNETLINK answers: File exists\n'); return 2; } e.addrs.push(addr); }
      else { if(!e.addrs.includes(addr)){ c.err('RTNETLINK answers: Cannot assign requested address\n'); return 2; } e.addrs=e.addrs.filter(x=>x!==addr); }
      return 0; }
    if(brief){ c.out(`lo               UNKNOWN        127.0.0.1/8 ::1/128 \nens160           ${e.up?'UP     ':'DOWN   '}        ${e.addrs.join(' ')} fe80::20c:29ff:fe3a:5b7c/64 \n`); return 0; }
    const v6=x=>only4?'':x;
    c.out(`1: lo: <LOOPBACK,UP,LOWER_UP> mtu 65536 qdisc noqueue state UNKNOWN group default qlen 1000\n${only4?'':'    link/loopback 00:00:00:00:00:00 brd 00:00:00:00:00:00\n'}    inet 127.0.0.1/8 scope host lo\n       valid_lft forever preferred_lft forever\n`+v6('    inet6 ::1/128 scope host \n       valid_lft forever preferred_lft forever\n')+
      `2: ens160: <BROADCAST,MULTICAST${e.up?',UP,LOWER_UP':''}> mtu 1500 qdisc mq state ${e.up?'UP':'DOWN'} group default qlen 1000\n${only4?'':`    link/ether ${e.mac} brd ff:ff:ff:ff:ff:ff\n    altname enp3s0\n`}`+
      (e.up?e.addrs.map((x,k)=>{ const [ip,len]=x.split('/'); const bc=ip.split('.').slice(0,3).join('.')+'.255'; return `    inet ${x} brd ${bc} scope global ${k?'secondary ':''}noprefixroute ens160\n       valid_lft forever preferred_lft forever\n`; }).join('')+v6('    inet6 fe80::20c:29ff:fe3a:5b7c/64 scope link noprefixroute \n       valid_lft forever preferred_lft forever\n'):''));
    return 0; }
  if(pre(obj,'route')||obj==='r'){
    if(pre(verb,'add')||pre(verb,'del')){ if(need()) return 2; if(a[2]==='default'&&a[3]==='via'){ sim.net.gw=pre(verb,'add')?a[4]:null; return 0; } throw new Unsup('この形の ip route'); }
    if(!e.up){ c.out(''); return 0; }
    c.out((sim.net.gw?`default via ${sim.net.gw} dev ens160 proto static metric 100 \n`:'')+e.addrs.map(x=>{ const ip=x.split('/')[0]; return `192.168.10.0/24 dev ens160 proto kernel scope link src ${ip} metric 100 \n`; }).slice(0,1).join('')); return 0; }
  if(pre(obj,'link')){
    if(verb==='set'){ if(need()) return 2; const dev=a[2]; if(dev!=='ens160'){ c.err(`Cannot find device "${dev}"\n`); return 1; } if(a.includes('down')) e.up=false; if(a.includes('up')) e.up=true; return 0; }
    c.out(`1: lo: <LOOPBACK,UP,LOWER_UP> mtu 65536 qdisc noqueue state UNKNOWN mode DEFAULT group default qlen 1000\n    link/loopback 00:00:00:00:00:00 brd 00:00:00:00:00:00\n2: ens160: <BROADCAST,MULTICAST${e.up?',UP,LOWER_UP':''}> mtu 1500 qdisc mq state ${e.up?'UP':'DOWN'} mode DEFAULT group default qlen 1000\n    link/ether ${e.mac} brd ff:ff:ff:ff:ff:ff\n    altname enp3s0\n`); return 0; }
  if(pre(obj,'neighbour')||obj==='n'){ c.out('192.168.10.1 dev ens160 lladdr 00:50:56:c0:00:08 REACHABLE \n'); return 0; }
  throw new Unsup(`ip ${obj}`);
});
/* ss：待ち受け（-l）と確立済みの接続。-p はプロセスも表示する（他人のプロセスは root でないと見えない） */
def('ss','/usr/sbin',c=>{
  const a=c.argv.slice(1).filter(x=>x.startsWith('-')).join(''), sim=c.sim;
  const T=a.includes('t'), U=a.includes('u'), L=a.includes('l'), A=a.includes('a'), N=a.includes('n'), P=a.includes('p');
  const tcp=T||!U, udp=U, root=c.cred.uid===0, names={22:'ssh',80:'http',323:'323'};
  const rows=[];
  const add=(proto,state,rq,sq,local,peer,proc)=>rows.push({proto,state,rq,sq,local,peer,proc});
  const port=(addr,p)=>addr+':'+(N?p:(names[p]||p));
  if(tcp&&(L||A)){ if(sim.svcs.sshd.active){ add('tcp','LISTEN',0,128,port('0.0.0.0',22),'0.0.0.0:*',['sshd',sim.svcs.sshd.pid,3]); add('tcp','LISTEN',0,128,port('[::]',22),'[::]:*',['sshd',sim.svcs.sshd.pid,4]); }
    if(sim.svcs.httpd.active) add('tcp','LISTEN',0,511,port('*',80),'*:*',['httpd',sim.svcs.httpd.pid,4]); }
  if(udp&&(L||A)&&sim.svcs.chronyd.active){ add('udp','UNCONN',0,0,port('127.0.0.1',323),'0.0.0.0:*',['chronyd',sim.svcs.chronyd.pid,5]); add('udp','UNCONN',0,0,port('[::1]',323),'[::]:*',['chronyd',sim.svcs.chronyd.pid,6]); }
  if(tcp&&(!L||A)) add('tcp','ESTAB',0,0,port('192.168.10.20',22),'192.168.10.1:51022',['sshd',1504,4]);
  const both=T&&U||(U&&A);
  const head=(both?'Netid ':'')+'State  Recv-Q Send-Q Local Address:Port Peer Address:Port'+(P?'Process'+' '.repeat(23):'');
  const w=Math.max(16,...rows.map(r=>r.local.length));   // 実物の列幅（RHEL 9 の ss で確認）
  c.out(head+'\n'+rows.map(r=>(both?r.proto.padEnd(6):'')+`${r.state.padEnd(6)} ${String(r.rq).padEnd(6)} ${String(r.sq).padEnd(6)} ${r.local.padStart(w)} ${r.peer.padStart(16)}   `+(P&&(root||(r.proc[1]===1504))?` users:(("${r.proc[0]}",pid=${r.proc[1]},fd=${r.proc[2]}))`:'')).join('\n')+(rows.length?'\n':''));
  return 0;
});

/* ---- Web とファイル転送：相手はこのサーバーの httpd（/var/www/html）。apache ユーザーが読めないファイルは 403 ---- */
function httpGet(sim,url){
  const m=/^(https?):\/\/([^/:]+)(?::(\d+))?(\/[^?#]*)?/.exec(url);
  if(!m) return {err:3,msg:`URL using bad/illegal format or missing URL`};
  const host=m[2], port=+(m[3]||(m[1]==='https'?443:80)), path=m[4]||'/';
  const ip=lookupHost(sim,host); if(!ip) return {err:6,msg:`Could not resolve host: ${host}`};
  if(!isSelf(sim,ip)&&!REACH.has(ip)) return {err:28,msg:`Failed to connect to ${host} port ${port}: Connection timed out`};
  if(!portOpen(sim,ip,port)) return {err:7,msg:`Failed to connect to ${host} port ${port}: Connection refused`};
  const apache={uid:48,gid:48,gids:[48],name:'apache'};
  const fp='/var/www/html'+(path.endsWith('/')?path+'index.html':path);
  let r; try{ r=sim.fs.resolve(fp,'/',apache,true); }catch(e){ r={err:e}; }
  const page=(code,title,body)=>`<!DOCTYPE HTML PUBLIC "-//IETF//DTD HTML 2.0//EN">\n<html><head>\n<title>${code} ${title}</title>\n</head><body>\n<h1>${title}</h1>\n<p>${body}</p>\n</body></html>\n`;
  if(r.err&&r.err.code==='EACCES'||r.node&&!sim.fs.can(r.node,apache,4)){
    sim.syslog('httpd',`[core:error] [pid ${sim.svcs.httpd.pid}] (13)Permission denied: AH00132: file permissions deny server access: ${fp}`,{facility:'daemon',prio:3,unit:'httpd'});
    return {code:403,status:'Forbidden',type:'text/html; charset=iso-8859-1',body:page(403,'Forbidden',`You don't have permission to access this resource.`)}; }
  if(r.err||!r.node||r.node.type!=='f') return {code:404,status:'Not Found',type:'text/html; charset=iso-8859-1',body:page(404,'Not Found','The requested URL was not found on this server.')};
  return {code:200,status:'OK',type:/\.html?$/.test(fp)?'text/html; charset=UTF-8':'text/plain; charset=UTF-8',body:textOf(r.node),name:basename(fp)};
}
const httpDate=t=>{ const d=new Date(t); return `${WDAY[d.getUTCDay()]}, ${pad2(d.getUTCDate())} ${MON[d.getUTCMonth()]} ${d.getUTCFullYear()} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())} GMT`; };
def('curl','/usr/bin',c=>{
  const a=c.argv.slice(1); let url=null, out=null, O=false, s=false, I=false, f=false;
  for(let i=0;i<a.length;i++){ const x=a[i];
    if(x==='-o'||x==='--output'){ out=a[++i]; continue; } if(x==='-O'||x==='--remote-name'){ O=true; continue; }
    if(/^-[sSIfLOkv]+$/.test(x)){ if(x.includes('s')) s=true; if(x.includes('I')) I=true; if(x.includes('f')) f=true; if(x.includes('O')) O=true; continue; }
    if(x.startsWith('-')){ c.err(`curl: option ${x}: is unknown\ncurl: try 'curl --help' or 'curl --manual' for more information\n`); return 2; }
    url=x; }
  if(!url){ c.err("curl: try 'curl --help' or 'curl --manual' for more information\n"); return 2; }
  if(!/^[a-z]+:\/\//.test(url)) url='http://'+url;
  const r=httpGet(c.sim,url);
  if(r.err){ if(!s) c.err(`curl: (${r.err}) ${r.msg}\n`); return r.err; }
  if(f&&r.code>=400){ if(!s) c.err(`curl: (22) The requested URL returned error: ${r.code}\n`); return 22; }
  const body=I?`HTTP/1.1 ${r.code} ${r.status}\r\nDate: ${httpDate(c.fs.now())}\r\nServer: Apache/2.4.62\r\nContent-Length: ${byteLen(r.body)}\r\nContent-Type: ${r.type}\r\n\r\n`.replace(/\r/g,''):r.body;
  if(O) out=r.name||basename(url.replace(/\/$/,''))||'index.html';
  if(out!=null){ try{ c.sim.openWrite(out,c.sh,false).write(body); }catch(e){ if(!(e instanceof FsErr)) throw e; c.err(`Warning: Failed to open the file ${out}: ${e.message}\ncurl: (23) Failure writing output to destination\n`); return 23; }
    if(!s){ const n=byteLen(body); c.err(`  % Total    % Received % Xferd  Average Speed   Time    Time     Time  Current\n                                 Dload  Upload   Total   Spent    Left  Speed\n100${String(n).padStart(6)}  100${String(n).padStart(6)}    0     0  ${String(n*1000).padStart(5)}      0 --:--:-- --:--:-- --:--:-- ${String(n*1000).padStart(5)}\n`); }
    return 0; }
  c.out(body); return 0;
});
def('wget','/usr/bin',c=>{
  const a=c.argv.slice(1); let url=null, out=null, q=false;
  for(let i=0;i<a.length;i++){ const x=a[i]; if(x==='-O'){ out=a[++i]; continue; } if(x==='-q'){ q=true; continue; } if(x.startsWith('-')) continue; url=x; }
  if(!url){ c.err("wget: missing URL\nUsage: wget [OPTION]... [URL]...\n\nTry `wget --help' for more options.\n"); return 1; }
  if(!/^[a-z]+:\/\//.test(url)) url='http://'+url;
  const st=fmtStamp(c.fs.now())+':'+pad2(jst(c.fs.now()).getUTCSeconds()), host=/\/\/([^/:]+)/.exec(url)[1];
  const say=s=>{ if(!q) c.err(s); };
  say(`--${st}--  ${url}\n`);
  const r=httpGet(c.sim,url);
  if(r.err===6){ say(`Resolving ${host} (${host})... failed: Name or service not known.\nwget: unable to resolve host address ‘${host}’\n`); return 4; }
  const ip=lookupHost(c.sim,host);
  say(`Resolving ${host} (${host})... ${ip}\nConnecting to ${host} (${host})|${ip}|:80... `);
  if(r.err){ say(r.err===7?'failed: Connection refused.\n':'failed: Connection timed out.\n'); return 4; }
  say(`connected.\nHTTP request sent, awaiting response... ${r.code} ${r.status}\n`);
  if(r.code>=400){ say(`${st.slice(0,16)} ERROR ${r.code}: ${r.status}.\n\n`); return 8; }
  const name=out||r.name||'index.html', n=byteLen(r.body);
  try{ c.sim.openWrite(name,c.sh,false).write(r.body); }catch(e){ if(!(e instanceof FsErr)) throw e; c.err(`${name}: ${e.message}\n`); return 3; }
  say(`Length: ${n} [${r.type.split(';')[0]}]\nSaving to: ‘${name}’\n\n${name.padEnd(19).slice(0,19)} 100%[===================>]${String(n).padStart(8)}  --.-KB/s    in 0s      \n\n${st} (1.81 MB/s) - ‘${name}’ saved [${n}/${n}]\n\n`);
  return 0;
});
/* ハッシュ値。改ざんの確認用に、SHA-256 と MD5 を実際に計算する */
function sha256hex(bytes){
  const K=[0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2];
  const H=[0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19];
  const l=bytes.length, n=((l+9+63)>>6)<<6, m=new Uint8Array(n); m.set(bytes); m[l]=0x80;
  const bits=l*8; for(let i=0;i<8;i++) m[n-1-i]=Math.floor(bits/2**(8*i))&0xff;
  const w=new Uint32Array(64), r=(x,k)=>(x>>>k)|(x<<(32-k));
  for(let o=0;o<n;o+=64){
    for(let i=0;i<16;i++) w[i]=(m[o+4*i]<<24)|(m[o+4*i+1]<<16)|(m[o+4*i+2]<<8)|m[o+4*i+3];
    for(let i=16;i<64;i++){ const s0=r(w[i-15],7)^r(w[i-15],18)^(w[i-15]>>>3), s1=r(w[i-2],17)^r(w[i-2],19)^(w[i-2]>>>10); w[i]=(w[i-16]+s0+w[i-7]+s1)>>>0; }
    let [A,Bv,C,D,E,F,G,Hh]=H;
    for(let i=0;i<64;i++){ const S1=r(E,6)^r(E,11)^r(E,25), ch=(E&F)^(~E&G), t1=(Hh+S1+ch+K[i]+w[i])>>>0, S0=r(A,2)^r(A,13)^r(A,22), mj=(A&Bv)^(A&C)^(Bv&C), t2=(S0+mj)>>>0;
      Hh=G; G=F; F=E; E=(D+t1)>>>0; D=C; C=Bv; Bv=A; A=(t1+t2)>>>0; }
    H[0]=(H[0]+A)>>>0; H[1]=(H[1]+Bv)>>>0; H[2]=(H[2]+C)>>>0; H[3]=(H[3]+D)>>>0; H[4]=(H[4]+E)>>>0; H[5]=(H[5]+F)>>>0; H[6]=(H[6]+G)>>>0; H[7]=(H[7]+Hh)>>>0; }
  return H.map(x=>x.toString(16).padStart(8,'0')).join('');
}
function md5hex(bytes){
  const S=[7,12,17,22,7,12,17,22,7,12,17,22,7,12,17,22,5,9,14,20,5,9,14,20,5,9,14,20,5,9,14,20,4,11,16,23,4,11,16,23,4,11,16,23,4,11,16,23,6,10,15,21,6,10,15,21,6,10,15,21,6,10,15,21];
  const K=[...Array(64)].map((_,i)=>Math.floor(Math.abs(Math.sin(i+1))*2**32)>>>0);
  const l=bytes.length, n=((l+9+63)>>6)<<6, m=new Uint8Array(n); m.set(bytes); m[l]=0x80;
  const bits=l*8; for(let i=0;i<8;i++) m[n-8+i]=Math.floor(bits/2**(8*i))&0xff;
  let a0=0x67452301,b0=0xefcdab89,c0=0x98badcfe,d0=0x10325476;
  for(let o=0;o<n;o+=64){ const M=[...Array(16)].map((_,i)=>m[o+4*i]|(m[o+4*i+1]<<8)|(m[o+4*i+2]<<16)|(m[o+4*i+3]<<24));
    let A=a0,B=b0,C=c0,D=d0;
    for(let i=0;i<64;i++){ let F,g; if(i<16){ F=(B&C)|(~B&D); g=i; } else if(i<32){ F=(D&B)|(~D&C); g=(5*i+1)%16; } else if(i<48){ F=B^C^D; g=(3*i+5)%16; } else { F=C^(B|~D); g=(7*i)%16; }
      F=(F+A+K[i]+M[g])>>>0; A=D; D=C; C=B; B=(B+((F<<S[i])|(F>>>(32-S[i]))))>>>0; }
    a0=(a0+A)>>>0; b0=(b0+B)>>>0; c0=(c0+C)>>>0; d0=(d0+D)>>>0; }
  return [a0,b0,c0,d0].map(x=>[0,8,16,24].map(s=>((x>>>s)&0xff).toString(16).padStart(2,'0')).join('')).join('');
}
const fileBytes=n=>n.fake!=null?new TextEncoder().encode('fake:'+n.fake):new TextEncoder().encode(textOf(n));
def('sha256sum md5sum','/usr/bin',c=>{
  const a=c.argv.slice(1), check=a.includes('-c')||a.includes('--check'), files=a.filter(x=>!x.startsWith('-')||x==='-');
  const fn=c.name==='md5sum'?md5hex:sha256hex, len=c.name==='md5sum'?32:64; let st=0;
  const sum=p=>{ if(p==='-') return fn(new TextEncoder().encode(c.stdin())); const r=c.res(p); if(!r.node) throw new FsErr('ENOENT'); if(r.node.type==='d') throw new FsErr('EISDIR'); if(!c.can(r.node,4)) throw new FsErr('EACCES'); return fn(fileBytes(r.node)); };
  if(check){ let bad=0, miss=0;
    for(const f of files.length?files:['-']){ let t; try{ t=c.read(f); }catch(e){ if(!(e instanceof FsErr)) throw e; c.err(`${c.name}: ${f}: ${e.message}\n`); st=1; continue; }
      for(const l of linesOf(t).ls){ const m=new RegExp(`^([0-9a-f]{${len}}) [ *](.+)$`).exec(l); if(!m) continue;
        try{ const ok=sum(m[2])===m[1]; c.out(`${m[2]}: ${ok?'OK':'FAILED'}\n`); if(!ok) bad++; }
        catch(e){ if(!(e instanceof FsErr)) throw e; c.err(`${c.name}: ${m[2]}: ${e.message}\n`); c.out(`${m[2]}: FAILED open or read\n`); miss++; } } }
    if(miss) c.err(`${c.name}: WARNING: ${miss} listed file${miss>1?'s':''} could not be read\n`);
    if(bad) c.err(`${c.name}: WARNING: ${bad} computed checksum${bad>1?'s':''} did NOT match\n`);
    return bad||miss||st?1:0; }
  for(const f of files.length?files:['-']){ try{ c.out(`${sum(f)}  ${f}\n`); }catch(e){ if(!(e instanceof FsErr)) throw e; c.err(`${c.name}: ${f}: ${e.message}\n`); st=1; } }
  return st;
});

/* ---- SSH：接続先はこのサーバー自身（localhost、server1、127.0.0.1）だけ。鍵とパスワードの違い、known_hosts を体験できる ---- */
const SSH_SELF=['localhost','server1','127.0.0.1','192.168.10.20','server1.example.lan'];
const randB64=(n,seed)=>{ const A='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'; let s='', x=seed>>>0||1; for(let i=0;i<n;i++){ x=(Math.imul(x,1103515245)+12345)>>>0; s+=A[(x>>>16)%64]; } return s; };
const KEYTYPES={ed25519:{pub:'ssh-ed25519',head:'AAAAC3NzaC1lZDI1NTE5AAAAI',len:43,bits:256,label:'ED25519'},rsa:{pub:'ssh-rsa',head:'AAAAB3NzaC1yc2EAAAADAQABAAABgQ',len:520,bits:3072,label:'RSA'},ecdsa:{pub:'ecdsa-sha2-nistp256',head:'AAAAE2VjZHNhLXNoYTItbmlzdHAyNTYAAAAIbmlzdHAyNTYAAABBB',len:87,bits:256,label:'ECDSA'}};
const HOSTKEY='AAAAC3NzaC1lZDI1NTE5AAAAIHp0cmFjdGljZWhvc3RrZXlzZXJ2ZXIxZXhhbXBsZQ';
const HOSTFP='SHA256:qZ1y5vW0nP3kR8sT2uX7aB4cD9eF6gH1iJ0kL3mN5oQ';
function keyFp(pub){ return 'SHA256:'+btoa(String.fromCharCode(...sha256hex(new TextEncoder().encode(pub)).match(/../g).map(h=>parseInt(h,16)))).replace(/=+$/,''); }
/* ssh-keygen の randomart（OpenSSH の「酔っぱらいの司教」方式）。指紋の各バイトを下位 2 ビットずつ読み、17×9 の盤面を斜めに 1 マスずつ動く。
   通った回数が多いマスほど濃い記号になり、出発点は S、終点は E */
function randomArt(fp,label,bits){
  const b64=fp.replace(/^SHA256:/,''), raw=atob(b64+'='.repeat((4-b64.length%4)%4)), W=17, H=9, field=Array.from({length:H},()=>Array(W).fill(0));
  let x=8, y=4;
  for(const ch of raw){ let v=ch.charCodeAt(0); for(let k=0;k<4;k++){ x+=(v&1)?1:-1; y+=(v&2)?1:-1; x=Math.max(0,Math.min(W-1,x)); y=Math.max(0,Math.min(H-1,y)); field[y][x]++; v>>=2; } }
  const sym=' .o+=*BOX@%&#/^', rows=field.map((r,yy)=>'|'+r.map((n,xx)=>xx===8&&yy===4?'S':xx===x&&yy===y?'E':sym[Math.min(n,sym.length-1)]).join('')+'|');
  const t=`[${label} ${bits}]`, l=Math.floor((W-t.length)/2);
  return ['+'+'-'.repeat(l)+t+'-'.repeat(W-l-t.length)+'+',...rows,'+----[SHA256]-----+'].join('\n'); }
/* ssh・scp・ssh-copy-id の接続先の解釈 */
function sshTarget(sim,spec,sh){ let user=sh.user, host=spec; const at=spec.lastIndexOf('@'); if(at>=0){ user=spec.slice(0,at); host=spec.slice(at+1); } return {user,host}; }
function knownHost(sim,sh,host){ const n=sim.fs.get(joinP(sh.get('HOME'),'.ssh/known_hosts')); return !!n&&linesOf(n.data).ls.some(l=>l.split(' ')[0].split(',').includes(host)); }
function addKnownHost(sim,sh,host){ const home=sh.get('HOME'), cr=sh.cred; let d=sim.fs.get(joinP(home,'.ssh'));
  if(!d){ const r=sim.fs.resolve(joinP(home,'.ssh'),'/',ROOT,false); d=new Node('d',0o700,cr.uid,cr.gid,sim.fs.now()); sim.fs.add(r.dir,r.name,d); }
  let f=d.kids.get('known_hosts'); if(!f){ f=new Node('f',0o644,cr.uid,cr.gid,sim.fs.now()); sim.fs.add(d,'known_hosts',f); }
  f.data+=`${host} ssh-ed25519 ${HOSTKEY}\n`; }
/* 使える秘密鍵（-i か ~/.ssh/id_*）のうち、相手の authorized_keys に公開鍵が登録されているもの */
function usableKey(sim,sh,target,ident){
  const home=sh.get('HOME'), cands=ident?[ident]:['id_rsa','id_ecdsa','id_ed25519'].map(k=>joinP(home,'.ssh/'+k));
  const u=sim.user(target); if(!u) return null;
  const ak=sim.fs.get(joinP(u.home,'.ssh/authorized_keys')); if(!ak) return null;
  for(const p of cands){ let r; try{ r=sim.fs.resolve(p,sh.cwd,sh.cred,true); }catch(e){ continue; } const pub=r.node&&sim.fs.get(r.abs+'.pub');
    if(r.node&&pub&&sim.fs.can(r.node,sh.cred,4)){ const pk=pub.data.trim().split(/\s+/).slice(0,2).join(' '); if(linesOf(ak.data).ls.some(l=>l.trim().split(/\s+/).slice(0,2).join(' ')===pk)) return {path:r.abs,pub:pub.data.trim()}; } }
  return null; }
/* 接続の前に聞くこと（ホスト鍵の確認、パスフレーズ、パスワード）を、plan() に渡す手順として作る */
function sshSteps(sim,c,{spec,ident,port,kind}){
  const sh=sim.cur(), {user,host}=sshTarget(sim,spec,sh), steps=[], pre=(c.pre=c.pre||{}); pre.ssh={user,host,ok:false};
  if(!SSH_SELF.includes(host)||(port&&port!==22)||!sim.svcs.sshd.active||!sim.user(user)&&!SSH_SELF.includes(host)) return steps;
  /* 初めての接続先は、ホスト鍵の指紋を見せて確認する。yes か指紋そのもの以外は、no 以外なら聞き直す */
  if(!knownHost(sim,sh,host)){ const st={c,text:`The authenticity of host '${host} (${host==='localhost'?'::1':lookupHost(sim,host)})' can't be established.\nED25519 key fingerprint is ${HOSTFP}.\nThis key is not known by any other names\nAre you sure you want to continue connecting (yes/no/[fingerprint])? `,mask:false,
    run:ans=>{ const a=ans.trim();
      if(a==='yes'||a===HOSTFP){ addKnownHost(sim,sh,host); sim.emit(`Warning: Permanently added '${host}' (ED25519) to the list of known hosts.\n`,'err'); return; }
      if(a==='no'){ pre.ssh.hostkey=false; sim.emit('Host key verification failed.\n','err'); return 'abort'; }
      st.text="Please type 'yes', 'no' or the fingerprint: "; return 'again'; }};
    steps.push(st); }
  if(!sim.user(user)) { steps.push({c,text:`${user}@${host}'s password: `,mask:true,run:()=>{ pre.ssh.tries=(pre.ssh.tries||0)+1; if(pre.ssh.tries<3){ sim.emit('Permission denied, please try again.\n','err'); return 'again'; } return 'abort'; }}); return steps; }
  const key=kind==='copy'?null:usableKey(sim,sh,user,ident);
  if(key){ pre.ssh.key=key; const pass=sim.keyPass[key.path];
    if(pass&&!(sim.agent&&sim.agent.keys.includes(key.path)&&sh.get('SSH_AUTH_SOCK')===sim.agent.sock))
      steps.push({c,text:`Enter passphrase for key '${key.path}': `,mask:true,run:ans=>{ if(ans===pass){ pre.ssh.ok=true; return; } pre.ssh.kt=(pre.ssh.kt||0)+1; if(pre.ssh.kt<3) return 'again'; pre.ssh.key=null; }});
    else pre.ssh.ok=true;
    if(pre.ssh.ok||pass) return steps; }
  let tries=0;
  steps.push({c,text:`${user}@${host}'s password: `,mask:true,run:ans=>{ if(pre.ssh.ok) return; if(sim.pwOk(user,ans)){ pre.ssh.ok=true; pre.ssh.by='password'; return; }
    sim.syslog('sshd',`Failed password for ${user} from ::1 port 52310 ssh2`,{facility:'authpriv',unit:'sshd'});
    if(++tries<3){ sim.emit('Permission denied, please try again.\n','err'); return 'again'; } pre.ssh.ok=false; }});
  return steps;
}
/* 接続できるか。できなければエラーを出して終了ステータスを返す */
function sshConnect(c,spec,port){
  const sim=c.sim, {user,host}=sshTarget(sim,spec,c.sh), pre=c.cnode&&c.cnode.pre&&c.cnode.pre.ssh;
  const ip=lookupHost(sim,host);
  if(!ip){ c.err(`ssh: Could not resolve hostname ${host}: Name or service not known\n`); return 255; }
  if(!SSH_SELF.includes(host)&&!isSelf(sim,ip)){ c.err(REACH.has(ip)?`ssh: connect to host ${host} port ${port||22}: Connection refused\n`:`ssh: connect to host ${host} port ${port||22}: No route to host\n`);
    if(REACH.has(ip)) sim.note('% このドリルで SSH 接続できるのは、このサーバー自身（localhost）だけです'); return 255; }
  if((port&&port!==22)||!sim.svcs.sshd.active){ c.err(`ssh: connect to host ${host} port ${port||22}: Connection refused\n`); return 255; }
  if(!pre||pre.hostkey===false) { if(pre&&pre.hostkey===false) return 255; c.err('Host key verification failed.\n'); return 255; }
  if(!pre.ok){ c.err(`${user}@${host}: Permission denied (publickey,gssapi-keyex,gssapi-with-mic,password).\n`); return 255; }
  const nl=sim.fs.get('/etc/nologin');
  if(nl&&user!=='root'){ c.err(textOf(nl)+`Connection closed by ${ip==='127.0.0.1'||host==='localhost'?'::1':ip} port 22\n`); return 255; }
  sim.syslog('sshd',pre.key?`Accepted publickey for ${user} from ::1 port 52${(sim.pidSeq%900)+100} ssh2: ${KEYTYPES[(/^ssh-(\w+)|^ecdsa/.exec(pre.key.pub)||[])[1]||'ecdsa']?.label||'ED25519'} ${keyFp(pre.key.pub)}`:`Accepted password for ${user} from ::1 port 52${(sim.pidSeq%900)+100} ssh2`,{facility:'authpriv',unit:'sshd'});
  return 0;
}
def('ssh','/usr/bin',c=>{
  const a=c.argv.slice(1); let port=null, ident=null, spec=null; const rest=[];
  for(let i=0;i<a.length;i++){ const x=a[i]; if(spec==null){ if(x==='-o'){ i++; continue; } if(x==='-p'){ port=parseInt(a[++i],10); continue; } if(x==='-i'){ ident=a[++i]; continue; } if(x==='-l'){ spec=a[++i]+'@'; continue; }
      if(/^-[LRD]$/.test(x)){ throw new Unsup('SSH のポート転送（-L、-R、-D）の実行'); } if(x.startsWith('-')) continue; spec=x; continue; } rest.push(x); }
  if(spec==null){ c.err('usage: ssh [-46AaCfGgKkMNnqsTtVvXxYy] [-B bind_interface]\n           [-b bind_address] [-c cipher_spec] [-D [bind_address:]port]\n           [-E log_file] [-e escape_char] [-F configfile] [-I pkcs11]\n           [-i identity_file] [-J [user@]host[:port]] [-L address]\n           [-l login_name] [-m mac_spec] [-O ctl_cmd] [-o option] [-p port]\n           [-Q query_option] [-R address] [-S ctl_path] [-W host:port]\n           [-w local_tun[:remote_tun]] destination [command [argument ...]]\n'); return 255; }
  const st=sshConnect(c,spec,port); if(st) return st;
  const sim=c.sim, {user,host}=sshTarget(sim,spec,c.sh);
  if(rest.length){ const sh2=sim.makeShell(user,{login:false}); sim.startupFiles(sh2,null); return sim.runIn(rest.join(' '),sh2,c.io); }
  const nsh=sim.makeShell(user,{login:true}); nsh.via='ssh'; nsh.remote=host;
  { const d=jst(sim.loginAt); c.out(`Last login: ${WDAY[d.getUTCDay()]} ${MON[d.getUTCMonth()]} ${String(d.getUTCDate()).padStart(2)} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())} ${d.getUTCFullYear()} from 192.168.10.1\n`); }
  sim.pushShell(nsh,c.io); return 0;
});
def('ssh-keygen','/usr/bin',c=>{
  const a=c.argv.slice(1), sim=c.sim; let type='rsa', file=null, pass=null, comment=null, list=false;
  for(let i=0;i<a.length;i++){ const x=a[i]; if(x==='-t') type=a[++i]; else if(x==='-f') file=a[++i]; else if(x==='-N') pass=a[++i]; else if(x==='-C') comment=a[++i]; else if(x==='-l') list=true; else if(x==='-b') i++; else if(x==='-q'){} else { c.err(`ssh-keygen: illegal option -- ${x.replace(/^-/,'')}\n`); return 1; } }
  const home=c.sh.get('HOME');
  if(list){ if(!file){ c.err('ssh-keygen: -l requires -f\n'); return 1; } let t; try{ t=c.read(file.endsWith('.pub')?file:file+'.pub'); }catch(e){ c.err(`${file} is not a public key file.\n`); return 255; }
    const f=t.trim().split(/\s+/); const kt=Object.values(KEYTYPES).find(k=>k.pub===f[0])||KEYTYPES.ed25519; c.out(`${kt.bits} ${keyFp(f.slice(0,2).join(' '))} ${f.slice(2).join(' ')||'no comment'} (${kt.label})\n`); return 0; }
  const kt=KEYTYPES[type]; if(!kt){ c.err(`unknown key type ${type}\n`); return 1; }
  const pre=(c.cnode&&c.cnode.pre&&c.cnode.pre.kg)||{};
  file=file||pre.file||joinP(home,'.ssh/id_'+type); if(pass==null) pass=pre.pass;
  if(pre.abort) return 1;
  if(pass==null){ c.err('Generating public/private '+type+' key pair.\n'); c.sim.note('% パスフレーズを聞く画面が出せない形で実行されました。-N \'\' のように指定してください'); return 1; }
  if(pre.mismatch){ return 1; }
  if(!pre.header) c.out(`Generating public/private ${type} key pair.\n`);
  const abs=file.startsWith('/')?file:joinP(c.sh.cwd,file); const dir=dirname(abs);
  let dr=c.look(dir); if(dr.err){ if(dir===joinP(home,'.ssh')){ const r=c.res(dir,false); const d=c.create(r,'d',0o700); if(!pre.dirShown) c.err(`Created directory '${dir}'.\n`); } else { c.err(`Saving key "${abs}" failed: No such file or directory\n`); return 1; } }
  const who=comment??`${c.sh.user}@${sim.hostname}`, body=randB64(kt.len,c.fs.now()+abs.length), pub=`${kt.pub} ${kt.head}${body.slice(kt.head.length%5)} ${who}`.replace(/\s+$/,'');
  const priv=`-----BEGIN OPENSSH PRIVATE KEY-----\n${randB64(70,c.fs.now()+1)}\n${randB64(70,c.fs.now()+2)}\n${randB64(70,c.fs.now()+3)}\n${randB64(40,c.fs.now()+4)}\n-----END OPENSSH PRIVATE KEY-----\n`;
  const write=(p,data,mode)=>{ const r=c.res(p,false); if(r.node){ r.node.data=data; r.node.bin=null; r.node.mode=mode; } else { const n=c.create(r,'f',mode); n.data=data; } };
  try{ write(abs,priv,0o600); write(abs+'.pub',pub+'\n',0o644); }catch(e){ if(!(e instanceof FsErr)) throw e; c.err(`Saving key "${abs}" failed: ${e.message}\n`); return 1; }
  sim.keyPass[abs]=pass;
  const fp=keyFp(pub.split(' ').slice(0,2).join(' '));
  c.out(`Your identification has been saved in ${abs}\nYour public key has been saved in ${abs}.pub\nThe key fingerprint is:\n${fp} ${who}\nThe key's randomart image is:\n${randomArt(fp,kt.label,kt.bits)}\n`);
  return 0;
});
def('ssh-copy-id','/usr/bin',c=>{
  const a=c.argv.slice(1), sim=c.sim; let ident=null, spec=null, port=null;
  for(let i=0;i<a.length;i++){ const x=a[i]; if(x==='-i') ident=a[++i]; else if(x==='-p') port=parseInt(a[++i],10); else if(x==='-f'){} else if(!x.startsWith('-')) spec=x; }
  if(!spec){ c.err('Usage: /usr/bin/ssh-copy-id [-h|-?|-f|-n|-s|-x] [-i [identity_file]] [-p port] [-F alternative ssh_config file] [-t target_path] [[-o <ssh -o options>] ...] [user@]hostname\n'); return 1; }
  const pre=c.cnode&&c.cnode.pre&&c.cnode.pre.ssh; const src=pre&&pre.src;
  if(!src){ c.err('/usr/bin/ssh-copy-id: ERROR: No identities found\n'); return 1; }
  /* 同じ公開鍵がすでに登録されていれば、何も足さずに終わる */
  if(pre.skip){ if(!pre.infoShown) c.err(`/usr/bin/ssh-copy-id: INFO: Source of key(s) to be installed: "${src}"\n/usr/bin/ssh-copy-id: INFO: attempting to log in with the new key(s), to filter out any that are already installed\n`);
    c.err('\n/usr/bin/ssh-copy-id: WARNING: All keys were skipped because they already exist on the remote system.\n\t\t(if you think this is a mistake, you may want to use -f option)\n\n'); return 0; }
  const st=sshConnect(c,spec,port); if(st) return st;
  const {user,host}=sshTarget(sim,spec,c.sh), u=sim.user(user);
  const pub=textOf(sim.fs.get(src)).trim();
  const sshDir=joinP(u.home,'.ssh'); let d=sim.fs.get(sshDir);
  if(!d){ const r=sim.fs.resolve(sshDir,'/',ROOT,false); d=new Node('d',0o700,u.uid,u.gid,c.fs.now()); sim.fs.add(r.dir,r.name,d); }
  let ak=d.kids.get('authorized_keys'); if(!ak){ ak=new Node('f',0o600,u.uid,u.gid,c.fs.now()); sim.fs.add(d,'authorized_keys',ak); }
  ak.data+=pub+'\n';
  c.out(`\nNumber of key(s) added: 1\n\nNow try logging into the machine, with:   "ssh '${spec}'"\nand check to make sure that only the key(s) you wanted were added.\n\n`);
  return 0;
});
def('scp','/usr/bin',c=>{
  const a=c.argv.slice(1), sim=c.sim; let rec=false, port=null; const args=[];
  for(let i=0;i<a.length;i++){ const x=a[i]; if(x==='-r') rec=true; else if(x==='-P') port=parseInt(a[++i],10); else if(x==='-p'||x==='-q'){} else if(x.startsWith('-')){ c.err(`scp: unknown option -- ${x.slice(1)}\n`); return 1; } else args.push(x); }
  if(args.length<2){ c.err('usage: scp [-346ABCOpqRrsTv] [-c cipher] [-D sftp_server_path] [-F ssh_config]\n           [-i identity_file] [-J destination] [-l limit] [-o ssh_option]\n           [-P port] [-S program] source ... target\n'); return 1; }
  const rem=x=>{ const m=/^([^/:]*@)?([^/:]+):(.*)$/.exec(x); return m?{spec:(m[1]||'')+m[2],path:m[3]}:null; };
  const dst=args[args.length-1], srcs=args.slice(0,-1), rd=rem(dst), rs=srcs.map(rem), remote=rd||rs.find(Boolean);
  if(!remote){ return sim.runArgv(['cp',...(rec?['-r']:[]),...args],c.sh,c.io,[],null,true); }
  const st=sshConnect(c,remote.spec,port); if(st){ c.err('scp: Connection closed\n'); return st; }
  const {user}=sshTarget(sim,remote.spec,c.sh), rsh=sim.makeShell(user,{login:true});
  const abs=(sh,p)=>p===''?sh.get('HOME'):p.startsWith('/')?p:joinP(sh.get('HOME'),p);
  const io={stdin:'',stdout:nullSink,stderr:c.io.stderr};
  /* 読む側（コピー元のユーザー）の権限で読み、書く側（コピー先のユーザー）の権限で作る */
  for(let k=0;k<srcs.length;k++){
    const fromSh=rs[k]?rsh:c.sh, toSh=rd?rsh:c.sh, from=rs[k]?abs(rsh,rs[k].path):srcs[k], to=rd?abs(rsh,rd.path):dst;
    let r; try{ r=sim.fs.resolve(from,fromSh.cwd,fromSh.cred,true); }catch(e){ r={}; }
    if(!r.node){ c.err(`scp: ${from}: No such file or directory\n`); return 1; }
    if(r.node.type==='d'&&!rec){ c.err(`scp: ${from}: not a regular file\n`); return 1; }
    let dest=to; try{ const t=sim.fs.resolve(to,toSh.cwd,toSh.cred,true); if(t.node&&t.node.type==='d') dest=joinP(t.abs,basename(from)); }catch(e){}
    const put=(src,p)=>{
      if(!sim.fs.can(src,fromSh.cred,4)) throw Object.assign(new FsErr('EACCES'),{at:from});
      const rr=sim.fs.resolve(p,toSh.cwd,toSh.cred,false);
      if(src.type==='d'){ const d=rr.node||sim.create(rr,'d',toSh); for(const [kk,v] of src.kids) put(v,joinP(p,kk)); return; }
      if(rr.node){ if(!sim.fs.can(rr.node,toSh.cred,2)) throw new FsErr('EACCES'); rr.node.data=src.data; rr.node.bin=src.bin?structuredClone(src.bin):null; }
      else { const n=sim.create(rr,'f',toSh); n.data=src.data; n.bin=src.bin?structuredClone(src.bin):null; } };
    try{ put(r.node,dest); }catch(e){ if(!(e instanceof FsErr)) throw e; c.err(`scp: ${e.at||dest}: ${e.message}\n`); return 1; }
    const n=r.node.type==='f'?byteLen(textOf(r.node)):0;
    c.out(`${basename(from).padEnd(46)}100%${String(n).padStart(5)}    ${(n/1024*40).toFixed(1)}KB/s   00:00    \n`);
  }
  return 0;
});
def('ssh-agent','/usr/bin',c=>{ const sim=c.sim; const pid=++sim.pidSeq, sock=`/tmp/ssh-XXXX${randB64(6,pid).replace(/[+/]/g,'a')}/agent.${pid-1}`;
  sim.agent={sock,pid,keys:[]};
  c.out(`SSH_AUTH_SOCK=${sock}; export SSH_AUTH_SOCK;\nSSH_AGENT_PID=${pid}; export SSH_AGENT_PID;\necho Agent pid ${pid};\n`); });
def('ssh-add','/usr/bin',c=>{
  const sim=c.sim, a=c.argv.slice(1), sock=c.sh.get('SSH_AUTH_SOCK');
  if(!sim.agent||sock!==sim.agent.sock){ c.err('Could not open a connection to your authentication agent.\n'); return 2; }
  if(a.includes('-l')){ if(!sim.agent.keys.length){ c.out('The agent has no identities.\n'); return 1; }
    for(const p of sim.agent.keys){ const pub=textOf(sim.fs.get(p+'.pub')).trim().split(/\s+/); const kt=Object.values(KEYTYPES).find(k=>k.pub===pub[0])||KEYTYPES.ed25519; c.out(`${kt.bits} ${keyFp(pub.slice(0,2).join(' '))} ${pub.slice(2).join(' ')} (${kt.label})\n`); } return 0; }
  const pre=c.cnode&&c.cnode.pre&&c.cnode.pre.add; const files=pre?pre.files:[];
  if(!files.length){ return 1; }
  let st=0; for(const f of files){ if(f.ok===false){ st=1; continue; } if(!sim.agent.keys.includes(f.path)) sim.agent.keys.push(f.path);
    c.err(`Identity added: ${f.path} (${textOf(sim.fs.get(f.path+'.pub')).trim().split(/\s+/).slice(2).join(' ')})\n`); }
  return st;
});
B('eval',c=>c.sim.runIn(c.argv.slice(1).join(' '),c.sh,c.io,true));

/* ---- ログ：journalctl と logger ---- */
const PRIO=['emerg','alert','crit','err','warning','notice','info','debug'];
const prioNum=s=>{ if(/^\d$/.test(s)) return +s; const k=PRIO.indexOf(s==='error'?'err':s==='warn'?'warning':s); return k; };
function jline(sim,e){ const d=jst(e.t); return `${MON[d.getUTCMonth()]} ${pad2(d.getUTCDate())} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())} ${sim.hostname} ${e.ident}${e.ident==='kernel'||e.noPid?'':`[${e.pid}]`}: ${e.msg}`; }
function parseSince(sim,s){ const now=jst(sim.fs.now()), day=Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),now.getUTCDate())-JST;
  if(s==='today') return day; if(s==='yesterday') return day-DAY; if(s==='now') return sim.fs.now();
  let m=/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(s); if(m) return day+((+m[1])*3600+(+m[2])*60+(+(m[3]||0)))*1000;
  m=/^(\d{4})-(\d{2})-(\d{2})(?: (\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(s); if(m) return Date.UTC(+m[1],+m[2]-1,+m[3],+(m[4]||0),+(m[5]||0),+(m[6]||0))-JST;
  m=/^(\d+) ?(min|minutes?|h|hours?|days?) ago$/.exec(s); if(m) return sim.fs.now()-(+m[1])*({min:60000,minute:60000,minutes:60000,h:3600000,hour:3600000,hours:3600000,day:DAY,days:DAY}[m[2]]);
  return null; }
def('journalctl','/usr/bin',c=>{
  const a=c.argv.slice(1), sim=c.sim; let unit=null, prio=null, n=null, rev=false, kern=false, follow=false, since=null, until=null, tag=null, grep=null, quiet=false;
  for(let i=0;i<a.length;i++){ let x=a[i]; const val=()=>{ const eq=x.indexOf('='); return eq>0?x.slice(eq+1):a[++i]; };
    if(x==='-u'||x.startsWith('--unit')){ unit=val(); continue; } if(/^-u./.test(x)){ unit=x.slice(2); continue; }
    if(x==='-p'||x.startsWith('--priority')){ prio=val(); continue; }
    if(x==='-n'||x.startsWith('--lines')){ const v=x.includes('=')?x.split('=')[1]:(/^\d+$/.test(a[i+1]||'')?a[++i]:'10'); n=+v; continue; } if(/^-n\d+$/.test(x)){ n=+x.slice(2); continue; }
    if(x==='-t'||x.startsWith('--identifier')){ tag=val(); continue; } if(x==='-g'||x.startsWith('--grep')){ grep=val(); continue; }
    if(x.startsWith('--since')||x==='-S'){ since=val(); continue; } if(x.startsWith('--until')||x==='-U'){ until=val(); continue; }
    if(x==='--disk-usage'){ c.out('Archived and active journals take up 8.0M in the file system.\n'); return 0; }
    if(x==='--list-boots'){ const d=jst(sim.base-3*3600000); c.out(`IDX BOOT ID                          FIRST ENTRY                 LAST ENTRY                 \n  0 7c1e0b2f4a5d4c6e9f8a1b2c3d4e5f60 ${WDAY[d.getUTCDay()]} ${fmtStamp(sim.base-3*3600000)}:00 JST ${WDAY[jst(c.fs.now()).getUTCDay()]} ${fmtStamp(c.fs.now())}:00 JST\n`); return 0; }
    if(/^-[a-zA-Z]+$/.test(x)){ for(const f of x.slice(1)){ if(f==='r') rev=true; else if(f==='k') kern=true; else if(f==='f') follow=true; else if(f==='q') quiet=true; else if('bexal'.includes(f)){} else { c.err(`journalctl: invalid option -- '${f}'\n`); return 1; } } continue; }
    if(x==='--no-pager'||x==='--reverse'&&(rev=true)||x==='--follow'&&(follow=true)||x==='--dmesg'&&(kern=true)||x==='--boot'||x==='--quiet') continue;
    if(x.startsWith('-')){ c.err(`journalctl: unrecognized option '${x}'\n`); return 1; }
    const m=/^_SYSTEMD_UNIT=(.+)$/.exec(x); if(m){ unit=m[1]; continue; }
    c.err(`Failed to add match '${x}': Invalid argument\n`); return 1; }
  const u=unit&&unit.replace(/\.service$/,''), pn=prio!=null?prioNum(prio):null;
  if(prio!=null&&pn<0){ c.err(`Failed to parse priority value: ${prio}\n`); return 1; }
  const s=since!=null?parseSince(sim,since):null, t=until!=null?parseSince(sim,until):null;
  if(since!=null&&s==null){ c.err(`Failed to parse timestamp: ${since}\n`); return 1; }
  /* wheel、adm、systemd-journal のメンバーと root だけが、ほかのユーザーとシステムのログを読める */
  const all=c.cred.uid===0||c.cred.gids.some(g=>['wheel','adm','systemd-journal'].includes(sim.gname(g)));
  let L=sim.journal.filter(e=>(all||e.uid===c.cred.uid)&&(!u||e.unit===u)&&(pn==null||e.prio<=pn)&&(!kern||e.facility==='kern')&&(!tag||e.ident===tag)&&(s==null||e.t>=s)&&(t==null||e.t<=t)&&(!grep||new RegExp(grep).test(e.msg)));
  L=L.slice().sort((x,y)=>x.t-y.t);
  if(follow&&n==null) n=10;
  if(n!=null) L=L.slice(Math.max(0,L.length-n));
  if(rev) L.reverse();
  if(!all&&!quiet) c.err("Hint: You are currently not seeing messages from other users and the system.\n      Users in groups 'adm', 'systemd-journal', 'wheel' can see all messages.\n      Pass -q to turn off this notice.\n");
  c.out(L.length?L.map(e=>jline(sim,e)).join('\n')+'\n':'-- No entries --\n');
  if(follow) sim.note('% journalctl -f は新しいログを待ち続けます（実機では Ctrl+C で止めます）。このドリルでは今ある分だけを表示しました');
  return 0;
});
def('logger','/usr/bin',c=>{
  const a=c.argv.slice(1), sim=c.sim; let tag=sim.uname(c.cred.uid), fac='user', pr=5; const words=[];
  for(let i=0;i<a.length;i++){ const x=a[i]; if(x==='-t'){ tag=a[++i]; continue; } if(x==='-p'){ const [f,p]=(a[++i]||'').split('.'); if(p==null||prioNum(p)<0){ c.err(`logger: unknown priority name: ${p??f}\n`); return 1; } fac=f; pr=prioNum(p); continue; } if(x==='-i'||x==='-s') continue; words.push(x); }
  const msg=words.length?words.join(' '):c.stdin().replace(/\n$/,'');
  if(!msg) return 0;
  sim.syslog(tag,msg,{facility:fac==='authpriv'?'authpriv':fac==='cron'?'cron':'user',prio:pr,uid:c.cred.uid});
  return 0;
});

/* ---- ジョブの予約：crontab と at ---- */
const CRON_FIELD=/^(\*|\d+(-\d+)?|[a-zA-Z]{3})(\/\d+)?(,(\*|\d+(-\d+)?|[a-zA-Z]{3})(\/\d+)?)*$/;
function allowedBy(sim,user,allowF,denyF){ if(user==='root') return true;
  const al=sim.fs.get(allowF), dn=sim.fs.get(denyF), has=(n)=>linesOf(textOf(n)).ls.map(s=>s.trim()).includes(user);
  if(al) return has(al); if(dn) return !has(dn); return user==='root'; }
def('crontab','/usr/bin',c=>{
  const a=c.argv.slice(1), sim=c.sim; let user=sim.uname(c.cred.uid), op=null, file=null;
  for(let i=0;i<a.length;i++){ const x=a[i]; if(x==='-u'){ if(c.cred.uid!==0){ c.err('must be privileged to use -u\n'); return 1; } user=a[++i]; continue; }
    if(/^-[elri]$/.test(x)){ op=x[1]; continue; } if(x.startsWith('-')&&x!=='-'){ c.err(`crontab: invalid option -- '${x[1]}'\n`); return 1; } file=x; }
  if(!allowedBy(sim,user,'/etc/cron.allow','/etc/cron.deny')){ c.err(`You (${user}) are not allowed to use this program (crontab)\nSee crontab(1) for more information\n`); return 1; }
  const p='/var/spool/cron/'+user, node=sim.fs.get(p);
  if(op==='l'){ if(!node){ c.err(`no crontab for ${user}\n`); return 1; } c.out(node.data); return 0; }
  if(op==='r'||op==='i'){ if(!node){ c.err(`no crontab for ${user}\n`); return 1; } const r=sim.fs.resolve(p,'/',ROOT,false); sim.fs.drop(r.dir,r.name); sim.syslog('crontab',`(${user}) DELETE (${user})`,{facility:'cron'}); return 0; }
  if(op==='e'){ sim.note('% このドリルではエディタを開けません。登録したい内容をファイルに書き、crontab ファイル名 で登録してください（crontab -l で確認）'); return 1; }
  /* ファイル名がない（または -）ときは標準入力から読む。echo '…' | crontab - の形で使う */
  let t;
  if(file==null||file==='-'){ if(!c.io.stdin){ sim.note('% crontab に何も指定しないと、キーボードからの入力を待ちます。ファイル名を指定するか、echo \'…\' | crontab - の形で渡してください'); return 1; } t=c.stdin(); file='-'; }
  else { try{ t=c.read(file); }catch(e){ if(!(e instanceof FsErr)) throw e; c.err(`${file}: ${e.message}\n`); return 1; } }
  const names=['minute','hour','day-of-month','month','day-of-week'];
  for(const [k,l] of linesOf(t).ls.entries()){ const s=l.trim(); if(!s||s.startsWith('#')||/^[A-Za-z_][A-Za-z0-9_]*\s*=/.test(s)) continue;
    const f=s.split(/\s+/); if(f[0].startsWith('@')) continue;
    for(let j=0;j<5;j++) if(f[j]==null||!CRON_FIELD.test(f[j])){ c.err(`"${file}":${k+1}: bad ${names[j]}\nInvalid crontab file, can't install.\n`); return 1; }
    if(f.length<6){ c.err(`"${file}":${k+1}: bad command\nInvalid crontab file, can't install.\n`); return 1; } }
  const r=sim.fs.resolve(p,'/',ROOT,false); let n=r.node; if(!n){ const u=sim.user(user); n=new Node('f',0o600,u.uid,u.gid,c.fs.now()); sim.fs.add(r.dir,r.name,n); }
  n.data=t.endsWith('\n')||!t?t:t+'\n'; n.mtime=c.fs.now();
  sim.syslog('crontab',`(${user}) REPLACE (${user})`,{facility:'cron'}); return 0;
});
function atTime(sim,spec){ const now=sim.fs.now(), d=jst(now), day=Date.UTC(d.getUTCFullYear(),d.getUTCMonth(),d.getUTCDate())-JST;
  const s=spec.trim().toLowerCase(); let m;
  const at=(h,mi,plus=0)=>{ let t=day+(h*3600+mi*60)*1000+plus*DAY; if(!plus&&t<=now) t+=DAY; return t; };
  if(s==='now') return now;
  if((m=/^now \+ ?(\d+) ?(minutes?|hours?|days?|weeks?)$/.exec(s))) return Math.floor(now/60000)*60000+(+m[1])*({minute:60000,minutes:60000,hour:3600000,hours:3600000,day:DAY,days:DAY,week:7*DAY,weeks:7*DAY}[m[2]]);
  if(s==='noon') return at(12,0); if(s==='midnight') return at(0,0); if(s==='teatime') return at(16,0);
  if((m=/^(\d{1,2}):(\d{2})( tomorrow)?$/.exec(s))&&+m[1]<24&&+m[2]<60) return at(+m[1],+m[2],m[3]?1:0);
  if((m=/^(\d{1,2})(am|pm)( tomorrow)?$/.exec(s))) return at((+m[1])%12+(m[2]==='pm'?12:0),0,m[3]?1:0);
  if((m=/^(noon|midnight) tomorrow$/.exec(s))) return at(m[1]==='noon'?12:0,0,1);
  return null; }
const atStamp=t=>{ const d=jst(t); return `${WDAY[d.getUTCDay()]} ${MON[d.getUTCMonth()]} ${String(d.getUTCDate()).padStart(2)} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:00 ${d.getUTCFullYear()}`; };
def('at','/usr/bin',c=>{
  const a=c.argv.slice(1), sim=c.sim, user=sim.uname(c.cred.uid);
  if(a[0]==='-l') return sim.runArgv(['atq'],c.sh,c.io,[],null,true); if(a[0]==='-d'||a[0]==='-r') return sim.runArgv(['atrm',...a.slice(1)],c.sh,c.io,[],null,true);
  if(!allowedBy(sim,user,'/etc/at.allow','/etc/at.deny')){ c.err('You do not have permission to use at.\n'); return 1; }
  let file=null; const w=[]; for(let i=0;i<a.length;i++){ if(a[i]==='-f'){ file=a[++i]; continue; } w.push(a[i]); }
  if(!w.length){ c.err('Garbled time\n'); return 1; }
  const t=atTime(sim,w.join(' ')); if(t==null){ c.err(`syntax error. Last token seen: ${w[w.length-1]}\nGarbled time\n`); return 1; }
  let cmd; if(file!=null){ try{ cmd=c.read(file); }catch(e){ if(!(e instanceof FsErr)) throw e; c.err(`at: cannot open input file ${file}: ${e.message}\n`); return 1; } }
  else if(c.io.stdin==null){ sim.note('% at は「at>」のプロンプトでコマンドを入力し、Ctrl+D で登録します。このドリルでは echo "コマンド" | at 時刻 の形か、-f ファイル を使ってください'); return 1; }
  else cmd=c.stdin();
  const id=++sim.atSeq; sim.atJobs.push({id,t,user,cmd});
  c.err(`warning: commands will be executed using /bin/sh\njob ${id} at ${atStamp(t)}\n`); return 0;
});
def('atq','/usr/bin',c=>{ const sim=c.sim, me=sim.uname(c.cred.uid);
  c.out(sim.atJobs.filter(j=>c.cred.uid===0||j.user===me).sort((x,y)=>x.t-y.t).map(j=>`${j.id}\t${atStamp(j.t)} a ${j.user}`).join('\n')+(sim.atJobs.length?'\n':'')); });
def('atrm','/usr/bin',c=>{ const sim=c.sim, me=sim.uname(c.cred.uid); let st=0;
  for(const x of c.argv.slice(1)){ const j=sim.atJobs.find(j=>String(j.id)===x&&(c.cred.uid===0||j.user===me)); if(!j){ c.err(`Cannot find jobid ${x}\n`); st=1; continue; } sim.atJobs=sim.atJobs.filter(y=>y!==j); }
  return st; });

/* ---- ファイアウォール：firewalld。--permanent は設定ファイルだけ、付けなければ今だけ。--reload で設定を今に反映する ---- */
const FW_SERVICES={ssh:'22/tcp',http:'80/tcp',https:'443/tcp',cockpit:'9090/tcp','dhcpv6-client':'546/udp',mysql:'3306/tcp',postgresql:'5432/tcp',dns:'53/tcp 53/udp',ntp:'123/udp',smtp:'25/tcp',ftp:'21/tcp',samba:'137/udp 138/udp 139/tcp 445/tcp',nfs:'2049/tcp'};
def('firewall-cmd','/usr/bin',c=>{
  const a=c.argv.slice(1), sim=c.sim, fw=sim.fw;
  if(!sim.svcs.firewalld.active){ c.out('not running\n'); if(a.includes('--state')) return 252; c.err('FirewallD is not running\n'); return 252; }
  if(!a.length){ c.out('usage: see firewall-cmd man page\nNo option specified.\n'); return 2; }
  if(a.includes('--state')){ c.out('running\n'); return 0; }
  if(c.cred.uid!==0){ c.err('Authorization failed.\n    Make sure polkit agent is running or run the application as superuser.\n'); return 11; }
  const perm=a.includes('--permanent'), set=perm?fw.permanent:fw.runtime; let out=[], st=0;
  const zoneArg=a.find(x=>x.startsWith('--zone=')); if(zoneArg&&zoneArg.slice(7)!=='public'){ const z=zoneArg.slice(7); if(!['block','dmz','drop','external','home','internal','nm-shared','public','trusted','work'].includes(z)){ c.err(`Error: INVALID_ZONE: ${z}\n`); return 112; } throw new Unsup('public 以外のゾーンの操作'); }
  for(const x of a){
    if(x==='--permanent'||x.startsWith('--zone=')) continue;
    let m;
    if(x==='--get-default-zone'){ out.push('public'); continue; }
    if(x==='--get-active-zones'){ out.push('public\n  interfaces: ens160'); continue; }
    if(x==='--get-zones'){ out.push('block dmz drop external home internal nm-shared public trusted work'); continue; }
    if(x==='--get-services'){ out.push(Object.keys(FW_SERVICES).sort().join(' ')); continue; }
    if(x==='--list-services'){ out.push([...set.services].sort().join(' ')); continue; }
    if(x==='--list-ports'){ out.push([...set.ports].join(' ')); continue; }
    if(x==='--list-all'){ out.push(`public${perm?'':' (active)'}\n  target: default\n  icmp-block-inversion: no\n  interfaces: ens160\n  sources: \n  services: ${[...set.services].sort().join(' ')}\n  ports: ${[...set.ports].join(' ')}\n  protocols: \n  forward: yes\n  masquerade: no\n  forward-ports: \n  source-ports: \n  icmp-blocks: \n  rich rules: \n`.replace(/\n$/,'')); continue; }
    if(x==='--reload'){ fw.runtime={services:new Set(fw.permanent.services),ports:new Set(fw.permanent.ports)}; out.push('success'); continue; }
    if(x==='--runtime-to-permanent'){ fw.permanent={services:new Set(fw.runtime.services),ports:new Set(fw.runtime.ports)}; out.push('success'); continue; }
    if((m=/^--(add|remove|query)-service=(.+)$/.exec(x))){ const s=m[2];
      if(!FW_SERVICES[s]){ c.err(`Error: INVALID_SERVICE: ${s}\n`); return 101; }
      if(m[1]==='query'){ out.push(set.services.has(s)?'yes':'no'); st=set.services.has(s)?0:1; continue; }
      if(m[1]==='add'){ if(set.services.has(s)) c.err(`Warning: ALREADY_ENABLED: '${s}' already in 'public'\n`); set.services.add(s); }
      else { if(!set.services.has(s)) c.err(`Warning: NOT_ENABLED: '${s}' not in 'public'\n`); set.services.delete(s); }
      out.push('success'); continue; }
    if((m=/^--(add|remove|query)-port=(.+)$/.exec(x))){ const p=m[2];
      if(!/^\d+(-\d+)?\/(tcp|udp|sctp|dccp)$/.test(p)){ c.err(`Error: INVALID_PORT: '${p.split('/')[0]}'\n`); return 102; }
      if(m[1]==='query'){ out.push(set.ports.has(p)?'yes':'no'); st=set.ports.has(p)?0:1; continue; }
      if(m[1]==='add'){ if(set.ports.has(p)) c.err(`Warning: ALREADY_ENABLED: '${p}' already in 'public'\n`); set.ports.add(p); }
      else { if(!set.ports.has(p)) c.err(`Warning: NOT_ENABLED: '${p}' not in 'public'\n`); set.ports.delete(p); }
      out.push('success'); continue; }
    c.err(`usage: see firewall-cmd man page\nfirewall-cmd: error: unrecognized arguments: ${x}\n`); return 2;
  }
  if(out.length) c.out(out.join('\n')+'\n');
  return st;
});
def('lsof','/usr/bin',c=>{
  const a=c.argv.slice(1), sim=c.sim, i=a.indexOf('-i'); if(i<0) throw new Unsup('-i 以外の lsof');
  const m=/^(?:tcp|TCP)?:?(\d+)?$/.exec(a[i+1]||''); const port=m&&m[1]?+m[1]:null;
  const rows=[]; const root=c.cred.uid===0;
  if(sim.svcs.sshd.active&&(port==null||port===22)&&root){ rows.push(['sshd',sim.svcs.sshd.pid,'root','3u','IPv4','23451','TCP *:ssh (LISTEN)'],['sshd',sim.svcs.sshd.pid,'root','4u','IPv6','23453','TCP *:ssh (LISTEN)']); }
  if(sim.svcs.httpd.active&&(port==null||port===80)&&root) for(const p of sim.svcs.httpd.procs) rows.push(['httpd',p.pid,sim.uname(p.uid),'4u','IPv6','31245','TCP *:http (LISTEN)']);
  if(!rows.length) return 1;
  const wp=Math.max(3,...rows.map(r=>String(r[1]).length)), wu=Math.max(4,...rows.map(r=>r[2].length));
  c.out(`COMMAND ${'PID'.padStart(wp)} ${'USER'.padEnd(wu)}   FD   TYPE DEVICE SIZE/OFF NODE NAME\n`+rows.map(r=>`${r[0].padEnd(7)} ${String(r[1]).padStart(wp)} ${r[2].padEnd(wu)} ${r[3].padStart(5)}  ${r[4].padEnd(4)} ${r[5].padStart(6)}      0t0  TCP ${r[6].slice(4)}`).join('\n')+'\n');
  return 0;
});
def('fuser','/usr/sbin',c=>{
  const a=c.argv.slice(1), sim=c.sim; let spec=a.find(x=>!x.startsWith('-')); const ni=a.indexOf('-n'); if(ni>=0) spec=`${a[ni+2]}/${a[ni+1]}`;
  if(!spec){ c.err('No process specification given\n'); return 1; }
  const m=/^(\d+)\/(tcp|udp)$/.exec(spec); if(!m) throw new Unsup('ポート以外の fuser');
  const port=+m[1], pids=c.cred.uid!==0?[]:port===22&&sim.svcs.sshd.active?[sim.svcs.sshd.pid]:port===80&&sim.svcs.httpd.active?sim.svcs.httpd.procs.map(p=>p.pid):[];
  if(!pids.length) return 1;
  if(a.includes('-v')){ const who=pids.map((p,k)=>port===22?['root','sshd']:[k?'apache':'root','httpd']);   // -v は表の形で、すべて標準エラー出力
    c.err('                     USER        PID ACCESS COMMAND\n'); pids.forEach((p,k)=>{ c.err((k?'':`${spec}:`).padEnd(21)+who[k][0].padEnd(10)); c.out(String(p).padStart(6)); c.err('F.... '+who[k][1]+'\n'); }); return 0; }
  c.err(`${spec}:`.padEnd(20)); c.out(pids.map(p=>String(p).padStart(6)).join('')); c.err('\n'); return 0;
});

/* ---- ディスクとファイルシステム。sdb は追加した 10GB のディスクで、sdb1 は未フォーマットのパーティション ---- */
const uuid=seed=>{ const h=sha256hex(new TextEncoder().encode(String(seed))); return `${h.slice(0,8)}-${h.slice(8,12)}-${h.slice(12,16)}-${h.slice(16,20)}-${h.slice(20,32)}`; };
const BASE_MOUNTS=[['/dev/mapper/vg0-root','/','xfs','rw,relatime,seclabel,attr2,inode64,logbufs=8,logbsize=32k,noquota'],['/dev/sda1','/boot','xfs','rw,relatime,seclabel,attr2,inode64,logbufs=8,logbsize=32k,noquota'],['proc','/proc','proc','rw,nosuid,nodev,noexec,relatime'],['tmpfs','/dev/shm','tmpfs','rw,nosuid,nodev,seclabel,inode64'],['tmpfs','/run','tmpfs','rw,nosuid,nodev,seclabel,size=752860k,nr_inodes=819200,mode=755,inode64']];
function devOf(sim,spec){ if(spec.startsWith('UUID=')){ const u=spec.slice(5).replace(/"/g,''); return Object.keys(sim.devs).find(k=>sim.devs[k].uuid===u)||null; } if(spec.startsWith('LABEL=')){ const l=spec.slice(6); return Object.keys(sim.devs).find(k=>sim.devs[k].label===l)||null; } return sim.devs[spec]?spec:null; }
function mountDev(c,dev,dir,quiet){
  const sim=c.sim, d=sim.devs[dev];
  let r; try{ r=sim.fs.resolve(dir,c.sh.cwd,ROOT,true); }catch(e){ r={}; }
  if(!r.node||r.node.type!=='d'){ c.err(`mount: ${dir}: mount point does not exist.\n`); return 32; }
  if(sim.mounts.some(m=>m.dev===dev)){ const m=sim.mounts.find(m=>m.dev===dev); c.err(`mount: ${dir}: ${dev} already mounted on ${m.dir}.\n`); return 32; }
  if(!d.type||d.type==='swap'){ c.err(`mount: ${dir}: wrong fs type, bad option, bad superblock on ${dev}, missing codepage or helper program, or other error.\n`); return 32; }
  r.node.mnt=d.root; sim.mounts.push({dev,dir:r.abs,type:d.type,node:r.node});
  sim.syslog('kernel',d.type==='xfs'?`XFS (${dev.slice(5)}): Mounting V5 Filesystem`:`EXT4-fs (${dev.slice(5)}): mounted filesystem with ordered data mode. Quota mode: none.`,{facility:'kern',pid:0}); return 0; }
def('lsblk','/usr/bin',c=>{
  const sim=c.sim, f=c.argv.includes('-f'), d=sim.devs['/dev/sdb1'], mp=dev=>{ const m=sim.mounts.find(x=>x.dev===dev); return m?m.dir:''; };
  const sw=n=>sim.swaps.some(s=>s.name===n)?'[SWAP]':'';
  if(f){ c.out(`NAME           FSTYPE      FSVER    LABEL UUID                                   FSAVAIL FSUSE% MOUNTPOINTS\nsda                                                                                     \n├─sda1         xfs                        6a1f3e2c-41d5-4c7e-9b1a-1f2d3c4b5a69  755.2M    25% /boot\n└─sda2         LVM2_member LVM2 001       xRk2Lm-9fQa-Wb3c-Yd4e-Zf5g-Ah6i-Bj7kCl              \n  ├─vg0-root   xfs                        3b8d1c4e-7a2f-4e9b-8c1d-2f3a4b5c6d7e     15G    13% /\n  └─vg0-swap   swap        1              9e8d7c6b-5a49-4382-9172-6f5e4d3c2b1a                [SWAP]\nsdb                                                                                     \n└─sdb1         ${(d.type||'').padEnd(11)} ${d.type==='ext4'?'1.0     ':'        '} ${(d.label||'').padEnd(5)} ${(d.uuid||'').padEnd(36)}  ${mp('/dev/sdb1')?'  9.2G     0%':'            '} ${mp('/dev/sdb1')}\nsr0                                                                                     \n`); return 0; }
  c.out(`NAME           MAJ:MIN RM  SIZE RO TYPE MOUNTPOINTS\nsda              8:0    0   20G  0 disk \n├─sda1           8:1    0    1G  0 part /boot\n└─sda2           8:2    0   19G  0 part \n  ├─vg0-root   253:0    0   17G  0 lvm  /\n  └─vg0-swap   253:1    0    2G  0 lvm  [SWAP]\nsdb              8:16   0   10G  0 disk \n└─sdb1           8:17   0   10G  0 part ${mp('/dev/sdb1')||sw('/dev/sdb1')}\nsr0             11:0    1 1024M  0 rom  \n`);
});
/* findmnt：マウントの一覧。引数にマウント先かデバイスを渡すと、その 1 件だけ */
def('findmnt','/usr/bin',c=>{
  const sim=c.sim, a=c.argv.slice(1), want=a.filter(x=>!x.startsWith('-'));
  const rows=[...BASE_MOUNTS.map(([src,dir,type,opt])=>[dir,src,type,opt]),...sim.mounts.map(m=>[m.dir,m.dev,m.type,m.type==='xfs'?'rw,relatime,seclabel,attr2,inode64,logbufs=8,logbsize=32k,noquota':'rw,relatime,seclabel'])];
  const hit=want.length?rows.filter(r=>want.some(w=>r[0]===w.replace(/(.)\/+$/,'$1')||r[1]===w)):rows;
  if(!hit.length) return 1;
  if(!want.length&&!a.includes('-l')) sim.note('% 実機の findmnt は、マウントの親子関係を木の形で表示します。このドリルでは平らな一覧で表示します');
  const all=[['TARGET','SOURCE','FSTYPE','OPTIONS'],...hit], w=[0,1,2].map(i=>Math.max(...all.map(r=>r[i].length)));
  c.out(all.map(r=>r.map((x,i)=>i<3?x.padEnd(w[i]):x).join(' ')).join('\n')+'\n'); return 0;
});
/* tree（dnf install tree で入る）：ディレクトリの中身を木の形で。-L は深さ、-d はディレクトリだけ、-a は隠しファイルも */
def('tree','/usr/bin',c=>{
  const a=c.argv.slice(1); let depth=Infinity, dOnly=false, all=false; const paths=[];
  for(let i=0;i<a.length;i++){ const x=a[i]; if(x==='-L'){ depth=parseInt(a[++i],10); continue; } if(x==='-d'){ dOnly=true; continue; } if(x==='-a'){ all=true; continue; } if(/^-[ad]+$/.test(x)){ dOnly=dOnly||x.includes('d'); all=all||x.includes('a'); continue; } paths.push(x); }
  let nd=0, nf=0; const lines=[];
  const walk=(node,pre,lv)=>{ if(lv>depth) return; const d=node.mnt||node;
    if(!c.fs.can(d,c.cred,5)){ lines[lines.length-1]+='  [error opening dir]'; return; }
    const ks=[...d.kids.entries()].filter(([k,v])=>(all||!k.startsWith('.'))&&(!dOnly||v.type==='d')).sort(([x],[y])=>x.toLowerCase().localeCompare(y.toLowerCase()));
    ks.forEach(([k,v],i)=>{ const last=i===ks.length-1; lines.push(pre+(last?'└── ':'├── ')+k+(v.type==='l'?` -> ${v.target}`:'')); if(v.type==='d'){ nd++; walk(v,pre+(last?'    ':'│   '),lv+1); } else nf++; }); };
  for(const p of paths.length?paths:['.']){ const r=c.look(p); if(r.err||!r.node||r.node.type!=='d'){ lines.push(`${p}  [error opening dir]`); continue; } lines.push(p); walk(r.node,'',1); }
  c.out(lines.join('\n')+`\n\n${nd} director${nd===1?'y':'ies'}${dOnly?'':`, ${nf} file${nf===1?'':'s'}`}\n`); return 0;
});
def('blkid','/usr/sbin',c=>{ const d=c.sim.devs['/dev/sdb1'], want=c.argv.slice(1).filter(x=>!x.startsWith('-'));
  /* デバイスを指定したら、その行だけ。見つからなければ何も出さずに終了ステータス 2 */
  const show=s=>{ const ls=s.split('\n').filter(l=>l&&(!want.length||want.includes(l.split(':')[0]))); if(ls.length) c.out(ls.join('\n')+'\n'); return ls.length?0:2; };
  return show(`/dev/mapper/vg0-root: UUID="3b8d1c4e-7a2f-4e9b-8c1d-2f3a4b5c6d7e" BLOCK_SIZE="512" TYPE="xfs"\n/dev/sda2: UUID="xRk2Lm-9fQa-Wb3c-Yd4e-Zf5g-Ah6i-Bj7kCl" TYPE="LVM2_member" PARTUUID="3c9d1a2b-02"\n/dev/sda1: UUID="6a1f3e2c-41d5-4c7e-9b1a-1f2d3c4b5a69" BLOCK_SIZE="512" TYPE="xfs" PARTUUID="3c9d1a2b-01"\n/dev/mapper/vg0-swap: UUID="9e8d7c6b-5a49-4382-9172-6f5e4d3c2b1a" TYPE="swap"\n`+
    (d.type?`/dev/sdb1: ${d.label?`LABEL="${d.label}" `:''}UUID="${d.uuid}" ${d.type==='swap'?'':'BLOCK_SIZE="'+(d.type==='xfs'?512:4096)+'" '}TYPE="${d.type}" PARTUUID="7f3e9a10-01"\n`:'/dev/sdb1: PARTUUID="7f3e9a10-01"\n')); });
def('fdisk gdisk parted','/usr/sbin',c=>{
  if(c.name!=='fdisk'||!c.argv.includes('-l')){ c.sim.note(`% ${c.name} の対話的な操作は、このドリルでは扱いません（パーティションの一覧は fdisk -l で見られます）`); return 1; }
  const want=c.argv.slice(1).filter(x=>!x.startsWith('-'));
  if(c.cred.uid!==0){ c.err(`fdisk: cannot open ${want[0]||'/dev/sda'}: Permission denied\n`); return 1; }
  for(const w of want) if(!['/dev/sda','/dev/sdb'].includes(w)){ c.err(`fdisk: cannot open ${w}: No such file or directory\n`); return 1; }
  /* デバイスを指定したら、そのディスクの分だけを見せる（ディスクごとの段落は空行 2 つで区切られている） */
  const show=s=>c.out(want.length?s.split('\n\n\n').filter(p=>want.some(w=>p.startsWith(`Disk ${w}:`))).join('\n\n\n')+'\n':s);
  show(`Disk /dev/sda: 20 GiB, 21474836480 bytes, 41943040 sectors\nDisk model: Virtual disk    \nUnits: sectors of 1 * 512 = 512 bytes\nSector size (logical/physical): 512 bytes / 512 bytes\nI/O size (minimum/optimal): 512 bytes / 512 bytes\nDisklabel type: dos\nDisk identifier: 0x3c9d1a2b\n\nDevice     Boot   Start      End  Sectors Size Id Type\n/dev/sda1  *       2048  2099199  2097152   1G 83 Linux\n/dev/sda2       2099200 41943039 39843840  19G 8e Linux LVM\n\n\nDisk /dev/sdb: 10 GiB, 10737418240 bytes, 20971520 sectors\nDisk model: Virtual disk    \nUnits: sectors of 1 * 512 = 512 bytes\nSector size (logical/physical): 512 bytes / 512 bytes\nI/O size (minimum/optimal): 512 bytes / 512 bytes\nDisklabel type: gpt\nDisk identifier: 9B2F6C1A-4E7D-4F3B-8A5C-1D2E3F4A5B6C\n\nDevice     Start      End  Sectors Size Type\n/dev/sdb1   2048 20971486 20969439  10G Linux filesystem\n\n\nDisk /dev/mapper/vg0-root: 17 GiB, 18249416704 bytes, 35643392 sectors\nUnits: sectors of 1 * 512 = 512 bytes\nSector size (logical/physical): 512 bytes / 512 bytes\nI/O size (minimum/optimal): 512 bytes / 512 bytes\n\n\nDisk /dev/mapper/vg0-swap: 2 GiB, 2147483648 bytes, 4194304 sectors\nUnits: sectors of 1 * 512 = 512 bytes\nSector size (logical/physical): 512 bytes / 512 bytes\nI/O size (minimum/optimal): 512 bytes / 512 bytes\n`);
});
def('mkfs mkfs.ext4 mkfs.xfs mkfs.vfat','/usr/sbin',c=>{
  const a=c.argv.slice(1), sim=c.sim; let type=c.name.includes('.')?c.name.split('.')[1]:null, label='', force=false; const devs=[];
  for(let i=0;i<a.length;i++){ const x=a[i]; if(x==='-t'){ type=a[++i]; continue; } if(x==='-L'||x==='-n'){ label=a[++i]; continue; } if(x==='-f'||x==='-F'){ force=true; continue; } if(x.startsWith('-')) continue; devs.push(x); }
  type=type||'ext2'; const dev=devs[0];
  if(!dev){ c.err(`Usage: mkfs [options] [-t <type>] [fs-options] <device> [<size>]\n`); return 1; }
  if(c.cred.uid!==0){ c.err(`mkfs.${type}: cannot open ${dev}: Permission denied\n`); return 1; }
  if(['/dev/sda','/dev/sda1','/dev/sda2','/dev/mapper/vg0-root'].includes(dev)){ c.err(`mkfs.${type}: ${dev} contains a mounted filesystem.\n`); return 1; }
  const d=sim.devs[dev]; if(!d&&type==='xfs'){ c.err(`Error accessing specified device ${dev}: No such file or directory\nUsage: mkfs.xfs\n`); sim.note('% 実機では続けてオプションの一覧（30 行ほど）が出ます'); return 1; }
  if(!d){ c.err(`${type.startsWith('ext')?'mke2fs 1.46.5 (30-Dec-2021)\n':`mkfs.${type}: `}The file ${dev} does not exist and no size was specified.\n`); return 1; }
  if(sim.mounts.some(m=>m.dev===dev)){ c.err(`mke2fs 1.46.5 (30-Dec-2021)\n${dev} is mounted; will not make a filesystem here!\n`); return 1; }
  if(!['ext4','ext3','ext2','xfs','vfat'].includes(type)){ c.err(`mkfs: failed to execute mkfs.${type}: No such file or directory\n`); return 1; }
  if(type==='xfs'&&d.type&&!force){ c.err(`mkfs.xfs: ${dev} appears to contain an existing filesystem (${d.type}).\nmkfs.xfs: Use the -f option to force overwrite.\n`); return 1; }
  d.type=type; d.uuid=type==='vfat'?'4A2B-1C3D':uuid(dev+c.fs.now()); d.label=label;
  d.root=new Node('d',0o755,0,0,c.fs.now());
  if(type.startsWith('ext')){ const lf=new Node('d',0o700,0,0,c.fs.now()); d.root.kids.set('lost+found',lf); d.root.nlink++;
    c.out(`mke2fs 1.46.5 (30-Dec-2021)\nCreating filesystem with 2621184 4k blocks and 655360 inodes\nFilesystem UUID: ${d.uuid}\nSuperblock backups stored on blocks: \n\t32768, 98304, 163840, 229376, 294912, 819200, 884736, 1605632\n\nAllocating group tables: done                            \nWriting inode tables: done                            \n${type==='ext2'?'':'Creating journal (16384 blocks): done\n'}Writing superblocks and filesystem accounting information: done \n\n`); }
  else if(type==='xfs') c.out(`meta-data=${dev}              isize=512    agcount=4, agsize=655295 blks\n         =                       sectsz=512   attr=2, projid32bit=1\n         =                       crc=1        finobt=1, sparse=1, rmapbt=0\n         =                       reflink=1    bigtime=1 inobtcount=1 nrext64=0\ndata     =                       bsize=4096   blocks=2621179, imaxpct=25\n         =                       sunit=0      swidth=0 blks\nnaming   =version 2              bsize=4096   ascii-ci=0, ftype=1\nlog      =internal log           bsize=4096   blocks=16384, version=2\n         =                       sectsz=512   sunit=0 blks, lazy-count=1\nrealtime =none                   extsz=4096   blocks=0, rtextents=0\n`);
  else c.out('mkfs.fat 4.2 (2021-01-31)\n');
  return 0;
});
def('mount','/usr/bin',c=>{
  const a=c.argv.slice(1), sim=c.sim; const pos=[]; let all=false;
  for(let i=0;i<a.length;i++){ const x=a[i]; if(x==='-t'||x==='-o'){ i++; continue; } if(x==='-a') all=true; else if(!x.startsWith('-')) pos.push(x); }
  if(!pos.length&&!all){ c.out([...BASE_MOUNTS,...sim.mounts.map(m=>[m.dev,m.dir,m.type,m.type==='xfs'?'rw,relatime,seclabel,attr2,inode64,logbufs=8,logbsize=32k,noquota':'rw,relatime,seclabel'])].map(([d,p,t,o])=>`${d} on ${p} type ${t} (${o})`).join('\n')+'\n'); return 0; }
  if(c.cred.uid!==0){ c.err(`mount: ${pos[pos.length-1]||'/etc/fstab'}: must be superuser to use mount.\n`); return 1; }
  const fstab=()=>linesOf(textOf(sim.fs.get('/etc/fstab'))).ls.map(l=>l.replace(/#.*/,'').trim()).filter(Boolean).map(l=>l.split(/\s+/));
  if(all){ let st=0; for(const f of fstab()){ if(f[2]==='swap'||f[1]==='/'||f[1]==='/boot') continue; const dev=devOf(sim,f[0]);
      if(!dev){ c.err(`mount: ${f[1]}: special device ${f[0]} does not exist.\n`); st=32; continue; } if(sim.mounts.some(m=>m.dev===dev)) continue; const s=mountDev(c,dev,f[1]); if(s) st=s; } return st; }
  if(pos.length===1){ const f=fstab().find(f=>f[1]===pos[0].replace(/\/$/,'')||f[0]===pos[0]); if(!f){ c.err(`mount: ${pos[0]}: can't find in /etc/fstab.\n`); return 1; } const dev=devOf(sim,f[0]); if(!dev){ c.err(`mount: ${f[1]}: special device ${f[0]} does not exist.\n`); return 32; } return mountDev(c,dev,f[1]); }
  const dev=devOf(sim,pos[0]); if(!dev){ if(['/dev/sda1','/dev/mapper/vg0-root'].includes(pos[0])){ c.err(`mount: ${pos[1]}: ${pos[0]} already mounted on ${pos[0]==='/dev/sda1'?'/boot':'/'}.\n`); return 32; } c.err(`mount: ${pos[1]}: special device ${pos[0]} does not exist.\n`); return 32; }
  return mountDev(c,dev,pos[1]);
});
def('umount','/usr/bin',c=>{
  const sim=c.sim, x=c.argv.slice(1).find(v=>!v.startsWith('-')); if(!x){ c.err('umount: bad usage\nTry \'umount --help\' for more information.\n'); return 1; }
  if(c.cred.uid!==0){ c.err(`umount: ${x}: must be superuser to unmount.\n`); return 1; }
  const p=x.replace(/\/$/,''), m=sim.mounts.find(m=>m.dir===p||m.dev===x);
  if(!m){ const ex=!c.look(x).err; c.err(ex?`umount: ${x}: not mounted.\n`:`umount: ${x}: no mount point specified.\n`); return 32; }
  if(sim.shells.some(s=>s.cwd===m.dir||s.cwd.startsWith(m.dir+'/'))){ c.err(`umount: ${m.dir}: target is busy.\n`); return 32; }
  delete m.node.mnt; sim.mounts=sim.mounts.filter(y=>y!==m); return 0;
});
def('df','/usr/bin',c=>{
  const sim=c.sim, h=c.argv.some(x=>/^-\w*h/.test(x)), T=c.argv.some(x=>/^-\w*T/.test(x));
  const rows=[['devtmpfs','devtmpfs',4096,0,'/dev'],['tmpfs','tmpfs',1882144,0,'/dev/shm'],['tmpfs','tmpfs',752860,8892,'/run'],['/dev/mapper/vg0-root','xfs',17811456,Math.min(17811456,2252032+sim.fakeKB()),'/'],['/dev/sda1','xfs',1038336,262708,'/boot'],
    ...sim.mounts.map(m=>[m.dev,m.type,m.type==='xfs'?10418176:10218772,m.type==='xfs'?105316:24,m.dir]),['tmpfs','tmpfs',376428,4,'/run/user/1000']];
  const H=h?['Filesystem','Size','Used','Avail','Use%','Mounted on']:['Filesystem','1K-blocks','Used','Available','Use%','Mounted on'];
  const data=rows.map(([fs,t,sz,used,mnt])=>{ const av=Math.max(0,sz-used), pct=Math.ceil(used*100/sz)+'%', f=k=>h?(k===0?'0':human(k*1024)):String(k); return [fs,T?t:null,f(sz),f(used),f(av),pct,mnt]; });
  const all=[[H[0],T?'Type':null,...H.slice(1)],...data].map(r=>r.filter(x=>x!==null)); const w=all[0].map((x,i)=>Math.max(...all.map(r=>r[i].length)));
  c.out(all.map(r=>r.map((x,i)=>i===r.length-1?x:(i<=(T?1:0)?x.padEnd(w[i]):x.padStart(w[i]))).join(' ')).join('\n')+'\n');
});
def('free','/usr/bin',c=>{
  const sim=c.sim, a=c.argv.slice(1).join(''), h=a.includes('h'), sw=sim.swaps.reduce((s,x)=>s+x.size,0);
  /* 既定は KiB。-m は MiB、-g は GiB（どちらも切り捨て）、-h は単位つきで読みやすく */
  const fmt=k=>h?(k===0?'0B':k<1024*1024?(Math.round(k/1024*10)/10).toFixed(k>=10240?0:1).replace(/\.0$/,'')+'Mi':(k/1024/1024).toFixed(1)+'Gi'):String(a.includes('g')?Math.floor(k/1048576):a.includes('m')?Math.floor(k/1024):k);
  c.out(`               total        used        free      shared  buff/cache   available\nMem:  ${fmt(3764292).padStart(13)} ${fmt(627016).padStart(11)} ${fmt(2746828).padStart(11)} ${fmt(8224).padStart(11)} ${fmt(624940).padStart(11)} ${fmt(3137276).padStart(11)}\nSwap: ${fmt(sw).padStart(13)} ${fmt(0).padStart(11)} ${fmt(sw).padStart(11)}\n`);
});
def('mkswap','/usr/sbin',c=>{
  const sim=c.sim, p=c.argv.slice(1).find(x=>!x.startsWith('-')); if(!p){ c.err('mkswap: no device specified\nTry \'mkswap --help\' for more information.\n'); return 1; }
  if(c.cred.uid!==0){ c.err(`mkswap: cannot open ${p}: Permission denied\n`); return 1; }
  let size;
  if(sim.devs[p]){ if(sim.mounts.some(m=>m.dev===p)){ c.err(`mkswap: error: ${p} is mounted; will not make swapspace\n`); return 1; } sim.devs[p].type='swap'; sim.devs[p].uuid=uuid(p+'swap'); sim.devs[p].root=null; size=10485756; }
  else { const r=c.look(p); if(r.err){ c.err(`mkswap: cannot open ${p}: ${r.err.message}\n`); return 1; }
    if((r.node.mode&0o077)!==0) c.err(`mkswap: ${p}: insecure permissions ${oct4(r.node.mode)}, fix with: chmod 0600 ${p}\n`);
    size=Math.floor(sizeOf(r.node)/1024)-4; if(size<40){ c.err(`mkswap: error: swap area needs to be at least 40 KiB\n`); return 1; } r.node.swap=uuid(p+c.fs.now()); }
  c.out(`Setting up swapspace version 1, size = ${human(size*1024).replace(/(\d)([KMG])$/,'$1 $2iB').replace(/([KMG])$/,' $1iB')} (${size*1024} bytes)\nno label, UUID=${sim.devs[p]?sim.devs[p].uuid:c.look(p).node.swap}\n`);
});
def('swapon swapoff','/usr/sbin',c=>{
  const sim=c.sim, a=c.argv.slice(1), off=c.name==='swapoff';
  if(!off&&(a.includes('--show')||!a.length)){ if(!sim.swaps.length) return 0;
    c.out('NAME      TYPE       SIZE USED PRIO\n'+sim.swaps.map(s=>`${s.name.padEnd(9)} ${s.type.padEnd(9)} ${human(s.size*1024).padStart(5)}   0B   ${s.prio}`).join('\n')+'\n'); return 0; }
  if(!off&&a.includes('-s')){ c.out('Filename\t\t\t\tType\t\tSize\t\tUsed\t\tPriority\n'+sim.swaps.map(s=>`${s.name.padEnd(40)}${s.type}\t${s.size}\t\t0\t\t${s.prio}`).join('\n')+'\n'); return 0; }
  if(c.cred.uid!==0){ c.err(`${c.name}: ${a.find(x=>!x.startsWith('-'))||''}: ${off?'swapoff':'swapon'} failed: Operation not permitted\n`); return 1; }
  const p=a.find(x=>!x.startsWith('-')); if(!p) return 0;
  if(off){ const s=sim.swaps.find(s=>s.name===p); if(!s){ c.err(`swapoff: ${p}: swapoff failed: Invalid argument\n`); return 4; } sim.swaps=sim.swaps.filter(x=>x!==s); return 0; }
  if(sim.swaps.some(s=>s.name===p)){ c.err(`swapon: ${p}: swapon failed: Device or resource busy\n`); return 4; }
  if(sim.devs[p]){ if(sim.devs[p].type!=='swap'){ c.err(`swapon: ${p}: read swap header failed\n`); return 4; } sim.swaps.push({name:p,type:'partition',size:10485756,prio:-3}); return 0; }
  const r=c.look(p); if(r.err){ c.err(`swapon: cannot open ${p}: ${r.err.message}\n`); return 4; }
  if(!r.node.swap){ c.err(`swapon: ${p}: read swap header failed\n`); return 4; }
  if((r.node.mode&0o077)!==0) c.err(`swapon: ${p}: insecure permissions ${oct4(r.node.mode)}, 0600 suggested.\n`);
  sim.swaps.push({name:r.abs,type:'file',size:Math.floor(sizeOf(r.node)/1024)-4,prio:-3}); return 0;
});
const parseSize=s=>{ const m=/^(\d+(?:\.\d+)?)([KMGT]?)(i?B)?$/i.exec(s||''); if(!m) return null; return Math.round(+m[1]*({'':1,K:1024,M:1024**2,G:1024**3,T:1024**4}[m[2].toUpperCase()])); };
def('fallocate','/usr/bin',c=>{
  const a=c.argv.slice(1); let len=null, p=null; for(let i=0;i<a.length;i++){ if(a[i]==='-l'){ len=parseSize(a[++i]); continue; } if(!a[i].startsWith('-')) p=a[i]; }
  if(!p){ c.err('fallocate: no filename specified\nTry \'fallocate --help\' for more information.\n'); return 1; }
  if(len==null){ c.err('fallocate: no length argument specified\n'); return 1; }
  try{ const r=c.res(p); const n=r.node||c.create(r,'f'); if(!c.can(n,2)) throw new FsErr('EACCES'); n.fake=len; n.data=''; n.bin=null; }catch(e){ if(!(e instanceof FsErr)) throw e; c.err(`fallocate: cannot open ${p}: ${e.message}\n`); return 1; }
});
def('dd','/usr/bin',c=>{
  const o={}; for(const x of c.argv.slice(1)){ const m=/^(\w+)=(.*)$/.exec(x); if(!m){ c.err(`dd: unrecognized operand '${x}'\nTry 'dd --help' for more information.\n`); return 1; } o[m[1]]=m[2]; }
  const bs=parseSize(o.bs||'512')||512, count=o.count!=null?+o.count:null;
  if(!o.of) throw new Unsup('of= を指定しない dd');
  if(o.if&&!['/dev/zero','/dev/urandom','/dev/random'].includes(o.if)){ let t; try{ t=c.read(o.if); }catch(e){ if(!(e instanceof FsErr)) throw e; c.err(`dd: failed to open '${o.if}': ${e.message}\n`); return 1; }
    try{ c.sim.openWrite(o.of,c.sh,false).write(t); }catch(e){ if(!(e instanceof FsErr)) throw e; c.err(`dd: failed to open '${o.of}': ${e.message}\n`); return 1; }
    const n=byteLen(t), rec=Math.ceil(n/bs); c.err(`${Math.floor(n/bs)}+${n%bs?1:0} records in\n${Math.floor(n/bs)}+${n%bs?1:0} records out\n${n} bytes copied, 0.000412 s, ${(n/412).toFixed(1)} MB/s\n`); return 0; }
  if(count==null){ c.sim.note('% count= を付けないと、/dev/zero からは止めるまで書き続けます。count= で回数を指定してください'); return 1; }
  const n=bs*count;
  try{ const r=c.res(o.of); const node=r.node||c.create(r,'f'); if(!c.can(node,2)) throw new FsErr('EACCES'); node.data=''; node.bin=null; node.fake=n; }catch(e){ if(!(e instanceof FsErr)) throw e; c.err(`dd: failed to open '${o.of}': ${e.message}\n`); return 1; }
  const hs=x=>x>=1e9?(x/1e9).toFixed(1)+' GB':x>=1e6?(x/1e6).toFixed(x>=1e7?0:1)+' MB':(x/1e3).toFixed(1)+' kB', hb=x=>x>=1024**3?(x/1024**3).toFixed(1)+' GiB':x>=1024**2?(x/1024**2).toFixed(x>=10*1024**2?0:1)+' MiB':(x/1024).toFixed(1)+' KiB';
  c.err(`${count}+0 records in\n${count}+0 records out\n${n} bytes (${hs(n)}, ${hb(n)}) copied, 0.0123 s, ${(n/0.0123/1e6).toFixed(0)} MB/s\n`);
});

/* ---- パッケージ。インストール済みかどうかで、/usr/bin などのコマンドがあるかも決まる ---- */
const PKG_DB={
  bash:{ver:'5.1.8',rel:'9.el9',repo:'baseos',inst:true,size:'1.7 M',summary:'The GNU Bourne Again shell',lic:'GPLv3+',url:'https://www.gnu.org/software/bash',bins:['bash','sh'],files:['/etc/skel/.bashrc','/usr/bin/bash','/usr/share/doc/bash/README'],conf:[]},
  coreutils:{ver:'8.32',rel:'35.el9',repo:'baseos',inst:true,size:'5.9 M',summary:'A set of basic GNU tools commonly used in shell scripts',lic:'GPLv3+',url:'https://www.gnu.org/software/coreutils/',bins:['ls','cp','mv','rm','mkdir','rmdir','touch','cat','head','tail','wc','sort','uniq','cut','tr','tee','chmod','chown','chgrp','ln','pwd','id','whoami','groups','date','du','df','stat','basename','dirname','seq','nl','echo','printf','test','true','false','env','printenv','sleep','sha256sum','md5sum','readlink','nice','nohup','who','uname'],files:['/usr/bin/ls','/usr/bin/cp','/usr/bin/cat'],conf:[]},
  httpd:{ver:'2.4.62',rel:'1.el9',repo:'appstream',inst:true,size:'47 k',summary:'Apache HTTP Server',lic:'ASL 2.0',url:'https://httpd.apache.org/',bins:[],files:['/etc/httpd/conf/httpd.conf','/usr/sbin/httpd','/usr/lib/systemd/system/httpd.service','/var/www/html'],conf:['/etc/httpd/conf/httpd.conf']},
  'openssh-server':{ver:'8.7p1',rel:'38.el9',repo:'baseos',inst:true,size:'462 k',summary:'An open source SSH server daemon',lic:'BSD',url:'http://www.openssh.com/portable.html',bins:[],files:['/etc/ssh/sshd_config','/usr/sbin/sshd','/usr/lib/systemd/system/sshd.service'],conf:['/etc/pam.d/sshd','/etc/ssh/sshd_config','/etc/ssh/sshd_config.d/50-redhat.conf','/etc/sysconfig/sshd']},
  'openssh-clients':{ver:'8.7p1',rel:'38.el9',repo:'baseos',inst:true,size:'2.2 M',summary:'An open source SSH client applications',lic:'BSD',url:'http://www.openssh.com/portable.html',bins:['ssh','scp','ssh-keygen','ssh-copy-id','ssh-agent','ssh-add'],files:['/etc/ssh/ssh_config','/usr/bin/ssh','/usr/bin/scp'],conf:['/etc/ssh/ssh_config']},
  sudo:{ver:'1.9.5p2',rel:'10.el9',repo:'baseos',inst:true,size:'4.9 M',summary:'Allows restricted root access for specified users',lic:'ISC',url:'https://www.sudo.ws',bins:['sudo'],files:['/etc/sudoers','/usr/bin/sudo'],conf:['/etc/sudoers']},
  'shadow-utils':{ver:'4.9',rel:'8.el9',repo:'baseos',inst:true,size:'3.9 M',summary:'Utilities for managing accounts and shadow password files',lic:'BSD and GPLv2+',url:'https://github.com/shadow-maint/shadow',bins:['useradd','usermod','userdel','groupadd','groupdel','groupmod','gpasswd','chage'],files:['/etc/login.defs','/etc/default/useradd','/usr/sbin/useradd'],conf:['/etc/login.defs','/etc/default/useradd']},
  passwd:{ver:'0.80',rel:'12.el9',repo:'baseos',inst:true,size:'85 k',summary:'An utility for setting or changing passwords using PAM',lic:'BSD or GPL+',url:'https://pagure.io/passwd',bins:['passwd'],files:['/usr/bin/passwd'],conf:[]},
  'util-linux':{ver:'2.37.4',rel:'18.el9',repo:'baseos',inst:true,size:'12 M',summary:'A collection of basic system utilities',lic:'GPLv2 and GPLv2+ and LGPLv2+ and BSD with advertising and Public Domain',url:'https://en.wikipedia.org/wiki/Util-linux',bins:['findmnt','su','mount','umount','lsblk','blkid','fdisk','mkfs','mkswap','swapon','swapoff','fallocate','logger','hwclock','lscpu','renice','dmesg'],files:['/usr/bin/su','/usr/bin/mount','/usr/bin/lsblk'],conf:[]},
  'procps-ng':{ver:'3.3.17',rel:'14.el9',repo:'baseos',inst:true,size:'1.0 M',summary:'System and process monitoring utilities',lic:'GPL+ and GPLv2 and GPLv2+ and GPLv3+ and LGPLv2+',url:'https://sourceforge.net/projects/procps-ng/',bins:['ps','top','free','uptime','w','pgrep','pkill','kill'],files:['/usr/bin/ps','/usr/bin/top'],conf:[]},
  psmisc:{ver:'23.4',rel:'3.el9',repo:'baseos',inst:true,size:'523 k',summary:'Utilities for managing processes on your system',lic:'GPLv2+',url:'https://gitlab.com/psmisc/psmisc',bins:['killall','pstree','fuser'],files:['/usr/bin/killall','/usr/bin/pstree','/usr/sbin/fuser'],conf:[]},
  findutils:{ver:'4.8.0',rel:'6.el9',repo:'baseos',inst:true,size:'1.7 M',summary:'The GNU versions of find utilities (find and xargs)',lic:'GPLv3+',url:'https://www.gnu.org/software/findutils/',bins:['find','xargs'],files:['/usr/bin/find','/usr/bin/xargs'],conf:[]},
  mlocate:{ver:'0.26',rel:'30.el9',repo:'appstream',inst:true,size:'433 k',summary:'An utility for finding files by name',lic:'GPLv2',url:'https://pagure.io/mlocate',bins:['locate','updatedb'],files:['/etc/updatedb.conf','/usr/bin/locate','/usr/bin/updatedb'],conf:['/etc/updatedb.conf']},
  grep:{ver:'3.6',rel:'5.el9',repo:'baseos',inst:true,size:'834 k',summary:'Pattern matching utilities',lic:'GPLv3+',url:'https://www.gnu.org/software/grep/',bins:['grep','egrep','fgrep'],files:['/usr/bin/grep'],conf:[]},
  sed:{ver:'4.8',rel:'9.el9',repo:'baseos',inst:true,size:'801 k',summary:'A GNU stream text editor',lic:'GPLv3+',url:'https://www.gnu.org/software/sed/',bins:['sed'],files:['/usr/bin/sed'],conf:[]},
  tar:{ver:'1.34',rel:'6.el9',repo:'baseos',inst:true,size:'3.0 M',summary:'GNU file archiving program',lic:'GPLv3+',url:'https://www.gnu.org/software/tar/',bins:['tar'],files:['/usr/bin/tar'],conf:[]},
  gzip:{ver:'1.12',rel:'1.el9',repo:'baseos',inst:true,size:'391 k',summary:'The GNU data compression program',lic:'GPLv3+ and GFDL',url:'https://www.gzip.org/',bins:['gzip','gunzip','zcat'],files:['/usr/bin/gzip'],conf:[]},
  systemd:{ver:'252',rel:'32.el9',repo:'baseos',inst:true,size:'12 M',summary:'System and Service Manager',lic:'LGPLv2+ and MIT and GPLv2+',url:'https://www.freedesktop.org/wiki/Software/systemd',bins:['systemctl','journalctl','hostnamectl','timedatectl','localectl','systemd-detect-virt'],files:['/usr/bin/systemctl','/usr/bin/journalctl','/etc/systemd/journald.conf'],conf:['/etc/systemd/journald.conf']},
  firewalld:{ver:'1.3.4',rel:'1.el9',repo:'baseos',inst:true,size:'2.0 M',summary:'A firewall daemon with D-Bus interface providing a dynamic firewall',lic:'GPLv2+',url:'http://www.firewalld.org',bins:['firewall-cmd'],files:['/usr/bin/firewall-cmd','/usr/sbin/firewalld'],conf:[]},
  chrony:{ver:'4.5',rel:'1.el9',repo:'baseos',inst:true,size:'634 k',summary:'An NTP client/server',lic:'GPLv2',url:'https://chrony-project.org',bins:['chronyc'],files:['/etc/chrony.conf','/usr/bin/chronyc','/usr/sbin/chronyd'],conf:['/etc/chrony.conf']},
  cronie:{ver:'1.5.7',rel:'11.el9',repo:'baseos',inst:true,size:'274 k',summary:'Cron daemon for executing programs at set times',lic:'MIT and BSD and ISC and GPLv2+',url:'https://github.com/cronie-crond/cronie',bins:['crontab'],files:['/etc/cron.deny','/usr/bin/crontab','/usr/sbin/crond'],conf:['/etc/cron.deny']},
  at:{ver:'3.1.23',rel:'11.el9',repo:'baseos',inst:true,size:'174 k',summary:'Job spooling tools',lic:'GPLv3+ and GPLv2+ and ISC and MIT and Public Domain',url:'http://ftp.debian.org/debian/pool/main/a/at',bins:['at','atq','atrm'],files:['/etc/at.deny','/usr/bin/at'],conf:['/etc/at.deny']},
  rsyslog:{ver:'8.2310.0',rel:'4.el9',repo:'appstream',inst:true,size:'2.6 M',summary:'Enhanced system logging and kernel message trapping daemon',lic:'(GPLv3+ and ASL 2.0)',url:'http://www.rsyslog.com/',bins:[],files:['/etc/rsyslog.conf','/usr/sbin/rsyslogd'],conf:['/etc/rsyslog.conf']},
  logrotate:{ver:'3.18.0',rel:'8.el9',repo:'baseos',inst:true,size:'147 k',summary:'Rotates, compresses, removes and mails system log files',lic:'GPLv2+',url:'https://github.com/logrotate/logrotate',bins:[],files:['/etc/logrotate.conf','/usr/sbin/logrotate'],conf:['/etc/logrotate.conf']},
  NetworkManager:{ver:'1.46.0',rel:'8.el9',repo:'baseos',inst:true,size:'6.2 M',summary:'Network connection manager and user applications',lic:'GPLv2+ and LGPLv2+',url:'https://networkmanager.dev/',bins:['nmcli'],files:['/usr/bin/nmcli','/usr/sbin/NetworkManager'],conf:[]},
  iproute:{ver:'6.2.0',rel:'5.el9',repo:'baseos',inst:true,size:'2.2 M',summary:'Advanced IP routing and network device configuration tools',lic:'GPLv2+ and Public domain',url:'https://kernel.org/pub/linux/utils/net/iproute2/',bins:['ip','ss'],files:['/usr/sbin/ip','/usr/sbin/ss'],conf:[]},
  iputils:{ver:'20210202',rel:'9.el9',repo:'baseos',inst:true,size:'634 k',summary:'Network monitoring tools including ping',lic:'BSD and GPLv2+',url:'https://github.com/iputils/iputils',bins:['ping','tracepath'],files:['/usr/bin/ping','/usr/bin/tracepath'],conf:[]},
  'bind-utils':{ver:'9.16.23',rel:'15.el9',repo:'appstream',inst:true,size:'644 k',summary:'Utilities for querying DNS name servers',lic:'MPLv2.0',url:'https://www.isc.org/downloads/bind/',bins:['dig','host','nslookup'],files:['/usr/bin/dig','/usr/bin/host'],conf:[]},
  'nmap-ncat':{ver:'7.92',rel:'1.el9',repo:'appstream',inst:true,size:'489 k',summary:"Nmap's Netcat replacement",lic:'Nmap',url:'http://nmap.org/',bins:['nc','ncat'],files:['/usr/bin/nc','/usr/bin/ncat'],conf:[]},
  curl:{ver:'7.76.1',rel:'29.el9',repo:'baseos',inst:true,size:'698 k',summary:'A utility for getting files from remote servers (FTP, HTTP, and others)',lic:'MIT',url:'https://curl.se/',bins:['curl'],files:['/usr/bin/curl'],conf:[]},
  lsof:{ver:'4.94.0',rel:'3.el9',repo:'baseos',inst:true,size:'1.0 M',summary:'A utility which lists open files on a Linux/UNIX system',lic:'zlib and Sendmail and LGPLv2+',url:'https://github.com/lsof-org/lsof',bins:['lsof'],files:['/usr/bin/lsof'],conf:[]},
  'dnf-plugins-core':{ver:'4.3.0',rel:'13.el9',repo:'baseos',inst:true,size:'35 k',summary:'Core Plugins for DNF',lic:'GPLv2+',url:'https://github.com/rpm-software-management/dnf-plugins-core',bins:[],files:['/usr/lib/python3.9/site-packages/dnf-plugins/config_manager.py'],conf:[]},
  wget:{ver:'1.21.1',rel:'7.el9',repo:'appstream',inst:false,size:'789 k',summary:'A utility for retrieving files using the HTTP or FTP protocols',lic:'GPLv3+',url:'http://www.gnu.org/software/wget/',bins:['wget'],files:['/usr/bin/wget','/etc/wgetrc'],conf:['/etc/wgetrc']},
  traceroute:{ver:'2.1.0',rel:'16.el9',repo:'baseos',inst:false,size:'60 k',summary:'Traces the route taken by packets over an IPv4/IPv6 network',lic:'GPLv2+',url:'http://traceroute.sourceforge.net',bins:['traceroute'],files:['/usr/bin/traceroute'],conf:[]},
  tmux:{ver:'3.2a',rel:'5.el9',repo:'baseos',inst:false,size:'474 k',summary:'A terminal multiplexer',lic:'ISC and BSD',url:'https://tmux.github.io/',bins:['tmux'],files:['/usr/bin/tmux'],conf:[]},
  nmap:{ver:'7.92',rel:'1.el9',repo:'appstream',inst:false,size:'5.6 M',summary:'Network exploration tool and security scanner',lic:'Nmap',url:'http://nmap.org/',bins:['nmap'],files:['/usr/bin/nmap'],conf:[]},
  git:{ver:'2.43.5',rel:'1.el9',repo:'appstream',inst:false,size:'50 k',summary:'Fast Version Control System',lic:'GPLv2',url:'https://git-scm.com/',bins:['git'],files:['/usr/bin/git'],conf:[]},
  tree:{ver:'1.8.0',rel:'10.el9',repo:'baseos',inst:false,size:'56 k',summary:'File system tree viewer',lic:'GPLv2+',url:'http://mama.indstate.edu/users/ice/tree/',bins:['tree'],files:['/usr/bin/tree'],conf:[]},
  'epel-release':{ver:'9',rel:'7.el9',repo:'extras',inst:false,size:'19 k',summary:'Extra Packages for Enterprise Linux repository configuration',lic:'GPLv2',url:'http://download.fedoraproject.org/pub/epel',bins:[],files:['/etc/yum.repos.d/epel.repo'],conf:['/etc/yum.repos.d/epel.repo']},
  htop:{ver:'3.3.0',rel:'1.el9',repo:'epel',inst:false,size:'186 k',summary:'Interactive process viewer',lic:'GPLv2',url:'https://htop.dev',bins:['htop'],files:['/usr/bin/htop'],conf:[]},
};
const PROTECTED=new Set(['bash','coreutils','systemd','sudo','dnf-plugins-core','shadow-utils','util-linux','passwd','openssh-server']);
const nevra=(n,p)=>`${n}-${p.ver}-${p.rel}.${p.arch||'x86_64'}`;
const BIN_PKG={}; for(const [n,p] of Object.entries(PKG_DB)) for(const b of p.bins) BIN_PKG[b]=n;
function repoEnabled(sim,r){ if(r==='epel') return !!sim.fs.get('/etc/yum.repos.d/epel.repo')&&!/enabled=0/.test(textOf(sim.fs.get('/etc/yum.repos.d/epel.repo'))); const f=sim.fs.get(`/etc/yum.repos.d/practice-${r}.repo`); return !f||!/enabled=0/.test(textOf(f)); }
function installPkg(sim,name){ const p={...PKG_DB[name]}; sim.pkgs.set(name,p);
  for(const b of p.bins){ const dir=(CMDS[b]&&CMDS[b].dir)||'/usr/bin'; const r=sim.fs.resolve(`${dir}/${b}`,'/',ROOT,false); if(!r.node){ const n=new Node('f',0o755,0,0,sim.fs.now()); n.bin={kind:'elf',cmd:b}; sim.fs.add(r.dir,r.name,n); } }
  if(name==='epel-release'){ const r=sim.fs.resolve('/etc/yum.repos.d/epel.repo','/',ROOT,false); const n=new Node('f',0o644,0,0,sim.fs.now()); n.data='[epel]\nname=Extra Packages for Enterprise Linux 9 - $basearch\nmetalink=https://mirrors.fedoraproject.org/metalink?repo=epel-9&arch=$basearch\nenabled=1\ngpgcheck=1\n'; sim.fs.add(r.dir,r.name,n); } }
function removePkg(sim,name){ const p=sim.pkgs.get(name); sim.pkgs.delete(name);
  for(const b of p.bins){ for(const d of ['/usr/bin','/usr/sbin']){ const r=sim.fs.resolve(`${d}/${b}`,'/',ROOT,false); if(r.node&&r.node.bin&&r.node.bin.cmd===b) sim.fs.drop(r.dir,r.name); } }
  if(name==='epel-release'){ const r=sim.fs.resolve('/etc/yum.repos.d/epel.repo','/',ROOT,false); if(r.node) sim.fs.drop(r.dir,r.name); } }
def('rpm','/usr/bin',c=>{
  const a=c.argv.slice(1), sim=c.sim; const fl=a.filter(x=>x.startsWith('-')).join('').replace(/-/g,''), args=a.filter(x=>!x.startsWith('-'));
  const P=n=>sim.pkgs.get(n);
  if(fl.includes('q')){
    if(fl.includes('a')){ c.out([...sim.pkgs].map(([n,p])=>nevra(n,p)).join('\n')+'\n'); return 0; }
    if(fl.includes('f')){ let st=0; for(const f of args){ const r=c.look(f); const abs=r.err?f:r.abs; const hit=[...sim.pkgs].find(([n,p])=>p.files.includes(abs)||p.bins.some(b=>abs===`/usr/bin/${b}`||abs===`/usr/sbin/${b}`||abs===(CMDS[b]?CMDS[b].dir+'/'+b:'')));
        if(r.err){ c.out(`error: file ${abs}: ${r.err.message}\n`); st=1; } else if(hit) c.out(nevra(hit[0],hit[1])+'\n'); else { c.out(`file ${abs} is not owned by any package\n`); st=1; } } return st; }
    let st=0; for(const n of args){ const p=P(n); if(!p){ c.out(`package ${n} is not installed\n`); st=1; continue; }
      if(fl.includes('i')){ c.out(`Name        : ${n}\nVersion     : ${p.ver}\nRelease     : ${p.rel}\nArchitecture: x86_64\nInstall Date: ${WDAY[jst(sim.base-60*DAY).getUTCDay()]} ${fmtStamp(sim.base-60*DAY)}:00 JST\nGroup       : Unspecified\nSize        : ${p.size}\nLicense     : ${p.lic}\nSignature   : RSA/SHA256, key ID 702d426d350d275d\nSource RPM  : ${n}-${p.ver}-${p.rel}.src.rpm\nURL         : ${p.url}\nSummary     : ${p.summary}\nDescription :\n${p.summary}.\n`); continue; }
      if(fl.includes('l')){ c.out([...p.files,...p.bins.map(b=>`${(CMDS[b]&&CMDS[b].dir)||'/usr/bin'}/${b}`)].filter((x,i,arr)=>arr.indexOf(x)===i).sort().join('\n')+'\n'); continue; }
      if(fl.includes('c')){ c.out(p.conf.length?p.conf.join('\n')+'\n':''); continue; }
      if(fl.includes('d')){ c.out(`/usr/share/doc/${n}/README\n`); continue; }
      c.out(nevra(n,p)+'\n'); }
    return st; }
  if(fl.includes('V')){ let st=0; for(const n of args){ const p=P(n); if(!p){ c.out(`package ${n} is not installed\n`); st=1; continue; }
      for(const f of p.conf){ const node=sim.fs.get(f), orig=sim.pristine[f]; if(!node){ c.out(`missing   c ${f}\n`); st=1; continue; } if(orig!=null&&node.data!==orig){ c.out(`S.5....T.  c ${f}\n`); st=1; } } } return st; }
  if(fl.includes('K')){ throw new Unsup('rpm -K（このドリルには .rpm ファイルがありません）'); }
  if(fl.includes('e')){ if(c.cred.uid!==0){ c.err('error: can\'t create transaction lock on /var/lib/rpm/.rpm.lock (Permission denied)\n'); return 1; }
    for(const n of args){ if(!P(n)){ c.err(`error: package ${n} is not installed\n`); return 1; } removePkg(sim,n); } return 0; }
  if(fl.includes('i')||fl.includes('U')) throw new Unsup('rpm -i / -U（.rpm ファイルからのインストール。このドリルでは dnf install を使ってください）');
  c.err('rpm: no operation specified\n'); return 1;
});
def('dnf yum','/usr/bin',c=>{
  const a=c.argv.slice(1), sim=c.sim, yes=a.includes('-y')||a.includes('--assumeyes'); const args=a.filter(x=>!x.startsWith('-'));
  const verb=args[0], names=args.slice(1), meta=dnfMeta(sim);
  const avail=n=>PKG_DB[n]&&repoEnabled(sim,PKG_DB[n].repo);
  const root=()=>{ if(c.cred.uid!==0){ c.err('Error: This command has to be run with superuser privileges (under the root user on most systems).\n'); return false; } return true; };
  switch(verb){
    case 'repolist': { const rs=[['appstream','Practice Linux 9 - AppStream'],['baseos','Practice Linux 9 - BaseOS'],['extras','Practice Linux 9 - Extras'],['epel','Extra Packages for Enterprise Linux 9 - x86_64']].filter(([r])=>repoEnabled(sim,r)&&(r!=='epel'||sim.fs.get('/etc/yum.repos.d/epel.repo')));
      c.out('repo id'.padEnd(33)+'repo name\n'+rs.map(([i,n])=>i.padEnd(33)+n).join('\n')+'\n'); return 0; }
    case 'list': { const which=names[0]==='installed'||names[0]==='available'?names.shift():null; const pat=names[0];
      const inst=[...sim.pkgs.keys()].filter(n=>!pat||n===pat), av=Object.keys(PKG_DB).filter(n=>!sim.pkgs.has(n)&&avail(n)&&(!pat||n===pat));
      if(!inst.length&&!av.length){ c.out(meta); c.err('Error: No matching Packages to list\n'); return 1; }
      let o=meta; const row=(n,p,r)=>`${(n+'.x86_64').padEnd(40)}${(p.ver+'-'+p.rel).padEnd(26)}${r}\n`;
      if(which!=='available'&&inst.length) o+='Installed Packages\n'+inst.sort().map(n=>row(n,sim.pkgs.get(n),'@'+PKG_DB[n].repo)).join('');
      if(which!=='installed'&&av.length) o+='Available Packages\n'+av.sort().map(n=>row(n,PKG_DB[n],PKG_DB[n].repo)).join('');
      c.out(o); return 0; }
    case 'info': { const n=names[0]; const p=PKG_DB[n]; if(!p||(!sim.pkgs.has(n)&&!avail(n))){ c.out(meta); c.err('Error: No matching Packages to list\n'); return 1; }
      c.out(meta+`${sim.pkgs.has(n)?'Installed':'Available'} Packages\nName         : ${n}\nVersion      : ${p.ver}\nRelease      : ${p.rel}\nArchitecture : x86_64\nSize         : ${p.size}\nSource       : ${n}-${p.ver}-${p.rel}.src.rpm\nRepository   : ${sim.pkgs.has(n)?'@System':p.repo}\nSummary      : ${p.summary}\nURL          : ${p.url}\nLicense      : ${p.lic}\nDescription  : ${p.summary}.\n\n`); return 0; }
    case 'search': { const t=(names[0]||'').toLowerCase(); const hit=Object.entries(PKG_DB).filter(([n,p])=>(sim.pkgs.has(n)||avail(n))&&(n.includes(t)||p.summary.toLowerCase().includes(t)));
      c.out(meta+(hit.length?`======================== Name ${hit.some(([n])=>n.includes(t))?'Exactly Matched':'& Summary Matched'}: ${t} ========================\n`+hit.map(([n,p])=>`${n}.x86_64 : ${p.summary}`).join('\n')+'\n':'')); if(!hit.length){ c.err(`No matches found.\n`); return 1; } return 0; }
    case 'provides': case 'whatprovides': { const q=names[0]||''; const re=globRe([...q.replace(/^\*\//,'').replace(/^\//,'')]);
      const hit=Object.entries(PKG_DB).filter(([n,p])=>(sim.pkgs.has(n)||avail(n))&&[...p.files,...p.bins.map(b=>`/usr/bin/${b}`)].some(f=>q.startsWith('*')?f.endsWith(q.slice(1)):f===q||basename(f)===q));
      if(!hit.length){ c.out(meta); c.err(`Error: No matches found. If searching for a file, try specifying the full path or using a wildcard prefix ("*/") at the beginning.\n`); return 1; }
      c.out(meta+hit.map(([n,p])=>`${nevra(n,p)} : ${p.summary}\nRepo        : ${sim.pkgs.has(n)?'@System':p.repo}\nMatched from:\nFilename    : ${[...p.files,...p.bins.map(b=>`/usr/bin/${b}`)].find(f=>q.startsWith('*')?f.endsWith(q.slice(1)):f===q||basename(f)===q)}\n`).join('\n')+'\n'); return 0; }
    case 'check-update': c.out(meta); return 0;
    case 'config-manager': { if(!root()) return 1; const en=a.includes('--set-enabled'), dis=a.includes('--set-disabled'); const r=names[0];
      if(!(en||dis)||!r) throw new Unsup('この形の dnf config-manager');
      const path=r==='epel'?'/etc/yum.repos.d/epel.repo':`/etc/yum.repos.d/practice-${r}.repo`; const f=sim.fs.get(path); if(!f){ c.err(`Error: No matching repo to modify: ${r}.\n`); return 1; }
      f.data=f.data.replace(/enabled=\d/,'enabled='+(en?1:0)); return 0; }
    case 'install': case 'remove': case 'erase': { if(!root()) return 1;
      const pre=c.cnode&&c.cnode.pre&&c.cnode.pre.dnf; if(!yes&&!(pre&&pre.ok)){ if(pre&&pre.ok===false){ c.out('Operation aborted.\n'); return 1; } }
      const plan=dnfPlan(sim,verb,names);
      if(plan.err){ c.out(plan.out||''); c.err(plan.err); return plan.rc??1; }
      if(!plan.list.length){ c.out(plan.out+'Dependencies resolved.\nNothing to do.\nComplete!\n'); return 0; }
      if(yes||!pre) c.out(plan.out+plan.table);
      if(verb==='install') c.out('Downloading Packages:\n'+plan.list.map(n=>`${(nevra(n,PKG_DB[n])+'.rpm').padEnd(48)}2.1 MB/s | ${PKG_DB[n].size.replace(' ',' ')}B     00:00    `).join('\n')+'\n');
      c.out(`Running transaction check\nTransaction check succeeded.\nRunning transaction test\nTransaction test succeeded.\nRunning transaction\n  Preparing        :                                                        1/1 \n`+
        plan.list.map((n,i)=>`  ${verb==='install'?'Installing':'Erasing   '}       : ${nevra(n,PKG_DB[n]).padEnd(55)}${i+1}/${plan.list.length} `).join('\n')+'\n'+
        plan.list.map((n,i)=>`  Verifying        : ${nevra(n,PKG_DB[n]).padEnd(55)}${i+1}/${plan.list.length} `).join('\n')+`\n\n${verb==='install'?'Installed':'Removed'}:\n`+plan.list.map(n=>'  '+nevra(n,PKG_DB[n])).join('\n')+'\n\nComplete!\n');
      for(const n of plan.list) verb==='install'?installPkg(sim,n):removePkg(sim,n);
      const lg=sim.fs.get('/var/log/dnf.log'); if(lg) lg.data+=`${new Date(c.fs.now()).toISOString().slice(0,19)}+0900 DDEBUG Command: dnf ${a.join(' ')}\n`;
      (sim.dnfHist=sim.dnfHist||[]).push({cmd:a.join(' '),t:c.fs.now(),act:verb==='install'?'Install':'Removed',n:plan.list.length});
      return 0; }
    /* 新しい操作ほど上。1 番はインストール時の記録 */
    case 'history': { const rows=[{cmd:'',t:sim.base-60*DAY,act:'Install',n:412,ee:true},...(sim.dnfHist||[])].map((h,i)=>`${String(i+1).padStart(6)} | ${h.cmd.slice(0,24).padEnd(24)} | ${fmtStamp(h.t)} | ${h.act.padEnd(14)} | ${String(h.n).padStart(4)}${h.ee?' EE':''}`).reverse();
      c.out('ID     | Command line             | Date and time    | Action(s)      | Altered\n-------------------------------------------------------------------------------\n'+rows.join('\n')+'\n'); return 0; }
    default: throw new Unsup(`dnf ${verb||''}`);
  }
});
/* 「Last metadata expiration check」の行。日時は C ロケールの日付の形（曜日 月 日 時:分:秒 年） */
function dnfMeta(sim){ const d=jst(sim.fs.now()-754000); return `Last metadata expiration check: 0:12:34 ago on ${WDAY[d.getUTCDay()]} ${MON[d.getUTCMonth()]} ${String(d.getUTCDate()).padStart(2)} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())} ${d.getUTCFullYear()}.\n`; }
/* dnf の install / remove で扱うパッケージと、確認の前に出す表 */
function dnfPlan(sim,verb,names){
  const out=dnfMeta(sim);
  const list=[]; let msg='';
  if(verb==='install'){ for(const n of names){ const p=PKG_DB[n]; if(!p||!repoEnabled(sim,p.repo)||(p.repo==='epel'&&!sim.fs.get('/etc/yum.repos.d/epel.repo'))){ return {out:out+`No match for argument: ${n}\n`,err:`Error: Unable to find a match: ${n}\n`}; }
      if(sim.pkgs.has(n)){ msg+=`Package ${nevra(n,p)} is already installed.\n`; continue; } list.push(n); } }
  else { for(const n of names){ if(!sim.pkgs.has(n)) return {out:`No match for argument: ${n}\nDependencies resolved.\nNothing to do.\nComplete!\n`,err:'No packages marked for removal.\n',rc:0};
      if(PROTECTED.has(n)) return {out,err:`Error: \n Problem: The operation would result in removing the following protected packages: ${n}\n`}; list.push(n); } }
  if(!list.length) return {out:out+msg,list};
  const sz=list.map(n=>PKG_DB[n].size);
  const table=`Dependencies resolved.\n${'='.repeat(80)}\n Package           Architecture   Version                 Repository       Size\n${'='.repeat(80)}\n${verb==='install'?'Installing':'Removing'}:\n`+
    list.map(n=>` ${n.padEnd(17)} x86_64         ${(PKG_DB[n].ver+'-'+PKG_DB[n].rel).padEnd(23)} ${(verb==='install'?PKG_DB[n].repo:'@'+PKG_DB[n].repo).padEnd(14)} ${PKG_DB[n].size.padStart(6)}`).join('\n')+
    `\n\nTransaction Summary\n${'='.repeat(80)}\n${verb==='install'?'Install':'Remove '}  ${list.length} Package${list.length>1?'s':''}\n\n`+(verb==='install'?`Total download size: ${sz.join(' + ')}\nInstalled size: ${sz.join(' + ')}\n`:`Freed space: ${sz.join(' + ')}\n`);
  return {out:out+msg,list,table};
}

/* ---- プロセスと状態の表示 ---- */
function upText(sim){ const m=Math.floor((sim.fs.now()-(sim.base-3*3600000))/60000); return m>=60?`${Math.floor(m/60)}:${pad2(m%60)}`:`${m} min`; }
const loadAvg=sim=>sim.extra.some(x=>+x.cpu>50)?'1.02, 0.84, 0.41':'0.00, 0.01, 0.05';
const clock=sim=>{ const d=jst(sim.fs.now()); return `${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}`; };
def('uptime','/usr/bin',c=>{ const sim=c.sim; const n=sim.shells.length; c.out(` ${clock(sim)} up  ${upText(sim)},  1 user,  load average: ${loadAvg(sim)}\n`); });
def('w','/usr/bin',c=>{ const sim=c.sim, d=jst(sim.loginAt);
  c.out(` ${clock(sim)} up  ${upText(sim)},  1 user,  load average: ${loadAvg(sim)}\nUSER     TTY        LOGIN@   IDLE   JCPU   PCPU WHAT\nstudent  pts/0     ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}    0.00s  0.03s  0.00s w\n`); });
def('last','/usr/bin',c=>{ const sim=c.sim, t=x=>{ const d=jst(x); return `${WDAY[d.getUTCDay()]} ${MON[d.getUTCMonth()]} ${String(d.getUTCDate()).padStart(2)} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`; }, boot=sim.base-3*3600000;
  c.out(`student  pts/0        192.168.10.1     ${t(sim.loginAt)}   still logged in\nreboot   system boot  5.14.0-427.el9.x ${t(boot)}   still running\nstudent  pts/0        192.168.10.1     ${t(boot-20*3600000)} - ${t(boot-19*3600000).slice(-5)}  (01:00)\nreboot   system boot  5.14.0-427.el9.x ${t(boot-21*3600000)} - ${t(boot-3600000).slice(-5)}  (20:00)\n\nwtmp begins ${atStamp(boot-30*DAY)}\n`); });
def('top','/usr/bin',c=>{
  const sim=c.sim, P=sim.procList(c.sh).filter(p=>!p.transient), batch=c.argv.includes('-b');
  if(!batch) sim.note('% top は画面を更新し続けます（実機では q で終了）。このドリルでは 1 回分だけを表示しました（top -b -n 1 と同じ）');
  const run=P.filter(p=>/^R/.test(p.stat)).length+1;
  const sorted=P.slice().sort((x,y)=>(+y.cpu)-(+x.cpu)||x.pid-y.pid);
  c.out(`top - ${clock(sim)} up  ${upText(sim)},  1 user,  load average: ${loadAvg(sim)}\nTasks: ${P.length+1} total,   ${run} running, ${P.length+1-run} sleeping,   0 stopped,   0 zombie\n%Cpu(s): ${sim.extra.some(x=>+x.cpu>50)?' 49.8 us,  0.3 sy,  0.0 ni, 49.9 id':'  0.3 us,  0.2 sy,  0.0 ni, 99.5 id'},  0.0 wa,  0.0 hi,  0.0 si,  0.0 st\nMiB Mem :   3676.1 total,   2682.4 free,    612.3 used,    610.3 buff/cache\nMiB Swap: ${(sim.swaps.reduce((s,x)=>s+x.size,0)/1024).toFixed(1).padStart(8)} total, ${(sim.swaps.reduce((s,x)=>s+x.size,0)/1024).toFixed(1).padStart(8)} free,      0.0 used.   3063.7 avail Mem \n\n    PID USER      PR  NI    VIRT    RES    SHR S  %CPU  %MEM     TIME+ COMMAND\n`+
    sorted.slice(0,15).map(p=>`${String(p.pid).padStart(7)} ${sim.uname(p.uid).slice(0,8).padEnd(8)}  20   ${String(p.nice||0).padStart(2)} ${String(p.vsz).padStart(7)} ${String(p.rss).padStart(6)} ${String(Math.floor(p.rss*0.6)).padStart(6)} ${p.stat[0]} ${p.cpu.padStart(5)} ${p.mem.padStart(5)}   0:00.${pad2(p.pid%60)} ${p.name}`).join('\n')+'\n');
});
def('pstree','/usr/bin',c=>{
  const sim=c.sim, P=sim.procList(c.sh), kids=new Map(); for(const p of P){ if(p.pid===1) continue; (kids.get(p.ppid)||kids.set(p.ppid,[]).get(p.ppid)).push(p); }
  const showPid=c.argv.includes('-p'), nm=p=>p.name+(showPid?`(${p.pid})`:'');
  const lines=[]; const walk=(p,prefix)=>{ const ks=(kids.get(p.pid)||[]).filter(k=>k.pid!==2&&k.ppid!==2);
    const groups=[]; for(const k of ks){ const label=nm(k); const g=!showPid&&groups.find(x=>x.label===label&&!(kids.get(k.pid)||[]).length&&!(kids.get(x.items[0].pid)||[]).length); if(g){ g.items.push(k); } else groups.push({label,items:[k]}); }
    return groups.map(g=>({text:g.items.length>1?`${g.items.length}*[${g.label}]`:g.label,proc:g.items[0]})); };
  const render=(p,label,indent)=>{ const ch=walk(p); if(!ch.length) return [label];
    const out=[]; ch.forEach((x,i)=>{ const sub=render(x.proc,x.text,indent+label.length+1); const first=i===0, last=i===ch.length-1;
      const conn=ch.length===1?'───':first?'─┬─':last?' └─':' ├─';
      sub.forEach((s,j)=>{ if(j===0) out.push((first?label:' '.repeat(label.length))+conn+s); else out.push(' '.repeat(label.length)+(last?'   ':' │ ')+s); }); });
    return out; };
  c.out(render(P.find(p=>p.pid===1),'systemd'+(showPid?'(1)':''),0).join('\n')+'\n');
});
def('killall','/usr/bin',c=>{
  const a=c.argv.slice(1), sim=c.sim; let sig=15; const names=[];
  for(const x of a){ if(/^-\d+$/.test(x)) sig=+x.slice(1); else if(/^-[A-Z]+$/.test(x)) sig=SIGS[x.slice(1).replace(/^SIG/,'')]??15; else names.push(x); }
  if(!names.length){ c.err('Usage: killall [OPTION]... [--] NAME...\n'); return 1; }
  let st=0; for(const n of names){ const ps=sim.procList(c.sh).filter(p=>!p.transient&&p.name===n);
    if(!ps.length){ c.err(`${n}: no process found\n`); st=1; continue; }
    for(const p of ps){ const r=sim.signal(p.pid,sig,c.cred); if(r){ c.err(`${n}(${p.pid}): ${r}\n`); st=1; } } }
  return st;
});
def('nohup','/usr/bin',c=>{
  const a=c.argv.slice(1); if(!a.length){ c.err("nohup: missing operand\nTry 'nohup --help' for more information.\n"); return 125; }
  let io=c.io;
  if(c.io.stdout.tty){ let s; try{ s=c.sim.openWrite('nohup.out',c.sh,true); }catch(e){ s=c.sim.openWrite(joinP(c.sh.get('HOME'),'nohup.out'),c.sh,true); }
    c.err("nohup: ignoring input and appending output to 'nohup.out'\n"); io={stdin:'',stdout:s,stderr:c.io.stderr.tty?s:c.io.stderr}; }
  return c.sim.runArgv(a,c.sh,io,[],null,true);
});
def('nice','/usr/bin',c=>{
  const a=c.argv.slice(1); let n=10, i=0;
  if(a[0]==='-n'){ n=parseInt(a[1],10); i=2; } else if(/^-\d+$/.test(a[0]||'')){ n=+a[0].slice(1); i=1; } else if(/^--?\d+$/.test(a[0]||'')){ n=-(+a[0].replace(/^--/,'')); i=1; }
  if(i>=a.length){ c.out((c.sh.nice||0)+'\n'); return 0; }
  if(n<0&&c.cred.uid!==0) c.err('nice: cannot set niceness: Permission denied\n');
  const sub=c.sh.fork(); sub.nice=Math.max(-20,Math.min(19,(c.sh.nice||0)+(n<0&&c.cred.uid!==0?0:n)));
  return c.sim.runArgv(a.slice(i),sub,c.io,[],null,true);
});
def('renice','/usr/bin',c=>{
  const a=c.argv.slice(1), sim=c.sim; let n=null; const pids=[];
  for(let i=0;i<a.length;i++){ const x=a[i]; if(x==='-n'){ n=parseInt(a[++i],10); continue; } if(x==='-p') continue; if(/^-?\d+$/.test(x)&&n==null){ n=+x; continue; } if(/^\d+$/.test(x)) pids.push(+x); }
  if(n==null||!pids.length){ c.err('renice: bad priority value\n'); return 1; }
  let st=0; for(const pid of pids){ const p=sim.procList(c.sh).find(x=>x.pid===pid&&!x.transient);
    if(!p){ c.err(`renice: failed to get priority for ${pid} (process ID): No such process\n`); st=1; continue; }
    const old=p.extra?p.extra.nice||0:0;
    if(c.cred.uid!==0&&(p.uid!==c.cred.uid||n<old)){ c.err(`renice: failed to set priority for ${pid} (process ID): Permission denied\n`); st=1; continue; }
    if(p.extra) p.extra.nice=n; c.out(`${pid} (process ID) old priority ${old}, new priority ${n}\n`); }
  return st;
});
/* locate は updatedb が作った一覧から探す。作った後のファイルは、updatedb し直すまで見つからない */
def('locate','/usr/bin',c=>{
  const a=c.argv.slice(1), sim=c.sim; const ci=a.includes('-i'), cnt=a.includes('-c'), base=a.includes('-b'); const pats=a.filter(x=>!x.startsWith('-'));
  if(!pats.length){ c.err('locate: no pattern to search for specified\n'); return 1; }
  const res=sim.locatedb.filter(p=>pats.some(pt=>{ const t=base?basename(p):p, s=ci?t.toLowerCase():t, q=ci?pt.toLowerCase():pt;
      if(/[*?[]/.test(q)){ return new RegExp(globRe([...q]).source.replace(/\[\^\/\]\*/g,'.*').replace(/\[\^\/\]/g,'.')).test(s); } return s.includes(q); }))
    .filter(p=>{ try{ return !!sim.fs.resolve(p,'/',c.cred,false).node; }catch(e){ return false; } });
  if(cnt){ c.out(res.length+'\n'); return res.length?0:1; }
  c.out(res.length?res.join('\n')+'\n':''); return res.length?0:1;
});
def('updatedb','/usr/bin',c=>{ if(c.cred.uid!==0){ c.err("updatedb: can not open a temporary file for `/var/lib/mlocate/mlocate.db'\n"); return 1; } c.sim.locatedb=c.sim.buildLocate(); });
def('hexdump','/usr/bin',c=>{
  const a=c.argv.slice(1), C=a.includes('-C'), files=a.filter(x=>!x.startsWith('-'));
  let t=''; const st=eachInput(c,files,(f,e)=>`hexdump: ${f}: ${e.message}`,x=>{ t+=x; }); if(st&&!t) return 1;
  const b=new TextEncoder().encode(t); const out=[];
  if(C){ for(let o=0;o<b.length;o+=16){ const row=[...b.slice(o,o+16)]; const hx=row.map(x=>x.toString(16).padStart(2,'0'));
      out.push(o.toString(16).padStart(8,'0')+'  '+(hx.slice(0,8).join(' ')).padEnd(23)+'  '+(hx.slice(8).join(' ')).padEnd(23)+'  |'+row.map(x=>x>=32&&x<127?String.fromCharCode(x):'.').join('')+'|'); }
    out.push(b.length.toString(16).padStart(8,'0')); }
  else { for(let o=0;o<b.length;o+=16){ const w=[]; for(let k=o;k<Math.min(o+16,b.length);k+=2) w.push(((b[k+1]||0)<<8|b[k]).toString(16).padStart(4,'0')); out.push(o.toString(16).padStart(7,'0')+' '+w.join(' ')); } out.push(b.length.toString(16).padStart(7,'0')); }
  c.out(out.join('\n')+'\n'); return 0;
});
/* ---- アカウントの追加の操作 ---- */
def('chage','/usr/bin',c=>{
  const a=c.argv.slice(1), sim=c.sim; const user=a.filter(x=>!x.startsWith('-')&&!/^-?\d/.test(x)).pop(); const me=sim.uname(c.cred.uid);
  if(!user){ c.err('Usage: chage [options] LOGIN\n'); return 2; }
  if(!sim.user(user)){ c.err(`chage: user '${user}' does not exist in /etc/passwd\n`); return 1; }
  const f=sim.shadowOf(user).split(':'), dfmt=d=>{ if(d===''||d==null) return 'never'; const x=new Date(+d*DAY); return `${MON[x.getUTCMonth()]} ${pad2(x.getUTCDate())}, ${x.getUTCFullYear()}`; };
  if(a.includes('-l')){ if(c.cred.uid!==0&&user!==me){ c.err('chage: Permission denied.\n'); return 1; }
    const last=f[2]==='0'?'password must be changed':dfmt(f[2]), exp=f[4]&&f[4]!=='99999'&&f[2]?dfmt(+f[2]+(+f[4])):'never', inact=f[6]?dfmt(+f[2]+(+f[4])+(+f[6])):'never';
    c.out(`Last password change\t\t\t\t\t: ${last}\nPassword expires\t\t\t\t\t: ${f[2]==='0'?'password must be changed':exp}\nPassword inactive\t\t\t\t\t: ${f[2]==='0'?'password must be changed':inact}\nAccount expires\t\t\t\t\t\t: ${f[7]?dfmt(f[7]):'never'}\nMinimum number of days between password change\t\t: ${f[3]||0}\nMaximum number of days between password change\t\t: ${f[4]||99999}\nNumber of days of warning before password expires\t: ${f[5]||7}\n`); return 0; }
  if(c.cred.uid!==0){ c.err('chage: Permission denied.\n'); return 1; }
  const set=(i,v)=>{ sim.setEtc('shadow',sim.etc('shadow').map(l=>{ const g=l.split(':'); if(g[0]===user){ while(g.length<9) g.push(''); g[i]=v; } return g.join(':'); })); };
  for(let i=0;i<a.length;i++){ const x=a[i], v=a[i+1];
    if(x==='-M'){ set(4,v); i++; } else if(x==='-m'){ set(3,v); i++; } else if(x==='-W'){ set(5,v); i++; } else if(x==='-I'){ set(6,v==='-1'?'':v); i++; }
    else if(x==='-d'){ set(2,/^\d{4}-/.test(v)?String(Math.floor(Date.parse(v)/DAY)):v); i++; } else if(x==='-E'){ set(7,v==='-1'?'':/^\d{4}-/.test(v)?String(Math.floor(Date.parse(v)/DAY)):v); i++; } }
  return 0;
});
def('groupmod','/usr/sbin',c=>{
  const a=c.argv.slice(1), sim=c.sim; if(c.cred.uid!==0){ c.err('groupmod: Permission denied.\ngroupmod: cannot lock /etc/group; try again later.\n'); return 1; }
  let nn=null, gid=null; const name=a.filter((x,i)=>!x.startsWith('-')&&!['-n','-g'].includes(a[i-1])).pop();
  for(let i=0;i<a.length;i++){ if(a[i]==='-n') nn=a[++i]; else if(a[i]==='-g') gid=a[++i]; }
  if(!name||!sim.group(name)){ c.err(`groupmod: group '${name}' does not exist\n`); return 6; }
  if(nn&&sim.group(nn)){ c.err(`groupmod: group '${nn}' already exists\n`); return 9; }
  if(gid&&sim.groups().some(g=>g.gid===+gid)){ c.err(`groupmod: GID '${gid}' already exists\n`); return 4; }
  sim.setEtc('group',sim.etc('group').map(l=>{ const f=l.split(':'); if(f[0]===name){ if(nn) f[0]=nn; if(gid) f[2]=gid; } return f.join(':'); }));
  if(gid){ const old=sim.group(nn||name); sim.setEtc('passwd',sim.etc('passwd')); }
  return 0;
});
B('ulimit',c=>{
  const a=c.argv.slice(1), sh=c.sh; sh.limits=sh.limits||{n:'1024',u:'14605',f:'unlimited',c:'0',s:'8192',v:'unlimited'};
  if(a[0]==='-a'){ const L=sh.limits; c.out(`core file size              (blocks, -c) ${L.c}\ndata seg size               (kbytes, -d) unlimited\nscheduling priority                 (-e) 0\nfile size                   (blocks, -f) ${L.f}\npending signals                     (-i) 14605\nmax locked memory           (kbytes, -l) 8192\nmax memory size             (kbytes, -m) unlimited\nopen files                          (-n) ${L.n}\npipe size                (512 bytes, -p) 8\nPOSIX message queues         (bytes, -q) 819200\nreal-time priority                  (-r) 0\nstack size                  (kbytes, -s) ${L.s}\ncpu time                   (seconds, -t) unlimited\nmax user processes                  (-u) ${L.u}\nvirtual memory              (kbytes, -v) ${L.v}\nfile locks                          (-x) unlimited\n`); return 0; }
  let k='f', v=null; for(const x of a){ if(/^-[HS]?[a-zA-Z]$/.test(x)) k=x.slice(-1); else v=x; }
  if(!(k in sh.limits)){ c.err(`bash: ulimit: -${k}: invalid option\n`); return 2; }
  if(v==null){ c.out(sh.limits[k]+'\n'); return 0; }
  if(c.cred.uid!==0&&v!=='unlimited'&&sh.limits[k]!=='unlimited'&&+v>+sh.limits[k]){ c.err(`bash: ulimit: ${k==='n'?'open files':'value'}: cannot modify limit: Operation not permitted\n`); return 1; }
  sh.limits[k]=v; return 0;
});

/* ---- 時刻とロケール ---- */
const ZONES={'Asia/Tokyo':[9,'JST'],'UTC':[0,'UTC'],'Etc/UTC':[0,'UTC'],'America/New_York':[-5,'EST'],'Europe/London':[0,'GMT'],'Asia/Shanghai':[8,'CST'],'Asia/Seoul':[9,'KST'],'Australia/Sydney':[11,'AEDT']};
const zoneOf=(sim,sh,av)=>{ const t=(av||[]).find(([k])=>k==='TZ'), tz=t?t[1]:sh&&sh.get('TZ'); return ZONES[tz]?tz:sim.tz; };   // TZ=UTC date のような一時的な指定も見る
const stampZ=(t,z,{sec=true,zone=true}={})=>{ const [off,ab]=ZONES[z]; const d=new Date(t+off*3600000); return `${WDAY[d.getUTCDay()]} ${d.getUTCFullYear()}-${pad2(d.getUTCMonth()+1)}-${pad2(d.getUTCDate())} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}${sec?':'+pad2(d.getUTCSeconds()):''}${zone?' '+ab:''}`; };
def('date','/usr/bin',c=>{
  const a=c.argv.slice(1), sim=c.sim; let z=zoneOf(sim,c.sh,c.av); const fmt=a.find(x=>x.startsWith('+'));
  for(const x of a){ if(x==='-u'||x==='--utc') z='UTC'; else if(x.startsWith('+')){} else if(x==='-s'||x.startsWith('--set')){ if(c.cred.uid!==0){ c.err('date: cannot set date: Operation not permitted\n'); return 1; } throw new Unsup('時刻の設定（実機では timedatectl set-time を使うこともできます）'); } else throw new Unsup('date の日付指定（-d など）'); }
  const [off,ab]=ZONES[z]; const d=new Date(c.fs.now()+off*3600000);
  const F={Y:d.getUTCFullYear(),m:pad2(d.getUTCMonth()+1),d:pad2(d.getUTCDate()),e:String(d.getUTCDate()).padStart(2),H:pad2(d.getUTCHours()),M:pad2(d.getUTCMinutes()),S:pad2(d.getUTCSeconds()),a:WDAY[d.getUTCDay()],b:MON[d.getUTCMonth()],y:pad2(d.getUTCFullYear()%100),Z:ab,z:(off<0?'-':'+')+pad2(Math.abs(off))+'00',s:Math.floor(c.fs.now()/1000),'%':'%',n:'\n',j:String(Math.floor((Date.UTC(d.getUTCFullYear(),d.getUTCMonth(),d.getUTCDate())-Date.UTC(d.getUTCFullYear(),0,1))/DAY)+1).padStart(3,'0')};
  F.F=`${F.Y}-${F.m}-${F.d}`; F.T=`${F.H}:${F.M}:${F.S}`;
  c.out((fmt?fmt.slice(1).replace(/%([A-Za-z%])/g,(m,k)=>F[k]!=null?F[k]:m):`${F.a} ${F.b} ${F.e} ${F.T} ${ab} ${F.Y}`)+'\n');
});
def('timedatectl','/usr/bin',c=>{
  const a=c.argv.slice(1), sim=c.sim, verb=a[0]||'status';
  if(verb==='status'){ const [off,ab]=ZONES[sim.tz]; c.out(`               Local time: ${stampZ(c.fs.now(),sim.tz)}\n           Universal time: ${stampZ(c.fs.now(),'UTC')}\n                 RTC time: ${stampZ(c.fs.now(),'UTC',{zone:false})}\n                Time zone: ${sim.tz} (${ab}, ${(off<0?'-':'+')+pad2(Math.abs(off))}00)\nSystem clock synchronized: ${sim.svcs.chronyd.active?'yes':'no'}\n              NTP service: ${sim.svcs.chronyd.active?'active':'inactive'}\n          RTC in local TZ: no\n`); return 0; }
  if(verb==='list-timezones'){ c.out(Object.keys(ZONES).filter(z=>z!=='Etc/UTC').sort().join('\n')+'\n'); sim.note('% 実機ではすべてのタイムゾーン（数百件）が表示されます。このドリルでは一部だけです'); return 0; }
  if(c.cred.uid!==0){ c.err(`Failed to set ${verb==='set-ntp'?'ntp':verb==='set-timezone'?'time zone':'time'}: Interactive authentication required.\n`); return 1; }
  if(verb==='set-timezone'){ const z=a[1]; if(!ZONES[z]){ c.err(`Failed to set time zone: Invalid or not installed time zone '${z}'\n`); return 1; } sim.tz=z;
    const r=sim.fs.resolve('/etc/localtime','/',ROOT,false); if(r.node) sim.fs.drop(r.dir,r.name); const n=new Node('l',0o777,0,0,c.fs.now()); n.target='../usr/share/zoneinfo/'+z; sim.fs.add(r.dir,r.name,n); return 0; }
  if(verb==='set-ntp'){ sim.setActive('chronyd',/^(true|yes|1|on)$/.test(a[1]||'')); return 0; }
  throw new Unsup(`timedatectl ${verb}`);
});
def('hwclock','/usr/sbin',c=>{ if(c.cred.uid!==0){ c.err('hwclock: Cannot access the Hardware Clock via any known method.\nhwclock: Use the --verbose option to see the details of our search for an access method.\n'); return 1; }
  if(c.argv.some(x=>/^--(systohc|hctosys)|^-[ws]$/.test(x))) return 0;
  const [off]=ZONES[c.sim.tz], d=new Date(c.fs.now()+off*3600000); c.out(`${d.getUTCFullYear()}-${pad2(d.getUTCMonth()+1)}-${pad2(d.getUTCDate())} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}.412356${(off<0?'-':'+')+pad2(Math.abs(off))}:00\n`); });
def('chronyc','/usr/bin',c=>{ const v=c.argv[1]||'tracking', on=c.sim.svcs.chronyd.active;
  if(!on){ c.err('506 Cannot talk to daemon\n'); return 1; }
  if(v==='sources'){ c.out('MS Name/IP address         Stratum Poll Reach LastRx Last sample               \n===============================================================================\n^* gw.example.lan                2   6   377    23   +12us[  +15us] +/-  610us\n'); return 0; }
  if(v==='tracking'){ c.out('Reference ID    : C0A80A01 (gw.example.lan)\nStratum         : 3\nRef time (UTC)  : '+stampZ(c.fs.now()-60000,'UTC',{zone:false})+'\nSystem time     : 0.000012034 seconds fast of NTP time\nLast offset     : +0.000015021 seconds\nRMS offset      : 0.000021308 seconds\nFrequency       : 7.123 ppm slow\nLeap status     : Normal\n'); return 0; }
  throw new Unsup(`chronyc ${v}`); });
const LOCALES=['C.utf8','POSIX','en_US.utf8','ja_JP.utf8'];
def('localectl','/usr/bin',c=>{ const a=c.argv.slice(1), sim=c.sim, v=a[0]||'status';
  if(v==='status'){ c.out(`System Locale: LANG=${sim.locale}\n    VC Keymap: us\n   X11 Layout: us\n`); return 0; }
  if(v==='list-locales'){ c.out(['C.UTF-8','en_US.UTF-8','ja_JP.UTF-8'].join('\n')+'\n'); return 0; }
  if(v==='set-locale'){ if(c.cred.uid!==0){ c.err('Failed to issue method call: Interactive authentication required.\n'); return 1; } const m=/^LANG=(.+)$/.exec(a[1]||''); if(!m){ c.err('Failed to issue method call: Invalid locale data.\n'); return 1; }
    sim.locale=m[1]; const r=sim.fs.resolve('/etc/locale.conf','/',ROOT,false); const n=r.node||(()=>{ const x=new Node('f',0o644,0,0,c.fs.now()); sim.fs.add(r.dir,r.name,x); return x; })(); n.data=`LANG=${m[1]}\n`; return 0; }
  throw new Unsup(`localectl ${v}`); });
def('locale','/usr/bin',c=>{ if(c.argv.includes('-a')){ c.out(LOCALES.join('\n')+'\n'); return 0; }
  const L=c.sh.get('LANG')||'C.UTF-8', A=c.sh.get('LC_ALL'), k=['LC_CTYPE','LC_NUMERIC','LC_TIME','LC_COLLATE','LC_MONETARY','LC_MESSAGES','LC_PAPER','LC_NAME','LC_ADDRESS','LC_TELEPHONE','LC_MEASUREMENT','LC_IDENTIFICATION'];
  c.out(`LANG=${L}\nLANGUAGE=\n`+k.map(x=>{ const v=c.sh.get(x); return v&&!A?`${x}=${v}`:`${x}="${A||L}"`; }).join('\n')+`\nLC_ALL=${A}\n`); });
/* iconv：文字コードの変換。日本語の文字は、UTF-8 以外に変換すると、そのままでは読めない並びになる */
const ENC=n=>{ const u=(n||'').toUpperCase().replace(/[-_]/g,''); return {UTF8:'UTF-8',SJIS:'SHIFT_JIS',SHIFTJIS:'SHIFT_JIS',CP932:'CP932',EUCJP:'EUC-JP',ISO2022JP:'ISO-2022-JP',UTF16:'UTF-16',UTF16LE:'UTF-16LE',ASCII:'ASCII',ISO88591:'ISO-8859-1',LATIN1:'ISO-8859-1'}[u]||null; };
def('iconv','/usr/bin',c=>{
  const a=c.argv.slice(1); if(a[0]==='-l'){ c.out('ASCII, ISO-8859-1, UTF-8, UTF-16, UTF-16LE, EUC-JP, SHIFT_JIS, CP932, ISO-2022-JP\n'); return 0; }
  let from=null, to=null, out=null; const files=[];
  for(let i=0;i<a.length;i++){ const x=a[i]; if(x==='-f') from=a[++i]; else if(x==='-t') to=a[++i]; else if(x==='-o') out=a[++i]; else if(x.startsWith('--from-code=')) from=x.slice(12); else if(x.startsWith('--to-code=')) to=x.slice(10); else files.push(x); }
  const F=ENC(from||'UTF-8'), T=ENC(to||'UTF-8');
  if(!F){ c.err(`iconv: conversion from \`${from}' is not supported\nTry \`iconv --help' or \`iconv --usage' for more information.\n`); return 1; }
  if(!T){ c.err(`iconv: conversion to \`${to}' is not supported\nTry \`iconv --help' or \`iconv --usage' for more information.\n`); return 1; }
  let res='', st=0;
  for(const f of files.length?files:['-']){ let node=null, text;
    if(f==='-') text=c.stdin(); else { const r=c.look(f); if(r.err){ c.err(`iconv: cannot open input file \`${f}': ${r.err.message}\n`); return 1; } node=r.node; text=null; }
    const cur=node&&node.bin&&node.bin.kind==='enc'?node.bin.enc:'UTF-8', inner=node?(node.bin&&node.bin.kind==='enc'?node.bin.inner.data:textOf(node)):text;
    if(cur!==F&&!(/^[\x00-\x7f]*$/.test(inner)&&F!=='UTF-16'&&cur!=='UTF-16')){ c.err(`iconv: illegal input sequence at position ${[...inner].findIndex(ch=>ch.charCodeAt(0)>127)}\n`); return 1; }
    if(T!=='UTF-8'&&!/^[\x00-\x7f]*$/.test(inner)&&['ASCII','ISO-8859-1'].includes(T)){ c.err(`iconv: illegal input sequence at position ${[...inner].findIndex(ch=>ch.charCodeAt(0)>127)}\n`); return 1; }
    res+=inner; }
  const ascii=/^[\x00-\x7f]*$/.test(res)&&T!=='UTF-16'&&T!=='UTF-16LE';
  const sink=out?c.sim.openWrite(out,c.sh,false):c.io.stdout;
  if(T==='UTF-8'||ascii){ sink.write(res); return 0; }
  if(sink.node){ sink.node.data=''; sink.node.bin={kind:'enc',enc:T,inner:{kind:'text',data:res}}; return 0; }
  sink.write(textOf({type:'f',bin:{kind:'enc',enc:T,inner:{kind:'text',data:res}}})); return 0;
});
def('hostnamectl','/usr/bin',c=>{ const a=c.argv.slice(1), sim=c.sim, v=a[0]||'status';
  if(v==='status'){ c.out(` Static hostname: ${sim.hostname}\n       Icon name: computer-vm\n         Chassis: vm\n      Machine ID: 4f3c2a1b0e9d8c7b6a5f4e3d2c1b0a99\n         Boot ID: 7c1e0b2f4a5d4c6e9f8a1b2c3d4e5f60\n  Virtualization: kvm\nOperating System: Practice Linux 9.4\n          Kernel: Linux 5.14.0-427.el9.x86_64\n    Architecture: x86-64\n Hardware Vendor: QEMU\n  Hardware Model: Standard PC _Q35 + ICH9, 2009_\n`); return 0; }
  if(v==='set-hostname'||v==='hostname'&&a[1]){ if(c.cred.uid!==0){ c.err('Could not set static hostname: Interactive authentication required.\n'); return 1; }
    const n=a[1]; if(!n||!/^[A-Za-z0-9][A-Za-z0-9.-]*$/.test(n)){ c.err(`Invalid static hostname '${n}'\n`); return 1; }
    sim.hostname=n; const f=sim.fs.get('/etc/hostname'); if(f) f.data=n+'\n'; c.sh.set('HOSTNAME',n); return 0; }
  if(v==='hostname'){ c.out(sim.hostname+'\n'); return 0; }
  throw new Unsup(`hostnamectl ${v}`); });
def('hostname','/usr/bin',c=>{ const a=c.argv.slice(1), sim=c.sim;
  if(a[0]==='-I'){ c.out(myAddrs(sim).filter(x=>x!=='127.0.0.1').join(' ')+' \n'); return 0; } if(a[0]==='-f'){ c.out(sim.hostname.includes('.')?sim.hostname+'\n':sim.hostname+'\n'); return 0; }
  if(a[0]&&!a[0].startsWith('-')){ if(c.cred.uid!==0){ c.err('hostname: you must be root to change the host name\n'); return 1; } sim.hostname=a[0]; sim.note('% hostname での変更は一時的で、再起動すると /etc/hostname の名前に戻ります（恒久的に変えるのは hostnamectl set-hostname）'); return 0; }
  c.out(sim.hostname+'\n'); });
def('uname','/usr/bin',c=>{ const a=c.argv.slice(1).join(''), K='5.14.0-427.el9.x86_64', H=c.sim.hostname;
  if(a.includes('a')){ c.out(`Linux ${H} ${K} #1 SMP PREEMPT_DYNAMIC Fri Oct 10 10:00:00 UTC 2026 x86_64 x86_64 x86_64 GNU/Linux\n`); return 0; }
  const parts=[]; if(!a||a.includes('s')) parts.push('Linux'); if(a.includes('n')) parts.push(H); if(a.includes('r')) parts.push(K); if(a.includes('v')) parts.push('#1 SMP PREEMPT_DYNAMIC Fri Oct 10 10:00:00 UTC 2026'); if(a.includes('m')) parts.push('x86_64'); c.out(parts.join(' ')+'\n'); });
/* 停止と再起動。予約と取り消しは再現し、実際の停止はしない */
def('shutdown reboot poweroff halt','/usr/sbin',c=>{
  const a=c.argv.slice(1), sim=c.sim;
  if(c.cred.uid!==0){ c.err(c.name==='shutdown'?'Failed to set wall message, ignoring: Interactive authentication required.\nFailed to call ScheduleShutdown in logind, no action will be taken now: Interactive authentication required.\n':`Call to ${c.name==='reboot'?'Reboot':c.name==='halt'?'Halt':'PowerOff'} failed: Interactive authentication required.\n`); return 1; }
  if(c.name==='shutdown'&&a.includes('-c')){ if(!sim.shutdownAt){ return 0; } sim.shutdownAt=null; return 0; }
  const when=a.find(x=>/^(\+\d+|now|\d{1,2}:\d{2})$/.test(x))||'+1', reboot=c.name==='reboot'||a.includes('-r');
  if(c.name!=='shutdown'||when==='now'){ sim.note(`% このドリルでは、実際の${reboot?'再起動':'停止'}は行いません（実機ではここで接続が切れます）`); return 0; }
  const t=when.startsWith('+')?sim.fs.now()+(+when.slice(1))*60000:atTime(sim,when);
  sim.shutdownAt=t; c.out(`${reboot?'Reboot':'Shutdown'} scheduled for ${stampZ(Math.floor(t/1000)*1000,sim.tz)}, use 'shutdown -c' to cancel.\n`); return 0;
});
/* ---- ハードウェアと仮想化の情報 ---- */
const MODS={xfs:[2072576,2],e1000:[167936,0],virtio_net:[73728,0],dm_mod:[204800,9],nf_tables:[319488,1],ip_tables:[36864,0],loop:[40960,0],vfat:[24576,0],fat:[94208,1],usb_storage:[86016,0],bonding:[249856,0],ext4:[1060864,0]};
def('lsmod','/usr/sbin',c=>{ c.out('Module                  Size  Used by\n'+[...c.sim.mods].reverse().map(m=>`${m.padEnd(19)} ${String(MODS[m][0]).padStart(8)}  ${MODS[m][1]}`).join('\n')+'\n'); });
def('modprobe','/usr/sbin',c=>{ const a=c.argv.slice(1), sim=c.sim, rm=a.includes('-r'), m=a.find(x=>!x.startsWith('-'));
  if(c.cred.uid!==0){ c.err(`modprobe: ERROR: could not insert '${m}': Operation not permitted\n`); return 1; }
  if(!MODS[m]){ c.err(`modprobe: FATAL: Module ${m} not found in directory /lib/modules/5.14.0-427.el9.x86_64\n`); return 1; }
  if(rm){ if(MODS[m][1]&&sim.mods.has(m)){ c.err(`modprobe: FATAL: Module ${m} is in use.\n`); return 1; } sim.mods.delete(m); return 0; }
  if(m==='vfat') sim.mods.add('fat'); sim.mods.add(m); return 0; });
def('rmmod','/usr/sbin',c=>{ const m=c.argv[1], sim=c.sim; if(c.cred.uid!==0){ c.err(`rmmod: ERROR: could not remove '${m}': Operation not permitted\nrmmod: ERROR: could not remove module ${m}: Operation not permitted\n`); return 1; }
  if(!sim.mods.has(m)){ c.err(`rmmod: ERROR: Module ${m} is not currently loaded\n`); return 1; } if(MODS[m][1]){ c.err(`rmmod: ERROR: Module ${m} is in use\n`); return 1; } sim.mods.delete(m); });
def('insmod','/usr/sbin',c=>{ c.sim.note('% insmod は依存するモジュールを読み込まず、ファイルのパスを指定します。通常は modprobe を使います'); return 1; });
def('modinfo','/usr/sbin',c=>{ const m=c.argv[1]; if(!MODS[m]){ c.err(`modinfo: ERROR: Module ${m} not found.\n`); return 1; }
  c.out(`filename:       /lib/modules/5.14.0-427.el9.x86_64/kernel/${m}.ko.xz\nlicense:        GPL\nrhelversion:    9.4\nvermagic:       5.14.0-427.el9.x86_64 SMP preempt mod_unload modversions \n`); });
def('lspci','/usr/sbin',c=>{ c.out('00:00.0 Host bridge: Intel Corporation 82G33/G31/P35/P31 Express DRAM Controller\n00:01.0 VGA compatible controller: Device 1234:1111 (rev 02)\n00:02.0 Ethernet controller: Intel Corporation 82574L Gigabit Network Connection\n00:1f.2 SATA controller: Intel Corporation 82801IR/IO/IH (ICH9R/DO/DH) 6 port SATA Controller [AHCI mode] (rev 02)\n00:1f.3 SMBus: Intel Corporation 82801I (ICH9 Family) SMBus Controller (rev 02)\n'); });
def('lsusb','/usr/bin',c=>{ c.out('Bus 001 Device 001: ID 1d6b:0002 Linux Foundation 2.0 root hub\nBus 001 Device 002: ID 0627:0001 Adomax Technology Co., Ltd QEMU USB Tablet\n'); });
def('systemd-detect-virt','/usr/bin',c=>{ c.out('kvm\n'); });
def('lscpu','/usr/bin',c=>{ c.out('Architecture:            x86_64\n  CPU op-mode(s):        32-bit, 64-bit\n  Address sizes:         46 bits physical, 48 bits virtual\n  Byte Order:            Little Endian\nCPU(s):                  2\n  On-line CPU(s) list:   0,1\nVendor ID:               GenuineIntel\n  Model name:            Intel(R) Xeon(R) CPU\n    Thread(s) per core:  1\n    Core(s) per socket:  2\n    Socket(s):           1\n    Flags:               fpu vme de pse tsc msr pae mce cx8 apic sep mtrr pge mca cmov pat pse36 clflush mmx fxsr sse sse2 ss ht syscall nx pdpe1gb rdtscp lm constant_tsc arch_perfmon rep_good nopl xtopology cpuid tsc_known_freq pni pclmulqdq ssse3 fma cx16 pcid sse4_1 sse4_2 x2apic movbe popcnt aes xsave avx f16c rdrand hypervisor lahf_lm abm\nVirtualization features: \n  Hypervisor vendor:     KVM\n  Virtualization type:   full\nCaches (sum of all):     \n  L1d:                   64 KiB (2 instances)\n  L1i:                   64 KiB (2 instances)\n  L2:                    2 MiB (2 instances)\n'); });

const NOT_HERE={vi:'vi はエディタです。四択で操作を確認してください',vim:'vim はエディタです。四択で操作を確認してください',nano:'nano はエディタです',emacs:'emacs はエディタです',
  man:'man ページは表示できません。実機では man コマンド名 で開き、q で閉じます',info:'info は表示できません',
  awk:'awk は扱いません',
  apt:'このドリルは RHEL 系なので apt はありません（Debian 系のコマンド）','apt-get':'このドリルは RHEL 系なので apt-get はありません',dpkg:'このドリルは RHEL 系なので dpkg はありません',
  visudo:'visudo は扱いません（sudo の設定は /etc/sudoers を visudo で編集します）',
  diff:'diff は扱いません',newgrp:'newgrp は扱いません（グループの変更を反映するには、ログインし直すのが確実です）'};

/* ================= シミュレーター本体 ================= */
const ROOT_PATH='/root/.local/bin:/root/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin';
const SECURE_PATH='/sbin:/bin:/usr/sbin:/usr/bin';
const userPath=h=>`${h}/.local/bin:${h}/bin:/usr/local/bin:/usr/bin:/usr/local/sbin:/usr/sbin`;
/* パスワードの保存形式（練習用の簡易なハッシュ。実物は SHA-512 の crypt） */
function pwHash(pw,salt){ let h1=0x811c9dc5, h2=0x1234567; const s=salt+':'+pw; let out='';
  for(let r=0;r<6;r++){ for(let i=0;i<s.length;i++){ h1=Math.imul(h1^s.charCodeAt(i),16777619)>>>0; h2=Math.imul(h2+s.charCodeAt(i)+r,2246822519)>>>0; } out+=(h1.toString(36)+h2.toString(36)); }
  return `$6$${salt}$${out.slice(0,64)}`; }
const SALTS='Qx7rTn2Lm9WpZs4KvBc8YeHd';

class Sim{
  constructor(term){
    this.t=term||null; if(term) term.sim=this; this.onAfter=null; this.onTip=null; this.log=[];
    this.ttyOut={tty:true,write:s=>{ this.lineOut.out+=s; this.emit(s,''); }};
    this.ttyErr={tty:true,write:s=>{ this.lineOut.err+=s; this.emit(s,'err'); }};
    this.lineOut={out:'',err:''}; this.outBuf=[];
  }
  reset(P){
    this.P=P; this.base=Date.now(); this.loginAt=this.base-25*60000;
    this.fs=buildWorld(P,this);
    this.svcs=makeServices(this.base); this.extra=[]; this.pidSeq=4200; this.sudoOk={}; this.lectured={}; this.jobSeq=0; this.doneJobs=[];
    this.hostname=HOST; this.tz='Asia/Tokyo'; this.atJobs=[]; this.atSeq=0; this.sysState(); this.bootJournal();
    this.dnfHist=[]; this.keyPass={}; this.agent=null;   // ssh 鍵のパスフレーズ（鍵のパス → 文字列）と、起動中の ssh-agent
    this.pristine={};                   // rpm -V が比べる、インストール直後の設定ファイルの中身
    for(const p of Object.values(PKG_DB)) for(const f of p.conf||[]){ const n=this.fs.get(f); if(n&&!n.bin) this.pristine[f]=n.data; }
    this.buf=''; this.ask=null; this.queue=null; this.hist=[]; this.lastTab=null; this.depth=0;
    this.flags={mkdirs:[],ids:[],tars:[],untars:[],useradd:[],shells:[],lastStdout:'',lastStderr:'',lastStatus:0,scripts:[]};
    this.stats={cmds:0,errs:0}; this.outBuf=[];
    this.shells=[]; const sh=this.makeShell('student',{login:true}); sh.pid=1505; this.shells.push(sh);
    this.startupFiles(sh,null); this.outBuf=[]; this.flags.scripts=[];
    this.locatedb=this.buildLocate();
    if(this.t){ this.t.clear(); this.refresh(); }
  }
  cur(){ return this.shells[this.shells.length-1]; }
  /* 見かけだけ大きいファイルの合計（KB）。df の使用量に足す */
  fakeKB(){ let t=0; const walk=n=>{ for(const v of n.kids.values()){ if(v.fake!=null) t+=Math.ceil(v.fake/1024); else if(v.type==='d') walk(v); } }; walk(this.fs.root); return t; }

  /* ---- ユーザー情報（/etc/passwd などのファイルが正本） ---- */
  etc(name){ const n=this.fs.get('/etc/'+name); return n?n.data.split('\n').filter(Boolean):[]; }
  setEtc(name,lines){ const n=this.fs.get('/etc/'+name); n.data=lines.map(l=>l+'\n').join(''); n.mtime=this.fs.now(); }
  users(){ return this.etc('passwd').map(l=>{ const f=l.split(':'); return {name:f[0],uid:+f[2],gid:+f[3],gecos:f[4]||'',home:f[5],shell:f[6]}; }); }
  groups(){ return this.etc('group').map(l=>{ const f=l.split(':'); return {name:f[0],gid:+f[2],members:f[3]?f[3].split(','):[]}; }); }
  user(n){ return this.users().find(u=>u.name===n)||null; }
  group(n){ return this.groups().find(g=>g.name===n)||null; }
  uname(uid){ const u=this.users().find(x=>x.uid===uid); return u?u.name:String(uid); }
  gname(gid){ const g=this.groups().find(x=>x.gid===gid); return g?g.name:String(gid); }
  /* ログインした時点の所属で権限が決まる。あとからグループを足しても、ログインし直すまでは反映されない */
  credOf(n){ const u=this.user(n); const gids=[u.gid,...this.groups().filter(g=>g.members.includes(n)&&g.gid!==u.gid).map(g=>g.gid)]; return {uid:u.uid,gid:u.gid,gids,name:n}; }
  addMember(g,u){ this.setEtc('group',this.etc('group').map(l=>{ const f=l.split(':'); if(f[0]!==g) return l; const m=f[3]?f[3].split(','):[]; if(!m.includes(u)) m.push(u); f[3]=m.join(','); return f.join(':'); })); }
  shadowOf(n){ return this.etc('shadow').find(l=>l.split(':')[0]===n)||`${n}:!!:::::::`; }
  editShadow(n,fn){ this.setEtc('shadow',this.etc('shadow').map(l=>{ const f=l.split(':'); if(f[0]===n) f[1]=fn(f[1]); return f.join(':'); })); }
  setPw(n,pw){ const salt=[...SALTS].sort(()=>Math.random()-.5).join('').slice(0,16); this.editShadow(n,()=>pwHash(pw,salt)); }
  lockPw(n,lock){ this.editShadow(n,h=>lock?(h.startsWith('!')?h:'!'+h):h.replace(/^!+/,'')); }
  pwOk(n,pw){ const h=this.shadowOf(n).split(':')[1]; if(!h||!h.startsWith('$6$')) return false; return h===pwHash(pw,h.split('$')[2]); }
  inSudoers(n){ return n==='root'||this.groups().some(g=>g.name==='wheel'&&g.members.includes(n)); }

  makeShell(user,{login=false,from=null,sudo=false,keepCred=null,io=null}={}){
    const u=this.user(user), sh=new Shell();
    /* RHEL 9 の既定の umask は root も一般ユーザーも 022（Rocky Linux 9 の実機で確認） */
    sh.user=user; sh.cred=keepCred||this.credOf(user); sh.umask=0o022;
    sh.vars=new Map(); sh.aliases=new Map();
    if(from&&!login&&!sudo){ for(const [k,v] of from.vars) sh.vars.set(k,{...v}); for(const [k,v] of from.aliases) sh.aliases.set(k,v); sh.umask=from.umask; }
    const X=(k,v)=>sh.vars.set(k,{v,x:true});
    if(login||sudo||!from){ X('PATH',sudo&&!login?SECURE_PATH:sh.cred.uid===0?ROOT_PATH:userPath(u.home)); X('LANG','C.UTF-8'); X('TERM','xterm-256color'); X('HOSTNAME',HOST); X('HISTSIZE','1000'); }
    /* su（- なし）は HOME や USER も元のユーザーのまま引き継ぐ（実機で確認） */
    if(!from||login||sudo){ X('HOME',u.home); X('USER',user); X('LOGNAME',user); X('SHELL',u.shell); X('MAIL','/var/spool/mail/'+user); }
    if(login||!from){ sh.aliases.set('ll','ls -l'); sh.aliases.set('l.','ls -d .*'); }
    sh.cwd=from&&!login?from.cwd:u.home;
    if(login&&!this.fs.get(u.home)){ sh.cwd='/'; if(io) io.stderr.write(`su: warning: cannot change directory to ${u.home}: No such file or directory\n`); }
    X('PWD',sh.cwd); sh.status=0; sh.pos=[]; sh.arg0='-bash'; sh.login=!!login; sh.pid=++this.pidSeq; sh.via=sudo?'sudo':from?'su':'login';
    sh.funcs=from&&!login&&!sudo?new Map(from.funcs||[]):new Map(); sh.traps={}; sh.localStack=[]; sh.initScript();
    return sh;
  }
  pushShell(sh,io){ this.startupFiles(sh,io); this.shells.push(sh); this.flags.shells.push(sh.user); }
  /* シェルの起動時に読む設定ファイル。ログインシェルは /etc/profile と ~/.bash_profile（なければ ~/.bash_login、~/.profile）、
     対話的なシェル（bash、su の - なし）は ~/.bashrc。RHEL の ~/.bash_profile は中で ~/.bashrc を読む */
  startupFiles(sh,io){
    const home=sh.get('HOME'), run=p=>{ let t; try{ t=this.readFor(p,sh); }catch(e){ return false; }
      this.runIn(t,sh,io||{stdin:null,stdout:nullSink,stderr:nullSink},true); sh.exitReq=null; return true; };
    try{
      if(sh.login){ run('/etc/profile'); for(const f of ['.bash_profile','.bash_login','.profile']) if(run(joinP(home,f))) break; }
      else run(joinP(home,'.bashrc'));
    }catch(e){ if(!(e instanceof ShErr||e instanceof Unsup||e instanceof Incomplete)) throw e; }
    sh.status=0;
  }
  /* ---- ログ（journald と rsyslog）。facility: daemon / authpriv / cron / kern / user ---- */
  syslog(ident,msg,{pid=null,prio=6,facility='daemon',unit=null,uid=0,t=null}={}){
    const e={t:t??this.fs.now(),ident,pid:pid??(++this.pidSeq),msg,prio,facility,unit,uid,boot:0}; this.journal.push(e);
    if(!this.svcs||!this.svcs.rsyslog||!this.svcs.rsyslog.active) return;
    const d=jst(e.t), line=`${MON[d.getUTCMonth()]} ${String(d.getUTCDate()).padStart(2)} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())} ${this.hostname} ${ident}${facility==='kern'?'':`[${e.pid}]`}: ${msg}\n`;
    const file=facility==='authpriv'?'/var/log/secure':facility==='cron'?'/var/log/cron':prio<=6?'/var/log/messages':null;
    const n=file&&this.fs.get(file); if(n){ n.data+=line; n.mtime=e.t; }
  }
  bootJournal(){
    this.journal=[]; const b=this.base-3*3600000, at=s=>b+s*1000;
    const K=(s,m)=>this.journal.push({t:at(s),ident:'kernel',pid:0,msg:m,prio:6,facility:'kern',unit:null,uid:0,boot:0});
    K(0,'Linux version 5.14.0-427.el9.x86_64 (mockbuild@practice) #1 SMP PREEMPT_DYNAMIC'); K(0,'Command line: BOOT_IMAGE=(hd0,msdos1)/vmlinuz-5.14.0-427.el9.x86_64 root=/dev/mapper/vg0-root ro');
    K(1,'Hypervisor detected: KVM'); K(2,'Memory: 3653408K/3932160K available'); K(3,'sd 2:0:0:0: [sda] 41943040 512-byte logical blocks: (21.5 GB/20.0 GiB)');
    K(3,'sd 2:0:1:0: [sdb] 20971520 512-byte logical blocks: (10.7 GB/10.0 GiB)'); K(5,'XFS (dm-0): Mounting V5 Filesystem');
    const S=(s,ident,m,o={})=>this.journal.push({t:at(s),ident,pid:o.pid??1,msg:m,prio:o.prio??6,facility:o.facility||'daemon',unit:o.unit||null,uid:0,boot:0});
    S(6,'systemd','systemd 252-32.el9 running in system mode');
    for(const [k,s] of Object.entries(SERVICES)) if(s.on){ S(8,'systemd',`Starting ${s.desc}...`); S(9,'systemd',`Started ${s.desc}.`,{unit:k}); }
    S(10,'sshd','Server listening on 0.0.0.0 port 22.',{pid:887,unit:'sshd'}); S(10,'sshd','Server listening on :: port 22.',{pid:887,unit:'sshd'});
    S(11,'chronyd','Selected source 192.168.10.1',{pid:901,unit:'chronyd'});
    S(12,'systemd','Reached target Multi-User System.');
    S(3*3600-25*60,'sshd','Accepted password for student from 192.168.10.1 port 51022 ssh2',{pid:1500,unit:'sshd',facility:'authpriv'});
    S(3*3600-25*60,'sshd','pam_unix(sshd:session): session opened for user student(uid=1000) by student(uid=0)',{pid:1500,unit:'sshd',facility:'authpriv'});
    S(3*3600-20*60,'CROND','(root) CMD (run-parts /etc/cron.hourly)',{pid:3110,unit:'crond',facility:'cron'});
    S(3*3600-12*60,'sshd','Failed password for invalid user admin from 203.0.113.45 port 40122 ssh2',{pid:3201,unit:'sshd',facility:'authpriv',prio:6});
    S(3*3600-12*60,'sshd','Invalid user admin from 203.0.113.45 port 40122',{pid:3201,unit:'sshd',facility:'authpriv',prio:6});
    S(3*3600-6*60,'kernel','EXT4-fs warning: mounting fs with errors, running e2fsck is recommended',{prio:4,facility:'kern',pid:0});
    /* rsyslog が書くファイルにも、同じ記録を同じ形で入れておく（起動時のカーネルの記録は journald だけ） */
    const saved=this.journal.sort((x,y)=>x.t-y.t); this.journal=[];
    for(const n of ['/var/log/messages','/var/log/secure','/var/log/cron']){ const f=this.fs.get(n); if(f) f.data=''; }
    for(const e of saved) if(e.ident!=='kernel'||e.prio<6) this.syslog(e.ident,e.msg,{pid:e.pid,prio:e.prio,facility:e.facility,unit:e.unit,uid:e.uid,t:e.t});
    this.journal=saved;
  }
  /* ---- 機械の状態（ディスク・ネットワーク・ファイアウォール・パッケージ） ---- */
  sysState(){
    this.devs={'/dev/sdb1':{type:null,uuid:null,root:null,size:10736369664,label:''}};
    this.mounts=[];   // 追加でマウントしたもの {dev, dir, type, opts}
    this.swaps=[{name:'/dev/dm-1',type:'partition',size:2097148,used:0,prio:-2}];
    this.net={ens160:{addrs:['192.168.10.20/24'],up:true,mac:'00:0c:29:3a:5b:7c'},gw:'192.168.10.1'};
    this.nm={ens160:{'ipv4.method':'manual','ipv4.addresses':'192.168.10.20/24','ipv4.gateway':'192.168.10.1','ipv4.dns':'192.168.10.1','connection.autoconnect':'yes'}};
    const fwBase=()=>({services:new Set(['cockpit','dhcpv6-client','ssh']),ports:new Set()});
    this.fw={runtime:fwBase(),permanent:fwBase(),zone:'public'};
    this.pkgs=new Map(Object.entries(PKG_DB).filter(([,p])=>p.inst).map(([k,p])=>[k,{...p}]));
    this.mods=new Set(['xfs','e1000','virtio_net','dm_mod','nf_tables','ip_tables']);
    this.locale='C.UTF-8';
  }
  buildLocate(){ const out=[]; const PRUNE=['/proc','/sys','/tmp','/var/tmp','/media','/mnt','/run'];
    const walk=(n,p)=>{ for(const [k,v] of n.kids){ const q=p==='/'?'/'+k:p+'/'+k; if(PRUNE.includes(q)) continue; out.push(q); if(v.type==='d') walk(v.mnt||v,q); } };
    walk(this.fs.root,'/'); return out; }
  popShell(){ this.shells.pop(); }
  which(name,sh){ for(const d of sh.get('PATH').split(':')){ if(!d) continue;
      try{ const r=this.fs.resolve(joinP(d,name),'/',sh.cred,true); if(r.node&&r.node.type==='f'&&this.fs.can(r.node,sh.cred,1)) return {node:r.node,path:joinP(d,name)}; }catch(e){ if(!(e instanceof FsErr)) throw e; } }
    return null; }

  /* ---- ファイルの作成と、リダイレクトの開き方 ---- */
  create(r,type,sh,mode){
    if(!this.fs.can(r.dir,sh.cred,2)) throw new FsErr('EACCES');
    const sgid=(r.dir.mode&0o2000)!==0;
    const base=type==='d'?0o777:0o666;
    const n=new Node(type,type==='l'?0o777:(mode!=null?mode:(base&~sh.umask))&0o7777,sh.cred.uid,sgid?r.dir.gid:sh.cred.gid,this.fs.now());
    if(type==='d'&&sgid) n.mode|=0o2000;   // SGID のディレクトリの下に作ったディレクトリは SGID を引き継ぐ
    this.fs.add(r.dir,r.name,n); return n;
  }
  openWrite(p,sh,append,force){
    const r=this.fs.resolve(p,sh.cwd,sh.cred,true); let n=r.node;
    if(n){ if(n.type==='d') throw new FsErr('EISDIR'); if(n.type==='c'||n.type==='b') return nullSink;
      if(sh.noclobber&&!append&&!force) throw new FsErr('ECLOBBER');   // set -o noclobber の間は > で上書きしない（>| なら上書き）
      if(!this.fs.can(n,sh.cred,2)) throw new FsErr('EACCES');
      if(!append){ n.data=''; n.bin=null; n.mtime=this.fs.now(); }   // > はコマンドの実行より前に中身を空にする
      return fileSink(this.fs,n); }
    return fileSink(this.fs,this.create(r,'f',sh));
  }
  readFor(p,sh){ const r=this.fs.resolve(p,sh.cwd,sh.cred,true); if(!r.node) throw new FsErr('ENOENT'); if(r.node.type==='d') throw new FsErr('EISDIR'); if(!this.fs.can(r.node,sh.cred,4)) throw new FsErr('EACCES'); return textOf(r.node); }

  /* ---- 実行 ---- */
  envOf(sh){ const sim=this; return {
    get:k=>{ if(k==='?') return String(sh.status); if(k==='$') return String(sh.pid); if(k==='#') return String(sh.pos.length); if(k==='0') return sh.arg0;
      if(/^\d$/.test(k)) return sh.pos[+k-1]??''; if(k==='@'||k==='*') return sh.pos.join(' '); if(k==='!'||k==='-') return ''; return sh.get(k); },
    pos:()=>sh.pos, homeOf:u=>{ const x=sim.user(u); return x?x.home:null; }, subst:src=>sim.capture(src,sh) }; }
  capture(src,sh){ const lx=lexShell(src); if(!lx.toks) return ''; const out=bufSink(); const sub=sh.fork(); sub.isSub=true;
    let items; try{ items=parseShell(lx.toks); }catch(e){ if(e instanceof ShErr||e instanceof Incomplete){ this.ttyErr.write((e.message||'bash: syntax error: unexpected end of file')+'\n'); return ''; } throw e; }
    this.execList(items,sub,{stdin:null,stdout:out,stderr:this.ttyErr}); sh.status=sub.status; return out.buf.replace(/\n+$/,''); }
  execList(items,sh,io){ let st=sh.status||0;
    items.forEach((it,k)=>{
      if(sh.exitReq!=null||sh.jump) return;
      if(it.op==='&&'&&st!==0) return; if(it.op==='||'&&st===0) return;
      st=it.bg?this.execBg(it,sh,io):this.execPipe(it,sh,io); sh.status=st;
      /* set -e：失敗したら終える。ただし && や || の左側、if や while の条件、! を付けたものは除く */
      const nx=items[k+1];
      if(sh.errexit&&st!==0&&!sh.condDepth&&!it.neg&&!(nx&&(nx.op==='&&'||nx.op==='||'))&&(sh.isScript||sh.isSub)) sh.exitReq=st;
    });
    return st; }
  execPipe(it,sh,io){
    const cmds=it.cmds; let st=0;
    if(cmds.length===1) st=this.execCmd(cmds[0],sh,io);
    else { let input=io.stdin;
      cmds.forEach((c,k)=>{ const last=k===cmds.length-1, out=last?io.stdout:bufSink();
        const sub=sh.fork(); sub.isSub=true;
        st=this.execCmd(c,sub,{stdin:input,stdout:out,stderr:io.stderr}); if(!last) input={s:out.buf,pos:0}; }); }
    return it.neg?(st===0?1:0):st; }
  /* & を付けたもの。このドリルではその場で最後まで動かし、ジョブの番号と終了の表示だけを実物に合わせる */
  execBg(it,sh,io){
    const n=++this.jobSeq, pid=++this.pidSeq;
    io.stderr.write(`[${n}] ${pid}\n`);
    this.execPipe(it,sh,{stdin:{s:'',pos:0},stdout:io.stdout,stderr:io.stderr});
    const text=it.cmds.map(c=>c.kind?c.kind+' …':c.words.join(' ')).join(' | ');
    this.doneJobs.push(`[${n}]+  Done${' '.repeat(20)}${text}`);
    if(!this.bgNoted){ this.bgNoted=true; this.note('% このドリルでは、バックグラウンドのジョブもその場で最後まで実行します'); }
    return 0; }
  /* リダイレクトを当てた入出力を返す。失敗したら数値（終了ステータス） */
  applyRedirs(redirs,sh,io,env,g){
    const fds=[io.stdin,io.stdout,io.stderr];
    for(const r of redirs){
      if(r.op==='dup'){ fds[r.fd]=r.to==='-'?(r.fd===0?{s:'',pos:0}:nullSink):fds[+r.to]; continue; }
      const t=expandWord(r.target,env).flatMap(f=>globField(f,g));
      if(t.length!==1){ fds[2].write(`bash: ${r.target}: ambiguous redirect\n`); return 1; }
      const p=t[0];
      try{
        if(r.op==='<'){ fds[r.fd??0]={s:this.readFor(p,sh),pos:0}; continue; }
        const s=this.openWrite(p,sh,r.op.endsWith('>>'),r.force);
        if(r.op.startsWith('&')){ fds[1]=s; fds[2]=s; } else fds[r.fd??1]=s;
      }catch(e){ if(e instanceof FsErr){ fds[2].write(`bash: ${p}: ${e.message}\n`); return 1; } throw e; }
    }
    return {stdin:fds[0],stdout:fds[1],stderr:fds[2]};
  }
  execCmd(c,sh,io){
    const g={res:(p,f)=>this.fs.resolve(p,sh.cwd,sh.cred,f),fs:this.fs,cred:sh.cred};
    const env=this.envOf(sh);
    if(c.kind){
      if(c.kind==='func'){ sh.funcs.set(c.name,c); return 0; }
      const io2=this.applyRedirs(c.redirs,sh,io,env,g); if(typeof io2==='number') return io2;
      return this.execCompound(c,sh,io2,env);
    }
    /* スクリプトの中では、bash 自身のエラーは「スクリプト名: line 行番号:」で始まる */
    if(sh.isScript&&c.line){ const pre=`${sh.arg0}: line ${c.line}: `, e=io.stderr;
      io={...io,stderr:{tty:e.tty,node:e.node,write:s=>e.write(s.replace(/^bash: /gm,pre))}}; }
    let words=c.words;
    if(words.length&&/^[A-Za-z0-9_.:-]+$/.test(words[0])&&sh.aliases.has(words[0])){
      const lx=lexShell(sh.aliases.get(words[0])); if(lx.toks) words=[...lx.toks.filter(t=>t.t==='w').map(t=>t.raw),...words.slice(1)]; }
    let k=0; while(k<words.length&&/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[k])) k++;
    let argv, av;
    try{
      argv=words.slice(k).flatMap(braceExpand).flatMap(w=>expandWord(w,env)).flatMap(f=>globField(f,g));
      av=words.slice(0,k).map(a=>{ const p=a.indexOf('='); return [a.slice(0,p),expandOne(a.slice(p+1),env)]; });
    }catch(e){ if(e instanceof ShErr){ io.stderr.write(e.message+'\n'); return 1; } throw e; }
    /* set -x / bash -x：展開した後のコマンドを + を付けて標準エラー出力に出す */
    if(sh.xtrace){ const q=a=>/[\s'"$`\\|&;<>()*?]/.test(a)||a===''?`'${a.replace(/'/g,"'\\''")}'`:a;
      io.stderr.write('+ '+[...av.map(([n,v])=>n+'='+q(v)),...argv.map(q)].join(' ')+'\n'); }
    const io2=this.applyRedirs(c.redirs,sh,io,env,g); if(typeof io2==='number') return io2;
    if(!argv.length){ for(const [n,v] of av) sh.set(n,v); return 0; }
    if(sh.funcs.has(argv[0])) return this.callFunc(sh.funcs.get(argv[0]),argv,sh,io2);
    return this.runArgv(argv,sh,io2,av,c);
  }
  callFunc(fn,argv,sh,io){
    if(sh.funcDepth>=100){ io.stderr.write(`bash: ${argv[0]}: maximum function nesting level exceeded (100)\n`); return 1; }
    const savedPos=sh.pos; sh.pos=argv.slice(1); sh.funcDepth++; sh.localStack.push(new Map());
    let st;
    try{ st=this.execCmd(fn.body,sh,io); }
    catch(e){ if(e instanceof Ctl&&e.kind==='return') st=e.st; else throw e; }
    finally{ const saved=sh.localStack.pop(); for(const [k,v] of saved){ if(v) sh.vars.set(k,v); else sh.vars.delete(k); } sh.pos=savedPos; sh.funcDepth--; }
    return st; }
  execCompound(c,sh,io,env){
    const cond=l=>{ sh.condDepth++; try{ return this.execList(l,sh,io); } finally{ sh.condDepth--; } };
    const stop=()=>sh.exitReq!=null;
    const loop=(fn)=>{ let st=0, n=0; sh.loopDepth++;
      try{ for(;;){ if(++n>10000){ this.note('% ループが 10000 回を超えたので、このドリルでは止めました'); break; }
          const r=fn(); if(r===false||stop()) break; if(typeof r==='number') st=r;
          if(sh.jump){ const j=sh.jump; if(j.n>1){ j.n--; break; } sh.jump=null; if(j.kind==='break') break; } } }
      finally{ sh.loopDepth--; }
      return st; };
    switch(c.kind){
      case 'group': return this.execList(c.body,sh,io);
      case 'sub': { const sub=sh.fork(); sub.isSub=true; sub.exitReq=null; const st=this.execList(c.body,sub,io); return sub.exitReq!=null?sub.exitReq:st; }
      case 'if': { for(const cl of c.clauses){ const s=cond(cl.cond); if(stop()) return s; if(s===0) return this.execList(cl.body,sh,io); }
        return c.els?this.execList(c.els,sh,io):0; }
      case 'while': case 'until': return loop(()=>{ const s=cond(c.cond); if(stop()) return false; if(c.kind==='while'?s!==0:s===0) return false; return this.execList(c.body,sh,io); });
      case 'for': { let vals;
        if(c.words){ const g={res:(p,f)=>this.fs.resolve(p,sh.cwd,sh.cred,f),fs:this.fs,cred:sh.cred};
          try{ vals=c.words.flatMap(braceExpand).flatMap(w=>expandWord(w,env)).flatMap(f=>globField(f,g)); }catch(e){ if(e instanceof ShErr){ io.stderr.write(e.message+'\n'); return 1; } throw e; } }
        else vals=sh.pos.slice();
        let k=0; return loop(()=>{ if(k>=vals.length) return false; sh.set(c.name,vals[k++]); return this.execList(c.body,sh,io); }); }
      case 'case': { const w=expandOne(c.word,env);
        for(const cl of c.clauses) for(const p of cl.pats){ const f=expandWord(p,env)[0]||{c:[],a:[]};
          const re=new RegExp(globRe(f.c,f.a).source.replace(/\[\^\/\]\*/g,'.*').replace(/\[\^\/\]/g,'.'));
          if(re.test(w)) return this.execList(cl.body,sh,io); }
        return 0; }
    }
    return 0; }
  /* コマンドを探して実行する。noBuiltin は sudo・find -exec・xargs から呼ぶとき（シェルの組み込みは使えない） */
  runArgv(argv,sh,io,av=[],cnode=null,noBuiltin=false){
    const name=argv[0];
    if(!noBuiltin&&BUILTIN[name]) return this.call(BUILTIN[name],name,argv,sh,io,av,cnode);
    let node, path;
    if(name.includes('/')){
      let r; try{ r=this.fs.resolve(name,sh.cwd,sh.cred,true); }catch(e){ if(!(e instanceof FsErr)) throw e; io.stderr.write(`bash: ${name}: ${e.message}\n`); return e.code==='EACCES'?126:127; }
      if(!r.node){ io.stderr.write(`bash: ${name}: No such file or directory\n`); return 127; }
      if(r.node.type==='d'){ io.stderr.write(`bash: ${name}: Is a directory\n`); return 126; }
      if(!this.fs.can(r.node,sh.cred,1)){ io.stderr.write(`bash: ${name}: Permission denied\n`); return 126; }
      node=r.node; path=r.abs;
    } else {
      const f=this.which(name,sh);
      if(!f){ io.stderr.write(`bash: ${name}: command not found\n`); return 127; }
      node=f.node; path=f.path;
    }
    if(node.bin&&node.bin.kind==='elf'){
      const impl=CMDS[node.bin.cmd];
      if(impl) return this.call(impl.fn,node.bin.cmd,argv,sh,io,av,cnode);
      this.note(`% ${node.bin.cmd} は実機にあるコマンドですが、このドリルでは実行できません。${NOT_HERE[node.bin.cmd]||''}`); this.flags.unsup=true; return 1;
    }
    if(node.bin){ io.stderr.write(`bash: ${name}: cannot execute binary file: Exec format error\n`); return 126; }
    if(!this.fs.can(node,sh.cred,4)){ io.stderr.write(`/bin/bash: ${name}: Permission denied\n`); return 126; }
    return this.runScript(textOf(node),name,argv,sh,io,av);
  }
  call(fn,name,argv,sh,io,av,cnode){
    const c=new Ctx(this,sh,argv,io,av,cnode,name);
    if(argv[1]==='--help'&&!BUILTIN[name]){ c.out(`Usage: ${name} [OPTION]... [FILE]...\n`); this.note('% このドリルでは --help の本文を省略しています。早見表のタブも使ってください'); return 0; }
    if(argv[1]==='--version'&&!BUILTIN[name]){ c.out(`${name} (GNU coreutils) 8.32\n`); return 0; }
    try{ const r=fn(c); return r==null?0:(r===true?0:r===false?1:r); }
    catch(e){
      if(e instanceof Usage||e instanceof ShErr){ io.stderr.write(e.message+'\n'); return e.code; }
      if(e instanceof FsErr){ io.stderr.write(`${name}: ${e.message}\n`); return 1; }
      if(e instanceof Unsup){ this.note(`% ${e.message}は、このドリルでは扱いません`); this.flags.unsup=true; return 1; }
      throw e; }
  }
  /* シェルスクリプトを、新しい bash（子プロセス）として実行する。export した変数だけが渡り、関数やエイリアスは渡らない
     opt: {xtrace, noexec, errexit}（bash -x / -n / -e） */
  runScript(text,path,argv,sh,io,av=[],opt={}){
    if(++this.depth>20){ this.depth--; io.stderr.write('bash: maximum nested script depth exceeded\n'); return 1; }
    const sub=sh.fork(); sub.vars=new Map([...sh.vars].filter(([,v])=>v.x).map(([k,v])=>[k,{...v}])); for(const [k,v] of av) sub.vars.set(k,{v,x:true});
    sub.pos=argv.slice(1); sub.arg0=path; sub.aliases=new Map(); sub.funcs=new Map(); sub.traps={}; sub.status=0; sub.isScript=true; sub.exitReq=null;
    sub.xtrace=!!opt.xtrace; sub.errexit=!!opt.errexit; sub.noclobber=false; sub.initScript();
    this.flags.scripts.push(path);
    let st;
    const lines=text.split('\n').length;
    try{ const lx=lexShell(text);
      if(lx.incomplete){ io.stderr.write(`${path}: line ${lines}: unexpected EOF while looking for matching \`${lx.incomplete}'\n`); st=2; }
      else { const items=parseShell(lx.toks); st=opt.noexec?0:this.execList(items,sub,io); }
    }catch(e){
      if(e instanceof ShErr){ io.stderr.write(`${path}: line ${lines}: ${e.message.replace(/^bash: /,'')}\n`); st=2; }
      else if(e instanceof Incomplete){ io.stderr.write(`${path}: line ${lines}: syntax error: unexpected end of file\n`); st=2; }
      else { this.depth--; throw e; } }
    if(sub.exitReq!=null) st=sub.exitReq;
    /* trap '…' EXIT で登録したものは、終わるときに実行する */
    if(sub.traps.EXIT&&!opt.noexec){ const t=sub.traps.EXIT; delete sub.traps.EXIT; sub.exitReq=null; this.runIn(t,sub,io,true); }
    this.depth--;
    return st;
  }
  /* 文字列をシェルとして実行する（su -c、bash -c、source、一問一答の準備で使う） */
  runIn(src,sh,io,inPlace=false){
    sh.initScript&&!sh.funcs&&sh.initScript();
    const lx=lexShell(src);
    if(lx.incomplete){ io.stderr.write(`bash: -c: line 1: unexpected EOF while looking for matching \`${lx.incomplete}'\n`); return 2; }
    let items; try{ items=parseShell(lx.toks); }
    catch(e){ if(e instanceof ShErr){ io.stderr.write(e.message+'\n'); return e.code; }
      if(e instanceof Incomplete){ io.stderr.write('bash: -c: line 1: syntax error: unexpected end of file\n'); return 2; } throw e; }
    const st=this.execList(items,sh,io); if(!inPlace) sh.exitReq=null; return st;
  }
  /* 画面に出さずに実行する（問題の準備用）。user で実行者を選ぶ */
  silent(src,user='root'){ const sh=this.makeShell(user,{login:true}); const saved=this.lineOut; this.lineOut={out:'',err:''};
    const io={stdin:'',stdout:nullSink,stderr:bufSink()}; const st=this.runIn(src,sh,io); this.lineOut=saved;
    if(st!==0&&io.stderr.buf) console.warn('setup:',src,io.stderr.buf); return st; }

  /* ---- プロセスとサービス ---- */
  procList(sh){
    const hm=t=>{ const d=jst(t); return `${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`; };
    const boot=hm(this.base-3*3600000), login=hm(this.loginAt);
    const P=[];
    const add=(pid,ppid,uid,cmd,o={})=>P.push({pid,ppid,uid,cmd,name:o.name||cmd.replace(/^-/,'').split(' ')[0].split('/').pop().replace(/:$/,''),tty:o.tty||'?',stat:o.stat||'Ss',start:o.start||boot,cpu:o.cpu||'0.0',mem:o.mem||'0.1',vsz:o.vsz||20000+pid*13%90000,rss:o.rss||3000+pid*7%9000,time:o.time,...o});
    add(1,0,0,'/usr/lib/systemd/systemd --switched-root --system --deserialize 31',{name:'systemd',mem:'0.4',time:'00:00:02'});
    add(2,0,0,'[kthreadd]',{name:'kthreadd',stat:'S',vsz:0,rss:0});
    add(612,1,0,'/usr/lib/systemd/systemd-journald',{mem:'0.6'});
    for(const [name,s] of Object.entries(this.svcs)) if(s.active) for(const p of s.procs) add(p.pid,p.ppid||1,p.uid,p.cmd,{svc:name,stat:p.stat||'Ss',start:hm(s.since)});
    add(1500,this.svcs.sshd.active?this.svcs.sshd.pid:1,0,'sshd: student [priv]',{name:'sshd',start:login});
    add(1504,1500,1000,'sshd: student@pts/0',{name:'sshd',stat:'S',start:login});
    this.shells.forEach((s,k)=>{ if(k===0){ add(1505,1504,1000,'-bash',{name:'bash',tty:'pts/0',start:login,shell:s}); return; }
      const parent=k===1?1505:this.shells[k-1].pid;
      if(s.via==='bash') add(s.pid,parent,s.cred.uid,'bash',{tty:'pts/0',stat:'S',shell:s});
      else { add(s.pid-1000,parent,0,s.via==='sudo'?`sudo ${s.login?'-i':'-s'}`:`su ${s.login?'- ':''}${s.user}`,{tty:'pts/0',stat:'S+'}); add(s.pid,s.pid-1000,s.cred.uid,s.login?'-bash':'bash',{name:'bash',tty:'pts/0',stat:'S',shell:s}); } });
    for(const x of this.extra) add(x.pid,x.ppid||1505,x.uid,x.cmd,{tty:x.tty||'pts/0',stat:x.stat||'S',start:hm(x.since||this.base),cpu:x.cpu||'0.0',name:x.name,extra:x});
    const me=sh||this.cur();
    add(++this.pidSeq,me.pid,me.cred.uid,'ps',{tty:'pts/0',stat:'R+',start:hm(this.fs.now()),transient:true});
    return P;
  }
  signal(pid,sig,cred){
    const p=this.procList().find(x=>x.pid===pid&&!x.transient);
    if(!p) return 'No such process';
    if(cred.uid!==0&&p.uid!==cred.uid) return 'Operation not permitted';
    if([0,18,19,10,12].includes(sig)) return null;
    if(p.pid<=2) return null;
    if(p.shell){ if(sig===9) this.note('% ログイン中のシェルを強制終了すると接続が切れます。このドリルでは止めずに残しました'); return null; }
    if(p.svc){ if(sig===1) return null; this.setActive(p.svc,false); return null; }
    if(p.extra){ if(p.extra.ignoreTerm&&sig!==9) return null; this.extra=this.extra.filter(x=>x!==p.extra); this.flags.killed=(this.flags.killed||[]).concat([{pid,sig}]); return null; }
    return null;
  }
  setActive(u,on){ const s=this.svcs[u];
    if(on&&!s.active){ s.active=true; s.since=this.fs.now(); s.pid=++this.pidSeq; s.procs=s.make(s.pid); this.syslog('systemd',`Started ${s.desc}.`,{pid:1,unit:u}); }
    else if(!on&&s.active){ s.active=false; s.procs=[]; this.syslog('systemd',`Stopped ${s.desc}.`,{pid:1,unit:u}); } }

  /* ---- 画面への出力 ---- */
  emit(s,cls){ if(!s) return; const last=this.outBuf[this.outBuf.length-1]; if(last&&last.cls===cls) last.s+=s; else this.outBuf.push({s,cls}); }
  note(s){ this.emit(s+'\n','note'); }
  flush(){ for(const {s,cls} of this.outBuf){ const t=s.endsWith('\n')?s.slice(0,-1):s; this.print(t,cls); } this.outBuf=[]; }
  print(s,cls){ this.log.push(s); if(this.t) this.t.print(s,cls); }
  ttyWait(name){ if(this.ttyNoted) return; this.ttyNoted=true;
    this.note(`% ${name} は標準入力（キーボード）からの入力を待つ状態になります。実機では Ctrl+D で入力を終え、Ctrl+C で中断します。このドリルでは空の入力として扱いました`);
    if(this.onTip) this.onTip('stdin',name); }
  prompt(){ if(this.buf) return '> '; const sh=this.cur(); const home=sh.get('HOME');
    const w=sh.cwd===home?'~':sh.cwd==='/'?'/':basename(sh.cwd); return `[${sh.user}@${(sh.remote||this.hostname).split('.')[0]} ${w}]${sh.cred.uid===0?'#':'$'} `; }
  refresh(){ if(!this.t) return; if(this.ask){ this.t.setPrompt(this.ask.text); this.t.setMask(!!this.ask.mask); } else { this.t.setPrompt(this.prompt()); this.t.setMask(false); } }
  after(){ this.refresh(); if(this.onAfter&&!this.ask&&!this.buf) this.onAfter(); }

  /* ---- 1 行の入力を受け取る ---- */
  submit(raw){
    if(this.ask){ const s=this.ask; this.ask=null; this.print(s.text,''); this.answer(s,raw); this.refresh(); return; }
    this.print(this.prompt()+raw,'');
    const src=this.buf+raw;
    if(!src.trim()){ this.buf=''; this.refresh(); return; }
    const lx=lexShell(src);
    if(lx.incomplete){ this.buf=src+'\n'; if(this.onTip) this.onTip('cont',lx.incomplete); this.refresh(); return; }
    /* if … then のように構文が閉じていなければ、続きの行を待つ */
    try{ parseShell(lx.toks); }catch(e){ if(e instanceof Incomplete){ this.buf=src+'\n'; if(this.onTip) this.onTip('cont','syntax'); this.refresh(); return; } }
    this.buf=''; this.hist.push(src); this.stats.cmds++;
    this.runLine(lx.toks);
  }
  runLine(toks){
    let items;
    try{ items=parseShell(toks); }
    catch(e){ if(e instanceof ShErr){ this.emit(e.message+'\n','err'); this.cur().status=e.code; this.stats.errs++; this.flags.lastStatus=e.code; this.flags.lastStdout=''; this.flags.lastStderr=e.message; }
      else if(e instanceof Unsup){ this.note(`% ${e.message}は、このドリルでは扱いません`); this.flags.unsup=true; }
      else throw e;
      this.flush(); this.after(); return; }
    const steps=this.plan(items);
    if(steps.length){ this.queue={steps,items,k:0,skip:new Set()}; this.askNext(); return; }
    this.execTop(items);
  }
  execTop(items){
    const sh=this.cur(); this.lineOut={out:'',err:''}; this.ttyNoted=false; this.flags.unsup=false; this.jobSeq=0; this.doneJobs=[];
    let st;
    try{ st=this.execList(items,sh,{stdin:null,stdout:this.ttyOut,stderr:this.ttyErr}); sh.jump=null;
      for(const d of this.doneJobs) this.emit(d+'\n',''); }
    catch(e){
      if(e instanceof Unsup){ this.note(`% ${e.message}は、このドリルでは扱いません`); this.flags.unsup=true; st=1; }
      else if(e instanceof Ctl){ st=e.st; }
      else if(e instanceof ShErr){ this.ttyErr.write(e.message+'\n'); st=e.code; }
      else { console.error(e); this.note('% ドリル内部のエラーです。この行は途中までしか実行されていない可能性があります'); this.flags.internal=e; st=1; } }
    sh.status=st; sh.exitReq=null;
    this.flags.lastStdout=this.lineOut.out; this.flags.lastStderr=this.lineOut.err; this.flags.lastStatus=st;
    /* 失敗として数えるのは、エラーの表示があり、終了ステータスも 0 以外のとき（systemctl enable のように、成功しても標準エラー出力に書くものがある） */
    if(this.lineOut.err&&st!==0) this.stats.errs++;
    if(this.clearReq){ this.clearReq=false; this.outBuf=[]; if(this.t) this.t.clear(); }
    this.flush(); this.after();
  }
  /* パスワードの入力が要るコマンド（sudo・su・passwd）は、実行の前にまとめて聞く */
  plan(items){
    const steps=[], sh=this.cur(); let sudoAsked=sh.cred.uid===0||!!this.sudoOk[sh.user];
    const dq=x=>x.replace(/^(['"])(.*)\1$/,'$2');
    /* 同じ行で先に useradd するユーザーは、passwd の時点ではいるものとして扱う（sudo useradd erin; sudo passwd erin） */
    const added=new Set();
    eachSimple(items,c=>{
      let w=c.words.map(dq);
      if(w.length&&sh.aliases.has(w[0])) w=[...sh.aliases.get(w[0]).split(/\s+/),...w.slice(1)];
      const body=w[0]==='sudo'?w.slice(w.findIndex((x,k)=>k>0&&!x.startsWith('-')&&w[k-1]!=='-u')):w;
      if(body[0]==='useradd'&&body.length>1) added.add(body[body.length-1]);
      if(w[0]==='sudo'){
        let i=1; while(i<w.length&&w[i].startsWith('-')){ if(w[i]==='-u') i++; i++; }
        if(w.length===2&&w[1]==='-k') return;
        if(!sudoAsked&&w.length>1){ steps.push(this.sudoStep(c,sh)); sudoAsked=true; }
        if(w[i]==='passwd') steps.push(...this.passwdSteps(c,w.slice(i),ROOT,added));
        return; }
      if(w[0]==='su'&&sh.cred.uid!==0){
        let user='root'; for(let k=1;k<w.length;k++){ if(w[k]==='-c'){ k++; continue; } if(!w[k].startsWith('-')){ user=w[k]; break; } }
        if(this.user(user)) steps.push({c,text:'Password: ',mask:true,run:ans=>{ c.pre={auth:this.pwOk(user,ans)}; this.flags.suTry=(this.flags.suTry||0)+1; }});
        return; }
      if(w[0]==='passwd') steps.push(...this.passwdSteps(c,w,sh.cred,added));
      if(['ssh','scp','ssh-copy-id'].includes(w[0])) steps.push(...this.sshPlan(c,w,sh));
      if(w[0]==='ssh-keygen'&&!w.includes('-l')) steps.push(...this.keygenSteps(c,w,sh));
      if(w[0]==='ssh-add'&&!w.includes('-l')) steps.push(...this.addSteps(c,w,sh));
      if((w[0]==='dnf'||w[0]==='yum')&&/^(install|remove|erase)$/.test(w.filter(x=>!x.startsWith('-'))[1]||'')&&!w.includes('-y')&&!w.includes('--assumeyes')&&sh.cred.uid===0) steps.push(...this.dnfSteps(c,w));
      if(body[0]==='dnf'&&w[0]==='sudo'&&/^(install|remove|erase)$/.test(body.filter(x=>!x.startsWith('-'))[1]||'')&&!body.includes('-y')) steps.push(...this.dnfSteps(c,body));
    });
    return steps;
  }
  /* ssh・scp・ssh-copy-id：接続先と鍵を読み取り、ホスト鍵の確認とパスワード（またはパスフレーズ）の手順を作る */
  sshPlan(c,w,sh){
    let spec=null, ident=null, port=null, batch=false; const kind=w[0]==='ssh-copy-id'?'copy':w[0];
    for(let i=1;i<w.length;i++){ const x=w[i];
      if(x==='-i'){ ident=w[++i]; continue; } if((x==='-p'&&kind!=='scp')||(x==='-P'&&kind==='scp')){ port=parseInt(w[++i],10); continue; }
      if(x==='-o'){ if(/^BatchMode=yes$/i.test(w[i+1]||'')) batch=true; i++; continue; }   // BatchMode=yes は何も聞かない（聞く必要があれば失敗する）
      if(x==='-l'){ i++; continue; } if(x.startsWith('-')) continue;
      if(kind==='scp'){ const m=/^([^/:]*@)?([^/:]+):/.exec(x); if(m){ spec=(m[1]||'')+m[2]; } continue; }
      if(spec==null) spec=x; }
    if(!spec||batch) return [];
    if(kind==='copy'){
      const home=sh.get('HOME'); let src=null;
      if(ident){ const p=ident.startsWith('/')?ident:joinP(sh.cwd,ident); src=p.endsWith('.pub')?p:p+'.pub'; if(!this.fs.get(src)) src=null; }
      else { let best=null; for(const k of ['id_rsa','id_ecdsa','id_ed25519']){ const n=this.fs.get(joinP(home,'.ssh/'+k+'.pub')); if(n&&(!best||n.mtime>=best.n.mtime)) best={n,p:joinP(home,'.ssh/'+k+'.pub')}; } src=best&&best.p; }
      c.pre=c.pre||{};
      if(!src){ c.pre.ssh={}; return []; }
      const info=`/usr/bin/ssh-copy-id: INFO: Source of key(s) to be installed: "${src}"\n/usr/bin/ssh-copy-id: INFO: attempting to log in with the new key(s), to filter out any that are already installed\n`;
      const steps=sshSteps(this,c,{spec,ident:null,port,kind});
      c.pre.ssh.src=src;
      const {user}=sshTarget(this,spec,sh), u=this.user(user), ak=u&&this.fs.get(joinP(u.home,'.ssh/authorized_keys'));
      const pub=textOf(this.fs.get(src)).trim().split(/\s+/).slice(0,2).join(' ');
      if(ak&&linesOf(ak.data).ls.some(l=>l.trim().split(/\s+/).slice(0,2).join(' ')===pub)){ c.pre.ssh.skip=true; }
      const pw=steps.find(s=>/password: $/.test(s.text));
      if(c.pre.ssh.skip&&pw) steps.splice(steps.indexOf(pw),1);
      if(steps.length){ steps[0].header=info+(steps[0].text.startsWith('The authenticity')?'':''); if(pw&&!c.pre.ssh.skip) pw.header=(steps[0]===pw?info:'')+'/usr/bin/ssh-copy-id: INFO: 1 key(s) remain to be installed -- if you are prompted now it is to install the new keys\n'; c.pre.ssh.infoShown=true; }
      return steps; }
    return sshSteps(this,c,{spec,ident,port,kind});
  }
  /* ssh-keygen：保存先・上書きの確認・パスフレーズを聞く（-f と -N で指定すれば聞かない） */
  keygenSteps(c,w,sh){
    let type='rsa', file=null, pass=null; for(let i=1;i<w.length;i++){ if(w[i]==='-t') type=w[++i]; else if(w[i]==='-f') file=w[++i]; else if(w[i]==='-N') pass=w[++i]; }
    if(!KEYTYPES[type]) return [];
    const home=sh.get('HOME'), def=joinP(home,'.ssh/id_'+type), kg={}; c.pre=Object.assign(c.pre||{},{kg}); const steps=[];
    const header=`Generating public/private ${type} key pair.\n`;
    const after=f=>{ const abs=f.startsWith('/')?f:joinP(sh.cwd,f);
      if(dirname(abs)===joinP(home,'.ssh')&&!this.fs.get(dirname(abs))){ const r=this.fs.resolve(dirname(abs),'/',ROOT,false); this.fs.add(r.dir,r.name,new Node('d',0o700,sh.cred.uid,sh.cred.gid,this.fs.now())); kg.dirShown=true; this.emit(`Created directory '${dirname(abs)}'.\n`,''); }
      if(this.fs.get(abs)){ const q=this.queue; q.steps.splice(q.k+1,0,{c,text:`${abs} already exists.\nOverwrite (y/n)? `,mask:false,run:ans=>{ if(!/^y/i.test(ans.trim())){ kg.abort=true; return 'abort'; } }}); } };
    if(file==null) steps.push({c,header,text:`Enter file in which to save the key (${def}): `,mask:false,run:ans=>{ kg.file=ans.trim()||def; after(kg.file); }});
    else { kg.file=file; if(pass==null&&this.fs.get(file.startsWith('/')?file:joinP(sh.cwd,file))) steps.push({c,header,text:`${file} already exists.\nOverwrite (y/n)? `,mask:false,run:ans=>{ if(!/^y/i.test(ans.trim())){ kg.abort=true; return 'abort'; } }}); }
    if(pass==null){ let first=null;
      const st={c,header:steps.length?null:header,text:'Enter passphrase (empty for no passphrase): ',mask:true,run:ans=>{
        if(st.text.startsWith('Enter passphrase')){ first=ans; st.text='Enter same passphrase again: '; return 'again'; }
        if(ans!==first){ this.emit('Passphrases do not match.  Try again.\n',''); st.text='Enter passphrase (empty for no passphrase): '; return 'again'; }
        kg.pass=first; }};
      steps.push(st); }
    else kg.pass=pass;
    kg.header=steps.length>0;   // 対話の画面で見出しを出したかどうか。出していなければ ssh-keygen 本体が標準出力に出す
    return steps;
  }
  addSteps(c,w,sh){
    const home=sh.get('HOME'), args=w.slice(1).filter(x=>!x.startsWith('-'));
    const files=(args.length?args.map(p=>p.startsWith('/')?p:joinP(sh.cwd,p)):['id_rsa','id_ecdsa','id_ed25519'].map(k=>joinP(home,'.ssh/'+k))).filter(p=>this.fs.get(p)&&this.fs.get(p+'.pub'));
    const add={files:files.map(path=>({path,ok:true}))}; c.pre=Object.assign(c.pre||{},{add});
    if(!this.agent||sh.get('SSH_AUTH_SOCK')!==this.agent.sock) return [];
    return add.files.filter(f=>this.keyPass[f.path]).map(f=>{ let n=0; const st={c,text:`Enter passphrase for ${f.path}: `,mask:true,run:ans=>{ if(ans===this.keyPass[f.path]) return; if(++n<3){ st.text=`Bad passphrase, try again for ${f.path}: `; return 'again'; } f.ok=false; }}; return st; });
  }
  dnfSteps(c,w){
    const args=w.filter(x=>!x.startsWith('-')), verb=args[1], p=dnfPlan(this,verb,args.slice(2)); const dnf={}; c.pre=Object.assign(c.pre||{},{dnf});
    if(p.err||!p.list.length) return [];
    return [{c,header:p.out+p.table,text:'Is this ok [y/N]: ',mask:false,run:ans=>{ dnf.ok=/^y(es)?$/i.test(ans.trim()); if(!dnf.ok) return 'abort'; }}];
  }
  sudoStep(c,sh){ let tries=0;
    /* 初めて sudo を使うユーザーには、認証に成功するまで注意書きを出す（sudo 1.9.17 の実機の表示） */
    const lecture=this.lectured[sh.user]?null:'\nWe trust you have received the usual lecture from the local System\nAdministrator. It usually boils down to these three things:\n\n    #1) Respect the privacy of others.\n    #2) Think before you type.\n    #3) With great power comes great responsibility.\n\nFor security reasons, the password you type will not be visible.\n\n';
    return {c,header:lecture,text:`[sudo] password for ${sh.user}: `,mask:true,run:ans=>{
      if(this.pwOk(sh.user,ans)){ c.pre=Object.assign(c.pre||{},{auth:true}); this.sudoOk[sh.user]=true; this.lectured[sh.user]=true; return; }
      if(++tries<3){ this.emit('Sorry, try again.\n','err'); return 'again'; }
      c.pre=Object.assign(c.pre||{},{auth:false}); return 'abort'; }}; }
  passwdSteps(c,w,cred,added=new Set()){
    const args=w.slice(1); if(args.some(x=>x.startsWith('-'))) return [];
    const me=this.uname(cred.uid), target=args[0]||me;
    if(args[0]&&cred.uid!==0) return []; if(!this.user(target)&&!added.has(target)) return [];
    const pw={}; c.pre=Object.assign(c.pre||{},{pw}); const header=`Changing password for user ${target}.\n`; const steps=[];
    if(cred.uid!==0) steps.push({c,header,text:'Current password: ',mask:true,run:ans=>{ if(!this.pwOk(target,ans)){ pw.bad=true; return 'abort'; } }});
    /* 新しいパスワードは 3 回まで聞き直す。弱いパスワードは、一般ユーザーなら拒否、root なら警告だけ（pam_pwquality の実機の動き） */
    let tries=0, first=null;
    const weak=v=>v===''?'No password supplied':v.length<8?'The password is shorter than 8 characters':v.toLowerCase().includes(target.toLowerCase())?'The password contains the user name in some form':null;
    const fail=()=>{ if(++tries>=3){ pw.result='exhausted'; this.emit('passwd: Have exhausted maximum number of retries for service\n','err'); return 'abort'; } st.text='New password: '; return 'again'; };
    const st={c,header:cred.uid===0?header:null,text:'New password: ',mask:true,run:ans=>{
      if(st.text==='New password: '){
        const w=weak(ans);
        if(w){ this.emit(`BAD PASSWORD: ${w}\n`,''); if(cred.uid!==0) return fail(); }
        first=ans; st.text='Retype new password: '; return 'again'; }
      if(ans!==first){ this.emit('Sorry, passwords do not match.\n','err'); return fail(); }
      if(first===''){ pw.result='empty'; return; }
      pw.result='ok'; pw.n1=first; }};
    steps.push(st);
    return steps; }
  askNext(){
    const q=this.queue;
    while(q.k<q.steps.length&&q.skip.has(q.steps[q.k].c)) q.k++;
    if(q.k>=q.steps.length){ this.queue=null; this.flush(); this.execTop(q.items); return; }
    const s=q.steps[q.k]; if(s.header&&!s.shown){ s.shown=true; this.emit(s.header,''); this.flush(); }
    this.ask=s; this.refresh();
  }
  answer(s,line){ const q=this.queue; const r=s.run(line); this.flush();
    if(r==='again'){ this.ask=s; return; }
    if(r==='abort') q.skip.add(s.c);
    q.k++; this.askNext(); }
  ctrlC(text){
    if(this.ask){ this.print(this.ask.text,''); this.ask=null; this.queue=null; this.refresh(); this.after(); return; }
    this.print((this.buf?'> ':this.prompt())+(text||'')+'^C',''); this.buf=''; this.cur().status=130; this.refresh();
  }

  /* ---- Tab 補完。1 回目は共通部分まで、2 回目で候補の一覧 ---- */
  complete(text){
    if(this.ask) return null;
    const m=/([^\s|;&<>]*)$/.exec(text), word=m[1], head=text.slice(0,text.length-word.length);
    const seg=head.split(/[|;&]/).pop(), cmdPos=!seg.trim()||/^\s*sudo\s+$/.test(seg);
    const sh=this.cur(); let cands=[], dirPart='', base=word;
    if(cmdPos&&!word.includes('/')){
      const names=new Set([...Object.keys(BUILTIN),...sh.aliases.keys()]);
      for(const d of sh.get('PATH').split(':')){ const n=this.fs.get(d); if(n&&n.type==='d'&&this.fs.can(n,sh.cred,4)) for(const k of n.kids.keys()) names.add(k); }
      cands=[...names].filter(n=>n.startsWith(word)).sort(byteCmp).map(n=>({show:n,full:n,dir:false}));
    } else {
      const i=word.lastIndexOf('/'); dirPart=i<0?'':word.slice(0,i+1); base=word.slice(i+1);
      let dp=dirPart||'.'; if(dp.startsWith('~')) dp=sh.get('HOME')+dp.slice(1);
      let dn; try{ dn=this.fs.resolve(dp,sh.cwd,sh.cred,true).node; }catch(e){ dn=null; }
      if(dn&&dn.type==='d'&&this.fs.can(dn,sh.cred,4))
        cands=[...dn.kids].filter(([k])=>k.startsWith(base)&&(base.startsWith('.')||k[0]!=='.')).sort((a,b)=>byteCmp(a[0],b[0]))
          .map(([k,n])=>{ let isDir=n.type==='d'; if(n.type==='l'){ try{ const t=this.fs.resolve(joinP(dp,k),sh.cwd,sh.cred,true).node; isDir=!!t&&t.type==='d'; }catch(e){} } return {show:k+(isDir?'/':''),full:dirPart+k,dir:isDir}; });
    }
    if(!cands.length){ this.lastTab=null; return null; }
    if(cands.length===1){ this.lastTab=null; return head+cands[0].full+(cands[0].dir?'/':' '); }
    let pre=cands[0].full; for(const c of cands) while(!c.full.startsWith(pre)) pre=pre.slice(0,-1);
    if(pre.length>word.length){ this.lastTab=null; return head+pre; }
    if(this.lastTab===text){ this.print(this.prompt()+text,''); this.print(columns(cands.map(c=>c.show)).replace(/\n$/,''),''); this.lastTab=null; return null; }
    this.lastTab=text; return null;
  }
}

/* ================= 初期状態のファイルシステム ================= */
const SKEL={'.bash_logout':'# ~/.bash_logout\n\n',
  '.bash_profile':'# .bash_profile\n\n# Get the aliases and functions\nif [ -f ~/.bashrc ]; then\n\t. ~/.bashrc\nfi\n\n# User specific environment and startup programs\n',
  '.bashrc':'# .bashrc\n\n# Source global definitions\nif [ -f /etc/bashrc ]; then\n\t. /etc/bashrc\nfi\n\n# User specific aliases and functions\n'};
const SBIN=new Set(['fdisk','mkfs','visudo','shutdown','reboot']);
const SUID={passwd:0o4755,su:0o4755,sudo:0o4111,crontab:0o4755,mount:0o4755,umount:0o4755,at:0o4755,gpasswd:0o4755};
const SERVICES={
  sshd:{desc:'OpenSSH server daemon',bin:'sshd',preset:'enabled',on:true,docs:['man:sshd(8)','man:sshd_config(5)'],make:p=>[{pid:p,uid:0,cmd:'sshd: /usr/sbin/sshd -D [listener] 0 of 10-100 startups'}]},
  atd:{desc:'Deferred execution scheduler',bin:'atd',preset:'enabled',on:true,docs:['man:atd(8)'],make:p=>[{pid:p,uid:0,cmd:'/usr/sbin/atd -f'}]},
  crond:{desc:'Command Scheduler',bin:'crond',preset:'enabled',on:true,make:p=>[{pid:p,uid:0,cmd:'/usr/sbin/crond -n'}]},
  chronyd:{desc:'NTP client/server',bin:'chronyd',preset:'enabled',on:true,make:p=>[{pid:p,uid:998,cmd:'/usr/sbin/chronyd -F 2',stat:'S'}]},
  rsyslog:{desc:'System Logging Service',bin:'rsyslogd',preset:'enabled',on:true,make:p=>[{pid:p,uid:0,cmd:'/usr/sbin/rsyslogd -n'}]},
  firewalld:{desc:'firewalld - dynamic firewall daemon',bin:'firewalld',preset:'enabled',on:true,make:p=>[{pid:p,uid:0,cmd:'/usr/bin/python3 -s /usr/sbin/firewalld --nofork --nopid'}]},
  httpd:{desc:'The Apache HTTP Server',bin:'httpd',preset:'disabled',on:false,docs:['man:httpd.service(8)'],make:p=>[{pid:p,uid:0,cmd:'/usr/sbin/httpd -DFOREGROUND'},{pid:p+1,ppid:p,uid:48,cmd:'/usr/sbin/httpd -DFOREGROUND',stat:'S'},{pid:p+2,ppid:p,uid:48,cmd:'/usr/sbin/httpd -DFOREGROUND',stat:'Sl'}]},
};
function makeServices(t){ const o={}; let pid=880;
  for(const [k,s] of Object.entries(SERVICES)){ pid+=7; o[k]={...s,active:s.on,since:t-3*3600000,pid:s.on?pid:null,procs:s.on?s.make(pid):[]}; }
  return o; }
const PASSWD_BASE=['root:x:0:0:root:/root:/bin/bash','bin:x:1:1:bin:/bin:/sbin/nologin','daemon:x:2:2:daemon:/sbin:/sbin/nologin','adm:x:3:4:adm:/var/adm:/sbin/nologin',
  'lp:x:4:7:lp:/var/spool/lpd:/sbin/nologin','sync:x:5:0:sync:/sbin:/bin/sync','shutdown:x:6:0:shutdown:/sbin:/sbin/shutdown','halt:x:7:0:halt:/sbin:/sbin/halt',
  'mail:x:8:12:mail:/var/spool/mail:/sbin/nologin','operator:x:11:0:operator:/root:/sbin/nologin','games:x:12:100:games:/usr/games:/sbin/nologin','ftp:x:14:50:FTP User:/var/ftp:/sbin/nologin',
  'nobody:x:65534:65534:Kernel Overflow User:/:/sbin/nologin','dbus:x:81:81:System message bus:/:/sbin/nologin','systemd-coredump:x:999:997:systemd Core Dumper:/:/sbin/nologin',
  'chrony:x:998:996:chrony system user:/var/lib/chrony:/sbin/nologin','sshd:x:74:74:Privilege-separated SSH:/usr/share/empty.sshd:/sbin/nologin','apache:x:48:48:Apache:/usr/share/httpd:/sbin/nologin',
  'student:x:1000:1000:student:/home/student:/bin/bash','guest:x:1001:1001::/home/guest:/bin/bash'];
function buildWorld(P,sim){
  inoSeq=33554500;
  const now=()=>Date.now(); const fs=new FS(now); const T=sim.base;
  const ago=d=>T-d*DAY-((d*3779)%600)*60000;
  /* 途中のディレクトリは root の 755 で作る */
  const put=(path,o={})=>{ const parts=path.split('/').filter(Boolean); let d=fs.root;
    parts.slice(0,-1).forEach(p=>{ let n=d.kids.get(p); if(!n){ n=new Node('d',0o755,0,0,ago(300)); fs.add(d,p,n); } d=n; });
    const name=parts[parts.length-1]; const old=d.kids.get(name); if(old) fs.drop(d,name);
    const type=o.type||(o.target!=null?'l':'f'); const n=new Node(type,o.mode??(type==='d'?0o755:type==='l'?0o777:0o644),o.uid??0,o.gid??0,o.t??ago(o.age??200));
    if(type==='f'){ n.data=o.data??''; n.bin=o.bin||null; } if(type==='l') n.target=o.target; if(o.dev) n.dev=o.dev;
    fs.add(d,name,n); return n; };
  const dir=(p,mode=0o755,uid=0,gid=0,age=300)=>put(p,{type:'d',mode,uid,gid,age});
  for(const d of ['boot','dev','etc','home','media','mnt','opt','proc','root','run','srv','tmp','usr','var','usr/bin','usr/sbin','usr/lib','usr/lib64','usr/local/bin','usr/local/sbin','usr/share','var/log','var/tmp','var/spool','var/www/html','etc/skel','etc/ssh','etc/systemd/system/multi-user.target.wants'])
    dir('/'+d,{tmp:0o1777,'var/tmp':0o1777,root:0o550,proc:0o555}[d]??0o755);
  fs.root.kids.get('proc').mode=0o555;
  for(const [l,t] of [['bin','usr/bin'],['sbin','usr/sbin'],['lib','usr/lib'],['lib64','usr/lib64']]) put('/'+l,{target:t,age:300});
  /* コマンドの実体 */
  const notInst=new Set(Object.values(PKG_DB).filter(p=>!p.inst).flatMap(p=>p.bins));   // 未インストールのパッケージのコマンドは置かない（dnf install で入る）
  for(const [n,c] of Object.entries(CMDS)) if(!notInst.has(n)) put(`${c.dir}/${n}`,{mode:SUID[n]??0o755,bin:{kind:'elf',cmd:n},age:120});
  for(const n of Object.keys(NOT_HERE)) if(!CMDS[n]&&!notInst.has(n)) put(`${SBIN.has(n)?'/usr/sbin':'/usr/bin'}/${n}`,{mode:SUID[n]??0o755,bin:{kind:'elf',cmd:n},age:120});
  put('/usr/bin/[',{mode:0o755,bin:{kind:'elf',cmd:'test'},age:120});
  /* RHEL 系には、シェルの組み込みコマンドを呼ぶだけの小さなスクリプトが /usr/bin にある。
     そのため sudo cd はエラーにならないが、別のプロセスで移動するだけで、今のシェルの場所は変わらない */
  for(const n of ['cd','umask','alias','unalias','type']) put('/usr/bin/'+n,{mode:0o755,data:`#!/usr/bin/sh\nbuiltin ${n} "$@"\n`,age:400});
  for(const [k,s] of Object.entries(SERVICES)) put(`/usr/lib/systemd/system/${k}.service`,{data:`[Unit]\nDescription=${s.desc}\nAfter=network.target\n\n[Service]\nType=simple\nExecStart=/usr/sbin/${s.bin}\n\n[Install]\nWantedBy=multi-user.target\n`,age:120});
  for(const t of ['multi-user','graphical','rescue','emergency','poweroff','reboot']) put(`/usr/lib/systemd/system/${t}.target`,{data:`[Unit]\nDescription=${t==='multi-user'?'Multi-User System':t==='graphical'?'Graphical Interface':t[0].toUpperCase()+t.slice(1)+' Mode'}\n`,age:300});
  put('/etc/systemd/system/default.target',{target:'/usr/lib/systemd/system/multi-user.target',age:300});
  for(const [k,s] of Object.entries(SERVICES)) if(s.on) put(`/etc/systemd/system/multi-user.target.wants/${k}.service`,{target:`/usr/lib/systemd/system/${k}.service`,age:150});
  /* /etc */
  const users=[...PASSWD_BASE];
  put('/etc/passwd',{data:users.map(l=>l+'\n').join(''),age:30});
  const groups=['root:x:0:','bin:x:1:','daemon:x:2:','sys:x:3:','adm:x:4:','tty:x:5:','disk:x:6:','lp:x:7:','mem:x:8:','kmem:x:9:','wheel:x:10:student','mail:x:12:','users:x:100:',
    'nobody:x:65534:','dbus:x:81:','systemd-coredump:x:997:','chrony:x:996:','sshd:x:74:','apache:x:48:','student:x:1000:','guest:x:1001:',`${P.group}:x:1100:student`];
  put('/etc/group',{data:groups.map(l=>l+'\n').join(''),age:30});
  const day=Math.floor(T/DAY)-30;
  const shadow=users.map(l=>{ const n=l.split(':')[0]; const h=n==='root'?pwHash(P.rootpw,'Rt0Pq8wLx2Vn5Kd1'):n==='student'?pwHash(P.stupw,'St9Hm3Jc6Fp1Qw4Z'):n==='guest'?'!!':'*'; return `${n}:${h}:${day}:0:99999:7:::`; });
  put('/etc/shadow',{data:shadow.map(l=>l+'\n').join(''),mode:0,age:30});
  put('/etc/gshadow',{data:groups.map(l=>`${l.split(':')[0]}:!::${l.split(':')[3]||''}\n`).join(''),mode:0,age:30});
  for(const [k,v] of Object.entries(SKEL)) put('/etc/skel/'+k,{data:v,age:300});
  put('/etc/hostname',{data:HOST+'\n'});
  put('/etc/hosts',{data:'127.0.0.1   localhost localhost.localdomain localhost4 localhost4.localdomain4\n::1         localhost localhost.localdomain localhost6 localhost6.localdomain6\n192.168.10.20  server1\n192.168.10.30  db1\n'});
  put('/etc/resolv.conf',{data:'# Generated by NetworkManager\nsearch example.lan\nnameserver 192.168.10.1\n'});
  put('/etc/nsswitch.conf',{data:'passwd:     files\nshadow:     files\ngroup:      files\nhosts:      files dns myhostname\nservices:   files\n'});
  put('/etc/fstab',{data:'#\n# /etc/fstab\n#\n/dev/mapper/vg0-root   /       xfs     defaults        0 0\nUUID=6a1f3e2c-41d5-4c7e-9b1a-1f2d3c4b5a69 /boot xfs defaults 0 0\n/dev/mapper/vg0-swap   none    swap    defaults        0 0\n'});
  put('/etc/os-release',{data:'NAME="Practice Linux"\nVERSION="9.4"\nID="practice"\nID_LIKE="rhel centos fedora"\nVERSION_ID="9.4"\nPRETTY_NAME="Practice Linux 9.4（練習用の架空のディストリビューション）"\n'});
  put('/etc/services',{data:'# /etc/services excerpt\nftp-data        20/tcp\nftp             21/tcp\nssh             22/tcp          # The Secure Shell (SSH) Protocol\ntelnet          23/tcp\nsmtp            25/tcp          mail\ndomain          53/tcp          # name-domain server\ndomain          53/udp\nhttp            80/tcp          www www-http    # WorldWideWeb HTTP\npop3            110/tcp         pop-3           # POP version 3\nntp             123/udp                         # Network Time Protocol\nimap            143/tcp         imap2           # Interim Mail Access Proto v2\nsnmp            161/udp\nhttps           443/tcp                         # http protocol over TLS/SSL\nsubmission      587/tcp\nimaps           993/tcp\npop3s           995/tcp\n'});
  put('/etc/login.defs',{data:'MAIL_DIR\t/var/spool/mail\nPASS_MAX_DAYS\t99999\nPASS_MIN_DAYS\t0\nPASS_WARN_AGE\t7\nUID_MIN\t\t\t 1000\nUID_MAX\t\t\t60000\nGID_MIN\t\t\t 1000\nGID_MAX\t\t\t60000\nCREATE_HOME\tyes\nUMASK\t\t022\nUSERGROUPS_ENAB yes\nENCRYPT_METHOD SHA512\n'});
  put('/etc/crontab',{data:'SHELL=/bin/bash\nPATH=/sbin:/bin:/usr/sbin:/usr/bin\nMAILTO=root\n\n# Example of job definition:\n# .---------------- minute (0 - 59)\n# |  .------------- hour (0 - 23)\n# |  |  .---------- day of month (1 - 31)\n# |  |  |  .------- month (1 - 12) OR jan,feb,mar,apr ...\n# |  |  |  |  .---- day of week (0 - 6) (Sunday=0 or 7) OR sun,mon,tue,wed,thu,fri,sat\n# |  |  |  |  |\n# *  *  *  *  * user-name  command to be executed\n'});
  put('/etc/sudoers',{mode:0o440,data:'## Allows people in group wheel to run all commands\n%wheel\tALL=(ALL)\tALL\nroot\tALL=(ALL) \tALL\nDefaults    secure_path = /sbin:/bin:/usr/sbin:/usr/bin\n'});
  dir('/etc/sudoers.d',0o750);
  put('/etc/ssh/sshd_config',{mode:0o600,data:'#\t$OpenBSD: sshd_config,v 1.104 2021/07/02 05:11:21 dtucker Exp $\n\n# To modify the system-wide sshd configuration, create a  *.conf  file under\n#  /etc/ssh/sshd_config.d/  which will be automatically included below\nInclude /etc/ssh/sshd_config.d/*.conf\n\n#Port 22\n#ListenAddress 0.0.0.0\n\n#PermitRootLogin prohibit-password\n#PubkeyAuthentication yes\nAuthorizedKeysFile\t.ssh/authorized_keys\n\n#PasswordAuthentication yes\nUsePAM yes\nX11Forwarding yes\nSubsystem\tsftp\t/usr/libexec/openssh/sftp-server\n'});
  put('/etc/ssh/ssh_config',{data:'# ssh_config excerpt\nInclude /etc/ssh/ssh_config.d/*.conf\n#   Port 22\n'});
  dir('/etc/ssh/sshd_config.d',0o700); put('/etc/ssh/sshd_config.d/50-redhat.conf',{mode:0o600,data:'SyslogFacility AUTHPRIV\nChallengeResponseAuthentication no\n'});
  put('/etc/pam.d/sshd',{data:'#%PAM-1.0\nauth       substack     password-auth\naccount    required     pam_nologin.so\naccount    include      password-auth\npassword   include      password-auth\nsession    include      password-auth\n'});
  put('/etc/sysconfig/sshd',{mode:0o640,data:'# Configuration file for the sshd service.\n'});
  put('/etc/httpd/conf/httpd.conf',{data:'ServerRoot "/etc/httpd"\nListen 80\nUser apache\nGroup apache\nServerAdmin root@localhost\nDocumentRoot "/var/www/html"\nErrorLog "logs/error_log"\n'});
  put('/etc/chrony.conf',{data:'pool 2.pool.ntp.org iburst\ndriftfile /var/lib/chrony/drift\nmakestep 1.0 3\nrtcsync\n'});
  put('/etc/logrotate.conf',{data:'# rotate log files weekly\nweekly\n\n# keep 4 weeks worth of backlogs\nrotate 4\n\n# create new (empty) log files after rotating old ones\ncreate\n\ninclude /etc/logrotate.d\n'});
  put('/etc/rsyslog.conf',{data:'*.info;mail.none;authpriv.none;cron.none                /var/log/messages\nauthpriv.*                                              /var/log/secure\nmail.*                                                  -/var/log/maillog\ncron.*                                                  /var/log/cron\n'});
  /* 定期実行（cron・at）。RHEL 系では cron.deny と at.deny が空のファイルで用意されている（＝全員が使える） */
  put('/etc/cron.deny',{data:'',age:300}); put('/etc/at.deny',{data:'',age:300});
  put('/etc/cron.d/0hourly',{data:'# Run the hourly jobs\nSHELL=/bin/bash\nPATH=/sbin:/bin:/usr/sbin:/usr/bin\nMAILTO=root\n01 * * * * root run-parts /etc/cron.hourly\n',age:300});
  put('/etc/anacrontab',{data:'# /etc/anacrontab: configuration file for anacron\n\nSHELL=/bin/sh\nPATH=/sbin:/bin:/usr/sbin:/usr/bin\nMAILTO=root\n# the maximal random delay added to the base delay of the jobs\nRANDOM_DELAY=45\n# the jobs will be started during the following hours only\nSTART_HOURS_RANGE=3-22\n\n#period in days   delay in minutes   job-identifier   command\n1\t5\tcron.daily\t\tnice run-parts /etc/cron.daily\n7\t25\tcron.weekly\t\tnice run-parts /etc/cron.weekly\n@monthly 45\tcron.monthly\t\tnice run-parts /etc/cron.monthly\n',age:300});
  put('/etc/cron.hourly/0anacron',{mode:0o755,data:'#!/usr/bin/sh\n# anacron を 1 時間ごとに起こして、日次・週次・月次の処理が済んでいるか確かめる\n/usr/sbin/anacron -s\n',age:300});
  put('/etc/cron.daily/logrotate',{mode:0o755,data:'#!/bin/sh\n/usr/sbin/logrotate /etc/logrotate.conf\n',age:300});
  dir('/etc/cron.weekly'); dir('/etc/cron.monthly');
  dir('/etc/logrotate.d'); put('/etc/logrotate.d/rsyslog',{data:'/var/log/cron\n/var/log/maillog\n/var/log/messages\n/var/log/secure\n/var/log/spooler\n{\n    missingok\n    sharedscripts\n    postrotate\n        /usr/bin/systemctl -s HUP kill rsyslog.service >/dev/null 2>&1 || true\n    endscript\n}\n',age:300});
  /* アカウント作成の既定値と、利用者ごとの資源の上限 */
  put('/etc/default/useradd',{data:'# useradd defaults file\nGROUP=100\nHOME=/home\nINACTIVE=-1\nEXPIRE=\nSHELL=/bin/bash\nSKEL=/etc/skel\nCREATE_MAIL_SPOOL=yes\n',mode:0o644,age:300});
  put('/etc/security/limits.conf',{data:'# /etc/security/limits.conf\n#\n#<domain>      <type>  <item>         <value>\n#\n#*               soft    core            0\n#@student        hard    nproc           20\n\n# End of file\n',age:300});
  /* パッケージの取得元（リポジトリ）と dnf の設定 */
  for(const [r,label,sub] of [['baseos','BaseOS','BaseOS'],['appstream','AppStream','AppStream'],['extras','Extras','extras']])
    put(`/etc/yum.repos.d/practice-${r}.repo`,{data:`[${r}]\nname=Practice Linux $releasever - ${label}\nbaseurl=http://repo.example.lan/practice/$releasever/${sub}/$basearch/os/\ngpgcheck=1\nenabled=1\ngpgkey=file:///etc/pki/rpm-gpg/RPM-GPG-KEY-practice\n`,age:300});
  put('/etc/dnf/dnf.conf',{data:'[main]\ngpgcheck=1\ninstallonly_limit=3\nclean_requirements_on_remove=True\nbest=True\nskip_if_unavailable=False\n',age:300});
  /* ログ（journald）・ファイル名データベース（updatedb）・ロケール */
  put('/etc/systemd/journald.conf',{data:'#  This file is part of systemd.\n# Entries in this file show the compile time defaults.\n\n[Journal]\n#Storage=auto\n#Compress=yes\n#SystemMaxUse=\n#MaxRetentionSec=\n#ForwardToSyslog=no\n',age:300});
  dir('/var/log/journal',0o2755,0,0);
  put('/etc/updatedb.conf',{data:'PRUNE_BIND_MOUNTS = "yes"\nPRUNEFS = "9p afs autofs binfmt_misc cgroup cgroup2 devpts devtmpfs fuse.sshfs nfs nfs4 proc ramfs securityfs sysfs tmpfs tracefs"\nPRUNENAMES = ".git .hg .svn"\nPRUNEPATHS = "/afs /media /mnt /net /sfs /tmp /udev /var/cache/ccache /var/lib/yum/yumdb /var/lib/dnf/yumdb /var/spool/cups /var/tmp"\n',age:300});
  put('/etc/locale.conf',{data:'LANG="C.UTF-8"\n',age:300});
  put('/etc/vconsole.conf',{data:'KEYMAP="jp106"\nFONT="eurlatgr"\n',age:300});
  put('/etc/ld.so.conf',{data:'include ld.so.conf.d/*.conf\n'});
  put('/etc/profile',{data:'# /etc/profile\n# System wide environment and startup programs, for login setup\n'});
  put('/etc/bashrc',{data:'# /etc/bashrc\n# System wide functions and aliases\n'});
  put('/etc/default/grub',{data:'GRUB_TIMEOUT=5\nGRUB_DEFAULT=saved\nGRUB_CMDLINE_LINUX="crashkernel=1G-4G:192M rd.lvm.lv=vg0/root rd.lvm.lv=vg0/swap"\n'});
  put('/etc/localtime',{target:'../usr/share/zoneinfo/Asia/Tokyo'}); put('/usr/share/zoneinfo/Asia/Tokyo',{data:'TZif2',age:300});
  /* /boot /dev /proc */
  put('/boot/vmlinuz-5.14.0-427.el9.x86_64',{mode:0o755,bin:{kind:'elf',cmd:'vmlinuz'},age:60});
  put('/boot/initramfs-5.14.0-427.el9.x86_64.img',{mode:0o600,data:'',bin:{kind:'gz',name:'',inner:{kind:'text',data:'x'.repeat(4000)}},age:60});
  dir('/boot/grub2',0o700); put('/boot/grub2/grub.cfg',{mode:0o600,data:'set default="0"\n'});
  for(const [n,dv,m,g] of [['null',[1,3],0o666,0],['zero',[1,5],0o666,0],['random',[1,8],0o666,0],['tty',[5,0],0o666,5],['sda',[8,0],0o660,6],['sda1',[8,1],0o660,6],['sda2',[8,2],0o660,6],['sdb',[8,16],0o660,6],['sdb1',[8,17],0o660,6]])
    put('/dev/'+n,{type:n.startsWith('sda')?'b':'c',dev:dv,mode:m,gid:g,age:0});
  put('/proc/version',{mode:0o444,data:'Linux version 5.14.0-427.el9.x86_64 (mockbuild@practice) (gcc (GCC) 11.4.1) #1 SMP PREEMPT_DYNAMIC\n',age:0});
  put('/proc/cpuinfo',{mode:0o444,data:'processor\t: 0\nvendor_id\t: GenuineIntel\nmodel name\t: Intel(R) Xeon(R) CPU\ncpu cores\t: 2\n\nprocessor\t: 1\nvendor_id\t: GenuineIntel\nmodel name\t: Intel(R) Xeon(R) CPU\ncpu cores\t: 2\n',age:0});
  put('/proc/meminfo',{mode:0o444,data:'MemTotal:        3764292 kB\nMemFree:         2746828 kB\nMemAvailable:    3137276 kB\nSwapTotal:       2097148 kB\nSwapFree:        2097148 kB\n',age:0});
  put('/proc/partitions',{mode:0o444,data:'major minor  #blocks  name\n\n   8        0   20971520 sda\n   8        1    1048576 sda1\n   8        2   19921920 sda2\n   8       16   10485760 sdb\n   8       17   10484736 sdb1\n',age:0});
  fs.get('/proc').mode=0o555;
  /* /root /var */
  for(const [k,v] of Object.entries(SKEL)) put('/root/'+k,{data:v,mode:0o644,age:300});
  put('/root/anaconda-ks.cfg',{mode:0o600,data:'#version=RHEL9\n',age:300});
  put('/var/log/messages',{mode:0o600,data:`${MON[jst(T).getUTCMonth()]} ${String(jst(T).getUTCDate()).padStart(2)} 09:00:01 server1 systemd[1]: Started Session 3 of User student.\n`,age:0});
  put('/var/log/secure',{mode:0o600,data:'sshd[1500]: Accepted password for student from 192.168.10.1 port 51022 ssh2\n',age:0});
  put('/var/log/cron',{mode:0o600,data:'',age:0});
  put('/var/log/dnf.log',{mode:0o644,data:'INFO --- logging initialized ---\n',age:3});
  dir('/var/log/httpd',0o700);
  dir('/var/spool/cron',0o700); dir('/var/spool/mail',0o775,0,12);
  put('/var/spool/mail/student',{mode:0o660,uid:1000,gid:12,age:60}); put('/var/spool/mail/guest',{mode:0o660,uid:1001,gid:12,age:40});
  put('/var/www/html/index.html',{data:'<h1>It works</h1>\n',age:10});
  /* ホームディレクトリ */
  dir('/home/guest',0o700,1001,1001,40); for(const [k,v] of Object.entries(SKEL)) put('/home/guest/'+k,{data:v,uid:1001,gid:1001,age:40});
  dir('/home/student',0o700,1000,1000,60);
  for(const [k,v] of Object.entries(SKEL)) put('/home/student/'+k,{data:v,uid:1000,gid:1000,age:60});
  for(const f of P.files){ if(f.type==='d') dir('/home/student/'+f.path,0o755,1000,1000,f.age??5); else put('/home/student/'+f.path,{data:f.data,uid:1000,gid:1000,mode:f.mode??0o644,age:f.age??5,t:f.t}); }
  /* /home/student 以下の中間ディレクトリは student のものにする */
  const fix=n=>{ for(const v of n.kids.values()){ if(v.type==='d'&&v.uid===0){ v.uid=1000; v.gid=1000; v.mode=0o755; } if(v.type==='d') fix(v); } };
  fix(fs.get('/home/student'));
  return fs;
}
