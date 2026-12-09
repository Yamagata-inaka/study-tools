"use strict";
/* =====================================================================
   AWS SAA 設計ドリルの中身：構築演習のステージ、ポリシー演習、四択、早見表
   画面の処理は index.html、模擬環境は engine.js
   ===================================================================== */

/* ---------- 初期状態を作る道具（CLI を通さず直接作る） ---------- */
const AZ=s=>'ap-northeast-1'+s;
const tcp=(p,src)=>({proto:'tcp',from:p,to:p,...(String(src).startsWith('sg-')?{srcSg:src}:{cidrIp:src})});
const trustOf=svc=>({Version:'2012-10-17',Statement:[{Effect:'Allow',Principal:{Service:svc},Action:'sts:AssumeRole'}]});
function kit(w){
  const o=SAA.ops;
  return {
    vpc(name,c,dns=true){ const v=o.createVpc(w,{cidrBlock:c,name}); v.dnsHostnames=dns;
      w.rts.find(r=>r.vpc===v.id&&r.main).name=name+'-main'; w.nacls.find(x=>x.vpc===v.id&&x.isDefault).name=name+'-default'; return v; },
    sub:(v,name,c,az)=>o.createSubnet(w,{vpcId:v.id,cidrBlock:c,az:AZ(az),name}),
    igw(v,name){ const g=o.createIgw(w,{name}); o.attachIgw(w,{igwId:g.id,vpcId:v.id}); return g; },
    nat(s,name){ const e=o.allocateEip(w,{name:name+'-eip'}); return o.createNat(w,{subnetId:s.id,allocationId:e.id,name}); },
    rt(v,name,subs,routes={}){ const r=o.createRt(w,{vpcId:v.id,name}); for(const s of subs) o.associateRt(w,{rtId:r.id,subnetId:s.id});
      for(const [d,t] of Object.entries(routes)) o.createRoute(w,{rtId:r.id,dest:d,[t.id.startsWith('igw')?'gatewayId':t.id.startsWith('nat')?'natGatewayId':'pcxId']:t.id}); return r; },
    sg(v,name,rules=[]){ const g=o.createSg(w,{groupName:name,desc:name,vpcId:v.id}); for(const r of rules) o.authorize(w,{groupId:g.id,egress:false,rule:r}); return g; },
    ec2:(s,name,sgs,{pub=false,profile=null}={})=>o.runInstance(w,{subnetId:s.id,sgIds:sgs.map(g=>g.id),publicIp:pub,name,profile}),
    role(name,attached=[],svc='ec2.amazonaws.com'){ const r=o.createRole(w,{name,trust:JSON.stringify(trustOf(svc))}); for(const a of attached) o.attachRolePolicy(w,{role:name,arn:a}); return r; },
    profile(name,role){ o.createProfile(w,{name}); if(role) o.addRoleToProfile(w,{profile:name,role}); },
    bucket:name=>o.createBucket(w,{bucket:name,location:SAA.REGION}),
  };
}
const MP=n=>'arn:aws:iam::aws:policy/'+n;
const BUCKET='saa-reports-7k2m';
const OBJ=`s3://${BUCKET}/reports/2026-12.csv`;

/* 状態を調べる道具 */
const Q=w=>({
  vpc:n=>SAA.byName(w.vpcs,n), sub:n=>SAA.byName(w.subnets,n), rt:n=>SAA.byName(w.rts,n), nacl:n=>SAA.byName(w.nacls,n),
  sg:(n,vpc)=>w.sgs.find(g=>g.name===n&&(!vpc||g.vpc===vpc)),
  inst:n=>w.instances.find(i=>i.name===n&&i.state==='running'),
  tg:()=>w.tgs.find(t=>t.name==='web-tg')||w.tgs[0], lb:()=>w.lbs.find(l=>l.name==='web-alb')||w.lbs[0],
  db:id=>w.dbs.find(d=>d.id===id),
});
function reach(w,a,b,port,down=[]){ const keep=w.down; w.down=down; try{ return SAA.trace(w,a,b,port); } finally{ w.down=keep; } }
const why=tr=>{ const x=tr.lines.filter(l=>l.s==='ng').pop(); return x?x.t:'届きません'; };
const isPublicSubnet=(w,sid)=>{ const rt=SAA.rtOfSubnet(w,sid); return rt.routes.some(r=>r.dest==='0.0.0.0/0'&&r.type==='igw'&&SAA.routeState(w,rt,r)==='active'); };
const sgHas=(g,port,src)=>!!g&&g.ingress.some(r=>(r.proto==='-1'||(r.proto==='tcp'&&r.from<=port&&port<=r.to))&&(src.startsWith('sg-')?r.sg===src:r.cidr===src));
const sgOpenWorld=(g,port)=>!!g&&g.ingress.some(r=>(r.proto==='-1'||(r.proto==='tcp'&&r.from<=port&&port<=r.to))&&r.cidr==='0.0.0.0/0');
/* trace を実行したか（ctx.traces は画面が記録する） */
const traced=(ctx,f)=>ctx.traces.some(f);
const specIs=(w,spec,name)=>{ const i=w.instances.find(x=>x.name===name); return spec===name||(!!i&&spec===i.id); };
const tagOf=(rt,name)=>`'ResourceType=${rt},Tags=[{Key=Name,Value=${name}}]'`;

/* 何度も使う初期状態 */
function webDone(w){       // ステージ 1 を終えた状態
  const k=kit(w); const v=k.vpc('main','10.0.0.0/16'); const pa=k.sub(v,'public-a','10.0.1.0/24','a');
  const g=k.igw(v,'main-igw'); k.rt(v,'public-rt',[pa],{'0.0.0.0/0':g});
  const web=k.sg(v,'web-sg',[tcp(80,'0.0.0.0/0')]); k.ec2(pa,'web1',[web],{pub:true});
  return {k,v,pa,g,web};
}
function twoAz(w,{nats='a'}={}){  // 2 つの AZ にパブリックとプライベート
  const k=kit(w); const v=k.vpc('main','10.0.0.0/16');
  const pa=k.sub(v,'public-a','10.0.1.0/24','a'), pc=k.sub(v,'public-c','10.0.2.0/24','c');
  const ra=k.sub(v,'private-a','10.0.11.0/24','a'), rc=k.sub(v,'private-c','10.0.12.0/24','c');
  const g=k.igw(v,'main-igw'); k.rt(v,'public-rt',[pa,pc],{'0.0.0.0/0':g});
  const na=k.nat(pa,'nat-a');
  if(nats==='a') k.rt(v,'private-rt',[ra,rc],{'0.0.0.0/0':na});
  else { const nc=k.nat(pc,'nat-c'); k.rt(v,'private-a-rt',[ra],{'0.0.0.0/0':na}); k.rt(v,'private-c-rt',[rc],{'0.0.0.0/0':nc}); }
  return {k,v,pa,pc,ra,rc,g,na};
}

/* =====================================================================
   構築演習
   step.kind: task（依頼）/ trouble（障害対応）/ quiz（確認）
   goal(w,ctx) は true か、足りないことを説明する文字列を返す
   solve(w,run,q) は模範解答。run(コマンド) は実行結果の JSON を返す
   ===================================================================== */
const STAGES=[
{phase:'ネットワーク',name:'Web サーバーを公開する',goal:'VPC の中の EC2 を、インターネットから HTTP で見られるようにする。',
 setup(w){ const k=kit(w); const v=k.vpc('main','10.0.0.0/16'); k.sub(v,'public-a','10.0.1.0/24','a'); k.sg(v,'web-sg'); },
 steps:[
  {kind:'task',title:'インターネットゲートウェイを付ける',
   body:'VPC <code>main</code> には、まだインターネットへの出入口がありません。インターネットゲートウェイ（IGW）を作り、<code>main</code> にアタッチしてください。',
   hint:'<code>aws ec2 create-internet-gateway</code> で作り、表示された <code>igw-</code> の ID を <code>aws ec2 attach-internet-gateway --internet-gateway-id … --vpc-id …</code> に渡します。ID は Tab で補完できます。',
   goal:(w,c)=>SAA.igwOfVpc(w,Q(w).vpc('main').id)?true:'main にアタッチされた IGW がありません。',
   solve(w,run,q){ const g=run(`aws ec2 create-internet-gateway --tag-specifications ${tagOf('internet-gateway','main-igw')}`).InternetGateway.InternetGatewayId;
     run(`aws ec2 attach-internet-gateway --internet-gateway-id ${g} --vpc-id ${q.vpc('main').id}`); },
   explain:'IGW は VPC とインターネットをつなぐ出入口です。1 つの VPC にアタッチできる IGW は 1 つだけです。IGW 自体は AWS が冗長化しているので、利用者が台数や可用性を考える必要はありません。'},
  {kind:'task',title:'パブリックサブネットにする',
   body:'IGW があるだけでは、サブネットからインターネットへは出られません。ルートテーブル <code>public-rt</code> を作り、<code>0.0.0.0/0</code> 宛てを IGW に向けるルートを足して、<code>public-a</code> に関連付けてください。',
   hint:'<code>create-route-table</code> → <code>create-route --destination-cidr-block 0.0.0.0/0 --gateway-id igw-…</code> → <code>associate-route-table</code> の 3 手です。メインのルートテーブルは変えないでください。',
   goal(w){ const q=Q(w), rt=SAA.rtOfSubnet(w,q.sub('public-a').id); const r=rt.routes.find(x=>x.dest==='0.0.0.0/0');
     if(!r||r.type!=='igw') return `public-a が使うルートテーブル（${rt.name||rt.id}）に 0.0.0.0/0 → IGW のルートがありません。`;
     if(SAA.routeState(w,rt,r)!=='active') return 'ルートの先の IGW が VPC にアタッチされていません（blackhole）。';
     if(rt.main) return 'メインのルートテーブルに IGW へのルートを足しています。メインは関連付けのないサブネットすべてが使うので、新しいサブネットが意図せずパブリックになります。専用のルートテーブルを作って関連付けてください。';
     return true; },
   solve(w,run,q){ const v=q.vpc('main').id; const rt=run(`aws ec2 create-route-table --vpc-id ${v} --tag-specifications ${tagOf('route-table','public-rt')}`).RouteTable.RouteTableId;
     run(`aws ec2 create-route --route-table-id ${rt} --destination-cidr-block 0.0.0.0/0 --gateway-id ${SAA.igwOfVpc(w,v).id}`);
     run(`aws ec2 associate-route-table --route-table-id ${rt} --subnet-id ${q.sub('public-a').id}`); },
   explain:'「パブリックサブネット」という設定項目はありません。<b>ルートテーブルに IGW へのルートがあるサブネット</b>をパブリックサブネットと呼びます。ルートは、宛先に当てはまるもののうち最も長いプレフィックス（最長一致）が使われ、<code>10.0.0.0/16 → local</code> は VPC の中の通信に使われます。'},
  {kind:'task',title:'HTTP を許可する',
   body:'セキュリティグループ <code>web-sg</code> に、インターネットのどこからでも HTTP（TCP 80 番）を受け付けるルールを追加してください。',
   hint:'<code>aws ec2 authorize-security-group-ingress --group-id sg-… --protocol tcp --port 80 --cidr 0.0.0.0/0</code>',
   goal:w=>sgOpenWorld(Q(w).sg('web-sg'),80)?true:'web-sg に、0.0.0.0/0 から TCP 80 を許可する受信ルールがありません。',
   solve(w,run,q){ run(`aws ec2 authorize-security-group-ingress --group-id ${q.sg('web-sg').id} --protocol tcp --port 80 --cidr 0.0.0.0/0`); },
   explain:'セキュリティグループ（SG）は<b>許可だけ</b>を書くファイアウォールで、インスタンス（正確にはネットワークインターフェイス）単位で効きます。ステートフルなので、受け付けた通信の戻りは送信ルールに関係なく通ります。作ったばかりの SG は、受信はすべて拒否、送信はすべて許可です。'},
  {kind:'task',title:'Web サーバーを起動する',
   body:'<code>public-a</code> に、<code>web-sg</code> を付けて、パブリック IP を持つ EC2 インスタンスを 1 台起動してください。名前（Name タグ）は <code>web1</code> にします。起動したら <code>trace internet web1 80</code> で、インターネットから届くことを確かめてください。',
   hint:'<code>aws ec2 run-instances --image-id ami-0a1b2c3d --instance-type t3.micro --subnet-id subnet-… --security-group-ids sg-… --associate-public-ip-address --tag-specifications \'ResourceType=instance,Tags=[{Key=Name,Value=web1}]\'</code>。画面で操作のタブからも同じコマンドを組み立てられます。',
   goal(w){ const q=Q(w); const i=w.instances.find(x=>x.state==='running'&&x.subnet===q.sub('public-a').id&&x.sgs.includes(q.sg('web-sg').id));
     if(!i) return 'public-a で web-sg を付けて動いているインスタンスがありません。';
     const t=reach(w,'internet',i.id,80); return t.ok?true:'インターネットから 80 番に届きません：'+why(t); },
   solve(w,run,q){ run(`aws ec2 run-instances --image-id ami-0a1b2c3d --instance-type t3.micro --subnet-id ${q.sub('public-a').id} --security-group-ids ${q.sg('web-sg').id} --associate-public-ip-address --tag-specifications ${tagOf('instance','web1')}`); },
   explain:'インターネットから届くには、<b>IGW のアタッチ・IGW へのルート・パブリック IP・SG の許可</b>の 4 つがすべて要ります。1 つでも欠けると届きません。<code>trace</code> の表示で、どの段を通っているかを見ておくと、障害対応のときに役立ちます。'},
  {kind:'quiz',q:'サブネット 10.0.1.0/24 で、EC2 などに割り当てられる IP アドレスはいくつ？',a:'251',w:['256','254','250'],
   ex:'/24 は 256 個ですが、AWS は各サブネットで 5 つを予約します。先頭の 4 つ（.0 ネットワーク、.1 VPC ルーター、.2 DNS、.3 将来の予約）と末尾の .255（ブロードキャスト）です。describe-subnets の AvailableIpAddressCount で残りの数を見られます。'},
 ]},
{phase:'ネットワーク',name:'プライベートサブネットから外へ',goal:'外から入れない EC2 が、パッチの取得などで外へは出られるようにする。',
 setup(w){ const {k,v}=webDone(w); const ra=k.sub(v,'private-a','10.0.11.0/24','a'); const app=k.sg(v,'app-sg'); k.ec2(ra,'app1',[app]); },
 steps:[
  {kind:'task',title:'まず調べる',
   body:'アプリサーバー <code>app1</code> はプライベートサブネット <code>private-a</code> にあり、パブリック IP を持ちません。<code>trace app1 internet 443</code> を実行し、どこで止まるかを確かめてください。',
   hint:'端末に <code>trace app1 internet 443</code> と打つか、左の「通信を調べる」で送信元に app1、宛先に internet を選びます。',
   goal:(w,c)=>traced(c,t=>specIs(w,t.src,'app1')&&t.dst==='internet')?true:'app1 から internet への trace をまだ実行していません。',
   solve(w,run){ run('trace app1 internet 443'); },
   explain:'<code>private-a</code> は専用のルートテーブルに関連付けられていないので、<b>メインのルートテーブル</b>（local のルートだけ）を使います。VPC の外へ出る道がないので、ルートの段で止まります。'},
  {kind:'task',title:'NAT ゲートウェイを置く',
   body:'Elastic IP を確保し、それを使う NAT ゲートウェイ <code>nat-a</code> を作ってください。どのサブネットに置くかが大事です。',
   hint:'<code>aws ec2 allocate-address</code> で <code>eipalloc-</code> を得て、<code>aws ec2 create-nat-gateway --subnet-id … --allocation-id …</code>。NAT ゲートウェイ自身もインターネットに出る必要があります。',
   goal(w){ const n=w.nats.find(x=>x.state==='available'); if(!n) return '使える NAT ゲートウェイがありません。';
     return w.nats.some(x=>x.state==='available'&&isPublicSubnet(w,x.subnet))?true:'NAT ゲートウェイがプライベートサブネットにあります。NAT ゲートウェイは IGW へのルートがあるパブリックサブネットに置きます（作り直すには delete-nat-gateway）。'; },
   solve(w,run,q){ const a=run('aws ec2 allocate-address').AllocationId;
     run(`aws ec2 create-nat-gateway --subnet-id ${q.sub('public-a').id} --allocation-id ${a} --tag-specifications ${tagOf('natgateway','nat-a')}`); },
   explain:'NAT ゲートウェイは、プライベート IP の送信元を自分の Elastic IP に変換して外へ出します。自分も IGW を通って外へ出るので、<b>パブリックサブネット</b>に置きます。外からの新しい接続は受け付けないので、プライベートな EC2 は外から見えないままです。'},
  {kind:'task',title:'プライベートサブネットのルート',
   body:'ルートテーブル <code>private-rt</code> を作り、<code>0.0.0.0/0</code> 宛てを NAT ゲートウェイに向けて、<code>private-a</code> に関連付けてください。<code>trace app1 internet 443</code> が届けば完了です。',
   hint:'IGW のときと同じ 3 手で、<code>--gateway-id</code> の代わりに <code>--nat-gateway-id</code> を使います。',
   goal(w){ const t=reach(w,'app1','internet',443); return t.ok?true:'app1 から外へ出られません：'+why(t); },
   solve(w,run,q){ const v=q.vpc('main').id; const rt=run(`aws ec2 create-route-table --vpc-id ${v} --tag-specifications ${tagOf('route-table','private-rt')}`).RouteTable.RouteTableId;
     const n=w.nats.find(x=>x.state==='available'&&isPublicSubnet(w,x.subnet));
     run(`aws ec2 create-route --route-table-id ${rt} --destination-cidr-block 0.0.0.0/0 --nat-gateway-id ${n.id}`);
     run(`aws ec2 associate-route-table --route-table-id ${rt} --subnet-id ${q.sub('private-a').id}`); },
   explain:'通信は app1 → NAT ゲートウェイ（private-rt のルート）→ IGW（public-rt のルート）→ インターネット、の順に進みます。<b>サブネットごとに別のルートテーブル</b>を使うことで、パブリックとプライベートを分けています。'},
  {kind:'quiz',q:'NAT ゲートウェイについて正しいものはどれ？',a:'1 つの AZ の中で冗長化されたマネージドサービスで、セキュリティグループは関連付けられない',
   w:['インターネットからプライベートな EC2 への接続を中継できる','リージョン全体で冗長化されているので、1 つ置けば AZ の障害にも耐えられる','プライベートサブネットに置き、IGW へのルートは不要'],
   ex:'NAT ゲートウェイは AZ の中では冗長化されていますが、AZ そのものが止まると使えません。AZ ごとに置くのが定石です（次のステージ）。SG は付けられず、通信の制御は NACL と、送信元の EC2 の SG で行います。'},
 ]},
{phase:'ネットワーク',name:'AZ の障害に備える',goal:'1 つの AZ が止まっても、残った AZ のサーバーが外へ出られるようにする。',
 setup(w){ const {k,v,ra,rc}=twoAz(w); const app=k.sg(v,'app-sg'); k.ec2(ra,'app1',[app]); k.ec2(rc,'app2',[app]); },
 steps:[
  {kind:'task',title:'AZ を 1 つ止めてみる',
   body:'いまは <code>private-a</code> と <code>private-c</code> の両方が、<code>public-a</code> にある <code>nat-a</code> を使っています。構成図の上の「AZ 障害」で <b>1a を止めた状態</b>にして、<code>trace app2 internet 443</code> を実行してください。<code>app2</code> は 1c にあります。',
   hint:'構成図の上にある「1a」のボタンで障害を起こせます。もう一度押すと戻ります。',
   goal:(w,c)=>traced(c,t=>specIs(w,t.src,'app2')&&t.dst==='internet'&&t.down.includes(AZ('a')))?true:'1a を止めた状態で、app2 から internet への trace をまだ実行していません。',
   solve(w,run){ const d=w.down; w.down=[AZ('a')]; run('trace app2 internet 443'); w.down=d; },
   explain:'app2 自身は動いていても、通り道の NAT ゲートウェイが止まった AZ にあるので外へ出られません。<b>AZ をまたいで 1 つのリソースに依存する</b>と、その AZ が単一障害点になります。'},
  {kind:'task',title:'1c にも NAT ゲートウェイを置く',
   body:'<code>public-c</code> に NAT ゲートウェイ <code>nat-c</code> を作ってください（Elastic IP も新しく確保します）。終わったら「AZ 障害」は戻しておいてかまいません。',
   hint:'前のステージと同じく、<code>allocate-address</code> → <code>create-nat-gateway</code> です。',
   goal(w){ const q=Q(w); return w.nats.some(n=>n.state==='available'&&SAA.find(w.subnets,n.subnet).az===AZ('c')&&isPublicSubnet(w,n.subnet))?true:'1c のパブリックサブネットに NAT ゲートウェイがありません。'; },
   solve(w,run,q){ const a=run('aws ec2 allocate-address').AllocationId; run(`aws ec2 create-nat-gateway --subnet-id ${q.sub('public-c').id} --allocation-id ${a} --tag-specifications ${tagOf('natgateway','nat-c')}`); },
   explain:'NAT ゲートウェイは時間と処理したデータ量で課金されます。AZ ごとに置くと費用は増えますが、AZ の障害で全体が外へ出られなくなることを防げます。可用性と費用のどちらを優先するかは、試験でもよく問われます。'},
  {kind:'task',title:'1c は 1c の NAT を使う',
   body:'ルートテーブル <code>private-c-rt</code> を作って <code>0.0.0.0/0 → nat-c</code> を足し、<code>private-c</code> の関連付けをこちらに付け替えてください。1a を止めても <code>app2</code> が外へ出られれば完了です。',
   hint:'<code>private-c</code> はすでに <code>private-rt</code> に関連付けられているので、<code>associate-route-table</code> はエラーになります。<code>describe-route-tables</code> で関連付けの ID（<code>rtbassoc-</code>）を調べ、<code>replace-route-table-association</code> を使います。',
   goal(w){ const a=reach(w,'app2','internet',443,[AZ('a')]); if(!a.ok) return '1a が止まると app2 が外へ出られません：'+why(a);
     for(const n of ['app1','app2']){ const t=reach(w,n,'internet',443); if(!t.ok) return `障害のないときに ${n} が外へ出られません：`+why(t); }
     const b=reach(w,'app1','internet',443,[AZ('c')]); if(!b.ok) return '1c が止まると app1 が外へ出られません：'+why(b);
     return true; },
   solve(w,run,q){ const v=q.vpc('main').id; const rt=run(`aws ec2 create-route-table --vpc-id ${v} --tag-specifications ${tagOf('route-table','private-c-rt')}`).RouteTable.RouteTableId;
     const n=w.nats.find(x=>x.state==='available'&&SAA.find(w.subnets,x.subnet).az===AZ('c'));
     run(`aws ec2 create-route --route-table-id ${rt} --destination-cidr-block 0.0.0.0/0 --nat-gateway-id ${n.id}`);
     const as=q.rt('private-rt').assocs.find(a=>a.subnet===q.sub('private-c').id);
     run(`aws ec2 replace-route-table-association --association-id ${as.id} --route-table-id ${rt}`); },
   explain:'1 つのサブネットに関連付けられるルートテーブルは 1 つだけです。付け替えは <code>replace-route-table-association</code> で行います。これで「各 AZ のプライベートサブネットは、同じ AZ の NAT ゲートウェイを使う」構成になり、どちらの AZ が止まっても、残った AZ は外へ出られます。'},
  {kind:'quiz',q:'2 つの AZ に EC2 を分けて置いたのに、1 つの AZ の障害で全台がインターネットに出られなくなった。最も考えられる原因は？',a:'すべてのプライベートサブネットが、1 つの AZ にある NAT ゲートウェイを使っている',
   w:['IGW が 1 つしかない','SG の送信ルールが 0.0.0.0/0 になっている','サブネットの CIDR が /24 になっている'],
   ex:'IGW は 1 つの VPC に 1 つで、AWS が冗長化しているので単一障害点にはなりません。NAT ゲートウェイは AZ 単位のリソースなので、AZ ごとに置き、各 AZ のルートテーブルを同じ AZ の NAT に向けます。'},
 ]},
{phase:'可用性',name:'ALB と Auto Scaling',goal:'Web 層を 2 つの AZ に広げ、ロードバランサーの後ろで台数を自動で保つ。',
 setup(w){ const {k,v}=twoAz(w,{nats:'ac'}); const web=k.sg(v,'web-sg'); SAA.ops.createLt(w,{name:'web-lt',data:{ImageId:'ami-0a1b2c3d',InstanceType:'t3.micro',SecurityGroupIds:[web.id]}}); },
 steps:[
  {kind:'task',title:'ALB 用の SG',
   body:'ALB に付ける SG <code>alb-sg</code> を <code>main</code> VPC に作り、インターネットのどこからでも HTTP（80）を受け付けるようにしてください。',
   hint:'<code>create-security-group --group-name alb-sg --description "ALB" --vpc-id vpc-…</code> のあと、<code>authorize-security-group-ingress</code>。',
   goal:w=>{ const g=Q(w).sg('alb-sg'); if(!g) return 'alb-sg がありません。'; return sgOpenWorld(g,80)?true:'alb-sg に 0.0.0.0/0 から 80 番を許可するルールがありません。'; },
   solve(w,run,q){ const g=run(`aws ec2 create-security-group --group-name alb-sg --description "ALB" --vpc-id ${q.vpc('main').id}`).GroupId;
     run(`aws ec2 authorize-security-group-ingress --group-id ${g} --protocol tcp --port 80 --cidr 0.0.0.0/0`); },
   explain:'外から受けるのは ALB だけにして、その後ろの EC2 は ALB からの通信だけを受けるようにします。'},
  {kind:'task',title:'EC2 は ALB からだけ受ける',
   body:'Web サーバー用の <code>web-sg</code> に、<code>alb-sg</code> からの 80 番だけを許可するルールを追加してください。CIDR ではなく、<b>SG を送信元に指定</b>します。',
   hint:'<code>authorize-security-group-ingress --group-id （web-sg） --protocol tcp --port 80 --source-group （alb-sg）</code>',
   goal(w){ const q=Q(w), web=q.sg('web-sg'), alb=q.sg('alb-sg');
     if(!alb) return 'alb-sg がありません。'; if(!sgHas(web,80,alb.id)) return 'web-sg に、alb-sg を送信元とする 80 番のルールがありません。';
     if(web.ingress.some(r=>r.cidr)) return 'web-sg に CIDR を送信元とするルールが残っています。ALB からの通信だけに絞ってください。'; return true; },
   solve(w,run,q){ run(`aws ec2 authorize-security-group-ingress --group-id ${q.sg('web-sg').id} --protocol tcp --port 80 --source-group ${q.sg('alb-sg').id}`); },
   explain:'SG を送信元に指定すると、「その SG が付いたネットワークインターフェイスからの通信」を許可できます。ALB のノードの IP は変わりますが、SG の参照なら IP を気にせずに済みます。Auto Scaling で台数が増減しても、ルールを書き換える必要はありません。'},
  {kind:'task',title:'ターゲットグループ',
   body:'ALB の転送先になるターゲットグループ <code>web-tg</code>（HTTP、ポート 80、<code>main</code> VPC）を作ってください。',
   hint:'<code>aws elbv2 create-target-group --name web-tg --protocol HTTP --port 80 --vpc-id vpc-…</code>',
   goal:w=>w.tgs.some(t=>t.name==='web-tg'&&t.port===80)?true:'ポート 80 のターゲットグループ web-tg がありません。',
   solve(w,run,q){ run(`aws elbv2 create-target-group --name web-tg --protocol HTTP --port 80 --vpc-id ${q.vpc('main').id}`); },
   explain:'ターゲットグループは「転送先の集まり」と「ヘルスチェックの設定」をまとめたものです。ALB はヘルスチェックに合格したターゲットにだけ転送します。'},
  {kind:'task',title:'ALB を作る',
   body:'インターネット向け（internet-facing）の ALB <code>web-alb</code> を、<code>alb-sg</code> を付けて作ってください。置き場所のサブネットを 2 つの AZ から選びます。作ったら、80 番のリスナーで <code>web-tg</code> に転送するようにします。',
   hint:'<code>aws elbv2 create-load-balancer --name web-alb --subnets subnet-… subnet-… --security-groups sg-… --scheme internet-facing</code>、続けて <code>aws elbv2 create-listener --load-balancer-arn … --protocol HTTP --port 80 --default-actions Type=forward,TargetGroupArn=…</code>。ARN も Tab で補完できます。',
   goal(w){ const l=Q(w).lb(); if(!l) return 'ロードバランサーがありません。';
     if(l.scheme!=='internet-facing') return 'ALB が internal（内部向け）です。インターネットから受けるには internet-facing で作ります。';
     const bad=l.nodes.find(n=>!isPublicSubnet(w,n.subnet)); if(bad) return `ALB を置いたサブネット ${SAA.find(w.subnets,bad.subnet).name} はプライベートサブネットです。インターネット向けの ALB はパブリックサブネットに置きます（set-subnets で変えられます）。`;
     if(!l.sgs.includes(Q(w).sg('alb-sg')?.id)) return 'ALB に alb-sg が付いていません。';
     const lis=w.listeners.find(x=>x.lb===l.arn&&x.port===80); if(!lis) return '80 番のリスナーがありません。';
     return true; },
   solve(w,run,q){ const l=run(`aws elbv2 create-load-balancer --name web-alb --subnets ${q.sub('public-a').id} ${q.sub('public-c').id} --security-groups ${q.sg('alb-sg').id} --scheme internet-facing`).LoadBalancers[0].LoadBalancerArn;
     run(`aws elbv2 create-listener --load-balancer-arn ${l} --protocol HTTP --port 80 --default-actions Type=forward,TargetGroupArn=${q.tg().arn}`); },
   explain:'ALB は 2 つ以上の AZ のサブネットを指定する必要があります（1 つだとエラーになります）。指定した AZ ごとに ALB のノードが置かれ、1 つの AZ が止まっても残ったノードで受け付けます。インターネット向けの ALB のノードはパブリックサブネットに、EC2 はプライベートサブネットに置くのが基本形です。'},
  {kind:'task',title:'Auto Scaling グループ',
   body:'起動テンプレート <code>web-lt</code> を使う Auto Scaling グループ <code>web-asg</code> を、<code>private-a</code> と <code>private-c</code> にまたがって作ってください。最小 2、最大 4、希望 2 台で、<code>web-tg</code> に結びます。どちらの AZ が止まっても <code>trace internet web-alb 80</code> が届けば完了です。',
   hint:'<code>aws autoscaling create-auto-scaling-group --auto-scaling-group-name web-asg --launch-template LaunchTemplateName=web-lt --min-size 2 --max-size 4 --desired-capacity 2 --vpc-zone-identifier "subnet-…,subnet-…" --target-group-arns arn:…</code>。<code>--vpc-zone-identifier</code> はカンマ区切りの 1 つの値です。',
   goal(w){ const l=Q(w).lb(); if(!l) return 'ALB がありません。'; const g=w.asgs[0]; if(!g) return 'Auto Scaling グループがありません。';
     if(g.min<2) return '最小台数が 2 未満です。1 台だと、その 1 台が止まる間はサービスも止まります。';
     for(const d of [[],[AZ('a')],[AZ('c')]]){ const t=reach(w,'internet',l.name,80,d); if(!t.ok) return `${d.length?d[0]+' が止まったとき、':''}インターネットから ALB の先に届きません：`+why(t); }
     return true; },
   solve(w,run,q){ run(`aws autoscaling create-auto-scaling-group --auto-scaling-group-name web-asg --launch-template LaunchTemplateName=web-lt --min-size 2 --max-size 4 --desired-capacity 2 --vpc-zone-identifier "${q.sub('private-a').id},${q.sub('private-c').id}" --target-group-arns ${q.tg().arn}`); },
   explain:'Auto Scaling グループは、指定したサブネットの AZ に均等になるようにインスタンスを起動し、ヘルスチェックに失敗したものを入れ替えます。AZ が止まると、残った AZ で台数を補います（trace では「置き換え」として表示）。ALB・複数 AZ の Auto Scaling・AZ ごとの NAT ゲートウェイが、高可用な Web 層の基本形です。'},
  {kind:'quiz',q:'Auto Scaling グループのインスタンスに、ALB からの通信だけを許可したい。最も運用しやすい方法は？',a:'インスタンスの SG の受信ルールで、ALB に付けた SG を送信元に指定する',
   w:['インスタンスの SG の受信ルールに、ALB のノードのプライベート IP を 1 つずつ登録する','NACL で ALB のサブネット以外からの通信を拒否する','インスタンスにパブリック IP を付けず、SG の受信ルールは 0.0.0.0/0 のままにする'],
   ex:'ALB のノードの IP は増減・変化するので、IP で書くと保守できません。SG の参照なら、その SG が付いた相手からの通信だけを許可でき、台数や IP の変化にも追従します。'},
 ]},
{phase:'可用性',name:'RDS を守り、止めない',goal:'DB への経路を絞り、AZ が止まっても DB を使えるようにする。',
 setup(w){ const {k,v,ra,rc}=twoAz(w,{nats:'ac'});
   const da=k.sub(v,'db-a','10.0.21.0/24','a'), dc=k.sub(v,'db-c','10.0.22.0/24','c'); k.rt(v,'db-rt',[da,dc]);
   const app=k.sg(v,'app-sg'); k.ec2(ra,'app1',[app]); k.ec2(rc,'app2',[app]);
   const db=k.sg(v,'db-sg',[tcp(3306,'0.0.0.0/0')]);
   SAA.ops.createDbsg(w,{name:'db-subnets',desc:'DB',subnetIds:[da.id,dc.id]});
   SAA.ops.createDb(w,{id:'db1',engine:'mysql',cls:'db.t3.micro',user:'admin',password:'example-pass',dbsg:'db-subnets',vsgs:[db.id],az:AZ('a')}); },
 steps:[
  {kind:'trouble',title:'DB の SG が開きすぎている',
   body:'セキュリティ監査で「<code>db-sg</code> が <code>0.0.0.0/0</code> から 3306 番を許可している」と指摘されました。アプリサーバーの <code>app-sg</code> からだけ受け付けるように直してください。<code>app1</code> と <code>app2</code> は DB につながったままにします。',
   hint:'ルールの追加（<code>--source-group</code>）と、古いルールの削除（<code>revoke-security-group-ingress</code>）が要ります。削除するルールは、追加したときと同じ指定で書きます。',
   goal(w){ const q=Q(w), g=q.sg('db-sg'); if(g.ingress.some(r=>r.cidr==='0.0.0.0/0')) return 'db-sg に 0.0.0.0/0 からのルールが残っています。';
     for(const n of ['app1','app2']){ const t=reach(w,n,'db1',3306); if(!t.ok) return `${n} から db1 に届きません：`+why(t); } return true; },
   solve(w,run,q){ const g=q.sg('db-sg').id; run(`aws ec2 authorize-security-group-ingress --group-id ${g} --protocol tcp --port 3306 --source-group ${q.sg('app-sg').id}`);
     run(`aws ec2 revoke-security-group-ingress --group-id ${g} --protocol tcp --port 3306 --cidr 0.0.0.0/0`); },
   explain:'DB はプライベートサブネットにあり外から直接は届きませんが、VPC の中のどこからでもつながる状態は「最小権限」に反します。SG の参照で、アプリ層からだけに絞ります。こうした多層の制限を<b>多層防御</b>と呼びます。'},
  {kind:'task',title:'Multi-AZ にする（すぐに）',
   body:'<code>db1</code> は Single-AZ で、1a にあります。Multi-AZ 配置に変えてください。次のメンテナンスウィンドウを待たずに、<b>すぐに</b>反映させます。',
   hint:'<code>aws rds modify-db-instance --db-instance-identifier db1 --multi-az --apply-immediately</code>。<code>--apply-immediately</code> を付けないとどうなるかも試せます（describe-db-instances の PendingModifiedValues を見ます）。',
   goal(w){ const d=Q(w).db('db1'); if(d.multiAz) return true; return d.pending?.MultiAZ?'変更が保留（PendingModifiedValues）になっています。--apply-immediately を付けないと、次のメンテナンスウィンドウまで反映されません。':'db1 が Multi-AZ になっていません。'; },
   solve(w,run){ run('aws rds modify-db-instance --db-instance-identifier db1 --multi-az --apply-immediately'); },
   explain:'Multi-AZ では、別の AZ に<b>同期レプリケーション</b>されるスタンバイが置かれます。プライマリの AZ が止まると自動でスタンバイに切り替わり（フェイルオーバー）、DB のエンドポイント名（DNS 名）は変わりません。スタンバイは読み取りには使えません。'},
  {kind:'task',title:'1a を止めて確かめる',
   body:'「AZ 障害」で 1a を止めた状態で、<code>trace app2 db1 3306</code> を実行してください。<code>db1</code> にスタンバイへの切り替えが起きて、届くはずです。',
   hint:'構成図の上の「1a」を押してから trace します。',
   goal:(w,c)=>traced(c,t=>specIs(w,t.src,'app2')&&t.dst==='db1'&&t.down.includes(AZ('a'))&&t.ok)?true:'1a を止めた状態で、app2 から db1 に届いた trace がまだありません。',
   solve(w,run){ const d=w.down; w.down=[AZ('a')]; run('trace app2 db1 3306'); w.down=d; },
   explain:'アプリは同じエンドポイント名で接続し直すだけで、切り替え後の DB につながります。DNS の切り替えにかかる時間（通常は 1〜2 分程度）の間は接続できないので、アプリ側には再接続の処理が要ります。'},
  {kind:'task',title:'読み取りを分散する',
   body:'レポート処理の読み取りが重く、<code>db1</code> の負荷が上がっています。読み取り専用のリードレプリカ <code>db1-read</code> を 1c に作ってください。',
   hint:'<code>aws rds create-db-instance-read-replica --db-instance-identifier db1-read --source-db-instance-identifier db1 --availability-zone ap-northeast-1c</code>',
   goal:w=>w.dbs.some(d=>d.replicaOf==='db1')?true:'db1 のリードレプリカがありません。',
   solve(w,run){ run('aws rds create-db-instance-read-replica --db-instance-identifier db1-read --source-db-instance-identifier db1 --availability-zone ap-northeast-1c'); },
   explain:'リードレプリカへは<b>非同期</b>でレプリケーションされ、独自のエンドポイントを持ちます。読み取りをアプリ側でレプリカに向けることで、プライマリの負荷を下げます。少し遅れて反映されるので、書いた直後の値を必ず読む処理には向きません。'},
  {kind:'quiz',q:'RDS の Multi-AZ 配置（スタンバイ 1 台のインスタンス配置）とリードレプリカについて、正しいものは？',a:'Multi-AZ のスタンバイは読み取りに使えず、読み取りの分散にはリードレプリカを使う',
   w:['Multi-AZ のスタンバイにアプリから読み取りを向けて、負荷を分散できる','リードレプリカは同期レプリケーションなので、プライマリと常に同じ値を返す','Multi-AZ にすると、プライマリと同じリージョンには置けない'],
   ex:'Multi-AZ は可用性のため、リードレプリカは読み取りの性能のため、と目的が違います。なお RDS には読み取り可能なスタンバイを 2 台持つ「Multi-AZ DB クラスター」という別の配置もあります。問題文で「インスタンス」か「クラスター」かを確かめます。'},
 ]},
{phase:'セキュリティ',name:'EC2 に IAM ロールを渡す',goal:'アクセスキーを置かずに、EC2 から S3 を読めるようにする。',
 setup(w){ const {k,v}=webDone(w); const ra=k.sub(v,'private-a','10.0.11.0/24','a'); const n=k.nat(SAA.byName(w.subnets,'public-a'),'nat-a');
   k.rt(v,'private-rt',[ra],{'0.0.0.0/0':n}); const app=k.sg(v,'app-sg'); k.ec2(ra,'app1',[app]); k.role('app-role'); k.bucket(BUCKET); },
 steps:[
  {kind:'task',title:'ロールに権限を付ける',
   body:`ロール <code>app-role</code> は、EC2 が引き受けられる（信頼ポリシーで <code>ec2.amazonaws.com</code> を許可した）ロールですが、権限は何も持っていません。AWS 管理ポリシー <code>AmazonS3ReadOnlyAccess</code> をアタッチしてください。`,
   hint:'<code>aws iam attach-role-policy --role-name app-role --policy-arn arn:aws:iam::aws:policy/AmazonS3ReadOnlyAccess</code>',
   goal:w=>SAA.ops.getRole(w,'app-role').attached.includes(MP('AmazonS3ReadOnlyAccess'))?true:'app-role に AmazonS3ReadOnlyAccess がアタッチされていません。',
   solve(w,run){ run(`aws iam attach-role-policy --role-name app-role --policy-arn ${MP('AmazonS3ReadOnlyAccess')}`); },
   explain:'ロールには 2 種類のポリシーがあります。<b>信頼ポリシー</b>は「誰がこのロールを引き受けられるか」、<b>アクセス許可ポリシー</b>は「引き受けた人が何をできるか」です。'},
  {kind:'task',title:'インスタンスプロファイル',
   body:'EC2 にロールを渡すには、ロールを入れる「入れ物」が要ります。インスタンスプロファイル <code>app-profile</code> を作り、<code>app-role</code> を入れてください。',
   hint:'<code>aws iam create-instance-profile --instance-profile-name app-profile</code> と <code>aws iam add-role-to-instance-profile --instance-profile-name app-profile --role-name app-role</code>。',
   goal:w=>{ const p=SAA.byName(w.profiles,'app-profile'); return p&&p.roles.includes('app-role')?true:'app-role を入れたインスタンスプロファイル app-profile がありません。'; },
   solve(w,run){ run('aws iam create-instance-profile --instance-profile-name app-profile'); run('aws iam add-role-to-instance-profile --instance-profile-name app-profile --role-name app-role'); },
   explain:'マネジメントコンソールで EC2 にロールを選ぶと、同じ名前のインスタンスプロファイルが自動で作られるので、普段は意識しません。CLI や CloudFormation では明示的に作ります。1 つのプロファイルに入れられるロールは 1 つです。'},
  {kind:'task',title:'EC2 に関連付ける',
   body:`<code>app1</code> に <code>app-profile</code> を関連付けてください。<code>trace app1 ${OBJ}</code> で、S3 のオブジェクトを読めれば完了です。`,
   hint:'<code>aws ec2 associate-iam-instance-profile --instance-id i-… --iam-instance-profile Name=app-profile</code>。インスタンスは止めずに関連付けられます。',
   goal(w){ const t=reach(w,'app1',OBJ,443); return t.ok?true:'app1 から S3 のオブジェクトを読めません：'+why(t); },
   solve(w,run,q){ run(`aws ec2 associate-iam-instance-profile --instance-id ${q.inst('app1').id} --iam-instance-profile Name=app-profile`); },
   explain:'EC2 の中のプログラムは、インスタンスメタデータから<b>一時的な認証情報</b>を受け取ります。認証情報は自動で更新されるので、アクセスキーをファイルや環境変数に置く必要がなく、漏えいの危険も減ります。'},
  {kind:'task',title:'書き込みは拒否されることを確かめる',
   body:`読み取り専用の権限なので、書き込みはできないはずです。<code>trace app1 ${OBJ} --action s3:PutObject</code> を実行して、拒否されることを確かめてください。`,
   hint:'左の「通信を調べる」でも、宛先に S3 を選ぶと操作を選べます。',
   goal:(w,c)=>traced(c,t=>specIs(w,t.src,'app1')&&t.dst.startsWith('s3://')&&t.action==='s3:PutObject'&&!t.ok)?true:'app1 から s3:PutObject を試して拒否された trace がまだありません。',
   solve(w,run){ run(`trace app1 ${OBJ} --action s3:PutObject`); },
   explain:'IAM では、許可されていない操作はすべて拒否されます（<b>暗黙の拒否</b>）。必要な操作だけを許可する<b>最小権限</b>が基本です。trace の「認可」の段で、どの文が評価されたかを見られます。'},
  {kind:'quiz',q:'EC2 上のアプリから DynamoDB を使う。認証情報の扱いとして最も適切なものは？',a:'必要な権限だけを持つ IAM ロールを、インスタンスプロファイルで EC2 に関連付ける',
   w:['IAM ユーザーのアクセスキーを作り、アプリの設定ファイルに書く','IAM ユーザーのアクセスキーをユーザーデータに書き、起動時に環境変数へ入れる','ルートユーザーのアクセスキーを Secrets Manager に入れて、アプリから読み出す'],
   ex:'長期のアクセスキーをインスタンスに置かず、ロールの一時的な認証情報を使うのが原則です。ルートユーザーのアクセスキーは作らないのが推奨です。'},
 ]},
{phase:'セキュリティ',name:'VPC エンドポイント',goal:'インターネットに出口のない VPC から、AWS のサービスを使えるようにする。',
 setup(w){ const k=kit(w); const v=k.vpc('data','10.20.0.0/16',false);
   const a=k.sub(v,'private-a','10.20.1.0/24','a'), c=k.sub(v,'private-c','10.20.2.0/24','c'); k.rt(v,'private-rt',[a,c]);
   const app=k.sg(v,'app-sg'); k.role('app-role',[MP('AmazonS3ReadOnlyAccess'),MP('SecretsManagerReadWrite')]); k.profile('app-profile','app-role');
   k.ec2(a,'app1',[app],{profile:'app-profile'}); k.bucket(BUCKET); },
 steps:[
  {kind:'task',title:'S3 へのゲートウェイエンドポイント',
   body:`VPC <code>data</code> には IGW も NAT ゲートウェイもありません。S3 用のゲートウェイエンドポイントを作り、<code>private-rt</code> に結んでください。<code>trace app1 ${OBJ}</code> が届けば完了です。`,
   hint:'<code>aws ec2 create-vpc-endpoint --vpc-id vpc-… --service-name com.amazonaws.ap-northeast-1.s3 --route-table-ids rtb-…</code>。種類を省略するとゲートウェイ型になります。',
   goal(w){ const t=reach(w,'app1',OBJ,443); return t.ok?true:'app1 から S3 のオブジェクトを読めません：'+why(t); },
   solve(w,run,q){ run(`aws ec2 create-vpc-endpoint --vpc-id ${q.vpc('data').id} --service-name com.amazonaws.ap-northeast-1.s3 --route-table-ids ${q.rt('private-rt').id}`); },
   explain:'ゲートウェイエンドポイントは、ルートテーブルに「S3 のプレフィックスリスト（S3 の IP 範囲）→ vpce-」のルートを足します。対象は S3 と DynamoDB だけで、<b>追加の料金はかかりません</b>。NAT ゲートウェイを通さないので、NAT のデータ処理料金も減らせます。'},
  {kind:'task',title:'エンドポイント経由だけに絞る',
   body:`バケット <code>${BUCKET}</code> に、<b>このエンドポイントを通らないアクセスをすべて拒否する</b>バケットポリシーを設定してください。<code>app1</code> からは読めるままにします。`,
   hint:`Deny の文に <code>"Condition":{"StringNotEquals":{"aws:SourceVpce":"vpce-…"}}</code> を付けます。端末で JSON を打つのは大変なので、「画面で操作」→「バケットポリシーを設定」の雛形を使うと楽です。Resource にはバケット（<code>arn:aws:s3:::${BUCKET}</code>）とオブジェクト（<code>…/*</code>）の両方を書きます。`,
   goal(w){ const b=w.buckets[0]; if(!b.policy) return 'バケットポリシーがありません。';
     const t=reach(w,'app1',OBJ,443); if(!t.ok) return 'app1 から読めなくなっています：'+why(t);
     const ep=w.endpoints.find(e=>e.svc==='s3'); const doc=JSON.parse(b.policy);
     const ask=(ctx,action='s3:GetObject',res=`arn:aws:s3:::${BUCKET}/reports/2026-12.csv`)=>SAA.evalPolicy({principal:{type:'AWS',arn:'arn:aws:iam::123456789012:role/app-role',account:'123456789012'},action,resource:res,ctx:{'aws:SecureTransport':'true',...ctx},resourceAccount:'123456789012'},
       {identity:SAA.rolePolicies(w,'app-role'),resource:{name:'バケットポリシー',doc}}).decision;
     if(ask({'aws:SourceIp':'203.0.113.50'})!=='Deny') return 'インターネット経由（エンドポイントを通らない）のアクセスが拒否されません。';
     if(ask({'aws:SourceIp':'203.0.113.50'},'s3:ListBucket',`arn:aws:s3:::${BUCKET}`)!=='Deny') return 'エンドポイントを通らない ListBucket（バケット自体への操作）が拒否されません。Resource にバケットの ARN も入れます。';
     if(ask({'aws:SourceVpce':ep.id,'aws:SourceVpc':ep.vpc})!=='Allow') return 'エンドポイント経由のアクセスまで拒否されています。';
     return true; },
   solve(w,run){ const ep=w.endpoints.find(e=>e.svc==='s3').id;
     const pol={Version:'2012-10-17',Statement:[{Sid:'DenyOutsideVpce',Effect:'Deny',Principal:'*',Action:'s3:*',Resource:[`arn:aws:s3:::${BUCKET}`,`arn:aws:s3:::${BUCKET}/*`],Condition:{StringNotEquals:{'aws:SourceVpce':ep}}}]};
     run(`aws s3api put-bucket-policy --bucket ${BUCKET} --policy '${JSON.stringify(pol)}'`); },
   explain:'バケットポリシーの Deny は、IAM ポリシーでどれだけ許可されていても優先されます（明示的な拒否）。<code>aws:SourceVpce</code> はゲートウェイエンドポイントやインターフェイスエンドポイントを通ったリクエストにだけ付く条件キーです。管理者まで締め出さないよう、実際の運用では例外の条件も検討します。'},
  {kind:'task',title:'VPC の DNS ホスト名',
   body:'次は Secrets Manager をインターフェイスエンドポイントで使います。インターフェイスエンドポイントで<b>プライベート DNS</b> を使うには、VPC の DNS 解決と DNS ホスト名の両方が有効である必要があります。<code>data</code> VPC の DNS ホスト名を有効にしてください。',
   hint:'<code>aws ec2 modify-vpc-attribute --vpc-id vpc-… --enable-dns-hostnames</code>。先にエンドポイントを作ろうとして、エラーを見てからでもかまいません。',
   goal:w=>Q(w).vpc('data').dnsHostnames?true:'data VPC の DNS ホスト名（enableDnsHostnames）が無効のままです。',
   solve(w,run,q){ run(`aws ec2 modify-vpc-attribute --vpc-id ${q.vpc('data').id} --enable-dns-hostnames`); },
   explain:'create-vpc で作った VPC は、DNS 解決（enableDnsSupport）は有効、DNS ホスト名（enableDnsHostnames）は無効で始まります。デフォルト VPC では両方とも有効です。'},
  {kind:'task',title:'Secrets Manager へのインターフェイスエンドポイント',
   body:'SG <code>endpoint-sg</code> を作って <code>app-sg</code> からの 443 番を許可し、Secrets Manager 用のインターフェイスエンドポイントを <code>private-a</code> と <code>private-c</code> に、<code>endpoint-sg</code> を付けて作ってください。<code>trace app1 secretsmanager</code> が届けば完了です。',
   hint:'<code>aws ec2 create-vpc-endpoint --vpc-id … --vpc-endpoint-type Interface --service-name com.amazonaws.ap-northeast-1.secretsmanager --subnet-ids subnet-… subnet-… --security-group-ids sg-…</code>',
   goal(w){ const ep=w.endpoints.find(e=>e.svc==='secretsmanager'&&e.type==='Interface'); if(!ep) return 'Secrets Manager のインターフェイスエンドポイントがありません。';
     if(new Set(ep.enis.map(e=>SAA.find(w.subnets,e.subnet).az)).size<2) return 'エンドポイントが 1 つの AZ にしかありません。2 つの AZ のサブネットに置いてください。';
     const t=reach(w,'app1','secretsmanager',443); if(!t.ok) return 'app1 から Secrets Manager に届きません：'+why(t); return true; },
   solve(w,run,q){ const v=q.vpc('data').id; const g=run(`aws ec2 create-security-group --group-name endpoint-sg --description "VPC endpoints" --vpc-id ${v}`).GroupId;
     run(`aws ec2 authorize-security-group-ingress --group-id ${g} --protocol tcp --port 443 --source-group ${q.sg('app-sg').id}`);
     run(`aws ec2 create-vpc-endpoint --vpc-id ${v} --vpc-endpoint-type Interface --service-name com.amazonaws.ap-northeast-1.secretsmanager --subnet-ids ${q.sub('private-a').id} ${q.sub('private-c').id} --security-group-ids ${g}`); },
   explain:'インターフェイスエンドポイント（AWS PrivateLink）は、サブネットにネットワークインターフェイスを置き、サービスの DNS 名をそのプライベート IP に解決させます。<b>SG で守られ、時間とデータ量で課金</b>されます。ゲートウェイ型（S3・DynamoDB のみ、無料、ルートテーブルで結ぶ）との違いは頻出です。'},
  {kind:'quiz',q:'プライベートサブネットの EC2 が NAT ゲートウェイ経由で S3 に大量のデータを送っており、NAT のデータ処理料金が高い。最も費用を下げられる対策は？',a:'S3 のゲートウェイ VPC エンドポイントを作り、プライベートサブネットのルートテーブルに結ぶ',
   w:['NAT ゲートウェイを AZ ごとに増やす','S3 のインターフェイス VPC エンドポイントを作る','EC2 にパブリック IP を付けて、パブリックサブネットに移す'],
   ex:'ゲートウェイエンドポイントには利用料もデータ処理料もかかりません。インターフェイスエンドポイントでも NAT は通らなくなりますが、時間とデータ量の料金がかかります。EC2 をパブリックに出すのはセキュリティの要件に反します。'},
 ]},
{phase:'セキュリティ',name:'NACL の障害対応',goal:'サブネット単位のファイアウォールで起きる、ステートレス特有の障害を直す。',
 setup(w){ const {v,pa}=webDone(w); const o=SAA.ops; const n=o.createNacl(w,{vpcId:v.id,name:'web-acl'});
   o.naclEntry(w,{naclId:n.id,no:100,egress:false,proto:'6',from:80,to:80,cidrBlock:'0.0.0.0/0',action:'allow'});
   o.naclEntry(w,{naclId:n.id,no:100,egress:true,proto:'6',from:80,to:80,cidrBlock:'0.0.0.0/0',action:'allow'});
   const as=w.nacls.find(x=>x.assocs.some(a=>a.subnet===pa.id)).assocs.find(a=>a.subnet===pa.id); o.replaceNaclAssoc(w,{assocId:as.id,naclId:n.id}); },
 steps:[
  {kind:'trouble',title:'NACL を入れたら Web が見えない',
   body:'前任者が <code>public-a</code> に NACL <code>web-acl</code> を設定し、「受信も送信も 80 番だけ許可した」と言っています。それ以来、<code>web1</code> にインターネットからつながりません。<code>web-acl</code> を使ったまま直してください。',
   hint:'<code>trace internet web1 80</code> でどの段で止まるかを見ます。<code>describe-network-acls</code> でルールを確かめ、<code>create-network-acl-entry</code> で足します。',
   goal(w){ const q=Q(w); if(SAA.naclOfSubnet(w,q.sub('public-a').id)?.name!=='web-acl') return 'public-a の NACL が web-acl ではなくなっています。web-acl のルールを直してください。';
     const t=reach(w,'internet','web1',80); return t.ok?true:'まだ届きません：'+why(t); },
   solve(w,run,q){ run(`aws ec2 create-network-acl-entry --network-acl-id ${q.nacl('web-acl').id} --rule-number 110 --protocol tcp --port-range From=1024,To=65535 --cidr-block 0.0.0.0/0 --rule-action allow --egress`); },
   explain:'NACL は<b>ステートレス</b>です。戻りの通信も新しい通信として評価されるので、利用者側のエフェメラルポート（一時的なポート。OS によって範囲が違う）への送信も許可が要ります。相手の OS が分からないインターネット向けでは、1024–65535 を許可するのが一般的です。'},
  {kind:'task',title:'攻撃元のネットワークを遮断する',
   body:'<code>192.0.2.0/24</code> から <code>web1</code> への不審なアクセスが続いています。このネットワークからの 80 番を遮断し、ほかの利用者（例: <code>198.51.100.77</code>）は今までどおりつながるようにしてください。',
   hint:'SG には拒否のルールを書けません。NACL の deny ルールを、許可のルール（100）より<b>小さい番号</b>で入れます。<code>trace internet:192.0.2.10 web1 80</code> のように送信元の IP を指定して確かめられます。',
   goal(w){ if(reach(w,'internet:192.0.2.10','web1',80).ok) return '192.0.2.10 からまだ届きます。';
     const t=reach(w,'internet:198.51.100.77','web1',80); return t.ok?true:'ほかの利用者からも届かなくなっています：'+why(t); },
   solve(w,run,q){ run(`aws ec2 create-network-acl-entry --network-acl-id ${q.nacl('web-acl').id} --rule-number 90 --protocol tcp --port-range From=80,To=80 --cidr-block 192.0.2.0/24 --rule-action deny --ingress`); },
   explain:'NACL のルールは<b>番号の小さい順に評価され、最初に当てはまったもので決まります</b>。deny を 100 より大きい番号で入れると、先に 100 の allow に当たって効きません。特定の IP を拒否するのは NACL（または AWS WAF）の役目です。'},
  {kind:'quiz',q:'セキュリティグループ（SG）とネットワーク ACL（NACL）の説明として正しいものは？',a:'SG はステートフルで許可だけを書き、NACL はステートレスで許可と拒否を番号順に評価する',
   w:['SG はステートレスで、戻りの通信にも送信ルールが要る','NACL はインスタンス単位、SG はサブネット単位で効く','SG のルールは番号の小さい順に評価され、最初に当てはまったもので決まる'],
   ex:'SG はネットワークインターフェイス単位で、すべてのルールを見て 1 つでも許可があれば通します。NACL はサブネット単位で、番号順に評価します。サブネットの中の通信には NACL は効きません。'},
 ]},
{phase:'ネットワーク',name:'VPC ピアリング',goal:'別の VPC にある共有サービスへ、プライベートな IP のままつなぐ。',
 setup(w){ const k=kit(w);
   const a=k.vpc('app','10.0.0.0/16'), s=k.vpc('shared','10.1.0.0/16'), l=k.vpc('legacy','10.0.0.0/16');
   const aa=k.sub(a,'app-a','10.0.1.0/24','a'), sa=k.sub(s,'shared-a','10.1.1.0/24','a'); k.sub(l,'legacy-a','10.0.1.0/24','a');
   k.rt(a,'app-rt',[aa]); k.rt(s,'shared-rt',[sa]);
   k.ec2(aa,'app1',[k.sg(a,'app-sg')]); k.ec2(sa,'tool1',[k.sg(s,'tool-sg')]); },
 steps:[
  {kind:'task',title:'ピアリング接続を作って承諾する',
   body:'VPC <code>app</code>（10.0.0.0/16）から VPC <code>shared</code>（10.1.0.0/16）へのピアリング接続を作り、承諾してください。',
   hint:'<code>aws ec2 create-vpc-peering-connection --vpc-id （app） --peer-vpc-id （shared）</code> のあと、<code>aws ec2 accept-vpc-peering-connection --vpc-peering-connection-id pcx-…</code>。<code>legacy</code> とつなごうとするとどうなるかも試せます。',
   goal(w){ const q=Q(w), a=q.vpc('app').id, s=q.vpc('shared').id;
     return w.pcxs.some(p=>p.status==='active'&&[p.req,p.acc].includes(a)&&[p.req,p.acc].includes(s))?true:'app と shared の間に active のピアリング接続がありません。'; },
   solve(w,run,q){ const p=run(`aws ec2 create-vpc-peering-connection --vpc-id ${q.vpc('app').id} --peer-vpc-id ${q.vpc('shared').id}`).VpcPeeringConnection.VpcPeeringConnectionId;
     run(`aws ec2 accept-vpc-peering-connection --vpc-peering-connection-id ${p}`); },
   explain:'ピアリングは、要求側が作り、相手側が承諾して <code>active</code> になります。別のアカウントや別のリージョンの VPC ともつなげます。CIDR が重なる VPC（<code>app</code> と <code>legacy</code>）とはつなげません。'},
  {kind:'task',title:'両側にルートを足す',
   body:'<code>app-rt</code> に 10.1.0.0/16 宛て、<code>shared-rt</code> に 10.0.0.0/16 宛てのルートを、ピアリング接続に向けて足してください。',
   hint:'<code>aws ec2 create-route --route-table-id … --destination-cidr-block 10.1.0.0/16 --vpc-peering-connection-id pcx-…</code> を両側に。',
   goal(w){ const q=Q(w); const has=(rt,d)=>q.rt(rt).routes.some(r=>r.dest===d&&r.type==='pcx'&&SAA.routeState(w,q.rt(rt),r)==='active');
     if(!has('app-rt','10.1.0.0/16')) return 'app-rt に 10.1.0.0/16 → pcx- のルートがありません。'; if(!has('shared-rt','10.0.0.0/16')) return 'shared-rt に 10.0.0.0/16 → pcx- のルートがありません（戻りの経路）。'; return true; },
   solve(w,run,q){ const p=w.pcxs.find(x=>x.status==='active').id;
     run(`aws ec2 create-route --route-table-id ${q.rt('app-rt').id} --destination-cidr-block 10.1.0.0/16 --vpc-peering-connection-id ${p}`);
     run(`aws ec2 create-route --route-table-id ${q.rt('shared-rt').id} --destination-cidr-block 10.0.0.0/16 --vpc-peering-connection-id ${p}`); },
   explain:'行きと帰りの両方にルートが要ります。片側だけだと、相手に届いても返事が戻りません。'},
  {kind:'task',title:'共有サービスの SG',
   body:'<code>tool1</code> の SG <code>tool-sg</code> に、<code>app</code> VPC（10.0.0.0/16）からの 443 番を許可してください。<code>trace app1 tool1 443</code> が届けば完了です。',
   hint:'<code>authorize-security-group-ingress --group-id （tool-sg） --protocol tcp --port 443 --cidr 10.0.0.0/16</code>',
   goal(w){ const t=reach(w,'app1','tool1',443); return t.ok?true:'app1 から tool1 に届きません：'+why(t); },
   solve(w,run,q){ run(`aws ec2 authorize-security-group-ingress --group-id ${q.sg('tool-sg').id} --protocol tcp --port 443 --cidr 10.0.0.0/16`); },
   explain:'同じリージョンのピアリングなら、相手の VPC の SG を参照することもできます。ここでは分かりやすさのため CIDR で許可しました。'},
  {kind:'quiz',q:'VPC A と B、B と C をそれぞれピアリングした。A から C へは通信できるか？',a:'できない。ピアリングは推移的に使えないので、A と C を直接つなぐか Transit Gateway を使う',
   w:['できる。B を経由するルートを A のルートテーブルに書けばよい','できる。ピアリングは自動で推移的になる','できない。ピアリングは同じアカウントの 2 つの VPC までしかつなげない'],
   ex:'VPC ピアリングは 1 対 1 の接続で、別のピアリングを中継できません（推移的なピアリングは不可）。多数の VPC をつなぐなら、ハブとして Transit Gateway を使うのが一般的です。'},
  {kind:'quiz',q:'VPC app（10.0.0.0/16）と VPC legacy（10.0.0.0/16）をピアリングしたい。どうなる？',a:'CIDR が重なっているのでピアリング接続は作れない（failed になる）',
   w:['作れるが、重なる範囲の通信は自動で NAT される','作れるが、ルートテーブルには 10.0.0.0/16 を書けない','作れる。CIDR の重なりはルートの優先度で解決される'],
   ex:'ピアリングする VPC どうしの CIDR は重なってはいけません。将来つなぐ可能性がある VPC は、最初から重ならないように CIDR を設計します。'},
 ]},
/* 保存した記録は「ステージ番号-課題番号」で持つので、新しいステージは末尾に足す */
{phase:'セキュリティ',name:'S3 のデータ保護',goal:'誤って公開されていたバケットを閉じ、誤った削除や上書きから戻せるようにする。',
 setup(w){ const {k}=webDone(w); k.role('app-role',[MP('AmazonS3ReadOnlyAccess')]); k.profile('app-profile','app-role');
   const pa=Q(w).sub('public-a'); k.ec2(pa,'app1',[Q(w).sg('web-sg')],{pub:true,profile:'app-profile'});
   const b=k.bucket(BUCKET); for(const x of Object.keys(b.bpa)) b.bpa[x]=false;
   b.policy=JSON.stringify({Version:'2012-10-17',Statement:[{Sid:'PublicRead',Effect:'Allow',Principal:'*',Action:'s3:GetObject',Resource:`arn:aws:s3:::${BUCKET}/*`}]}); },
 steps:[
  {kind:'trouble',title:'バケットが公開されている',
   body:`監査で、レポートを置くバケット <code>${BUCKET}</code> が誰でも読める状態だと指摘されました。<code>trace internet ${OBJ}</code> で、インターネットから読めることを確かめてください。そのうえで、このバケットのパブリックアクセスのブロックの 4 つの設定をすべて有効にしてください。`,
   hint:`<code>aws s3api put-public-access-block --bucket ${BUCKET} --public-access-block-configuration BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true</code>。「画面で操作」の「パブリックアクセスのブロック」でもできます。`,
   goal(w){ const b=w.buckets[0]; const off=Object.entries(b.bpa).filter(([,v])=>!v).map(([x])=>x);
     if(off.length) return `パブリックアクセスのブロックで、無効の設定があります：${off.join(', ')}`;
     const t=reach(w,'internet',OBJ); if(t.ok) return 'まだインターネットから読めます。';
     const a=reach(w,'app1',OBJ); return a.ok?true:'app1（社内のアプリ）からも読めなくなっています：'+why(a); },
   solve(w,run){ run(`aws s3api put-public-access-block --bucket ${BUCKET} --public-access-block-configuration BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true`); },
   explain:'4 つの設定のうち、<b>RestrictPublicBuckets</b> は公開のバケットポリシーがあっても匿名のアクセスに効かないようにし、<b>BlockPublicPolicy</b> は公開のポリシーを新しく設定できないようにします（ACL 側は BlockPublicAcls と IgnorePublicAcls）。IAM ロールで許可された app1 は、これまでどおり読めます。本番ではアカウントのレベルでも有効にし、SCP で変更を禁止します。'},
  {kind:'task',title:'公開のポリシーを消す',
   body:`ブロックで公開は止まりましたが、公開を許可するバケットポリシーが残っています。設定を見た人が誤解しないよう、このポリシーを削除してください。そのあと、同じポリシーを設定し直そうとするとどうなるかも試してください。`,
   hint:`<code>aws s3api delete-bucket-policy --bucket ${BUCKET}</code>。ポリシーの中身は <code>aws s3api get-bucket-policy --bucket ${BUCKET}</code> で見られます。`,
   goal(w){ const b=w.buckets[0]; if(b.policy&&SAA.isPublicPolicy(JSON.parse(b.policy))) return '公開を許可するバケットポリシーが残っています。';
     const a=reach(w,'app1',OBJ); return a.ok?true:'app1 から読めなくなっています：'+why(a); },
   solve(w,run){ run(`aws s3api delete-bucket-policy --bucket ${BUCKET}`); },
   explain:'BlockPublicPolicy が有効なので、<code>"Principal":"*"</code> を無条件で許可するポリシーを設定しようとすると AccessDenied になります。誤って公開する操作そのものを防げるのが、ブロックの設定の役割です。app1 はバケットポリシーではなく、ロールの IAM ポリシー（同じアカウントなのでどちらか一方の許可で足りる）で読んでいます。'},
  {kind:'task',title:'バージョニングを有効にする',
   body:`誤ってレポートを削除・上書きしても前の版に戻せるよう、<code>${BUCKET}</code> のバージョニングを有効にしてください。`,
   hint:`<code>aws s3api put-bucket-versioning --bucket ${BUCKET} --versioning-configuration Status=Enabled</code>`,
   goal(w){ return w.buckets[0].versioning==='Enabled'?true:'バージョニングが有効になっていません。'; },
   solve(w,run){ run(`aws s3api put-bucket-versioning --bucket ${BUCKET} --versioning-configuration Status=Enabled`); },
   explain:'バージョニングを有効にすると、上書きや削除の前の版が残ります（削除は「削除マーカー」が付くだけ）。一度有効にしたバケットは、無効には戻せず「停止」しかできません。古い版も課金されるので、ライフサイクルルールで最新でない版を一定の日数で消します。クロスリージョンレプリケーションとオブジェクトロックにも、バージョニングが必要です。'},
  {kind:'quiz',q:'このバケットのレポートを、規制により 5 年間、ルートユーザーを含めて誰も削除できないようにしたい。どうするか？',a:'S3 オブジェクトロックをコンプライアンスモードにして、保持期間を 5 年にする',
   w:['S3 オブジェクトロックをガバナンスモードにして、保持期間を 5 年にする','バケットポリシーで、全員の s3:DeleteObject を拒否する','バージョニングと MFA 削除を有効にする'],
   ex:'コンプライアンスモードでは、保持期間中は誰も削除や期間の短縮ができません。ガバナンスモードは、特別な権限（s3:BypassGovernanceRetention）があれば解除できます。バケットポリシーの拒否は、権限のある人がポリシーを書き換えれば外せます。'},
 ]},
];

/* =====================================================================
   ポリシー演習
   edit: 編集するポリシーの種類（identity / resource / scp / boundary / trust）
   fixed: 変えられないほかのポリシー。tests: 期待する判定
   ===================================================================== */
const A1='123456789012';
const user=(n,a=A1)=>({type:'AWS',arn:`arn:aws:iam::${a}:user/${n}`,account:a});
const role=(n,a=A1)=>({type:'AWS',arn:`arn:aws:iam::${a}:role/${n}`,account:a});
const svc=s=>({type:'Service',service:s});
const ADMIN={Version:'2012-10-17',Statement:[{Effect:'Allow',Action:'*',Resource:'*'}]};
const pj=o=>JSON.stringify(o,null,2);
const POLICIES=[
{title:'1 つのバケットだけ読める',edit:'identity',name:'analyst-policy',
 body:'分析担当の IAM ユーザー <code>analyst</code> に、バケット <code>reports</code> の<b>一覧の取得とオブジェクトの読み取りだけ</b>を許可したい。いまのポリシーでは一覧が取れません。テストがすべて期待どおりになるように直してください。',
 start:{Version:'2012-10-17',Statement:[{Effect:'Allow',Action:'s3:GetObject',Resource:'arn:aws:s3:::reports/*'}]},
 answer:{Version:'2012-10-17',Statement:[{Effect:'Allow',Action:'s3:ListBucket',Resource:'arn:aws:s3:::reports'},{Effect:'Allow',Action:'s3:GetObject',Resource:'arn:aws:s3:::reports/*'}]},
 tests:[
  {t:'reports のオブジェクトを読む',p:user('analyst'),a:'s3:GetObject',r:'arn:aws:s3:::reports/2026/12.csv',e:'Allow'},
  {t:'reports の一覧を取る',p:user('analyst'),a:'s3:ListBucket',r:'arn:aws:s3:::reports',e:'Allow'},
  {t:'reports に書き込む',p:user('analyst'),a:'s3:PutObject',r:'arn:aws:s3:::reports/2026/12.csv',e:'Deny'},
  {t:'別のバケット payroll を読む',p:user('analyst'),a:'s3:GetObject',r:'arn:aws:s3:::payroll/2026/12.csv',e:'Deny'},
 ],
 explain:'<code>s3:ListBucket</code> は<b>バケット</b>（<code>arn:aws:s3:::reports</code>）に対する操作、<code>s3:GetObject</code> は<b>オブジェクト</b>（<code>arn:aws:s3:::reports/*</code>）に対する操作です。<code>reports/*</code> はバケット自体に当てはまらないので、両方の ARN を使い分けます。'},
{title:'管理者でも監査ログは止めさせない',edit:'identity',name:'protect-trail',fixed:[{name:'AdministratorAccess',doc:ADMIN}],
 body:'運用担当 <code>ops</code> には <code>AdministratorAccess</code> がアタッチされています。もう 1 つポリシーを追加して、CloudTrail の<b>ログの停止（StopLogging）と証跡の削除（DeleteTrail）だけ</b>をできないようにしてください。',
 start:{Version:'2012-10-17',Statement:[{Effect:'Allow',Action:'cloudtrail:Describe*',Resource:'*'}]},
 answer:{Version:'2012-10-17',Statement:[{Effect:'Deny',Action:['cloudtrail:StopLogging','cloudtrail:DeleteTrail'],Resource:'*'}]},
 tests:[
  {t:'EC2 を起動する',p:user('ops'),a:'ec2:RunInstances',r:`arn:aws:ec2:ap-northeast-1:${A1}:instance/*`,e:'Allow'},
  {t:'証跡を一覧する',p:user('ops'),a:'cloudtrail:DescribeTrails',r:'*',e:'Allow'},
  {t:'ログを止める',p:user('ops'),a:'cloudtrail:StopLogging',r:`arn:aws:cloudtrail:ap-northeast-1:${A1}:trail/org-trail`,e:'Deny'},
  {t:'証跡を消す',p:user('ops'),a:'cloudtrail:DeleteTrail',r:`arn:aws:cloudtrail:ap-northeast-1:${A1}:trail/org-trail`,e:'Deny'},
 ],
 explain:'Allow を減らすのではなく、<b>明示的な Deny</b> を足します。Deny はどの Allow よりも優先されるので、AdministratorAccess があっても止められます。組織全体で強制するなら、Organizations の SCP に同じ Deny を書きます。'},
{title:'HTTPS 以外の通信を拒否する',edit:'resource',name:'バケットポリシー',fixed:[{name:'AmazonS3ReadOnlyAccess（app-role）',doc:SAA.MANAGED[MP('AmazonS3ReadOnlyAccess')]}],
 body:'バケット <code>web-assets</code> へのアクセスを、<b>暗号化された通信（HTTPS）だけ</b>に限りたい。いまのバケットポリシーは、すべてを拒否してしまっています。ロール <code>app-role</code> は S3 の読み取り権限を持っています。',
 start:{Version:'2012-10-17',Statement:[{Sid:'DenyInsecure',Effect:'Deny',Principal:'*',Action:'s3:*',Resource:['arn:aws:s3:::web-assets','arn:aws:s3:::web-assets/*']}]},
 answer:{Version:'2012-10-17',Statement:[{Sid:'DenyInsecure',Effect:'Deny',Principal:'*',Action:'s3:*',Resource:['arn:aws:s3:::web-assets','arn:aws:s3:::web-assets/*'],Condition:{Bool:{'aws:SecureTransport':'false'}}}]},
 tests:[
  {t:'app-role が HTTPS で読む',p:role('app-role'),a:'s3:GetObject',r:'arn:aws:s3:::web-assets/logo.png',ctx:{'aws:SecureTransport':'true'},e:'Allow'},
  {t:'app-role が HTTP で読む',p:role('app-role'),a:'s3:GetObject',r:'arn:aws:s3:::web-assets/logo.png',ctx:{'aws:SecureTransport':'false'},e:'Deny'},
  {t:'app-role が HTTPS で書く（権限なし）',p:role('app-role'),a:'s3:PutObject',r:'arn:aws:s3:::web-assets/logo.png',ctx:{'aws:SecureTransport':'true'},e:'Deny'},
  {t:'匿名で HTTPS で読む',p:{type:'Anonymous'},a:'s3:GetObject',r:'arn:aws:s3:::web-assets/logo.png',ctx:{'aws:SecureTransport':'true'},e:'Deny'},
 ],
 explain:'Deny に <code>"Condition":{"Bool":{"aws:SecureTransport":"false"}}</code> を付けると、HTTP のときだけ拒否されます。このポリシーは許可を与えないので、HTTPS でも権限のない操作や匿名のアクセスは、暗黙の拒否のままです。'},
{title:'MFA なしでは止められない',edit:'identity',name:'ops-ec2',
 body:'IAM ユーザー <code>ops</code> は、EC2 の一覧はいつでも見られますが、<b>インスタンスの停止は MFA で認証したときだけ</b>許可したい。',
 start:{Version:'2012-10-17',Statement:[{Effect:'Allow',Action:'ec2:Describe*',Resource:'*'},{Effect:'Allow',Action:'ec2:StopInstances',Resource:'*'}]},
 answer:{Version:'2012-10-17',Statement:[{Effect:'Allow',Action:'ec2:Describe*',Resource:'*'},{Effect:'Allow',Action:'ec2:StopInstances',Resource:'*',Condition:{Bool:{'aws:MultiFactorAuthPresent':'true'}}}]},
 tests:[
  {t:'MFA なしで一覧を見る',p:user('ops'),a:'ec2:DescribeInstances',r:'*',e:'Allow'},
  {t:'MFA ありで停止する',p:user('ops'),a:'ec2:StopInstances',r:`arn:aws:ec2:ap-northeast-1:${A1}:instance/i-0abc`,ctx:{'aws:MultiFactorAuthPresent':'true'},e:'Allow'},
  {t:'アクセスキーで停止する（MFA のキーがない）',p:user('ops'),a:'ec2:StopInstances',r:`arn:aws:ec2:ap-northeast-1:${A1}:instance/i-0abc`,e:'Deny'},
  {t:'MFA なしのコンソールで停止する',p:user('ops'),a:'ec2:StopInstances',r:`arn:aws:ec2:ap-northeast-1:${A1}:instance/i-0abc`,ctx:{'aws:MultiFactorAuthPresent':'false'},e:'Deny'},
 ],
 explain:'長期のアクセスキーで呼んだリクエストには、<code>aws:MultiFactorAuthPresent</code> のキー自体がありません。Allow に <code>Bool … "true"</code> を付ける書き方なら、キーがないときは条件が成り立たず拒否されます。Deny で書くときは <code>BoolIfExists … "false"</code> を使わないと、キーのないリクエストを拒否し損ねます。'},
{title:'会社のネットワークからだけ',edit:'identity',name:'office-only',fixed:[{name:'AdministratorAccess',doc:ADMIN}],
 body:'管理者 <code>admin</code> の操作を、会社のネットワーク <code>203.0.113.0/24</code> から来たものだけに限りたい。AdministratorAccess はそのままにして、もう 1 つポリシーを足してください。',
 start:{Version:'2012-10-17',Statement:[{Effect:'Allow',Action:'*',Resource:'*',Condition:{IpAddress:{'aws:SourceIp':'203.0.113.0/24'}}}]},
 answer:{Version:'2012-10-17',Statement:[{Effect:'Deny',Action:'*',Resource:'*',Condition:{NotIpAddress:{'aws:SourceIp':'203.0.113.0/24'}}}]},
 tests:[
  {t:'会社から S3 の一覧',p:user('admin'),a:'s3:ListAllMyBuckets',r:'*',ctx:{'aws:SourceIp':'203.0.113.50'},e:'Allow'},
  {t:'自宅から S3 の一覧',p:user('admin'),a:'s3:ListAllMyBuckets',r:'*',ctx:{'aws:SourceIp':'198.51.100.9'},e:'Deny'},
  {t:'会社から EC2 を起動',p:user('admin'),a:'ec2:RunInstances',r:'*',ctx:{'aws:SourceIp':'203.0.113.200'},e:'Allow'},
  {t:'自宅から IAM ユーザーを作る',p:user('admin'),a:'iam:CreateUser',r:'*',ctx:{'aws:SourceIp':'198.51.100.9'},e:'Deny'},
 ],
 explain:'条件付きの Allow を足しても、AdministratorAccess の無条件の Allow があるので制限になりません。制限したいときは <b>NotIpAddress の Deny</b> です。なお AWS のサービスが利用者に代わって呼ぶ操作（CloudFormation など）では送信元 IP が変わるので、実際の運用では <code>aws:ViaAWSService</code> の例外も検討します。'},
{title:'別のアカウントに一部だけ公開する',edit:'resource',name:'バケットポリシー（アカウント 111122223333）',
 body:'アカウント <code>111122223333</code> のバケット <code>shared-data</code> の <code>exports/</code> の下だけを、取引先のアカウント <code>444455556666</code> のロール <code>partner-reader</code> に読ませたい。取引先側の IAM ポリシーは S3 の読み取りを許可済みです。',
 start:{Version:'2012-10-17',Statement:[]},
 answer:{Version:'2012-10-17',Statement:[{Effect:'Allow',Principal:{AWS:'arn:aws:iam::444455556666:role/partner-reader'},Action:'s3:GetObject',Resource:'arn:aws:s3:::shared-data/exports/*'}]},
 tests:[
  {t:'partner-reader が exports を読む',p:role('partner-reader','444455556666'),a:'s3:GetObject',r:'arn:aws:s3:::shared-data/exports/2026-12.csv',ra:'111122223333',id:[{name:'partner の IAM ポリシー',doc:{Version:'2012-10-17',Statement:[{Effect:'Allow',Action:'s3:GetObject',Resource:'*'}]}}],e:'Allow'},
  {t:'partner-reader が internal を読む',p:role('partner-reader','444455556666'),a:'s3:GetObject',r:'arn:aws:s3:::shared-data/internal/cost.csv',ra:'111122223333',id:[{name:'partner の IAM ポリシー',doc:{Version:'2012-10-17',Statement:[{Effect:'Allow',Action:'s3:GetObject',Resource:'*'}]}}],e:'Deny'},
  {t:'partner-reader が exports に書く',p:role('partner-reader','444455556666'),a:'s3:PutObject',r:'arn:aws:s3:::shared-data/exports/x.csv',ra:'111122223333',id:[{name:'partner の IAM ポリシー',doc:{Version:'2012-10-17',Statement:[{Effect:'Allow',Action:'s3:*',Resource:'*'}]}}],e:'Deny'},
  {t:'無関係のアカウントのロールが読む',p:role('reader','777788889999'),a:'s3:GetObject',r:'arn:aws:s3:::shared-data/exports/2026-12.csv',ra:'111122223333',id:[{name:'その IAM ポリシー',doc:{Version:'2012-10-17',Statement:[{Effect:'Allow',Action:'s3:*',Resource:'*'}]}}],e:'Deny'},
 ],
 explain:'別のアカウントからのアクセスには、<b>呼ぶ側の IAM ポリシー</b>と<b>リソース側のポリシー</b>の両方の許可が要ります。同じアカウントなら、どちらか一方の許可で足ります。Principal にはロールの ARN を書くと、そのロールだけに絞れます。'},
{title:'タグで権限を分ける（ABAC）',edit:'identity',name:'developers',
 body:'開発者には、<b>自分のプロジェクトのタグ（Project）が付いたインスタンスだけ</b>、起動と停止を許可したい。開発者の IAM ロールには <code>Project</code> タグ（例: alpha）が付いています。プロジェクトが増えてもポリシーを書き換えずに済むようにしてください。',
 start:{Version:'2012-10-17',Statement:[{Effect:'Allow',Action:['ec2:StartInstances','ec2:StopInstances'],Resource:'arn:aws:ec2:*:*:instance/*',Condition:{StringEquals:{'ec2:ResourceTag/Project':'alpha'}}}]},
 answer:{Version:'2012-10-17',Statement:[{Effect:'Allow',Action:['ec2:StartInstances','ec2:StopInstances'],Resource:'arn:aws:ec2:*:*:instance/*',Condition:{StringEquals:{'ec2:ResourceTag/Project':'${aws:PrincipalTag/Project}'}}}]},
 tests:[
  {t:'alpha の人が alpha のインスタンスを止める',p:role('dev-alpha'),a:'ec2:StopInstances',r:`arn:aws:ec2:ap-northeast-1:${A1}:instance/i-0a1`,ctx:{'aws:PrincipalTag/Project':'alpha','ec2:ResourceTag/Project':'alpha'},e:'Allow'},
  {t:'alpha の人が beta のインスタンスを止める',p:role('dev-alpha'),a:'ec2:StopInstances',r:`arn:aws:ec2:ap-northeast-1:${A1}:instance/i-0b2`,ctx:{'aws:PrincipalTag/Project':'alpha','ec2:ResourceTag/Project':'beta'},e:'Deny'},
  {t:'beta の人が beta のインスタンスを起動する',p:role('dev-beta'),a:'ec2:StartInstances',r:`arn:aws:ec2:ap-northeast-1:${A1}:instance/i-0b2`,ctx:{'aws:PrincipalTag/Project':'beta','ec2:ResourceTag/Project':'beta'},e:'Allow'},
  {t:'alpha の人が alpha のインスタンスを削除する',p:role('dev-alpha'),a:'ec2:TerminateInstances',r:`arn:aws:ec2:ap-northeast-1:${A1}:instance/i-0a1`,ctx:{'aws:PrincipalTag/Project':'alpha','ec2:ResourceTag/Project':'alpha'},e:'Deny'},
 ],
 explain:'<code>${aws:PrincipalTag/Project}</code> は<b>ポリシー変数</b>で、評価のときに呼び出した人のタグの値に置き換わります。属性（タグ）で権限を決める方式を ABAC と呼び、プロジェクトや人が増えてもポリシーを増やさずに済みます。'},
{title:'東京リージョン以外を禁止する（SCP）',edit:'scp',name:'region-guard',fixed:[{name:'FullAWSAccess（SCP）',doc:ADMIN,scp:true},{name:'AdministratorAccess',doc:ADMIN}],
 body:'Organizations の SCP で、メンバーアカウントが <b>ap-northeast-1 以外のリージョンを使えない</b>ようにしたい。ただし IAM や STS などのグローバルなサービスは、リクエストのリージョンが us-east-1 になるので止めないようにします。',
 start:{Version:'2012-10-17',Statement:[{Effect:'Deny',Action:'*',Resource:'*',Condition:{StringNotEquals:{'aws:RequestedRegion':'ap-northeast-1'}}}]},
 answer:{Version:'2012-10-17',Statement:[{Effect:'Deny',NotAction:['iam:*','sts:*','organizations:*','route53:*','cloudfront:*','support:*'],Resource:'*',Condition:{StringNotEquals:{'aws:RequestedRegion':'ap-northeast-1'}}}]},
 tests:[
  {t:'東京で EC2 を起動',p:role('admin-role'),a:'ec2:RunInstances',r:'*',ctx:{'aws:RequestedRegion':'ap-northeast-1'},e:'Allow'},
  {t:'バージニア北部で EC2 を起動',p:role('admin-role'),a:'ec2:RunInstances',r:'*',ctx:{'aws:RequestedRegion':'us-east-1'},e:'Deny'},
  {t:'IAM ロールを作る（us-east-1 扱い）',p:role('admin-role'),a:'iam:CreateRole',r:'*',ctx:{'aws:RequestedRegion':'us-east-1'},e:'Allow'},
  {t:'オレゴンでバケットを作る',p:role('admin-role'),a:'s3:CreateBucket',r:'*',ctx:{'aws:RequestedRegion':'us-west-2'},e:'Deny'},
 ],
 explain:'SCP は<b>権限の上限</b>を決めるもので、それ自体は権限を与えません。<code>NotAction</code> を使うと「これら以外のすべての操作」を対象にでき、グローバルなサービスを除外できます。SCP は管理アカウントには効きません。'},
{title:'EC2 だけが引き受けられるロール',edit:'trust',name:'信頼ポリシー（app-role）',
 body:'ロール <code>app-role</code> の信頼ポリシーを書いてください。<b>EC2 のサービスだけ</b>がこのロールを引き受けられるようにします。',
 start:{Version:'2012-10-17',Statement:[{Effect:'Allow',Principal:'*',Action:'sts:AssumeRole'}]},
 answer:{Version:'2012-10-17',Statement:[{Effect:'Allow',Principal:{Service:'ec2.amazonaws.com'},Action:'sts:AssumeRole'}]},
 tests:[
  {t:'EC2 が引き受ける',p:svc('ec2.amazonaws.com'),a:'sts:AssumeRole',r:`arn:aws:iam::${A1}:role/app-role`,e:'Allow'},
  {t:'Lambda が引き受ける',p:svc('lambda.amazonaws.com'),a:'sts:AssumeRole',r:`arn:aws:iam::${A1}:role/app-role`,e:'Deny'},
  {t:'匿名で引き受ける',p:{type:'Anonymous'},a:'sts:AssumeRole',r:`arn:aws:iam::${A1}:role/app-role`,e:'Deny'},
 ],
 explain:'信頼ポリシーはロールに付くリソースベースのポリシーで、Principal に「誰が引き受けられるか」を書きます。<code>"Principal":"*"</code> は危険で、誰でも引き受けられる状態になり得ます。'},
{title:'アクセス許可の境界',edit:'boundary',name:'dev-boundary',fixed:[{name:'AdministratorAccess',doc:ADMIN}],
 body:'開発者 <code>dev</code> に AdministratorAccess が付いてしまっています。アクセス許可の境界（Permissions Boundary）を設定して、<b>S3 と CloudWatch Logs だけ</b>に権限を限ってください。',
 start:{Version:'2012-10-17',Statement:[{Effect:'Allow',Action:'*',Resource:'*'}]},
 answer:{Version:'2012-10-17',Statement:[{Effect:'Allow',Action:['s3:*','logs:*'],Resource:'*'}]},
 tests:[
  {t:'S3 にオブジェクトを置く',p:user('dev'),a:'s3:PutObject',r:'arn:aws:s3:::dev-bucket/a.txt',e:'Allow'},
  {t:'ログを書く',p:user('dev'),a:'logs:PutLogEvents',r:'*',e:'Allow'},
  {t:'IAM ユーザーを作る',p:user('dev'),a:'iam:CreateUser',r:'*',e:'Deny'},
  {t:'EC2 を起動する',p:user('dev'),a:'ec2:RunInstances',r:'*',e:'Deny'},
 ],
 explain:'境界は「アイデンティティベースのポリシーが与えられる権限の上限」です。実際に使える権限は、<b>ポリシーと境界の両方が許可する範囲（積集合）</b>になります。開発者に IAM ロールの作成を任せつつ、権限の昇格を防ぐのによく使います。'},
];

/* =====================================================================
   四択（d: sec=セキュア / res=弾力性 / perf=高性能 / cost=コスト最適化）
   ===================================================================== */
const DOMAINS={sec:'1 セキュア',res:'2 弾力性',perf:'3 高性能',cost:'4 コスト'};
const QUIZ=[
{d:'sec',q:'S3 に保存するデータを暗号化したい。鍵の使用を CloudTrail で監査でき、鍵のポリシーで使える人を絞れる方式は？',a:'SSE-KMS（カスタマーマネージドキー）',w:['SSE-S3','オブジェクトを Base64 にエンコードして保存する','バケットのバージョニングを有効にする'],
 ex:'SSE-KMS では鍵の使用が KMS の API 呼び出しとして CloudTrail に記録され、キーポリシーで使える人を制御できます。SSE-S3 は S3 が鍵を管理し、利用者は鍵を直接制御しません。2023 年以降、新しいオブジェクトは既定で SSE-S3 で暗号化されます。'},
{d:'sec',q:'RDS のパスワードを定期的に自動で変更（ローテーション）したい。最も手間が少ないのは？',a:'AWS Secrets Manager に保存し、自動ローテーションを有効にする',w:['Systems Manager Parameter Store の SecureString に保存する','EC2 のユーザーデータに書き、月に 1 回書き換える','KMS で暗号化したファイルを S3 に置く'],
 ex:'Secrets Manager は RDS などの認証情報の自動ローテーションに対応しています。Parameter Store も暗号化して保存できますが、ローテーションの仕組みは自分で作る必要があります。'},
{d:'sec',q:'Web アプリへの SQL インジェクションやクロスサイトスクリプティングを防ぎたい。ALB の前で使うサービスは？',a:'AWS WAF',w:['AWS Shield Standard','Amazon GuardDuty','ネットワーク ACL'],
 ex:'WAF は HTTP のリクエストの中身を見てブロックします（ALB、CloudFront、API Gateway などに関連付け）。Shield は DDoS 対策、GuardDuty は脅威の検出、NACL は IP とポートでの制御です。'},
{d:'sec',q:'S3 の静的ファイルを CloudFront 経由でだけ配信し、S3 への直接のアクセスは禁止したい。',a:'CloudFront のオリジンアクセスコントロール（OAC）を使い、バケットポリシーで CloudFront からのアクセスだけを許可する',w:['バケットを公開し、Referer ヘッダーで CloudFront からのアクセスか判定する','S3 Transfer Acceleration を有効にする','バケットポリシーで、CloudFront のエッジの IP 範囲を許可する'],
 ex:'OAC は CloudFront がオリジンの S3 に署名付きでリクエストする仕組みです。バケットはブロックパブリックアクセスを有効にしたまま、CloudFront のディストリビューションからのアクセスだけを許可できます（以前の方式は OAI）。'},
{d:'sec',q:'複数の AWS アカウントで、組織として特定のサービスの利用を一律に禁止したい。',a:'AWS Organizations のサービスコントロールポリシー（SCP）',w:['各アカウントの IAM ユーザーに、同じ IAM ポリシーをアタッチする','AWS Config のルールで違反を検出する','IAM のパスワードポリシーを設定する'],
 ex:'SCP は組織単位（OU）やアカウントに権限の上限を設定し、そのアカウントの管理者を含む全員に効きます（管理アカウントを除く）。Config は検出であって防止ではありません。'},
{d:'sec',q:'プライベートサブネットの EC2 に、踏み台サーバーや SSH の受信ルールなしでログインして作業したい。',a:'AWS Systems Manager Session Manager',w:['EC2 にパブリック IP を付けて、SG で 22 番を開ける','NAT ゲートウェイ経由で SSH する','VPC ピアリングで社内とつなぐ'],
 ex:'Session Manager は SSM エージェントが外向きに接続する方式なので、受信ポートを開ける必要がありません。操作のログも残せます。インターネットに出られない VPC では、ssm と ssmmessages のインターフェイスエンドポイントを使います（SSM エージェント 3.3.40.0 より前の版では ec2messages も必要です）。'},
{d:'sec',q:'アカウント内の不審な API 呼び出しや、EC2 の暗号通貨マイニングのような通信を自動で検出したい。',a:'Amazon GuardDuty',w:['Amazon Inspector','Amazon Macie','AWS Trusted Advisor'],
 ex:'GuardDuty は CloudTrail、VPC フローログ、DNS ログなどを分析して脅威を検出します。Inspector は EC2 やコンテナイメージの脆弱性の検査、Macie は S3 の機密データの検出です。'},
{d:'sec',q:'S3 に保存されている個人情報（氏名やクレジットカード番号など）を自動で見つけたい。',a:'Amazon Macie',w:['Amazon GuardDuty','AWS Security Hub','Amazon Detective'],
 ex:'Macie は機械学習とパターン照合で S3 の機密データを検出します。'},
{d:'sec',q:'社外の人に、S3 のオブジェクト 1 つを 1 時間だけダウンロードさせたい。バケットは非公開のままにする。',a:'署名付き URL（presigned URL）を発行する',w:['バケットポリシーで Principal を "*" にして、1 時間後に戻す','その人の IAM ユーザーを作る','オブジェクトの ACL を public-read にする'],
 ex:'署名付き URL は、発行した人の権限で、有効期限付きのアクセスを渡せます。'},
{d:'sec',q:'暗号化していない既存の RDS インスタンスを暗号化したい。正しい手順は？',a:'スナップショットを取り、暗号化を指定してコピーし、そこから新しいインスタンスを復元する',w:['modify-db-instance で暗号化を有効にする','リードレプリカを暗号化ありで作り、昇格する','パラメータグループで暗号化を有効にする'],
 ex:'RDS の保存時の暗号化は、作成後に直接は有効にできません。暗号化したスナップショットのコピーから復元します。暗号化していないインスタンスから、暗号化したリードレプリカは作れません。'},
{d:'sec',q:'IAM ポリシーの評価で、同じリクエストに Allow と Deny の両方の文が当てはまった。結果は？',a:'拒否される。明示的な Deny は常に Allow より優先される',w:['許可される。Allow が 1 つでもあれば許可される','ポリシーがアタッチされた順に、後のものが優先される','Statement の Sid の辞書順で、先のものが優先される'],
 ex:'評価の順は「明示的な Deny → （SCP・境界などの上限）→ Allow → どれもなければ暗黙の拒否」です。'},
{d:'res',q:'Web アプリを、1 つの AZ が止まっても動き続けるようにしたい。最も適切な構成は？',a:'2 つ以上の AZ にまたがる Auto Scaling グループを、ALB の後ろに置く',w:['1 つの AZ に大きなインスタンスを置き、Elastic IP を付ける','1 つの AZ に Auto Scaling グループを置き、最小台数を 4 にする','2 つのリージョンに 1 台ずつ置き、手動で切り替える'],
 ex:'台数を増やしても同じ AZ なら、AZ の障害で全台止まります。複数 AZ にまたがる Auto Scaling と ALB が、可用性の基本形です。'},
{d:'res',q:'RDS MySQL を、AZ の障害時に自動で切り替わるようにしたい。',a:'Multi-AZ 配置にする',w:['同じ AZ にリードレプリカを作る','自動バックアップの保持期間を 35 日にする','インスタンスのサイズを大きくする'],
 ex:'Multi-AZ は別の AZ に同期でスタンバイを持ち、自動でフェイルオーバーします。リードレプリカは非同期で、昇格は基本的に手動です（Aurora は別）。'},
{d:'res',q:'注文処理システムで、注文の急増時にも注文を取りこぼさず、後ろの処理サーバーが自分のペースで処理できるようにしたい。',a:'Amazon SQS のキューを間に置き、処理サーバーがキューから取り出す',w:['処理サーバーの前に ALB を置く','注文を DynamoDB に書き、処理サーバーが 1 秒ごとに全件を読む','処理サーバーのインスタンスを最大のサイズにする'],
 ex:'キューで疎結合にすると、受け付けと処理を切り離せます。キューの長さに応じて処理サーバーの台数を Auto Scaling で変える構成もよく出ます。'},
{d:'res',q:'1 つのイベントを、在庫・配送・通知の 3 つのシステムに同時に届け、それぞれが独立して処理できるようにしたい。',a:'SNS トピックに発行し、3 つの SQS キューでサブスクライブする（ファンアウト）',w:['1 つの SQS 標準キューに入れ、3 つのシステムが同じキューから取り出す','3 つのシステムを順番に同期で呼び出す','SQS FIFO キューに入れる'],
 ex:'1 つのキューを複数のシステムで取り合うと、1 つのメッセージは 1 つのシステムにしか届きません。SNS から複数の SQS へ配るファンアウトが定番です。'},
{d:'res',q:'送られてきた順番どおりに、重複なく 1 回だけ処理する必要がある。',a:'Amazon SQS FIFO キュー',w:['Amazon SQS 標準キュー','Amazon SNS 標準トピック','Amazon S3 のイベント通知'],
 ex:'SQS 標準キューは「少なくとも 1 回」の配信で、順序はベストエフォートです。FIFO キューは順序を保ち、重複を排除できますが、標準キューよりスループットの上限があります。'},
{d:'res',q:'S3 のオブジェクトを、別のリージョンのバケットへ自動でコピーしたい。前提として必要な設定は？',a:'コピー元とコピー先の両方のバケットでバージョニングを有効にする',w:['コピー元のバケットを公開する','両方のバケットを同じ名前にする','S3 Transfer Acceleration を有効にする'],
 ex:'レプリケーション（クロスリージョン・同一リージョン）には、両方のバケットのバージョニングと、S3 がレプリケーションに使う IAM ロールが要ります。設定した後に作られたオブジェクトが対象で、既存のものは S3 バッチレプリケーションで複製します。'},
{d:'res',q:'Route 53 で、プライマリのサイトが止まったときだけ、待機系のサイトへ自動で切り替えたい。',a:'フェイルオーバールーティングとヘルスチェック',w:['加重ルーティング（重み 100 対 0）','位置情報ルーティング','シンプルルーティングで 2 つの IP を返す'],
 ex:'フェイルオーバールーティングは、プライマリのヘルスチェックが失敗したときにセカンダリを返します。'},
{d:'res',q:'災害対策で、RPO と RTO を数分程度にしたい。ただし本番と同じ規模を常に動かす費用はかけられない。',a:'ウォームスタンバイ（縮小した本番環境を別リージョンで常に動かす）',w:['バックアップと復元','パイロットライト（データだけ複製し、サーバーは止めておく）','マルチサイトのアクティブ/アクティブ'],
 ex:'費用と復旧時間の順は、バックアップと復元（数時間）→ パイロットライト（数十分）→ ウォームスタンバイ（数分）→ アクティブ/アクティブ（ほぼ即時）です。'},
{d:'res',q:'EC2 にアタッチした EBS ボリュームのデータを、別の AZ のインスタンスで使いたい。',a:'スナップショットを取り、別の AZ で新しいボリュームを作る',w:['ボリュームをそのまま別の AZ のインスタンスにアタッチする','ボリュームの AZ を modify-volume で変える','インスタンスストアにコピーする'],
 ex:'EBS ボリュームは作成した AZ の中でだけ使えます。スナップショットは S3 に保存され（利用者からは見えない）、どの AZ でもボリュームを作れます。'},
{d:'res',q:'Amazon Aurora で、リージョン全体の障害に備え、別のリージョンで 1 分程度で書き込みを再開できるようにしたい。',a:'Aurora Global Database',w:['同じリージョンに Aurora レプリカを 15 台作る','自動バックアップを別のリージョンにコピーする','Aurora Serverless に変える'],
 ex:'Aurora Global Database は、ストレージのレベルで別のリージョンへ低遅延でレプリケーションし、セカンダリのリージョンを昇格できます。'},
{d:'perf',q:'世界中の利用者に、画像や動画などの静的コンテンツを低い遅延で配信したい。',a:'Amazon CloudFront',w:['S3 のクロスリージョンレプリケーションで全リージョンにコピーする','ALB を各リージョンに置く','EC2 のインスタンスサイズを大きくする'],
 ex:'CloudFront は世界中のエッジロケーションでキャッシュし、利用者の近くから配信します。'},
{d:'perf',q:'RDS への同じ読み取りクエリが多く、DB の負荷が高い。アプリの変更を許容して、読み取りの応答を速くしたい。',a:'Amazon ElastiCache で結果をキャッシュする',w:['RDS のストレージを増やす','RDS を Multi-AZ にする','NAT ゲートウェイを増やす'],
 ex:'よく読まれる結果をメモリにキャッシュすると、DB の負荷と応答時間を下げられます。Multi-AZ は可用性のためで、読み取りの性能は上がりません。'},
{d:'perf',q:'DynamoDB の読み取りを、マイクロ秒単位の応答にしたい。アプリの変更は最小にする。',a:'DynamoDB Accelerator（DAX）',w:['ElastiCache for Redis','DynamoDB のグローバルテーブル','DynamoDB Streams'],
 ex:'DAX は DynamoDB の API と互換のインメモリキャッシュで、既存のコードの変更が少なく済みます。'},
{d:'perf',q:'EC2 上の重要なデータベースに、一貫して非常に高い IOPS と低い遅延が必要。',a:'EBS プロビジョンド IOPS SSD（io2）',w:['EBS スループット最適化 HDD（st1）','EBS Cold HDD（sc1）','Amazon S3'],
 ex:'io2 / io1 は IOPS を指定して確保できます。st1 は大きなファイルを順に読むような処理向け、sc1 はアクセスの少ないデータ向けの HDD です。汎用 SSD の gp3 も IOPS を指定できますが、上限は io2 より低くなります。'},
{d:'perf',q:'複数の Linux の EC2 から、同時に読み書きできる共有ファイルシステムが必要。AZ をまたいで使いたい。',a:'Amazon EFS',w:['Amazon EBS（gp3）','インスタンスストア','Amazon FSx for Windows File Server'],
 ex:'EFS は NFS で多数のインスタンスから同時にマウントでき、複数の AZ にデータを保存します。EBS は基本的に 1 つの AZ の 1 つのインスタンス用です。'},
{d:'perf',q:'Windows のアプリで、Active Directory と連携した SMB のファイル共有が必要。',a:'Amazon FSx for Windows File Server',w:['Amazon EFS','Amazon FSx for Lustre','Amazon S3 Glacier'],
 ex:'FSx for Windows File Server は SMB と AD に対応したマネージドなファイルサーバーです。FSx for Lustre は HPC や機械学習の高速な処理向けです。'},
{d:'perf',q:'遠く離れた拠点から、1 つの S3 バケットへ大きなファイルを速くアップロードしたい。',a:'S3 Transfer Acceleration を有効にし、マルチパートアップロードを使う',w:['バケットのバージョニングを有効にする','S3 Intelligent-Tiering を使う','バケットを利用者の近くのリージョンに作り直し、毎回手動でコピーする'],
 ex:'Transfer Acceleration は CloudFront のエッジから AWS のネットワークを通して S3 へ転送します。マルチパートアップロードは大きなファイルを分割して並列に送ります。'},
{d:'perf',q:'TCP で非常に多くの接続を低い遅延で受けたい。クライアントには固定の IP アドレスを渡したい。',a:'Network Load Balancer',w:['Application Load Balancer','Classic Load Balancer','Gateway Load Balancer'],
 ex:'NLB はレイヤー 4（TCP/UDP/TLS）で動き、AZ ごとに固定の IP（Elastic IP も可）を持てます。ALB はレイヤー 7（HTTP/HTTPS）で、パスやホスト名で振り分けます。GWLB はファイアウォールなどの仮想アプライアンス用です。'},
{d:'perf',q:'画像がアップロードされるたびに、サムネイルを作りたい。処理は数秒で終わり、アップロードの量は時間帯で大きく変わる。',a:'S3 のイベント通知で AWS Lambda を呼び出す',w:['EC2 を 1 台常に動かし、1 分ごとにバケットを確認する','EC2 の Auto Scaling グループを最大 100 台で常時動かす','AWS Batch で 1 日 1 回まとめて処理する'],
 ex:'Lambda は呼ばれた分だけ実行され、量に合わせて自動で増えます。1 回の実行時間には上限があります（2026 年 12 月時点のドキュメントでは 30 分。以前は 15 分）。'},
{d:'perf',q:'アクセス数の予測がつかない新しいサービスで、DynamoDB のキャパシティの設計を避けたい。',a:'オンデマンドキャパシティモード',w:['プロビジョンドモードで、最大の値を固定で設定する','グローバルテーブルにする','DAX を使う'],
 ex:'オンデマンドモードはリクエストの量に応じて自動で処理し、リクエスト単位で課金されます。量が安定して予測できるなら、プロビジョンドモードと Auto Scaling の方が安くなることがあります。'},
{d:'cost',q:'1 年以上、24 時間動かし続けることが決まっている EC2 の費用を下げたい。インスタンスの種類は途中で変えるかもしれない。',a:'Compute Savings Plans',w:['スポットインスタンス','オンデマンドインスタンスのまま','EC2 Instance Savings Plans（特定のファミリーに固定）'],
 ex:'Compute Savings Plans は、一定の利用額を約束する代わりに割り引かれ、インスタンスファミリー、サイズ、リージョンが変わっても適用されます（Fargate や Lambda にも）。'},
{d:'cost',q:'途中で中断されても再実行できるバッチ処理を、できるだけ安く動かしたい。',a:'スポットインスタンス',w:['リザーブドインスタンス（3 年）','Dedicated Hosts','オンデマンドインスタンス'],
 ex:'スポットインスタンスは AWS の余っている容量を大幅な割引で使えますが、2 分前の通知で中断されることがあります。中断に耐えられる処理に向いています。'},
{d:'cost',q:'アクセスの頻度が分からない、または変わるデータを、手間なく安く S3 に保存したい。',a:'S3 Intelligent-Tiering',w:['S3 標準','S3 Glacier Deep Archive','S3 1 ゾーン-IA'],
 ex:'Intelligent-Tiering はアクセスの状況を見て、自動で安い階層へ移します。取り出し料金はかからず、オブジェクトごとの監視料金がかかります。'},
{d:'cost',q:'法律で 7 年間の保管が必要な書類。取り出すのは年に 1 回あるかどうかで、12 時間以内に取り出せればよい。最も安いのは？',a:'S3 Glacier Deep Archive',w:['S3 Glacier Instant Retrieval','S3 標準-IA','S3 標準'],
 ex:'Deep Archive は最も安いストレージクラスで、標準の取り出しは 12 時間以内です。最低保存期間は 180 日です。'},
{d:'cost',q:'ログを作成から 30 日後に低頻度アクセスへ、1 年後に削除したい。',a:'S3 ライフサイクルルールを設定する',w:['毎月手動でストレージクラスを変える','S3 のレプリケーションを設定する','バケットのバージョニングを有効にする'],
 ex:'ライフサイクルルールで、日数に応じた移行（Transition）と削除（Expiration）を自動化できます。'},
{d:'cost',q:'開発用の EC2 は平日の日中しか使わない。最も手軽に費用を下げるには？',a:'使わない夜間と週末は停止する（スケジュールで自動化する）',w:['3 年のリザーブドインスタンスを全額前払いで買う','インスタンスストアの付いたインスタンスに変える','Dedicated Instances に変える'],
 ex:'停止中の EC2 にはインスタンスの料金がかかりません（EBS の料金はかかります）。使う時間が週の 3 割程度なら、止めるだけで大きく下がります。'},
{d:'cost',q:'すぐに作り直せる加工済みの画像を、安く保存したい。読み取りはたまにある。',a:'S3 1 ゾーン-IA',w:['S3 標準','S3 Glacier Deep Archive','EBS io2'],
 ex:'1 ゾーン-IA は 1 つの AZ にだけ保存するので安いですが、AZ が失われるとデータも失われます。作り直せるデータに向いています。'},
{d:'cost',q:'S3 標準-IA について正しいものは？',a:'保存料金は標準より安いが、取り出しごとに料金がかかり、最低保存期間は 30 日',w:['取り出しに数時間かかる','1 つの AZ にだけ保存される','頻繁に読むデータに最も安い'],
 ex:'標準-IA は頻繁には読まないが、読むときはすぐ必要なデータ向けです。頻繁に読むと取り出し料金でかえって高くなります。'},
{d:'cost',q:'インターネット上の利用者に S3 の大量の画像を配信しており、S3 からのデータ転送の料金が高い。',a:'CloudFront を前に置き、キャッシュから配信する',w:['S3 Transfer Acceleration を有効にする','バケットを別のリージョンに移す','S3 標準-IA に移す'],
 ex:'キャッシュに当たればオリジンの S3 へのリクエストと転送が減ります。S3 から CloudFront への転送には料金がかからず、CloudFront からの配信の料金は S3 から直接より安い場合が多いです。'},
];

/* 試験ガイドのタスク（タスク番号 → 短い名前）。問題の t はこの番号。 */
const TASKS={
'1.1':'AWS リソースへの安全なアクセス','1.2':'セキュアなワークロードとアプリ','1.3':'データセキュリティの管理',
'2.1':'スケーラブルで疎結合な設計','2.2':'高可用性と耐障害性',
'3.1':'ストレージの性能','3.2':'コンピューティングの性能と伸縮性','3.3':'データベースの性能','3.4':'ネットワークの性能','3.5':'データの取り込みと変換',
'4.1':'ストレージのコスト','4.2':'コンピューティングのコスト','4.3':'データベースのコスト','4.4':'ネットワークのコスト'};
const DOM_OF={'1':'sec','2':'res','3':'perf','4':'cost'};
/* 上の QUIZ（四択 40 問）に付けるタスク番号。並びは QUIZ と同じ。 */
const QUIZ_TASKS=['1.3','1.2','1.2','1.2','1.1','1.2','1.2','1.3','1.3','1.3','1.1',
  '2.2','2.2','2.1','2.1','2.1','2.2','2.2','2.2','2.2','2.2',
  '3.4','3.3','3.3','3.1','3.1','3.1','3.1','3.4','3.2','3.3',
  '4.2','4.2','4.1','4.1','4.1','4.2','4.1','4.1','4.4'];
/* 問題集。bank-*.js がここへ追加する。ok が 2 つ以上なら複数選択の問題。 */
const BANK=QUIZ.map((q,i)=>({id:'q'+String(i+1).padStart(2,'0'),t:QUIZ_TASKS[i],q:q.q,ok:[q.a],ng:q.w,ex:q.ex}));

/* =====================================================================
   早見表
   ===================================================================== */
const SHEETS=[
{h:'SG と NACL',cols:['','セキュリティグループ','ネットワーク ACL'],rows:[
 ['効く単位','ネットワークインターフェイス（インスタンスなど）','サブネット'],['書けるルール','許可だけ','許可と拒否'],
 ['評価の仕方','すべてのルールを見て、1 つでも許可があれば通す','番号の小さい順に見て、最初に当てはまったもので決める'],
 ['状態','ステートフル（戻りは自動で通る）','ステートレス（戻りのエフェメラルポートも許可が要る）'],
 ['送信元の指定','CIDR、SG、プレフィックスリスト','CIDR だけ'],['既定','新しい SG：受信はすべて拒否、送信はすべて許可','既定の NACL：すべて許可。新しく作った NACL：すべて拒否']]},
{h:'VPC の出入口と接続',cols:['もの','役割','覚えどころ'],rows:[
 ['インターネットゲートウェイ','VPC とインターネットの出入口','1 VPC に 1 つ。AWS が冗長化。パブリック IP が必要'],
 ['NAT ゲートウェイ','プライベートからの外向き通信を中継','AZ 単位のものはパブリックサブネットに置き、AZ ごとに用意する。SG は付かない。時間とデータ量で課金（2025 年から、AZ に自動で広がるリージョン単位の方式もある）'],
 ['ゲートウェイエンドポイント','S3・DynamoDB へ VPC の中から','ルートテーブルで結ぶ。無料。同じリージョンのみ'],
 ['インターフェイスエンドポイント','多くの AWS サービスや自社サービスへ（PrivateLink）','サブネットに ENI を置く。SG で守る。有料。プライベート DNS には VPC の DNS 設定 2 つが必要'],
 ['VPC ピアリング','2 つの VPC を 1 対 1 でつなぐ','CIDR の重複不可。推移的に使えない。両側にルート'],
 ['Transit Gateway','多数の VPC や VPN をハブでつなぐ','ハブ＆スポーク。ルートテーブルで経路を分けられる'],
 ['Site-to-Site VPN','社内とインターネット越しに暗号化して接続','すぐ作れる。帯域はインターネットに左右される'],
 ['Direct Connect','社内と専用線で接続','安定した帯域。開通に時間がかかる。暗号化が必要なら VPN を重ねる']]},
{h:'ロードバランサー',cols:['種類','層','向いている用途'],rows:[
 ['ALB','レイヤー 7（HTTP/HTTPS）','パスやホスト名での振り分け、Lambda への転送、WAF との連携'],
 ['NLB','レイヤー 4（TCP/UDP/TLS）','大量の接続、低い遅延、AZ ごとの固定 IP、PrivateLink のサービス公開'],
 ['GWLB','レイヤー 3','ファイアウォールなどの仮想アプライアンスを通す（GENEVE）']]},
{h:'RDS と Aurora の冗長化',cols:['方式','レプリケーション','目的と特徴'],rows:[
 ['Multi-AZ（インスタンス）','同期','可用性。自動フェイルオーバー。スタンバイは読めない。エンドポイントは同じ'],
 ['Multi-AZ（DB クラスター）','同期（準同期）','可用性と読み取り。読めるスタンバイが 2 台'],
 ['リードレプリカ','非同期','読み取りの性能。独自のエンドポイント。別リージョンにも置ける。昇格は手動'],
 ['Aurora レプリカ','共有ストレージ','読み取りとフェイルオーバーの両方。リーダーエンドポイントで分散'],
 ['Aurora Global Database','ストレージで別リージョンへ','リージョン障害への備え。セカンダリを昇格']]},
{h:'S3 のストレージクラス',cols:['クラス','向いているデータ','取り出し','最低保存期間'],rows:[
 ['標準','頻繁に読む','即時','なし'],['Intelligent-Tiering','頻度が分からない・変わる','即時（アーカイブ階層を使うと時間がかかる）','なし（監視料金あり）'],
 ['標準-IA','たまに読むがすぐ必要','即時（取り出し料金）','30 日'],['1 ゾーン-IA','たまに読む・作り直せる','即時（取り出し料金）','30 日'],
 ['Glacier Instant Retrieval','四半期に 1 回程度。読むときは即時','ミリ秒','90 日'],['Glacier Flexible Retrieval','年に数回','分〜時間（迅速・標準・大量）','90 日'],
 ['Glacier Deep Archive','長期保管。ほぼ読まない','標準 12 時間以内、大量 48 時間以内','180 日']]},
{h:'ストレージ',cols:['もの','種類','特徴'],rows:[
 ['EBS','ブロック','1 つの AZ。基本は 1 台にアタッチ。gp3（汎用）、io2（高 IOPS）、st1・sc1（HDD）'],
 ['インスタンスストア','ブロック','ホストに直結で高速。停止や終了でデータが消える'],
 ['EFS','ファイル（NFS）','Linux。多数のインスタンスから同時に。複数 AZ。ライフサイクルで IA へ'],
 ['FSx for Windows','ファイル（SMB）','Windows、Active Directory 連携'],['FSx for Lustre','ファイル','HPC・機械学習。S3 と連携'],
 ['S3','オブジェクト','容量無制限。高い耐久性。静的サイトのホスティング']]},
{h:'EC2 の購入方法',cols:['方法','向いている使い方'],rows:[
 ['オンデマンド','短期、予測できない、中断できない'],['Savings Plans','一定の利用額を 1 年か 3 年約束。Compute はファミリーやリージョンを問わない'],
 ['リザーブドインスタンス','特定の種類を 1 年か 3 年。キャパシティの予約（ゾーン指定）も可'],['スポット','中断してよい処理。大幅に安い。2 分前に通知'],
 ['Dedicated Hosts','物理サーバーを専有。ソケット・コア単位のライセンス'],['Dedicated Instances','専有のハードウェアで動かす（ホストは選べない）']]},
{h:'メッセージングとイベント',cols:['サービス','特徴'],rows:[
 ['SQS 標準','少なくとも 1 回の配信。順序はベストエフォート。スループットはほぼ無制限'],['SQS FIFO','順序を保証、重複を排除。スループットに上限'],
 ['SNS','発行・購読（プッシュ）。1 つのメッセージを多数の宛先へ'],['EventBridge','イベントをルールで振り分け。SaaS や AWS サービスのイベント、スケジュール'],
 ['Kinesis Data Streams','リアルタイムのストリーム。シャード内で順序を保つ。保持期間の間は読み直せる'],['Amazon Data Firehose','ストリームを S3 などへ配送（変換も可）']]},
{h:'災害対策の戦略',cols:['戦略','やり方','RPO / RTO の目安','費用'],rows:[
 ['バックアップと復元','バックアップを別リージョンへ。障害時に一から作る','時間単位','最も安い'],
 ['パイロットライト','データは常に複製。サーバーは止めておき、障害時に起動','数十分','安い'],
 ['ウォームスタンバイ','縮小した本番を常に動かし、障害時に拡大','数分','中くらい'],
 ['マルチサイト（アクティブ/アクティブ）','両方で本番を動かす','ほぼゼロ','最も高い']]},
{h:'IAM の評価',cols:['順','内容'],rows:[
 ['1','明示的な Deny があれば拒否（どのポリシーにあっても）'],['2','SCP・アクセス許可の境界・セッションポリシーがあれば、その範囲に入っているか（上限）'],
 ['3','同じアカウント：アイデンティティベースかリソースベースのどちらかの Allow があれば許可'],['3′','別のアカウント：呼ぶ側の IAM ポリシーと、リソース側のポリシーの両方の Allow が必要'],
 ['4','どこにも Allow がなければ拒否（暗黙の拒否）']]},
{h:'Route 53 のルーティング',cols:['ポリシー','使いどころ'],rows:[
 ['シンプル','1 つのリソース'],['加重','割合で振り分け（段階的な移行、A/B テスト）'],['レイテンシー','遅延が最も小さいリージョンへ'],
 ['フェイルオーバー','ヘルスチェックでプライマリが落ちたらセカンダリへ'],['位置情報','利用者の国や大陸で振り分け（言語、ライセンス）'],
 ['地理的近接性','距離とバイアスで振り分け（Traffic Flow）'],['複数値回答','ヘルスチェックに合格した複数の値を返す'],['IP ベース','利用者の IP の範囲で振り分け']]},
{h:'セキュリティ系サービス',cols:['サービス','何をするか'],rows:[
 ['GuardDuty','ログを分析して脅威を検出'],['Inspector','EC2・コンテナ・Lambda の脆弱性を検査'],['Macie','S3 の機密データを検出'],
 ['WAF','HTTP の中身でブロック（SQL インジェクション、レート制限など）'],['Shield','DDoS 対策（Standard は無料で自動、Advanced は有料で手厚い）'],
 ['Config','設定の記録と、ルールへの準拠の評価'],['CloudTrail','API 呼び出しの記録（誰がいつ何をしたか）'],['Security Hub','各サービスの検出結果を集約して評価'],
 ['KMS','暗号鍵の管理。鍵の使用を CloudTrail で監査'],['Secrets Manager','認証情報の保管と自動ローテーション']]},
{h:'データベースの選び方',cols:['サービス','種類','向いている用途'],rows:[
 ['RDS / Aurora','リレーショナル','業務システム（OLTP）。Aurora は MySQL・PostgreSQL 互換で、レプリカ 15 台まで、Serverless v2 あり'],
 ['DynamoDB','キーバリュー・ドキュメント','規模を問わず 1 桁ミリ秒。セッション、ゲーム、IoT。オンデマンドとプロビジョンド'],
 ['ElastiCache','インメモリ','キャッシュ、セッション、ランキング（Redis OSS・Valkey のソート済みセット）'],
 ['Redshift','列指向のデータウェアハウス','大量データの集計・BI。Serverless と Spectrum（S3 を直接）'],
 ['Neptune','グラフ','関係をたどる検索（SNS、不正検知、推薦）'],['DocumentDB','ドキュメント','MongoDB 互換'],
 ['Keyspaces','ワイドカラム','Apache Cassandra 互換'],['Timestream','時系列','センサー、メトリクス']]},
{h:'データの取り込みと分析',cols:['サービス','何をするか'],rows:[
 ['Kinesis Data Streams','リアルタイムのストリーム。複数のコンシューマー、読み直し、シャード内の順序'],
 ['Amazon Data Firehose','ストリームを S3・Redshift などへ配送。バッファリング、Parquet への変換'],
 ['Amazon MSK','マネージドな Apache Kafka'],['Managed Service for Apache Flink','ストリームを SQL・Java などで継続的に処理'],
 ['AWS Glue','クローラーでカタログ化、ETL ジョブで変換（CSV → Parquet など）'],['Athena','S3 のデータに SQL。スキャン量で課金'],
 ['Lake Formation','データレイクの権限をテーブル・列・行で管理'],['EMR','Spark・Hadoop のクラスター'],
 ['AWS Quick Sight','BI のダッシュボード（旧 Amazon QuickSight）'],
 ['DataSync','オンプレミスと S3・EFS・FSx の間をオンラインで転送'],['Transfer Family','SFTP・FTPS・FTP・AS2 で S3・EFS へ'],
 ['Storage Gateway','オンプレミスから S3 などを使う（ファイル・ボリューム・テープ）']]},
{h:'コスト管理のツール',cols:['ツール','何をするか'],rows:[
 ['Cost Explorer','費用の可視化と分析、予測、RI・Savings Plans の推奨'],['Budgets','予算を超えそう（予測）・超えたときに通知やアクション'],
 ['Cost and Usage Report（Data Exports）','最も詳しい課金データを S3 へ。Athena などで分析'],['コスト配分タグ','タグごとに費用を分ける（請求の画面で有効化が必要）'],
 ['Compute Optimizer','利用状況からサイズの推奨（EC2、EBS、Lambda など）'],['Trusted Advisor','コスト・セキュリティなどのベストプラクティスの確認'],
 ['Organizations の一括請求','使用量を合算、RI と Savings Plans の割引を共有']]},
{h:'最近変わった点（2026 年 12 月に公式ドキュメントで確認）',cols:['項目','現在','古い教材の記述'],rows:[
 ['Lambda の最大の実行時間','1,800 秒（30 分）','15 分'],
 ['S3 のプレフィックスあたりの GET/HEAD','1 秒あたり 11,000 件以上（PUT などは 3,500 件以上）','5,500 件'],
 ['AWS Snowball Edge','新規の利用者には提供されず、商用リージョンのサポートは 2026 年 12 月 31 日で終了','大量のデータの移行は Snowball'],
 ['Amazon QuickSight','AWS Quick の一機能「AWS Quick Sight」','Amazon QuickSight'],
 ['NAT ゲートウェイ','AZ 単位に加え、リージョン単位の方式がある','AZ 単位だけ'],
 ['Kinesis Data Firehose','Amazon Data Firehose','Kinesis Data Firehose']]},
];
