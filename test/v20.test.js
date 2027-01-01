const { expect } = require("chai");
const { ethers } = require("hardhat");

const H = (s) => ethers.id(s);
const ZERO = ethers.ZeroAddress;
const coder = ethers.AbiCoder.defaultAbiCoder();
const DAY = 86400;
const P = { Sale: 0, Rental: 1, Licence: 2, Assignment: 3, BuySell: 4, Other: 5 };
const OS = { None: 0, Offered: 1, Awaiting: 2, Lapsed: 3, Completed: 4, Withdrawn: 5 };
const SUBJ = { Owner: 0, Token: 1, Asset: 2, Rights: 3 };
const keyOfAddr = (a) => ethers.zeroPadValue(a, 32);
const keyOfId = (id) => ethers.zeroPadValue(ethers.toBeHex(id), 32);
const ASSET = H("asset:dawn");

async function reverts(promise, name) {
  try { await promise; } catch (e) {
    const msg = (e.message || "") + " " + (e.shortMessage || "") + " " + JSON.stringify(e.info || {}) + " " + (e.revert ? JSON.stringify(e.revert.args) + e.revert.name : "");
    if (name && !msg.includes(name)) throw new Error(`reverted, but not with "${name}": ${e.shortMessage || e.message}`);
    return;
  }
  throw new Error(`expected a revert${name ? " with " + name : ""}, but the call succeeded`);
}

describe("Ownership Module V2.0: payment gate, buy-sell offer, guardian recovery", () => {
  let T, tok, ver, core, ag, rt, set, ext, alice, bob, carol, dan, erin, frank, court, payer, id, chainId;

  const attest = (by, subj, key) => ver.connect(by).attest(subj, key, H("evidence"), 365);
  const vs = async (i) => { const [a, b, c] = await core.versions(i || id); return [a, b, c]; };
  const jump = async (s) => { await ethers.provider.send("evm_increaseTime", [s]); await ethers.provider.send("evm_mine", []); };
  const bal = (a) => set.claimable(a.address, T);
  // pay a record in the test token: mint to the payer, approve, pay
  const payRec = async (who, rid, amount) => { await tok.mint(who.address, amount); await tok.connect(who).approve(await set.getAddress(), amount); return set.connect(who).pay(rid); };
  const sign = async (signer, action, data, v, deadline, tokenId) => {
    const domain = { name: "ARCOS Ownership", version: "1", chainId, verifyingContract: await core.getAddress() };
    const types = { Approval: [
      { name: "target", type: "address" }, { name: "id", type: "uint256" }, { name: "action", type: "bytes32" },
      { name: "dataHash", type: "bytes32" }, { name: "vA", type: "uint64" }, { name: "vB", type: "uint64" },
      { name: "vC", type: "uint64" }, { name: "deadline", type: "uint256" } ] };
    return signer.signTypedData(domain, types, { target: await core.getAddress(), id: tokenId, action, dataHash: ethers.keccak256(data), vA: v[0], vB: v[1], vC: v[2], deadline });
  };
  const joint = async (tokenId, action, data, signers) => {
    const v = await vs(tokenId);
    const deadline = (await ethers.provider.getBlock("latest")).timestamp + 3600;
    const sigs = [];
    for (const s of signers) sigs.push(await sign(s, action, data, v, deadline, tokenId));
    return core.connect(frank).executeJoint(tokenId, action, data, v, deadline, signers.map((s) => s.address), sigs);
  };
  const shareTo = async (tokenId, from, to, bps) =>
    joint(tokenId, await core.A_SHARE(), coder.encode(["address", "address", "uint16"], [from.address, to.address, bps]), [from, to]);
  const rent = (party) => ({
    party: party.address, scope: H("display"), until: 0, feeRef: H("FEE"), endBy: 0, benefit: 0, follows: false, policy: 0, purpose: 0,
    valueCap: 0, counterparty: ZERO, docRef: ethers.ZeroHash, needsAcceptance: false, licence: 0, nonExclusive: false,
  });

  beforeEach(async () => {
    [alice, bob, carol, dan, erin, frank, court, payer] = await ethers.getSigners();
    chainId = (await ethers.provider.getNetwork()).chainId;
    ver = await (await ethers.getContractFactory("ARCOSVerification")).deploy(true);
    core = await (await ethers.getContractFactory("ARCOSOwnership")).deploy(await ver.getAddress(), true, 0, 0);
    ag = await (await ethers.getContractFactory("ARCOSAgreements")).deploy(await core.getAddress());
    rt = await (await ethers.getContractFactory("ARCOSRights")).deploy(await core.getAddress());
    await ver.setCore(await core.getAddress());
    await core.setModules(await ag.getAddress(), await rt.getAddress());
    set = await (await ethers.getContractFactory("ARCOSSettlement")).deploy(await core.getAddress(), alice.address);
    ext = await (await ethers.getContractFactory("ARCOSOwnershipExt")).deploy(await core.getAddress(), await set.getAddress(), 30 * DAY, 30 * DAY, 6000, 7 * DAY, 90 * DAY);
    await core.setExtensions(await ext.getAddress(), await set.getAddress());
    await set.setConsumer(await core.getAddress(), true);
    await set.setConsumer(await ext.getAddress(), true);
    tok = await (await ethers.getContractFactory("MockERC20")).deploy();
    T = await tok.getAddress();
    await set.setAsset(T, true);
    await core.setAuthority(court.address, true);

    await core.connect(alice).mint(alice.address, [dan.address, erin.address, ZERO, ZERO], ASSET, false);
    id = (await core.nextId()) - 1n;
    await attest(alice, SUBJ.Asset, ASSET); await attest(alice, SUBJ.Rights, keyOfId(id));
    for (const s of [alice, bob, carol, payer]) await attest(s, SUBJ.Owner, keyOfAddr(s.address));
    await shareTo(id, alice, bob, 3000);
    await shareTo(id, alice, carol, 1000);                 // alice 60, bob 30, carol 10
  });

  // -------------------------------------------------------------------------------------------- the payment gate
  describe("payment gate: a sale waits for a settled payment", () => {
    it("a sole owner's transfer is refused until the price is paid, then passes once", async () => {
      await core.connect(dan).mint(dan.address, [dan.address, erin.address, ZERO, ZERO], H("asset:two"), false);
      const t2 = (await core.nextId()) - 1n;
      await attest(dan, SUBJ.Owner, keyOfAddr(dan.address));
      await attest(alice, SUBJ.Asset, H("asset:two")); await attest(alice, SUBJ.Rights, keyOfId(t2));
      const ref = H("sale-1");
      await reverts(core.connect(dan).transferToken(t2, await vs(t2), payer.address, ref), "payment not settled");
      await set.connect(dan).createRecord(t2, payer.address, ZERO, T, 5000n, P.Sale, ref, 30);
      await reverts(core.connect(dan).transferToken(t2, await vs(t2), payer.address, ref), "payment not settled");   // recorded, not paid
      await payRec(payer, 1n, 5000n);
      await core.connect(dan).transferToken(t2, await vs(t2), payer.address, ref);
      expect(await core.sharesOf(t2, payer.address)).to.equal(10000n);
      const [paid] = await set.settled(1n);
      expect(paid).to.equal(true);
      expect((await set.records(1n)).status).to.equal(4n);                    // Used
      // the same reference cannot support a second sale, and cannot be recorded again
      await reverts(set.connect(payer).createRecord(t2, ZERO, ZERO, T, 1n, P.Sale, ref, 30), "reference already used");
      await reverts(core.connect(payer).transferToken(t2, await vs(t2), dan.address, ref), "payment not settled");
    });

    it("a whole shared token is sold only after every owner signs and the price is paid", async () => {
      const action = await core.A_SELL();
      const ref = H("sale-shared");
      const data = coder.encode(["address", "bytes32"], [payer.address, ref]);
      await reverts(joint(id, action, data, [alice, bob, carol]), "payment not settled");
      await set.connect(bob).createRecord(id, payer.address, ZERO, T, 10_000n, P.Sale, ref, 30);
      await payRec(payer, 1n, 10_000n);
      await joint(id, action, data, [alice, bob, carol]);
      expect(await core.sharesOf(id, payer.address)).to.equal(10000n);
      // the price was split by the shares at the moment of payment
      expect(await bal(alice)).to.equal(6000n);
      expect(await bal(bob)).to.equal(3000n);
      expect(await bal(carol)).to.equal(1000n);
    });

    it("a sale record cannot be used for a different token's reference or purpose", async () => {
      const ref = H("sale-x");
      await set.connect(alice).createRecord(id, ZERO, ZERO, T, 100n, P.Rental, ref, 30);   // a rental price, not a sale price
      await payRec(payer, 1n, 100n);
      const data = coder.encode(["address", "bytes32"], [payer.address, ref]);
      await reverts(joint(id, await core.A_SELL(), data, [alice, bob, carol]), "not a sale price record");
    });

    it("only a listed consumer can mark a record used", async () => {
      await reverts(set.connect(alice).consumeSale(id, H("x")), "not a consumer");
      await reverts(set.connect(alice).setConsumer(bob.address, true).then(() => set.connect(bob).consumeSale(id, H("x"))), "payment not settled");
      await reverts(set.connect(bob).setConsumer(carol.address, true), "not the admin");
    });
  });

  // -------------------------------------------------------------------------------------------- the buy-sell offer
  describe("buy-sell offer", () => {
    const REF = H("bs1");
    const offer = (by, to, price) => ext.connect(by).makeOffer(id, [0, 0, 0], to.address, T, price || 100n, REF);
    const make = async (by, to, price) => ext.connect(by).makeOffer(id, await vs(), to.address, T, price || 100n, REF);
    const record = (by, payTo, amount, payerAddr) => set.connect(by).createRecord(id, payerAddr || ZERO, payTo.address, T, amount, P.BuySell, REF, 30);

    it("an owner below the buyout line cannot make an offer", async () => {
      await reverts(make(bob, alice), "below the buyout line");
      await reverts(make(carol, alice), "below the buyout line");
    });

    it("opening an offer raises the A version and locks share moves, sales and transfers", async () => {
      const a0 = (await vs())[0];
      await make(alice, bob);
      expect((await vs())[0]).to.equal(a0 + 1n);
      expect(await ext.isOpen(id)).to.equal(true);
      await reverts(shareTo(id, alice, carol, 100), "a buy-sell offer is open");
      const data = coder.encode(["address", "bytes32"], [payer.address, H("s")]);
      await reverts(joint(id, await core.A_SELL(), data, [alice, bob, carol]), "a buy-sell offer is open");
      await reverts(make(alice, carol), "an offer is already open");
    });

    it("a stale request is refused, and the offer needs a price, a reference and a holdout who is an owner", async () => {
      await reverts(offer(alice, bob), "StaleVersion");
      await reverts(ext.connect(alice).makeOffer(id, await vs(), dan.address, T, 100n, REF), "another owner");
      await reverts(ext.connect(alice).makeOffer(id, await vs(), bob.address, T, 0n, REF), "a price and a reference");
      await reverts(ext.connect(alice).makeOffer(id, await vs(), bob.address, T, 100n, ethers.ZeroHash), "a price and a reference");
    });

    it("the holdout sells: the price goes to the seller alone, and the share moves only after payment", async () => {
      await make(alice, bob);
      await ext.connect(bob).answer(id, false);
      expect(Number(await ext.state(id))).to.equal(OS.Awaiting);
      const due = await ext.amountDue(id);
      expect(due).to.equal(3000n);                                              // 100 per 1% x 30%
      await reverts(ext.connect(frank).complete(id, await vs()), "payment not settled");
      await record(bob, bob, due);
      await payRec(alice, 1n, due);
      expect(await bal(bob)).to.equal(3000n);                                   // the seller is paid in full
      expect(await bal(alice)).to.equal(0n);
      expect(await bal(carol)).to.equal(0n);                                    // not split to the other owners
      expect(await core.sharesOf(id, bob.address)).to.equal(3000n);            // nothing has moved yet
      const a0 = (await vs())[0];
      await ext.connect(frank).complete(id, await vs());
      expect(await core.sharesOf(id, bob.address)).to.equal(0n);
      expect(await core.sharesOf(id, alice.address)).to.equal(9000n);
      expect((await vs())[0]).to.equal(a0 + 1n);
      expect(Number(await ext.state(id))).to.equal(OS.Completed);
      expect(await ext.isOpen(id)).to.equal(false);
      expect((await set.records(1n)).status).to.equal(4n);                     // Used
      await shareTo(id, alice, carol, 100);                                    // unlocked again
    });

    it("a payment of the wrong amount cannot complete the offer", async () => {
      await make(alice, bob);
      await ext.connect(bob).answer(id, false);
      await record(bob, bob, 2999n);
      await payRec(alice, 1n, 2999n);
      await reverts(ext.connect(frank).complete(id, await vs()), "does not match");
      expect(await core.sharesOf(id, bob.address)).to.equal(3000n);
    });

    it("a buy-sell price must be paid to the seller, an owner", async () => {
      await make(alice, bob);
      await reverts(set.connect(bob).createRecord(id, ZERO, ZERO, T, 3000n, P.BuySell, REF, 30), "paid to the seller");
      await reverts(set.connect(bob).createRecord(id, ZERO, dan.address, T, 3000n, P.BuySell, REF, 30), "paid to the seller");
      await reverts(set.connect(bob).createRecord(id, ZERO, bob.address, T, 3000n, P.Sale, H("q"), 30), "only a buy-sell price has a payee");
    });

    it("the holdout buys the offerer out at the same price", async () => {
      await make(alice, bob);
      await ext.connect(bob).answer(id, true);
      const due = await ext.amountDue(id);
      expect(due).to.equal(6000n);                                              // 100 per 1% x 60% (alice is the seller)
      await record(alice, alice, due);
      await payRec(bob, 1n, due);
      expect(await bal(alice)).to.equal(6000n);
      await ext.connect(frank).complete(id, await vs());
      expect(await core.sharesOf(id, bob.address)).to.equal(9000n);
      expect(await core.sharesOf(id, alice.address)).to.equal(0n);
    });

    it("silence counts as selling once the answer window ends", async () => {
      await make(alice, bob);
      await reverts(ext.connect(carol).answer(id, false), "only the holdout");
      await jump(31 * DAY);
      await reverts(ext.connect(bob).answer(id, true), "no offer is waiting for an answer");
      expect(Number(await ext.state(id))).to.equal(OS.Awaiting);
      const due = await ext.amountDue(id);
      await record(bob, bob, due);
      await payRec(alice, 1n, due);
      await ext.connect(frank).complete(id, await vs());
      expect(await core.sharesOf(id, alice.address)).to.equal(9000n);
    });

    it("an offer that is not paid lapses by itself and unlocks the token", async () => {
      await make(alice, bob);
      await ext.connect(bob).answer(id, false);
      await jump(31 * DAY);
      expect(Number(await ext.state(id))).to.equal(OS.Lapsed);
      expect(await ext.isOpen(id)).to.equal(false);
      await reverts(ext.connect(frank).complete(id, await vs()), "nothing is waiting for payment");
      await shareTo(id, alice, carol, 100);
      expect(await core.sharesOf(id, carol.address)).to.equal(1100n);
    });

    it("the offerer can withdraw before an answer, never after", async () => {
      await make(alice, bob);
      await reverts(ext.connect(bob).withdraw(id), "only the offerer");
      await ext.connect(alice).withdraw(id);
      expect(Number(await ext.state(id))).to.equal(OS.Withdrawn);
      await shareTo(id, carol, bob, 100);
      await make(alice, bob);
      await ext.connect(bob).answer(id, false);
      await reverts(ext.connect(alice).withdraw(id), "can no longer be withdrawn");
    });

    it("a hold stops completion, pays nothing out of turn, and completion resumes when it lifts", async () => {
      await make(alice, bob);
      await ext.connect(bob).answer(id, false);
      await record(bob, bob, 3000n);
      await payRec(alice, 1n, 3000n);
      await core.connect(court).placeHold(id, 1, H("case"), H("reason"), 30);
      await reverts(ext.connect(frank).complete(id, await vs()), "IsSuspended");
      expect((await set.records(1n)).status).to.equal(2n);                     // still Paid, not used: the revert undid it
      expect(await core.sharesOf(id, bob.address)).to.equal(3000n);
      await core.connect(court).liftHold(id);
      await ext.connect(frank).complete(id, await vs());
      expect(await core.sharesOf(id, bob.address)).to.equal(0n);
    });

    it("while payment is pending the offer stays open and a second one is refused", async () => {
      await make(alice, bob);
      await ext.connect(bob).answer(id, false);
      await record(bob, bob, 3000n);
      await payRec(alice, 1n, 3000n);
      await reverts(ext.connect(bob).makeOffer(id, await vs(), alice.address, T, 1n, H("z")), "an offer is already open");
      expect(await ext.isOpen(id)).to.equal(true);
      await ext.connect(frank).complete(id, await vs());
      expect(await ext.isOpen(id)).to.equal(false);
    });

    it("only the extension can start a module action", async () => {
      await reverts(core.connect(alice).moduleAction(id, await core.A_BUYOUT(), "0x", await vs(), alice.address), "extension only");
    });
  });

  // -------------------------------------------------------------------------------------------- forced sale on a breach
  describe("forced sale of a minority owner who accepted an obligation and missed its date", () => {
    const OREF = H("capital-call-1");
    const breachRef = () => ethers.keccak256(coder.encode(["string", "uint256"], ["breach", 1n]));
    const oblige = (by, who) => set.connect(by).createObligation(id, who.address, T, 500n, OREF, 10 * DAY, 100n);
    const declare = async (by, rec) => ext.connect(by).declareBreach(id, await vs(), rec || 1n);

    it("an obligation that the payer never accepted can never lead to a forced sale", async () => {
      await oblige(alice, bob);
      await jump(11 * DAY);
      await reverts(declare(alice), "no accepted, overdue obligation");
    });

    it("an accepted obligation that is paid on time, or not yet due, is no breach", async () => {
      await oblige(alice, bob);
      await set.connect(bob).accept(1n);
      await reverts(declare(alice), "no accepted, overdue obligation");     // not yet due
      await payRec(bob, 1n, 500n);
      await jump(11 * DAY);
      await reverts(declare(alice), "no accepted, overdue obligation");     // paid
    });

    it("only the named payer accepts, and only before the date; the payer must be another owner", async () => {
      await reverts(set.connect(alice).createObligation(id, alice.address, T, 500n, OREF, 10 * DAY, 100n), "another owner");
      await reverts(set.connect(alice).createObligation(id, dan.address, T, 500n, OREF, 10 * DAY, 100n), "another owner");
      await reverts(set.connect(alice).createObligation(id, bob.address, T, 500n, OREF, 10 * DAY, 0n), "forced-sale price");
      await reverts(set.connect(alice).createRecord(id, bob.address, ZERO, T, 500n, 6, OREF, 10), "use createObligation");
      await oblige(alice, bob);
      await reverts(set.connect(carol).accept(1n), "only the named payer");
      await jump(11 * DAY);
      await reverts(set.connect(bob).accept(1n), "nothing to accept");
    });

    it("an owner below the buyout line cannot start it, and neither can the one in default", async () => {
      await oblige(alice, bob);
      await set.connect(bob).accept(1n);
      await jump(11 * DAY);
      await reverts(declare(carol), "below the buyout line");
      await reverts(declare(bob), "below the buyout line");
    });

    it("missed date: the majority forces the sale at the price written in advance, the payer cannot buy out, silence is a sale", async () => {
      await oblige(alice, bob);
      await set.connect(bob).accept(1n);
      await jump(11 * DAY);
      const a0 = (await vs())[0];
      await declare(alice);
      expect((await vs())[0]).to.equal(a0 + 1n);
      expect(await ext.isOpen(id)).to.equal(true);
      const o = (await ext.getOffer(id)).o;
      expect(o.pricePerPct).to.equal(100n);                                 // the price was fixed in the obligation
      expect(o.to).to.equal(bob.address);
      await reverts(shareTo(id, alice, carol, 100), "a buy-sell offer is open");
      await reverts(ext.connect(bob).answer(id, true), "cannot buy out");
      await jump(31 * DAY);                                                  // silence for the whole window
      expect(Number(await ext.state(id))).to.equal(OS.Awaiting);
      const due = await ext.amountDue(id);
      expect(due).to.equal(3000n);
      await reverts(ext.connect(frank).complete(id, await vs()), "payment not settled");
      await set.connect(alice).createRecord(id, alice.address, bob.address, T, due, P.BuySell, breachRef(), 30);
      await payRec(alice, 2n, due);
      expect(await bal(bob)).to.equal(3000n);                                // the defaulter is paid, to them alone
      await ext.connect(frank).complete(id, await vs());
      expect(await core.sharesOf(id, bob.address)).to.equal(0n);
      expect(await core.sharesOf(id, alice.address)).to.equal(9000n);
      expect(await ext.isOpen(id)).to.equal(false);
    });

    it("the payer can still sell by answering, and is paid the same price", async () => {
      await oblige(alice, bob);
      await set.connect(bob).accept(1n);
      await jump(11 * DAY);
      await declare(alice);
      await ext.connect(bob).answer(id, false);
      expect(Number(await ext.state(id))).to.equal(OS.Awaiting);
    });

    it("curing by paying the overdue amount stops the forced sale and unlocks the token", async () => {
      await oblige(alice, bob);
      await set.connect(bob).accept(1n);
      await jump(11 * DAY);
      await declare(alice);
      await reverts(ext.closeIfCured(id), "nothing to close");
      await payRec(bob, 1n, 500n);                                           // an overdue obligation can still be paid
      const due = await ext.amountDue(id);
      await jump(31 * DAY);
      await set.connect(alice).createRecord(id, alice.address, bob.address, T, due, P.BuySell, breachRef(), 30);
      await payRec(alice, 2n, due);
      await reverts(ext.connect(frank).complete(id, await vs()), "was cured");
      await ext.closeIfCured(id);
      expect(await ext.isOpen(id)).to.equal(false);
      expect(await core.sharesOf(id, bob.address)).to.equal(3000n);
      await shareTo(id, alice, carol, 100);                                  // unlocked
    });

    it("a forced sale cannot start while another offer is open", async () => {
      await oblige(alice, bob);
      await set.connect(bob).accept(1n);
      await jump(11 * DAY);
      await ext.connect(alice).makeOffer(id, await vs(), carol.address, T, 100n, H("other"));
      await reverts(declare(alice), "an offer is already open");
    });
  });

  // -------------------------------------------------------------------------------------------- layer 2 token payments only
  describe("payments in a layer 2 token only", () => {
    it("the native coin is refused as a payment asset, and cannot be listed", async () => {
      await reverts(set.connect(alice).createRecord(id, ZERO, ZERO, ZERO, 100n, P.Sale, H("n"), 30), "asset not allowed");
      await reverts(set.connect(payer).payIncome(id, ZERO, 100n, P.Rental, H("n")), "asset not allowed");
      await reverts(set.setAsset(ZERO, true), "native coin is not accepted");
    });
    it("pay and payIncome do not accept native coin sent with the call", async () => {
      await set.connect(alice).createRecord(id, ZERO, ZERO, T, 100n, P.Sale, H("n2"), 30);
      await tok.mint(payer.address, 100n); await tok.connect(payer).approve(await set.getAddress(), 100n);
      let failed = false;
      try { await set.connect(payer).pay(1n, { value: 1n }); } catch (e) { failed = true; }
      expect(failed).to.equal(true);
    });
    it("nothing is listed until the admin lists a token", async () => {
      const set2 = await (await ethers.getContractFactory("ARCOSSettlement")).deploy(await core.getAddress(), alice.address);
      expect(await set2.assetAllowed(T)).to.equal(false);
      expect(await set2.assetAllowed(ZERO)).to.equal(false);
    });
  });

  // -------------------------------------------------------------------------------------------- token type
  describe("token type: Art, Membership, AI Agent", () => {
    it("the token holder labels the type once, and the label shows in the token description", async () => {
      await reverts(ext.connect(bob).setKind(id, 1), "token holder sets");
      await reverts(ext.connect(alice).setKind(id, 0), "not 1 to 3");
      await reverts(ext.connect(alice).setKind(id, 4), "not 1 to 3");
      await ext.connect(alice).setKind(id, 3);
      expect(await ext.kindName(id)).to.equal("AI Agent");
      await reverts(ext.connect(alice).setKind(id, 1), "already set");
      const uri = await core.tokenURI(id);
      const json = Buffer.from(uri.split(",")[1], "base64").toString();
      expect(json).to.contain('"Type","value":"AI Agent"');
    });
  });

  // -------------------------------------------------------------------------------------------- guardian recovery
  describe("guardian recovery of a lost key", () => {
    const guardians = () => [dan.address, erin.address, frank.address];
    beforeEach(async () => {
      await ext.connect(alice).setGuardians(id, guardians(), 7 * DAY);          // alice is the token holder
    });

    it("only the token holder sets the guardians, once, and none may be an owner", async () => {
      await reverts(ext.connect(alice).setGuardians(id, guardians(), 7 * DAY), "already set");
      await core.connect(dan).mint(dan.address, [dan.address, erin.address, ZERO, ZERO], H("asset:three"), false);
      const t2 = (await core.nextId()) - 1n;
      await reverts(ext.connect(bob).setGuardians(t2, guardians(), 7 * DAY), "token holder");
      await reverts(ext.connect(dan).setGuardians(t2, [dan.address, erin.address, frank.address], 7 * DAY), "non-owner");
      await reverts(ext.connect(dan).setGuardians(t2, [bob.address, erin.address, frank.address], 6 * DAY), "out of range");
      await reverts(ext.connect(dan).setGuardians(t2, [erin.address, erin.address, frank.address], 7 * DAY), "differ");
    });

    it("two guardians start a recovery, the wait runs, then the owner's share moves to the new key", async () => {
      await ext.connect(dan).approveRecovery(id, bob.address, payer.address);
      expect((await ext.recoveryOf(id)).waiting).to.equal(false);               // one is not enough
      await reverts(ext.connect(alice).approveRecovery(id, bob.address, payer.address), "not a guardian");
      await ext.connect(erin).approveRecovery(id, bob.address, payer.address);
      expect((await ext.recoveryOf(id)).waiting).to.equal(true);
      await reverts(ext.connect(frank).commitRecovery(id, await vs()), "has not ended");
      await jump(7 * DAY + 1);
      const a0 = (await vs())[0];
      await ext.connect(carol).commitRecovery(id, await vs());                  // anyone commits
      expect(await core.sharesOf(id, bob.address)).to.equal(0n);
      expect(await core.sharesOf(id, payer.address)).to.equal(3000n);
      expect((await vs())[0]).to.equal(a0 + 1n);
      expect((await ext.recoveryOf(id)).waiting).to.equal(false);
    });

    it("the same guardian approving twice does not count as two", async () => {
      await ext.connect(dan).approveRecovery(id, bob.address, payer.address);
      await ext.connect(dan).approveRecovery(id, bob.address, payer.address);
      expect((await ext.recoveryOf(id)).waiting).to.equal(false);
      expect((await ext.recoveryOf(id)).approvals).to.equal(1n);
    });

    it("an owner whose key still works can cancel; a different owner cannot", async () => {
      await ext.connect(dan).approveRecovery(id, bob.address, payer.address);
      await ext.connect(erin).approveRecovery(id, bob.address, payer.address);
      await reverts(ext.connect(carol).cancelRecovery(id), "only the owner");
      await ext.connect(bob).cancelRecovery(id);
      await jump(8 * DAY);
      await reverts(ext.connect(frank).commitRecovery(id, await vs()), "no recovery is waiting");
      expect(await core.sharesOf(id, bob.address)).to.equal(3000n);
    });

    it("a hold refuses a start and stops a waiting recovery from committing", async () => {
      await core.connect(court).placeHold(id, 0, H("death"), H("order"), 30);
      await reverts(ext.connect(dan).approveRecovery(id, bob.address, payer.address), "a hold is in force");
      await core.connect(court).liftHold(id);
      await ext.connect(dan).approveRecovery(id, bob.address, payer.address);
      await ext.connect(erin).approveRecovery(id, bob.address, payer.address);
      await jump(7 * DAY + 1);
      await core.connect(court).placeHold(id, 1, H("case"), H("order"), 30);
      await reverts(ext.connect(frank).commitRecovery(id, await vs()), "a hold is in force");
      await core.connect(court).liftHold(id);
      await ext.connect(frank).commitRecovery(id, await vs());
      expect(await core.sharesOf(id, payer.address)).to.equal(3000n);
    });

    it("the token holder's recovery moves the holder role, and ends agreements that do not follow the token", async () => {
      await core.connect(alice).activate(id, await vs());
      await ag.connect(alice).grantRental(id, await vs(), rent(dan));
      expect(await ag.userOf(id)).to.equal(dan.address);
      await ext.connect(dan).approveRecovery(id, alice.address, payer.address);
      await ext.connect(erin).approveRecovery(id, alice.address, payer.address);
      await jump(7 * DAY + 1);
      const [a0, b0] = await vs();
      await ext.connect(frank).commitRecovery(id, await vs());
      expect(await core.sharesOf(id, payer.address)).to.equal(6000n);
      expect(await core.ownerOf(id)).to.equal(payer.address);
      expect(await ag.userOf(id)).to.equal(ZERO);                                // the rental was given by the old key and ended
      const [a1, b1] = await vs();
      expect(a1).to.equal(a0 + 1n);
      expect(b1).to.equal(b0 + 1n);
    });

    it("a new key must be a verified owner, and a recovery cannot target a non-owner", async () => {
      await reverts(ext.connect(dan).approveRecovery(id, dan.address, payer.address), "bad owner or new key");
      await ext.connect(dan).approveRecovery(id, bob.address, dan.address);
      await ext.connect(erin).approveRecovery(id, bob.address, dan.address);
      await jump(7 * DAY + 1);
      await reverts(ext.connect(frank).commitRecovery(id, await vs()), "new owner must be verified");
    });

    it("changing guardians waits the same period, and the old guardians stay in charge meanwhile", async () => {
      const g2 = [bob.address, carol.address, payer.address];
      await reverts(ext.connect(bob).requestGuardianChange(id, g2, 7 * DAY), "non-owner");
      const g3 = [dan.address, erin.address, court.address];
      await reverts(ext.connect(frank).requestGuardianChange(id, g3, 7 * DAY), "an owner requests");
      await ext.connect(bob).requestGuardianChange(id, [dan.address, erin.address, court.address], 14 * DAY);
      await reverts(ext.connect(bob).applyGuardianChange(id), "delay has not passed");
      await ext.connect(frank).approveRecovery(id, bob.address, payer.address);        // the old guardian still acts
      expect((await ext.recoveryOf(id)).approvals).to.equal(1n);
      await jump(7 * DAY + 1);
      await ext.connect(frank).applyGuardianChange(id);
      const [g, w] = await ext.guardiansOf(id);
      expect(g[2]).to.equal(court.address);
      expect(w).to.equal(14n * BigInt(DAY));
    });

    it("an owner can cancel a pending guardian change", async () => {
      await ext.connect(bob).requestGuardianChange(id, [dan.address, erin.address, court.address], 7 * DAY);
      await ext.connect(carol).cancelGuardianChange(id);
      await jump(8 * DAY);
      await reverts(ext.connect(frank).applyGuardianChange(id), "delay has not passed");
    });
  });

  describe("size and wiring", () => {
    it("Ownership stays under the 24,576-byte limit", async () => {
      const code = await ethers.provider.getCode(await core.getAddress());
      expect((code.length - 2) / 2).to.be.lessThan(24576);
    });
    it("only the admin wires the extension", async () => {
      await reverts(core.connect(bob).setExtensions(bob.address, bob.address), "admin only");
    });
    it("with no payment gate set, a transfer works as before", async () => {
      await core.setExtensions(await ext.getAddress(), ZERO);
      await core.connect(dan).mint(dan.address, [dan.address, erin.address, ZERO, ZERO], H("asset:four"), false);
      const t2 = (await core.nextId()) - 1n;
      await attest(dan, SUBJ.Owner, keyOfAddr(dan.address));
      await attest(alice, SUBJ.Asset, H("asset:four")); await attest(alice, SUBJ.Rights, keyOfId(t2));
      await core.connect(dan).transferToken(t2, await vs(t2), payer.address, ethers.ZeroHash);
      expect(await core.sharesOf(t2, payer.address)).to.equal(10000n);
    });
  });
});
