/* ccna-ui.js — 「CCNA 実習」「CCNA 問題」「出題範囲」タブの画面
 *
 * index.html の画面側スクリプト（$, esc, store, settings, strictFn, shuffle, Term, curTab, showTab）を使う。
 * 記録は localStorage の rtdrill.ccna.v1 に {q:{問題ID:{n,ok}}, labs:{課題ID:{best,total,done}}} で保存する。
 * NetView（構成図・アドレス表・機器タブ・コンソール）は「通し練習」（ccna-exam.js）の実技問題でも使う。
 */
(function(){
"use strict";
const CC=window.CCNA, {Net,Con,PcCon}=CC, {LABS,makeG}=window.CCNA_LABS, {DOMAINS,OBJ,Q,GEN}=window.CCNA_QUIZ;
const KEY='rtdrill.ccna.v1';
const db=store.get(KEY,{}); db.q=db.q||{}; db.labs=db.labs||{};
const save=()=>store.set(KEY,db);
const pct=(ok,n)=>n?Math.round(100*ok/n):null;
const barHtml=p=>p==null?'—':`<span class="bar${p<60?' low':''}"><i style="width:${p}%"></i></span>${p}%`;
const domOf=o=>+String(o).split('.')[0];
const objKeys=Object.keys(OBJ);
const CC_KIND={ISR4331:'router',C2960:'switch',PC:'pc'};

/* ================= 模擬ネットワークの画面部品 ================= */
function termDom(name,kind){
  const el=document.createElement('div'); el.className='term'; el.hidden=true; el.dataset.dev=name;
  el.innerHTML=`<div class="term-bar"><span><span class="dot"></span>${esc(name)} - ${kind==='pc'?'コマンドプロンプト':'コンソール'}</span><span>${kind==='pc'?'help でコマンド一覧':'9600 8N1'}</span></div>`+
    `<div class="t-scroll"><pre class="t-out"></pre><div class="t-in"><span class="t-pr"></span><input class="t-inp" aria-label="${esc(name)} のコマンド入力" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false"></div></div>`;
  return el;
}

/* 構成図・アドレス表・機器タブ・コンソール・キーバーを root の中に作り、課題 L の模擬ネットワークを動かす */
class NetView{
  constructor(root){
    this.root=root; this.L=null; this.net=null; this.cons={}; this.terms={}; this.cur=null; this.loading=false; this.onAfter=null;
    root.innerHTML=`<svg class="topo" role="group" aria-label="構成図。機器を押すとその機器のコンソールに切り替わる"></svg>`+
      `<details class="addrbox" open><summary>アドレス表</summary><div class="tablebox"><table class="stable"></table></div></details>`+
      `<div class="devtabs" role="tablist" aria-label="操作する機器"></div><div class="terms"></div>`+
      `<div class="keybar"><button data-k="tab">Tab</button><button data-k="up">↑</button><button data-k="down">↓</button><button data-k="z">Ctrl+Z</button><button data-k="c">Ctrl+C</button></div>`+
      `<p class="keyhelp">構成図の機器かタブを押すと、その機器のコンソールに切り替わります。<kbd>Tab</kbd> 補完　<kbd>↑</kbd><kbd>↓</kbd> 履歴　<kbd>Ctrl+Z</kbd> 設定モード終了。設定モードからの show は <code>do</code> を付けます。</p>`;
    const q=s=>root.querySelector(s);
    this.topo=q('.topo'); this.table=q('.addrbox table'); this.tabs=q('.devtabs'); this.box=q('.terms');
    this.tabs.addEventListener('click',e=>{ const b=e.target.closest('button'); if(b) this.showDev(b.dataset.dev); });
    this.topo.addEventListener('click',e=>{ const g=e.target.closest('.node'); if(g&&!g.classList.contains('hubn')) this.showDev(g.dataset.dev); });
    this.topo.addEventListener('keydown',e=>{ if(e.key!=='Enter'&&e.key!==' ') return; const g=e.target.closest('.node'); if(g&&!g.classList.contains('hubn')){ e.preventDefault(); this.showDev(g.dataset.dev); } });
    q('.keybar').addEventListener('click',e=>{ const b=e.target.closest('button'); if(!b||!this.cur) return;
      const t=this.terms[this.cur], s=t.sim, k=b.dataset.k;
      if(k==='tab') t.tab(); else if(k==='up') t.histMove(-1); else if(k==='down') t.histMove(1);
      else if(k==='z'){ t.inp.value=''; s.ctrlZ(); } else if(k==='c'){ t.inp.value=''; s.ctrlC(); }
      t.focus(); });
    // ログが出た非表示の機器のタブに印を付ける
    new MutationObserver(ms=>{ if(this.loading) return; for(const m of ms){ const el=m.target.closest&&m.target.closest('.term'); if(!el||el.dataset.dev===this.cur) continue;
      const b=this.tabs.querySelector(`button[data-dev="${CSS.escape(el.dataset.dev)}"]`); if(b) b.classList.add('unread'); } })
      .observe(this.box,{childList:true,subtree:true});
  }
  load(L){
    this.L=L; this.loading=true;   // 開いた直後の表示では「新着」の印を付けない（最後に戻す）
    const net=new Net(); this.net=net;
    for(const [n,m] of L.devices) net.add(n,m);
    // hubs: 課題の図には出すが操作しない「ただの集線装置」。中身は設定なしの 2960
    for(const h of L.hubs||[]){ const d=net.add(h.name,'C2960'); d.hub=true; d.c.hostname=h.name; }
    for(const [a,b] of L.links) net.link(a,b);
    for(const h of L.hubs||[]){ net.link(`${h.dev}:${h.port}`,`${h.name}:g0/1`); h.members.forEach((m,i)=>net.link(`${h.name}:fa0/${i+1}`,m)); }
    this.box.textContent=''; this.cons={}; this.terms={};
    for(const [n] of L.devices){ const d=net.devs[n], el=termDom(n,d.kind); this.box.appendChild(el);
      const t=new Term(el); this.terms[n]=t;
      const c=d.kind==='pc'?new PcCon(net,d,t):new Con(net,d,t,strictFn); c.onAfter=()=>{ this.drawTopo(); if(this.onAfter) this.onAfter(); }; this.cons[n]=c; }
    for(const [n,lines] of Object.entries(L.init||{})) this.cons[n].script(lines);
    for(const [n,p] of Object.entries(L.pcs||{})){ const e=net.devs[n].eth;
      if(p.dhcp) e.dhcp=true;
      if(p.ip){ e.ip=p.ip; e.mask=p.mask; e.gw=p.gw||null; }
      if(p.v6auto) e.v6auto=true;
      if(p.v6){ const [a,l]=p.v6.split('/'); e.v6.push({a:CC.v6(a),l:+l}); e.v6gw=p.v6gw||null; } }
    net.compute();   // 最初の計算ではログを出さない（Net.quiet）
    for(const [n] of L.devices){
      this.terms[n].print(net.devs[n].kind==='pc'?'help でコマンド一覧を表示します':'Press RETURN to get started.','dim');
      this.cons[n].refresh(); }
    this.table.innerHTML=`<thead><tr><th>機器</th><th>インタフェース</th><th>アドレス</th><th>備考</th></tr></thead><tbody>`+
      L.table.map(r=>`<tr>${r.map((c,i)=>`<td${i===2?' class="n"':''}>${esc(c)}</td>`).join('')}</tr>`).join('')+'</tbody>';
    this.tabs.innerHTML=L.devices.map(([n,m])=>`<button role="tab" data-dev="${esc(n)}" aria-selected="false"><span class="dk ${CC_KIND[m]}"></span>${esc(n)}</button>`).join('');
    this.drawTopo();
    // 最初に開くのは、最初の作業の対象機器（「R1, R2」なら R1）
    const first=(L.tasks[0].on.match(/[A-Za-z0-9]+/)||[])[0];
    this.showDev(net.devs[first]&&!net.devs[first].hub?first:L.devices.find(([,m])=>m!=='PC')[0]);
    queueMicrotask(()=>{ this.loading=false; });   // MutationObserver の通知（先に積まれた microtask）の後に戻る
    return this;
  }
  showDev(name){
    this.cur=name;
    for(const el of this.box.querySelectorAll('.term')) el.hidden=el.dataset.dev!==name;
    for(const b of this.tabs.querySelectorAll('button')){ b.setAttribute('aria-selected',String(b.dataset.dev===name)); if(b.dataset.dev===name) b.classList.remove('unread'); }
    const t=this.terms[name]; if(t){ t.scroll(); t.focus(); }
    for(const g of this.topo.querySelectorAll('.node')) g.classList.toggle('sel',g.dataset.dev===name);
  }
  focus(){ const t=this.terms[this.cur]; if(t) t.focus(); }
  /* 採点：状態を変えないよう dryRun の中で評価する。chk は真偽値か {ok,got} を返す */
  runChecks(){
    const net=this.net, G=makeG(net);
    const ev=f=>{ try{ const r=net.dryRun(()=>f(G)); return r&&typeof r==='object'?{ok:!!r.ok,got:r.got}:{ok:!!r}; }
      catch(e){ console.error(e); return {ok:false,got:'（採点中にエラー）'}; } };
    return {tasks:this.L.tasks.map(t=>ev(t.chk)),verify:this.L.verify.map(v=>ev(v.chk))};
  }
  stats(){ let cmds=0,errs=0; for(const c of Object.values(this.cons)){ cmds+=c.stats.cmds; errs+=c.stats.errs||0; } return {cmds,errs}; }
  /* 構成図（SVG） */
  drawTopo(){
    const SVGW=640, SVGH=250, L=this.L, net=this.net, st=net.st||{phys:{}};
    const P={}; for(const [n,[x,y]] of Object.entries(L.pos)) P[n]=[28+x/100*(SVGW-56),22+y/100*(SVGH-50)];
    for(const h of L.hubs||[]){ const pts=[P[h.dev],...h.members.map(m=>P[m])].filter(Boolean);
      const mx=pts.slice(1).reduce((s,p)=>s+p[0],0)/(pts.length-1), my=pts.slice(1).reduce((s,p)=>s+p[1],0)/(pts.length-1);
      P[h.name]=[(P[h.dev][0]+mx)/2,(P[h.dev][1]+my)/2]; }
    const links=net.links.map(l=>({a:l.a,b:l.b}));
    const short=p=>p==='eth0'?'':(CC.ifParse(p)||{short:p}).short;
    const up=(e)=>{ const s=st.phys[e.dev+'|'+e.port]; return !!(s&&s.line); };
    let s='';
    // 同じ 2 台を結ぶ線が複数あるとき（EtherChannel など）は、線の横方向に少しずつずらす
    const pairKey=l=>[l.a.dev,l.b.dev].sort().join('|'), pairN={}, pairI={};
    links.forEach(l=>{ const k=pairKey(l); pairN[k]=(pairN[k]||0)+1; });
    for(const l of links){ let A=P[l.a.dev], B=P[l.b.dev]; if(!A||!B) continue;
      const k=pairKey(l), idx=pairI[k]=(pairI[k]||0)+1;
      let off=0;
      if(pairN[k]>1){ off=(idx-1-(pairN[k]-1)/2)*9; const len=Math.hypot(B[0]-A[0],B[1]-A[1])||1, ox=-(B[1]-A[1])/len*off, oy=(B[0]-A[0])/len*off;
        A=[A[0]+ox,A[1]+oy]; B=[B[0]+ox,B[1]+oy]; }
      const ok=up(l.a)&&up(l.b);
      s+=`<line class="lk${ok?' up':''}" x1="${A[0]}" y1="${A[1]}" x2="${B[0]}" y2="${B[1]}"/>`;
      if(idx>1) continue;   // 平行線のポート名は 1 本目にまとめて出す
      const same=links.filter(x=>pairKey(x)===k);
      for(const [e,F,T] of [[l.a,A,B],[l.b,B,A]]){ if(net.devs[e.dev].hub) continue;
        const lbl=same.map(x=>short((x.a.dev===e.dev?x.a:x.b).port)).filter(Boolean).join(', '); if(!lbl) continue;
        // 機器から少し離れた線上に置き、線の横へずらして重なりを減らす
        const dx=T[0]-F[0], dy=T[1]-F[1], len=Math.hypot(dx,dy)||1, r=Math.min(0.45,(same.length>1?64:52)/len);
        // 平行線は外側（ずらした向き）に出す。F→T の向きで法線が反転するので A 側か B 側かで符号を合わせる
        const nx=-dy/len, ny=dx/len, side=off?Math.sign(off)*(F===A?1:-1)*1.5:(ny>0?-1:1);
        const g=8+18*Math.abs(dy)/len;   // 縦に近い線ほど横へ離す（機器名と重ならないように）
        const x=F[0]+dx*r+nx*g*side, y=F[1]+dy*r+ny*g*side+3;
        s+=`<text class="pl" x="${x.toFixed(1)}" y="${y.toFixed(1)}">${esc(lbl)}</text>`; } }
    for(const n of Object.keys(P)){ const d=net.devs[n]; if(!d) continue; const [x,y]=P[n];
      let shape;
      if(d.hub) shape=`<rect class="hub" x="${x-16}" y="${y-8}" width="32" height="16" rx="3"/>`;
      else if(d.kind==='router') shape=`<circle class="rt" cx="${x}" cy="${y}" r="15"/><path class="ic" d="M${x-7} ${y-3}h14l-3-3M${x+7} ${y+3}h-14l3 3"/>`;
      else if(d.kind==='switch') shape=`<rect class="swc" x="${x-20}" y="${y-11}" width="40" height="22" rx="3"/><path class="ic" d="M${x-10} ${y-4}h20l-3-3M${x+10} ${y+4}h-20l3 3"/>`;
      else shape=`<rect class="pc" x="${x-13}" y="${y-10}" width="26" height="17" rx="2"/><path class="ic" d="M${x-7} ${y+11}h14"/>`;
      const lbl=d.hub?'':`<text class="nl" x="${x}" y="${y+(d.kind==='pc'?26:d.kind==='router'?29:26)}">${esc(n)}</text>`;
      s+=`<g class="node${d.hub?' hubn':''}${n===this.cur?' sel':''}" data-dev="${esc(n)}"${d.hub?'':' tabindex="0" role="button" aria-label="'+esc(n)+' のコンソールを開く"'}>${shape}${lbl}${d.hub?`<title>${esc(n)}（設定不要のスイッチ）</title>`:''}</g>`; }
    this.topo.setAttribute('viewBox',`0 0 ${SVGW} ${SVGH}`);
    this.topo.innerHTML=s;
  }
}

/* ================= CCNA 実習 ================= */
const lab={view:null,graded:false,showAns:false,res:null,
  get L(){ return this.view.L; }, get net(){ return this.view.net; }, get cons(){ return this.view.cons; }, get terms(){ return this.view.terms; }, get cur(){ return this.view.cur; }};

function loadLab(id){
  const L=LABS.find(x=>x.id===id)||LABS[0]; lab.graded=false; lab.showAns=false; lab.res=null;
  lab.view.load(L);
  renderLab(); $('#labSel').value=L.id;
  $('#labResult').hidden=true; $('#labAns').textContent='解答例を表示';
  markLab(liveOn()?runChecks():null);
}
const runChecks=()=>lab.view.runChecks();
const liveOn=()=>$('#labLive').checked;

function renderLab(){
  const L=lab.L;
  $('#labTitle').textContent=L.title;
  $('#labLevel').textContent=L.level;
  $('#labObj').innerHTML=L.obj.map(o=>`<span class="v" title="${esc(OBJ[o]||'')}">${esc(o)}</span>`).join(' ');
  $('#labLead').textContent=L.lead;
  $('#labTasks').innerHTML=L.tasks.map((t,i)=>`<li data-i="${i}"><span class="num">${i+1}</span><span class="txt"><span class="on">${esc(t.on)}</span>${t.t}</span><span class="mark"></span></li>`).join('');
  $('#labVerify').innerHTML=L.verify.map((v,i)=>`<li data-i="${i}"><span class="num">確</span><span class="txt">${esc(v.t)}</span><span class="mark"></span></li>`).join('');
  $('#labNotes').innerHTML=L.notes.map(n=>`<li>${n}</li>`).join('');
}

function markLab(res){
  lab.res=res;
  const L=lab.L;
  document.querySelectorAll('#labTasks li').forEach((li,i)=>{
    const r=res&&res.tasks[i]; li.classList.remove('ok','ng'); li.querySelector('.mark').textContent='';
    const old=li.querySelector('.fix'); if(old) old.remove();
    if(r){ li.classList.add(r.ok?'ok':'ng'); li.querySelector('.mark').textContent=r.ok?'○':'×'; }
    const fix=[];
    if(r&&!r.ok&&lab.graded&&r.got!=null&&r.got!=='OK') fix.push(`<span class="got">現在: ${esc(r.got)}</span>`);
    if(lab.showAns) fix.push(...L.tasks[i].ans.map(a=>`<code>${esc(a)}</code>`));
    if(fix.length){ const d=document.createElement('div'); d.className='fix'; d.innerHTML=fix.join(''); li.appendChild(d); }
  });
  document.querySelectorAll('#labVerify li').forEach((li,i)=>{
    const r=res&&res.verify[i]; li.classList.remove('ok','ng'); li.querySelector('.mark').textContent='';
    if(r){ li.classList.add(r.ok?'ok':'ng'); li.querySelector('.mark').textContent=r.ok?'○':'×'; }
  });
}

function gradeLab(){
  const res=runChecks(); lab.graded=true;
  const tOk=res.tasks.filter(r=>r.ok).length, vOk=res.verify.filter(r=>r.ok).length;
  const total=res.tasks.length+res.verify.length, score=tOk+vOk;
  const rec=db.labs[lab.L.id]||{best:0,total}; rec.total=total; rec.best=Math.max(rec.best||0,score); if(score===total) rec.done=true; db.labs[lab.L.id]=rec; save();
  const {cmds,errs}=lab.view.stats();
  const lines=[[tOk===res.tasks.length?'good':'bad',`作業 ${tOk} / ${res.tasks.length}`],[vOk===res.verify.length?'good':'bad',`確認 ${vOk} / ${res.verify.length}（ping などで実際に確かめた結果）`],
    ['',`入力 ${cmds} 行　エラー ${errs} 回`]];
  if(score===total) lines.push(['good','すべて達成しました。「ポイント」も読んでおくと選択問題に効きます。']);
  const r=$('#labResult'); r.hidden=false;
  r.innerHTML=`<div class="score">${score}<small> / ${total}</small></div><ul>${lines.map(([k,t])=>`<li class="${k}">${esc(t)}</li>`).join('')}</ul>`;
  markLab(res); renderLabSel(); renderScope();
}

function renderLabSel(){
  const sel=$('#labSel'), v=sel.value;
  sel.innerHTML=LABS.map((L,i)=>{ const r=db.labs[L.id]; const m=r?(r.done?'✓ ':`${r.best}/${r.total} `):''; return `<option value="${L.id}">${m}${i+1}. ${esc(L.title)}</option>`; }).join('');
  if(v) sel.value=v;
}

function initLab(){
  lab.view=new NetView($('#labView'));
  lab.view.onAfter=()=>{ if(liveOn()||lab.graded) markLab(runChecks()); };
  renderLabSel();
  $('#labSel').addEventListener('change',e=>loadLab(e.target.value));
  $('#labReset').addEventListener('click',()=>loadLab(lab.L.id));
  $('#labGrade').addEventListener('click',gradeLab);
  $('#labLive').checked=store.get('rtdrill.ccna.live',false);
  $('#labLive').addEventListener('change',e=>{ store.set('rtdrill.ccna.live',e.target.checked); markLab(e.target.checked||lab.graded?runChecks():null); });
  $('#labAns').addEventListener('click',e=>{ lab.showAns=!lab.showAns; e.target.textContent=lab.showAns?'解答例を隠す':'解答例を表示'; markLab(lab.res); });
  loadLab(LABS[0].id);
}

/* ================= CCNA 問題 ================= */
const hash=s=>{ let h=5381; for(let i=0;i<s.length;i++) h=((h*33)^s.charCodeAt(i))>>>0; return h.toString(36); };
const POOL=[
  ...Q.map(q=>({id:'s'+hash(q.q+'|'+(q.ex||'')),o:q.o,make:()=>q})),
  ...GEN.map(g=>({id:g.id,o:g.o,gen:true,make:()=>Object.assign({o:g.o},g.gen())})),
];
function instance(it){
  for(let k=0;k<5;k++){ // 自動生成で選択肢が足りないときは作り直す
    const inst=it.make(); const a=[...new Set(inst.a)];
    const w=[...new Set(inst.w)].filter(x=>!a.includes(x));
    const need=a.length>1?Math.max(5-a.length,2):3;
    if(w.length>=Math.min(need,2)||k===4){ const choices=shuffle([...a,...w.slice(0,need)]); return {it,inst,a,choices,multi:a.length>1}; } }
}
const qz={mode:'practice',dom:0,obj:null,cur:null,answered:false,sel:new Set(),recent:[],sOk:0,sN:0,exam:null,tick:null};

function filtered(){ return POOL.filter(it=>(!qz.dom||domOf(it.o)===qz.dom)&&(!qz.obj||it.o===qz.obj)); }
function pickPractice(){
  let pool=filtered(); if(!pool.length) pool=POOL;
  const fresh=pool.filter(it=>!qz.recent.includes(it.id)); if(fresh.length) pool=fresh;
  const w=pool.map(it=>{ const s=db.q[it.id]; if(!s||!s.n) return 3; return 0.5+4*(1-s.ok/s.n); });
  let r=Math.random()*w.reduce((a,b)=>a+b,0); for(let i=0;i<pool.length;i++){ r-=w[i]; if(r<=0) return pool[i]; } return pool[pool.length-1];
}
function record(it,ok){ const s=db.q[it.id]||(db.q[it.id]={n:0,ok:0}); s.n++; if(ok) s.ok++; save(); }

function showQuestion(cur){
  qz.cur=cur; qz.answered=false; qz.sel=new Set();
  const {inst,choices,multi}=cur, d=DOMAINS[domOf(inst.o)-1];
  $('#cqObj').textContent=`${d.id}.0 ${d.name}　｜　${inst.o} ${OBJ[inst.o]||''}`;
  $('#cqQ').innerHTML=inst.q+(multi?`<span class="multi">（${cur.a.length} つ選べ）</span>`:'');
  const ex=$('#cqEx'); ex.hidden=!inst.ex; ex.textContent=inst.ex||'';
  $('#cqChoices').innerHTML=choices.map((c,i)=>`<button class="choice${multi?' multi':''}" data-i="${i}" aria-pressed="false"><span class="k">${i+1}</span><span class="ct">${esc(c)}</span></button>`).join('');
  $('#cqRes').hidden=true; $('#cqNext').hidden=true; $('#cqSubmit').hidden=!multi; $('#cqSubmit').disabled=true;
  $('#cqHelp').textContent=multi?'数字キーで選択・解除、Enter で回答':`数字キー（1〜${choices.length}）で回答、Enter で次へ`;
  if(qz.exam){ const E=qz.exam; $('#cqScore').textContent=`${E.i+1} / ${E.list.length}`; } else $('#cqScore').textContent=`今回 ${qz.sOk} / ${qz.sN}`;
}
function nextPractice(){ const it=pickPractice(); qz.recent.push(it.id); if(qz.recent.length>12) qz.recent.shift(); showQuestion(instance(it)); }

function choose(i){
  if(qz.answered||!qz.cur||i<0||i>=qz.cur.choices.length) return;
  if(qz.cur.multi){ if(qz.sel.has(i)) qz.sel.delete(i); else qz.sel.add(i);
    document.querySelectorAll('#cqChoices .choice').forEach((b,j)=>{ b.classList.toggle('picked',qz.sel.has(j)); b.setAttribute('aria-pressed',String(qz.sel.has(j))); });
    $('#cqSubmit').disabled=qz.sel.size===0; return; }
  qz.sel=new Set([i]); submit();
}
function submit(){
  if(qz.answered||!qz.cur||!qz.sel.size) return; qz.answered=true;
  const cur=qz.cur, right=new Set(cur.choices.map((c,j)=>cur.a.includes(c)?j:-1).filter(j=>j>=0));
  const ok=right.size===qz.sel.size&&[...qz.sel].every(j=>right.has(j));
  record(cur.it,ok);
  if(qz.exam){ qz.exam.ans.push({cur,sel:[...qz.sel],ok}); qz.exam.i++; if(qz.exam.i>=qz.exam.list.length) return finishExam(); showQuestion(qz.exam.list[qz.exam.i]); return; }
  qz.sN++; if(ok) qz.sOk++;
  document.querySelectorAll('#cqChoices .choice').forEach((b,j)=>{ b.disabled=true;
    if(right.has(j)) b.classList.add('correct'); else if(qz.sel.has(j)) b.classList.add('wrong'); else b.classList.add('dim'); });
  const r=$('#cqRes'); r.hidden=false; r.className='fres '+(ok?'good':'bad');
  r.innerHTML=`<span class="verdict">${ok?'正解':'不正解'}</span><span class="why">${esc(cur.inst.x)}</span>`;
  $('#cqSubmit').hidden=true; $('#cqNext').hidden=false; $('#cqScore').textContent=`今回 ${qz.sOk} / ${qz.sN}`; renderQStats();
}

/* 分野の比率（20/20/25/10/15/10）で n 問を割り振る。通し練習（ccna-exam.js）でも使う */
function buildExam(n){
  const cnt=DOMAINS.map(d=>Math.floor(n*d.w/100)); let rest=n-cnt.reduce((a,b)=>a+b,0);
  const order=DOMAINS.map((d,i)=>[n*d.w/100-cnt[i],i]).sort((a,b)=>b[0]-a[0]); for(let k=0;rest>0;k++,rest--) cnt[order[k%order.length][1]]++;
  const list=[];
  DOMAINS.forEach((d,di)=>{ const pool=shuffle(POOL.filter(it=>domOf(it.o)===d.id)), gens=pool.filter(it=>it.gen);
    for(let k=0;k<cnt[di];k++){ const it=k<pool.length?pool[k]:gens.length?gens[k%gens.length]:pool[k%pool.length]; list.push(instance(it)); } });
  return shuffle(list);
}
function startExam(){
  const n=+$('#cqCount').value; qz.exam={list:buildExam(n),i:0,ans:[],end:Date.now()+n*72000};
  setExamUi(true); $('#cqExamRes').hidden=true; $('#cqCard').hidden=false; showQuestion(qz.exam.list[0]);
  clearInterval(qz.tick); qz.tick=setInterval(tickExam,500); tickExam(); $('#cqCard').scrollIntoView({block:'nearest'});
}
function tickExam(){ const E=qz.exam; if(!E) return; const ms=Math.max(0,E.end-Date.now()), s=Math.ceil(ms/1000);
  $('#cqTimer').textContent=`残り ${String(Math.floor(s/60)).padStart(2,'0')}:${String(s%60).padStart(2,'0')}`; if(ms<=0) finishExam(true); }
function setExamUi(on){ $('#cqMode').disabled=on; $('#cqDom').disabled=on; $('#cqCount').disabled=on; $('#cqStart').hidden=on||qz.mode!=='exam'; $('#cqStop').hidden=!on; if(!on) $('#cqTimer').textContent=''; }
/* 間違えた選択問題の振り返り（通し練習の結果画面でも使う） */
function reviewHtml(c,a){ const {inst,choices}=c, mine=a?a.sel.map(j=>choices[j]):[];
  return `<div class="review"><div class="qcat">${esc(inst.o)} ${esc(OBJ[inst.o]||'')}</div><p>${inst.q}</p>${inst.ex?`<pre class="exhibit">${esc(inst.ex)}</pre>`:''}`+
    `<p class="mine">あなたの回答：${mine.length?mine.map(esc).join(' ／ '):'（未回答）'}</p><p class="right">正解：${c.a.map(esc).join(' ／ ')}</p><p class="why">${esc(inst.x)}</p></div>`; }
function finishExam(timeout){
  const E=qz.exam; if(!E) return; clearInterval(qz.tick); qz.exam=null; setExamUi(false); $('#cqCard').hidden=true;
  const N=E.list.length, ok=E.ans.filter(a=>a.ok).length;
  const rows=DOMAINS.map(d=>{ const xs=E.list.map((c,i)=>({c,a:E.ans[i]})).filter(o=>domOf(o.c.inst.o)===d.id); const k=xs.filter(o=>o.a&&o.a.ok).length;
    return `<tr><td>${d.id}.0 ${esc(d.name)}</td><td class="n">${k} / ${xs.length}</td><td class="n">${barHtml(pct(k,xs.length))}</td></tr>`; }).join('');
  const wrong=E.list.map((c,i)=>({c,a:E.ans[i],i})).filter(o=>!o.a||!o.a.ok);
  const box=$('#cqExamRes'); box.hidden=false;
  box.innerHTML=`<div class="result"><div class="score">${pct(ok,N)}<small> %　${ok} / ${N} 問正解${timeout?'（時間切れ）':''}</small></div>`+
    `<ul><li>未回答 ${N-E.ans.length} 問は不正解として数えています。</li><li>Cisco は合格点を公表していません。分野ごとの弱いところを見る目安にしてください。</li></ul></div>`+
    `<div class="tablebox"><table class="stable"><thead><tr><th>分野</th><th>正解</th><th>正解率</th></tr></thead><tbody>${rows}</tbody></table></div>`+
    (wrong.length?`<h2 style="margin-top:8px">間違えた問題（${wrong.length}）</h2>`+wrong.map(o=>reviewHtml(o.c,o.a)).join(''):'')+
    `<div class="factions"><button class="btn primary" id="cqAgain">もう一度受ける</button><button class="btn" id="cqToPractice">練習に戻る</button></div>`;
  $('#cqAgain').addEventListener('click',startExam);
  $('#cqToPractice').addEventListener('click',()=>{ $('#cqMode').value='practice'; setMode('practice'); });
  renderQStats(); renderScope(); box.scrollIntoView({block:'start',behavior:'smooth'});
}
function setMode(m){
  qz.mode=m; $('#cqCount').hidden=m!=='exam'; $('#cqStart').hidden=m!=='exam'; $('#cqExamRes').hidden=true;
  $('#cqDom').hidden=m==='exam'; $('#cqObjChip').hidden=m==='exam'||!qz.obj;
  if(m==='practice'){ $('#cqCard').hidden=false; nextPractice(); }
  else { $('#cqCard').hidden=true; $('#cqExamIntro').hidden=false; }
  if(m==='practice') $('#cqExamIntro').hidden=true;
}
function setObj(o){
  qz.obj=o; qz.dom=o?domOf(o):qz.dom; $('#cqDom').value=String(qz.dom);
  const chip=$('#cqObjChip'); chip.hidden=!o; if(o) chip.innerHTML=`項目 ${esc(o)} だけ <button class="x" aria-label="項目の絞り込みを解除">×</button>`;
}
function renderQStats(){
  const rows=DOMAINS.map(d=>{ let n=0,ok=0,cnt=0; POOL.filter(it=>domOf(it.o)===d.id).forEach(it=>{ cnt++; const s=db.q[it.id]; if(s){ n+=s.n; ok+=s.ok; } });
    return `<tr><td>${d.id}.0 ${esc(d.name)}</td><td class="n">${d.w}%</td><td class="n">${cnt}</td><td class="n">${n}</td><td class="n">${barHtml(pct(ok,n))}</td></tr>`; }).join('');
  $('#cqTable').innerHTML=`<thead><tr><th>分野</th><th>配点</th><th>問題数</th><th>回答数</th><th>正解率</th></tr></thead><tbody>${rows}</tbody>`;
}

function initQuiz(){
  $('#cqDom').innerHTML=`<option value="0">すべての分野</option>`+DOMAINS.map(d=>`<option value="${d.id}">${d.id}.0 ${esc(d.name)}</option>`).join('');
  $('#cqDom').addEventListener('change',e=>{ qz.dom=+e.target.value; if(qz.obj&&domOf(qz.obj)!==qz.dom) setObj(null); nextPractice(); });
  $('#cqMode').addEventListener('change',e=>setMode(e.target.value));
  $('#cqStart').addEventListener('click',()=>{ $('#cqExamIntro').hidden=true; startExam(); });
  $('#cqStop').addEventListener('click',()=>finishExam(false));
  $('#cqObjChip').addEventListener('click',e=>{ if(e.target.closest('.x')){ setObj(null); nextPractice(); } });
  $('#cqChoices').addEventListener('click',e=>{ const b=e.target.closest('.choice'); if(b) choose(+b.dataset.i); });
  $('#cqSubmit').addEventListener('click',submit);
  $('#cqNext').addEventListener('click',nextPractice);
  document.addEventListener('keydown',e=>{
    if(curTab!=='ccna'||e.ctrlKey||e.metaKey||e.altKey||e.isComposing||!qz.cur||$('#cqCard').hidden) return;
    const tag=(e.target.tagName||'').toLowerCase(); if(tag==='input'||tag==='select'||tag==='textarea') return;
    if(/^[1-9]$/.test(e.key)&&!qz.answered){ e.preventDefault(); choose(+e.key-1); }
    else if(e.key==='Enter'){ if(!qz.answered&&qz.cur.multi&&qz.sel.size){ e.preventDefault(); submit(); } else if(qz.answered&&!qz.exam){ e.preventDefault(); nextPractice(); } }
  });
  const rb=$('#cqReset');
  rb.addEventListener('click',()=>{ if(rb.dataset.armed){ db.q={}; save(); renderQStats(); renderScope(); rb.textContent='回答の記録を消す'; delete rb.dataset.armed; }
    else{ rb.dataset.armed='1'; rb.textContent='もう一度押すと消去'; setTimeout(()=>{ if(rb.dataset.armed){ delete rb.dataset.armed; rb.textContent='回答の記録を消す'; } },4000); } });
  renderQStats();
}

/* ================= 出題範囲 ================= */
function renderScope(){
  const labsFor=o=>LABS.filter(L=>L.obj.includes(o));
  let body='';
  for(const d of DOMAINS){
    const ks=objKeys.filter(k=>domOf(k)===d.id);
    let n=0,ok=0; POOL.filter(it=>domOf(it.o)===d.id).forEach(it=>{ const s=db.q[it.id]; if(s){ n+=s.n; ok+=s.ok; } });
    body+=`<tbody><tr class="dom"><th colspan="4">${d.id}.0 ${esc(d.name)}（${d.w}%）</th><th class="n">${barHtml(pct(ok,n))}</th></tr>`;
    for(const k of ks){ const its=POOL.filter(it=>it.o===k); let a=0,b=0; its.forEach(it=>{ const s=db.q[it.id]; if(s){ a+=s.n; b+=s.ok; } });
      const ls=labsFor(k);
      body+=`<tr data-o="${k}" tabindex="0"><td class="n">${k}</td><td class="txt">${esc(OBJ[k])}</td><td class="n">${its.length||'—'}</td>`+
        `<td class="labs">${ls.length?ls.map(L=>`<span class="v" title="${esc(L.title)}">${esc(L.id)}</span>`).join(' '):'—'}</td><td class="n">${a?barHtml(pct(b,a))+` <small>(${a})</small>`:'—'}</td></tr>`; }
    body+='</tbody>';
  }
  $('#scTable').innerHTML=`<thead><tr><th>項目</th><th>内容</th><th>問題</th><th>実習</th><th>正解率（回答数）</th></tr></thead>${body}`;
  $('#scLabs').innerHTML=`<thead><tr><th>課題</th><th>出題範囲</th><th>最高点</th></tr></thead><tbody>`+LABS.map((L,i)=>{ const r=db.labs[L.id];
    return `<tr data-lab="${L.id}" tabindex="0"><td>${i+1}. ${esc(L.title)}</td><td class="n">${L.obj.join(' ')}</td><td class="n">${r?(r.done?'✓ ':'')+`${r.best} / ${r.total}`:'—'}</td></tr>`; }).join('')+'</tbody>';
}
function initScope(){
  const goObj=tr=>{ setObj(tr.dataset.o); if(qz.mode!=='practice'&&!qz.exam){ $('#cqMode').value='practice'; setMode('practice'); } else if(!qz.exam) nextPractice(); location.hash='ccna'; };
  const goLab=tr=>{ $('#labSel').value=tr.dataset.lab; loadLab(tr.dataset.lab); location.hash='lab'; };
  for(const [sel,fn,attr] of [['#scTable',goObj,'data-o'],['#scLabs',goLab,'data-lab']]){
    $(sel).addEventListener('click',e=>{ const tr=e.target.closest(`tr[${attr}]`); if(tr) fn(tr); });
    $(sel).addEventListener('keydown',e=>{ if(e.key!=='Enter') return; const tr=e.target.closest(`tr[${attr}]`); if(tr){ e.preventDefault(); fn(tr); } });
  }
  renderScope();
}

/* ================= タブ切り替え時 ================= */
let started=false;
const hooks=[];   // 他のファイル（ccna-exam.js）がタブ切り替えを受け取る
function show(name){
  if(name==='lab'&&lab.view) setTimeout(()=>lab.view.focus(),0);
  if(name==='ccna'&&!qz.cur&&qz.mode==='practice') nextPractice();
  if(name==='scope') renderScope();
  hooks.forEach(f=>f(name));
}
function init(){ if(started) return; started=true; initLab(); initQuiz(); initScope(); }
init();
window.CCNA_UI={show,hooks,loadLab,lab,qz,POOL,runChecks,NetView,instance,buildExam,record,reviewHtml,renderScope,pct,barHtml,domOf};
if(['lab','ccna','scope'].includes(curTab)) show(curTab);
})();
