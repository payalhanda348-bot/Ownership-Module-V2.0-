const { expect } = require("chai");
const { ethers } = require("hardhat");

const H = (s) => ethers.id(s);
const ZERO = ethers.ZeroAddress;
const coder = ethers.AbiCoder.defaultAbiCoder();
const DAY = 86400;
const P = { Sale: 0, Rental: 1, Licence: 2, Assignment: 3, BuySell: 4, Other: 5 };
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

describe("ARCOS Settlement (on-chain payment portal beside the Ownership Module)", () => {
  let A, ver, core, set, usd, alice, bob, carol, dan, erin, frank, court, payer, id, chainId;

  const attest = (by, subj, key) => ver.connect(by).attest(subj, key, H("evidence"), 365);
  const vs = async () => { const [a, b, c] = await core.versions(id); return [a, b, c]; };
  const sign = async (signer, action, data, v, deadline) => {
    const domain = { name: "ARCOS Ownership", version: "1", chainId, verifyingContract: await core.getAddress() };
    const types = { Approval: [
      { name: "target", type: "address" }, { name: "id", type: "uint256" }, { name: "action", type: "bytes32" },
      { name: "dataHash", type: "bytes32" }, { name: "vA", type: "uint64" }, { name: "vB", type: "uint64" },
      { name: "vC", type: "uint64" }, { name: "deadline", type: "uint256" } ] };
    return signer.signTypedData(domain, types, { target: await core.getAddress(), id, action, dataHash: ethers.keccak256(data), vA: v[0], vB: v[1], vC: v[2], deadline });
  };
  // giver and receiver both sign, anyone submits
  const shareTo = async (from, to, bps) => {
    const action = await core.A_SHARE(), v = await vs();
    const data = coder.encode(["address", "address", "uint16"], [from.address, to.address, bps]);
    const deadline = (await ethers.provider.getBlock("latest")).timestamp + 3600;
    const sigs = [await sign(from, action, data, v, deadline), await sign(to, action, data, v, deadline)];
    return core.connect(frank).executeJoint(id, action, data, v, deadline, [from.address, to.address], sigs);
  };
  const jump = async (s) => { await ethers.provider.send("evm_increaseTime", [s]); await ethers.provider.send("evm_mine", []); };
  const bal = (a, asset) => set.claimable(a.address, asset);
  const USD = 1_000_000n;

  beforeEach(async () => {
    [alice, bob, carol, dan, erin, frank, court, payer] = await ethers.getSigners();
    chainId = (await ethers.provider.getNetwork()).chainId;
    ver = await (await ethers.getContractFactory("ARCOSVerification")).deploy(true);
    core = await (await ethers.getContractFactory("ARCOSOwnership")).deploy(await ver.getAddress(), true, 0, 0);
    const ag = await (await ethers.getContractFactory("ARCOSAgreements")).deploy(await core.getAddress());
    const rt = await (await ethers.getContractFactory("ARCOSRights")).deploy(await core.getAddress());
    await ver.setCore(await core.getAddress());
    await core.setModules(await ag.getAddress(), await rt.getAddress());
    set = await (await ethers.getContractFactory("ARCOSSettlement")).deploy(await core.getAddress(), alice.address);
    usd = await (await ethers.getContractFactory("MockERC20")).deploy();
    A = await usd.getAddress();
    await set.setAsset(A, true);
    await (await core.connect(alice).mint(alice.address, [dan.address, erin.address, ZERO, ZERO], ASSET, false)).wait();
    id = (await core.nextId()) - 1n;
    await attest(alice, SUBJ.Asset, ASSET); await attest(alice, SUBJ.Rights, keyOfId(id));
    for (const s of [alice, bob, carol]) await attest(s, SUBJ.Owner, keyOfAddr(s.address));
    await shareTo(alice, bob, 3000);   // alice 70
    await shareTo(alice, carol, 1000); // alice 60, bob 30, carol 10
    await usd.mint(payer.address, 100_000n * USD);
    await usd.connect(payer).approve(await set.getAddress(), ethers.MaxUint256);
  });

  it("starts from a 60 / 30 / 10 split", async () => {
    expect(await core.sharesOf(id, alice.address)).to.equal(6000n);
    expect(await core.sharesOf(id, bob.address)).to.equal(3000n);
    expect(await core.sharesOf(id, carol.address)).to.equal(1000n);
  });

  describe("price records", () => {
    it("only an owner can record a price", async () => {
      await reverts(set.connect(frank).createRecord(id, ZERO, ZERO, A, 1000, P.Sale, H("deal"), 30), "only an owner");
    });
    it("refuses zero amount, no reference, bad days, and an asset that is not listed", async () => {
      await reverts(set.connect(alice).createRecord(id, ZERO, ZERO, A, 0, P.Sale, H("deal"), 30), "refused");
      await reverts(set.connect(alice).createRecord(id, ZERO, ZERO, A, 10, P.Sale, ethers.ZeroHash, 30), "refused");
      await reverts(set.connect(alice).createRecord(id, ZERO, ZERO, A, 10, P.Sale, H("deal"), 0), "refused");
      await reverts(set.connect(alice).createRecord(id, ZERO, ZERO, A, 10, P.Sale, H("deal"), 366), "refused");
      await reverts(set.connect(alice).createRecord(id, ZERO, ZERO, dan.address, 10, P.Sale, H("deal"), 30), "asset not allowed");
    });
    it("the creator can cancel an unpaid record, nobody else can, and a cancelled one cannot be paid", async () => {
      await set.connect(alice).createRecord(id, ZERO, ZERO, A, 1000, P.Sale, H("deal"), 30);
      await reverts(set.connect(bob).cancel(1), "not the creator");
      await set.connect(alice).cancel(1);
      await reverts(set.connect(payer).pay(1), "not open");
    });
  });

  describe("paying a record", () => {
    it("token: split 60 / 30 / 10 and the credits add up exactly", async () => {
      await set.connect(alice).createRecord(id, ZERO, ZERO, A, 1001n, P.Sale, H("deal"), 30);
      await set.connect(payer).pay(1);
      const a = await bal(alice, A), b = await bal(bob, A), c = await bal(carol, A);
      expect(a + b + c).to.equal(1001n);            // nothing lost to rounding
      expect(b).to.equal(300n); expect(c).to.equal(100n); expect(a).to.equal(601n); // the remainder goes to the largest holder
      const s = await set.settled(1);
      expect(s.paid).to.equal(true); expect(s.amount).to.equal(1001n); expect(s.ref).to.equal(H("deal")); expect(s.tokenId).to.equal(id);
    });
    it("stablecoin: split by share and each owner withdraws exactly their part", async () => {
      const u = await usd.getAddress();
      await set.connect(alice).createRecord(id, ZERO, ZERO, u, 10_000n * USD, P.Sale, H("deal"), 30);
      await set.connect(payer).pay(1);
      expect(await bal(alice, u)).to.equal(6_000n * USD);
      expect(await bal(bob, u)).to.equal(3_000n * USD);
      expect(await bal(carol, u)).to.equal(1_000n * USD);
      await set.connect(bob).withdraw(u);
      expect(await usd.balanceOf(bob.address)).to.equal(3_000n * USD);
      expect(await bal(bob, u)).to.equal(0n);
      await reverts(set.connect(bob).withdraw(u), "nothing owed");
    });
    it("a record is paid once, in full", async () => {
      await set.connect(alice).createRecord(id, ZERO, ZERO, A, 500n, P.Sale, H("deal"), 30);
      await set.connect(payer).pay(1);
      await reverts(set.connect(payer).pay(1), "not open");
    });
    it("a named payer is enforced, and an unnamed record can be paid by anyone", async () => {
      await set.connect(alice).createRecord(id, payer.address, ZERO, A, 500n, P.Sale, H("a"), 30);
      await reverts(set.connect(dan).pay(1), "not the named payer");
      await set.connect(payer).pay(1);
      await set.connect(alice).createRecord(id, ZERO, ZERO, A, 500n, P.Sale, H("b"), 30);
      await usd.mint(dan.address, 1000n); await usd.connect(dan).approve(await set.getAddress(), 1000n);
      await set.connect(dan).pay(2);
      expect((await set.records(2)).payer).to.equal(dan.address);
    });
    it("a record lapses after its deadline and can no longer be paid", async () => {
      await set.connect(alice).createRecord(id, ZERO, ZERO, A, 500n, P.Sale, H("deal"), 5);
      await jump(6 * DAY);
      expect(await set.lapsed(1)).to.equal(true);
      await reverts(set.connect(payer).pay(1), "lapsed");
      expect((await set.settled(1)).paid).to.equal(false);
    });
  });

  describe("income: rental fees, licence fees and royalties paid to the token", () => {
    it("is split by the shares at the moment of payment, and an earlier payment never changes", async () => {
      await set.connect(payer).payIncome(id, A, 1000n, P.Rental, H("rent-1"));
      expect(await bal(alice, A)).to.equal(600n);
      expect(await bal(bob, A)).to.equal(300n);
      expect(await bal(carol, A)).to.equal(100n);
      await shareTo(alice, carol, 2000);        // now alice 40, bob 30, carol 30
      await set.connect(payer).payIncome(id, A, 1000n, P.Rental, H("rent-2"));
      expect(await bal(alice, A)).to.equal(600n + 400n);
      expect(await bal(bob, A)).to.equal(300n + 300n);
      expect(await bal(carol, A)).to.equal(100n + 300n);
      expect(await set.incomeTotal(id, A)).to.equal(2000n);
    });
    it("a newcomer who joins later is paid only from payments made after they joined", async () => {
      await set.connect(payer).payIncome(id, A, 1000n, P.Licence, H("lic-1"));
      await attest(dan, SUBJ.Owner, keyOfAddr(dan.address));
      await shareTo(alice, dan, 1000);          // alice 50, bob 30, carol 10, dan 10
      expect(await bal(dan, A)).to.equal(0n);
      await set.connect(payer).payIncome(id, A, 1000n, P.Licence, H("lic-2"));
      expect(await bal(dan, A)).to.equal(100n);
    });
    it("works with the stablecoin and refuses an unlisted asset", async () => {
      const u = await usd.getAddress();
      await set.connect(payer).payIncome(id, u, 200n * USD, P.Rental, H("rent"), {});
      expect(await bal(bob, u)).to.equal(60n * USD);
      const other = await (await ethers.getContractFactory("MockERC20")).deploy();
      await reverts(set.connect(payer).payIncome(id, await other.getAddress(), 10, P.Rental, H("x")), "asset not allowed");
    });
    it("refuses zero, and a wrong native amount", async () => {
      await reverts(set.connect(payer).payIncome(id, A, 0, P.Rental, H("x")), "refused");
    });
  });

  describe("failing closed", () => {
    it("refuses a token that keeps a fee on transfer", async () => {
      const f = await (await ethers.getContractFactory("FeeToken")).deploy();
      await set.setAsset(await f.getAddress(), true);
      await f.mint(payer.address, 10_000n);
      await f.connect(payer).approve(await set.getAddress(), 10_000n);
      await reverts(set.connect(payer).payIncome(id, await f.getAddress(), 1000n, P.Rental, H("x")), "short payment");
    });
    it("refuses a re-entrant token", async () => {
      const r = await (await ethers.getContractFactory("ReentrantToken")).deploy();
      await set.setAsset(await r.getAddress(), true);
      await r.mint(payer.address, 10_000n);
      await r.connect(payer).approve(await set.getAddress(), 10_000n);
      await set.connect(alice).createRecord(id, ZERO, ZERO, await r.getAddress(), 1000n, P.Sale, H("deal"), 30);
      await r.arm(await set.getAddress(), 1);
      await reverts(set.connect(payer).pay(1), "reentrant");
      expect((await set.settled(1)).paid).to.equal(false);
      expect(await bal(alice, await r.getAddress())).to.equal(0n);
    });
    it("a hold stops records and payments, but never freezes money already credited", async () => {
      await set.connect(payer).payIncome(id, A, 1000n, P.Rental, H("rent"));
      await set.connect(alice).createRecord(id, ZERO, ZERO, A, 500n, P.Sale, H("deal"), 30);
      await core.setAuthority(court.address, true);
      await core.connect(court).placeHold(id, 1, H("case"), H("reason"), 10);
      await reverts(set.connect(payer).pay(1), "hold");
      await reverts(set.connect(payer).payIncome(id, A, 10, P.Rental, H("x")), "hold");
      await reverts(set.connect(alice).createRecord(id, ZERO, ZERO, A, 500n, P.Sale, H("deal2"), 30), "hold");
      await set.connect(bob).withdraw(A);                 // bob's 300 is his
      expect(await bal(bob, A)).to.equal(0n);
      await core.connect(court).liftHold(id);
      await set.connect(payer).pay(1);      // resumes after the hold
      expect((await set.settled(1)).paid).to.equal(true);
    });
    it("only the admin lists assets and changes the admin", async () => {
      await reverts(set.connect(bob).setAsset(dan.address, true), "not the admin");
      await reverts(set.connect(bob).setAdmin(bob.address), "not the admin");
      await reverts(set.setAsset(ZERO, true), "native coin is not accepted");
    });
    it("the contract holds exactly what is owed, never more or less", async () => {
      await set.connect(payer).payIncome(id, A, 1234n, P.Rental, H("r"));
      const owed = (await bal(alice, A)) + (await bal(bob, A)) + (await bal(carol, A));
      expect(await usd.balanceOf(await set.getAddress())).to.equal(owed);
      for (const s of [alice, bob, carol]) await set.connect(s).withdraw(A);
      expect(await usd.balanceOf(await set.getAddress())).to.equal(0n);
    });
  });

  describe("settlement cannot touch ownership", () => {
    it("paying changes no share and no version in the Ownership Module", async () => {
      const before = await vs();
      await set.connect(alice).createRecord(id, ZERO, ZERO, A, 500n, P.Sale, H("deal"), 30);
      await set.connect(payer).pay(1);
      await set.connect(payer).payIncome(id, A, 10, P.Rental, H("r"));
      expect((await vs()).map(String)).to.deep.equal(before.map(String));
      expect(await core.sharesOf(id, alice.address)).to.equal(6000n);
    });
  });
});
