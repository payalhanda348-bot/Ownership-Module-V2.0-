/* ---------- V2.0: token type, payments, offers, forced sale, recovery ---------- */
const USD=6,usdIn=x=>{x=String(x).trim();if(!/^\d+(\.\d{1,6})?$/.test(x))throw new Error('Enter an amount in test USD, like 25 or 25.5.');return E.parseUnits(x,USD)};
const usdOut=x=>E.formatUnits(x,USD).replace(/\.0$/,'');
const KIND=['Not set','Art','Membership','AI Agent'];
const PURP=['Sale','Rental fee','Licence fee','Assignment','Buy-sell price','Other','Obligation'];
const RSTAT=['None','Open','Paid','Cancelled','Used'];
const OSTATE=['No offer','Waiting for an answer','Waiting for payment','Lapsed','Completed','Withdrawn'];
const KIND_HELP={
  1:'Art. The token points to a work. Use Rights (C) to record who holds copyright, and grant licences. Use a Rental in Agreements (B) to lend the work for a time, and a Custody agreement when a gallery holds it. Several owners can share it, and a sale needs a settled payment.',
  2:'Membership. The token is a pass. Use a Rental in Agreements (B) with a date to give a member time-limited use, and let it end by itself. Owners can be a group that shares the membership. A member who loses a key uses guardian recovery.',
  3:'AI Agent. The token stands for an agent. Use a Delegation in Agreements (B) to let an operator act within a scope and a value cap, and end it at any time. Rental fees and royalties it earns are paid to the token in Settlement and split by share.'
};
const PRESETS={
  1:{name:'Dawn (art)',ref:'ipfs://dawn-artwork-hash',mode:'1'},
  2:{name:'Founders Pass (membership)',ref:'ipfs://founders-pass-terms-hash',mode:'0'},
  3:{name:'Scout (AI agent)',ref:'ipfs://scout-agent-model-hash',mode:'0'}
};
function ensureX(){
  if(S.c.set&&S.c.ext)return true;
  return false;
}
async function myUsd(){
  if(!S.c.usd||!S.acct)return null;
  try{return {bal:await S.c.usd.balanceOf(S.acct),allow:await S.c.usd.allowance(S.acct,S.cfg.settlement)}}catch{return null}
}
async function drawKind(){
  const T=S.tok;if(!T)return;
  const k=T.kind||0,mine=same(T.holder,S.acct);
  $('x-kind-pill').textContent=KIND[k];$('x-kind-pill').className='pill '+(k?'ok':'warn');
  let h=k?'<p class="s">'+esc(KIND_HELP[k])+'</p>':'<p class="s">No type is set yet.</p>';
  if(!k&&mine)h+='<label for="x-kind-sel">Choose the type (once)</label><select id="x-kind-sel"><option value="1">Art</option><option value="2">Membership</option><option value="3">AI Agent</option></select><button data-do="xsetkind">Set the type</button>';
  else if(!k)h+='<p class="empty">Only the token holder can set it.</p>';
  $('x-kind-info').innerHTML=h;
}
async function drawPay(){
  const T=S.tok;if(!T)return;
  const set=S.c.set,usd=S.c.usd;
  if(!set){$('x-pay-token').innerHTML='<p class="empty">Add the Settlement address under Connection and deployment.</p>';return}
  const m=await myUsd();
  let allowed=false;try{allowed=await set.assetAllowed(S.cfg.paymentToken)}catch{}
  $('x-pay-pill').textContent=allowed?'Token listed':'No token listed';$('x-pay-pill').className='pill '+(allowed?'ok':'warn');
  $('x-pay-token').innerHTML='<ul><li class="v"><span>Payment token</span><b>'+sh(S.cfg.paymentToken||ZA)+'</b></li>'+(m?'<li class="v"><span>Your test USD</span><b>'+esc(usdOut(m.bal))+'</b></li><li class="v"><span>Settlement may take</span><b>'+(m.allow>10n**30n?'Unlimited':esc(usdOut(m.allow)))+'</b></li>':'')+'</ul>';
  // records of this token (the latest 60)
  const next=Number(await set.nextRecord()),from=Math.max(1,next-60),rows=[];
  for(let i=next-1;i>=from;i--){const r=await set.records(i);if(r.tokenId!==T.id)continue;
    const lapsed=r.status===1n&&BigInt(T.now)>r.deadline;
    let ex='';
    if(r.status===1n){
      if(r.purpose===6n&&same(r.payer,S.acct)){const acc=await set.accepted(i);if(!acc&&!lapsed)ex+='<button class="sm" data-do="xaccept" data-i="'+i+'">Accept</button>'}
      if(!lapsed||r.purpose===6n){if(!(ZA===r.payer)?same(r.payer,S.acct):true)ex+='<button class="sm" data-do="xpay" data-i="'+i+'">Pay '+esc(usdOut(r.amount))+'</button>'}
      if(same(r.createdBy,S.acct))ex+='<button class="sm ghost" data-do="xcancelrec2" data-i="'+i+'">Cancel</button>';
    }
    let note='';if(r.purpose===6n){const acc=await set.accepted(i),fp=await set.forcedPrice(i);note=' · '+(acc?'accepted':'not accepted')+' · forced price '+usdOut(fp)+' per 1%'}
    rows.push('<li><div class="v"><span><b>№ '+i+' '+esc(PURP[Number(r.purpose)])+'</b> '+esc(usdOut(r.amount))+' test USD'+(r.payTo!==ZA?' to '+sh(r.payTo):'')+'</span><span>'+mini(lapsed?'Lapsed':RSTAT[Number(r.status)],r.status===2n||r.status===4n?'ok':lapsed?'bad':'warn')+'</span></div>'
      +'<div class="m">Payer '+(r.payer===ZA?'anyone':sh(r.payer))+' · by '+esc(fmtT(r.deadline))+note+'</div><div>'+ex+'</div></li>');
  }
  $('x-pay-list').innerHTML=rows.length?'<ul>'+rows.join('')+'</ul>':'<span class="empty">No records for this token yet.</span>';
  let owed='';
  if(S.acct&&usd){const c=await set.claimable(S.acct,S.cfg.paymentToken);owed='<ul><li class="v"><span>Waiting for you to withdraw</span><b>'+esc(usdOut(c))+' test USD</b></li></ul>'+(c>0n?'<button data-do="xwithdraw">Withdraw</button>':'')}
  else owed='<p class="empty">Connect your wallet to see what you are owed.</p>';
  $('x-pay-owed').innerHTML=owed;
}
async function drawOffer(){
  const T=S.tok;if(!T||!S.c.ext)return;
  const ext=S.c.ext,id=T.id;
  const st=Number(await ext.state(id)),line=Number(await ext.buyoutLine()),open=await ext.isOpen(id);
  $('x-offer-pill').textContent=OSTATE[st];$('x-offer-pill').className='pill '+(st===1||st===2?'warn':st===4?'ok':'');
  const gr=await ext.getOffer(id),o=gr[0],buyer=gr[1],seller=gr[2],payDl=gr[3];
  let h='<ul><li class="v"><span>Buyout line</span><b>'+pct(line)+'</b></li><li class="v"><span>Time to answer / to pay</span><b>'+esc(String(await ext.answerWindow()))+' s / '+esc(String(await ext.payWindow()))+' s</b></li>';
  let act='';
  if(st>0){
    const forced=o.rec!==0n;
    h+='<li class="v"><span>Kind</span><b>'+(forced?'Forced sale (missed obligation № '+o.rec+')':'Ordinary offer')+'</b></li>'
      +'<li class="v"><span>Offered by</span><b>'+sh(o.by)+'</b></li><li class="v"><span>Holdout</span><b>'+sh(o.to)+'</b></li>'
      +'<li class="v"><span>Price per 1%</span><b>'+esc(usdOut(o.pricePerPct))+' test USD</b></li>'
      +'<li class="v"><span>Answer by</span><b>'+esc(fmtT(o.answerEnd))+'</b></li>'
      +(st===2||st===1&&false?'':'')+'<li class="v"><span>Pay by</span><b>'+esc(fmtT(payDl))+'</b></li>';
    if(st===2){
      const due=await ext.amountDue(id);
      h+='<li class="v"><span>Buyer</span><b>'+sh(buyer)+'</b></li><li class="v"><span>Seller</span><b>'+sh(seller)+'</b></li><li class="v"><span>Amount due, paid to the seller alone</span><b>'+esc(usdOut(due))+' test USD</b></li>';
      let paid=false;try{const rid=await set_recordOf(id,o.ref);paid=rid?{id:rid,rec:await S.c.set.records(rid)}:false}catch{}
      h+='<li class="v"><span>Payment record</span><b>'+(paid?('№ '+paid.id+' '+RSTAT[Number(paid.rec.status)]):'not recorded yet')+'</b></li>';
      if(!paid||paid.rec.status===3n||(paid.rec.status===1n&&BigInt(T.now)>paid.rec.deadline))act+='<button data-do="xofferrec">Record the payment (buyer)</button>';
      act+='<button data-do="xcomplete">Complete once the payment is made</button>';
      if(o.rec!==0n)act+='<button class="ghost" data-do="xclosecured">Close: the default was cured</button>';
    }
    if(st===1){
      if(same(o.to,S.acct)){act+='<button data-do="xsell">Sell to the offerer</button>';if(o.rec===0n)act+='<button class="ghost" data-do="xbuyout">Buy the offerer out at this price</button>'}
      if(same(o.by,S.acct))act+='<button class="ghost" data-do="xwithdrawoffer">Withdraw the offer</button>';
      if(o.rec!==0n)act+='<button class="ghost" data-do="xclosecured">Close: the default was cured</button>';
    }
  }else h+='<li class="empty">No offer on this token.</li>';
  $('x-offer-state').innerHTML=h+'</ul>';$('x-offer-do').innerHTML=act;
}
async function set_recordOf(id,ref){const r=await S.c.set.recordOf(id,ref);return r>0n?r:0n}
async function drawRec(){
  const T=S.tok;if(!T||!S.c.ext)return;const ext=S.c.ext,id=T.id;
  const [g,w]=await ext.guardiansOf(id),rc=await ext.recoveryOf(id),pc=await ext.pendingChange(id);
  const set=g[0]!==ZA;
  $('x-rec-pill').textContent=rc.waiting?'Waiting':set?'Guardians set':'No guardians';$('x-rec-pill').className='pill '+(rc.waiting?'warn':set?'ok':'');
  let h='<ul><li class="v"><span>Waiting period range</span><b>'+esc(String(await ext.minWait()))+' to '+esc(String(await ext.maxWait()))+' s</b></li>';
  if(set)h+='<li class="v"><span>Guardians</span><b>'+g.map(sh).join(' ')+'</b></li><li class="v"><span>Waiting period</span><b>'+esc(String(w))+' s</b></li>';
  if(rc.owner!==ZA)h+='<li class="v"><span>Recovery for</span><b>'+sh(rc.owner)+' to '+sh(rc.newKey)+'</b></li><li class="v"><span>Approvals</span><b>'+rc.approvals+' of 3 (2 start the wait)</b></li>'+(rc.waiting?'<li class="v"><span>Can be committed after</span><b>'+esc(fmtT(rc.until))+'</b></li>':'');
  if(pc.pending)h+='<li class="v"><span>Guardian change waiting</span><b>applies '+esc(fmtT(pc.appliesAt))+'</b></li>';
  $('x-rec-state').innerHTML=h+'</ul>';
}
async function drawExt(){
  if(!ensureX()){const m='<p class="empty">Add the Settlement and extension addresses under Connection and deployment.</p>';for(const i of ['x-kind-info','x-pay-token','x-offer-state','x-rec-state'])$(i).innerHTML=m;return}
  await Promise.all([drawKind(),drawPay(),drawOffer(),drawRec()].map(p=>p.catch(e=>console.error(e))));
}
const XV=async()=>await versions();
const X={
  xsetkind:async()=>{if(!needWallet())return;await send('Set token type',async()=>S.c.ext.setKind(S.tok.id,Number($('x-kind-sel').value),await ov()))},
  xfaucet:async()=>{if(!needWallet())return;await send('Get test USD',async()=>S.c.usd.mint(S.acct,usdIn(1000),await ov()))},
  xapprove:async()=>{if(!needWallet())return;await send('Allow Settlement',async()=>S.c.usd.approve(S.cfg.settlement,E.MaxUint256,await ov()))},
  xrecord:async()=>{if(!needWallet())return;try{
    const pu=Number($('x-pr-purpose').value),payer=$('x-pr-payer').value.trim()?A_($('x-pr-payer').value.trim(),'Payer'):ZA,to=$('x-pr-to').value.trim()?A_($('x-pr-to').value.trim(),'Payee'):ZA;
    const days=Number($('x-pr-days').value);if(!(days>=1&&days<=365))throw new Error('Days must be 1 to 365.');
    const amt=usdIn($('x-pr-amt').value),ref=hsh($('x-pr-ref').value);if(ref===ZH)throw new Error('Give a reference.');
    await send('Record the price',async()=>S.c.set.createRecord(S.tok.id,payer,to,S.cfg.paymentToken,amt,pu,ref,days,await ov()))}catch(e){toast(explain(e),'err')}},
  xoblige:async()=>{if(!needWallet())return;try{
    const payer=A_($('x-ob-payer').value.trim(),'The owner who owes it'),mins=Number($('x-ob-min').value);if(!(mins>=1))throw new Error('Due time must be at least 1 minute.');
    await send('Record the obligation',async()=>S.c.set.createObligation(S.tok.id,payer,S.cfg.paymentToken,usdIn($('x-ob-amt').value),hsh($('x-ob-ref').value),mins*60,usdIn($('x-ob-fp').value),await ov()))}catch(e){toast(explain(e),'err')}},
  xaccept:async(d)=>{if(!needWallet())return;await send('Accept the obligation',async()=>S.c.set.accept(BigInt(d.i),await ov()))},
  xpay:async(d)=>{if(!needWallet())return;const i=BigInt(d.i),r=await S.c.set.records(i);
    const m=await myUsd();
    if(m&&m.allow<r.amount){const ok=await send('Allow Settlement',async()=>S.c.usd.approve(S.cfg.settlement,E.MaxUint256,await ov()));if(!ok)return}
    await send('Pay record '+d.i,async()=>S.c.set.pay(i,await ov()))},
  xcancelrec2:async(d)=>{if(!needWallet())return;await send('Cancel record',async()=>S.c.set.cancel(BigInt(d.i),await ov()))},
  xincome:async()=>{if(!needWallet())return;try{const a=usdIn($('x-in-amt').value),m=await myUsd();
    if(m&&m.allow<a){const ok=await send('Allow Settlement',async()=>S.c.usd.approve(S.cfg.settlement,E.MaxUint256,await ov()));if(!ok)return}
    await send('Pay income',async()=>S.c.set.payIncome(S.tok.id,S.cfg.paymentToken,a,Number($('x-in-purpose').value),E.id('income-'+Date.now()),await ov()))}catch(e){toast(explain(e),'err')}},
  xwithdraw:async()=>{if(!needWallet())return;await send('Withdraw',async()=>S.c.set.withdraw(S.cfg.paymentToken,await ov()))},
  xmakeoffer:async()=>{if(!needWallet())return;try{
    const to=A_($('x-of-to').value.trim(),'The holdout'),ref=hsh($('x-of-ref').value);
    await send('Make the offer',async()=>S.c.ext.makeOffer(S.tok.id,await XV(),to,S.cfg.paymentToken,usdIn($('x-of-price').value),ref,await ov()))}catch(e){toast(explain(e),'err')}},
  xbreach:async()=>{if(!needWallet())return;try{const rid=BigInt($('x-br-rec').value.trim()||'0');
    await send('Start the forced sale',async()=>S.c.ext.declareBreach(S.tok.id,await XV(),rid,await ov()))}catch(e){toast(explain(e),'err')}},
  xsell:async()=>{if(!needWallet())return;await send('Sell to the offerer',async()=>S.c.ext.answer(S.tok.id,false,await ov()))},
  xbuyout:async()=>{if(!needWallet())return;await send('Buy the offerer out',async()=>S.c.ext.answer(S.tok.id,true,await ov()))},
  xwithdrawoffer:async()=>{if(!needWallet())return;await send('Withdraw the offer',async()=>S.c.ext.withdraw(S.tok.id,await ov()))},
  xofferrec:async()=>{if(!needWallet())return;const id=S.tok.id,g=await S.c.ext.getOffer(id),o=g[0],due=await S.c.ext.amountDue(id);
    await send('Record the payment',async()=>S.c.set.createRecord(id,g[1],g[2],o.asset,due,4,o.ref,7,await ov()))},
  xcomplete:async()=>{if(!needWallet())return;await send('Complete',async()=>S.c.ext.complete(S.tok.id,await XV(),await ov()))},
  xclosecured:async()=>{if(!needWallet())return;await send('Close the forced sale',async()=>S.c.ext.closeIfCured(S.tok.id,await ov()))},
  xsetguard:async()=>{if(!needWallet())return;try{const g=[1,2,3].map(i=>A_($('x-g'+i).value.trim(),'Guardian '+i));
    await send('Set guardians',async()=>S.c.ext.setGuardians(S.tok.id,g,BigInt($('x-gw').value),await ov()))}catch(e){toast(explain(e),'err')}},
  xreqguard:async()=>{if(!needWallet())return;try{const g=[1,2,3].map(i=>A_($('x-g'+i).value.trim(),'Guardian '+i));
    await send('Request guardian change',async()=>S.c.ext.requestGuardianChange(S.tok.id,g,BigInt($('x-gw').value),await ov()))}catch(e){toast(explain(e),'err')}},
  xcancelguard:async()=>{if(!needWallet())return;await send('Cancel guardian change',async()=>S.c.ext.cancelGuardianChange(S.tok.id,await ov()))},
  xapplyguard:async()=>{if(!needWallet())return;await send('Apply guardian change',async()=>S.c.ext.applyGuardianChange(S.tok.id,await ov()))},
  xapproverec:async()=>{if(!needWallet())return;try{const ow=A_($('x-rc-owner').value.trim(),'The owner'),nk=A_($('x-rc-new').value.trim(),'The new key');
    await send('Approve recovery',async()=>S.c.ext.approveRecovery(S.tok.id,ow,nk,await ov()))}catch(e){toast(explain(e),'err')}},
  xcancelrec:async()=>{if(!needWallet())return;await send('Cancel recovery',async()=>S.c.ext.cancelRecovery(S.tok.id,await ov()))},
  xcommitrec:async()=>{if(!needWallet())return;await send('Commit recovery',async()=>S.c.ext.commitRecovery(S.tok.id,await XV(),await ov()))},
  preset:()=>{const k=Number($('mt-kind').value),p=PRESETS[k];$('mt-name').value=p.name;$('mt-ref').value=p.ref;$('mt-mode').value=p.mode}
};
