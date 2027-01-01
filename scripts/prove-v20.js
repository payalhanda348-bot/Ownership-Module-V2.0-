// End-to-end test of the V2.0 rules against the deployed contracts (deployments/<network>.json), or a fresh local set.
//   npx hardhat run scripts/prove-v20.js --network amoy
//   npx hardhat run scripts/prove-v20.js            (local, instant: time is moved forward)
// It uses YOUR wallet as admin and first owner, and creates throw-away wallets that it funds with a little test coin:
// a second owner, a new key, and three guardians. On Amoy it really waits about 70 seconds for the recovery waiting period.
// It tests, in order: (A) the payment gate on a sole-owner transfer, (B) the buy-sell offer between co-owners with the
// price paid on-chain to the seller, (C) guardian recovery of a lost key, (D) forced sale on a breach, (E) token type. Each line prints PASS or FAIL.
const fs = require("fs");
const { ethers, network } = require("hardhat");
const H = (s) => ethers.id(s);
const coder = ethers.AbiCoder.defaultAbiCoder();
const ZERO = ethers.ZeroAddress;
const ok = (label, pass) => { console.log(`${pass ? "PASS" : "FAIL"}  ${label}`); if (!pass) process.exitCode = 1; };
const fails = async (p) => { try { await p; return false; } catch { return true; } };
const keyOfAddr = (a) => ethers.zeroPadValue(a, 32);
const keyOfId = (id) => ethers.zeroPadValue(ethers.toBeHex(id), 32);
const GWEI = 10n ** 9n;
const P = { Sale: 0, BuySell: 4 };
const USD = 10n ** 6n;
const local = network.name === "hardhat";

async function main() {
  const [me] = await ethers.getSigners();
  const chainId = (await ethers.provider.getNetwork()).chainId;
  const live = !local && ["amoy", "polygon"].includes(network.name);
  const o = live ? { maxPriorityFeePerGas: 30n * GWEI, maxFeePerGas: 80n * GWEI } : {};
  let ver, core, set, ext, tok, T;
  const file = `deployments/${network.name}.json`;
  if (!local && fs.existsSync(file)) {
    const d = JSON.parse(fs.readFileSync(file));
    if (!d.testMode) throw new Error("Strict mode: this test verifies its own throw-away wallets, so it only runs in test mode.");
    if (!d.extension) throw new Error("This deployment has no extension contract. Deploy V2.0 first: npx hardhat run scripts/deploy.js --network " + network.name);
    ver = await ethers.getContractAt("ARCOSVerification", d.verification);
    core = await ethers.getContractAt("ARCOSOwnership", d.ownership);
    set = await ethers.getContractAt("ARCOSSettlement", d.settlement);
    ext = await ethers.getContractAt("ARCOSOwnershipExt", d.extension);
    tok = await ethers.getContractAt("MockStable", d.paymentToken);
    T = d.paymentToken;
    if (!d.paymentGate) throw new Error("The payment gate is off on this deployment (PAYMENT_GATE=0), so part A cannot be tested.");
  } else {
    ver = await (await ethers.getContractFactory("ARCOSVerification")).deploy(true);
    core = await (await ethers.getContractFactory("ARCOSOwnership")).deploy(await ver.getAddress(), true, 0, 0);
    const ag = await (await ethers.getContractFactory("ARCOSAgreements")).deploy(await core.getAddress());
    const rt = await (await ethers.getContractFactory("ARCOSRights")).deploy(await core.getAddress());
    await (await ver.setCore(await core.getAddress())).wait();
    await (await core.setModules(await ag.getAddress(), await rt.getAddress())).wait();
    set = await (await ethers.getContractFactory("ARCOSSettlement")).deploy(await core.getAddress(), me.address);
    ext = await (await ethers.getContractFactory("ARCOSOwnershipExt")).deploy(await core.getAddress(), await set.getAddress(), 600, 3600, 6000, 60, 7776000);
    await (await core.setExtensions(await ext.getAddress(), await set.getAddress())).wait();
    await (await set.setConsumer(await core.getAddress(), true)).wait();
    await (await set.setConsumer(await ext.getAddress(), true)).wait();
    tok = await (await ethers.getContractFactory("MockStable")).deploy();
    T = await tok.getAddress();
    await (await set.setAsset(T, true)).wait();
  }
  console.log(`Ownership ${await core.getAddress()} on ${network.name}\n`);

  const fund = live ? ethers.parseEther(process.env.FUND_POL || "0.25") : ethers.parseEther("1");
  const mk = async () => {
    const w = ethers.Wallet.createRandom().connect(ethers.provider);
    await (await me.sendTransaction({ to: w.address, value: fund, ...o })).wait();
    return w;
  };
  const partner = await mk(), newKey = await mk(), g1 = await mk(), g2 = await mk(), g3 = ethers.Wallet.createRandom();
  console.log(`Throw-away wallets funded: second owner, new key, two guardians (the third guardian never signs).\n`);
  const tx = async (p) => (await p).wait();
  // pay a Settlement record in the test token: mint to the payer, approve, pay (the payer's wallet needs a little POL for gas)
  const payTok = async (w, rid, amount) => {
    await tx(tok.connect(w).mint(w.address, amount, o));
    await tx(tok.connect(w).approve(await set.getAddress(), amount, o));
    return tx(set.connect(w).pay(rid, o));
  };
  const vs = async (id) => { const [a, b, c] = await core.versions(id); return [a, b, c]; };
  const attestOwner = (w) => tx(ver.connect(w).attest(0, keyOfAddr(w.address), H("kyc"), 30, o));
  const sleep = async (sec) => {
    if (local) { await ethers.provider.send("evm_increaseTime", [sec]); await ethers.provider.send("evm_mine", []); }
    else { console.log(`      ...waiting ${sec} seconds`); await new Promise((r) => setTimeout(r, sec * 1000)); }
  };
  const mint = async (to, tag) => {
    const assetRef = H(`prove-v20:${tag}:${Date.now()}`);
    const rc = await tx(core.mint(to.address, [to.address, ZERO, ZERO, ZERO], assetRef, false, o));
    const id = rc.logs.map((l) => { try { return core.interface.parseLog(l); } catch { return null; } }).find((l) => l && l.name === "Transfer").args.tokenId;
    await tx(ver.attest(2, assetRef, H("asset-evidence"), 30, o));
    await tx(ver.attest(3, keyOfId(id), H("rights-evidence"), 30, o));
    return id;
  };
  const joint = async (id, action, data, signers) => {
    const v = await vs(id);
    const deadline = (await ethers.provider.getBlock("latest")).timestamp + 3600;
    const domain = { name: "ARCOS Ownership", version: "1", chainId, verifyingContract: await core.getAddress() };
    const types = { Approval: [
      { name: "target", type: "address" }, { name: "id", type: "uint256" }, { name: "action", type: "bytes32" },
      { name: "dataHash", type: "bytes32" }, { name: "vA", type: "uint64" }, { name: "vB", type: "uint64" },
      { name: "vC", type: "uint64" }, { name: "deadline", type: "uint256" } ] };
    const sigs = [];
    for (const s of signers) sigs.push(await s.signTypedData(domain, types, { target: await core.getAddress(), id, action, dataHash: ethers.keccak256(data), vA: v[0], vB: v[1], vC: v[2], deadline }));
    return tx(core.executeJoint(id, action, data, v, deadline, signers.map((s) => s.address), sigs, o));
  };

  await attestOwner(me); await attestOwner(partner); await attestOwner(newKey);

  // ---------------------------------------------------------------- A. the payment gate
  console.log("A. Payment gate: a transfer waits for a settled payment");
  const t1 = await mint(me, "gate");
  await tx(core.activate(t1, await vs(t1), o));
  const ref1 = H("sale-" + Date.now());
  ok("a transfer with no paid price record is refused", await fails(core.transferToken.staticCall(t1, await vs(t1), partner.address, ref1)));
  const price = 10n * USD;
  const rid1 = (await set.nextRecord());
  await tx(set.createRecord(t1, partner.address, ZERO, T, price, P.Sale, ref1, 1, o));
  ok("a price recorded but not paid is still refused", await fails(core.transferToken.staticCall(t1, await vs(t1), partner.address, ref1)));
  ok("only the named payer can pay the record", await fails(set.connect(me).pay.staticCall(rid1)));
  await payTok(partner, rid1, price);
  ok("the payment is credited to the owner", (await set.claimable(me.address, T)) >= price);
  await tx(core.transferToken(t1, await vs(t1), partner.address, ref1, o));
  ok("after payment the transfer passes and the buyer holds 100%", (await core.sharesOf(t1, partner.address)) === 10000n);
  ok("the paid record is marked used", Number((await set.records(rid1)).status) === 4);
  ok("the same reference cannot be recorded again", await fails(set.connect(partner).createRecord.staticCall(t1, ZERO, ZERO, T, 1n, P.Sale, ref1, 1)));
  const w0 = await ethers.provider.getBalance(me.address);
  await tx(set.withdraw(T, o));
  ok("the owner withdraws what was paid", (await set.claimable(me.address, T)) === 0n);

  // ---------------------------------------------------------------- B. the buy-sell offer
  console.log("\nB. Buy-sell offer between co-owners, price paid on-chain to the seller");
  const t2 = await mint(me, "offer");
  await tx(core.activate(t2, await vs(t2), o));
  await joint(t2, await core.A_SHARE(), coder.encode(["address", "address", "uint16"], [me.address, partner.address, 4000]), [me, partner]);   // me 60, partner 40
  ok("shares are 60 / 40", (await core.sharesOf(t2, me.address)) === 6000n && (await core.sharesOf(t2, partner.address)) === 4000n);
  ok("the owner below the buyout line cannot make an offer", await fails(ext.connect(partner).makeOffer.staticCall(t2, await vs(t2), me.address, T, price, H("x"))));
  const refB = H("bs-" + Date.now());
  const a0 = (await vs(t2))[0];
  await tx(ext.makeOffer(t2, await vs(t2), partner.address, T, price, refB, o));
  ok("opening the offer raised the A version", (await vs(t2))[0] === a0 + 1n);
  ok("share moves are locked while the offer is open",
    await fails(joint(t2, await core.A_SHARE(), coder.encode(["address", "address", "uint16"], [me.address, partner.address, 100]), [me, partner])));
  await tx(ext.connect(partner).answer(t2, false, o));
  const due = await ext.amountDue(t2);
  ok("the amount due is the price per 1% times the seller's percentage", due === price * 40n);
  ok("completion is refused before the price is paid", await fails(ext.complete.staticCall(t2, await vs(t2))));
  const ridB = await set.nextRecord();
  await tx(set.connect(partner).createRecord(t2, me.address, partner.address, T, due, P.BuySell, refB, 1, o));
  await payTok(me, ridB, due);
  ok("the price is credited to the seller alone", (await set.claimable(partner.address, T)) === due && (await set.claimable(me.address, T)) === 0n);
  await tx(ext.complete(t2, await vs(t2), o));
  ok("the seller's share moved to the buyer after payment", (await core.sharesOf(t2, me.address)) === 10000n && (await core.sharesOf(t2, partner.address)) === 0n);
  ok("the offer is completed and the lock is lifted", Number(await ext.state(t2)) === 4 && !(await ext.isOpen(t2)));
  await tx(set.connect(partner).withdraw(T, o));
  ok("the seller withdraws the price", (await set.claimable(partner.address, T)) === 0n);

  // ---------------------------------------------------------------- C. guardian recovery
  console.log("\nC. Guardian recovery of a lost key");
  const t3 = await mint(me, "recovery");
  await tx(core.activate(t3, await vs(t3), o));
  const wait = 60;
  await tx(ext.setGuardians(t3, [g1.address, g2.address, g3.address], wait, o));
  await tx(ext.connect(g1).approveRecovery(t3, me.address, newKey.address, o));
  ok("one guardian does not start a recovery", !(await ext.recoveryOf(t3)).waiting);
  await tx(ext.connect(g2).approveRecovery(t3, me.address, newKey.address, o));
  ok("two guardians start it, and the wait begins", (await ext.recoveryOf(t3)).waiting);
  ok("committing before the wait ends is refused", await fails(ext.commitRecovery.staticCall(t3, await vs(t3))));
  await sleep(wait + 10);
  await tx(ext.commitRecovery(t3, await vs(t3), o));
  ok("the owner's share moved to the new key", (await core.sharesOf(t3, newKey.address)) === 10000n && (await core.sharesOf(t3, me.address)) === 0n);
  ok("the token holder is the new key", (await core.ownerOf(t3)) === newKey.address);

  // ---------------------------------------------------------------- D. forced sale on a breach
  console.log("\nD. Forced sale: a minority owner accepted an obligation and missed its date");
  const t4 = await mint(me, "breach");
  await tx(core.activate(t4, await vs(t4), o));
  await joint(t4, await core.A_SHARE(), coder.encode(["address", "address", "uint16"], [me.address, partner.address, 3000]), [me, partner]);   // me 70, partner 30
  const oref = H("capital-call-" + Date.now());
  const ridO = await set.nextRecord();
  const fprice = 2n * USD;
  await tx(set.createObligation(t4, partner.address, T, 5n * USD, oref, 60, fprice, o));
  ok("an obligation that was not accepted cannot start a forced sale", await fails(ext.declareBreach.staticCall(t4, await vs(t4), ridO)));
  await tx(set.connect(partner).accept(ridO, o));
  ok("before its date there is no breach", await fails(ext.declareBreach.staticCall(t4, await vs(t4), ridO)));
  await sleep(70);
  ok("the owner in default cannot start it against the majority", await fails(ext.connect(partner).declareBreach.staticCall(t4, await vs(t4), ridO)));
  await tx(ext.declareBreach(t4, await vs(t4), ridO, o));
  ok("the forced sale is open and the price is the one written in the obligation", (await ext.isOpen(t4)) && (await ext.getOffer(t4)).o.pricePerPct === fprice);
  ok("the owner in default cannot buy out in return", await fails(ext.connect(partner).answer.staticCall(t4, true)));
  await tx(ext.connect(partner).answer(t4, false, o));
  const dueF = await ext.amountDue(t4);
  ok("the amount due is the written price times the defaulting owner's percentage", dueF === fprice * 30n);
  const refF = ethers.keccak256(coder.encode(["string", "uint256"], ["breach", ridO]));
  const ridF = await set.nextRecord();
  await tx(set.createRecord(t4, me.address, partner.address, T, dueF, P.BuySell, refF, 1, o));
  await payTok(me, ridF, dueF);
  await tx(ext.complete(t4, await vs(t4), o));
  ok("the defaulting owner's whole share moved to the majority", (await core.sharesOf(t4, me.address)) === 10000n && (await core.sharesOf(t4, partner.address)) === 0n);
  ok("the defaulting owner was paid the price", (await set.claimable(partner.address, T)) === dueF);

  // ---------------------------------------------------------------- E. token type
  console.log("\nE. Token type");
  await tx(ext.setKind(t4, 3, o));
  ok("the token is labelled AI Agent, and the label is in its description", (await ext.kindName(t4)) === "AI Agent" && Buffer.from((await core.tokenURI(t4)).split(",")[1], "base64").toString().includes("AI Agent"));

  console.log(process.exitCode ? "\nSome checks FAILED." : "\nAll V2.0 checks passed.");
}

main().catch((e) => { console.error(e); process.exit(1); });
