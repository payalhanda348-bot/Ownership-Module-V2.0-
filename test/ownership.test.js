const { expect } = require("chai");
const { ethers } = require("hardhat");

const b32 = (s) => ethers.encodeBytes32String(s);
const H = (s) => ethers.id(s);
const ZERO = ethers.ZeroAddress;
const WORLD = ethers.id("Worldwide");
const DAY = 24 * 60 * 60;
const R = { Copyright: 0, Trademark: 1, Patent: 2, Design: 3 };
const SUBJ = { Owner: 0, Token: 1, Asset: 2, Rights: 3 };
const HOLD = { Succession: 0, Dispute: 1 };
const ENDBY = { Owner: 0, Party: 1, Either: 2 };
const coder = ethers.AbiCoder.defaultAbiCoder();
const keyOfAddr = (a) => ethers.zeroPadValue(a, 32);
const keyOfId = (id) => ethers.zeroPadValue(ethers.toBeHex(id), 32);
const ASSET = H("asset:dawn");

// Passes only if the call reverts with an error whose text includes `name`.
async function reverts(promise, name) {
  try { await promise; } catch (e) {
    const msg = (e.message || "") + " " + (e.shortMessage || "") + " " + JSON.stringify(e.info || {}) + " " + (e.revert ? JSON.stringify(e.revert.args) + e.revert.name : "");
    if (name && !msg.includes(name)) throw new Error(`reverted, but not with "${name}": ${e.shortMessage || e.message}`);
    return;
  }
  throw new Error(`expected a revert${name ? " with " + name : ""}, but the call succeeded`);
}

describe("ARCOS Ownership Module V1.7 (Ownership, Agreements, Rights, Verification, Recovery holds)", () => {
  let ver, core, ag, rt, ext, alice, bob, carol, dan, erin, frank, court, buyer, id, chainId;

  const jump = async (s) => { await ethers.provider.send("evm_increaseTime", [s]); await ethers.provider.send("evm_mine", []); };
  const vs = async (i) => { const [a, b, c] = await core.versions(i || id); return [a, b, c]; };
  const na = (o) => ({
    party: o.party, scope: o.scope || b32("display"), until: o.until || 0, feeRef: o.fee === undefined ? b32("FEE") : o.fee,
    endBy: o.endBy || 0, benefit: o.benefit || 0, follows: !!o.follows, policy: o.policy || 0, purpose: 0,
    valueCap: o.valueCap || 0, counterparty: o.cp || ZERO, docRef: o.doc || ethers.ZeroHash, needsAcceptance: !!o.needsAcc,
    licence: o.licence || 0, nonExclusive: !!o.nx,
  });
  const sign = async (signer, target, action, data, v, deadline) => {
    const domain = { name: "ARCOS Ownership", version: "1", chainId, verifyingContract: await core.getAddress() };
    const types = { Approval: [
      { name: "target", type: "address" }, { name: "id", type: "uint256" }, { name: "action", type: "bytes32" },
      { name: "dataHash", type: "bytes32" }, { name: "vA", type: "uint64" }, { name: "vB", type: "uint64" },
      { name: "vC", type: "uint64" }, { name: "deadline", type: "uint256" } ] };
    return signer.signTypedData(domain, types, { target, id, action, dataHash: ethers.keccak256(data), vA: v[0], vB: v[1], vC: v[2], deadline });
  };
  // Several parties sign the same request and anyone submits it.
  const joint = async (action, data, signers, v) => {
    v = v || (await vs());
    const deadline = (await ethers.provider.getBlock("latest")).timestamp + 3600;
    const target = await core.getAddress();
    const sigs = [];
    for (const s of signers) sigs.push(await sign(s, target, action, data, v, deadline));
    return core.connect(frank).executeJoint(id, action, data, v, deadline, signers.map((s) => s.address), sigs);
  };
  const shareData = (from, to, bps) => coder.encode(["address", "address", "uint16"], [from.address, to.address, bps]);
  const sellData = (to, ref) => coder.encode(["address", "bytes32"], [to.address, ref === undefined ? H("price") : ref]);

  const attest = (by, subj, key, days) => ver.connect(by).attest(subj, key, H("evidence"), days || 365);
  const verifyOwner = (s) => attest(s, SUBJ.Owner, keyOfAddr(s.address));
  const verifyToken = async (tokenId, ref) => {
    await attest(alice, SUBJ.Asset, ref || ASSET);
    await attest(alice, SUBJ.Rights, keyOfId(tokenId));
  };

  async function deployAll(testMode, opts) {
    opts = opts || {};
    ver = await (await ethers.getContractFactory("ARCOSVerification")).deploy(testMode);
    core = await (await ethers.getContractFactory("ARCOSOwnership")).deploy(
      await ver.getAddress(), opts.openMint !== false, opts.maxTokens || 0, opts.maxPerWallet || 0);
    ag = await (await ethers.getContractFactory("ARCOSAgreements")).deploy(await core.getAddress());
    rt = await (await ethers.getContractFactory("ARCOSRights")).deploy(await core.getAddress());
    await ver.setCore(await core.getAddress());
    await core.setModules(await ag.getAddress(), await rt.getAddress());
    const st0 = await (await ethers.getContractFactory("ARCOSSettlement")).deploy(await core.getAddress(), alice.address);
    ext = await (await ethers.getContractFactory("ARCOSOwnershipExt")).deploy(await core.getAddress(), await st0.getAddress(), 30 * DAY, 30 * DAY, 6000, 7 * DAY, 90 * DAY);
    await core.setExtensions(await ext.getAddress(), ethers.ZeroAddress);
  }
  const mint = async (to, attached, ref, by) => {
    const tx = await core.connect(by || to).mint(to.address, [dan.address, erin.address, ZERO, ZERO], ref || ASSET, !!attached);
    await tx.wait();
    return (await core.nextId()) - 1n;
  };

  beforeEach(async () => {
    [alice, bob, carol, dan, erin, frank, court, buyer] = await ethers.getSigners();
    chainId = (await ethers.provider.getNetwork()).chainId;
    await deployAll(true);
    id = await mint(alice, false);
    await verifyToken(id);
    for (const s of [alice, bob, carol, buyer]) await verifyOwner(s);
  });

  const activate = async () => core.connect(alice).activate(id, await vs());
  const rent = async (o, by) => ag.connect(by || alice).grantRental(id, await vs(), na(o));
  const custody = async (o, by) => ag.connect(by || alice).grantCustody(id, await vs(), na({ fee: ethers.ZeroHash, ...o }));
  const delegate = async (o, by) => ag.connect(by || alice).grantDelegation(id, await vs(), na({ fee: ethers.ZeroHash, ...o }));
  const shareTo = async (from, to, bps) => joint(await core.A_SHARE(), shareData(from, to, bps), [from, to]);

  // ============================================================================================
  describe("the transfer lock", () => {
    it("transferFrom and safeTransferFrom by the owner revert", async () => {
      await reverts(core.connect(alice).transferFrom(alice.address, bob.address, id), "transfers only through");
      await reverts(core.connect(alice)["safeTransferFrom(address,address,uint256)"](alice.address, bob.address, id), "transfers only through");
    });
    it("an approved operator cannot move it either", async () => {
      await core.connect(alice).approve(bob.address, id);
      await reverts(core.connect(bob).transferFrom(alice.address, bob.address, id), "transfers only through");
      await core.connect(alice).setApprovalForAll(carol.address, true);
      await reverts(core.connect(carol).transferFrom(alice.address, carol.address, id), "transfers only through");
    });
    it("reports ERC-5192 locked, and the lock is closed again after a module transfer", async () => {
      expect(await core.locked(id)).to.equal(true);
      expect(await core.supportsInterface("0xb45a3c0e")).to.equal(true);
      await activate();
      await core.connect(alice).transferToken(id, await vs(), bob.address, H("gift"));
      expect(await core.ownerOf(id)).to.equal(bob.address);
      await reverts(core.connect(bob).transferFrom(bob.address, alice.address, id), "transfers only through");
    });
    it("no way to burn or mint outside the module", async () => {
      await reverts(core.connect(alice).mint(ZERO, [ZERO, ZERO, ZERO, ZERO], ASSET, false), "invalid recipient");
    });
  });

  // ============================================================================================
  describe("minting and the faucet caps", () => {
    it("a token must point to an asset record", async () => {
      await reverts(core.connect(alice).mint(alice.address, [ZERO, ZERO, ZERO, ZERO], ethers.ZeroHash, false), "asset record needed");
    });
    it("starts pinned to rules V1.7 and shows Minted", async () => {
      expect(await core.RULES()).to.equal(20n);
      expect(await ext.stage(id)).to.equal("Minted");
      expect(await core.assetRefOf(id)).to.equal(ASSET);
    });
    it("a fresh token waits for verification: 'Minted, waiting for verification'", async () => {
      const id2 = await mint(bob, false, H("asset:other"));
      expect(await ext.stage(id2)).to.equal("Minted, waiting for verification");
      await reverts(core.connect(bob).activate(id2, await vs(id2)), "IsSuspended");
      await attest(bob, SUBJ.Asset, H("asset:other"));
      expect(await ext.stage(id2)).to.equal("Minted");
    });
    it("the per-wallet cap and the pilot cap stop the faucet", async () => {
      await deployAll(true, { maxPerWallet: 2, maxTokens: 3 });
      await mint(alice, false, H("a1")); await mint(alice, false, H("a2"));
      await reverts(core.connect(alice).mint(alice.address, [ZERO, ZERO, ZERO, ZERO], H("a3"), false), "wallet mint limit");
      await mint(bob, false, H("b1"));
      await reverts(core.connect(bob).mint(bob.address, [ZERO, ZERO, ZERO, ZERO], H("b2"), false), "pilot cap");
    });
    it("a restricted deployment lets only the admin mint", async () => {
      await deployAll(true, { openMint: false });
      await reverts(core.connect(bob).mint(bob.address, [ZERO, ZERO, ZERO, ZERO], ASSET, false), "minting is restricted");
      await core.connect(alice).mint(bob.address, [ZERO, ZERO, ZERO, ZERO], ASSET, false);
    });
    it("modules can be wired only once, by the admin", async () => {
      await reverts(core.connect(bob).setModules(bob.address, bob.address), "only the admin");
      await reverts(core.setModules(bob.address, bob.address), "modules already set");
    });
  });

  // ============================================================================================
  describe("Verification module", () => {
    it("test mode: anyone can verify themselves, the claim is marked 'self'", async () => {
      const [a] = await ver.getAttestation(1);
      expect(a.kind).to.equal(H("ARCOS Minter Check"));   // the automatic token attestation
      await attest(bob, SUBJ.Owner, keyOfAddr(dan.address));
      const ids = await ver.attestationIds(SUBJ.Owner, keyOfAddr(dan.address));
      const [att] = await ver.getAttestation(ids[0]);
      expect(att.kind).to.equal(H("self"));
      expect(await ver.ownerOk(dan.address)).to.equal(true);
    });
    it("needs evidence and a valid period of 1 to 730 days", async () => {
      await reverts(ver.connect(bob).attest(SUBJ.Owner, keyOfAddr(dan.address), ethers.ZeroHash, 10), "needs evidence");
      await reverts(ver.connect(bob).attest(SUBJ.Owner, keyOfAddr(dan.address), H("e"), 0), "1 to 730");
      await reverts(ver.connect(bob).attest(SUBJ.Owner, keyOfAddr(dan.address), H("e"), 731), "1 to 730");
    });
    it("only the attester can revoke, and the claim then reads not verified", async () => {
      const key = keyOfAddr(dan.address);
      await attest(bob, SUBJ.Owner, key);
      const [attId] = await ver.attestationIds(SUBJ.Owner, key);
      await reverts(ver.connect(carol).revoke(attId), "only the attester");
      await ver.connect(bob).revoke(attId);
      expect(await ver.ownerOk(dan.address)).to.equal(false);
    });
    it("an attestation expires by itself (computed on read)", async () => {
      await attest(bob, SUBJ.Owner, keyOfAddr(dan.address), 10);
      expect(await ver.ownerOk(dan.address)).to.equal(true);
      await jump(11 * DAY);
      expect(await ver.ownerOk(dan.address)).to.equal(false);
    });
    it("asset registry: a second token for the same asset is flagged a duplicate and never verifies", async () => {
      const dup = await mint(bob, false, ASSET);
      expect(await ver.isDuplicate(dup)).to.equal(true);
      expect(await ver.canonicalToken(ASSET)).to.equal(id);
      expect(await ver.assetOk(dup)).to.equal(false);
      expect(await ver.assetOk(id)).to.equal(true);
      expect(await ext.stage(dup)).to.equal("Minted, waiting for verification");
    });
    it("an asset attester can flag an asset fake, and its token reads suspended", async () => {
      await activate();
      await ver.setAttester(frank.address, H("Gallery or Appraiser"));
      await reverts(ver.connect(bob).flagFake(ASSET, H("proof")), "only an asset attester");
      await ver.connect(frank).flagFake(ASSET, H("proof"));
      expect(await ext.stage(id)).to.equal("Suspended");
      await reverts(core.connect(alice).setThreshold(id, await vs(), 5000), "IsSuspended");
    });
    it("only the admin manages attesters; the token is set once", async () => {
      await reverts(ver.connect(bob).setAttester(bob.address, H("Notary")), "only the admin");
      await reverts(ver.setCore(bob.address), "already set");
    });
    it("STRICT mode: only approved attesters, only for subjects their kind may vouch for", async () => {
      await deployAll(false);
      id = await mint(alice, false);
      await reverts(ver.connect(bob).attest(SUBJ.Owner, keyOfAddr(alice.address), H("e"), 30), "only an approved attester");
      expect(await ver.tokenOk(id)).to.equal(false);                        // no automatic token check in strict mode
      await ver.setAttester(bob.address, H("KYC Provider"));
      await reverts(ver.connect(bob).attest(SUBJ.Asset, ASSET, H("e"), 30), "cannot vouch for that subject");
      await ver.connect(bob).attest(SUBJ.Owner, keyOfAddr(alice.address), H("kyc"), 30);
      await ver.setAttester(carol.address, H("ARCOS Minter Check"));
      await ver.connect(carol).attest(SUBJ.Token, keyOfId(id), H("minted"), 30);
      await ver.setAttester(dan.address, H("Gallery or Appraiser"));
      expect(await ext.stage(id)).to.equal("Minted, waiting for verification");
      await ver.connect(dan).attest(SUBJ.Asset, ASSET, H("appraisal"), 30);
      expect(await ext.stage(id)).to.equal("Minted");
      await core.connect(alice).activate(id, await vs());
      expect(await ext.stage(id)).to.equal("Active");
    });
  });

  // ============================================================================================
  describe("Recovery box: holds (inside the Ownership Module)", () => {
    beforeEach(async () => {
      await activate();
      await core.setAuthority(court.address, true);
    });
    const hold = (by, kind, days, tokenId) => core.connect(by).placeHold(tokenId === undefined ? id : tokenId, kind === undefined ? HOLD.Dispute : kind, H("case-1"), H("reason"), days || 30);

    it("only an approved authority, with a kind, a reference, a reason and 1 to 365 days", async () => {
      await reverts(core.connect(bob).placeHold(id, HOLD.Dispute, H("c"), H("r"), 5), "refused");
      await reverts(core.connect(court).placeHold(id, HOLD.Dispute, H("c"), H("r"), 366), "refused");
      await reverts(core.connect(court).placeHold(id, HOLD.Dispute, H("c"), H("r"), 0), "refused");
      await reverts(core.connect(court).placeHold(id, HOLD.Dispute, ethers.ZeroHash, H("r"), 5), "refused");
      await reverts(core.connect(court).placeHold(id, HOLD.Dispute, H("c"), ethers.ZeroHash, 5), "refused");
      await reverts(core.connect(court).placeHold(id, 2, H("c"), H("r"), 5), "refused");
      await hold(court, HOLD.Succession, 365);
    });
    it("a hold suspends every action", async () => {
      await hold(court);
      expect(await core.held(id)).to.equal(true);
      expect(await ext.stage(id)).to.equal("Suspended");
      await reverts(rent({ party: carol.address }), "IsSuspended");
      await reverts(core.connect(alice).retire(id, await vs()), "IsSuspended");
      await reverts(core.connect(alice).transferToken(id, await vs(), bob.address, ethers.ZeroHash), "IsSuspended");
    });
    it("a hold on one token does not touch another, and does not stop minting", async () => {
      await hold(court);
      const id2 = await mint(bob, false, H("asset:bob"));
      expect(await core.held(id2)).to.equal(false);
      expect(await ext.stage(id2)).to.equal("Minted, waiting for verification");
    });
    it("one hold at a time; a lapsed or lifted hold can be followed by a new one", async () => {
      await hold(court, HOLD.Dispute, 5);
      await reverts(hold(court, HOLD.Succession, 5), "refused");
      await jump(6 * DAY);
      await hold(court, HOLD.Succession, 5);
      await core.connect(court).liftHold(id);
      await hold(court, HOLD.Dispute, 5);
    });
    it("only the authority that placed it lifts it, and lifting restores everything", async () => {
      await core.setAuthority(frank.address, true);
      await hold(court);
      await reverts(core.connect(frank).liftHold(id), "not the placer");
      await reverts(core.connect(alice).liftHold(id), "not the placer");
      await core.connect(court).liftHold(id);
      expect(await ext.stage(id)).to.equal("Active");
      await rent({ party: carol.address });
    });
    it("a hold lapses by itself when its term ends", async () => {
      await hold(court, HOLD.Dispute, 5);
      expect(await core.held(id)).to.equal(true);
      await jump(6 * DAY);
      expect(await core.held(id)).to.equal(false);
      expect(await ext.stage(id)).to.equal("Active");
    });
    it("a hold never changes an owner, a share or an agreement", async () => {
      await rent({ party: carol.address });
      const before = [await core.ownerOf(id), (await core.getOwners(id)).join(), await ag.agreementCount(id), await vs()];
      await hold(court);
      await core.connect(court).liftHold(id);
      expect([await core.ownerOf(id), (await core.getOwners(id)).join(), await ag.agreementCount(id), await vs()].join("|")).to.equal(before.join("|"));
    });
    it("the admin cannot place or lift a hold, and only the admin approves authorities", async () => {
      await reverts(core.placeHold(id, HOLD.Dispute, H("c"), H("r"), 5), "refused");
      await hold(court);
      await reverts(core.liftHold(id), "not the placer");
      await reverts(core.connect(bob).setAuthority(bob.address, true), "only the admin");
    });
  });

  // ============================================================================================
  describe("A: ownership", () => {
    it("activation needs a verified owner", async () => {
      const id2 = await mint(dan, false, H("asset:dan"));
      await attest(dan, SUBJ.Asset, H("asset:dan"));
      await reverts(core.connect(dan).activate(id2, await vs(id2)), "approver must be verified");
      await verifyOwner(dan);
      await core.connect(dan).activate(id2, await vs(id2));
      expect(await ext.stage(id2)).to.equal("Active");
    });
    it("activates once", async () => {
      await activate();
      await reverts(activate(), "WrongStage");
    });
    it("a share needs the giver AND the receiver", async () => {
      await activate();
      const d = shareData(alice, bob, 4000);
      await reverts(joint(await core.A_SHARE(), d, [alice]), "giver and receiver must approve");
      await reverts(joint(await core.A_SHARE(), d, [bob]), "giver and receiver must approve");
      await reverts(joint(await core.A_SHARE(), d, [carol, bob]), "giver and receiver must approve");
      await joint(await core.A_SHARE(), d, [alice, bob]);
      expect(await core.sharesOf(id, alice.address)).to.equal(6000n);
      expect(await core.sharesOf(id, bob.address)).to.equal(4000n);
    });
    it("even the lead cannot move another owner's interest", async () => {
      await activate();
      await shareTo(alice, bob, 3000);                  // alice 70, bob 30
      await reverts(joint(await core.A_SHARE(), shareData(bob, carol, 1000), [alice, carol]), "giver and receiver must approve");
    });
    it("whoever becomes an owner must be verified", async () => {
      await activate();
      await reverts(shareTo(alice, dan, 1000), "new owner must be verified");
    });
    it("shares always total 100% and cannot exceed what the giver holds", async () => {
      await activate();
      await reverts(shareTo(alice, bob, 10001), "amount exceeds giver share");
      await reverts(shareTo(alice, bob, 0), "amount exceeds giver share");
      await shareTo(alice, bob, 2500);
      await shareTo(bob, carol, 1000);
      const o = await core.getOwners(id);
      let t = 0n; for (const a of o) t += await core.sharesOf(id, a);
      expect(t).to.equal(10000n);
    });
    it("the token holder is a representative who stays while it holds an interest", async () => {
      await activate();
      await shareTo(alice, bob, 6000);                  // alice 40, bob 60: alice is still the holder
      expect(await core.ownerOf(id)).to.equal(alice.address);
      await shareTo(alice, bob, 4000);                  // alice has no interest left: the holder moves to bob
      expect(await core.ownerOf(id)).to.equal(bob.address);
      expect(await core.sharesOf(id, bob.address)).to.equal(10000n);
    });
    it("when the holder leaves a shared token the token goes to the owner above the threshold", async () => {
      await activate();
      await shareTo(alice, bob, 3000);                  // alice 70, bob 30
      await shareTo(alice, carol, 3000);                // alice 40, bob 30, carol 30
      await shareTo(bob, carol, 3000);                  // bob out: alice 40, carol 60
      await shareTo(alice, bob, 4000);                  // alice out: carol 60 holds more than 50%, bob 40
      expect(await core.ownerOf(id)).to.equal(carol.address);
    });
    it("changing the threshold is strict: more than max(threshold, 66%)", async () => {
      await activate();
      await reverts(core.connect(alice).setThreshold(id, await vs(), 6000), "shared tokens only");
      await shareTo(alice, bob, 3500);                  // alice 65, bob 35
      await reverts(core.connect(alice).setThreshold(id, await vs(), 6000), "NotAuthorized");
      await shareTo(bob, alice, 500);                   // alice 70
      await core.connect(alice).setThreshold(id, await vs(), 6000);
      const [th, strict] = await core.threshold(id);
      expect(th).to.equal(6000n); expect(strict).to.equal(6600n);
      await reverts(core.connect(alice).setThreshold(id, await vs(), 0), "threshold must be");
    });
    it("a sale of the shared token needs EVERY owner and a price reference", async () => {
      await activate();
      await shareTo(alice, bob, 4000);
      const act = await core.A_SELL();
      await reverts(joint(act, sellData(buyer), [alice]), "NotAuthorized");
      await reverts(joint(act, sellData(buyer, ethers.ZeroHash), [alice, bob]), "sale terms reference");
      await joint(act, sellData(buyer, H("price-agreement")), [alice, bob]);
      expect(await core.ownerOf(id)).to.equal(buyer.address);
      expect(await core.sharesOf(id, buyer.address)).to.equal(10000n);
      expect(await core.sharesOf(id, alice.address)).to.equal(0n);
      const sale = await core.lastSale(id);
      expect(sale.ref).to.equal(H("price-agreement")); expect(sale.to).to.equal(buyer.address);
    });
    it("a sale is only for shared tokens and only to a verified buyer who is not already an owner", async () => {
      await activate();
      await reverts(joint(await core.A_SELL(), sellData(buyer), [alice]), "shared tokens only");
      await shareTo(alice, bob, 4000);
      await reverts(joint(await core.A_SELL(), sellData(bob), [alice, bob]), "buyer already an owner");
      await reverts(joint(await core.A_SELL(), sellData(dan), [alice, bob]), "new owner must be verified");
    });
    it("a sole owner transfers the token, with optional terms", async () => {
      await activate();
      await reverts(core.connect(bob).transferToken(id, await vs(), carol.address, ethers.ZeroHash), "NotAuthorized");
      await reverts(core.connect(alice).transferToken(id, await vs(), dan.address, ethers.ZeroHash), "new owner must be verified");
      await core.connect(alice).transferToken(id, await vs(), bob.address, H("terms"));
      expect(await core.ownerOf(id)).to.equal(bob.address);
      expect((await core.lastSale(id)).ref).to.equal(H("terms"));
    });
    it("a transfer is refused while co-owners exist", async () => {
      await activate();
      await shareTo(alice, bob, 1000);
      await reverts(core.connect(alice).transferToken(id, await vs(), carol.address, ethers.ZeroHash), "co-owners exist");
    });
    it("a stale request is refused: current state decides, versions only catch the old", async () => {
      await activate();
      const old = await vs();
      await shareTo(alice, bob, 1000);
      await reverts(core.connect(alice).setThreshold(id, old, 5000), "StaleVersion");
      await reverts(core.connect(alice).transferToken(id, old, carol.address, ethers.ZeroHash), "StaleVersion");
    });
    it("owners and shares are capped, so every loop stays bounded", async () => {
      await activate();
      const max = Number(await core.MAX_OWNERS());
      const signers = await ethers.getSigners();
      // 20 owners in total: alice plus 19 verified wallets
      for (let i = 0; i < max - 1; i++) {
        const w = ethers.Wallet.createRandom().connect(ethers.provider);
        await alice.sendTransaction({ to: w.address, value: ethers.parseEther("1") });
        await verifyOwner(w);
        await joint(await core.A_SHARE(), shareData(alice, w, 100), [alice, w]);
      }
      expect((await core.getOwners(id)).length).to.equal(max);
      await reverts(shareTo(alice, bob, 100), "too many owners");
    });
    it("retiring is strict, needs nothing live, and freezes everything", async () => {
      await activate();
      await rent({ party: carol.address });
      await reverts(core.connect(alice).retire(id, await vs()), "end live agreements first");
      await ag.connect(alice).revoke(id, await vs(), 0);
      await core.connect(alice).retire(id, await vs());
      expect(await ext.stage(id)).to.equal("Ended");
      await reverts(rent({ party: carol.address }), "WrongStage");
    });
    it("tokenURI is live on-chain and carries the stage", async () => {
      const uri = await core.tokenURI(id);
      const json = JSON.parse(Buffer.from(uri.split(",")[1], "base64").toString());
      expect(json.attributes.find((a) => a.trait_type === "Stage").value).to.equal("Minted");
    });
  });

  // ============================================================================================
  describe("read and write sets: a change writes only what it read", () => {
    beforeEach(activate);
    it("a share that changes nothing outside A raises only A", async () => {
      const [a, b, c] = await vs();
      await shareTo(alice, bob, 2000);
      expect(await vs()).to.deep.equal([a + 1n, b, c]);
    });
    it("a sale that ends an agreement raises A and B together, and C stays", async () => {
      await shareTo(alice, bob, 4000);
      await rent({ party: carol.address, follows: false, endBy: ENDBY.Owner }, alice);
      const [a, b, c] = await vs();
      await joint(await core.A_SELL(), sellData(buyer), [alice, bob]);
      expect(await vs()).to.deep.equal([a + 1n, b + 1n, c]);
      expect(await ag.userOf(id)).to.equal(ZERO);
    });
    it("a sale that ends nothing raises only A", async () => {
      await shareTo(alice, bob, 4000);
      await rent({ party: carol.address, follows: true });
      const [a, b, c] = await vs();
      await joint(await core.A_SELL(), sellData(buyer), [alice, bob]);
      expect(await vs()).to.deep.equal([a + 1n, b, c]);
      expect(await ag.userOf(id)).to.equal(carol.address);          // the agreement follows the token
    });
    it("a share built before a rental is stale: a share reads B because it can end agreements", async () => {
      const old = await vs();
      const d = shareData(alice, bob, 1000);
      const act = await core.A_SHARE();
      const deadline = (await ethers.provider.getBlock("latest")).timestamp + 3600;
      const target = await core.getAddress();
      const sigs = [await sign(alice, target, act, d, old, deadline), await sign(bob, target, act, d, old, deadline)];
      await rent({ party: carol.address });                          // B moves
      await reverts(core.connect(frank).executeJoint(id, act, d, old, deadline, [alice.address, bob.address], sigs), "StaleVersion");
    });
    it("a delegate acting writes nothing and raises no version", async () => {
      await delegate({ party: bob.address, scope: H("display") });
      const before = await vs();
      await ag.connect(bob).actAsDelegate(id, before, H("display"), 0, ZERO);
      expect(await vs()).to.deep.equal(before);
    });
    it("an activate or threshold change raises only A", async () => {
      await shareTo(alice, bob, 2000);                     // alice 80
      const [a, b, c] = await vs();
      await core.connect(alice).setThreshold(id, [a, 0, 0], 7000);
      expect(await vs()).to.deep.equal([a + 1n, b, c]);   // B and C are not read, so a stale B or C does not matter
    });
    it("every approval signature dies with the versions it was built on", async () => {
      const v = await vs();
      const d = shareData(alice, bob, 500);
      const act = await core.A_SHARE();
      const deadline = (await ethers.provider.getBlock("latest")).timestamp + 3600;
      const target = await core.getAddress();
      const sigs = [await sign(alice, target, act, d, v, deadline), await sign(bob, target, act, d, v, deadline)];
      await core.connect(frank).executeJoint(id, act, d, v, deadline, [alice.address, bob.address], sigs);
      await reverts(core.connect(frank).executeJoint(id, act, d, v, deadline, [alice.address, bob.address], sigs), "StaleVersion");
    });
    it("approvals are bound to the deadline", async () => {
      const v = await vs();
      const d = shareData(alice, bob, 500);
      const act = await core.A_SHARE();
      const deadline = (await ethers.provider.getBlock("latest")).timestamp + 10;
      const target = await core.getAddress();
      const sigs = [await sign(alice, target, act, d, v, deadline), await sign(bob, target, act, d, v, deadline)];
      await jump(60);
      await reverts(core.connect(frank).executeJoint(id, act, d, v, deadline, [alice.address, bob.address], sigs), "approvals not valid");
    });
  });

  // ============================================================================================
  describe("B: rental, custody, delegation", () => {
    beforeEach(activate);
    it("a rental needs a fee reference and is use only; the owner is unchanged", async () => {
      await reverts(rent({ party: carol.address, fee: ethers.ZeroHash }), "fee reference");
      await rent({ party: carol.address, until: (await ethers.provider.getBlock("latest")).timestamp + DAY });
      expect(await ag.userOf(id)).to.equal(carol.address);
      expect(await core.ownerOf(id)).to.equal(alice.address);
      expect(await ag.canUse(id, carol.address)).to.equal(true);
      expect(await ag.canUse(id, alice.address)).to.equal(false);
    });
    it("a rental ends by itself when its term passes: no transaction", async () => {
      await rent({ party: carol.address, until: (await ethers.provider.getBlock("latest")).timestamp + DAY });
      const before = await vs();
      await jump(2 * DAY);
      expect(await ag.userOf(id)).to.equal(ZERO);
      expect(await ag.canUse(id, alice.address)).to.equal(true);
      expect(await vs()).to.deep.equal(before);
    });
    it("an exclusive rental is alone", async () => {
      await rent({ party: carol.address });
      await reverts(rent({ party: bob.address }), "exclusive rental");
      await reverts(rent({ party: bob.address, nx: true }), "exclusive rental");
    });
    it("non-exclusive rentals run side by side, and never mix with an exclusive one", async () => {
      await rent({ party: carol.address, nx: true });
      await rent({ party: bob.address, nx: true });
      expect(await ag.canUse(id, carol.address)).to.equal(true);
      expect(await ag.canUse(id, bob.address)).to.equal(true);
      await reverts(rent({ party: dan.address }), "exclusive rental cannot run alongside");
    });
    it("custody is possession only: it does not stop a rental, and one custodian at most", async () => {
      await custody({ party: bob.address });
      expect(await ag.custodianOf(id)).to.equal(bob.address);
      await rent({ party: carol.address });                          // possession and use are different
      expect(await ag.canUse(id, bob.address)).to.equal(false);      // the custodian has no right to use
      expect(await ag.canUse(id, carol.address)).to.equal(true);
      await reverts(custody({ party: dan.address }), "already held by a custodian");
    });
    it("a pending rental starts only when the other party accepts, and rechecks the clash", async () => {
      await rent({ party: carol.address, needsAcc: true });
      expect(await ag.userOf(id)).to.equal(ZERO);
      await reverts(ag.connect(bob).accept(id, await vs(), 0), "only the other party");
      await ag.connect(carol).accept(id, await vs(), 0);
      expect(await ag.userOf(id)).to.equal(carol.address);
    });
    it("acceptance reads only B", async () => {
      await rent({ party: carol.address, needsAcc: true });
      await shareTo(alice, bob, 1000);                 // A moves, B does not
      const [, b] = await vs();
      await ag.connect(carol).accept(id, [0, b, 0], 0);
    });
    it("who can end a rental is the agreement's own rule", async () => {
      await rent({ party: carol.address, endBy: ENDBY.Party });
      await reverts(ag.connect(alice).revoke(id, await vs(), 0), "only the other party");
      await ag.connect(carol).revoke(id, await vs(), 0);
      await rent({ party: carol.address, endBy: ENDBY.Owner });
      await reverts(ag.connect(carol).revoke(id, await vs(), 1), "only the owners above");
      await ag.connect(alice).revoke(id, await vs(), 1);
    });
    it("an agreement that does not follow the token ends when the holder changes; one that follows stays", async () => {
      await rent({ party: carol.address, follows: true, nx: true });
      await custody({ party: bob.address, follows: false });
      await core.connect(alice).transferToken(id, await vs(), buyer.address, ethers.ZeroHash);
      expect(await ag.userOf(id)).to.equal(carol.address);
      expect(await ag.custodianOf(id)).to.equal(ZERO);
    });
    it("a delegation never follows the token, lapses with its delegators, and acts within its scope", async () => {
      await delegate({ party: bob.address, scope: H("display"), follows: true, valueCap: 100 });
      await ag.connect(bob).actAsDelegate(id, await vs(), H("display"), 50, ZERO);
      await reverts(ag.connect(bob).actAsDelegate(id, await vs(), H("display"), 500, ZERO), "above the delegation's cap");
      await reverts(ag.connect(bob).actAsDelegate(id, await vs(), H("manage"), 1, ZERO), "holds no delegation");
      await core.connect(alice).transferToken(id, await vs(), buyer.address, ethers.ZeroHash);
      await reverts(ag.connect(bob).actAsDelegate(id, await vs(), H("display"), 1, ZERO), "holds no delegation");
    });
    it("a delegation under the Lapse policy lapses when its delegators lose authority", async () => {
      await shareTo(alice, bob, 3000);
      await delegate({ party: carol.address, scope: H("display"), policy: 0 });
      await ag.connect(carol).actAsDelegate(id, await vs(), H("display"), 0, ZERO);
      await shareTo(alice, bob, 3000);                  // alice 40, bob 60: alice no longer holds authority
      await reverts(ag.connect(carol).actAsDelegate(id, await vs(), H("display"), 0, ZERO), "lapsed");
    });
    it("a rights-holder action cannot be delegated by an owner", async () => {
      await reverts(delegate({ party: bob.address, scope: H("grant licences") }), "rights-holder action");
    });
    it("an extension adds time to a live agreement that has an end date", async () => {
      const t = (await ethers.provider.getBlock("latest")).timestamp;
      await rent({ party: carol.address, until: t + DAY });
      await ag.connect(alice).extend(id, await vs(), 0, DAY);
      const [g] = await ag.getAgreement(id, 0);
      expect(g.until > BigInt(t + DAY)).to.equal(true);
    });
    it("a rental that rests on a licence needs that licence live, and reads C", async () => {
      await reverts(rent({ party: carol.address, licence: 1 }), "live linked licence");
      await rt.connect(dan).grantLicence(id, await vs(), R.Copyright, carol.address, H("print"), WORLD, false, false, 0, ethers.ZeroHash);
      await rent({ party: carol.address, licence: 1 });
    });
    it("agreements are capped per token", async () => {
      const max = Number(await ag.MAX_AGREEMENTS());
      for (let i = 0; i < max; i++) await delegate({ party: bob.address, scope: ethers.id("s" + i) });
      await reverts(delegate({ party: bob.address, scope: H("one-more") }), "too many agreements");
    });
    it("nothing is live unless the token is Active", async () => {
      const id2 = await mint(alice, false, H("asset:two"));
      await attest(alice, SUBJ.Asset, H("asset:two"));
      await reverts(ag.connect(alice).grantRental(id2, await vs(id2), na({ party: carol.address })), "WrongStage");
    });
    it("an owner who is not verified cannot grant", async () => {
      await ver.connect(alice).revoke((await ver.attestationIds(SUBJ.Owner, keyOfAddr(alice.address)))[0]);
      await reverts(rent({ party: carol.address }), "approver must be verified");
    });
  });

  // ============================================================================================
  describe("C: rights over the work, Separate mode", () => {
    beforeEach(activate);
    it("the holder of the right approves alone; owner shares do not count", async () => {
      await reverts(rt.connect(alice).grantLicence(id, await vs(), R.Copyright, carol.address, H("print"), WORLD, false, false, 0, ethers.ZeroHash), "holder of that right");
      await rt.connect(dan).grantLicence(id, await vs(), R.Copyright, carol.address, H("print"), WORLD, false, false, 0, ethers.ZeroHash);
      expect(await rt.hasOpen(id)).to.equal(true);
    });
    it("a registered right needs its registry reference", async () => {
      await reverts(rt.connect(erin).grantLicence(id, await vs(), R.Trademark, carol.address, H("name"), WORLD, false, false, 0, ethers.ZeroHash), "registry reference");
      await rt.connect(erin).grantLicence(id, await vs(), R.Trademark, carol.address, H("name"), WORLD, false, false, 0, H("TM-123"));
    });
    it("an unclaimed right has nobody who can act", async () => {
      await reverts(rt.connect(alice).grantLicence(id, await vs(), R.Patent, carol.address, H("x"), WORLD, false, false, 0, H("PAT-1")), "holder of that right");
    });
    it("no two live exclusive licences overlap", async () => {
      await rt.connect(dan).grantLicence(id, await vs(), R.Copyright, carol.address, H("print"), WORLD, true, false, 0, ethers.ZeroHash);
      await reverts(rt.connect(dan).grantLicence(id, await vs(), R.Copyright, bob.address, H("print"), ethers.id("India"), false, false, 0, ethers.ZeroHash), "conflicts");
      await rt.connect(dan).grantLicence(id, await vs(), R.Copyright, bob.address, H("stream"), WORLD, true, false, 0, ethers.ZeroHash);
    });
    it("an assignment moves the right, ends its delegations, and licences stay", async () => {
      await rt.connect(dan).delegateRight(id, await vs(), R.Copyright, bob.address, H("grant licences"), 0);
      await rt.connect(dan).grantLicence(id, await vs(), R.Copyright, carol.address, H("print"), WORLD, false, false, 0, ethers.ZeroHash);
      await rt.connect(dan).assignRight(id, await vs(), R.Copyright, frank.address, ethers.ZeroHash);
      expect(await rt.holderOf(id, R.Copyright)).to.equal(frank.address);
      const [d] = await rt.getWork(id, 0);
      const [, dLive] = await rt.getWork(id, 0);
      expect(dLive).to.equal(false);                                 // the delegation ended
      const [, lLive] = await rt.getWork(id, 1);
      expect(lLive).to.equal(true);                                  // the licence stays
      expect(await core.ownerOf(id)).to.equal(alice.address);        // the token owner is unchanged
    });
    it("an owner-class scope cannot be delegated by the rights holder", async () => {
      await reverts(rt.connect(dan).delegateRight(id, await vs(), R.Copyright, bob.address, H("list for sale"), 0), "owner action");
    });
    it("work-side actions stop while the rights claim is unverified", async () => {
      await ver.connect(alice).revoke((await ver.attestationIds(SUBJ.Rights, keyOfId(id)))[0]);
      await reverts(rt.connect(dan).grantLicence(id, await vs(), R.Copyright, carol.address, H("print"), WORLD, false, false, 0, ethers.ZeroHash), "rights holder claim is not verified");
      await rent({ party: carol.address });                          // the owner side is unaffected
    });
    it("a licence can be ended by the holder only", async () => {
      await rt.connect(dan).grantLicence(id, await vs(), R.Copyright, carol.address, H("print"), WORLD, false, false, 0, ethers.ZeroHash);
      await reverts(rt.connect(alice).revokeWork(id, await vs(), 0), "holder of that right");
      await rt.connect(dan).revokeWork(id, await vs(), 0);
      expect(await rt.hasOpen(id)).to.equal(false);
    });
    it("a licence that follows the token belongs to whoever holds it now", async () => {
      await rt.connect(dan).grantLicence(id, await vs(), R.Copyright, ZERO, H("adapt"), WORLD, false, true, 0, ethers.ZeroHash);
      expect(await rt.licenseeOf(id, 0)).to.equal(alice.address);
      await core.connect(alice).transferToken(id, await vs(), bob.address, ethers.ZeroHash);
      expect(await rt.licenseeOf(id, 0)).to.equal(bob.address);
    });
    it("Separate mode: no right can be attached", async () => {
      await reverts(rt.connect(dan).attachRight(id, await vs(), R.Copyright, H("assignment"), ethers.ZeroHash), "Separate mode");
    });
  });

  // ============================================================================================
  describe("C: rights over the work, Attached mode (one signed assignment per right)", () => {
    let attId;
    beforeEach(async () => {
      attId = await mint(alice, true, H("asset:attached"));
      await attest(alice, SUBJ.Asset, H("asset:attached"));
      await attest(alice, SUBJ.Rights, keyOfId(attId));
      id = attId;
      await activate();
    });
    it("a right is pending until its assignment is effective; the creator keeps authority until then", async () => {
      expect(await rt.isEffective(id, R.Copyright)).to.equal(false);
      await rt.connect(dan).grantLicence(id, await vs(), R.Copyright, carol.address, H("print"), WORLD, false, false, 0, ethers.ZeroHash);
    });
    it("a copyright assignment alone makes it effective; the owners then act as the holder", async () => {
      await reverts(rt.connect(dan).attachRight(id, await vs(), R.Copyright, ethers.ZeroHash, ethers.ZeroHash), "own signed assignment");
      await rt.connect(dan).attachRight(id, await vs(), R.Copyright, H("signed-copyright"), ethers.ZeroHash);
      expect(await rt.isEffective(id, R.Copyright)).to.equal(true);
      expect(await rt.holderOf(id, R.Copyright)).to.equal(alice.address);
      await reverts(rt.connect(dan).grantLicence(id, await vs(), R.Copyright, carol.address, H("print"), WORLD, false, false, 0, ethers.ZeroHash), "attached to the token");
      await rt.connect(alice).grantLicence(id, await vs(), R.Copyright, carol.address, H("print"), WORLD, false, false, 0, ethers.ZeroHash);
    });
    it("a trademark needs a registry change record as well, and stays pending without it", async () => {
      await rt.connect(erin).attachRight(id, await vs(), R.Trademark, H("signed-tm"), ethers.ZeroHash);
      expect(await rt.isEffective(id, R.Trademark)).to.equal(false);
      expect((await rt.attachmentOf(id, R.Trademark)).ref).to.equal(H("signed-tm"));
      await rt.connect(erin).grantLicence(id, await vs(), R.Trademark, carol.address, H("name"), WORLD, false, false, 0, H("TM-1"));   // erin still holds it
      await rt.connect(erin).attachRight(id, await vs(), R.Trademark, ethers.ZeroHash, H("registry-change-9"));
      expect(await rt.isEffective(id, R.Trademark)).to.equal(true);
      await reverts(rt.connect(erin).grantLicence(id, await vs(), R.Trademark, bob.address, H("logo"), WORLD, false, false, 0, H("TM-2")), "attached to the token");
    });
    it("each right has its own assignment: attaching one does not attach another", async () => {
      await rt.connect(dan).attachRight(id, await vs(), R.Copyright, H("signed-copyright"), ethers.ZeroHash);
      expect(await rt.isEffective(id, R.Trademark)).to.equal(false);
      await rt.connect(erin).grantLicence(id, await vs(), R.Trademark, carol.address, H("name"), WORLD, false, false, 0, H("TM-1"));
    });
    it("an attached right cannot be assigned to a third party", async () => {
      await rt.connect(dan).attachRight(id, await vs(), R.Copyright, H("signed-copyright"), ethers.ZeroHash);
      await reverts(rt.connect(alice).assignRight(id, await vs(), R.Copyright, frank.address, ethers.ZeroHash), "attached to the token");
      await reverts(rt.connect(dan).attachRight(id, await vs(), R.Copyright, H("again"), ethers.ZeroHash), "attached");
    });
    it("with a split ownership, only owners above the threshold act as the holder", async () => {
      await rt.connect(dan).attachRight(id, await vs(), R.Copyright, H("signed-copyright"), ethers.ZeroHash);
      await shareTo(alice, bob, 4000);                                   // alice 60, bob 40
      await reverts(rt.connect(bob).grantLicence(id, await vs(), R.Copyright, carol.address, H("print"), WORLD, false, false, 0, ethers.ZeroHash), "attached to the token");
      await rt.connect(alice).grantLicence(id, await vs(), R.Copyright, carol.address, H("print"), WORLD, false, false, 0, ethers.ZeroHash);
    });
    it("a change of token holder is a write to C when a right is attached and effective", async () => {
      await rt.connect(dan).attachRight(id, await vs(), R.Copyright, H("signed-copyright"), ethers.ZeroHash);
      const [a, b, c] = await vs();
      await core.connect(alice).transferToken(id, await vs(), bob.address, ethers.ZeroHash);
      expect(await vs()).to.deep.equal([a + 1n, b, c + 1n]);
      expect(await rt.holderOf(id, R.Copyright)).to.equal(bob.address);
    });
    it("a request built on an old C is stale when the token changes hands", async () => {
      await rt.connect(dan).attachRight(id, await vs(), R.Copyright, H("signed-copyright"), ethers.ZeroHash);
      const old = await vs();
      await core.connect(alice).transferToken(id, await vs(), bob.address, ethers.ZeroHash);
      await reverts(rt.connect(bob).grantLicence(id, old, R.Copyright, carol.address, H("print"), WORLD, false, false, 0, ethers.ZeroHash), "StaleVersion");
    });
    it("an attached-right action reads A, so a pending request dies when the owners change", async () => {
      await rt.connect(dan).attachRight(id, await vs(), R.Copyright, H("signed-copyright"), ethers.ZeroHash);
      const old = await vs();
      await shareTo(alice, bob, 1000);
      await reverts(rt.connect(alice).grantLicence(id, old, R.Copyright, carol.address, H("print"), WORLD, false, false, 0, ethers.ZeroHash), "StaleVersion");
    });
    it("a separate-mode token's holder change does not write C", async () => {
      const sep = await mint(bob, false, H("asset:sep"));
      await attest(bob, SUBJ.Asset, H("asset:sep"));
      await core.connect(bob).activate(sep, await vs(sep));
      const [a, b, c] = await vs(sep);
      await core.connect(bob).transferToken(sep, await vs(sep), carol.address, ethers.ZeroHash);
      expect(await vs(sep)).to.deep.equal([a + 1n, b, c]);
    });
  });

  // ============================================================================================
  describe("gas guard: loops stay bounded at the caps", () => {
    it("the worst-case exclusive-licence invariant check fits in a block", async () => {
      await activate();
      const max = Number(await rt.MAX_WORKS());
      for (let i = 0; i < max - 1; i++) {
        await rt.connect(dan).grantLicence(id, await vs(), R.Copyright, bob.address, ethers.id("scope" + i), WORLD, true, false, 0, ethers.ZeroHash);
      }
      const tx = await rt.connect(dan).grantLicence(id, await vs(), R.Copyright, carol.address, ethers.id("last"), WORLD, true, false, 0, ethers.ZeroHash);
      const rc = await tx.wait();
      console.log("      gas for the worst-case licence commit:", rc.gasUsed.toString());
      expect(rc.gasUsed < 5_000_000n).to.equal(true);
      await reverts(rt.connect(dan).grantLicence(id, await vs(), R.Copyright, carol.address, H("over"), WORLD, true, false, 0, ethers.ZeroHash), "too many records");
    });
  });
});
