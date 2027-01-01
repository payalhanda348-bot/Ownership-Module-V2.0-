(function(){
'use strict';
const E=ethers,$=id=>document.getElementById(id);
const ABI=window.__ABI;
const AMOY={id:80002,hex:'0x13882',rpc:'https://polygon-amoy-bor-rpc.publicnode.com',explorer:'https://amoy.polygonscan.com'};
const S={cfg:{},prov:null,signer:null,acct:null,chainId:null,c:{},id:null,tok:null,req:null,tab:'connect'};
const coder=E.AbiCoder.defaultAbiCoder(),ZH=E.ZeroHash,ZA=E.ZeroAddress;
const esc=s=>String(s==null?'':s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const short=a=>a?a.slice(0,6)+'…'+a.slice(-4):'';
const hsh=s=>s&&s.trim()?E.id(s.trim()):ZH;
const KNOWN=['display','use in an app','list for sale','manage','vote in governance','claim airdrops','operate the asset','grant licences','collect royalties','Worldwide'];
const scopeName=x=>KNOWN.find(k=>E.id(k)===x)||('fingerprint '+x.slice(0,10)+'…');
const KINDS=['KYC Provider','Notary','ARCOS Minter Check','Gallery or Appraiser','Inspector','Auditor','Technical Auditor','Game Studio','Law Firm','IP Registry','self'];
const kindName=x=>KINDS.find(k=>E.id(k)===x)||short(x);
const SUBJ=['Owner','Token','Asset','Rights claim'];
const RIGHTS=['Copyright','Trademark','Patent','Design'];
const HOLDS=['Succession','Dispute'];
const fmtT=t=>new Date(Number(t)*1000).toLocaleString();
const pct=b=>(Number(b)/100).toString().replace(/\.0+$/,'')+'%';
const keyAddr=a=>E.zeroPadValue(a,32), keyId=i=>E.zeroPadValue(E.toBeHex(i),32);
const names=()=>{try{return JSON.parse(localStorage.getItem('arcos.names')||'{}')}catch{return{}}};
const setName=(id,n)=>{const m=names();m[S.cfg.ownership+':'+id]=n;localStorage.setItem('arcos.names',JSON.stringify(m))};
const getName=id=>names()[S.cfg.ownership+':'+id]||'';
const isAddr=x=>{try{return E.isAddress(x)}catch{return false}};
const A_=(x,l)=>{if(!isAddr(x))throw new Error((l||'This field')+' must be a wallet address starting with 0x.');return E.getAddress(x)};
const same=(a,b)=>a&&b&&a.toLowerCase()===b.toLowerCase();

/* ---------- notices ---------- */
function toast(msg,kind,hash){
  const d=document.createElement('div');d.className='note '+(kind||'');
  d.innerHTML=esc(msg)+(hash?'<a target="_blank" rel="noopener" href="'+esc(S.cfg.explorer||AMOY.explorer)+'/tx/'+esc(hash)+'">View the transaction</a>':'');
  $('toast').appendChild(d);if(kind!=='err'&&kind!=='busy')setTimeout(()=>d.remove(),7000);
  d.addEventListener('click',()=>d.remove());return d;
}
function explain(e){
  const R=e&&e.revert;
  const f=(n,a)=>{
    if(n==='NotAllowed')return a[0];
    if(n==='StaleVersion'){return 'Out of date: '+['ownership','agreements','rights'][Number(a[0])]+' moved from version '+a[1]+' to '+a[2]+' while you were working. Reload the token and try again.'}
    if(n==='NotAuthorized')return 'The approvals hold '+pct(a[1])+' of the ownership. More than '+pct(a[0])+' is needed.';
    if(n==='IsSuspended')return 'This token is suspended: a verification is missing, or a hold is in force.';
    if(n==='WrongStage')return 'The token is not at a stage that allows this change.';
    if(n==='InvariantBroken')return 'That change would break a rule: '+a[0]+'.';
    return n+(a&&a.length?': '+a.join(', '):'');
  };
  if(R&&R.name)return f(R.name,R.args||[]);
  const data=e&&(e.data||(e.error&&e.error.data)||(e.info&&e.info.error&&e.info.error.data));
  if(typeof data==='string'&&data.startsWith('0x')){for(const c of Object.values(S.c)){try{const p=c.interface.parseError(data);if(p)return f(p.name,[...p.args])}catch{}}}
  if(e&&(e.code==='ACTION_REJECTED'||e.code===4001))return 'You rejected the request in your wallet.';
  return (e&&(e.shortMessage||e.message))||String(e);
}
async function send(label,fn){
  const w=toast(label+': waiting for your wallet…','busy');
  try{const t=await fn();w.querySelector&&(w.textContent=label+': sent, waiting for confirmation…');const r=await t.wait();w.remove();toast(label+': confirmed.','',r.hash);await refreshAll();return r}
  catch(e){w.remove();toast(label+' failed. '+explain(e),'err');return null}
}
async function ov(){
  if(!S.signer||S.chainId!==80002)return {};
  try{const f=await S.signer.provider.getFeeData(),g=10n**9n,tip=f.maxPriorityFeePerGas&&f.maxPriorityFeePerGas>30n*g?f.maxPriorityFeePerGas:30n*g;
    return {maxPriorityFeePerGas:tip,maxFeePerGas:f.maxFeePerGas&&f.maxFeePerGas>tip*2n?f.maxFeePerGas:tip*2n}}catch{return {}}
}
const now=async()=>(await S.prov.getBlock('latest')).timestamp;
const needWallet=()=>{if(!S.signer){toast('Connect your wallet first.','err');return false}if(S.cfg.chainId&&S.chainId!==Number(S.cfg.chainId)){toast('Your wallet is on the wrong network. Use the switch button at the top.','err');return false}return true};

/* ---------- config, wallet, contracts ---------- */
function loadCfg(){
  let st={};try{st=JSON.parse(localStorage.getItem('arcos.cfg')||'{}')}catch{}
  S.cfg=Object.assign({rpc:AMOY.rpc,chainId:AMOY.id,explorer:AMOY.explorer,firstBlock:0},window.ARCOS_DEPLOYMENT||{},st);
}
async function setup(){
  const c=S.cfg;
  if(!S.signer){S.readProv=c.rpc?new E.JsonRpcProvider(c.rpc,c.chainId?Number(c.chainId):undefined,{staticNetwork:true}):null;S.prov=S.readProv}
  else S.prov=S.signer.provider;
  const run=S.signer||S.prov;S.c={};
  const map={ver:'verification',core:'ownership',ag:'agreements',rt:'rights',set:'settlement',ext:'extension'};
  for(const k in map){if(isAddr(c[map[k]])&&run)S.c[k]=new E.Contract(c[map[k]],ABI[k],run)}
  if(isAddr(c.paymentToken)&&run)S.c.usd=new E.Contract(c.paymentToken,ABI.usd,run);
}
async function connect(){
  if(!window.ethereum){toast('No wallet found. Install a wallet such as MetaMask, or open this page inside a wallet browser.','err');return}
  try{
    const bp=new E.BrowserProvider(window.ethereum);await bp.send('eth_requestAccounts',[]);
    S.signer=await bp.getSigner();S.acct=await S.signer.getAddress();S.chainId=Number((await bp.getNetwork()).chainId);
    await setup();await refreshAll();
  }catch(e){toast('Could not connect. '+explain(e),'err')}
}
async function switchChain(){
  try{await window.ethereum.request({method:'wallet_switchEthereumChain',params:[{chainId:AMOY.hex}]})}
  catch(e){if(e&&(e.code===4902||/unrecognized|add/i.test(e.message||''))){
    try{await window.ethereum.request({method:'wallet_addEthereumChain',params:[{chainId:AMOY.hex,chainName:'Polygon Amoy',nativeCurrency:{name:'POL',symbol:'POL',decimals:18},rpcUrls:[AMOY.rpc],blockExplorerUrls:[AMOY.explorer]}]})}catch(e2){toast(explain(e2),'err')}
  }else toast(explain(e),'err')}
  await connect();
}

/* ---------- reading a token ---------- */
async function readToken(idIn){
  const {core,ag,rt,ver}=S.c;if(!core)throw new Error('Add the contract addresses on the Connect page first.');
  const id=BigInt(idIn);let holder;
  try{holder=await core.ownerOf(id)}catch{throw new Error('Token '+id+' does not exist on this deployment.')}
  const [stage,owners,th,vers,rules,asset,sale,tOk,aOk,rOk,held,attached,agN,wkN,nowT]=await Promise.all([
    (S.c.ext?S.c.ext.stage(id):"Minted"),core.getOwners(id),core.threshold(id),core.versions(id),core.RULES(),core.assetRefOf(id),core.lastSale(id),
    ver.tokenOk(id),ver.assetOk(id),ver.rightsOk(id),core.held(id),rt.attachedMode(id),ag.agreementCount(id),rt.workCount(id),now()]);
  const shares=await Promise.all(owners.map(o=>core.sharesOf(id,o)));
  const oOk=await Promise.all(owners.map(o=>ver.ownerOk(o)));
  const ags=[];for(let i=0;i<Number(agN);i++){const r=await ag.getAgreement(id,i);ags.push({i,g:r[0],live:r[1]})}
  const wks=[];for(let i=0;i<Number(wkN);i++){const r=await rt.getWork(id,i);wks.push({i,w:r[0],live:r[1]})}
  const rts=await Promise.all([0,1,2,3].map(async r=>({r,holder:await rt.holderOf(id,r),eff:await rt.isEffective(id,r),att:await rt.attachmentOf(id,r)})));
  let kind=0;try{if(S.c.ext)kind=Number(await S.c.ext.kindOf(id))}catch{}
  return {kind,id,holder,stage,owners:[...owners],shares:shares.map(x=>x),th:th[0],strict:th[1],v:[...vers],rules,asset,sale,tOk,aOk,rOk,held,attached,ags,wks,rts,oOk,now:nowT};
}
function drawTop(){
  $('acct-pill').textContent=S.acct?short(S.acct):'Not connected';
  const ok=S.chainId&&Number(S.cfg.chainId)===S.chainId;
  $('net-pill').textContent=S.chainId?(ok?(S.chainId===80002?'Polygon Amoy':'Chain '+S.chainId):'Wrong network, chain '+S.chainId):'No wallet';
  $('net-pill').className='pill '+(S.chainId?(ok?'ok':'bad'):'');
  $('top-connect').style.display=S.acct?'none':'';
  $('chain-banner').innerHTML=S.chainId&&!ok?'<div class="banner"><span>Your wallet is on chain '+S.chainId+'. This deployment is on chain '+esc(S.cfg.chainId)+'.</span><button class="btn small" data-do="switch">Switch network</button></div>':'';
}
async function drawConnect(){
  const c=S.cfg;
  for(const k of ['ownership','agreements','rights','verification','rpc','firstBlock','chainId']){const e=$('cfg-'+k);if(e&&document.activeElement!==e)e.value=c[k]==null?'':c[k]}
  let w='';
  if(S.acct){let bal='';try{bal=E.formatEther(await S.prov.getBalance(S.acct))}catch{}
    w='<dl class="kv"><dt>Address</dt><dd class="addr">'+esc(S.acct)+'</dd><dt>Balance</dt><dd>'+esc(bal?Number(bal).toFixed(4):'unknown')+' '+(S.chainId===80002?'POL':'')+'</dd></dl>'
     +(S.chainId===80002&&bal&&Number(bal)<0.05?'<p class="mute" style="margin-top:10px">Low on test coin. Get free POL at <a href="https://faucet.polygon.technology" target="_blank" rel="noopener">faucet.polygon.technology</a> and choose Polygon Amoy.</p>':'')}
  else w='<p class="mute">Not connected. You can still read tokens.</p><div class="btns"><button class="btn" data-do="connect">Connect wallet</button></div>';
  $('cn-wallet').innerHTML=w;
  let d='';
  if(S.c.core){
    const rows=[];
    for(const [k,l] of [['core','Ownership'],['ag','Agreements'],['rt','Rights'],['ver','Verification']]){
      let ok=false;try{ok=S.c[k]&&(await S.prov.getCode(await S.c[k].getAddress())).length>2}catch{}
      rows.push('<div class="row"><span>'+l+'</span><span class="pill '+(ok?'ok':'bad')+'">'+(ok?'Found':'Not found')+'</span></div>')}
    let extra='';try{const tm=await S.c.ver.testMode(),n=Number(await S.c.core.nextId())-1,mp=await S.c.core.maxPerWallet(),mt=await S.c.core.maxTokens();
      extra='<dl class="kv" style="margin-top:12px"><dt>Mode</dt><dd>'+(tm?'Test mode: anyone can verify themselves':'Strict mode: approved attesters only')+'</dd><dt>Tokens minted</dt><dd>'+n+(mt>0n?' of '+mt:'')+'</dd><dt>Per-wallet mint limit</dt><dd>'+(mp>0n?mp:'none')+'</dd><dt>Admin</dt><dd class="addr">'+esc(await S.c.ver.admin())+'</dd></dl>'}catch{}
    d=rows.join('')+extra;
  }else d='<p class="empty">No deployment loaded. Add the contract addresses below.</p>';
  $('cn-dep').innerHTML=d;
}
async function drawRecent(){
  try{const n=Number(await S.c.core.nextId())-1;const ids=[];for(let i=n;i>Math.max(0,n-10);i--)ids.push(i);
    const st=await Promise.all(ids.map(i=>S.c.ext.stage(i)));
    $('tk-recent').innerHTML=ids.length?ids.map((i,j)=>'<button class="chip" data-do="openid" data-i="'+i+'"><b>'+i+'</b>'+esc(getName(i)||st[j])+'</button>').join(''):'<span class="empty">No tokens yet. Mint one first.</span>'}catch{}
}
/* ---------- actions ---------- */
const scopeList=['display','use in an app','list for sale','manage','vote in governance','claim airdrops','operate the asset'];
const addrF=(id,l,o)=>Object.assign({id,l,p:'0x…'},o||{});
const bps=(p,min,max)=>{const n=Number(p);if(!(n>=min&&n<=max))throw new Error('Enter a percentage between '+min+' and '+max+'.');return Math.round(n*100)};
const untilTs=async d=>d===''||d==null?0:(await now())+Math.round(Number(d)*86400);
const daysF=(l)=>({id:'days',l:l||'Ends after (days)',p:'blank for no end date'});
const ACT={};
const add=(k,o)=>{ACT[k]=Object.assign({k,f:[]},o)};
add('activate',{g:'Ownership',t:'Activate the token',kind:'core',fn:'activate',types:[],args:()=>[],joint:1,d:'Starts the token. Agreements and rights can only be created after this. The token must be verified first.'});
add('share',{g:'Ownership',t:'Give part of my ownership',kind:'core',name:'shareOwnership',types:['address','address','uint16'],jointOnly:1,
  f:[addrF('from','From',{dyn:'acct'}),addrF('to','Receiver'),{id:'pct',l:'Percent to give',d:'10'}],args:f=>[A_(f.from,'From'),A_(f.to,'Receiver'),bps(f.pct,0.01,100)],needs:f=>[f.from,f.to],
  d:'Needs two signatures: the giver and the receiver. The receiver must be a verified owner. Nobody can move another owner’s share.'});
add('transfer',{g:'Ownership',t:'Transfer the whole token',kind:'core',fn:'transferToken',types:['address','bytes32'],joint:1,
  f:[addrF('to','New owner'),{id:'ref',l:'Sale or gift terms (optional)',p:'link or text, stored as a fingerprint'}],args:f=>[A_(f.to,'New owner'),hsh(f.ref)],d:'Only when one owner holds 100%. The new owner must be verified.'});
add('sell',{g:'Ownership',t:'Sell a shared token',kind:'core',name:'sellToken',types:['address','bytes32'],jointOnly:1,
  f:[addrF('to','Buyer'),{id:'ref',l:'Price agreement reference',p:'link or text, stored as a fingerprint'}],args:f=>{if(!f.ref)throw new Error('A sale needs a reference to its price agreement.');return [A_(f.to,'Buyer'),hsh(f.ref)]},needs:()=>S.tok.owners,
  d:'Needs every owner to sign. Payment happens outside the module. Agreements that do not follow the token end at the sale.'});
add('threshold',{g:'Ownership',t:'Set the approval threshold',kind:'core',fn:'setThreshold',types:['uint16'],joint:1,f:[{id:'pct',l:'Owners must hold more than (%)',d:'50'}],args:f=>[bps(f.pct,1,99)],d:'Shared tokens only. Needs owners holding more than the larger of the current threshold and 66%.'});
add('retire',{g:'Ownership',t:'Retire the token',kind:'core',fn:'retire',types:[],args:()=>[],joint:1,d:'Permanent. Every agreement and licence must be ended first.'});
const agObj=async(f,kind)=>({party:A_(f.party,'The other party'),scope:E.id(f.scope||'display'),until:await untilTs(f.days),feeRef:kind==='rent'?hsh(f.fee):ZH,endBy:Number(f.endBy||0),benefit:0,follows:!!f.follows,policy:Number(f.policy||0),purpose:0,valueCap:BigInt(f.cap||0),counterparty:f.cp?A_(f.cp,'Counterparty'):ZA,docRef:hsh(f.doc),needsAcceptance:!!f.acc,licence:Number(f.lic||0),nonExclusive:!!f.nx});
const endByO=[['0','The owners'],['1','The other party'],['2','Either side']];
add('rent',{g:'Agreements',t:'Rent the token',kind:'ag',fn:'grantRental',joint:1,types:'AG',
  f:[addrF('party','Renter'),daysF(),{id:'fee',l:'Fee reference',p:'link or text, required',help:'Money is settled outside the module.'},{id:'nx',t:'chk',l:'Non-exclusive: other non-exclusive rentals can run at the same time'},{id:'follows',t:'chk',l:'Stays in force if the token is sold'},{id:'acc',t:'chk',l:'Starts when the renter accepts'},{id:'endBy',l:'Who can end it early',t:'sel',o:endByO},{id:'doc',l:'Signed agreement (optional)',p:'link or text'},{id:'lic',l:'Linked licence number (optional)',help:'The position of a live licence plus one. Leave empty for none.'}],
  args:async f=>{if(!f.fee)throw new Error('A rental needs a fee reference.');return [await agObj(f,'rent')]},d:'Gives use of the token. An exclusive rental has the use alone.'});
add('custody',{g:'Agreements',t:'Hand over custody',kind:'ag',fn:'grantCustody',joint:1,types:'AG',
  f:[addrF('party','Custodian'),daysF(),{id:'follows',t:'chk',l:'Stays in force if the token is sold'},{id:'acc',t:'chk',l:'Starts when the custodian accepts'},{id:'endBy',l:'Who can end it early',t:'sel',o:endByO},{id:'doc',l:'Signed agreement (optional)',p:'link or text'}],
  args:async f=>[await agObj(f,'cust')],d:'Safekeeping only. The custodian holds the token but has no right to use it, and it does not stop a rental.'});
add('delegate',{g:'Agreements',t:'Delegate an action',kind:'ag',fn:'grantDelegation',joint:1,types:'AG',
  f:[addrF('party','Delegate'),{id:'scope',l:'Action they may take',d:'display',list:'scopes'},daysF(),{id:'policy',l:'If the owners lose authority',t:'sel',o:[['0','The delegation lapses'],['1','The delegation survives']]},{id:'cap',l:'Value cap per action (optional)',p:'0 for none'},{id:'cp',l:'Only with this counterparty (optional)',p:'0x…'},{id:'acc',t:'chk',l:'Starts when the delegate accepts'},{id:'endBy',l:'Who can end it early',t:'sel',o:endByO}],
  args:async f=>[await agObj(f,'dele')],d:'A delegation never follows the token. Rights-holder actions cannot be delegated by an owner.'});
add('extend',{g:'Agreements',t:'Extend an agreement',kind:'ag',fn:'extend',types:['uint256','uint64'],joint:1,f:[{id:'idx',l:'Agreement number',p:'0'},{id:'days',l:'Add days',d:'30'}],args:f=>[BigInt(f.idx||0),BigInt(Math.round(Number(f.days)*86400))],d:'Only for a live agreement that has an end date.'});
add('act',{g:'Agreements',t:'Act as a delegate',kind:'ag',fn:'actAsDelegate',f:[{id:'scope',l:'Action',d:'display',list:'scopes'},{id:'val',l:'Value (optional)',d:'0'},{id:'cp',l:'Counterparty (optional)',p:'0x…'}],args:f=>[E.id(f.scope),BigInt(f.val||0),f.cp?A_(f.cp,'Counterparty'):ZA],d:'Records an action taken under your delegation. It changes no ownership and raises no version.'});
const rightO=RIGHTS.map((r,i)=>[String(i),r]);
add('licence',{g:'Rights',t:'Grant a licence',kind:'rt',fn:'grantLicence',joint:1,types:['uint8','address','bytes32','bytes32','bool','bool','uint64','bytes32'],
  f:[{id:'r',l:'Right',t:'sel',o:rightO},addrF('party','Licensee',{help:'Leave empty if the licence follows the token.'}),{id:'scope',l:'What it allows',d:'print',p:'for example print, stream, adapt'},{id:'terr',l:'Territory',d:'Worldwide'},daysF(),{id:'ex',t:'chk',l:'Exclusive for that use and territory'},{id:'fol',t:'chk',l:'Goes to whoever holds the token'},{id:'reg',l:'Registry reference',p:'required for trademark, patent and design'}],
  args:async f=>{const r=Number(f.r);if(r!==0&&!f.reg)throw new Error('A '+RIGHTS[r].toLowerCase()+' exists only through registration. Give the registry and number.');
    if(!f.fol&&!f.party)throw new Error('Enter the licensee, or tick that it goes to whoever holds the token.');
    return [r,f.fol?ZA:A_(f.party,'Licensee'),E.id(f.scope||'use'),E.id(f.terr||'Worldwide'),!!f.ex,!!f.fol,await untilTs(f.days),hsh(f.reg)]},d:'Needs the holder of that right. When a right is attached and effective, the owners above the threshold act as the holder.'});
add('assign',{g:'Rights',t:'Assign a right to someone',kind:'rt',fn:'assignRight',joint:1,types:['uint8','address','bytes32'],f:[{id:'r',l:'Right',t:'sel',o:rightO},addrF('to','New holder'),{id:'reg',l:'Registry reference',p:'required for trademark, patent and design'}],
  args:f=>{const r=Number(f.r);if(r!==0&&!f.reg)throw new Error('A registered right needs its registry reference.');return [r,A_(f.to,'New holder'),hsh(f.reg)]},d:'Not possible once the right is attached to the token.'});
add('attach',{g:'Rights',t:'Attach a right to the token owners',kind:'rt',fn:'attachRight',types:['uint8','bytes32','bytes32'],joint:1,
  f:[{id:'r',l:'Right',t:'sel',o:rightO},{id:'aref',l:'Signed assignment',p:'link or text',help:'Each right needs its own signed assignment. Leave empty to add the registry record to one you recorded earlier.'},{id:'rchg',l:'Registry change record',p:'trademark, patent and design only'}],
  args:f=>[Number(f.r),hsh(f.aref),hsh(f.rchg)],d:'Attached mode only. A trademark, patent or design stays pending until the registry change is recorded.'});
add('rdelegate',{g:'Rights',t:'Delegate for a rights holder',kind:'rt',fn:'delegateRight',joint:1,types:['uint8','address','bytes32','uint64'],f:[{id:'r',l:'Right',t:'sel',o:rightO},addrF('party','Delegate'),{id:'scope',l:'What they may do',d:'grant licences',list:'rscopes'},daysF()],
  args:async f=>[Number(f.r),A_(f.party,'Delegate'),E.id(f.scope||'grant licences'),await untilTs(f.days)],d:'The rights holder cannot hand over an owner action.'});
function agTuple(){return S.c.ag.interface.getFunction('grantRental').inputs[2]}
const typesOf=a=>a.types==='AG'?[agTuple()]:a.types;
function fieldHtml(f){
  const id='f-'+f.id,hlp=f.help?'<small>'+esc(f.help)+'</small>':'';
  if(f.t==='sel')return '<label>'+esc(f.l)+'<select id="'+id+'">'+f.o.map(([v,t])=>'<option value="'+esc(v)+'">'+esc(t)+'</option>').join('')+'</select>'+hlp+'</label>';
  if(f.t==='chk')return '<label class="chk"><input type="checkbox" id="'+id+'"><span>'+esc(f.l)+hlp+'</span></label>';
  const d=f.dyn==='acct'?(S.acct||''):(f.d==null?'':f.d);
  return '<label>'+esc(f.l)+'<input type="text" id="'+id+'" value="'+esc(d)+'" placeholder="'+esc(f.p||'')+'" autocomplete="off"'+(f.list?' list="dl-'+f.list+'"':'')+'>'+hlp+'</label>';
}
const vals=a=>{const o={};for(const f of a.f){const e=$('f-'+f.id);o[f.id]=f.t==='chk'?e.checked:e.value.trim()}return o};
async function versions(){const v=await S.c.core.versions(S.id);return [v[0],v[1],v[2]]}
async function runAct(){
  const a=ACT[$('act-sel').value];if(!needWallet())return;
  try{
    const f=vals(a),args=await a.args(f),co=a.jointOnly||($('act-co')&&$('act-co').checked);
    if(co){
      const v=await versions(),hrs=Number($('act-h').value)||24,dl=(await now())+Math.round(hrs*3600),name=a.name||a.fn;
      const target=await S.c[a.kind].getAddress();
      const req={v:1,chainId:S.chainId,kind:a.kind,target,tokenId:S.id.toString(),name,actionId:E.id(name),data:coder.encode(typesOf(a),args),versions:v.map(String),deadline:dl,title:a.t,needs:a.needs?a.needs(f):null};
      S.req=req;drawReq();show('sign');toast('Request created. Send it to everyone who has to sign.');return;
    }
    const v=await versions(),o=await ov();
    await send(a.t,()=>S.c[a.kind][a.fn](S.id,v,...args,o));
  }catch(e){toast(explain(e),'err')}
}
async function rowAct(kind,fn,idx,label){
  if(!needWallet())return;const v=await versions(),o=await ov();
  await send(label,()=>S.c[kind][fn](S.id,v,BigInt(idx),o));
}

/* ---------- signatures ---------- */
function describeReq(r){
  try{
    if(r.name==='shareOwnership'){const [f,t,b]=coder.decode(['address','address','uint16'],r.data);return 'Move '+pct(b)+' of ownership of token '+r.tokenId+' from '+f+' to '+t+'. Both must sign.'}
    if(r.name==='sellToken'){const [t,ref]=coder.decode(['address','bytes32'],r.data);return 'Sell the whole of token '+r.tokenId+' to '+t+'. Every owner must sign. Price agreement fingerprint '+short(ref)+'.'}
    if(r.name==='transferToken'){const [t]=coder.decode(['address','bytes32'],r.data);return 'Transfer the whole of token '+r.tokenId+' to '+t+'.'}
    if(r.name==='setThreshold'){const [b]=coder.decode(['uint16'],r.data);return 'Set the approval threshold of token '+r.tokenId+' to more than '+pct(b)+'.'}
  }catch{}
  return (r.title||r.name)+' on token '+r.tokenId+'.';
}
function drawReq(){
  const r=S.req;if(!r){$('sg-req').innerHTML='<p class="empty">No request yet. Create one from the Token page.</p>';return}
  const json=JSON.stringify(r);
  $('sg-req').innerHTML='<p><b>'+esc(describeReq(r))+'</b></p>'+(r.needs?'<p class="mute">Signatures needed from: '+r.needs.map(a=>'<span class="addr">'+esc(short(a))+'</span>').join(', ')+'.</p>':'<p class="mute">Needs approvers holding enough of the ownership. Every approver signs it separately.</p>')
   +'<p class="mute">Valid until '+esc(fmtT(r.deadline))+'. It stops working the moment the token changes.</p><label>Send this to each signer<textarea id="sg-json" readonly spellcheck="false">'+esc(json)+'</textarea></label><div class="btns"><button class="btn ghost small" data-do="copy" data-t="sg-json">Copy request</button><button class="btn ghost small" data-do="tosub">Use it under “Submit a request”</button></div>';
}
function parseReq(txt){
  let r;try{r=JSON.parse(txt)}catch{throw new Error('That is not a valid request. Paste the whole text you were sent.')}
  if(r.v!==1||!r.data||!r.actionId||!r.target)throw new Error('That request is missing fields.');
  if(![S.cfg.ownership,S.cfg.agreements,S.cfg.rights].some(a=>same(a,r.target)))throw new Error('This request is for a different deployment. Check the contract addresses on the Connect page.');
  if(E.id(r.name)!==r.actionId)throw new Error('The action name does not match its identifier. Do not sign this request.');
  return r;
}
async function signReq(){
  if(!needWallet())return;
  try{
    const r=parseReq($('sg-in').value);
    if(r.chainId!==S.chainId)throw new Error('This request is for chain '+r.chainId+', and your wallet is on '+S.chainId+'.');
    $('sg-sum').innerHTML='<p style="margin-top:10px"><b>You are about to sign:</b> '+esc(describeReq(r))+'</p>';
    const domain={name:'ARCOS Ownership',version:'1',chainId:r.chainId,verifyingContract:S.cfg.ownership};
    const types={Approval:[{name:'target',type:'address'},{name:'id',type:'uint256'},{name:'action',type:'bytes32'},{name:'dataHash',type:'bytes32'},{name:'vA',type:'uint64'},{name:'vB',type:'uint64'},{name:'vC',type:'uint64'},{name:'deadline',type:'uint256'}]};
    const msg={target:r.target,id:r.tokenId,action:r.actionId,dataHash:E.keccak256(r.data),vA:r.versions[0],vB:r.versions[1],vC:r.versions[2],deadline:r.deadline};
    const sig=await S.signer.signTypedData(domain,types,msg);
    $('sg-out').value=JSON.stringify({signer:S.acct,sig});toast('Signed. Send your signature to whoever submits the request.');
  }catch(e){toast(explain(e),'err')}
}
async function submitReq(){
  if(!needWallet())return;
  try{
    const r=parseReq($('sg-sub-req').value),lines=$('sg-sub-sigs').value.split('\n').map(x=>x.trim()).filter(Boolean),signers=[],sigs=[];
    if(!lines.length)throw new Error('Paste at least one signature.');
    for(const l of lines){let s;try{s=JSON.parse(l)}catch{throw new Error('A signature line is not valid. Each line is one signature, as it was copied.')}signers.push(A_(s.signer,'A signer'));sigs.push(s.sig)}
    const kind=[['core',S.cfg.ownership],['ag',S.cfg.agreements],['rt',S.cfg.rights]].find(x=>same(x[1],r.target))[0];
    const o=await ov();S.id=BigInt(r.tokenId);
    await send(r.title||r.name,()=>S.c[kind].executeJoint(BigInt(r.tokenId),r.actionId,r.data,r.versions.map(BigInt),BigInt(r.deadline),signers,sigs,o));
  }catch(e){toast(explain(e),'err')}
}

async function attList(keys){
  const out=[];
  for(const [s,k] of keys){const ids=await S.c.ver.attestationIds(s,k);for(const id of ids){const r=await S.c.ver.getAttestation(id);out.push({id,s,k,a:r[0],on:r[1]})}}
  return out;
}
function subjKey(v,x){if(v===0)return keyAddr(A_(x,'The owner'));if(v===2){if(!/^0x[0-9a-fA-F]{64}$/.test(x))throw new Error('An asset key is its fingerprint (0x and 64 characters).');return x}return keyId(BigInt(x))}
async function attest(){
  if(!needWallet())return;
  try{const v=Number($('vf-s').value),k=subjKey(v,$('vf-k').value.trim()),e=$('vf-e').value.trim(),d=Number($('vf-d').value);
    if(!e)throw new Error('An attestation needs evidence.');if(!(d>=1&&d<=730))throw new Error('Valid for 1 to 730 days.');
    await send('Record attestation',async()=>S.c.ver.attest(v,k,E.id(e),d,await ov()));}catch(e){toast(explain(e),'err')}
}
async function quickVerify(){
  if(!needWallet())return;
  try{
    const T=await readToken(S.id),ev=E.id('test-mode self verification');
    if(!(await S.c.ver.ownerOk(S.acct))){if(!await send('Verify owner',async()=>S.c.ver.attest(0,keyAddr(S.acct),ev,365,await ov())))return}
    if(!T.aOk){if(!await send('Verify asset',async()=>S.c.ver.attest(2,T.asset,ev,365,await ov())))return}
    if(!T.rOk){if(!await send('Verify rights claim',async()=>S.c.ver.attest(3,keyId(T.id),ev,365,await ov())))return}
  }catch(e){toast(explain(e),'err')}
}
/* ---------- screen (single page, like the V1.7 demo) ---------- */
function show(p){
  const id={token:'tokarea',verify:'vm-status',rec:'rc-status',sign:'sigbox',connect:'p-connect',mint:'mintbox'}[p]||p;
  const el=$(id);if(!el)return;if(p==='sign')el.open=true;
  el.scrollIntoView({behavior:'smooth',block:'start'});
}
const kv=(a,b)=>'<li class="v"><span>'+a+'</span><b>'+b+'</b></li>';
const sh=a=>'<span class="addr">'+esc(short(a))+'</span>';
const mini=(t,c)=>'<span class="pill '+(c||'')+'">'+esc(t)+'</span>';
const AKIND=['Rental','Custody','Delegation'],ENDBY=['the owners','the other party','either side'];
const agStatus=(g,live,t)=>g.ended?['Ended','']:(g.until!==0n&&BigInt(t)>=g.until)?['Expired','']:!g.accepted?['Waiting for acceptance','warn']:live?['Live','ok']:['Not live',''];
const COLS=['#2fd486','#1aa566','#7be0ab','#0f8a55'];
const STAGE_MEANS={'Minted, waiting for verification':'The token exists, but the owner, the token, the asset or the rights claim is not verified yet. Attest in the Verification module, then activate.','Suspended':'A hold is in force. Nothing can change until the authority that placed it lifts it or it expires.','Minted':'Verified and ready. Activate it to start agreements and rights.','Active':'Running. Agreements, rights, shares and sales are possible, subject to the rules in Section A.','Ended':'Retired for good. Nothing can change.'};
async function openToken(idIn,quiet){
  try{
    if(idIn===''||idIn==null)throw new Error('Enter a token number.');
    S.tok=await readToken(idIn);S.id=S.tok.id;$('tk-id').value=S.id.toString();
    await drawAll();if(!quiet)show('token');
  }catch(e){toast(explain(e),'err')}
}
async function refreshAll(){
  drawTop();await drawConnect();await drawMint();
  if(S.c.core){await drawRecent();if(S.id!=null){try{S.tok=await readToken(S.id);await drawAll()}catch{}}}
}
async function drawAll(){
  const T=S.tok;$('tokarea').hidden=!T;if(!T)return;
  for(const f of [drawA,drawB,drawC,drawRoot,drawActs]){try{f()}catch(e){console.error(f.name,e)}}
  await Promise.all([drawVerify(),drawHolds(),loadHistory(),drawExt()].map(p=>p.catch(e=>console.error(e))));
}
async function drawMint(){
  if(!S.c.core){$('mt-info').innerHTML='<p class="empty">Add the contract addresses under “Connection and deployment” at the bottom.</p>';return}
  let caps='';
  try{const mp=await S.c.core.maxPerWallet(),mt=await S.c.core.maxTokens(),n=Number(await S.c.core.nextId())-1,mine=S.acct?Number(await S.c.core.mintedBy(S.acct)):0,om=await S.c.core.openMint();
    caps='<ul><li class="v"><span>Who can mint</span><b>'+(om?'Anyone':'Only the admin')+'</b></li><li class="v"><span>Your mints</span><b>'+mine+(mp>0n?' of '+mp:'')+'</b></li><li class="v"><span>Tokens so far</span><b>'+n+(mt>0n?' of '+mt:'')+'</b></li></ul>'}catch{}
  $('mt-info').innerHTML=caps;
}

/* ---------- A. Ownership ---------- */
function drawA(){
  const T=S.tok,me=S.acct,shared=T.owners.length>1,th=Number(T.th),st=Number(T.strict),sv=T.shares.map(Number);
  const nm=getName(T.id);
  $('a-ver').textContent='Version '+T.v[0];
  $('ownbig').innerHTML='<span class="addr" style="font-size:15px">'+esc(T.holder)+'</span>';
  $('ownsub').textContent='Token № '+T.id+(nm?' “'+nm+'”':'')+(T.kind?' ('+KIND[T.kind]+' NFT)':'')+'. '+T.stage+'. '+(shared?T.owners.length+' owners share it.':'One owner holds 100%.')+' Rules version '+(Number(T.rules)/10).toFixed(1)+'.';
  $('ownbar').innerHTML=T.owners.map((o,i)=>'<div class="seg" style="width:'+sv[i]/100+'%;background:'+COLS[i%4]+'">'+esc(short(o))+' '+pct(sv[i])+'</div>').join('')+'<div class="mark" style="left:'+th/100+'%" title="threshold"></div>';
  $('owners').innerHTML=T.owners.map((o,i)=>'<li class="v"><span><span class="addr">'+esc(o)+'</span><br>'+(same(o,me)?'<span class="tag">you</span>':'')+(same(o,T.holder)?'<span class="tag">token holder</span>':'')+'</span><b>'+pct(sv[i])+'<br>'+mini(T.oOk[i]?'Verified owner':'Not verified',T.oOk[i]?'ok':'bad')+'</b></li>').join('');
  const L=T.owners.findIndex((o,i)=>sv[i]>th),S2=T.owners.findIndex((o,i)=>sv[i]>st);
  const lead=L>=0?sh(T.owners[L])+' (holds '+pct(sv[L])+', above the '+pct(th)+' threshold)':'owners together holding more than '+pct(th)+' (no single owner does)';
  const sl=S2>=0?sh(T.owners[S2]):'owners together holding more than '+pct(st)+' (no single owner does)';
  const dl=T.ags.filter(x=>x.g.kind===2n&&x.live);
  $('tiers').innerHTML=kv('Major: rent, custody, delegate, activate',lead)
   +kv('Sell or transfer the whole token',shared?'only with every owner’s consent in one step (Sell the whole token). The proceeds are split by percentage.':sh(T.owners[0])+' (sole owner, holds 100%)')
   +kv('Strict: retire, change the threshold',sl)
   +kv('Assigned: a named action given to another party',dl.length?dl.map(x=>sh(x.g.party)+': '+esc(scopeName(x.g.scope))).join('; '):'nothing assigned. Use “Let someone act for me”.')
   +kv('Own: giving or selling one’s own interest','the owner giving it and the party receiving it. Nobody else’s approval is needed, as with a share of land. An owner can never move another owner’s interest.');
  $('entl').innerHTML=T.owners.map((o,i)=>kv(sh(o),pct(sv[i])+' of rental income, sale proceeds and airdrops or rewards')).join('');
  $('limits').innerHTML=
    kv('Address that outsiders see (ownerOf)',sh(T.holder)+' (one address only)')
   +kv('Selling a shared token',shared?'allowed only when every owner consents together (Sell the whole token), and each receives the benefit of their percentage. One owner alone cannot sell, not even the lead. Payment is made outside the module.':'the sole owner may sell')
   +kv('Read set and write set (V1.7)','Every change names what it reads and what it writes, and every domain it writes rises once in the same commit. Create a rental: reads A, B, writes B. Delegate acting: reads A, B, writes nothing. Transfer or sell a shared token: reads A, B, writes A, plus B if an agreement ends, plus C if an attached right changes hands. Grant a licence: reads C (and A in Attached mode), writes C. Share or set threshold: reads A, writes A.')
   +kv('Attached mode (V1.7)','It states the intent that the token carries the IP. It moves nothing by itself. Each right has its own holder, its own signed assignment, and for a trademark, patent or design its own registry change. Authority over a right passes to the token owners only when that right’s assignment is complete. The module records evidence. It cannot decide whether an assignment is legally valid.')
   +kv('The asset this token covers','<span class="addr">'+esc(short(T.asset))+'</span> (fingerprint)')
   +kv('Latest sale terms (reference)',T.sale.ref!==ZH?'<span class="addr">'+esc(short(T.sale.ref))+'</span>':'none yet')
   +kv('An owner leaving',shared?'can give or sell their own interest to anyone who agrees to receive it, if that person is a verified owner. A new owner gets the same rights as that owner. A sale can shift who holds more than the threshold. Rights of first refusal between co-owners, where the law gives them, are not modelled.':'not applicable (sole owner)')
   +kv('What an interest means legally','an agreed split recorded as evidence. It is not an ERC-721 or ERC-20 token. Whether it is a contract right or a property right, and whether it raises securities questions, is for a lawyer. The module does not decide it.')
   +kv('Exactly at a threshold','“more than” is deliberate: at exactly '+pct(th)+' nobody decides alone, and at exactly '+pct(st)+' a strict action does not pass. With two owners at 50/50, both must agree.');
  const rows=[...T.owners.map((o,i)=>kv('Owner '+sh(o),mini(T.oOk[i]?'Verified':'Not verified',T.oOk[i]?'ok':'bad'))),kv('Token',mini(T.tOk?'Verified':'Not verified',T.tOk?'ok':'bad')),kv('Asset',mini(T.aOk?'Verified':'Not verified',T.aOk?'ok':'bad')),kv('Rights claim',mini(T.rOk?'Verified':'Not verified',T.rOk?'ok':'bad')),kv('Recovery hold',T.held?mini('On hold','bad'):mini('None','ok'))];
  $('vlist').innerHTML=rows.join('');
}
async function tlock(){
  const T=S.tok,out=$('tlres');if(!T)return;
  try{
    const other=S.acct&&!same(S.acct,T.holder)?S.acct:'0x000000000000000000000000000000000000dEaD';
    await S.prov.call({from:T.holder,to:S.cfg.ownership,data:S.c.core.interface.encodeFunctionData('transferFrom',[T.holder,other,T.id])});
    out.textContent='Unexpected: the call was not refused. Do not rely on this deployment.';out.style.color='var(--bad)';
  }catch(e){out.style.color='var(--ok)';out.textContent='Refused, as expected. The token is locked: only the Ownership Module can open the lock, and only for a change the Authority Root approved. The holder above did not change. Like any reverted transaction, the refusal writes no History.'}
}

/* ---------- B. Agreements ---------- */
function agItem(x){
  const T=S.tok,me=S.acct,{i,g,live}=x,[s,k]=agStatus(g,live,T.now),open=!g.ended&&s!=='Expired',pend=open&&!g.accepted&&same(g.party,me);
  return '<li><div class="v"><span><b>'+AKIND[Number(g.kind)]+(g.kind===0n?(g.nonExclusive?' (non-exclusive)':' (exclusive)'):'')+'</b> with '+sh(g.party)+(same(g.party,me)?' <span class="tag">you</span>':'')
   +'<br><span class="m">'+(g.kind===2n?'May: '+esc(scopeName(g.scope))+'. ':g.kind===0n?'Use of the token. ':'Possession only, no use. ')+(g.until===0n?'No end date. ':'Until '+esc(fmtT(g.until))+'. ')+(g.follows?'Stays with the token if it is sold. ':'Ends if the token is sold. ')+'Can be ended by '+ENDBY[Number(g.endBy)]+'. Agreement number '+i+'.</span></span>'
   +'<span style="text-align:right">'+mini(s,k)+(pend?'<button class="sm" data-do="acceptag" data-i="'+i+'">Accept</button>':'')+(open?'<button class="sm ghost" data-do="endag" data-i="'+i+'">End</button>':'')+'</span></div></li>';
}
function drawB(){
  const T=S.tok,me=S.acct,live=T.ags.filter(x=>agStatus(x.g,x.live,T.now)[0]==='Live');
  const now=live.map(({g})=>g.kind===0n?kv(sh(g.party),'can use the token now'+(g.until!==0n?' (until '+esc(fmtT(g.until))+')':'')):g.kind===1n?kv(sh(g.party),'holds the token for safekeeping. No right to use it.'):kv(sh(g.party),'may '+esc(scopeName(g.scope))+' for the owners'));
  $('now').innerHTML=now.length?now.join(''):'<li class="empty">No live agreements. The owners have everything: use, holding and acting.</li>';
  const by=k=>{const l=T.ags.filter(x=>x.g.kind===k).map(agItem);return l.length?l.join(''):'<li class="empty">None.</li>'};
  $('b-rent').innerHTML=by(0n);$('b-cust').innerHTML=by(1n);$('b-del').innerHTML=by(2n);
}

/* ---------- C. Rights over the work ---------- */
function drawC(){
  const T=S.tok,me=S.acct;
  $('cmode').textContent=T.attached?'Attached: the token is meant to carry the IP. Each right moves only through its own assignment. Chosen at mint, now fixed.':'Separate: the token carries no IP. The named holders keep it. Chosen at mint, now fixed.';
  $('carry').innerHTML=T.rts.map(x=>{let st;
    if(T.attached)st=x.eff?mini('Attached','ok')+'<br><span class="m">The owners above '+pct(T.th)+' act as the holder. It moves with the token.</span>':x.att.ref!==ZH?mini('Pending','warn')+'<br><span class="m">Signed assignment recorded. Waiting for the registry change record.</span>':mini('Not attached')+'<br><span class="m">'+(x.holder===ZA?'Unclaimed.':'Held by '+esc(short(x.holder))+'.')+'</span>';
    else st=mini('Held separately')+'<br><span class="m">'+(x.holder===ZA?'Unclaimed.':'Held by '+esc(short(x.holder))+(same(x.holder,me)?' (you).':'.'))+'</span>';
    return '<li class="v"><span><b>'+RIGHTS[x.r]+'</b></span><span style="text-align:right">'+st+'</span></li>'}).join('');
  const WK=['Licence','Assignment','Delegation for the rights holder','Assignment to the token owners'];
  $('recs2').innerHTML=T.wks.length?T.wks.map(({i,w,live})=>{const open=live&&(w.kind===0n||w.kind===2n);
    return '<li><div class="v"><span><b>'+WK[Number(w.kind)]+'</b> · '+RIGHTS[Number(w.right)]+'<br><span class="m">'+(w.kind===0n?(w.followsToken?'To whoever holds the token. ':'To '+esc(short(w.party))+'. ')+esc(scopeName(w.scope))+', '+esc(scopeName(w.territory))+(w.exclusive?', exclusive':'')+'. ':w.kind===2n?'To '+esc(short(w.party))+'. ':'')+(w.until===0n?'No end date.':'Until '+esc(fmtT(w.until))+'.')+'</span></span><span style="text-align:right">'
     +(w.kind===0n||w.kind===2n?mini(live?'Live':w.ended?'Ended':'Expired',live?'ok':''):mini('Recorded'))+(open?'<button class="sm ghost" data-do="endwork" data-i="'+i+'">End</button>':'')+'</span></div></li>'}).join(''):'<li class="empty">No licences or delegations.</li>';
  $('c-claims').innerHTML=kv('Rights claim',mini(T.rOk?'Verified':'Not verified',T.rOk?'ok':'bad'));
}

/* ---------- Authority Root ---------- */
function drawRoot(){
  const T=S.tok;
  $('dver').innerHTML=kv('Ownership (A)','version '+T.v[0])+kv('Agreements (B)','version '+T.v[1])+kv('Rights over the Work (C)','version '+T.v[2])+kv('Rules version',(Number(T.rules)/10).toFixed(1));
  $('lcsum').innerHTML='<b>'+esc(T.stage)+'.</b> '+esc(STAGE_MEANS[T.stage]||'');
}
async function loadHistory(){
  const el=$('hist');if(!el||!S.tok)return;
  try{
    const id=S.tok.id,from=Number(S.cfg.firstBlock)||0,latest=await S.prov.getBlockNumber();let evs=[];
    for(const k of ['core','ag','rt']){let to=latest,g=0;while(to>=from&&g<40){const f=Math.max(from,to-1999);
      try{evs=evs.concat(await S.c[k].queryFilter(S.c[k].filters.Transition(id),f,to))}catch{break}to=f-1;g++}}
    evs.sort((a,b)=>a.blockNumber-b.blockNumber||a.index-b.index);evs=evs.slice(-25).reverse();
    const bt={};for(const e of evs){if(!(e.blockNumber in bt)){try{bt[e.blockNumber]=(await S.prov.getBlock(e.blockNumber)).timestamp}catch{bt[e.blockNumber]=0}}}
    const D=['ownership','agreements','rights'],when=e=>bt[e.blockNumber]?fmtT(bt[e.blockNumber]):'block '+e.blockNumber;
    const tx=e=>'<a target="_blank" rel="noopener" href="'+esc(S.cfg.explorer||AMOY.explorer)+'/tx/'+esc(e.transactionHash)+'">View the transaction</a>';
    el.innerHTML=evs.length?evs.map(e=>{const w=Number(e.args.written),wd=[1,2,4].map((b,i)=>w&b?D[i]:null).filter(Boolean);
      return '<li><div class="v"><span><b>'+esc(e.args.action)+'</b> approved by '+(e.args.approvers.length?e.args.approvers.map(a=>sh(a)).join(', '):'nobody')+'<br><span class="m">'+(wd.length?'Wrote '+wd.join(' and '):'Wrote nothing')+'. Versions now '+e.args.versions.join(' / ')+'.</span></span><span style="text-align:right"><span class="m">'+esc(when(e))+'</span><br>'+tx(e)+'</span></div></li>'}).join(''):'<li class="empty">No changes recorded yet.</li>';
    const seen=new Set(),rows=[];for(const e of evs){if(seen.has(e.args.action))continue;seen.add(e.args.action);rows.push(kv('<b>'+esc(e.args.action)+'</b>','last ran '+esc(when(e))))}
    $('trs').innerHTML=rows.length?rows.join(''):'<li class="empty">Nothing has run yet.</li>';
  }catch(e){el.innerHTML='<li class="empty">History could not be loaded: '+esc(explain(e))+'</li>'}
}

/* ---------- Make a change ---------- */
const GROUPS=['Ownership: current owner, shared ownership, threshold limit','Agreements over the token','Intellectual property (IP) rights'];
add('revokeag',{kind:'ag',fn:'revoke',types:[],f:[{id:'idx',l:'Which agreement',t:'agsel'}],args:f=>[BigInt(f.idx||0)]});
add('accept',{kind:'ag',fn:'accept',types:[],f:[{id:'idx',l:'Which agreement',t:'agsel'}],args:f=>[BigInt(f.idx||0)]});
ACT.extend.f[0]={id:'idx',l:'Which agreement',t:'agsel'};
const LAB={activate:[0,'Activate the token','Moves the token from Minted to Active. Until then no agreements or rights can be created. The token must be verified first.'],
 share:[0,'Share ownership (give a percentage, so it becomes shared)','Gives part of the claim to someone, so ownership becomes shared and the current owners change. The giver and the receiver both sign. The receiver must be a verified owner. Domain A only.'],
 transfer:[0,'Transfer the token (a new current owner, sole owner only)','Moves the whole claim from a sole owner to a new current owner. Delegations and agreements that don’t follow the token end.'],
 sell:[0,'Sell the whole token (shared: every owner consents)','Sells a shared token to a buyer. Every owner must consent together, in one step, each for their own percentage. The buyer then holds 100% and the proceeds are due to the former owners by percentage. Payment is made outside the module. Agreements that don’t follow the token end.'],
 threshold:[0,'Set the threshold limit (shared only)','Sets the threshold limit: owners must hold more than this percentage of the shares to approve a change. Changing it needs more than the larger of the current threshold and 66%.'],
 retire:[0,'Retire the token (ends it for good)','Ends the token for good. Needs no live or pending agreements. Nothing can change afterwards.'],
 rent:[1,'Rent it out','Someone uses the token for a term and pays a fee set outside the module. The owners approve and, if you choose, the renter must accept. No sub-renting.'],
 custody:[1,'Give custody','Someone holds the token for safekeeping. Holding does not give the right to use it. Use comes only from a rental, and acting for the owner only from a delegation. The ownership module records holding only. It carries no money, loan or escrow.'],
 delegate:[1,'Let someone act for me (delegate)','Someone acts for the owner on one named action. The owner can only hand over what the owner holds.'],
 revokeag:[1,'Revoke an agreement','Revoke: the grantor takes back what was granted. Who may revoke follows that record’s rule: the owners, the other party, or either.'],
 extend:[1,'Extend an agreement','Adds days to a live agreement that has an end date. The owners approve.'],
 accept:[1,'Accept an agreement (other party)','The other party accepts a pending agreement. Until then it isn’t active.'],
 act:[1,'Act as a delegate (uses a delegation)','A delegate performs one delegated action. It changes no ownership and raises no version.'],
 licence:[2,'Grant a licence','Lets someone use an IP right (copyright, trademark, patent or design) for one named use. The holder of that right approves. Exclusive licences can’t overlap.'],
 assign:[2,'Assign an IP right','Separate mode: moves one right to a new holder. Licences stay and bind the new holder. Not possible once the right is attached to the token.'],
 attach:[2,'Attach an IP right to the token owners','Attached mode: records that one right is assigned to whoever owns the token. That right’s authority moves only when its own assignment is complete: the signed assignment, plus the registry change for a trademark, patent or design. The other rights are not affected.'],
 rdelegate:[2,'Delegate for the rights holder','Someone acts for one right’s holder. Ends if that right is assigned.']};
for(const k in LAB){ACT[k].g=LAB[k][0];ACT[k].t=LAB[k][1];ACT[k].d=LAB[k][2]}
function needText(a){
  const T=S.tok,i=T.owners.findIndex(o=>same(o,S.acct)),my=i>=0?pct(T.shares[i]):'0%',strict=a.k==='threshold'||a.k==='retire';
  if(a.jointOnly)return a.k==='sell'?'Every owner must sign. Create the request, and each owner signs it in their own wallet.':'The giver and the receiver must both sign. Create the request, and each signs it in their own wallet.';
  if(a.k==='accept'||a.k==='act')return 'Only you act here, as the other party or as the delegate. Your wallet signs.';
  if(a.joint)return 'Owners holding more than '+pct(strict?T.strict:T.th)+' must approve'+(a.k==='transfer'?' (and the sole owner holds 100%)':'')+'. You hold '+my+'. If that is enough, send it. If not, tick the box to collect more signatures.';
  return 'Your wallet signs.';
}
function drawActs(){
  const el=$('tk-act');if(!S.tok){el.innerHTML='';return}
  const cur=($('act-sel')||{}).value||'activate',T=S.tok;
  const i=T.owners.findIndex(o=>same(o,S.acct));
  $('ownnow').textContent='Token № '+T.id+' is '+T.stage+'. '+(S.acct?(i>=0?'You hold '+pct(T.shares[i])+'.':'You are not an owner of this token.'):'Connect your wallet to make a change.');
  el.innerHTML='<select id="act-sel" data-change="act">'+GROUPS.map((g,gi)=>'<optgroup label="'+esc(g)+'">'+Object.values(ACT).filter(a=>a.g===gi).map(a=>'<option value="'+a.k+'"'+(a.k===cur?' selected':'')+'>'+esc(a.t)+'</option>').join('')+'</optgroup>').join('')+'</select>'
   +'<p class="s" id="exp" style="margin:6px 0 0"></p>'
   +'<datalist id="dl-scopes">'+scopeList.map(s=>'<option value="'+s+'">').join('')+'</datalist><datalist id="dl-rscopes"><option value="grant licences"><option value="collect royalties"></datalist>'
   +'<div class="step"><b>2</b>Details</div><div id="act-fields"></div>'
   +'<div class="step"><b>3</b>Who approves?</div><p class="s" id="need" style="margin-bottom:6px"></p><div id="act-co-wrap"></div>'
   +'<button data-do="runact" id="act-go">Submit change</button>';
  drawActForm(cur);
}
function agOptions(){const T=S.tok;const o=T.ags.map(({i,g,live})=>[String(i),'Agreement '+i+': '+AKIND[Number(g.kind)]+' with '+short(g.party)+' ('+agStatus(g,live,T.now)[0]+')']);return o.length?o:[['0','No agreements yet']]}
function drawActForm(k){
  const a=ACT[k];if(!a)return;
  $('exp').textContent=a.d;
  const fs=a.f.map(f=>f.t==='agsel'?{id:f.id,l:f.l,t:'sel',o:agOptions()}:f);
  $('act-fields').innerHTML=fs.map(fieldHtml).join('')||'<p class="s">Nothing to fill in.</p>';
  $('need').textContent=needText(a);
  $('act-co-wrap').innerHTML=(a.joint&&!a.jointOnly?'<label class="ck"><input type="checkbox" id="act-co"><span>Several owners need to approve: create a request for them to sign</span></label>':'')
   +((a.jointOnly||a.joint)?'<label id="act-hrs" style="'+(a.jointOnly?'':'display:none')+'">Request stays valid for (hours)<input type="text" id="act-h" value="24"></label>':'');
  $('act-go').textContent=a.jointOnly?'Create request':'Submit change';
  const c=$('act-co');if(c)c.addEventListener('change',()=>{$('act-hrs').style.display=c.checked?'':'none';$('act-go').textContent=c.checked?'Create request':'Submit change'});
}

/* ---------- minting ---------- */
async function mint(){
  if(!needWallet())return;
  try{
    const ref=$('mt-ref').value.trim();if(!ref)throw new Error('Give the asset it covers. It is the fingerprint the token points to.');
    const to=$('mt-to').value.trim()?A_($('mt-to').value.trim(),'First owner'):S.acct;
    const hs=[0,1,2,3].map(i=>{const x=$('mt-h'+i).value.trim();return x?A_(x,RIGHTS[i]+' holder'):ZA});
    const o=await ov(),name=$('mt-name').value.trim();
    const r=await send('Mint token',()=>S.c.core.mint(to,hs,E.id(ref),$('mt-mode').value==='1',o));
    if(r){const l=r.logs.map(x=>{try{return S.c.core.interface.parseLog(x)}catch{return null}}).find(x=>x&&x.name==='Transfer');
      if(l){S.lastMint=l.args.tokenId.toString();S.id=l.args.tokenId;if(name)setName(S.lastMint,name);await openToken(S.lastMint,true);
        const kd=Number($('mt-kind').value);if(S.c.ext&&kd&&same(to,S.acct)){await send('Set token type',async()=>S.c.ext.setKind(l.args.tokenId,kd,await ov()))}
        if($('mt-samp').checked&&await S.c.ver.testMode())await quickVerify();
        show('token')}}
  }catch(e){toast(explain(e),'err')}
}

/* ---------- Verification module ---------- */
async function drawVerify(){
  const T=S.tok;if(!T||!S.c.ver)return;
  const keys=[...T.owners.map(o=>[0,keyAddr(o)])];if(S.acct&&!T.owners.some(o=>same(o,S.acct)))keys.push([0,keyAddr(S.acct)]);
  keys.push([1,keyId(T.id)],[2,T.asset],[3,keyId(T.id)]);
  let list=[],admin='',tm=false,kind=ZH;
  try{list=await attList(keys);admin=await S.c.ver.admin();tm=await S.c.ver.testMode();if(S.acct)kind=await S.c.ver.attesterKind(S.acct)}catch(e){}
  const p=(ok)=>mini(ok?'Verified':'Not verified',ok?'ok':'bad');
  $('vm-status').innerHTML=T.owners.map((o,i)=>kv('Owner '+sh(o)+(same(o,S.acct)?' (you)':''),p(T.oOk[i]))).join('')+kv('Token',p(T.tOk))+kv('Asset',p(T.aOk))+kv('Rights claim',p(T.rOk));
  $('vm-list').innerHTML=list.length?list.map(x=>'<li><div class="v"><span><b>'+SUBJ[x.s]+'</b> '+sh(x.s===0?E.getAddress(E.dataSlice(x.k,12)):x.k)+'<br><span class="m">By '+sh(x.a.by)+' as '+esc(kindName(x.a.kind))+'. Ends '+esc(fmtT(x.a.until))+'. Evidence fingerprint '+esc(short(x.a.evidence))+'.</span></span><span style="text-align:right">'+mini(x.on?'In force':x.a.revoked?'Revoked':'Expired',x.on?'ok':'bad')+(x.on&&same(x.a.by,S.acct)?'<button class="sm ghost" data-do="revatt" data-i="'+x.id+'">Revoke</button>':'')+'</span></div></li>').join(''):'<li class="empty">No attestations for this token yet.</li>';
  $('vm-quick').innerHTML=tm?'<h3>Quick verify (test mode)</h3><p class="s">This deployment is in test mode: anyone can verify themselves. This records an attestation for you as the owner, for the asset and for the rights claim. Strict mode does not allow it.</p><button class="ghost" data-do="quickverify">Verify me, the asset and the rights claim</button>':'';
  $('va-who').textContent=tm?'Test mode: anyone can attest.':'Strict mode: only approved attesters can record. You are '+(kind!==ZH?'an approved attester ('+kindName(kind)+').':'not an approved attester.');
  $('vm-admin').innerHTML=same(admin,S.acct)?'<h3>Attesters (admin)</h3><p class="s">You are the admin. Approve who may vouch in strict mode. The admin cannot touch a token.</p><label for="ad-a">Attester address</label><input id="ad-a" placeholder="0x…"><label for="ad-k">Kind</label><select id="ad-k">'+KINDS.slice(0,10).map(k=>'<option>'+k+'</option>').join('')+'</select><button data-do="setattester">Approve attester</button><button class="ghost" data-do="removeattester">Remove attester</button>':'';
  fillKey();
}
function fillKey(){
  const s=$('va-s');if(!s||!S.tok)return;const T=S.tok,v=Number(s.value);
  $('va-k').value=v===0?(S.acct||''):v===2?T.asset:T.id.toString();$('va-k').readOnly=v===2;
}
async function attest(){
  if(!needWallet())return;
  try{const v=Number($('va-s').value),k=subjKey(v,$('va-k').value.trim()),e=$('va-r').value.trim(),d=Number($('va-d').value);
    if(!e)throw new Error('An attestation needs evidence.');if(!(d>=1&&d<=730))throw new Error('Valid for 1 to 730 days.');
    await send('Record attestation',async()=>S.c.ver.attest(v,k,E.id(e),d,await ov()));}catch(e){toast(explain(e),'err')}
}

/* ---------- Recovery module: holds ---------- */
async function drawHolds(){
  const T=S.tok;if(!T||!S.c.core)return;
  let list=[],auth=false,admin='',cur=null;
  try{cur=await S.c.core.holdOf(T.id);
    const evs=await S.c.core.queryFilter(S.c.core.filters.HoldPlaced(T.id),Number(S.cfg.firstBlock||0));
    list=evs.map(e=>({by:e.args.by,kind:e.args.kind,ref:e.args.ref,until:e.args.until})).reverse();
    if(S.acct)auth=await S.c.core.isAuthority(S.acct);admin=await S.c.core.admin()}catch{}
  $('rc-status').innerHTML=kv('Hold',T.held?mini('On hold: every action is stopped','bad'):mini('No hold','ok'));
  $('rc-list').innerHTML=list.length?list.map((x,i)=>{const now=i===0&&T.held;return '<li><div class="v"><span><b>'+esc(HOLDS[Number(x.kind)])+' hold</b><br><span class="m">Placed by '+sh(x.by)+'. Case reference fingerprint '+esc(short(x.ref))+'. Until '+esc(fmtT(x.until))+'.</span></span><span style="text-align:right">'+mini(now?'In force':'Ended or lifted',now?'bad':'')+(now&&cur&&same(cur.by,S.acct)?'<button class="sm ghost" data-do="liftorder">Lift</button>':'')+'</span></div></li>'}).join(''):'<li class="empty">No holds on this token.</li>';
  $('rc-form').innerHTML=auth?'<p class="s">You are an approved hold authority. A hold lasts 1 to 365 days and only you can lift it.</p>'
    +'<label for="rc-t">Kind</label><select id="rc-t"><option value="1">Dispute: two parties claim the token</option><option value="0">Succession: the owner has died</option></select>'
    +'<label for="rc-w">Reason (kept off-chain; only a fingerprint is stored)</label><input id="rc-w">'
    +'<label for="rc-r">Reference (court order or case number)</label><input id="rc-r">'
    +'<label for="rc-d">Lasts (days)</label><input id="rc-d" type="number" value="30">'
    +'<button data-do="issueorder">Place hold</button>'
    :'<p class="empty">You are not an approved hold authority. Only the admin can approve one, for example a court.</p>';
  $('rc-admin').innerHTML=same(admin,S.acct)?'<h3>Hold authorities (admin)</h3><p class="s">The admin approves who may place a hold. The admin cannot place or lift a hold, and cannot touch a token.</p><label for="is-a">Authority address</label><input id="is-a" placeholder="0x…"><label for="is-r">Role</label><select id="is-r"><option value="1">Approve</option><option value="0">Remove</option></select><button data-do="setissuer">Save authority</button>':'';
}
async function issueOrder(){
  if(!needWallet())return;
  try{const t=S.tok.id,r=$('rc-r').value.trim(),w=$('rc-w').value.trim(),d=Number($('rc-d').value);
    if(!r||!w)throw new Error('A hold needs a reference and a reason.');
    await send('Place hold',async()=>S.c.core.placeHold(t,Number($('rc-t').value),E.id(r),E.id(w),d,await ov()))}catch(e){toast(explain(e),'err')}
}
/*__EXT__*/
/* ---------- events ---------- */
const H=Object.assign({},X,{
  tlock:()=>tlock(),
  connect:()=>connect(),switch:()=>switchChain(),
  savecfg:async()=>{const c=Object.assign({},S.cfg);for(const k of ['ownership','agreements','rights','verification','settlement','extension','paymentToken','rpc','firstBlock','chainId']){const v=$('cfg-'+k).value.trim();if(v!=='')c[k]=v}
    for(const k of ['ownership','agreements','rights','verification','settlement','extension','paymentToken']){if(c[k]&&!isAddr(c[k])){toast('The '+k+' address is not valid.','err');return}}
    localStorage.setItem('arcos.cfg',JSON.stringify(c));S.cfg=Object.assign(S.cfg,c);await setup();await refreshAll();toast('Saved.')},
  open:()=>openToken($('tk-id').value.trim()),
  openid:(d)=>openToken(d.i),
  mint:()=>mint(),
  runact:()=>runAct(),
  acceptag:(d)=>rowAct('ag','accept',d.i,'Accept agreement'),
  endag:(d)=>rowAct('ag','revoke',d.i,'End agreement'),
  endwork:(d)=>rowAct('rt','revokeWork',d.i,'End record'),
  copy:async(d)=>{const e=$(d.t);try{await navigator.clipboard.writeText(e.value);toast('Copied.')}catch{e.select();toast('Select and copy the text.')}},
  tosub:()=>{$('sg-sub-req').value=JSON.stringify(S.req);$('sg-sub-sigs').focus()},
  sign:()=>signReq(),submit:()=>submitReq(),
  attest:()=>attest(),quickverify:()=>quickVerify(),
  revatt:async(d)=>{if(!needWallet())return;await send('Revoke attestation',async()=>S.c.ver.revoke(BigInt(d.i),await ov()))},
  setattester:async()=>{try{const a=A_($('ad-a').value.trim(),'Attester');await send('Approve attester',async()=>S.c.ver.setAttester(a,E.id($('ad-k').value),await ov()))}catch(e){toast(explain(e),'err')}},
  removeattester:async()=>{try{const a=A_($('ad-a').value.trim(),'Attester');await send('Remove attester',async()=>S.c.ver.setAttester(a,ZH,await ov()))}catch(e){toast(explain(e),'err')}},
  issueorder:()=>issueOrder(),
  liftorder:async(d)=>{if(!needWallet())return;await send('Lift hold',async()=>S.c.core.liftHold(S.tok.id,await ov()))},
  setissuer:async()=>{try{const a=A_($('is-a').value.trim(),'Authority');await send('Save authority',async()=>S.c.core.setAuthority(a,$('is-r').value==='1',await ov()))}catch(e){toast(explain(e),'err')}}
});
document.addEventListener('click',e=>{const b=e.target.closest('[data-do]');if(b&&H[b.dataset.do]){e.preventDefault();H[b.dataset.do](b.dataset,b)}});
document.addEventListener('change',e=>{
  const t=e.target;
  if(t.dataset&&t.dataset.change==='act')drawActForm(t.value);
  if(t.dataset&&t.dataset.change==='vfs')fillKey();
  if(t.dataset&&t.dataset.change==='preset')X.preset();
  if(t.id==='cfg-file'&&t.files[0]){const r=new FileReader();r.onload=()=>{try{const d=JSON.parse(r.result);for(const k of ['ownership','agreements','rights','verification','settlement','extension','paymentToken','firstBlock','chainId'])if(d[k]!=null)$('cfg-'+k).value=d[k];toast('File loaded. Check the addresses, then press Save and check.')}catch{toast('That file is not a deployment file.','err')}};r.readAsText(t.files[0])}
});
$('tk-id').addEventListener('keydown',e=>{if(e.key==='Enter')H.open()});
$('sg-in').addEventListener('input',()=>{try{const r=parseReq($('sg-in').value);$('sg-sum').innerHTML='<p style="margin-top:10px"><b>This request:</b> '+esc(describeReq(r))+'</p>'}catch{$('sg-sum').innerHTML=''}});
if(window.ethereum&&window.ethereum.on){window.ethereum.on('accountsChanged',()=>connect());window.ethereum.on('chainChanged',()=>connect())}
(async function init(){
  loadCfg();await setup();drawTop();
  if(window.ethereum&&window.ethereum.request){try{const a=await window.ethereum.request({method:'eth_accounts'});if(a&&a.length)await connect()}catch{}}
  await refreshAll();
})();
window.__arcos={S,openToken,readToken};
})();