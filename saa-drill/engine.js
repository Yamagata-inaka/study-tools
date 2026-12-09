"use strict";
/* =====================================================================
   AWS SAA ドリルの模擬環境（ブラウザの中だけで動く）
   - World：アカウント 1 つ分のリソースを、JSON にできる素のオブジェクトで持つ
   - ops：リソースを作る・変える処理。CLI も課題の初期状態づくりもここを通る
   - trace：通信が届くかを SG → NACL → ルート → … の順に 1 段ずつ評価する
   - evalPolicy：IAM の評価（明示的な拒否 → 許可 → 暗黙の拒否）
   - runCli：aws コマンドの解釈
   実物の AWS の完全な再現ではない。出力や エラー文は実物に近づけた近似。
   ===================================================================== */
const SAA=(()=>{

/* ---------- IP アドレスと CIDR ---------- */
const ip2n=s=>{ const p=String(s).split('.'); if(p.length!==4) return null; let n=0;
  for(const x of p){ if(!/^\d{1,3}$/.test(x)||+x>255) return null; n=n*256+(+x); } return n; };
const n2ip=n=>[n>>>24,(n>>>16)&255,(n>>>8)&255,n&255].join('.');
function cidr(s){
  const m=/^(\d+\.\d+\.\d+\.\d+)\/(\d{1,2})$/.exec(String(s??'').trim()); if(!m) return null;
  const ip=ip2n(m[1]), p=+m[2]; if(ip==null||p>32) return null;
  const mask=p===0?0:(0xFFFFFFFF<<(32-p))>>>0;
  return {base:(ip&mask)>>>0,p,mask,aligned:((ip&mask)>>>0)===ip,size:2**(32-p)};
}
const inCidr=(ip,c)=>((ip&c.mask)>>>0)===c.base;
const ipIn=(ipStr,cidrStr)=>{ const c=cidr(cidrStr), n=ip2n(ipStr); return !!c&&n!=null&&inCidr(n,c); };
const overlap=(a,b)=>{ const p=Math.min(a.p,b.p), m=p===0?0:(0xFFFFFFFF<<(32-p))>>>0; return ((a.base&m)>>>0)===((b.base&m)>>>0); };
const within=(inner,outer)=>inner.p>=outer.p&&inCidr(inner.base,outer);

/* ---------- 世界 ---------- */
const REGION='ap-northeast-1', ACCOUNT='123456789012';
const AZS=['ap-northeast-1a','ap-northeast-1c','ap-northeast-1d'];
const azShort=az=>az.slice(-1);
/* 例として使う外部の IP（文書用に予約された範囲） */
const NET_HOST='198.51.100.20';           // インターネット上のサーバー（パッチ配布など）
const NET_CLIENT='198.51.100.77';         // インターネット上の利用者
/* AWS サービスの公開エンドポイントの例（実際の IP ではない） */
const SVC_IP={s3:'52.219.0.10',dynamodb:'52.94.0.10',sqs:'52.95.0.21',sns:'52.95.0.22',ssm:'52.95.0.23',ssmmessages:'52.95.0.24',ec2messages:'52.95.0.25',
  secretsmanager:'52.95.0.26',kms:'52.95.0.27',logs:'52.95.0.28',sts:'52.95.0.29','ecr.api':'52.95.0.30','ecr.dkr':'52.95.0.31'};
const GATEWAY_SVC=['s3','dynamodb'];
const SVC_NAMES=Object.keys(SVC_IP);

function newWorld(){
  return {seq:0,pub:10,vpcs:[],subnets:[],igws:[],eips:[],nats:[],rts:[],sgs:[],nacls:[],instances:[],endpoints:[],pcxs:[],
    lts:[],tgs:[],lbs:[],listeners:[],asgs:[],dbsgs:[],dbs:[],buckets:[],roles:[],profiles:[],down:[]};
}
const clone=w=>JSON.parse(JSON.stringify(w));
/* ID は実物（16 進 17 桁）より短い 8 桁にしている。打ちやすさのため */
function hex(w,len=8){ w.seq++; let h=Math.imul(w.seq+977,2654435761)>>>0; h^=h>>>15; h=Math.imul(h,2246822519)>>>0; h^=h>>>13;
  return ('0'+(h>>>0).toString(16).padStart(8,'0')).slice(0,len); }
const nid=(w,prefix)=>`${prefix}-${hex(w)}`;
const newPub=w=>`203.0.113.${w.pub++}`;

class AwsErr extends Error{ constructor(code,msg){ super(msg); this.code=code; } }
const E=(code,msg)=>{ throw new AwsErr(code,msg); };
const CliErr=msg=>{ const e=new Error(msg); e.cli=true; throw e; };

/* ---------- 検索 ---------- */
const find=(arr,id)=>arr.find(x=>x.id===id);
const nameOf=x=>x?.name||'';
const getVpc=(w,id)=>find(w.vpcs,id)||E('InvalidVpcID.NotFound',`The vpc ID '${id}' does not exist`);
const getSubnet=(w,id)=>find(w.subnets,id)||E('InvalidSubnetID.NotFound',`The subnet ID '${id}' does not exist`);
const getRt=(w,id)=>find(w.rts,id)||E('InvalidRouteTableID.NotFound',`The routeTable ID '${id}' does not exist`);
const getSg=(w,id)=>find(w.sgs,id)||E('InvalidGroup.NotFound',`The security group '${id}' does not exist`);
const getIgw=(w,id)=>find(w.igws,id)||E('InvalidInternetGatewayID.NotFound',`The internetGateway ID '${id}' does not exist`);
const getNat=(w,id)=>find(w.nats,id)||E('NatGatewayNotFound',`The Nat Gateway ${id} was not found`);
const getInst=(w,id)=>find(w.instances,id)||E('InvalidInstanceID.NotFound',`The instance ID '${id}' does not exist`);
const getNacl=(w,id)=>find(w.nacls,id)||E('InvalidNetworkAclID.NotFound',`The networkAcl ID '${id}' does not exist`);
const getPcx=(w,id)=>find(w.pcxs,id)||E('InvalidVpcPeeringConnectionID.NotFound',`The vpcPeeringConnection ID '${id}' does not exist`);
const getEip=(w,id)=>find(w.eips,id)||E('InvalidAllocationID.NotFound',`The allocation ID '${id}' does not exist`);
const subnetsOf=(w,vpc)=>w.subnets.filter(s=>s.vpc===vpc);
const rtOfSubnet=(w,sid)=>{ const s=find(w.subnets,sid); return w.rts.find(r=>r.assocs.some(a=>a.subnet===sid))||w.rts.find(r=>r.vpc===s?.vpc&&r.main); };
const naclOfSubnet=(w,sid)=>w.nacls.find(n=>n.assocs.some(a=>a.subnet===sid));
const igwOfVpc=(w,vpc)=>w.igws.find(g=>g.vpc===vpc);
const byName=(arr,name)=>arr.find(x=>x.name===name);
const isDown=(w,az)=>w.down.includes(az);

function allocIp(w,sub){
  const c=cidr(sub.cidr); if(sub.next>=c.size-1) E('InsufficientFreeAddressesInSubnet',`There are not enough free addresses in subnet '${sub.id}' to satisfy the requested number of instances.`);
  return n2ip(c.base+sub.next++);
}
const freeIps=sub=>cidr(sub.cidr).size-1-sub.next;   // 先頭 4 つと末尾 1 つは予約

/* ---------- 作成・変更 ---------- */
const ops={
createVpc(w,{cidrBlock,name}){
  const c=cidr(cidrBlock); if(!c||!c.aligned||c.p<16||c.p>28) E('InvalidVpc.Range',`The CIDR '${cidrBlock}' is invalid.`);
  const v={id:nid(w,'vpc'),name,cidr:cidrBlock,dnsSupport:true,dnsHostnames:false};
  w.vpcs.push(v);
  w.rts.push({id:nid(w,'rtb'),vpc:v.id,main:true,name:'',routes:[{dest:cidrBlock,type:'local',target:'local'}],assocs:[]});
  w.nacls.push({id:nid(w,'acl'),vpc:v.id,isDefault:true,name:'',assocs:[],entries:[
    {no:100,egress:false,proto:'-1',from:0,to:65535,cidr:'0.0.0.0/0',action:'allow'},
    {no:100,egress:true,proto:'-1',from:0,to:65535,cidr:'0.0.0.0/0',action:'allow'}]});
  const sg={id:nid(w,'sg'),name:'default',desc:'default VPC security group',vpc:v.id,ingress:[],egress:[{proto:'-1',from:0,to:65535,cidr:'0.0.0.0/0',sg:null}]};
  sg.ingress.push({proto:'-1',from:0,to:65535,cidr:null,sg:sg.id});
  w.sgs.push(sg);
  return v;
},
createSubnet(w,{vpcId,cidrBlock,az,name}){
  const v=getVpc(w,vpcId);
  if(az&&!AZS.includes(az)) E('InvalidParameterValue',`Value (${az}) for parameter availabilityZone is invalid. Subnets can currently only be created in the following availability zones: ${AZS.join(', ')}.`);
  const c=cidr(cidrBlock);
  if(!c||!c.aligned||!within(c,cidr(v.cidr))||c.p>28) E('InvalidSubnet.Range',`The CIDR '${cidrBlock}' is invalid.`);
  if(subnetsOf(w,v.id).some(s=>overlap(cidr(s.cidr),c))) E('InvalidSubnet.Conflict',`The CIDR '${cidrBlock}' conflicts with another subnet`);
  const s={id:nid(w,'subnet'),name,vpc:v.id,cidr:cidrBlock,az:az||AZS[0],mapPublic:false,next:4};
  w.subnets.push(s);
  const acl=w.nacls.find(n=>n.vpc===v.id&&n.isDefault); acl.assocs.push({id:nid(w,'aclassoc'),subnet:s.id});
  return s;
},
modifyVpcAttr(w,{vpcId,attr,value}){ const v=getVpc(w,vpcId); v[attr]=value; },
modifySubnetAttr(w,{subnetId,mapPublic}){ getSubnet(w,subnetId).mapPublic=mapPublic; },
createIgw(w,{name}){ const g={id:nid(w,'igw'),name,vpc:null}; w.igws.push(g); return g; },
attachIgw(w,{igwId,vpcId}){
  const g=getIgw(w,igwId), v=getVpc(w,vpcId);
  if(g.vpc) E('Resource.AlreadyAssociated',`resource ${g.id} is already attached to network ${g.vpc}`);
  if(igwOfVpc(w,v.id)) E('Resource.AlreadyAssociated',`resource ${v.id} is already attached to network ${igwOfVpc(w,v.id).id}`);
  g.vpc=v.id;
},
detachIgw(w,{igwId,vpcId}){ const g=getIgw(w,igwId); if(g.vpc!==vpcId) E('Gateway.NotAttached',`resource ${igwId} is not attached to network ${vpcId}`); g.vpc=null; },
allocateEip(w,{name}){ const e={id:nid(w,'eipalloc'),name,ip:newPub(w),assoc:null}; w.eips.push(e); return e; },
createNat(w,{subnetId,allocationId,connectivity='public',name}){
  const s=getSubnet(w,subnetId);
  let eip=null;
  if(connectivity==='public'){
    if(!allocationId) E('MissingParameter','The request must contain the parameter AllocationId');
    eip=getEip(w,allocationId); if(eip.assoc) E('Resource.AlreadyAssociated',`Elastic IP address [${allocationId}] is already associated`);
  }
  const n={id:nid(w,'nat'),name,subnet:s.id,vpc:s.vpc,eip:eip?.id||null,connectivity,ip:allocIp(w,s),state:'available'};
  if(eip) eip.assoc=n.id;
  w.nats.push(n); return n;
},
deleteNat(w,{natId}){ const n=getNat(w,natId); n.state='deleted'; const e=find(w.eips,n.eip); if(e) e.assoc=null; },
createRt(w,{vpcId,name}){ const v=getVpc(w,vpcId); const r={id:nid(w,'rtb'),vpc:v.id,main:false,name,routes:[{dest:v.cidr,type:'local',target:'local'}],assocs:[]}; w.rts.push(r); return r; },
associateRt(w,{rtId,subnetId}){
  const r=getRt(w,rtId), s=getSubnet(w,subnetId);
  if(r.vpc!==s.vpc) E('InvalidParameterValue',`route table ${r.id} and subnet ${s.id} belong to different networks`);
  const cur=w.rts.find(x=>x.assocs.some(a=>a.subnet===s.id));
  if(cur) E('Resource.AlreadyAssociated',`the specified association for route table ${r.id} conflicts with an existing association`);
  const a={id:nid(w,'rtbassoc'),subnet:s.id}; r.assocs.push(a); return a;
},
replaceRtAssoc(w,{assocId,rtId}){
  const r=getRt(w,rtId);
  const from=w.rts.find(x=>x.assocs.some(a=>a.id===assocId))||E('InvalidAssociationID.NotFound',`The association ID '${assocId}' does not exist`);
  const a=from.assocs.find(a=>a.id===assocId); from.assocs=from.assocs.filter(x=>x!==a);
  const na={id:nid(w,'rtbassoc'),subnet:a.subnet}; r.assocs.push(na); return na;
},
targetOf(w,rt,{gatewayId,natGatewayId,pcxId}){
  const given=[gatewayId,natGatewayId,pcxId].filter(Boolean);
  if(given.length!==1) E('InvalidParameterCombination','The parameter combination is not valid. Specify exactly one target: gateway, NAT gateway, or VPC peering connection.');
  if(gatewayId){
    if(gatewayId.startsWith('vpce-')) E('InvalidParameterValue','Route table routes to gateway endpoints are managed by the endpoint. Use modify-vpc-endpoint.');
    const g=getIgw(w,gatewayId); if(g.vpc!==rt.vpc) E('InvalidParameterValue',`route table ${rt.id} and network gateway ${g.id} belong to different networks`);
    return {type:'igw',target:g.id};
  }
  if(natGatewayId){ const n=getNat(w,natGatewayId); if(n.vpc!==rt.vpc) E('InvalidParameterValue',`route table ${rt.id} and NAT gateway ${n.id} belong to different networks`); return {type:'nat',target:n.id}; }
  const p=getPcx(w,pcxId); if(p.req!==rt.vpc&&p.acc!==rt.vpc) E('InvalidParameterValue',`route table ${rt.id} and VPC peering connection ${p.id} belong to different networks`);
  return {type:'pcx',target:p.id};
},
createRoute(w,a){
  const r=getRt(w,a.rtId); const c=cidr(a.dest); if(!c) E('InvalidParameterValue',`Value (${a.dest}) for parameter destinationCidrBlock is invalid. This is not a valid CIDR block.`);
  const dest=`${n2ip(c.base)}/${c.p}`;
  if(r.routes.some(x=>x.dest===dest)) E('RouteAlreadyExists',`The route identified by ${dest} already exists.`);
  r.routes.push({dest,...ops.targetOf(w,r,a)});
},
replaceRoute(w,a){
  const r=getRt(w,a.rtId); const c=cidr(a.dest); const dest=c?`${n2ip(c.base)}/${c.p}`:a.dest;
  const x=r.routes.find(x=>x.dest===dest); if(!x||x.type==='vpce') E('InvalidRoute.NotFound',`no route with destination-cidr-block ${a.dest} in route table ${r.id}`);
  if(x.type==='local') E('InvalidParameterValue',`cannot replace local route ${dest} in route table ${r.id}`);
  Object.assign(x,ops.targetOf(w,r,a));
},
deleteRoute(w,{rtId,dest}){
  const r=getRt(w,rtId); const c=cidr(dest); const d=c?`${n2ip(c.base)}/${c.p}`:dest;
  const x=r.routes.find(x=>x.dest===d); if(!x||x.type==='vpce') E('InvalidRoute.NotFound',`no route with destination-cidr-block ${dest} in route table ${r.id}`);
  if(x.type==='local') E('InvalidParameterValue',`cannot remove local route ${d} in route table ${r.id}`);
  r.routes=r.routes.filter(y=>y!==x);
},
createSg(w,{groupName,desc,vpcId,name}){
  if(!vpcId) E('VPCIdNotSpecified','No default VPC for this user');
  const v=getVpc(w,vpcId);
  if(w.sgs.some(s=>s.vpc===v.id&&s.name===groupName)) E('InvalidGroup.Duplicate',`The security group '${groupName}' already exists for VPC '${v.id}'`);
  const s={id:nid(w,'sg'),name:groupName,tagName:name,desc,vpc:v.id,ingress:[],egress:[{proto:'-1',from:0,to:65535,cidr:'0.0.0.0/0',sg:null}]};
  w.sgs.push(s); return s;
},
sgRule(w,sg,{proto,from,to,cidrIp,srcSg}){
  if(cidrIp!=null&&!cidr(cidrIp)) E('InvalidParameterValue',`CIDR block ${cidrIp} is malformed`);
  if(srcSg){ const o=getSg(w,srcSg); if(o.vpc!==sg.vpc&&!peered(w,o.vpc,sg.vpc)) E('InvalidGroup.NotFound',`You have specified two resources that belong to different networks.`); }
  if(!cidrIp&&!srcSg) E('MissingParameter','Either cidr or source group must be specified');
  return {proto,from:proto==='-1'?0:from,to:proto==='-1'?65535:to,cidr:cidrIp?normCidr(cidrIp):null,sg:srcSg||null};
},
authorize(w,{groupId,egress,rule}){
  const s=getSg(w,groupId), r=ops.sgRule(w,s,rule), list=egress?s.egress:s.ingress;
  if(list.some(x=>sameRule(x,r))) E('InvalidPermission.Duplicate',`the specified rule "peer: ${r.cidr||r.sg}, ${r.proto==='-1'?'ALL':r.proto.toUpperCase()}, from port: ${r.from}, to port: ${r.to}, ALLOW" already exists`);
  list.push(r); return r;
},
revoke(w,{groupId,egress,rule}){
  const s=getSg(w,groupId), r=ops.sgRule(w,s,rule), key=egress?'egress':'ingress';
  const i=s[key].findIndex(x=>sameRule(x,r));
  if(i<0) E('InvalidPermission.NotFound',`The specified rule does not exist in this security group.`);
  s[key].splice(i,1);
},
createNacl(w,{vpcId,name}){ const v=getVpc(w,vpcId); const n={id:nid(w,'acl'),vpc:v.id,isDefault:false,name,assocs:[],entries:[]}; w.nacls.push(n); return n; },
naclEntry(w,{naclId,no,egress,proto,from,to,cidrBlock,action,replace}){
  const n=getNacl(w,naclId);
  if(!(no>=1&&no<=32766)) E('InvalidParameterValue',`Value (${no}) for parameter ruleNumber is invalid. Rule number must be between 1 and 32766.`);
  if(!cidr(cidrBlock)) E('InvalidParameterValue',`Value (${cidrBlock}) for parameter cidrBlock is invalid. This is not a valid CIDR block.`);
  if(!['allow','deny'].includes(action)) E('InvalidParameterValue',`Value (${action}) for parameter ruleAction is invalid.`);
  const i=n.entries.findIndex(e=>e.no===no&&e.egress===egress);
  if(replace&&i<0) E('InvalidNetworkAclEntry.NotFound',`The network acl entry identified by ${no} does not exist.`);
  if(!replace&&i>=0) E('NetworkAclEntryAlreadyExists',`The network acl entry identified by ${no} already exists.`);
  const e={no,egress,proto,from:proto==='-1'?0:from,to:proto==='-1'?65535:to,cidr:normCidr(cidrBlock),action};
  if(i>=0) n.entries[i]=e; else n.entries.push(e);
},
deleteNaclEntry(w,{naclId,no,egress}){
  const n=getNacl(w,naclId); const i=n.entries.findIndex(e=>e.no===no&&e.egress===egress);
  if(i<0) E('InvalidNetworkAclEntry.NotFound',`The network acl entry identified by ${no} does not exist.`);
  n.entries.splice(i,1);
},
replaceNaclAssoc(w,{assocId,naclId}){
  const to=getNacl(w,naclId);
  const from=w.nacls.find(n=>n.assocs.some(a=>a.id===assocId))||E('InvalidAssociationID.NotFound',`The association ID '${assocId}' does not exist`);
  const a=from.assocs.find(a=>a.id===assocId);
  if(to.vpc!==from.vpc) E('InvalidParameterValue','network ACL and subnet belong to different networks');
  from.assocs=from.assocs.filter(x=>x!==a);
  const na={id:nid(w,'aclassoc'),subnet:a.subnet}; to.assocs.push(na); return na;
},
runInstance(w,{subnetId,sgIds=[],ami='ami-0a1b2c3d',type='t3.micro',publicIp,profile=null,name='',asg=null}){
  if(!subnetId) E('VPCIdNotSpecified','No default VPC for this user. GroupName is only supported for EC2-Classic and default VPC.');
  const s=getSubnet(w,subnetId);
  const sgs=sgIds.length?sgIds:[w.sgs.find(g=>g.vpc===s.vpc&&g.name==='default').id];
  for(const id of sgs){ const g=getSg(w,id); if(g.vpc!==s.vpc) E('InvalidParameter',`Security group ${g.id} and subnet ${s.id} belong to different networks.`); }
  if(profile&&!byName(w.profiles,profile)) E('InvalidParameterValue',`Value (${profile}) for parameter iamInstanceProfile.name is invalid. Invalid IAM Instance Profile name`);
  const pub=publicIp??s.mapPublic;
  const i={id:nid(w,'i'),name,subnet:s.id,vpc:s.vpc,az:s.az,sgs,ip:allocIp(w,s),pub:pub?newPub(w):null,type,ami,profile,asg,state:'running'};
  w.instances.push(i); return i;
},
terminate(w,{ids}){ return ids.map(id=>{ const i=getInst(w,id); const prev=i.state; i.state='terminated'; i.pub=null; return {id,prev}; }); },
setInstanceSgs(w,{instanceId,groups}){ const i=getInst(w,instanceId); for(const g of groups){ if(getSg(w,g).vpc!==i.vpc) E('InvalidGroup.NotFound',`The security group '${g}' does not exist in VPC '${i.vpc}'`); } i.sgs=[...groups]; },
associateProfile(w,{instanceId,profile}){
  const i=getInst(w,instanceId); const p=byName(w.profiles,profile)||E('InvalidParameterValue',`Value (${profile}) for parameter iamInstanceProfile.name is invalid. Invalid IAM Instance Profile name`);
  if(i.profile) E('IncorrectState',`There is an existing association for instance ${i.id}`);
  i.profile=p.name; return {id:nid(w,'iip-assoc'),inst:i.id,profile:p.name};
},
createEndpoint(w,{vpcId,service,type='Gateway',rtIds=[],subnetIds=[],sgIds=[],privateDns,name}){
  const v=getVpc(w,vpcId);
  const m=new RegExp(`^com\\.amazonaws\\.${REGION}\\.(.+)$`).exec(service||'');
  if(!m||!SVC_IP[m[1]]) E('InvalidServiceName',`The Vpc Endpoint Service '${service}' does not exist`);
  const svc=m[1];
  if(type==='Gateway'&&!GATEWAY_SVC.includes(svc)) E('InvalidParameter',`The Vpc Endpoint Service '${service}' does not support the endpoint type 'Gateway'`);
  const ep={id:nid(w,'vpce'),name,vpc:v.id,svc,service,type,rts:[],enis:[],sgs:[],privateDns:false,pl:null};
  if(type==='Gateway'){
    ep.pl=w.endpoints.find(e=>e.svc===svc&&e.pl)?.pl||nid(w,'pl');
    for(const id of rtIds){ const r=getRt(w,id); if(r.vpc!==v.id) E('InvalidParameter',`route table ${r.id} and vpc endpoint belong to different networks`);
      if(r.routes.some(x=>x.type==='vpce'&&x.svc===svc)) E('RouteAlreadyExists',`route table ${r.id} already has a route with destination-prefix-list-id ${ep.pl}`); }
    for(const id of rtIds){ getRt(w,id).routes.push({dest:ep.pl,type:'vpce',target:ep.id,svc}); ep.rts.push(id); }
  }else{
    const pd=privateDns??true;
    if(pd&&!(v.dnsSupport&&v.dnsHostnames)) E('InvalidParameter',`Enabling private DNS requires both enableDnsSupport and enableDnsHostnames VPC attributes set to true for ${v.id}`);
    if(!subnetIds.length) E('InvalidParameter','At least one subnet must be specified for an Interface endpoint.');
    const azs=new Set();
    for(const id of subnetIds){ const s=getSubnet(w,id); if(s.vpc!==v.id) E('InvalidParameter',`subnet ${s.id} and vpc endpoint belong to different networks`);
      if(azs.has(s.az)) E('DuplicateSubnetsInSameZone',`Found another VPC endpoint subnet in the availability zone of ${s.id}. VPC endpoint subnets should be in different availability zones supported by the VPC endpoint service.`); azs.add(s.az); }
    const sgs=sgIds.length?sgIds:[w.sgs.find(g=>g.vpc===v.id&&g.name==='default').id];
    for(const id of sgs) getSg(w,id);
    for(const id of subnetIds){ const s=getSubnet(w,id); ep.enis.push({subnet:s.id,ip:allocIp(w,s)}); }
    ep.sgs=sgs; ep.privateDns=pd;
  }
  w.endpoints.push(ep); return ep;
},
createPcx(w,{vpcId,peerVpcId,name}){
  const a=getVpc(w,vpcId), b=getVpc(w,peerVpcId);
  const p={id:nid(w,'pcx'),name,req:a.id,acc:b.id,status:'pending-acceptance',msg:'Pending Acceptance by '+ACCOUNT};
  if(overlap(cidr(a.cidr),cidr(b.cidr))){ p.status='failed'; p.msg='overlapping CIDR'; }
  w.pcxs.push(p); return p;
},
acceptPcx(w,{pcxId}){
  const p=getPcx(w,pcxId);
  if(p.status!=='pending-acceptance') E('InvalidStateTransition',`Invalid state transition for ${p.id}, attempted to transition from ${p.status} to active`);
  p.status='active'; p.msg='Active'; return p;
},
createLt(w,{name,data}){
  if(w.lts.some(l=>l.name===name)) E('InvalidLaunchTemplateName.AlreadyExistsException',`Launch template name already in use.`);
  const l={id:nid(w,'lt'),name,ami:data.ImageId||'ami-0a1b2c3d',type:data.InstanceType||'t3.micro',sgs:data.SecurityGroupIds||[],profile:data.IamInstanceProfile?.Name||null};
  for(const id of l.sgs) getSg(w,id);
  w.lts.push(l); return l;
},
createTg(w,{name,proto='HTTP',port,vpcId}){
  const v=getVpc(w,vpcId);
  if(w.tgs.some(t=>t.name===name)) E('DuplicateTargetGroupName','A target group with the same name exists, but with different settings');
  const t={arn:`arn:aws:elasticloadbalancing:${REGION}:${ACCOUNT}:targetgroup/${name}/${hex(w)}`,name,proto,port,vpc:v.id,targets:[]};
  w.tgs.push(t); return t;
},
getTg(w,arn){ return w.tgs.find(t=>t.arn===arn||t.name===arn)||E('TargetGroupNotFound',`Target groups '${arn}' not found`); },
registerTargets(w,{tgArn,ids}){
  const t=ops.getTg(w,tgArn);
  for(const id of ids){ const i=getInst(w,id); if(i.vpc!==t.vpc) E('InvalidTarget',`The following targets are not in the target group VPC '${t.vpc}': '${i.id}'`); }
  for(const id of ids) if(!t.targets.includes(id)) t.targets.push(id);
},
createLb(w,{name,subnetIds,sgIds=[],scheme='internet-facing',type='application'}){
  if(w.lbs.some(l=>l.name===name)) E('DuplicateLoadBalancerName','A load balancer with the same name already exists');
  if(type!=='application') E('ValidationError','このドリルで作れるのは Application Load Balancer（--type application）だけです');
  const subs=subnetIds.map(id=>getSubnet(w,id));
  if(new Set(subs.map(s=>s.az)).size<2) E('ValidationError','At least two subnets in two different Availability Zones must be specified');
  if(new Set(subs.map(s=>s.az)).size!==subs.length) E('InvalidConfigurationRequest','A load balancer cannot be attached to multiple subnets in the same Availability Zone');
  if(new Set(subs.map(s=>s.vpc)).size!==1) E('InvalidConfigurationRequest','The subnets must belong to the same VPC');
  const vpc=subs[0].vpc;
  const sgs=sgIds.length?sgIds:[w.sgs.find(g=>g.vpc===vpc&&g.name==='default').id];
  for(const id of sgs) if(getSg(w,id).vpc!==vpc) E('InvalidConfigurationRequest',`Security group '${id}' does not belong to VPC '${vpc}'`);
  const h=hex(w);
  const l={arn:`arn:aws:elasticloadbalancing:${REGION}:${ACCOUNT}:loadbalancer/app/${name}/${h}`,name,scheme,vpc,sgs,
    dns:`${scheme==='internal'?'internal-':''}${name}-${parseInt(h,16)%1000000000}.${REGION}.elb.amazonaws.com`,
    nodes:subs.map(s=>({subnet:s.id,ip:allocIp(w,s),pub:scheme==='internet-facing'?newPub(w):null}))};
  w.lbs.push(l); return l;
},
getLb(w,arn){ return w.lbs.find(l=>l.arn===arn||l.name===arn)||E('LoadBalancerNotFound',`Load balancers '[${arn}]' not found`); },
setLbSubnets(w,{lbArn,subnetIds}){
  const l=ops.getLb(w,lbArn); const subs=subnetIds.map(id=>getSubnet(w,id));
  if(new Set(subs.map(s=>s.az)).size<2) E('ValidationError','At least two subnets in two different Availability Zones must be specified');
  l.nodes=subs.map(s=>l.nodes.find(n=>n.subnet===s.id)||{subnet:s.id,ip:allocIp(w,s),pub:l.scheme==='internet-facing'?newPub(w):null});
},
createListener(w,{lbArn,proto='HTTP',port,tgArn}){
  const l=ops.getLb(w,lbArn), t=ops.getTg(w,tgArn);
  if(t.vpc!==l.vpc) E('ValidationError','The target group and the load balancer must be in the same VPC');
  if(w.listeners.some(x=>x.lb===l.arn&&x.port===port)) E('DuplicateListener','A listener already exists on this port for this load balancer');
  const x={arn:`arn:aws:elasticloadbalancing:${REGION}:${ACCOUNT}:listener/app/${l.name}/${l.arn.split('/').pop()}/${hex(w)}`,lb:l.arn,proto,port,tg:t.arn};
  w.listeners.push(x); return x;
},
createAsg(w,{name,lt,min,max,desired,subnetIds,tgArns=[]}){
  if(w.asgs.some(a=>a.name===name)) E('AlreadyExists',`AutoScalingGroup by this name already exists - A group with the name ${name} already exists`);
  const l=w.lts.find(x=>x.name===lt||x.id===lt)||E('ValidationError',`The specified launch template, with template name ${lt}, does not exist.`);
  if(desired==null) desired=min;
  if(!(min<=desired&&desired<=max)) E('ValidationError',`Desired capacity:${desired} must be between the specified min size:${min} and max size:${max}`);
  const subs=subnetIds.map(id=>getSubnet(w,id));
  if(new Set(subs.map(s=>s.vpc)).size!==1) E('ValidationError','The subnet IDs must be in the same VPC.');
  for(const a of tgArns) ops.getTg(w,a);
  const g={name,lt:l.name,min,max,desired,subnets:subs.map(s=>s.id),tgs:tgArns.map(a=>ops.getTg(w,a).arn)};
  w.asgs.push(g); reconcileAsg(w,g); return g;
},
updateAsg(w,{name,min,max,desired,subnetIds}){
  const g=w.asgs.find(a=>a.name===name)||E('ValidationError',`AutoScalingGroup name not found - AutoScalingGroup ${name} not found`);
  const n={min:min??g.min,max:max??g.max,desired:desired??g.desired};
  if(n.desired<n.min) n.desired=n.min; if(n.desired>n.max) n.desired=n.max;
  if(desired!=null&&!(n.min<=desired&&desired<=n.max)) E('ValidationError',`Desired capacity:${desired} must be between the specified min size:${n.min} and max size:${n.max}`);
  Object.assign(g,n); if(subnetIds) g.subnets=subnetIds.map(id=>getSubnet(w,id).id);
  reconcileAsg(w,g);
},
attachAsgTg(w,{name,tgArns}){ const g=w.asgs.find(a=>a.name===name)||E('ValidationError',`AutoScalingGroup name not found - AutoScalingGroup ${name} not found`);
  for(const a of tgArns){ const t=ops.getTg(w,a); if(!g.tgs.includes(t.arn)) g.tgs.push(t.arn); } },
createDbsg(w,{name,desc,subnetIds}){
  if(w.dbsgs.some(d=>d.name===name)) E('DBSubnetGroupAlreadyExists',`The DB subnet group '${name}' already exists.`);
  const subs=subnetIds.map(id=>getSubnet(w,id));
  const azs=[...new Set(subs.map(s=>s.az))];
  if(azs.length<2) E('DBSubnetGroupDoesNotCoverEnoughAZs',`The DB subnet group doesn't meet Availability Zone (AZ) coverage requirement. Current AZ coverage: ${azs.join(', ')}. Add subnets to cover at least 2 AZs.`);
  const d={name,desc,subnets:subs.map(s=>s.id),vpc:subs[0].vpc}; w.dbsgs.push(d); return d;
},
getDb(w,id){ return w.dbs.find(d=>d.id===id)||E('DBInstanceNotFound',`DBInstance ${id} not found.`); },
createDb(w,{id,engine,cls,storage=20,user,password,dbsg,vsgs=[],multiAz=false,az}){
  if(w.dbs.some(d=>d.id===id)) E('DBInstanceAlreadyExists','DB instance already exists');
  if(!['mysql','postgres','mariadb'].includes(engine)) E('InvalidParameterValue',`Invalid DB engine: ${engine}`);
  if(password!=null&&password.length<8) E('InvalidParameterValue','The parameter MasterUserPassword is not a valid password because it is shorter than 8 characters.');
  const g=w.dbsgs.find(d=>d.name===dbsg)||E('DBSubnetGroupNotFoundFault',`DB subnet group '${dbsg||'default'}' does not exist.`);
  const subs=g.subnets.map(sid=>find(w.subnets,sid));
  const prim=(az&&subs.find(s=>s.az===az))||subs[0];
  const sgs=vsgs.length?vsgs:[w.sgs.find(x=>x.vpc===g.vpc&&x.name==='default').id];
  for(const s of sgs) if(getSg(w,s).vpc!==g.vpc) E('InvalidParameterCombination',`The DB instance and EC2 security group are in different VPCs.`);
  const d={id,engine,cls,storage,user,dbsg:g.name,vpc:g.vpc,sgs,multiAz:false,pending:null,port:engine==='postgres'?5432:3306,
    subnet:prim.id,ip:allocIp(w,prim),standby:null,replicaOf:null,backup:1,
    endpoint:`${id}.c${hex(w,10)}.${REGION}.rds.amazonaws.com`};
  w.dbs.push(d); if(multiAz) setMultiAz(w,d,true); return d;
},
modifyDb(w,{id,multiAz,applyNow,vsgs,backup}){
  const d=ops.getDb(w,id);
  if(vsgs) { for(const s of vsgs) getSg(w,s); d.sgs=[...vsgs]; }
  if(backup!=null) d.backup=backup;
  if(multiAz!=null){
    if(d.replicaOf&&multiAz) { /* リードレプリカも Multi-AZ にできるが、このドリルでは扱わない */ E('InvalidParameterCombination','このドリルではリードレプリカの Multi-AZ は扱いません'); }
    if(applyNow) setMultiAz(w,d,multiAz); else d.pending={MultiAZ:multiAz};
  }
  return d;
},
failover(w,{id}){
  const d=ops.getDb(w,id);
  if(!d.multiAz) E('InvalidParameterCombination','Cannot do a forced failover on a DB instance that is not Multi-AZ.');
  // スタンバイが新しいプライマリになる。エンドポイント名は同じで、指す IP が変わる
  const s=d.standby; d.standby={subnet:d.subnet,ip:d.ip}; d.subnet=s.subnet; d.ip=s.ip;
  return d;
},
createReplica(w,{id,source,az}){
  const s=ops.getDb(w,source);
  if(w.dbs.some(d=>d.id===id)) E('DBInstanceAlreadyExists','DB instance already exists');
  if(!s.backup) E('InvalidDBInstanceState','Automated backups are not enabled for this database instance. To enable automated backups, use ModifyDBInstance to set the backup retention period to a non-zero value.');
  const g=w.dbsgs.find(x=>x.name===s.dbsg); const subs=g.subnets.map(sid=>find(w.subnets,sid));
  const sub=(az&&subs.find(x=>x.az===az))||subs.find(x=>x.id===s.subnet);
  if(az&&!subs.some(x=>x.az===az)) E('InvalidParameterValue',`The DB subnet group does not have a subnet in ${az}.`);
  const d={id,engine:s.engine,cls:s.cls,storage:s.storage,user:s.user,dbsg:s.dbsg,vpc:s.vpc,sgs:[...s.sgs],multiAz:false,pending:null,port:s.port,
    subnet:sub.id,ip:allocIp(w,sub),standby:null,replicaOf:s.id,backup:0,endpoint:`${id}.c${hex(w,10)}.${REGION}.rds.amazonaws.com`};
  w.dbs.push(d); return d;
},
createBucket(w,{bucket,location}){
  if(!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket||'')||/\.\.|^\d+\.\d+\.\d+\.\d+$/.test(bucket)) E('InvalidBucketName','The specified bucket is not valid.');
  if(TAKEN.includes(bucket)) E('BucketAlreadyExists','The requested bucket name is not available. The bucket namespace is shared by all users of the system. Please select a different name and try again.');
  if(w.buckets.some(b=>b.name===bucket)) E('BucketAlreadyOwnedByYou','Your previous request to create the named bucket succeeded and you already own it.');
  if(location!==REGION) E('IllegalLocationConstraintException',location?`The ${location} location constraint is incompatible for the region specific endpoint this request was sent to.`:'The unspecified location constraint is incompatible for the region specific endpoint this request was sent to.');
  const b={name:bucket,policy:null,bpa:{BlockPublicAcls:true,IgnorePublicAcls:true,BlockPublicPolicy:true,RestrictPublicBuckets:true},versioning:null,objects:['index.html','reports/2026-12.csv']};
  w.buckets.push(b); return b;
},
getBucket(w,name){ return w.buckets.find(b=>b.name===name)||E('NoSuchBucket','The specified bucket does not exist'); },
putBucketPolicy(w,{bucket,policy}){
  const b=ops.getBucket(w,bucket);
  let doc; try{ doc=JSON.parse(policy); }catch(e){ E('MalformedPolicy','Policies must be valid JSON and the first byte must be \'{\''); }
  const v=validatePolicy(doc,'resource'); if(v) E('MalformedPolicy',v);
  for(const st of stmts(doc)) for(const r of arr(st.Resource)) if(!String(r).startsWith(`arn:aws:s3:::${b.name}`)) E('MalformedPolicy','Policy has invalid resource');
  if(b.bpa.BlockPublicPolicy&&isPublicPolicy(doc)) E('AccessDenied',`User: arn:aws:iam::${ACCOUNT}:user/admin is not authorized to perform: s3:PutBucketPolicy on resource: "arn:aws:s3:::${b.name}" because public policies are blocked by the BlockPublicPolicy block public access setting.`);
  b.policy=JSON.stringify(doc);
},
putBpa(w,{bucket,cfg}){ const b=ops.getBucket(w,bucket); for(const k of Object.keys(b.bpa)) b.bpa[k]=String(cfg[k])==='true'; },
putVersioning(w,{bucket,status}){ const b=ops.getBucket(w,bucket); if(!['Enabled','Suspended'].includes(status)) E('MalformedXML','The XML you provided was not well-formed or did not validate against our published schema'); b.versioning=status; },
getRole(w,name){ return w.roles.find(r=>r.name===name)||E('NoSuchEntity',`The role with name ${name} cannot be found.`); },
createRole(w,{name,trust}){
  if(w.roles.some(r=>r.name===name)) E('EntityAlreadyExists',`Role with name ${name} already exists.`);
  let doc; try{ doc=JSON.parse(trust); }catch(e){ E('MalformedPolicyDocument','This policy contains invalid Json'); }
  const r={name,arn:`arn:aws:iam::${ACCOUNT}:role/${name}`,trust:doc,attached:[],inline:{},tags:{}}; w.roles.push(r); return r;
},
attachRolePolicy(w,{role,arn}){
  const r=ops.getRole(w,role); if(!MANAGED[arn]) E('NoSuchEntity',`Policy ${arn} does not exist or is not attachable.`);
  if(!r.attached.includes(arn)) r.attached.push(arn);
},
detachRolePolicy(w,{role,arn}){ const r=ops.getRole(w,role); if(!r.attached.includes(arn)) E('NoSuchEntity',`Policy ${arn} was not found.`); r.attached=r.attached.filter(a=>a!==arn); },
putRolePolicy(w,{role,name,doc}){
  const r=ops.getRole(w,role); let d; try{ d=JSON.parse(doc); }catch(e){ E('MalformedPolicyDocument','This policy contains invalid Json'); }
  const v=validatePolicy(d,'identity'); if(v) E('MalformedPolicyDocument',v); r.inline[name]=d;
},
createProfile(w,{name}){ if(w.profiles.some(p=>p.name===name)) E('EntityAlreadyExists',`Instance Profile ${name} already exists.`);
  const p={name,arn:`arn:aws:iam::${ACCOUNT}:instance-profile/${name}`,roles:[]}; w.profiles.push(p); return p; },
addRoleToProfile(w,{profile,role}){
  const p=byName(w.profiles,profile)||E('NoSuchEntity',`Instance Profile ${profile} cannot be found.`); const r=ops.getRole(w,role);
  if(p.roles.length) E('LimitExceeded','Cannot exceed quota for InstanceSessionsPerInstanceProfile: 1');
  p.roles.push(r.name);
},
};
const TAKEN=['test','data','backup','logs','images','my-bucket','example','assets','www'];
const normCidr=s=>{ const c=cidr(s); return c?`${n2ip(c.base)}/${c.p}`:s; };
const sameRule=(a,b)=>a.proto===b.proto&&a.from===b.from&&a.to===b.to&&a.cidr===b.cidr&&a.sg===b.sg;
const peered=(w,a,b)=>w.pcxs.some(p=>p.status==='active'&&((p.req===a&&p.acc===b)||(p.req===b&&p.acc===a)));

function setMultiAz(w,d,on){
  d.pending=null;
  if(on&&!d.multiAz){
    const g=w.dbsgs.find(x=>x.name===d.dbsg); const prim=find(w.subnets,d.subnet);
    const other=g.subnets.map(id=>find(w.subnets,id)).find(s=>s.az!==prim.az);
    d.standby={subnet:other.id,ip:allocIp(w,other)}; d.multiAz=true;
  }else if(!on){ d.multiAz=false; d.standby=null; }
}
/* Auto Scaling：AZ をまたいで均等になるよう、起動と終了で台数を合わせる */
function reconcileAsg(w,g){
  const lt=w.lts.find(l=>l.name===g.lt);
  const live=()=>w.instances.filter(i=>i.asg===g.name&&i.state==='running');
  for(const i of live()) if(!g.subnets.includes(i.subnet)){ i.state='terminated'; i.pub=null; }
  const subs=g.subnets.map(id=>find(w.subnets,id));
  const count=az=>live().filter(i=>i.az===az).length;
  while(live().length<g.desired){
    const s=[...subs].sort((a,b)=>count(a.az)-count(b.az))[0];
    const i=ops.runInstance(w,{subnetId:s.id,sgIds:lt.sgs,ami:lt.ami,type:lt.type,profile:lt.profile,name:g.name,asg:g.name});
    void i;
  }
  while(live().length>g.desired){
    const azs=[...new Set(live().map(i=>i.az))].sort((a,b)=>count(b)-count(a));
    const v=live().filter(i=>i.az===azs[0]).pop(); v.state='terminated'; v.pub=null;
  }
}

/* ---------- IAM ポリシー ---------- */
const arr=x=>x==null?[]:Array.isArray(x)?x:[x];
const stmts=doc=>arr(doc?.Statement);
const MANAGED={
  'arn:aws:iam::aws:policy/AmazonS3ReadOnlyAccess':{Version:'2012-10-17',Statement:[{Effect:'Allow',Action:['s3:Get*','s3:List*'],Resource:'*'}]},
  'arn:aws:iam::aws:policy/AmazonS3FullAccess':{Version:'2012-10-17',Statement:[{Effect:'Allow',Action:'s3:*',Resource:'*'}]},
  'arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore':{Version:'2012-10-17',Statement:[{Effect:'Allow',Action:['ssm:UpdateInstanceInformation','ssmmessages:*','ec2messages:*'],Resource:'*'}]},
  'arn:aws:iam::aws:policy/AdministratorAccess':{Version:'2012-10-17',Statement:[{Effect:'Allow',Action:'*',Resource:'*'}]},
  'arn:aws:iam::aws:policy/SecretsManagerReadWrite':{Version:'2012-10-17',Statement:[{Effect:'Allow',Action:'secretsmanager:*',Resource:'*'}]},
  'arn:aws:iam::aws:policy/AmazonDynamoDBReadOnlyAccess':{Version:'2012-10-17',Statement:[{Effect:'Allow',Action:['dynamodb:BatchGetItem','dynamodb:Describe*','dynamodb:List*','dynamodb:GetItem','dynamodb:Query','dynamodb:Scan'],Resource:'*'}]},
};
const STMT_KEYS=['Sid','Effect','Principal','NotPrincipal','Action','NotAction','Resource','NotResource','Condition'];
const COND_OPS=['StringEquals','StringNotEquals','StringEqualsIgnoreCase','StringNotEqualsIgnoreCase','StringLike','StringNotLike','Bool','IpAddress','NotIpAddress',
  'ArnEquals','ArnLike','ArnNotEquals','ArnNotLike','NumericEquals','NumericNotEquals','NumericLessThan','NumericLessThanEquals','NumericGreaterThan','NumericGreaterThanEquals','Null'];
/* 書式の誤りを 1 つ返す（なければ null）。kind: identity / resource / scp / boundary / trust */
function validatePolicy(doc,kind){
  if(!doc||typeof doc!=='object'||Array.isArray(doc)) return 'ポリシーは { で始まる JSON のオブジェクトにしてください';
  for(const k of Object.keys(doc)) if(!['Version','Id','Statement'].includes(k)) return `最上位に使えない要素があります: ${k}`;
  if(doc.Version&&!['2012-10-17','2008-10-17'].includes(doc.Version)) return `Version の値が正しくありません: ${doc.Version}（通常は "2012-10-17"）`;
  if(!doc.Statement) return 'Statement がありません';
  for(const [i,st] of stmts(doc).entries()){
    const at=`Statement[${i}]`;
    if(!st||typeof st!=='object') return `${at} がオブジェクトではありません`;
    for(const k of Object.keys(st)) if(!STMT_KEYS.includes(k)) return `${at} に使えない要素があります: ${k}`;
    if(!['Allow','Deny'].includes(st.Effect)) return `${at} の Effect は "Allow" か "Deny" にしてください`;
    if(!st.Action&&!st.NotAction) return `${at} に Action（または NotAction）がありません`;
    if(kind!=='trust'&&!st.Resource&&!st.NotResource) return `${at} に Resource（または NotResource）がありません`;
    if((kind==='resource'||kind==='trust')&&!st.Principal&&!st.NotPrincipal) return `${at} に Principal がありません（リソースベースのポリシーでは必須）`;
    if((kind==='identity'||kind==='scp'||kind==='boundary')&&(st.Principal||st.NotPrincipal)) return `${at} に Principal があります（アイデンティティベースのポリシーには書けません）`;
    if(st.NotPrincipal) return `${at}: このドリルでは NotPrincipal は扱いません`;
    if(st.Condition){ for(const op of Object.keys(st.Condition)){
      const base=op.replace(/IfExists$/,'').replace(/^(ForAnyValue|ForAllValues):/,'');
      if(!COND_OPS.includes(base)) return `${at} の条件演算子が分かりません: ${op}`;
      if(typeof st.Condition[op]!=='object') return `${at} の条件 ${op} の書き方が正しくありません`;
    } }
  }
  return null;
}
const glob=(pat,s,ci)=>{ const re=new RegExp('^'+String(pat).replace(/[.+^${}()|[\]\\]/g,'\\$&').replace(/\*/g,'.*').replace(/\?/g,'.')+'$',ci?'i':''); return re.test(s); };
function subst(v,ctx){ return String(v).replace(/\$\{([^}]+)\}/g,(m,k)=>{ const x=ctxGet(ctx,k); return x==null?m:String(x); }); }
function ctxGet(ctx,k){ const lk=k.toLowerCase(); for(const key of Object.keys(ctx)) if(key.toLowerCase()===lk) return ctx[key]; return undefined; }
function condOk(cond,ctx){
  for(const [op0,kv] of Object.entries(cond||{})){
    let op=op0, ifExists=false; if(op.endsWith('IfExists')){ ifExists=true; op=op.slice(0,-8); }
    op=op.replace(/^(ForAnyValue|ForAllValues):/,'');
    for(const [key,vals0] of Object.entries(kv)){
      const vals=arr(vals0).map(v=>subst(v,ctx)); const have=ctxGet(ctx,key);
      if(op==='Null'){ const want=String(vals[0]).toLowerCase()==='true'; if((have==null)!==want) return {ok:false,why:`${op}: ${key}`}; continue; }
      const neg=/Not/.test(op);
      if(have==null){ if(ifExists||neg) continue; return {ok:false,why:`${key} がリクエストにない`}; }
      const hv=String(have); let m;
      switch(op){
        case 'StringEquals': case 'StringNotEquals': m=vals.some(v=>v===hv); break;
        case 'StringEqualsIgnoreCase': case 'StringNotEqualsIgnoreCase': m=vals.some(v=>v.toLowerCase()===hv.toLowerCase()); break;
        case 'StringLike': case 'StringNotLike': case 'ArnLike': case 'ArnNotLike': m=vals.some(v=>glob(v,hv,false)); break;
        case 'ArnEquals': case 'ArnNotEquals': m=vals.some(v=>v===hv); break;
        case 'Bool': m=vals.some(v=>String(v).toLowerCase()===hv.toLowerCase()); break;
        case 'IpAddress': case 'NotIpAddress': m=vals.some(v=>ipIn(hv,v.includes('/')?v:v+'/32')); break;
        default: { const a=+hv; m=vals.some(v=>{ const b=+v; return op==='NumericEquals'||op==='NumericNotEquals'?a===b:op==='NumericLessThan'?a<b:op==='NumericLessThanEquals'?a<=b:op==='NumericGreaterThan'?a>b:a>=b; }); }
      }
      if(neg?m:!m) return {ok:false,why:`${op0} ${key}（リクエストの値: ${hv}）`};
    }
  }
  return {ok:true};
}
function principalOk(p,req){
  if(p==='*') return true;
  const aws=arr(p?.AWS), svc=arr(p?.Service);
  if(aws.includes('*')) return true;
  if(req.principal.type==='Service') return svc.includes(req.principal.service);
  if(req.principal.type!=='AWS') return false;
  return aws.some(a=>a===req.principal.arn||a===req.principal.account||a===`arn:aws:iam::${req.principal.account}:root`);
}
/* 1 つの Statement がリクエストに当てはまるか */
function stmtMatch(st,req,kind){
  const ctx=req.ctx||{};
  if(kind==='resource'||kind==='trust'){ if(!principalOk(st.Principal,req)) return {ok:false,why:'Principal が一致しない'}; }
  if(st.Action){ if(!arr(st.Action).some(a=>glob(a,req.action,true))) return {ok:false,why:'Action が一致しない'}; }
  else if(arr(st.NotAction).some(a=>glob(a,req.action,true))) return {ok:false,why:'NotAction に含まれる'};
  if(kind!=='trust'){
    if(st.Resource){ if(!arr(st.Resource).some(r=>glob(subst(r,ctx),req.resource,false))) return {ok:false,why:'Resource が一致しない'}; }
    else if(arr(st.NotResource).some(r=>glob(subst(r,ctx),req.resource,false))) return {ok:false,why:'NotResource に含まれる'};
  }
  const c=condOk(st.Condition,ctx); if(!c.ok) return {ok:false,why:'Condition が成り立たない: '+c.why};
  return {ok:true};
}
/* AWS のポリシー評価を簡略化したもの。
   req: {principal:{type,arn,account,service}, action, resource, ctx, resourceAccount}
   sets: {identity:[{name,doc}], resource:{name,doc}|null, scps:[{name,doc}], boundary:{name,doc}|null}
   返り値の steps は画面に出す説明 */
function evalPolicy(req,sets){
  const steps=[], hits={};
  const scan=(list,kind)=>{ const out=[]; for(const {name,doc} of list) for(const [i,st] of stmts(doc).entries()){
    const m=stmtMatch(st,req,kind); out.push({src:name,kind,sid:st.Sid||`#${i+1}`,effect:st.Effect,ok:m.ok,why:m.why}); } return out; };
  const id=scan(sets.identity||[],'identity'), rs=scan(sets.resource?[sets.resource]:[],'resource'),
        sc=scan(sets.scps||[],'scp'), bd=scan(sets.boundary?[sets.boundary]:[],'boundary');
  const all=[...sc,...bd,...id,...rs];
  hits.all=all;
  const deny=all.find(x=>x.ok&&x.effect==='Deny');
  if(deny){ steps.push({s:'ng',t:`明示的な拒否: ${deny.src} の ${deny.sid} が Deny に当てはまる（どの Allow よりも優先）`}); return {decision:'Deny',kind:'explicit',steps,hits}; }
  steps.push({s:'ok',t:'明示的な Deny に当てはまる文はない'});
  if(sets.scps?.length){
    if(!sc.some(x=>x.ok&&x.effect==='Allow')){ steps.push({s:'ng',t:'SCP に、この操作を許す文がない（SCP は上限。許可されていない操作は誰にもできない）'}); return {decision:'Deny',kind:'implicit',steps,hits}; }
    steps.push({s:'ok',t:'SCP が許す範囲に入っている'});
  }
  const crossAcct=req.principal.type==='AWS'&&req.resourceAccount&&req.resourceAccount!==req.principal.account;
  const idAllow=id.some(x=>x.ok&&x.effect==='Allow');
  let effId=idAllow;
  if(sets.boundary&&idAllow){
    const bAllow=bd.some(x=>x.ok&&x.effect==='Allow');
    if(!bAllow){ steps.push({s:'info',t:'アイデンティティベースのポリシーは許可しているが、アクセス許可の境界（Permissions Boundary）の範囲外'}); effId=false; }
  }
  const resAllow=rs.some(x=>x.ok&&x.effect==='Allow');
  if(req.principal.type!=='AWS'){
    if(resAllow){ steps.push({s:'ok',t:'リソースベースのポリシーが許可している'}); return {decision:'Allow',kind:'allow',steps,hits}; }
    steps.push({s:'ng',t:'リソースベースのポリシーに、このプリンシパルを許す文がない（暗黙の拒否）'}); return {decision:'Deny',kind:'implicit',steps,hits};
  }
  if(crossAcct){
    steps.push({s:'info',t:`別アカウント（${req.principal.account} → ${req.resourceAccount}）へのアクセス：両方のアカウントでの許可が必要`});
    if(!effId){ steps.push({s:'ng',t:'呼び出す側のアカウントの IAM ポリシーで許可されていない'}); return {decision:'Deny',kind:'implicit',steps,hits}; }
    if(!resAllow){ steps.push({s:'ng',t:'リソース側のポリシー（バケットポリシーなど）で、このアカウントのプリンシパルが許可されていない'}); return {decision:'Deny',kind:'implicit',steps,hits}; }
    steps.push({s:'ok',t:'IAM ポリシーとリソースベースのポリシーの両方が許可している'}); return {decision:'Allow',kind:'allow',steps,hits};
  }
  if(effId){ steps.push({s:'ok',t:'アイデンティティベースのポリシーが許可している'}); return {decision:'Allow',kind:'allow',steps,hits}; }
  if(resAllow){ steps.push({s:'ok',t:'リソースベースのポリシーが許可している（同じアカウントなら、どちらか一方の許可でよい）'}); return {decision:'Allow',kind:'allow',steps,hits}; }
  steps.push({s:'ng',t:'許可する文がどこにもない（暗黙の拒否）'});
  return {decision:'Deny',kind:'implicit',steps,hits};
}
/* バケットポリシーが「公開」か。Principal が誰でもよく、相手を絞る条件がない Allow があれば公開とみなす */
const LIMITING_KEYS=['aws:sourcevpce','aws:sourcevpc','aws:sourceip','aws:principalaccount','aws:principalorgid','aws:sourceaccount','aws:sourcearn','aws:principalarn','aws:userid'];
function isPublicPolicy(doc){
  return stmts(doc).some(st=>{
    if(st.Effect!=='Allow') return false;
    const p=st.Principal; const anyone=p==='*'||arr(p?.AWS).includes('*'); if(!anyone) return false;
    const keys=Object.values(st.Condition||{}).flatMap(o=>Object.keys(o).map(k=>k.toLowerCase()));
    return !keys.some(k=>LIMITING_KEYS.includes(k));
  });
}
function rolePolicies(w,roleName){
  const r=w.roles.find(x=>x.name===roleName); if(!r) return [];
  return [...r.attached.map(a=>({name:a.split('/').pop(),doc:MANAGED[a]})),...Object.entries(r.inline).map(([n,d])=>({name:n+'（インライン）',doc:d}))];
}

/* ---------- 到達性 ---------- */
const P={tcp:'6',udp:'17',icmp:'1','-1':'-1'};
const protoName=p=>({'-1':'すべて','6':'TCP','17':'UDP','1':'ICMP',tcp:'TCP',udp:'UDP',icmp:'ICMP'})[p]||p;
const portTxt=(r)=>r.proto==='-1'?'すべて':r.from===r.to?String(r.from):`${r.from}-${r.to}`;
const EPH_LINUX=[32768,60999], EPH_ANY=[1024,65535];

function naclEval(n,egress,port,peer){
  const es=n.entries.filter(e=>e.egress===egress).sort((a,b)=>a.no-b.no); const p=ip2n(peer);
  for(const e of es){ if((e.proto==='-1'||e.proto==='6')&&(e.proto==='-1'||(port>=e.from&&port<=e.to))&&inCidr(p,cidr(e.cidr))) return {ok:e.action==='allow',e}; }
  return {ok:false,e:null};
}
/* ポートの範囲すべてが許可されるか。規則の境目だけ調べれば十分 */
function naclEvalRange(n,egress,[lo,hi],peer){
  const pts=new Set([lo,hi]);
  for(const e of n.entries) for(const x of [e.from-1,e.from,e.to,e.to+1]) if(x>=lo&&x<=hi) pts.add(x);
  for(const port of [...pts].sort((a,b)=>a-b)){ const r=naclEval(n,egress,port,peer); if(!r.ok) return {ok:false,port,e:r.e}; }
  return {ok:true,e:naclEval(n,egress,lo,peer).e};
}
const ruleTxt=e=>e?`ルール ${e.no}（${protoName(e.proto)} ${e.proto==='-1'?'':portTxt(e)+' '}${e.cidr} ${e.action}）`:'ルール *（どれにも当てはまらず deny）';
function sgAllows(w,sgIds,dir,port,peerIp,peerSgs){
  for(const id of sgIds){ const g=find(w.sgs,id); if(!g) continue;
    for(const r of g[dir]){
      if(!(r.proto==='-1'||r.proto==='tcp')) continue;
      if(r.proto!=='-1'&&(port<r.from||port>r.to)) continue;
      if(r.cidr&&peerIp&&ipIn(peerIp,r.cidr)) return {ok:true,g,r};
      if(r.sg&&peerSgs&&peerSgs.includes(r.sg)) return {ok:true,g,r};
    } }
  return {ok:false};
}
const sgRuleTxt=(w,r)=>`${protoName(r.proto)} ${portTxt(r)} ← ${r.cidr||(sgLabel(w,r.sg))}`;
const sgLabel=(w,id)=>{ const g=find(w.sgs,id); return g?`${g.id}（${g.name}）`:id; };
const subLabel=(w,id)=>{ const s=find(w.subnets,id); return s?`${s.id}${s.name?`（${s.name}）`:''}`:id; };
function lpm(rt,ipStr,svc){
  let best=null, bp=-1; const n=ip2n(ipStr);
  for(const r of rt.routes){
    if(r.type==='vpce'){ if(svc&&r.svc===svc&&24>bp){ best=r; bp=24; } continue; }
    const c=cidr(r.dest); if(c&&inCidr(n,c)&&c.p>bp){ best=r; bp=c.p; }
  }
  return best;
}
const routeTxt=r=>`${r.dest} → ${r.target}`;

/* 通信の端点 */
function nodeOfInstance(w,i){ return {kind:'eni',label:`${i.id}${i.name?`（${i.name}）`:''}`,subnet:i.subnet,vpc:i.vpc,az:i.az,ip:i.ip,pub:i.pub,sgs:i.sgs,inst:i}; }

class Tr{ constructor(){ this.lines=[]; this.ok=true; } ok_(t){ this.lines.push({s:'ok',t}); return true; } ng(t,hint){ this.lines.push({s:'ng',t,hint}); this.ok=false; return false; } info(t){ this.lines.push({s:'info',t}); return true; } }

function checkEniUp(w,tr,n,role){
  if(n.inst&&n.inst.state!=='running') return tr.ng(`${n.label} は ${n.inst.state} 状態`);
  if(isDown(w,n.az)) return tr.ng(`${n.label} がある ${n.az} は障害で停止中`);
  return true;
}
/* VPC の中、またはピアリングでつながった ENI どうし */
function flowEniEni(w,tr,a,b,port){
  if(!checkEniUp(w,tr,b)) return false;
  const eg=sgAllows(w,a.sgs,'egress',port,b.ip,b.sgs);
  if(a.sgs.length){ if(!eg.ok) return tr.ng(`送信元の SG（${a.sgs.map(x=>sgLabel(w,x)).join(', ')}）の送信ルールが ${b.ip}:${port} を許可していない`,'SG の送信（アウトバウンド）ルールを見直します。');
    tr.ok_(`送信元の SG ${sgLabel(w,eg.g.id)}：送信を許可（${protoName(eg.r.proto)} ${portTxt(eg.r)} → ${eg.r.cidr||sgLabel(w,eg.r.sg)}）`); }
  const same=a.subnet===b.subnet;
  if(a.vpc!==b.vpc){
    const rt=rtOfSubnet(w,a.subnet), r=lpm(rt,b.ip);
    if(!r) return tr.ng(`${subLabel(w,a.subnet)} のルートテーブル ${rt.id} に ${b.ip} 宛てのルートがない`,'ピアリング先の CIDR 宛てのルートを、ピアリング接続（pcx-）に向けて追加します。');
    if(r.type!=='pcx') return tr.ng(`ルート ${routeTxt(r)} が使われる。${b.ip} は別の VPC なので、ピアリング接続へのルートが必要`);
    const p=find(w.pcxs,r.target); if(!p||p.status!=='active') return tr.ng(`ピアリング接続 ${r.target} が有効でない（${p?.status||'存在しない'}）`,'ピアリング接続は、相手側が承諾（accept）して active になるまで使えません。');
    if(!((p.req===a.vpc&&p.acc===b.vpc)||(p.acc===a.vpc&&p.req===b.vpc))) return tr.ng(`ピアリング接続 ${p.id} は ${b.vpc} につながっていない（ピアリングは推移的に使えない）`);
    tr.ok_(`ルートテーブル ${rt.id}：${routeTxt(r)}`);
    const rt2=rtOfSubnet(w,b.subnet), r2=lpm(rt2,a.ip);
    if(!r2||r2.target!==p.id) return tr.ng(`戻りの経路がない：${subLabel(w,b.subnet)} のルートテーブル ${rt2.id} に ${a.ip} 宛てのピアリングのルートがない`,'ピアリングでは、両側の VPC のルートテーブルにルートが要ります。');
    tr.ok_(`戻りのルート ${rt2.id}：${routeTxt(r2)}`);
  }
  if(!same){
    const na=naclOfSubnet(w,a.subnet), x=naclEval(na,true,port,b.ip);
    if(!x.ok) return tr.ng(`${subLabel(w,a.subnet)} の NACL ${na.id}：送信 ${port} 番を ${ruleTxt(x.e)} が拒否`);
    tr.ok_(`NACL ${na.id}（${nameOf(find(w.subnets,a.subnet))}）送信：${ruleTxt(x.e)}`);
    const nb=naclOfSubnet(w,b.subnet), y=naclEval(nb,false,port,a.ip);
    if(!y.ok) return tr.ng(`${subLabel(w,b.subnet)} の NACL ${nb.id}：受信 ${port} 番を ${ruleTxt(y.e)} が拒否`);
    tr.ok_(`NACL ${nb.id}（${nameOf(find(w.subnets,b.subnet))}）受信：${ruleTxt(y.e)}`);
  }else tr.info('同じサブネットの中なので NACL は通らない');
  if(b.sgs){
    const ig=sgAllows(w,b.sgs,'ingress',port,a.ip,a.sgs);
    if(!ig.ok) return tr.ng(`宛先 ${b.label} の SG（${b.sgs.map(x=>sgLabel(w,x)).join(', ')}）が ${a.ip} からの ${port} 番を許可していない`,'SG の受信ルールに、送信元の CIDR か送信元の SG を許可するルールを足します。');
    tr.ok_(`宛先の SG ${sgLabel(w,ig.g.id)}：${sgRuleTxt(w,ig.r)}`);
  }
  if(!same){
    const eph=a.kind==='eni'&&a.inst?EPH_LINUX:EPH_ANY;
    const nb=naclOfSubnet(w,b.subnet), x=naclEvalRange(nb,true,eph,a.ip);
    if(!x.ok) return tr.ng(`戻りの通信：${subLabel(w,b.subnet)} の NACL ${nb.id} が送信 ${x.port} 番（エフェメラルポート ${eph.join('–')}）を ${ruleTxt(x.e)} で拒否`,'NACL はステートレスなので、戻りの通信のエフェメラルポートも許可が要ります。');
    const na=naclOfSubnet(w,a.subnet), y=naclEvalRange(na,false,eph,b.ip);
    if(!y.ok) return tr.ng(`戻りの通信：${subLabel(w,a.subnet)} の NACL ${na.id} が受信 ${y.port} 番（エフェメラルポート ${eph.join('–')}）を ${ruleTxt(y.e)} で拒否`,'NACL はステートレスなので、戻りの通信のエフェメラルポートも許可が要ります。');
    tr.ok_(`戻りの通信：両側の NACL がエフェメラルポート ${eph.join('–')} を許可（SG はステートフルなので戻りは自動で通る）`);
  }else tr.ok_('戻りの通信：SG はステートフルなので自動で通る');
  return true;
}
/* VPC の外（インターネットや AWS サービスの公開エンドポイント）へ */
function flowEniOut(w,tr,a,dst){ // dst:{ip,label,svc}
  const eg=sgAllows(w,a.sgs,'egress',dst.port,dst.ip,null);
  if(a.sgs.length){ if(!eg.ok) return tr.ng(`送信元の SG の送信ルールが ${dst.label}:${dst.port} を許可していない`);
    tr.ok_(`送信元の SG ${sgLabel(w,eg.g.id)}：送信を許可（${eg.r.cidr||sgLabel(w,eg.r.sg)}）`); }
  const rt=rtOfSubnet(w,a.subnet), r=lpm(rt,dst.ip,dst.svc);
  if(!r) return tr.ng(`${subLabel(w,a.subnet)} のルートテーブル ${rt.id}${rt.main?'（メイン）':''} に ${dst.label} 宛てのルートがない（VPC の外へ出る道がない）`,'0.0.0.0/0 宛てのルートを、パブリックサブネットなら IGW、プライベートサブネットなら NAT ゲートウェイに向けます。');
  if(r.type==='local') return tr.ng(`ルート ${routeTxt(r)} は VPC の中だけ`);
  tr.ok_(`ルートテーブル ${rt.id}${rt.main?'（メイン）':''}：${r.type==='vpce'?`${r.dest}（${r.svc} のプレフィックスリスト）→ ${r.target}`:routeTxt(r)}`);
  const na=naclOfSubnet(w,a.subnet); const x=naclEval(na,true,dst.port,dst.ip);
  if(!x.ok) return tr.ng(`${subLabel(w,a.subnet)} の NACL ${na.id}：送信 ${dst.port} 番を ${ruleTxt(x.e)} が拒否`);
  tr.ok_(`NACL ${na.id} 送信：${ruleTxt(x.e)}`);
  const eph=a.inst?EPH_LINUX:EPH_ANY;
  const back=(peer)=>{ const y=naclEvalRange(na,false,eph,peer);
    if(!y.ok) return tr.ng(`戻りの通信：${subLabel(w,a.subnet)} の NACL ${na.id} が受信 ${y.port} 番（エフェメラルポート ${eph.join('–')}）を ${ruleTxt(y.e)} で拒否`,'NACL はステートレスなので、戻りの通信のエフェメラルポートも許可が要ります。');
    return tr.ok_(`戻りの通信：NACL ${na.id} がエフェメラルポート ${eph.join('–')} の受信を許可`); };
  if(r.type==='vpce'){
    const ep=find(w.endpoints,r.target); if(!ep) return tr.ng(`エンドポイント ${r.target} がない`);
    tr.ok_(`ゲートウェイエンドポイント ${ep.id} を通って ${dst.svc} へ（インターネットを通らない）`); dst.via={vpce:ep.id};
    return back(dst.ip);
  }
  if(r.type==='pcx') return tr.ng(`ルート ${routeTxt(r)} はピアリング先の VPC へ向かう。${dst.label} には届かない`);
  if(r.type==='igw'){
    const g=find(w.igws,r.target);
    if(!g||g.vpc!==a.vpc) return tr.ng(`IGW ${r.target} がこの VPC にアタッチされていない（ルートは blackhole）`);
    if(!a.pub) return tr.ng(`${a.label} にパブリック IP がない。IGW を通ってインターネットに出るには、パブリック IP（または Elastic IP）が要る`,'プライベートな EC2 から外へ出るなら、パブリックサブネットに置いた NAT ゲートウェイを使います。');
    tr.ok_(`IGW ${g.id}：プライベート IP ${a.ip} をパブリック IP ${a.pub} に変換して外へ`); dst.via={ip:a.pub};
    return back(dst.ip);
  }
  if(r.type==='nat'){
    const n=find(w.nats,r.target);
    if(!n||n.state!=='available') return tr.ng(`NAT ゲートウェイ ${r.target} が使えない（${n?.state||'存在しない'}）`);
    if(isDown(w,find(w.subnets,n.subnet).az)) return tr.ng(`NAT ゲートウェイ ${n.id} がある ${find(w.subnets,n.subnet).az} は障害で停止中。NAT ゲートウェイは 1 つの AZ の中だけで冗長化されている`,'AZ ごとに NAT ゲートウェイを置き、各 AZ のプライベートサブネットは同じ AZ の NAT を使うようにします。');
    if(n.subnet===a.subnet) return tr.ng(`NAT ゲートウェイ ${n.id} が送信元と同じサブネットにある`);
    tr.ok_(`NAT ゲートウェイ ${n.id}${n.name?`（${n.name}）`:''}（${subLabel(w,n.subnet)}）`);
    const nn=naclOfSubnet(w,n.subnet);
    const c1=naclEval(nn,false,dst.port,a.ip); if(!c1.ok) return tr.ng(`NAT のサブネットの NACL ${nn.id}：${a.ip} からの受信 ${dst.port} 番を ${ruleTxt(c1.e)} が拒否`);
    if(n.connectivity!=='public'||!n.eip) return tr.ng(`NAT ゲートウェイ ${n.id} はプライベート NAT で Elastic IP がない。インターネットには出られない`);
    const nrt=rtOfSubnet(w,n.subnet), nr=lpm(nrt,dst.ip,dst.svc);
    if(!nr||nr.type!=='igw') return tr.ng(`NAT ゲートウェイがあるサブネットのルートテーブル ${nrt.id} に、IGW へのルートがない（NAT ゲートウェイはパブリックサブネットに置く）`,'NAT ゲートウェイは、0.0.0.0/0 → IGW のルートがあるパブリックサブネットに置きます。');
    const g=find(w.igws,nr.target); if(!g||g.vpc!==a.vpc) return tr.ng(`IGW ${nr.target} がこの VPC にアタッチされていない`);
    const c2=naclEval(nn,true,dst.port,dst.ip); if(!c2.ok) return tr.ng(`NAT のサブネットの NACL ${nn.id}：送信 ${dst.port} 番を ${ruleTxt(c2.e)} が拒否`);
    const c3=naclEvalRange(nn,false,EPH_ANY,dst.ip); if(!c3.ok) return tr.ng(`戻りの通信：NAT のサブネットの NACL ${nn.id} が受信 ${c3.port} 番（1024–65535）を ${ruleTxt(c3.e)} で拒否`);
    const c4=naclEvalRange(nn,true,eph,a.ip); if(!c4.ok) return tr.ng(`戻りの通信：NAT のサブネットの NACL ${nn.id} が ${a.ip} への送信 ${c4.port} 番を ${ruleTxt(c4.e)} で拒否`);
    const eip=find(w.eips,n.eip);
    tr.ok_(`NAT のサブネットのルート ${nrt.id}：${routeTxt(nr)}。送信元を Elastic IP ${eip.ip} に変換して外へ`); dst.via={ip:eip.ip};
    return back(dst.ip);
  }
  return tr.ng(`ルート ${routeTxt(r)} の先が分からない`);
}
/* インターネットから、パブリック IP を持つ ENI へ */
function flowInEni(w,tr,src,b,port){
  if(!checkEniUp(w,tr,b)) return false;
  if(!b.pub) return tr.ng(`${b.label} にパブリック IP がない。インターネットからは届かない`,'パブリック IP の自動割り当てを有効にして起動するか、Elastic IP を関連付けます。');
  const g=igwOfVpc(w,b.vpc); if(!g) return tr.ng(`VPC ${b.vpc} に IGW がアタッチされていない`,'IGW を作って VPC にアタッチします。');
  tr.ok_(`IGW ${g.id}：${b.pub} 宛ての通信をプライベート IP ${b.ip} へ`);
  const na=naclOfSubnet(w,b.subnet), x=naclEval(na,false,port,src);
  if(!x.ok) return tr.ng(`${subLabel(w,b.subnet)} の NACL ${na.id}：${src} からの受信 ${port} 番を ${ruleTxt(x.e)} が拒否`);
  tr.ok_(`NACL ${na.id} 受信：${ruleTxt(x.e)}`);
  if(b.sgs){ const ig=sgAllows(w,b.sgs,'ingress',port,src,null);
    if(!ig.ok) return tr.ng(`SG（${b.sgs.map(x=>sgLabel(w,x)).join(', ')}）が ${src} からの ${port} 番を許可していない`,'インターネットに公開するなら、受信ルールで 0.0.0.0/0 からそのポートを許可します。');
    tr.ok_(`SG ${sgLabel(w,ig.g.id)}：${sgRuleTxt(w,ig.r)}`); }
  const y=naclEvalRange(na,true,EPH_ANY,src);
  if(!y.ok) return tr.ng(`戻りの通信：NACL ${na.id} が ${src} への送信 ${y.port} 番（エフェメラルポート 1024–65535）を ${ruleTxt(y.e)} で拒否`,'NACL はステートレスです。インターネットの相手の OS が分からないときは、送信で 1024–65535 を許可します。');
  const rt=rtOfSubnet(w,b.subnet), r=lpm(rt,src);
  if(!r||r.type!=='igw') return tr.ng(`戻りの通信：${subLabel(w,b.subnet)} のルートテーブル ${rt.id} に IGW へのルートがない（このサブネットはパブリックサブネットになっていない）`,'0.0.0.0/0 → IGW のルートを持つルートテーブルを、サブネットに関連付けます。');
  tr.ok_(`戻りの通信：NACL が 1024–65535 の送信を許可、ルート ${routeTxt(r)} でインターネットへ`);
  return true;
}
/* ロードバランサーの先のターゲット */
function tgMembers(w,t){
  const out=[]; const seen=new Set();
  for(const id of t.targets){ const i=find(w.instances,id); if(i&&i.state!=='terminated'){ out.push(nodeOfInstance(w,i)); seen.add(i.id); } }
  for(const g of w.asgs) if(g.tgs.includes(t.arn)) for(const n of asgNodes(w,g)) if(!seen.has(n.inst?.id)||n.replaced) out.push(n);
  return out;
}
/* AZ 障害中なら、残った AZ に置き換えのインスタンスが起動したものとして扱う */
function asgNodes(w,g){
  const live=w.instances.filter(i=>i.asg===g.name&&i.state==='running');
  const out=[]; const upSubs=g.subnets.map(id=>find(w.subnets,id)).filter(s=>!isDown(w,s.az)); let k=0;
  for(const i of live){
    if(!isDown(w,i.az)){ out.push(nodeOfInstance(w,i)); continue; }
    if(!upSubs.length) { out.push(nodeOfInstance(w,i)); continue; }
    const s=upSubs[k++%upSubs.length]; const c=cidr(s.cidr);
    out.push({kind:'eni',label:`${g.name} の置き換え`,subnet:s.id,vpc:s.vpc,az:s.az,ip:n2ip(c.base+c.size-2-k),pub:null,sgs:w.lts.find(l=>l.name===g.lt)?.sgs||[],replaced:true,inst:{id:'(new)',state:'running'}});
  }
  return out;
}
const lbNodes=(w,l)=>l.nodes.map(n=>{ const s=find(w.subnets,n.subnet); return {kind:'eni',label:`${l.name} のノード（${s.az}）`,subnet:s.id,vpc:s.vpc,az:s.az,ip:n.ip,pub:n.pub,sgs:l.sgs,lbnode:true}; });
function targetHealth(w,l,t){
  const lbAzs=l.nodes.map(n=>find(w.subnets,n.subnet).az);
  return tgMembers(w,t).map(m=>{
    if(!lbAzs.includes(m.az)) return {m,state:'unused',reason:'Target.NotInUse',desc:'Target is in an Availability Zone that is not enabled for the load balancer'};
    if(isDown(w,m.az)||m.inst?.state!=='running') return {m,state:'unhealthy',reason:'Target.FailedHealthChecks',desc:'Health checks failed'};
    const node=lbNodes(w,l).find(n=>!isDown(w,n.az));
    if(!node) return {m,state:'unhealthy',reason:'Target.Timeout',desc:'Request timed out'};
    const tr=new Tr(); const ok=flowEniEni(w,tr,node,m,t.port);
    return ok?{m,state:'healthy'}:{m,state:'unhealthy',reason:'Target.Timeout',desc:'Request timed out',tr};
  });
}
function flowLb(w,tr,srcSpec,l,port){
  const lis=w.listeners.find(x=>x.lb===l.arn&&x.port===port);
  const nodes=lbNodes(w,l).filter(n=>!isDown(w,n.az));
  if(!nodes.length) return tr.ng(`${l.name} のノードがあるすべての AZ が停止中`);
  tr.info(`${l.name}（${l.scheme}）：動いているノード ${nodes.map(n=>n.az).join(', ')}`);
  let okNode=null;
  for(const n of nodes){
    const sub=new Tr();
    const ok=srcSpec.kind==='internet'?(l.scheme!=='internet-facing'?sub.ng(`${l.name} は internal（内部向け）なので、インターネットからは届かない`):flowInEni(w,sub,srcSpec.ip,n,port))
      :flowEniEni(w,sub,srcSpec,n,port);
    if(ok){ okNode=n; tr.lines.push(...sub.lines.map(x=>({...x,t:`[${n.az}] `+x.t}))); break; }
    if(n===nodes[nodes.length-1]){ tr.lines.push(...sub.lines.map(x=>({...x,t:`[${n.az}] `+x.t}))); tr.ok=false; return false; }
  }
  if(!lis) return tr.ng(`${l.name} に ${port} 番のリスナーがない`,'create-listener で、ポートとターゲットグループを結びます。');
  tr.ok_(`リスナー ${lis.proto}:${lis.port} → ターゲットグループ ${ops.getTg(w,lis.tg).name}`);
  const t=ops.getTg(w,lis.tg); const hs=targetHealth(w,l,t);
  if(!hs.length) return tr.ng(`ターゲットグループ ${t.name} にターゲットが 1 つもない`,'register-targets で登録するか、Auto Scaling グループにターゲットグループを結びます。');
  for(const h of hs) tr.lines.push({s:h.state==='healthy'?'ok':'info',t:`  ターゲット ${h.m.label}（${h.m.az}）：${h.state}${h.reason?`（${h.reason}）`:''}`});
  const good=hs.filter(h=>h.state==='healthy');
  if(!good.length){
    const bad=hs.find(h=>h.tr); if(bad) tr.lines.push(...bad.tr.lines.filter(x=>x.s==='ng').map(x=>({...x,t:'  理由：'+x.t})));
    return tr.ng(`正常（healthy）なターゲットがない`);
  }
  return tr.ok_(`正常なターゲット ${good.length} 台に振り分けられる`);
}
/* DB：Multi-AZ なら、プライマリの AZ が止まるとスタンバイに切り替わる */
function dbNode(w,tr,d){
  let sub=d.subnet, ip=d.ip; const az=find(w.subnets,sub).az;
  if(isDown(w,az)){
    if(d.multiAz&&d.standby&&!isDown(w,find(w.subnets,d.standby.subnet).az)){ sub=d.standby.subnet; ip=d.standby.ip; tr.info(`${d.id}：プライマリの ${az} が停止。スタンバイ（${find(w.subnets,sub).az}）へ自動でフェイルオーバー。エンドポイント名は同じまま`); }
    else { tr.ng(`${d.id} は ${az} にある${d.multiAz?'':' Single-AZ の'} DB で、その AZ が停止中`,'Multi-AZ にすると、別の AZ のスタンバイへ自動でフェイルオーバーします。'); return null; }
  }
  const s=find(w.subnets,sub);
  return {kind:'eni',label:`${d.id}（RDS ${d.engine}）`,subnet:sub,vpc:s.vpc,az:s.az,ip,pub:null,sgs:d.sgs};
}
function endpointNode(w,ep,src){
  const enis=ep.enis.map(e=>({...e,s:find(w.subnets,e.subnet)})).filter(e=>!isDown(w,e.s.az));
  const pick=enis.find(e=>e.s.az===src.az)||enis[0]; if(!pick) return null;
  return {kind:'eni',label:`インターフェイスエンドポイント ${ep.id}（${pick.s.az}）`,subnet:pick.subnet,vpc:ep.vpc,az:pick.s.az,ip:pick.ip,pub:null,sgs:ep.sgs};
}

/* 端点の指定を解釈する。i-xxx / Name / internet / internet:1.2.3.4 / lb 名 / db 名 / s3 / s3://bucket/key / サービス名 */
function resolve(w,spec){
  const s=String(spec||'');
  if(s==='internet'||s.startsWith('internet:')) return {kind:'internet',ip:s.split(':')[1]||NET_CLIENT,label:`インターネット（${s.split(':')[1]||NET_CLIENT}）`};
  if(/^s3:\/\//.test(s)){ const m=/^s3:\/\/([^/]+)\/?(.*)$/.exec(s); return {kind:'service',svc:'s3',bucket:m[1],key:m[2]||'',label:s}; }
  if(SVC_IP[s]) return {kind:'service',svc:s,label:s};
  const live=w.instances.filter(i=>i.state!=='terminated');
  const i=live.find(x=>x.id===s)||live.find(x=>x.name===s); if(i) return {kind:'instance',inst:i};
  const l=w.lbs.find(x=>x.name===s||x.dns===s||x.arn===s); if(l) return {kind:'lb',lb:l};
  const d=w.dbs.find(x=>x.id===s||x.endpoint===s); if(d) return {kind:'db',db:d};
  return null;
}
function trace(w,srcSpec,dstSpec,port,opt={}){
  const tr=new Tr(); const src=resolve(w,srcSpec), dst=resolve(w,dstSpec);
  if(!src) { tr.ng(`送信元 ${srcSpec} が見つからない`); return tr; }
  if(!dst) { tr.ng(`宛先 ${dstSpec} が見つからない`); return tr; }
  if(src.kind!=='instance'&&src.kind!=='internet'){ tr.ng('送信元には EC2 インスタンスか internet を指定してください'); return tr; }
  if(dst.kind==='internet'&&!dstSpec.includes(':')) dst.ip=NET_HOST, dst.label=`インターネット上のサーバー（${NET_HOST}）`;
  if(port==null) port=dst.kind==='db'?dst.db.port:dst.kind==='lb'?(w.listeners.find(x=>x.lb===dst.lb.arn)?.port||80):dst.kind==='service'?443:dst.kind==='internet'?443:80;
  tr.port=port;
  if(w.down.length) tr.info(`障害中の AZ：${w.down.join(', ')}`);
  const a=src.kind==='instance'?nodeOfInstance(w,src.inst):null;
  if(a){ if(!checkEniUp(w,tr,a)) return tr; tr.info(`送信元 ${a.label}：${a.ip}${a.pub?` / パブリック ${a.pub}`:''}、${subLabel(w,a.subnet)}`); }
  switch(dst.kind){
    case 'internet':
      if(!a){ tr.ng('インターネットからインターネットへの経路は調べられません'); return tr; }
      flowEniOut(w,tr,a,{ip:dst.ip,label:dst.label,port}); break;
    case 'instance':{
      const b=nodeOfInstance(w,dst.inst);
      if(a) flowEniEni(w,tr,a,b,port); else flowInEni(w,tr,src.ip,b,port); break; }
    case 'lb': flowLb(w,tr,a||src,dst.lb,port); break;
    case 'db':{
      if(!a){ tr.ng(`${dst.db.id} はパブリックアクセスなし（PubliclyAccessible: false）なので、インターネットからは届かない`); break; }
      const b=dbNode(w,tr,dst.db); if(b) flowEniEni(w,tr,a,b,port); break; }
    case 'service':{
      if(!a){
        if(dst.svc==='s3'&&dst.bucket){ tr.info('インターネットから S3 の公開エンドポイントへ'); s3Auth(w,tr,null,dst,opt,{}); } else tr.ng('インターネットからは EC2・ロードバランサー・S3 オブジェクトを指定してください');
        break; }
      const ep=w.endpoints.find(e=>e.vpc===a.vpc&&e.svc===dst.svc&&e.type==='Interface'&&e.privateDns);
      const ctx={};
      if(ep&&!(dst.svc==='s3'&&w.endpoints.some(e=>e.vpc===a.vpc&&e.svc==='s3'&&e.type==='Gateway'&&e.rts.includes(rtOfSubnet(w,a.subnet).id)))){
        tr.info(`プライベート DNS：${dst.svc}.${REGION}.amazonaws.com は、インターフェイスエンドポイント ${ep.id} のプライベート IP に解決される`);
        const b=endpointNode(w,ep,a); if(!b){ tr.ng('エンドポイントのネットワークインターフェイスがあるすべての AZ が停止中'); break; }
        if(!flowEniEni(w,tr,a,b,port)) break;
        tr.ok_(`インターフェイスエンドポイント ${ep.id} を通って ${dst.svc} へ（インターネットを通らない）`); ctx['aws:SourceVpce']=ep.id; ctx['aws:SourceVpc']=a.vpc;
      }else{
        const d={ip:SVC_IP[dst.svc],label:`${dst.svc} の公開エンドポイント（${SVC_IP[dst.svc]}）`,svc:dst.svc,port};
        if(!flowEniOut(w,tr,a,d)) break;
        if(d.via?.vpce){ ctx['aws:SourceVpce']=d.via.vpce; ctx['aws:SourceVpc']=a.vpc; } else if(d.via?.ip) ctx['aws:SourceIp']=d.via.ip;
      }
      if(dst.svc==='s3'&&dst.bucket) s3Auth(w,tr,a,dst,opt,ctx);
      else tr.ok_(`${dst.svc} に届く`);
      break; }
  }
  if(tr.ok) tr.lines.push({s:'ok',t:'結果：届く'});
  return tr;
}
function s3Auth(w,tr,a,dst,opt,ctx){
  const b=w.buckets.find(x=>x.name===dst.bucket);
  if(!b) return tr.ng(`バケット ${dst.bucket} がない（NoSuchBucket）`);
  const action=opt.action||'s3:GetObject';
  const resource=/ListBucket$/.test(action)?`arn:aws:s3:::${b.name}`:`arn:aws:s3:::${b.name}/${dst.key||'*'}`;
  ctx['aws:SecureTransport']='true';
  let principal, identity=[];
  if(!a){ principal={type:'Anonymous'}; ctx['aws:SourceIp']=NET_CLIENT; }
  else{
    const i=a.inst;
    if(!i.profile){ tr.ng(`${a.label} に IAM ロールがない。認証情報がないので S3 の API を呼べない（Unable to locate credentials）`,'IAM ロールを入れたインスタンスプロファイルを、インスタンスに関連付けます。アクセスキーをインスタンスに置くのは避けます。'); return false; }
    const p=byName(w.profiles,i.profile); const role=p?.roles[0];
    if(!role){ tr.ng(`インスタンスプロファイル ${i.profile} にロールが入っていない`); return false; }
    tr.info(`認証：インスタンスプロファイル ${i.profile} のロール ${role} の一時的な認証情報を使う`);
    principal={type:'AWS',arn:`arn:aws:iam::${ACCOUNT}:role/${role}`,account:ACCOUNT}; identity=rolePolicies(w,role);
  }
  let resPol=b.policy?{name:'バケットポリシー',doc:JSON.parse(b.policy)}:null;
  if(!a&&resPol&&b.bpa.RestrictPublicBuckets&&isPublicPolicy(resPol.doc)){ tr.ng('ブロックパブリックアクセス（RestrictPublicBuckets）が有効なので、公開のバケットポリシーは匿名のアクセスに効かない'); return false; }
  const r=evalPolicy({principal,action,resource,ctx,resourceAccount:ACCOUNT},{identity,resource:resPol});
  tr.info(`認可：${action} on ${resource}（条件キー：${Object.entries(ctx).map(([k,v])=>`${k}=${v}`).join(', ')}）`);
  for(const s of r.steps) tr.lines.push({s:s.s,t:'  '+s.t});
  if(r.decision!=='Allow') return tr.ng(`アクセス拒否（AccessDenied）`);
  return tr.ok_(`${action} が許可される`);
}

/* ---------- CLI ---------- */
function tokenize(line){
  const out=[]; let cur='', inTok=false, q=null;
  for(let i=0;i<line.length;i++){
    const c=line[i];
    if(q){ if(c===q) q=null; else if(c==='\\'&&q==='"'&&i+1<line.length&&'"\\'.includes(line[i+1])) cur+=line[++i]; else cur+=c; continue; }
    if(c==="'"||c==='"'){ q=c; inTok=true; continue; }
    if(c==='\\'&&i+1<line.length){ cur+=line[++i]; inTok=true; continue; }
    if(/\s/.test(c)){ if(inTok){ out.push(cur); cur=''; inTok=false; } continue; }
    cur+=c; inTok=true;
  }
  if(q) return {err:'引用符が閉じていません'};
  if(inTok) out.push(cur);
  return {tokens:out};
}
/* CLI の短縮構文（Key=Value,Key2=[{...}]）。値に , を含むリスト（Values=a,b）にも対応 */
function shorthand(s){
  s=String(s).trim(); if(s[0]==='{'||s[0]==='['){ try{ return JSON.parse(s); }catch(e){ CliErr(`Error parsing parameter: Invalid JSON: ${e.message}\nJSON received: ${s}`); } }
  let i=0;
  const scalar=()=>{ const st=i; while(i<s.length&&!',]}'.includes(s[i])) i++; return s.slice(st,i); };
  const list=()=>{ i++; const a=[]; while(i<s.length&&s[i]!==']'){ if(s[i]==='{'){ i++; a.push(struct('}')); i++; } else a.push(scalar()); if(s[i]===',') i++; } i++; return a; };
  const value=()=>s[i]==='['?list():s[i]==='{'?(i++,(o=>(i++,o))(struct('}'))):scalar();
  function struct(end){
    const o={}; let last=null;
    while(i<s.length&&s[i]!==end){
      const st=i; while(i<s.length&&!'=,]}'.includes(s[i])) i++;
      if(s[i]==='='){ const k=s.slice(st,i).trim(); i++; o[k]=value(); last=k; }
      else{ const v=s.slice(st,i); if(last==null) CliErr(`Error parsing parameter: Expected: '=', received: '${s[i]??'EOL'}' for input:\n${s}`);
        o[last]=[...arr(o[last]),v]; }
      if(s[i]===',') i++;
    }
    return o;
  }
  return struct(undefined);
}
const bool=v=>v===true||String(v).toLowerCase()==='true';
/* 型：s 文字列 / l リスト / b フラグ（--no-x も可）/ n 整数 / sh 短縮構文 1 つ / shl 短縮構文のリスト / j JSON（文字列のまま） */
function parseOpts(tokens,spec){
  const opts={}; const unknown=[];
  for(let i=0;i<tokens.length;i++){
    const t=tokens[i];
    if(!t.startsWith('--')){ unknown.push(t); continue; }
    let name=t.slice(2), neg=false;
    if(!spec[name]&&name.startsWith('no-')&&spec[name.slice(3)]?.[0]==='b'){ name=name.slice(3); neg=true; }
    const ty=spec[name]; if(!ty){ unknown.push(t); while(i+1<tokens.length&&!tokens[i+1].startsWith('--')) unknown.push(tokens[++i]); continue; }
    const vals=[]; while(i+1<tokens.length&&!tokens[i+1].startsWith('--')) vals.push(tokens[++i]);
    const base=ty.replace('!','');
    if(base==='b'){ opts[name]=vals.length?bool(vals[0]):!neg; continue; }
    if(!vals.length) CliErr(`aws: error: argument --${name}: expected one argument`);
    if(base==='s'||base==='j') opts[name]=vals.join(' ');
    else if(base==='n'){ const n=Number(vals[0]); if(!Number.isInteger(n)) CliErr(`aws: error: argument --${name}: invalid int value: '${vals[0]}'`); opts[name]=n; }
    else if(base==='l') opts[name]=vals.flatMap(v=>v.startsWith('[')?JSON.parse(v):[v]);
    else if(base==='sh') opts[name]=shorthand(vals.join(' '));
    else if(base==='shl') opts[name]=vals.flatMap(v=>{ const x=shorthand(v); return Array.isArray(x)?x:[x]; });
  }
  if(unknown.length) CliErr(`\nUnknown options: ${unknown.join(', ')}`);
  const miss=Object.entries(spec).filter(([k,t])=>t.endsWith('!')&&opts[k]==null).map(([k])=>'--'+k);
  if(miss.length) CliErr(`aws: error: the following arguments are required: ${miss.join(', ')}`);
  return opts;
}
const tagsJ=x=>x?.name?[{Key:'Name',Value:x.name}]:undefined;
const nameFromTags=(o,rt)=>{ for(const t of arr(o['tag-specifications'])){ if(rt&&t.ResourceType&&t.ResourceType!==rt) continue; for(const tag of arr(t.Tags)) if(tag.Key==='Name') return tag.Value; } return ''; };
const j=o=>JSON.stringify(o,(k,v)=>v===undefined?undefined:v,4);
const vpcJ=v=>({CidrBlock:v.cidr,State:'available',VpcId:v.id,OwnerId:ACCOUNT,InstanceTenancy:'default',IsDefault:false,Tags:tagsJ(v)});
const subJ=s=>({AvailabilityZone:s.az,AvailableIpAddressCount:freeIps(s),CidrBlock:s.cidr,MapPublicIpOnLaunch:s.mapPublic,State:'available',SubnetId:s.id,VpcId:s.vpc,OwnerId:ACCOUNT,Tags:tagsJ(s)});
const rtJ=(w,r)=>({Associations:[...(r.main?[{Main:true,RouteTableAssociationId:'rtbassoc-main'+r.id.slice(4,8),RouteTableId:r.id}]:[]),...r.assocs.map(a=>({Main:false,RouteTableAssociationId:a.id,RouteTableId:r.id,SubnetId:a.subnet}))],
  RouteTableId:r.id,Routes:r.routes.map(x=>{ const st=routeState(w,r,x);
    return x.type==='vpce'?{DestinationPrefixListId:x.dest,GatewayId:x.target,Origin:'CreateRoute',State:st}
    :{DestinationCidrBlock:x.dest,...(x.type==='nat'?{NatGatewayId:x.target}:x.type==='pcx'?{VpcPeeringConnectionId:x.target}:{GatewayId:x.target}),Origin:x.type==='local'?'CreateRouteTable':'CreateRoute',State:st}; }),
  VpcId:r.vpc,OwnerId:ACCOUNT,Tags:tagsJ(r)});
function routeState(w,rt,x){
  if(x.type==='igw'){ const g=find(w.igws,x.target); return g&&g.vpc===rt.vpc?'active':'blackhole'; }
  if(x.type==='nat'){ const n=find(w.nats,x.target); return n&&n.state==='available'?'active':'blackhole'; }
  if(x.type==='pcx'){ const p=find(w.pcxs,x.target); return p&&p.status==='active'?'active':'blackhole'; }
  return 'active';
}
const permJ=(w,rules)=>rules.map(r=>({IpProtocol:r.proto,...(r.proto==='-1'?{}:{FromPort:r.from,ToPort:r.to}),IpRanges:r.cidr?[{CidrIp:r.cidr}]:[],UserIdGroupPairs:r.sg?[{GroupId:r.sg,UserId:ACCOUNT}]:[]}));
const sgJ=(w,g)=>({Description:g.desc,GroupName:g.name,IpPermissions:permJ(w,g.ingress),OwnerId:ACCOUNT,GroupId:g.id,IpPermissionsEgress:permJ(w,g.egress),VpcId:g.vpc,Tags:g.tagName?[{Key:'Name',Value:g.tagName}]:undefined});
const naclJ=n=>({Associations:n.assocs.map(a=>({NetworkAclAssociationId:a.id,NetworkAclId:n.id,SubnetId:a.subnet})),
  Entries:[...[...n.entries].sort((a,b)=>a.egress-b.egress||a.no-b.no),{no:32767,egress:true,proto:'-1',cidr:'0.0.0.0/0',action:'deny'},{no:32767,egress:false,proto:'-1',cidr:'0.0.0.0/0',action:'deny'}]
    .map(e=>({CidrBlock:e.cidr,Egress:e.egress,Protocol:e.proto,...(e.proto==='-1'?{}:{PortRange:{From:e.from,To:e.to}}),RuleAction:e.action,RuleNumber:e.no})),
  IsDefault:n.isDefault,NetworkAclId:n.id,VpcId:n.vpc,OwnerId:ACCOUNT,Tags:tagsJ(n)});
const instJ=(w,i)=>({InstanceId:i.id,ImageId:i.ami,InstanceType:i.type,Placement:{AvailabilityZone:i.az},PrivateIpAddress:i.ip,PublicIpAddress:i.pub||undefined,
  State:{Code:{running:16,terminated:48,pending:0}[i.state]??16,Name:i.state},SubnetId:i.state==='terminated'?undefined:i.subnet,VpcId:i.state==='terminated'?undefined:i.vpc,
  IamInstanceProfile:i.profile?{Arn:`arn:aws:iam::${ACCOUNT}:instance-profile/${i.profile}`}:undefined,
  SecurityGroups:i.state==='terminated'?[]:i.sgs.map(id=>({GroupId:id,GroupName:find(w.sgs,id)?.name})),Tags:i.name||i.asg?[...(i.name?[{Key:'Name',Value:i.name}]:[]),...(i.asg?[{Key:'aws:autoscaling:groupName',Value:i.asg}]:[])]:undefined});
const natJ=(w,n)=>({NatGatewayAddresses:n.eip?[{AllocationId:n.eip,PublicIp:find(w.eips,n.eip).ip,PrivateIp:n.ip,IsPrimary:true}]:[{PrivateIp:n.ip}],NatGatewayId:n.id,State:n.state,SubnetId:n.subnet,VpcId:n.vpc,ConnectivityType:n.connectivity,Tags:tagsJ(n)});
const dbJ=(w,d)=>({DBInstanceIdentifier:d.id,DBInstanceClass:d.cls,Engine:d.engine,DBInstanceStatus:'available',MasterUsername:d.user,Endpoint:{Address:d.endpoint,Port:d.port},AllocatedStorage:d.storage,
  AvailabilityZone:find(w.subnets,d.subnet).az,SecondaryAvailabilityZone:d.standby?find(w.subnets,d.standby.subnet).az:undefined,MultiAZ:d.multiAz,PendingModifiedValues:d.pending||{},
  BackupRetentionPeriod:d.backup,VpcSecurityGroups:d.sgs.map(id=>({VpcSecurityGroupId:id,Status:'active'})),DBSubnetGroup:{DBSubnetGroupName:d.dbsg,VpcId:d.vpc},
  PubliclyAccessible:false,ReadReplicaSourceDBInstanceIdentifier:d.replicaOf||undefined,ReadReplicaDBInstanceIdentifiers:w.dbs.filter(x=>x.replicaOf===d.id).map(x=>x.id)});
const lbJ=(w,l)=>({LoadBalancerArn:l.arn,DNSName:l.dns,LoadBalancerName:l.name,Scheme:l.scheme,VpcId:l.vpc,State:{Code:'active'},Type:'application',
  AvailabilityZones:l.nodes.map(n=>({ZoneName:find(w.subnets,n.subnet).az,SubnetId:n.subnet})),SecurityGroups:l.sgs,IpAddressType:'ipv4'});
const tgJ=t=>({TargetGroupArn:t.arn,TargetGroupName:t.name,Protocol:t.proto,Port:t.port,VpcId:t.vpc,HealthCheckProtocol:t.proto,HealthCheckPath:'/',TargetType:'instance'});
const asgJ=(w,g)=>({AutoScalingGroupName:g.name,LaunchTemplate:{LaunchTemplateName:g.lt,Version:'$Default'},MinSize:g.min,MaxSize:g.max,DesiredCapacity:g.desired,
  AvailabilityZones:[...new Set(g.subnets.map(id=>find(w.subnets,id).az))],TargetGroupARNs:g.tgs,VPCZoneIdentifier:g.subnets.join(','),
  Instances:w.instances.filter(i=>i.asg===g.name&&i.state==='running').map(i=>({InstanceId:i.id,AvailabilityZone:i.az,LifecycleState:'InService',HealthStatus:'Healthy'}))});
const epJ=(w,e)=>({VpcEndpointId:e.id,VpcEndpointType:e.type,VpcId:e.vpc,ServiceName:e.service,State:'available',RouteTableIds:e.rts,SubnetIds:e.enis.map(x=>x.subnet),
  Groups:e.sgs.map(id=>({GroupId:id,GroupName:find(w.sgs,id)?.name})),PrivateDnsEnabled:e.privateDns,Tags:tagsJ(e)});
const pcxJ=(w,p)=>({AccepterVpcInfo:{CidrBlock:find(w.vpcs,p.acc).cidr,OwnerId:ACCOUNT,VpcId:p.acc,Region:REGION},RequesterVpcInfo:{CidrBlock:find(w.vpcs,p.req).cidr,OwnerId:ACCOUNT,VpcId:p.req,Region:REGION},
  Status:{Code:p.status,Message:p.msg},VpcPeeringConnectionId:p.id,Tags:tagsJ(p)});
function filt(o,list,map){
  let out=list;
  for(const f of arr(o.filters)){ const vals=arr(f.Values); out=out.filter(x=>{ const v=map(x,f.Name); return arr(v).some(y=>vals.includes(String(y))); }); }
  return out;
}
const tagF=(x,n)=>n==='tag:Name'?x.name||x.tagName:undefined;
function ipPerms(o){ // --ip-permissions か --protocol/--port/--cidr/--source-group
  if(o['ip-permissions']) return arr(o['ip-permissions']).flatMap(p=>{
    const proto=normProto(p.IpProtocol), from=p.FromPort!=null?+p.FromPort:0, to=p.ToPort!=null?+p.ToPort:65535;
    const rs=[...arr(p.IpRanges).map(r=>({proto,from,to,cidrIp:r.CidrIp})),...arr(p.UserIdGroupPairs).map(g=>({proto,from,to,srcSg:g.GroupId}))];
    if(!rs.length) CliErr('Error parsing parameter --ip-permissions: IpRanges か UserIdGroupPairs が必要です');
    return rs; });
  if(!o.protocol) CliErr('aws: error: --protocol（または --ip-permissions）を指定してください');
  const proto=normProto(o.protocol); let from=0,to=65535;
  if(proto!=='-1'){ if(o.port==null) CliErr('aws: error: --port を指定してください（例: --port 80 / --port 1024-65535）');
    const m=/^(-?\d+)(?:-(\d+))?$/.exec(String(o.port)); if(!m) CliErr(`Invalid value for --port: ${o.port}`); from=+m[1]; to=m[2]!=null?+m[2]:from; }
  return [{proto,from,to,cidrIp:o.cidr||null,srcSg:o['source-group']||null}];
}
function normProto(p){ const s=String(p).toLowerCase(); if(s==='all'||s==='-1') return '-1'; if(['tcp','udp','icmp'].includes(s)) return s; if(s==='6') return 'tcp'; if(s==='17') return 'udp';
  E('InvalidParameterValue',`Invalid value '${p}' for IP protocol. Unknown protocol.`); }
const naclProto=p=>{ const s=String(p).toLowerCase(); return s==='all'||s==='-1'?'-1':P[s]||(['6','17','1'].includes(s)?s:E('InvalidParameterValue',`Invalid value '${p}' for protocol`)); };

const C={ec2:{},elbv2:{},autoscaling:{},rds:{},s3api:{},iam:{},sts:{}};
const def=(svc,name,spec,run)=>{ C[svc][name]={spec,run}; };
/* --- ec2 --- */
const TAGS={'tag-specifications':'shl'};
def('ec2','create-vpc',{'cidr-block':'s!',...TAGS},(w,o)=>({Vpc:vpcJ(ops.createVpc(w,{cidrBlock:o['cidr-block'],name:nameFromTags(o,'vpc')}))}));
def('ec2','describe-vpcs',{'vpc-ids':'l',filters:'shl'},(w,o)=>({Vpcs:filt(o,w.vpcs.filter(v=>!o['vpc-ids']||o['vpc-ids'].includes(v.id)),(v,n)=>n==='cidr'?v.cidr:tagF(v,n)).map(vpcJ)}));
def('ec2','modify-vpc-attribute',{'vpc-id':'s!','enable-dns-hostnames':'b','enable-dns-support':'b'},(w,o)=>{
  for(const [k,attr] of [['enable-dns-hostnames','dnsHostnames'],['enable-dns-support','dnsSupport']]) if(o[k]!=null) ops.modifyVpcAttr(w,{vpcId:o['vpc-id'],attr,value:o[k]});
  if(o['enable-dns-hostnames']==null&&o['enable-dns-support']==null) CliErr('aws: error: --enable-dns-hostnames か --enable-dns-support を指定してください'); });
def('ec2','describe-vpc-attribute',{'vpc-id':'s!',attribute:'s!'},(w,o)=>{ const v=getVpc(w,o['vpc-id']); const k={enableDnsHostnames:'dnsHostnames',enableDnsSupport:'dnsSupport'}[o.attribute]||E('InvalidParameterValue',`Value (${o.attribute}) for parameter attribute is invalid.`);
  return {VpcId:v.id,[o.attribute[0].toUpperCase()+o.attribute.slice(1)]:{Value:v[k]}}; });
def('ec2','create-subnet',{'vpc-id':'s!','cidr-block':'s!','availability-zone':'s',...TAGS},(w,o)=>({Subnet:subJ(ops.createSubnet(w,{vpcId:o['vpc-id'],cidrBlock:o['cidr-block'],az:o['availability-zone'],name:nameFromTags(o,'subnet')}))}));
def('ec2','describe-subnets',{'subnet-ids':'l',filters:'shl'},(w,o)=>({Subnets:filt(o,w.subnets.filter(s=>!o['subnet-ids']||o['subnet-ids'].includes(s.id)),(s,n)=>n==='vpc-id'?s.vpc:n==='availability-zone'?s.az:tagF(s,n)).map(subJ)}));
def('ec2','modify-subnet-attribute',{'subnet-id':'s!','map-public-ip-on-launch':'b'},(w,o)=>{ if(o['map-public-ip-on-launch']==null) CliErr('aws: error: --map-public-ip-on-launch を指定してください'); ops.modifySubnetAttr(w,{subnetId:o['subnet-id'],mapPublic:o['map-public-ip-on-launch']}); });
def('ec2','create-internet-gateway',{...TAGS},(w,o)=>{ const g=ops.createIgw(w,{name:nameFromTags(o,'internet-gateway')}); return {InternetGateway:{Attachments:[],InternetGatewayId:g.id,OwnerId:ACCOUNT,Tags:tagsJ(g)}}; });
def('ec2','attach-internet-gateway',{'internet-gateway-id':'s!','vpc-id':'s!'},(w,o)=>{ ops.attachIgw(w,{igwId:o['internet-gateway-id'],vpcId:o['vpc-id']}); });
def('ec2','detach-internet-gateway',{'internet-gateway-id':'s!','vpc-id':'s!'},(w,o)=>{ ops.detachIgw(w,{igwId:o['internet-gateway-id'],vpcId:o['vpc-id']}); });
def('ec2','describe-internet-gateways',{'internet-gateway-ids':'l',filters:'shl'},(w,o)=>({InternetGateways:filt(o,w.igws,(g,n)=>n==='attachment.vpc-id'?g.vpc:tagF(g,n)).map(g=>({Attachments:g.vpc?[{State:'available',VpcId:g.vpc}]:[],InternetGatewayId:g.id,OwnerId:ACCOUNT,Tags:tagsJ(g)}))}));
def('ec2','allocate-address',{domain:'s',...TAGS},(w,o)=>{ const e=ops.allocateEip(w,{name:nameFromTags(o,'elastic-ip')}); return {PublicIp:e.ip,AllocationId:e.id,Domain:'vpc'}; });
def('ec2','describe-addresses',{},(w)=>({Addresses:w.eips.map(e=>({AllocationId:e.id,PublicIp:e.ip,Domain:'vpc',...(e.assoc?{NetworkInterfaceOwnerId:ACCOUNT,AssociationId:'eipassoc-'+e.id.slice(9)}:{})}))}));
def('ec2','create-nat-gateway',{'subnet-id':'s!','allocation-id':'s','connectivity-type':'s',...TAGS},(w,o)=>{ const n=ops.createNat(w,{subnetId:o['subnet-id'],allocationId:o['allocation-id'],connectivity:o['connectivity-type']||'public',name:nameFromTags(o,'natgateway')});
  return {NatGateway:{...natJ(w,n),State:'pending'}}; });
def('ec2','describe-nat-gateways',{'nat-gateway-ids':'l',filter:'shl',filters:'shl'},(w,o)=>({NatGateways:w.nats.filter(n=>!o['nat-gateway-ids']||o['nat-gateway-ids'].includes(n.id)).map(n=>natJ(w,n))}));
def('ec2','delete-nat-gateway',{'nat-gateway-id':'s!'},(w,o)=>{ ops.deleteNat(w,{natId:o['nat-gateway-id']}); return {NatGatewayId:o['nat-gateway-id']}; });
def('ec2','create-route-table',{'vpc-id':'s!',...TAGS},(w,o)=>({RouteTable:rtJ(w,ops.createRt(w,{vpcId:o['vpc-id'],name:nameFromTags(o,'route-table')}))}));
def('ec2','describe-route-tables',{'route-table-ids':'l',filters:'shl'},(w,o)=>({RouteTables:filt(o,w.rts.filter(r=>!o['route-table-ids']||o['route-table-ids'].includes(r.id)),(r,n)=>n==='vpc-id'?r.vpc:n==='association.subnet-id'?r.assocs.map(a=>a.subnet):n==='association.main'?String(r.main):tagF(r,n)).map(r=>rtJ(w,r))}));
def('ec2','associate-route-table',{'route-table-id':'s!','subnet-id':'s!'},(w,o)=>{ const a=ops.associateRt(w,{rtId:o['route-table-id'],subnetId:o['subnet-id']}); return {AssociationId:a.id,AssociationState:{State:'associated'}}; });
def('ec2','replace-route-table-association',{'association-id':'s!','route-table-id':'s!'},(w,o)=>{ const a=ops.replaceRtAssoc(w,{assocId:o['association-id'],rtId:o['route-table-id']}); return {NewAssociationId:a.id,AssociationState:{State:'associated'}}; });
const RT_T={'route-table-id':'s!','destination-cidr-block':'s!','gateway-id':'s','nat-gateway-id':'s','vpc-peering-connection-id':'s'};
const rtArgs=o=>({rtId:o['route-table-id'],dest:o['destination-cidr-block'],gatewayId:o['gateway-id'],natGatewayId:o['nat-gateway-id'],pcxId:o['vpc-peering-connection-id']});
def('ec2','create-route',RT_T,(w,o)=>{ ops.createRoute(w,rtArgs(o)); return {Return:true}; });
def('ec2','replace-route',RT_T,(w,o)=>{ ops.replaceRoute(w,rtArgs(o)); });
def('ec2','delete-route',{'route-table-id':'s!','destination-cidr-block':'s!'},(w,o)=>{ ops.deleteRoute(w,{rtId:o['route-table-id'],dest:o['destination-cidr-block']}); });
def('ec2','create-security-group',{'group-name':'s!',description:'s!','vpc-id':'s',...TAGS},(w,o)=>{ const g=ops.createSg(w,{groupName:o['group-name'],desc:o.description,vpcId:o['vpc-id'],name:nameFromTags(o,'security-group')}); return {GroupId:g.id}; });
def('ec2','describe-security-groups',{'group-ids':'l',filters:'shl'},(w,o)=>({SecurityGroups:filt(o,w.sgs.filter(g=>!o['group-ids']||o['group-ids'].includes(g.id)),(g,n)=>n==='vpc-id'?g.vpc:n==='group-name'?g.name:tagF(g,n)).map(g=>sgJ(w,g))}));
const SGR={'group-id':'s!',protocol:'s',port:'s',cidr:'s','source-group':'s','ip-permissions':'shl'};
for(const [cmd,egress,rev] of [['authorize-security-group-ingress',false,false],['authorize-security-group-egress',true,false],['revoke-security-group-ingress',false,true],['revoke-security-group-egress',true,true]])
  def('ec2',cmd,SGR,(w,o)=>{ const rs=ipPerms(o); const out=[];
    for(const rule of rs){ if(rev) ops.revoke(w,{groupId:o['group-id'],egress,rule}); else out.push(ops.authorize(w,{groupId:o['group-id'],egress,rule})); }
    if(rev) return {Return:true};
    return {Return:true,SecurityGroupRules:out.map(r=>({SecurityGroupRuleId:nid(w,'sgr'),GroupId:o['group-id'],GroupOwnerId:ACCOUNT,IsEgress:egress,IpProtocol:r.proto,FromPort:r.proto==='-1'?-1:r.from,ToPort:r.proto==='-1'?-1:r.to,...(r.cidr?{CidrIpv4:r.cidr}:{ReferencedGroupInfo:{GroupId:r.sg,UserId:ACCOUNT}})}))}; });
def('ec2','describe-network-acls',{'network-acl-ids':'l',filters:'shl'},(w,o)=>({NetworkAcls:filt(o,w.nacls.filter(n=>!o['network-acl-ids']||o['network-acl-ids'].includes(n.id)),(n,k)=>k==='vpc-id'?n.vpc:k==='association.subnet-id'?n.assocs.map(a=>a.subnet):k==='default'?String(n.isDefault):tagF(n,k)).map(naclJ)}));
def('ec2','create-network-acl',{'vpc-id':'s!',...TAGS},(w,o)=>({NetworkAcl:naclJ(ops.createNacl(w,{vpcId:o['vpc-id'],name:nameFromTags(o,'network-acl')}))}));
const NE={'network-acl-id':'s!','rule-number':'n!',protocol:'s!','port-range':'sh','cidr-block':'s!','rule-action':'s!',ingress:'b',egress:'b'};
const neArgs=(o,replace)=>{ if(!!o.ingress===!!o.egress) CliErr('aws: error: --ingress か --egress のどちらか一方を指定してください');
  const proto=naclProto(o.protocol); if(proto!=='-1'&&(!o['port-range']||o['port-range'].From==null)) E('MissingParameter','The request must contain the parameter portRange');
  return {naclId:o['network-acl-id'],no:o['rule-number'],egress:!!o.egress,proto,from:+(o['port-range']?.From??0),to:+(o['port-range']?.To??65535),cidrBlock:o['cidr-block'],action:String(o['rule-action']).toLowerCase(),replace}; };
def('ec2','create-network-acl-entry',NE,(w,o)=>{ ops.naclEntry(w,neArgs(o,false)); });
def('ec2','replace-network-acl-entry',NE,(w,o)=>{ ops.naclEntry(w,neArgs(o,true)); });
def('ec2','delete-network-acl-entry',{'network-acl-id':'s!','rule-number':'n!',ingress:'b',egress:'b'},(w,o)=>{ if(!!o.ingress===!!o.egress) CliErr('aws: error: --ingress か --egress のどちらか一方を指定してください'); ops.deleteNaclEntry(w,{naclId:o['network-acl-id'],no:o['rule-number'],egress:!!o.egress}); });
def('ec2','replace-network-acl-association',{'association-id':'s!','network-acl-id':'s!'},(w,o)=>({NewAssociationId:ops.replaceNaclAssoc(w,{assocId:o['association-id'],naclId:o['network-acl-id']}).id}));
def('ec2','run-instances',{'image-id':'s!','instance-type':'s','subnet-id':'s','security-group-ids':'l',count:'n','associate-public-ip-address':'b','iam-instance-profile':'sh','key-name':'s',...TAGS},(w,o)=>{
  const n=o.count||1; const made=[];
  for(let k=0;k<n;k++) made.push(ops.runInstance(w,{subnetId:o['subnet-id'],sgIds:o['security-group-ids']||[],ami:o['image-id'],type:o['instance-type']||'m1.small',publicIp:o['associate-public-ip-address'],profile:o['iam-instance-profile']?.Name||null,name:nameFromTags(o,'instance')}));
  return {Groups:[],Instances:made.map(i=>({...instJ(w,i),State:{Code:0,Name:'pending'},PublicIpAddress:undefined})),OwnerId:ACCOUNT,ReservationId:nid(w,'r')}; });
def('ec2','describe-instances',{'instance-ids':'l',filters:'shl'},(w,o)=>({Reservations:filt(o,w.instances.filter(i=>!o['instance-ids']||o['instance-ids'].includes(i.id)),(i,n)=>n==='subnet-id'?i.subnet:n==='vpc-id'?i.vpc:n==='instance-state-name'?i.state:tagF(i,n)).map(i=>({Instances:[instJ(w,i)],OwnerId:ACCOUNT}))}));
def('ec2','terminate-instances',{'instance-ids':'l!'},(w,o)=>({TerminatingInstances:ops.terminate(w,{ids:o['instance-ids']}).map(x=>({InstanceId:x.id,CurrentState:{Code:32,Name:'shutting-down'},PreviousState:{Code:16,Name:x.prev}}))}));
def('ec2','modify-instance-attribute',{'instance-id':'s!',groups:'l'},(w,o)=>{ if(!o.groups) CliErr('aws: error: このドリルで変更できるのは --groups（SG の付け替え）だけです'); ops.setInstanceSgs(w,{instanceId:o['instance-id'],groups:o.groups}); });
def('ec2','associate-iam-instance-profile',{'instance-id':'s!','iam-instance-profile':'sh!'},(w,o)=>{ const a=ops.associateProfile(w,{instanceId:o['instance-id'],profile:o['iam-instance-profile'].Name||o['iam-instance-profile'].Arn?.split('/').pop()});
  return {IamInstanceProfileAssociation:{AssociationId:a.id,InstanceId:a.inst,IamInstanceProfile:{Arn:`arn:aws:iam::${ACCOUNT}:instance-profile/${a.profile}`},State:'associating'}}; });
def('ec2','create-vpc-endpoint',{'vpc-id':'s!','service-name':'s!','vpc-endpoint-type':'s','route-table-ids':'l','subnet-ids':'l','security-group-ids':'l','private-dns-enabled':'b',...TAGS},(w,o)=>({VpcEndpoint:epJ(w,ops.createEndpoint(w,{vpcId:o['vpc-id'],service:o['service-name'],type:o['vpc-endpoint-type']||'Gateway',rtIds:o['route-table-ids']||[],subnetIds:o['subnet-ids']||[],sgIds:o['security-group-ids']||[],privateDns:o['private-dns-enabled'],name:nameFromTags(o,'vpc-endpoint')}))}));
def('ec2','describe-vpc-endpoints',{'vpc-endpoint-ids':'l',filters:'shl'},(w,o)=>({VpcEndpoints:w.endpoints.map(e=>epJ(w,e))}));
def('ec2','describe-prefix-lists',{},(w)=>({PrefixLists:[...new Map(w.endpoints.filter(e=>e.pl).map(e=>[e.pl,{PrefixListId:e.pl,PrefixListName:e.service,Cidrs:[e.svc==='s3'?'52.219.0.0/20':'52.94.0.0/22']}])).values()]}));
def('ec2','create-vpc-peering-connection',{'vpc-id':'s!','peer-vpc-id':'s!',...TAGS},(w,o)=>({VpcPeeringConnection:{...pcxJ(w,ops.createPcx(w,{vpcId:o['vpc-id'],peerVpcId:o['peer-vpc-id'],name:nameFromTags(o,'vpc-peering-connection')})),Status:{Code:'initiating-request',Message:'Initiating Request to '+ACCOUNT}}}));
def('ec2','accept-vpc-peering-connection',{'vpc-peering-connection-id':'s!'},(w,o)=>({VpcPeeringConnection:pcxJ(w,ops.acceptPcx(w,{pcxId:o['vpc-peering-connection-id']}))}));
def('ec2','describe-vpc-peering-connections',{'vpc-peering-connection-ids':'l',filters:'shl'},(w)=>({VpcPeeringConnections:w.pcxs.map(p=>pcxJ(w,p))}));
def('ec2','create-launch-template',{'launch-template-name':'s!','launch-template-data':'sh!'},(w,o)=>{ const l=ops.createLt(w,{name:o['launch-template-name'],data:o['launch-template-data']}); return {LaunchTemplate:{LaunchTemplateId:l.id,LaunchTemplateName:l.name,DefaultVersionNumber:1,LatestVersionNumber:1}}; });
def('ec2','describe-launch-templates',{},(w)=>({LaunchTemplates:w.lts.map(l=>({LaunchTemplateId:l.id,LaunchTemplateName:l.name,DefaultVersionNumber:1,LatestVersionNumber:1}))}));
def('ec2','create-tags',{resources:'l!',tags:'shl!'},(w,o)=>{ const nm=arr(o.tags).find(t=>t.Key==='Name')?.Value; if(nm==null) return;
  for(const id of o.resources){ const x=[w.vpcs,w.subnets,w.igws,w.rts,w.nacls,w.instances,w.nats,w.endpoints,w.pcxs,w.eips].map(a=>find(a,id)).find(Boolean); const g=find(w.sgs,id);
    if(g) g.tagName=nm; else if(x) x.name=nm; else E('InvalidID',`The ID '${id}' is not valid`); } });
def('ec2','describe-availability-zones',{},(w)=>({AvailabilityZones:AZS.map(z=>({State:isDown(w,z)?'impaired':'available',RegionName:REGION,ZoneName:z,ZoneId:'apne1-az'+({a:4,c:1,d:2}[azShort(z)])}))}));
/* --- elbv2 --- */
def('elbv2','create-load-balancer',{name:'s!',subnets:'l!','security-groups':'l',scheme:'s',type:'s'},(w,o)=>({LoadBalancers:[lbJ(w,ops.createLb(w,{name:o.name,subnetIds:o.subnets,sgIds:o['security-groups']||[],scheme:o.scheme||'internet-facing',type:o.type||'application'}))]}));
def('elbv2','describe-load-balancers',{names:'l','load-balancer-arns':'l'},(w,o)=>({LoadBalancers:w.lbs.filter(l=>(!o.names||o.names.includes(l.name))&&(!o['load-balancer-arns']||o['load-balancer-arns'].includes(l.arn))).map(l=>lbJ(w,l))}));
def('elbv2','set-subnets',{'load-balancer-arn':'s!',subnets:'l!'},(w,o)=>{ ops.setLbSubnets(w,{lbArn:o['load-balancer-arn'],subnetIds:o.subnets}); const l=ops.getLb(w,o['load-balancer-arn']); return {AvailabilityZones:lbJ(w,l).AvailabilityZones}; });
def('elbv2','create-target-group',{name:'s!',protocol:'s',port:'n','vpc-id':'s','target-type':'s'},(w,o)=>{ if(o['target-type']&&o['target-type']!=='instance') CliErr('このドリルで扱うターゲットの種類は instance だけです');
  if(o.port==null||!o['vpc-id']) E('ValidationError','A port and VPC ID must be specified for target type instance');
  return {TargetGroups:[tgJ(ops.createTg(w,{name:o.name,proto:o.protocol||'HTTP',port:o.port,vpcId:o['vpc-id']}))]}; });
def('elbv2','describe-target-groups',{names:'l'},(w,o)=>({TargetGroups:w.tgs.filter(t=>!o.names||o.names.includes(t.name)).map(tgJ)}));
def('elbv2','register-targets',{'target-group-arn':'s!',targets:'shl!'},(w,o)=>{ ops.registerTargets(w,{tgArn:o['target-group-arn'],ids:o.targets.map(t=>t.Id)}); });
def('elbv2','create-listener',{'load-balancer-arn':'s!',protocol:'s',port:'n!','default-actions':'shl!'},(w,o)=>{
  const a=o['default-actions'][0]||{}; if(a.Type!=='forward'||!a.TargetGroupArn) CliErr('このドリルで扱うアクションは Type=forward,TargetGroupArn=... だけです');
  const x=ops.createListener(w,{lbArn:o['load-balancer-arn'],proto:o.protocol||'HTTP',port:o.port,tgArn:a.TargetGroupArn});
  return {Listeners:[{ListenerArn:x.arn,LoadBalancerArn:x.lb,Port:x.port,Protocol:x.proto,DefaultActions:[{Type:'forward',TargetGroupArn:x.tg}]}]}; });
def('elbv2','describe-listeners',{'load-balancer-arn':'s!'},(w,o)=>{ const l=ops.getLb(w,o['load-balancer-arn']); return {Listeners:w.listeners.filter(x=>x.lb===l.arn).map(x=>({ListenerArn:x.arn,LoadBalancerArn:x.lb,Port:x.port,Protocol:x.proto,DefaultActions:[{Type:'forward',TargetGroupArn:x.tg}]}))}; });
def('elbv2','describe-target-health',{'target-group-arn':'s!'},(w,o)=>{
  const t=ops.getTg(w,o['target-group-arn']); const lis=w.listeners.find(x=>x.tg===t.arn); const l=lis&&w.lbs.find(x=>x.arn===lis.lb);
  const hs=l?targetHealth(w,l,t):tgMembers(w,t).map(m=>({m,state:'unused',reason:'Target.NotInUse',desc:'Target group is not configured to receive traffic from the load balancer'}));
  return {TargetHealthDescriptions:hs.map(h=>({Target:{Id:h.m.inst?.id||'(new)',Port:t.port},HealthCheckPort:String(t.port),TargetHealth:{State:h.state,...(h.reason?{Reason:h.reason,Description:h.desc}:{})}}))}; });
/* --- autoscaling --- */
const ltName=o=>{ const x=o['launch-template']; return x?.LaunchTemplateName||x?.LaunchTemplateId; };
def('autoscaling','create-auto-scaling-group',{'auto-scaling-group-name':'s!','launch-template':'sh','min-size':'n!','max-size':'n!','desired-capacity':'n','vpc-zone-identifier':'s','target-group-arns':'l'},(w,o)=>{
  if(!o['launch-template']) E('ValidationError','Valid requests must contain either LaunchTemplate, LaunchConfigurationName, InstanceId or MixedInstancesPolicy parameter.');
  if(!o['vpc-zone-identifier']) E('ValidationError','No default VPC. Specify subnets with --vpc-zone-identifier.');
  ops.createAsg(w,{name:o['auto-scaling-group-name'],lt:ltName(o),min:o['min-size'],max:o['max-size'],desired:o['desired-capacity'],subnetIds:o['vpc-zone-identifier'].split(',').map(s=>s.trim()).filter(Boolean),tgArns:o['target-group-arns']||[]}); });
def('autoscaling','update-auto-scaling-group',{'auto-scaling-group-name':'s!','min-size':'n','max-size':'n','desired-capacity':'n','vpc-zone-identifier':'s'},(w,o)=>{
  ops.updateAsg(w,{name:o['auto-scaling-group-name'],min:o['min-size'],max:o['max-size'],desired:o['desired-capacity'],subnetIds:o['vpc-zone-identifier']?.split(',').map(s=>s.trim()).filter(Boolean)}); });
def('autoscaling','attach-load-balancer-target-groups',{'auto-scaling-group-name':'s!','target-group-arns':'l!'},(w,o)=>{ ops.attachAsgTg(w,{name:o['auto-scaling-group-name'],tgArns:o['target-group-arns']}); });
def('autoscaling','describe-auto-scaling-groups',{'auto-scaling-group-names':'l'},(w,o)=>({AutoScalingGroups:w.asgs.filter(g=>!o['auto-scaling-group-names']||o['auto-scaling-group-names'].includes(g.name)).map(g=>asgJ(w,g))}));
/* --- rds --- */
def('rds','create-db-subnet-group',{'db-subnet-group-name':'s!','db-subnet-group-description':'s!','subnet-ids':'l!'},(w,o)=>{ const d=ops.createDbsg(w,{name:o['db-subnet-group-name'],desc:o['db-subnet-group-description'],subnetIds:o['subnet-ids']});
  return {DBSubnetGroup:{DBSubnetGroupName:d.name,DBSubnetGroupDescription:d.desc,VpcId:d.vpc,SubnetGroupStatus:'Complete',Subnets:d.subnets.map(id=>({SubnetIdentifier:id,SubnetAvailabilityZone:{Name:find(w.subnets,id).az},SubnetStatus:'Active'}))}}; });
def('rds','create-db-instance',{'db-instance-identifier':'s!','engine':'s!','db-instance-class':'s!','allocated-storage':'n','master-username':'s','master-user-password':'s','db-subnet-group-name':'s','vpc-security-group-ids':'l','multi-az':'b','availability-zone':'s','publicly-accessible':'b'},(w,o)=>{
  if(o['publicly-accessible']) CliErr('このドリルでは公開の DB（--publicly-accessible）は扱いません');
  if(o['multi-az']&&o['availability-zone']) E('InvalidParameterCombination','Requesting a specific availability zone is not valid for Multi-AZ instances.');
  const d=ops.createDb(w,{id:o['db-instance-identifier'],engine:o.engine,cls:o['db-instance-class'],storage:o['allocated-storage'],user:o['master-username'],password:o['master-user-password'],dbsg:o['db-subnet-group-name'],vsgs:o['vpc-security-group-ids']||[],multiAz:!!o['multi-az'],az:o['availability-zone']});
  return {DBInstance:{...dbJ(w,d),DBInstanceStatus:'creating',Endpoint:undefined}}; });
def('rds','modify-db-instance',{'db-instance-identifier':'s!','multi-az':'b','apply-immediately':'b','vpc-security-group-ids':'l','backup-retention-period':'n'},(w,o)=>{
  const d=ops.modifyDb(w,{id:o['db-instance-identifier'],multiAz:o['multi-az'],applyNow:!!o['apply-immediately'],vsgs:o['vpc-security-group-ids'],backup:o['backup-retention-period']});
  return {DBInstance:{...dbJ(w,d),DBInstanceStatus:o['apply-immediately']&&o['multi-az']!=null?'modifying':'available'}}; });
def('rds','reboot-db-instance',{'db-instance-identifier':'s!','force-failover':'b'},(w,o)=>{ const d=o['force-failover']?ops.failover(w,{id:o['db-instance-identifier']}):ops.getDb(w,o['db-instance-identifier']); return {DBInstance:{...dbJ(w,d),DBInstanceStatus:'rebooting'}}; });
def('rds','create-db-instance-read-replica',{'db-instance-identifier':'s!','source-db-instance-identifier':'s!','availability-zone':'s','db-instance-class':'s'},(w,o)=>{
  const d=ops.createReplica(w,{id:o['db-instance-identifier'],source:o['source-db-instance-identifier'],az:o['availability-zone']}); return {DBInstance:{...dbJ(w,d),DBInstanceStatus:'creating',Endpoint:undefined}}; });
def('rds','describe-db-instances',{'db-instance-identifier':'s'},(w,o)=>({DBInstances:(o['db-instance-identifier']?[ops.getDb(w,o['db-instance-identifier'])]:w.dbs).map(d=>dbJ(w,d))}));
def('rds','describe-db-subnet-groups',{},(w)=>({DBSubnetGroups:w.dbsgs.map(d=>({DBSubnetGroupName:d.name,VpcId:d.vpc,Subnets:d.subnets.map(id=>({SubnetIdentifier:id,SubnetAvailabilityZone:{Name:find(w.subnets,id).az}}))}))}));
/* --- s3api --- */
def('s3api','create-bucket',{bucket:'s!','create-bucket-configuration':'sh'},(w,o)=>{ const b=ops.createBucket(w,{bucket:o.bucket,location:o['create-bucket-configuration']?.LocationConstraint}); return {Location:`http://${b.name}.s3.amazonaws.com/`}; });
def('s3api','list-buckets',{},(w)=>({Buckets:w.buckets.map(b=>({Name:b.name,CreationDate:'2026-12-01T00:00:00+00:00'})),Owner:{ID:'a1b2c3'}}));
def('s3api','put-bucket-policy',{bucket:'s!',policy:'j!'},(w,o)=>{ ops.putBucketPolicy(w,{bucket:o.bucket,policy:o.policy}); });
def('s3api','get-bucket-policy',{bucket:'s!'},(w,o)=>{ const b=ops.getBucket(w,o.bucket); if(!b.policy) E('NoSuchBucketPolicy','The bucket policy does not exist'); return {Policy:b.policy}; });
def('s3api','delete-bucket-policy',{bucket:'s!'},(w,o)=>{ ops.getBucket(w,o.bucket).policy=null; });
def('s3api','put-public-access-block',{bucket:'s!','public-access-block-configuration':'sh!'},(w,o)=>{ ops.putBpa(w,{bucket:o.bucket,cfg:o['public-access-block-configuration']}); });
def('s3api','get-public-access-block',{bucket:'s!'},(w,o)=>({PublicAccessBlockConfiguration:{...ops.getBucket(w,o.bucket).bpa}}));
def('s3api','put-bucket-versioning',{bucket:'s!','versioning-configuration':'sh!'},(w,o)=>{ ops.putVersioning(w,{bucket:o.bucket,status:o['versioning-configuration'].Status}); });
def('s3api','get-bucket-versioning',{bucket:'s!'},(w,o)=>{ const b=ops.getBucket(w,o.bucket); return b.versioning?{Status:b.versioning}:undefined; });
/* --- iam --- */
def('iam','create-role',{'role-name':'s!','assume-role-policy-document':'j!'},(w,o)=>{ const r=ops.createRole(w,{name:o['role-name'],trust:o['assume-role-policy-document']}); return {Role:{Path:'/',RoleName:r.name,RoleId:'AROA'+hex(w).toUpperCase(),Arn:r.arn,AssumeRolePolicyDocument:r.trust}}; });
def('iam','get-role',{'role-name':'s!'},(w,o)=>{ const r=ops.getRole(w,o['role-name']); return {Role:{Path:'/',RoleName:r.name,Arn:r.arn,AssumeRolePolicyDocument:r.trust}}; });
def('iam','list-roles',{},(w)=>({Roles:w.roles.map(r=>({RoleName:r.name,Arn:r.arn}))}));
def('iam','attach-role-policy',{'role-name':'s!','policy-arn':'s!'},(w,o)=>{ ops.attachRolePolicy(w,{role:o['role-name'],arn:o['policy-arn']}); });
def('iam','detach-role-policy',{'role-name':'s!','policy-arn':'s!'},(w,o)=>{ ops.detachRolePolicy(w,{role:o['role-name'],arn:o['policy-arn']}); });
def('iam','put-role-policy',{'role-name':'s!','policy-name':'s!','policy-document':'j!'},(w,o)=>{ ops.putRolePolicy(w,{role:o['role-name'],name:o['policy-name'],doc:o['policy-document']}); });
def('iam','list-attached-role-policies',{'role-name':'s!'},(w,o)=>({AttachedPolicies:ops.getRole(w,o['role-name']).attached.map(a=>({PolicyName:a.split('/').pop(),PolicyArn:a}))}));
def('iam','create-instance-profile',{'instance-profile-name':'s!'},(w,o)=>{ const p=ops.createProfile(w,{name:o['instance-profile-name']}); return {InstanceProfile:{Path:'/',InstanceProfileName:p.name,Arn:p.arn,Roles:[]}}; });
def('iam','add-role-to-instance-profile',{'instance-profile-name':'s!','role-name':'s!'},(w,o)=>{ ops.addRoleToProfile(w,{profile:o['instance-profile-name'],role:o['role-name']}); });
def('iam','list-instance-profiles',{},(w)=>({InstanceProfiles:w.profiles.map(p=>({InstanceProfileName:p.name,Arn:p.arn,Roles:p.roles.map(r=>({RoleName:r,Arn:`arn:aws:iam::${ACCOUNT}:role/${r}`}))}))}));
def('sts','get-caller-identity',{},()=>({UserId:'AIDA0EXAMPLE0ADMIN',Account:ACCOUNT,Arn:`arn:aws:iam::${ACCOUNT}:user/admin`}));

const opName=(svc,cmd)=>cmd.split('-').map(x=>x==='db'?'DB':x==='vpc'&&svc==='rds'?'VPC':x[0].toUpperCase()+x.slice(1)).join('');
const HELP=`このドリルの端末で使えるもの（実物の AWS CLI の一部だけを模擬しています）

  aws <サービス> <操作> --オプション 値 ...
      サービス: ${Object.keys(C).join(' / ')}
      操作の一覧: aws <サービス> help
  trace <送信元> <宛先> [ポート]   ドリル独自のコマンド。通信が届くかを 1 段ずつ調べる
      送信元: EC2 の ID か Name / internet / internet:<IP>
      宛先:   EC2 / internet / ロードバランサー名 / DB 名 / s3://バケット/キー / サービス名（sqs など）
      例: trace app1 internet 443    trace internet web-alb 80    trace app1 s3://reports-0a1b/2026-12.csv
      S3 では --action s3:PutObject のように操作も選べます
  clear   画面を消す
  Tab で補完（コマンド、オプション、リソースの ID）。↑↓ で履歴。`;

function runCli(w,line){
  const t=tokenize(line); if(t.err) return {err:t.err};
  const tk=t.tokens; if(!tk.length) return {out:''};
  if(tk[0]==='help') return {out:HELP};
  if(tk[0]==='trace'){
    const pos=[], o={};
    for(let i=1;i<tk.length;i++){ if(tk[i]==='--action') o.action=tk[++i]; else pos.push(tk[i]); }
    if(pos.length<2) return {err:'使い方: trace <送信元> <宛先> [ポート]   例: trace app1 internet 443'};
    const port=pos[2]!=null?Number(pos[2]):null; if(pos[2]!=null&&!(port>=1&&port<=65535)) return {err:`ポート番号が正しくありません: ${pos[2]}`};
    const tr=trace(w,pos[0],pos[1],port,o); return {trace:tr};
  }
  if(tk[0]!=='aws') return {err:`${tk[0]}: command not found（help で使えるコマンドを表示）`};
  const svc=tk[1], cmd=tk[2];
  if(!svc||svc==='help') return {out:HELP};
  if(!C[svc]) return {err:`usage: aws [options] <command> <subcommand> [<subcommand> ...] [parameters]\naws: error: argument command: Invalid choice: '${svc}'\n（このドリルで使えるサービス: ${Object.keys(C).join(', ')}）`};
  if(!cmd||cmd==='help') return {out:`aws ${svc} で使える操作（このドリルで模擬しているもの）:\n  `+Object.keys(C[svc]).join('\n  ')};
  const c=C[svc][cmd];
  if(!c) return {err:`usage: aws [options] <command> <subcommand> [<subcommand> ...] [parameters]\naws: error: argument operation: Invalid choice: '${cmd}'\n（aws ${svc} help で、このドリルで使える操作を表示）`};
  const snapshot=JSON.stringify(w);
  try{
    if(tk.includes('help')) return {out:`aws ${svc} ${cmd} のオプション:\n  `+Object.entries(c.spec).map(([k,t])=>`--${k}${t.endsWith('!')?'（必須）':''}`).join('\n  ')};
    const o=parseOpts(tk.slice(3),c.spec);
    const r=c.run(w,o);
    return {out:r===undefined?'':j(r),ok:true,cmd:`${svc} ${cmd}`};
  }catch(e){
    Object.assign(w,JSON.parse(snapshot));      // 途中で失敗したら状態を戻す
    if(e instanceof AwsErr) return {err:`An error occurred (${e.code}) when calling the ${opName(svc,cmd)} operation: ${e.message}`};
    if(e.cli) return {err:e.message.replace(/^\n/,'')};
    if(e instanceof SyntaxError) return {err:`Error parsing parameter: Invalid JSON: ${e.message}`};
    throw e;
  }
}

/* ---------- 補完 ---------- */
function idsFor(w,opt){
  const L=(arr,f=x=>x.id)=>arr.map(x=>({v:f(x),d:x.name||x.tagName||''}));
  const o=opt.replace(/^--/,'');
  if(/^(vpc-id|peer-vpc-id)$/.test(o)) return L(w.vpcs);
  if(/subnet-ids?$|^subnets$/.test(o)) return L(w.subnets);
  if(o==='vpc-zone-identifier') return L(w.subnets);
  if(/^(group-id|security-group-ids|source-group|groups|vpc-security-group-ids|security-groups|group-ids)$/.test(o)) return w.sgs.map(g=>({v:g.id,d:g.name}));
  if(/route-table-ids?$/.test(o)) return L(w.rts);
  if(o==='internet-gateway-id'||o==='gateway-id') return L(w.igws);
  if(o==='nat-gateway-id') return L(w.nats.filter(n=>n.state!=='deleted'));
  if(o==='allocation-id') return w.eips.map(e=>({v:e.id,d:e.ip}));
  if(/instance-ids?$|^resources$/.test(o)) return L(w.instances.filter(i=>i.state!=='terminated'));
  if(o==='network-acl-id') return L(w.nacls);
  if(o==='association-id') return [...w.rts.flatMap(r=>r.assocs.map(a=>({v:a.id,d:nameOf(find(w.subnets,a.subnet))+'（ルートテーブル）'}))),...w.nacls.flatMap(n=>n.assocs.map(a=>({v:a.id,d:nameOf(find(w.subnets,a.subnet))+'（NACL）'})))];
  if(o==='vpc-peering-connection-id') return L(w.pcxs);
  if(/target-group-arns?$/.test(o)) return w.tgs.map(t=>({v:t.arn,d:t.name}));
  if(o==='load-balancer-arn') return w.lbs.map(l=>({v:l.arn,d:l.name}));
  if(o==='db-subnet-group-name') return w.dbsgs.map(d=>({v:d.name,d:''}));
  if(/db-instance-identifier$/.test(o)) return w.dbs.map(d=>({v:d.id,d:''}));
  if(o==='bucket') return w.buckets.map(b=>({v:b.name,d:''}));
  if(o==='role-name') return w.roles.map(r=>({v:r.name,d:''}));
  if(o==='instance-profile-name') return w.profiles.map(p=>({v:p.name,d:''}));
  if(o==='availability-zone') return AZS.map(v=>({v,d:''}));
  if(o==='policy-arn') return Object.keys(MANAGED).map(v=>({v,d:''}));
  if(o==='service-name') return SVC_NAMES.map(s=>({v:`com.amazonaws.${REGION}.${s}`,d:''}));
  if(o==='protocol') return ['tcp','udp','icmp','-1'].map(v=>({v,d:''}));
  if(o==='rule-action') return ['allow','deny'].map(v=>({v,d:''}));
  if(o==='engine') return ['mysql','postgres','mariadb'].map(v=>({v,d:''}));
  if(o==='scheme') return ['internet-facing','internal'].map(v=>({v,d:''}));
  if(o==='vpc-endpoint-type') return ['Gateway','Interface'].map(v=>({v,d:''}));
  if(o==='iam-instance-profile') return w.profiles.map(p=>({v:`Name=${p.name}`,d:''}));
  if(o==='launch-template') return w.lts.map(l=>({v:`LaunchTemplateName=${l.name}`,d:''}));
  return [];
}
function traceTargets(w){
  return [{v:'internet',d:''},...w.instances.filter(i=>i.state!=='terminated').map(i=>({v:i.name&&!w.instances.some(x=>x!==i&&x.state!=='terminated'&&x.name===i.name)?i.name:i.id,d:i.name?i.id:''})),
    ...w.lbs.map(l=>({v:l.name,d:'ロードバランサー'})),...w.dbs.map(d=>({v:d.id,d:'RDS'})),...w.buckets.map(b=>({v:`s3://${b.name}/`,d:'S3'})),...SVC_NAMES.map(s=>({v:s,d:'AWS サービス'}))];
}
/* 返り値：{from: 置き換え開始位置, items:[{v,d}]} */
function complete(w,line){
  const m=/(\S*)$/.exec(line); const cur=m[1], from=line.length-cur.length;
  const tk=tokenize(line.slice(0,from)).tokens||[];
  const pick=list=>({from,items:list.filter(x=>x.v.startsWith(cur))});
  if(tk.length===0) return pick(['aws','trace','help','clear'].map(v=>({v,d:''})));
  if(tk[0]==='trace'){ if(tk.length<=2) return pick(traceTargets(w)); return pick(tk.length===3?['22','80','443','3306','5432'].map(v=>({v,d:''})):[]); }
  if(tk[0]!=='aws') return {from,items:[]};
  if(tk.length===1) return pick(Object.keys(C).map(v=>({v,d:''})));
  const svc=C[tk[1]]; if(!svc) return {from,items:[]};
  if(tk.length===2) return pick(Object.keys(svc).map(v=>({v,d:''})));
  const c=svc[tk[2]]; if(!c) return {from,items:[]};
  if(cur.startsWith('--')||cur==='') {
    const last=tk[tk.length-1];
    if(cur===''&&last?.startsWith('--')&&c.spec[last.slice(2)]&&!c.spec[last.slice(2)].startsWith('b')) return pick(idsFor(w,last));
    if(cur===''&&last&&!last.startsWith('--')){ const prev=[...tk].reverse().find(x=>x.startsWith('--')); if(prev&&/ids$|^--subnets$|^--groups$|^--security-groups$|^--target-group-arns$/.test(prev)) return pick([...idsFor(w,prev).filter(x=>!tk.includes(x.v)),...unusedOpts(c,tk)]); }
    return pick(unusedOpts(c,tk));
  }
  const prev=[...tk].reverse().find(x=>x.startsWith('--'));
  return prev?pick(idsFor(w,prev)):{from,items:[]};
}
const unusedOpts=(c,tk)=>Object.keys(c.spec).filter(k=>!tk.includes('--'+k)).map(k=>({v:'--'+k,d:c.spec[k].endsWith('!')?'必須':''}));

return {AZS,REGION,ACCOUNT,NET_HOST,NET_CLIENT,newWorld,clone,ops,trace,runCli,complete,evalPolicy,validatePolicy,isPublicPolicy,rolePolicies,MANAGED,
  rtOfSubnet,naclOfSubnet,igwOfVpc,tgMembers,targetHealth,asgNodes,lbNodes,find,byName,cidr,ipIn,freeIps,routeState,tokenize,shorthand,SVC_NAMES,COMMANDS:C};
})();
if(typeof module!=='undefined') module.exports=SAA;
