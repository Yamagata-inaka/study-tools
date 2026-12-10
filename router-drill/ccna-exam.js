/* ccna-exam.js — 「通し練習」タブ：CCNA 200-301 本番形式の模擬試験
 *
 * 選択問題と実技（シミュレーション）問題を 1 本の試験に混ぜて出す。本番に合わせて
 *   ・制限時間あり（他のタブを見ている間も減る）
 *   ・前の問題には戻れない
 *   ・試験中は正誤を出さない（最後にまとめて採点）
 * とする。選択問題は CCNA_UI.buildExam（分野の配点どおりに割り振る）、実技は CCNA_LABS の課題を使う。
 * 結果の履歴は localStorage の rtdrill.exam.v2 に保存する（最新 30 件）。
 */
(function(){
"use strict";
const UI=window.CCNA_UI, {LABS}=window.CCNA_LABS, {DOMAINS,OBJ}=window.CCNA_QUIZ;
const {NetView,buildExam,record,reviewHtml,renderScope,pct,barHtml,domOf}=UI;
const HKEY='rtdrill.exam.v2';
const SIM_PTS=5;      // 実技 1 問の配点（選択問題は 1 問 1 点）。このドリル独自の重み
const PASS_GUIDE=80;  // 目安の線。Cisco は合格点を公表していないので、あくまでこのドリル独自
const FORMATS=[
  {id:'full',name:'本番相当',mcq:100,sim:3,min:120},
  {id:'half',name:'ハーフ',mcq:48,sim:2,min:60},
  {id:'mini',name:'ミニ',mcq:18,sim:1,min:30},
];
const fmtOf=id=>FORMATS.find(f=>f.id===id)||FORMATS[0];
const mmss=ms=>{ const s=Math.max(0,Math.ceil(ms/1000)); return `${String(Math.floor(s/60)).padStart(2,'0')}:${String(s%60).padStart(2,'0')}`; };

const root=document.getElementById('exRoot');
root.innerHTML=`
<div id="exStart" class="exstart">
  <div class="fcard">
    <h2>CCNA 200-301 模擬試験（本番形式）</h2>
    <ul class="exrules">
      <li>選択問題と実技問題（模擬ネットワークの設定）が混ざって出ます。選択問題は分野の配点（20 / 20 / 25 / 10 / 15 / 10%）どおりに割り振ります。</li>
      <li><b>前の問題には戻れません。</b>「次へ」を押すとその問題の回答は確定します。</li>
      <li><b>試験中は正誤を表示しません。</b>採点と解説は終了後にまとめて出します。</li>
      <li>複数選択の問題は、指定された数だけ選んだときに回答として扱います。</li>
      <li>実技問題は「次へ」を押した時点の設定と、ping などの確認結果で採点します（部分点あり）。解答例や途中の判定は出ません。</li>
      <li>制限時間は他のタブを見ている間も減ります。時間切れになると、その時点で採点します。ページを再読み込みすると試験は失われます。</li>
    </ul>
    <div class="ctrls">
      <select id="exFmt" aria-label="試験の形式">${FORMATS.map(f=>`<option value="${f.id}">${f.name}：選択 ${f.mcq} 問 ＋ 実技 ${f.sim} 問・${f.min} 分</option>`).join('')}</select>
      <button class="btn primary" id="exGo">試験を開始</button>
    </div>
    <p class="keyhelp">本番は約 100 問・120 分です（問題数は回によって異なります）。数字キーで選択、<kbd>Enter</kbd> で次へ進めます。</p>
  </div>
  <div class="fstats">
    <div class="fstats-head"><h2>受験の記録</h2><button class="btn" id="exHistReset">記録を消す</button></div>
    <div class="tablebox"><table class="stable" id="exHist"></table></div>
  </div>
</div>
<div id="exRun" hidden>
  <div class="exhead">
    <span class="exno" id="exNo"></span>
    <span class="exprog"><i id="exProg"></i></span>
    <span class="timer" id="exTimer"></span>
    <button class="btn" id="exQuit">試験を終了</button>
  </div>
  <div class="fcard" id="exMcq" hidden>
    <div class="fmeta"><span class="qcat">選択問題</span></div>
    <p class="fq cq" id="exQ"></p>
    <pre class="exhibit" id="exEx" hidden></pre>
    <div class="choices one" id="exChoices"></div>
    <div class="factions"><button class="btn primary" id="exNextQ">次へ</button><span class="keyhelp" id="exHelp"></span></div>
  </div>
  <div class="exam" id="exSim" hidden>
    <aside class="sheet">
      <div class="sheet-head"><b>実技問題</b><span id="exSimTitle"></span></div>
      <p class="lab-lead" id="exSimLead"></p>
      <h3 class="subh">作業</h3>
      <ul class="items" id="exSimTasks"></ul>
      <h3 class="subh">満たすべき条件</h3>
      <ul class="items" id="exSimVerify"></ul>
      <div class="ctrls"><button class="btn primary" id="exNextS" style="margin-left:auto">次へ（回答を確定）</button></div>
    </aside>
    <div class="console" id="exView"></div>
  </div>
</div>
<div id="exResult" class="examres" hidden></div>`;

const $e=id=>document.getElementById(id);
const view=new NetView($e('exView'));
let E=null, tick=null;

/* ---------- 出題 ---------- */
function build(f){
  const items=buildExam(f.mcq).map(c=>({kind:'mcq',c,sel:null}));
  // 実技は重ならない課題を選び、先頭以外の位置へ散らす
  const labs=shuffle(LABS.slice()).slice(0,f.sim);
  const total=f.mcq+labs.length;
  const pos=shuffle(Array.from({length:total-1},(_,i)=>i+1)).slice(0,labs.length).sort((a,b)=>a-b);
  pos.forEach((p,k)=>items.splice(p,0,{kind:'sim',L:labs[k],res:null,stats:null}));
  return items;
}
function start(){
  const f=fmtOf($e('exFmt').value); store.set('rtdrill.exam.fmt',f.id);
  E={f,items:build(f),i:-1,sel:new Set(),t0:Date.now(),end:Date.now()+f.min*60000,done:false};
  $e('exStart').hidden=true; $e('exResult').hidden=true; $e('exRun').hidden=false; disarm($e('exQuit'),'試験を終了');
  clearInterval(tick); tick=setInterval(onTick,500); onTick();
  next();
}
function next(){
  E.i++;
  if(E.i>=E.items.length) return finish(false);
  const it=E.items[E.i], n=E.items.length;
  $e('exNo').textContent=`問 ${E.i+1} / ${n}`;
  $e('exProg').style.width=`${100*E.i/n}%`;
  disarm($e('exNextQ'),'次へ'); disarm($e('exNextS'),'次へ（回答を確定）');
  $e('exMcq').hidden=it.kind!=='mcq'; $e('exSim').hidden=it.kind!=='sim';
  if(it.kind==='mcq') showMcq(it.c); else showSim(it.L);
  root.scrollIntoView({block:'start'});
}

/* ---------- 選択問題 ---------- */
function showMcq(c){
  E.sel=new Set();
  const {inst,choices,multi}=c;
  $e('exQ').innerHTML=inst.q+(multi?`<span class="multi">（${c.a.length} つ選べ）</span>`:'');
  const ex=$e('exEx'); ex.hidden=!inst.ex; ex.textContent=inst.ex||'';
  $e('exChoices').innerHTML=choices.map((t,i)=>`<button class="choice${multi?' multi':''}" data-i="${i}" aria-pressed="false"><span class="k">${i+1}</span><span class="ct">${esc(t)}</span></button>`).join('');
  $e('exHelp').textContent=`数字キー（1〜${choices.length}）で${multi?'選択・解除':'選択'}、Enter で次へ`;
}
function pick(i){
  const it=cur(); if(!it||it.kind!=='mcq'||i<0||i>=it.c.choices.length) return;
  if(it.c.multi){ if(E.sel.has(i)) E.sel.delete(i); else E.sel.add(i); } else E.sel=new Set([i]);
  document.querySelectorAll('#exChoices .choice').forEach((b,j)=>{ b.classList.toggle('picked',E.sel.has(j)); b.setAttribute('aria-pressed',String(E.sel.has(j))); });
  disarm($e('exNextQ'),'次へ');
}
function answered(it){ return E.sel.size===(it.c.multi?it.c.a.length:1); }
function nextMcq(){
  const it=cur(); if(!it||it.kind!=='mcq') return;
  const b=$e('exNextQ');
  // 未回答（複数選択で数が足りない場合も含む）のまま進むときだけ、もう一度押させる
  if(!answered(it)&&!armed(b,it.c.multi&&E.sel.size?`選んだ数が ${it.c.a.length} つではありません。もう一度押すと不正解のまま次へ`:'未回答です。もう一度押すと未回答のまま次へ')) return;
  commitMcq(it); next();
}
function commitMcq(it){
  if(it.sel) return;
  it.sel=answered(it)?[...E.sel]:[];
  const right=new Set(it.c.choices.map((t,j)=>it.c.a.includes(t)?j:-1).filter(j=>j>=0));
  it.ok=it.sel.length===right.size&&it.sel.every(j=>right.has(j));
  record(it.c.it,it.ok);
}

/* ---------- 実技問題 ---------- */
function showSim(L){
  $e('exSimTitle').textContent=L.title;
  $e('exSimLead').textContent=L.lead;
  $e('exSimTasks').innerHTML=L.tasks.map((t,i)=>`<li><span class="num">${i+1}</span><span class="txt"><span class="on">${esc(t.on)}</span>${t.t}</span><span class="mark"></span></li>`).join('');
  $e('exSimVerify').innerHTML=L.verify.map(v=>`<li><span class="num">・</span><span class="txt">${esc(v.t)}</span><span class="mark"></span></li>`).join('');
  view.load(L);
}
function gradeSim(it){
  if(it.res) return;
  it.res=view.runChecks(); it.stats=view.stats();
}
function nextSim(){
  const it=cur(); if(!it||it.kind!=='sim') return;
  if(!armed($e('exNextS'),'もう一度押すと確定（この問題には戻れません）')) return;
  gradeSim(it); next();
}

/* ---------- 二度押しの確認（alert を使わない） ---------- */
function armed(b,msg){
  if(b.dataset.armed) return true;
  b.dataset.armed='1'; b.dataset.label=b.dataset.label||b.textContent; b.textContent=msg; b.classList.add('warnbtn');
  return false;
}
function disarm(b,label){ delete b.dataset.armed; b.textContent=label||b.dataset.label||b.textContent; delete b.dataset.label; b.classList.remove('warnbtn'); }

const cur=()=>E&&!E.done&&E.i>=0?E.items[E.i]:null;

/* ---------- 時間 ---------- */
function onTick(){
  if(!E||E.done) return;
  const ms=E.end-Date.now(), t=$e('exTimer');
  t.textContent=`残り ${mmss(ms)}`; t.classList.toggle('low',ms<5*60000);
  if(ms<=0) finish(true);
}

/* ---------- 終了と採点 ---------- */
function simPts(it){ if(!it.res) return 0; const all=[...it.res.tasks,...it.res.verify]; return SIM_PTS*all.filter(r=>r.ok).length/all.length; }
function finish(timeout){
  if(!E||E.done) return;
  const it=cur();
  if(it&&it.kind==='mcq'&&!it.sel&&answered(it)) commitMcq(it);   // 選び終えていた問題は回答として扱う
  if(it&&it.kind==='sim') gradeSim(it);
  E.done=true; clearInterval(tick); tick=null;
  const used=Math.min(Date.now(),E.end)-E.t0;
  const mcqs=E.items.filter(x=>x.kind==='mcq'), sims=E.items.filter(x=>x.kind==='sim');
  const mOk=mcqs.filter(x=>x.ok).length, sPts=sims.reduce((s,x)=>s+simPts(x),0);
  const max=mcqs.length+SIM_PTS*sims.length, total=Math.round(100*(mOk+sPts)/max);
  const hist=store.get(HKEY,[]);
  hist.unshift({at:Date.now(),f:E.f.id,p:total,m:[mOk,mcqs.length],s:[+sPts.toFixed(1),SIM_PTS*sims.length],ms:used,to:!!timeout});
  store.set(HKEY,hist.slice(0,30));
  showResult({timeout,used,mcqs,sims,mOk,sPts,total});
  renderScope();
}

function showResult(R){
  $e('exRun').hidden=true;
  const box=$e('exResult'); box.hidden=false;
  const unanswered=R.mcqs.filter(x=>!x.sel||!x.sel.length).length, unseenSim=R.sims.filter(x=>!x.res).length;
  const rows=DOMAINS.map(d=>{ const xs=R.mcqs.filter(x=>domOf(x.c.inst.o)===d.id), k=xs.filter(x=>x.ok).length;
    return `<tr><td>${d.id}.0 ${esc(d.name)}</td><td class="n">${d.w}%</td><td class="n">${k} / ${xs.length}</td><td class="n">${barHtml(pct(k,xs.length))}</td></tr>`; }).join('');
  const simHtml=R.sims.map((x,k)=>{ const L=x.L, r=x.res, pts=simPts(x);
    const li=(txt,rr,ans)=>`<li class="${rr?(rr.ok?'ok':'ng'):'ng'}"><span class="num">${rr&&rr.ok?'○':'×'}</span><span class="txt">${txt}</span><span class="mark"></span>`+
      (rr&&rr.ok?'':`<div class="fix">${rr&&rr.got!=null&&rr.got!=='OK'?`<span class="got">採点時: ${esc(rr.got)}</span>`:''}${(ans||[]).map(a=>`<code>${esc(a)}</code>`).join('')}</div>`)+'</li>';
    return `<div class="review simrev"><div class="qcat">実技 ${k+1}　${esc(L.obj.join(' '))}</div><p><b>${esc(L.title)}</b>　${r?`${pts.toFixed(1)} / ${SIM_PTS} 点　（入力 ${x.stats.cmds} 行・エラー ${x.stats.errs} 回）`:'未着手（0 点）'}</p>`+
      `<h3 class="subh">作業</h3><ul class="items">${L.tasks.map((t,i)=>li(`<span class="on">${esc(t.on)}</span>${t.t}`,r&&r.tasks[i],t.ans)).join('')}</ul>`+
      `<h3 class="subh">満たすべき条件</h3><ul class="items">${L.verify.map((v,i)=>li(esc(v.t),r&&r.verify[i],null)).join('')}</ul>`+
      `<details class="labnotes"><summary>ポイント（解説）</summary><ul>${L.notes.map(n=>`<li>${n}</li>`).join('')}</ul></details></div>`; }).join('');
  const wrong=R.mcqs.filter(x=>!x.ok);
  const verdict=R.total>=PASS_GUIDE?'good':'bad';
  box.innerHTML=`<div class="result"><div class="score">${R.total}<small> %　${esc(fmtOf(E.f.id).name)}${R.timeout?'（時間切れ）':''}</small></div><ul>`+
    `<li>選択問題 ${R.mOk} / ${R.mcqs.length} 問正解${unanswered?`（未回答 ${unanswered} 問は不正解として数えています）`:''}</li>`+
    `<li>実技問題 ${R.sPts.toFixed(1)} / ${SIM_PTS*R.sims.length} 点（1 問 ${SIM_PTS} 点、作業と条件の達成数に応じた部分点${unseenSim?`。未着手 ${unseenSim} 問は 0 点`:''}）</li>`+
    `<li>所要 ${mmss(R.used)} / ${E.f.min}:00</li>`+
    `<li class="${verdict}">目安の ${PASS_GUIDE}% に${R.total>=PASS_GUIDE?'届いています':'届いていません'}。</li>`+
    `<li>Cisco は合格点と配点方法を公表していません。${PASS_GUIDE}% の線と実技の配点は、このドリルが独自に置いた目安です。</li></ul></div>`+
    `<h2>分野別（選択問題）</h2><div class="tablebox"><table class="stable"><thead><tr><th>分野</th><th>配点</th><th>正解</th><th>正解率</th></tr></thead><tbody>${rows}</tbody></table></div>`+
    (R.sims.length?`<h2>実技問題の採点</h2>${simHtml}`:'')+
    (wrong.length?`<h2>間違えた選択問題（${wrong.length}）</h2>`+wrong.map(x=>reviewHtml(x.c,x.sel&&x.sel.length?{sel:x.sel}:null)).join(''):'')+
    `<div class="factions"><button class="btn primary" id="exAgain">同じ形式でもう一度</button><button class="btn" id="exBack">開始画面へ</button></div>`;
  $e('exAgain').addEventListener('click',start);
  $e('exBack').addEventListener('click',toStart);
  root.scrollIntoView({block:'start'});
}

function toStart(){
  E=null; $e('exResult').hidden=true; $e('exRun').hidden=true; $e('exStart').hidden=false; renderHist();
}
function renderHist(){
  const h=store.get(HKEY,[]);
  const d=t=>{ const x=new Date(t); return `${x.getFullYear()}/${x.getMonth()+1}/${x.getDate()} ${String(x.getHours()).padStart(2,'0')}:${String(x.getMinutes()).padStart(2,'0')}`; };
  $e('exHist').innerHTML=`<thead><tr><th>日時</th><th>形式</th><th>総合</th><th>選択</th><th>実技</th><th>所要</th></tr></thead><tbody>`+
    (h.length?h.map(r=>`<tr><td class="n">${d(r.at)}</td><td>${esc(fmtOf(r.f).name)}</td><td class="n">${barHtml(r.p)}</td><td class="n">${r.m[0]} / ${r.m[1]}</td><td class="n">${r.s[0]} / ${r.s[1]}</td><td class="n">${mmss(r.ms)}${r.to?' 時間切れ':''}</td></tr>`).join('')
      :`<tr><td colspan="6">まだ記録がありません</td></tr>`)+'</tbody>';
}

/* ---------- 操作 ---------- */
$e('exGo').addEventListener('click',start);
$e('exChoices').addEventListener('click',e=>{ const b=e.target.closest('.choice'); if(b) pick(+b.dataset.i); });
$e('exNextQ').addEventListener('click',nextMcq);
$e('exNextS').addEventListener('click',nextSim);
const qb=$e('exQuit');
qb.addEventListener('click',()=>{ if(armed(qb,'もう一度押すと終了して採点')) finish(false); else setTimeout(()=>{ if(E&&!E.done) disarm(qb,'試験を終了'); },4000); });
const hr=$e('exHistReset');
hr.addEventListener('click',()=>{ if(armed(hr,'もう一度押すと消去')){ store.set(HKEY,[]); disarm(hr,'記録を消す'); renderHist(); } else setTimeout(()=>disarm(hr,'記録を消す'),4000); });
document.addEventListener('keydown',e=>{
  const it=cur();
  if(curTab!=='exam'||!it||it.kind!=='mcq'||e.ctrlKey||e.metaKey||e.altKey||e.isComposing) return;
  const tag=(e.target.tagName||'').toLowerCase(); if(tag==='input'||tag==='select'||tag==='textarea') return;
  if(/^[1-9]$/.test(e.key)){ e.preventDefault(); pick(+e.key-1); }
  else if(e.key==='Enter'&&!(e.target.closest&&e.target.closest('button'))){ e.preventDefault(); nextMcq(); }
});
UI.hooks.push(name=>{ if(name!=='exam') return; const it=cur(); if(it&&it.kind==='sim') setTimeout(()=>view.focus(),0); if(!E) renderHist(); });

$e('exFmt').value=fmtOf(store.get('rtdrill.exam.fmt','full')).id;
renderHist();
window.CCNA_EXAM={start,finish,get state(){ return E; },view};
})();
