// Randomized invariant test: a long, seeded run of mixed actions. After every step the rules that must ALWAYS hold are checked,
// whether the step was accepted or refused. A refused step must leave the state exactly as it was.
const { expect } = require("chai");
const { ethers } = require("hardhat");

const H = (s) => ethers.id(s);
const ZERO = ethers.ZeroAddress;
const WORLD = ethers.id("Worldwide");
const DAY = 86400;
const coder = ethers.AbiCoder.defaultAbiCoder();
const keyOfAddr = (a) => ethers.zeroPadValue(a, 32);
const keyOfId = (id) => ethers.zeroPadValue(ethers.toBeHex(id), 32);

// small seeded generator, so a failure can be reproduced
function rng(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; }; }

describe("randomized invariants (seeded)", function () {
  this.timeout(300000);
  for (const seed of [1, 7, 2026]) {
    it(`holds under 120 random steps, seed ${seed}`, async () => {
      const rand = rng(seed);
      const pick = (a) => a[Math.floor(rand() * a.length)];
      const signers = await ethers.getSigners();
      const [alice, bob, carol, dan, erin, frank, , buyer] = signers;
      const people = [alice, bob, carol, buyer];
      const chainId = (await ethers.provider.getNetwork()).chainId;

      const ver = await (await ethers.getContractFactory("ARCOSVerification")).deploy(true);
      const core = await (await ethers.getContractFactory("ARCOSOwnership")).deploy(await ver.getAddress(), true, 0, 0);
      const ag = await (await ethers.getContractFactory("ARCOSAgreements")).deploy(await core.getAddress());
      const rt = await (await ethers.getContractFactory("ARCOSRights")).deploy(await core.getAddress());
      await ver.setCore(await core.getAddress());
      await core.setModules(await ag.getAddress(), await rt.getAddress());
      await core.connect(alice).mint(alice.address, [dan.address, erin.address, ZERO, ZERO], H("asset"), seed === 7);
      const id = 1n;
      for (const s of people) await ver.connect(s).attest(0, keyOfAddr(s.address), H("kyc"), 365);
      await ver.connect(alice).attest(2, H("asset"), H("e"), 365);
      await ver.connect(alice).attest(3, keyOfId(id), H("e"), 365);
      const vs = async () => { const [a, b, c] = await core.versions(id); return [a, b, c]; };
      await core.connect(alice).activate(id, await vs());

      const sign = async (signer, action, data, v, deadline) => signer.signTypedData(
        { name: "ARCOS Ownership", version: "1", chainId, verifyingContract: await core.getAddress() },
        { Approval: [{ name: "target", type: "address" }, { name: "id", type: "uint256" }, { name: "action", type: "bytes32" },
          { name: "dataHash", type: "bytes32" }, { name: "vA", type: "uint64" }, { name: "vB", type: "uint64" }, { name: "vC", type: "uint64" }, { name: "deadline", type: "uint256" }] },
        { target: await core.getAddress(), id, action, dataHash: ethers.keccak256(data), vA: v[0], vB: v[1], vC: v[2], deadline });
      const joint = async (action, data, who) => {
        const v = await vs();
        const deadline = (await ethers.provider.getBlock("latest")).timestamp + 3600;
        const sigs = []; for (const s of who) sigs.push(await sign(s, action, data, v, deadline));
        return core.connect(frank).executeJoint(id, action, data, v, deadline, who.map((s) => s.address), sigs);
      };
      const ag1 = (o) => ({ party: o.party.address, scope: H("display"), until: o.until || 0, feeRef: o.rental ? H("fee") : ethers.ZeroHash, endBy: Math.floor(rand() * 3), benefit: 0,
        follows: rand() < 0.5, policy: 0, purpose: 0, valueCap: 0, counterparty: ZERO, docRef: ethers.ZeroHash, needsAcceptance: false, licence: 0, nonExclusive: !!o.nx });

      const snapshot = async () => JSON.stringify([
        (await vs()).map(String), await core.ownerOf(id), (await core.getOwners(id)).map((o) => o), String(await ag.agreementCount(id)), String(await rt.workCount(id)),
        await Promise.all(people.map(async (p) => String(await core.sharesOf(id, p.address)))),
      ]);

      async function checkInvariants(label) {
        const owners = await core.getOwners(id);
        let total = 0n; for (const o of owners) { const s = await core.sharesOf(id, o); expect(s > 0n, `${label}: an owner with 0%`).to.equal(true); total += s; }
        expect(total, `${label}: shares total`).to.equal(10000n);
        const holder = await core.ownerOf(id);
        expect(await core.sharesOf(id, holder) > 0n, `${label}: the token holder is an interest-holder`).to.equal(true);
        let rentals = 0, exclusive = 0, custody = 0;
        const n = Number(await ag.agreementCount(id));
        for (let i = 0; i < n; i++) {
          const [g, live] = await ag.getAgreement(id, i);
          if (!live) continue;
          if (g.kind === 0n) { rentals++; if (!g.nonExclusive) exclusive++; } else if (g.kind === 1n) custody++;
        }
        expect(exclusive === 0 || rentals === 1, `${label}: an exclusive rental is alone`).to.equal(true);
        expect(custody <= 1, `${label}: at most one live custody`).to.equal(true);
        expect(await core.locked(id)).to.equal(true);
      }

      let accepted = 0, refused = 0;
      for (let step = 0; step < 120; step++) {
        const before = await snapshot();
        const kind = pick(["share", "share", "rent", "rentnx", "custody", "revoke", "sell", "xfer", "jump", "delegate", "threshold"]);
        let ok = true;
        try {
          if (kind === "share") {
            const owners = await core.getOwners(id);
            const from = people.find((p) => p.address === pick([...owners])) || alice;
            const to = pick(people.filter((p) => p.address !== from.address));
            const bal = Number(await core.sharesOf(id, from.address));
            const bps = 1 + Math.floor(rand() * Math.max(1, bal));
            await joint(await core.A_SHARE(), coder.encode(["address", "address", "uint16"], [from.address, to.address, bps]), [from, to]);
          } else if (kind === "sell") {
            const owners = await core.getOwners(id);
            const who = people.filter((p) => owners.includes(p.address));
            const to = pick(people.filter((p) => !owners.includes(p.address)).concat([dan]));
            await joint(await core.A_SELL(), coder.encode(["address", "bytes32"], [to.address, H("price")]), who);
          } else if (kind === "xfer") {
            const first = (await core.getOwners(id))[0];
            const holder = people.find((p) => p.address === first) || alice;
            await core.connect(holder).transferToken(id, await vs(), pick(people).address, ethers.ZeroHash);
          } else if (kind === "rent" || kind === "rentnx") {
            const owners = await core.getOwners(id);
            const by = people.find((p) => owners.includes(p.address));
            await ag.connect(by).grantRental(id, await vs(), ag1({ party: pick(people), rental: true, nx: kind === "rentnx", until: rand() < 0.5 ? (await ethers.provider.getBlock("latest")).timestamp + DAY * (1 + Math.floor(rand() * 5)) : 0 }));
          } else if (kind === "custody") {
            const owners = await core.getOwners(id);
            const by = people.find((p) => owners.includes(p.address));
            await ag.connect(by).grantCustody(id, await vs(), ag1({ party: pick(people) }));
          } else if (kind === "delegate") {
            const owners = await core.getOwners(id);
            const by = people.find((p) => owners.includes(p.address));
            await ag.connect(by).grantDelegation(id, await vs(), ag1({ party: pick(people) }));
          } else if (kind === "revoke") {
            const n = Number(await ag.agreementCount(id));
            if (n === 0) throw new Error("nothing");
            const i = Math.floor(rand() * n);
            const [g] = await ag.getAgreement(id, i);
            const owners = await core.getOwners(id);
            const by = g.endBy === 1n ? people.find((p) => p.address === g.party) : people.find((p) => owners.includes(p.address));
            await ag.connect(by).revoke(id, await vs(), i);
          } else if (kind === "threshold") {
            const owners = await core.getOwners(id);
            const by = people.find((p) => owners.includes(p.address));
            await core.connect(by).setThreshold(id, await vs(), 5000 + 500 * Math.floor(rand() * 8));
          } else if (kind === "jump") {
            await ethers.provider.send("evm_increaseTime", [DAY * (1 + Math.floor(rand() * 3))]);
            await ethers.provider.send("evm_mine", []);
          }
        } catch (e) { ok = false; }
        if (kind !== "jump") {
          if (ok) accepted++; else { refused++; expect(await snapshot(), `step ${step} (${kind}) was refused but changed state`).to.equal(before); }
        }
        await checkInvariants(`step ${step} (${kind})`);
      }
      console.log(`      seed ${seed}: ${accepted} accepted, ${refused} refused, every invariant held`);
      expect(accepted).to.be.gt(10);
    });
  }
});
