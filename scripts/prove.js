// End-to-end smoke test against the deployed contracts (reads deployments/<network>.json), or a fresh local set.
//   npx hardhat run scripts/prove.js --network amoy
// Uses YOUR wallet as admin and owner, and one throw-away wallet (funded with a little test coin) as the second owner,
// because sharing needs the receiver's signature. It mints a real test token, so it needs test coin for a few transactions.
const fs = require("fs");
const { ethers, network } = require("hardhat");
const H = (s) => ethers.id(s);
const coder = ethers.AbiCoder.defaultAbiCoder();
const ok = (label, pass) => { console.log(`${pass ? "PASS" : "FAIL"}  ${label}`); if (!pass) process.exitCode = 1; };
const fails = async (p) => { try { await p; return false; } catch { return true; } };
const keyOfAddr = (a) => ethers.zeroPadValue(a, 32);
const keyOfId = (id) => ethers.zeroPadValue(ethers.toBeHex(id), 32);
const GWEI = 10n ** 9n;

async function main() {
  const [me] = await ethers.getSigners();
  const chainId = (await ethers.provider.getNetwork()).chainId;
  let ver, core, ag, rt, ext;
  const file = `deployments/${network.name}.json`;
  if (fs.existsSync(file) && network.name !== "hardhat") {
    const d = JSON.parse(fs.readFileSync(file));
    if (!d.testMode) throw new Error("This deployment is in strict mode. The smoke test self-verifies, so it only runs in test mode.");
    ver = await ethers.getContractAt("ARCOSVerification", d.verification);
    core = await ethers.getContractAt("ARCOSOwnership", d.ownership);
    ag = await ethers.getContractAt("ARCOSAgreements", d.agreements);
    rt = await ethers.getContractAt("ARCOSRights", d.rights);
    ext = await ethers.getContractAt("ARCOSOwnershipExt", d.extension);
  } else {
    ver = await (await ethers.getContractFactory("ARCOSVerification")).deploy(true);
    core = await (await ethers.getContractFactory("ARCOSOwnership")).deploy(await ver.getAddress(), true, 0, 0);
    ag = await (await ethers.getContractFactory("ARCOSAgreements")).deploy(await core.getAddress());
    rt = await (await ethers.getContractFactory("ARCOSRights")).deploy(await core.getAddress());
    await (await ver.setCore(await core.getAddress())).wait();
    await (await core.setModules(await ag.getAddress(), await rt.getAddress())).wait();
    const st = await (await ethers.getContractFactory("ARCOSSettlement")).deploy(await core.getAddress(), me.address);
    ext = await (await ethers.getContractFactory("ARCOSOwnershipExt")).deploy(await core.getAddress(), await st.getAddress(), 600, 3600, 6000, 60, 7776000);
    await (await core.setExtensions(await ext.getAddress(), ethers.ZeroAddress)).wait();
  }
  console.log(`Ownership ${await core.getAddress()} on ${network.name}\n`);

  const o = ["amoy", "polygon"].includes(network.name) ? { maxPriorityFeePerGas: 30n * GWEI, maxFeePerGas: 80n * GWEI } : {};
  const tx = async (p) => (await p).wait();
  const partner = ethers.Wallet.createRandom().connect(ethers.provider);
  const renter = ethers.Wallet.createRandom().address;
  const vs = async (id) => { const [a, b, c] = await core.versions(id); return [a, b, c]; };
  const assetRef = H("prove:" + Date.now());

  // 1. mint a test token that points to an asset record, verify what test mode lets us verify, activate
  const rc = await tx(core.mint(me.address, [me.address, ethers.ZeroAddress, ethers.ZeroAddress, ethers.ZeroAddress], assetRef, false, o));
  const id = rc.logs.map((l) => { try { return core.interface.parseLog(l); } catch { return null; } }).find((l) => l && l.name === "Transfer").args.tokenId;
  console.log(`Minted token #${id}`);
  ok("a fresh token waits for verification", (await ext.stage(id)) === "Minted, waiting for verification");
  await tx(ver.attest(0, keyOfAddr(me.address), H("kyc"), 30, o));
  await tx(ver.attest(2, assetRef, H("asset-evidence"), 30, o));
  await tx(ver.attest(3, keyOfId(id), H("rights-evidence"), 30, o));
  ok("after verification the token reads Minted", (await ext.stage(id)) === "Minted");
  await tx(core.activate(id, await vs(id), o));
  ok("activated", (await ext.stage(id)) === "Active");

  // 2. the transfer lock
  ok("a direct transferFrom by the owner is blocked (the lock holds)", await fails(core.transferFrom.staticCall(me.address, renter, id)));

  // 3. a rental: use, not ownership
  const na = (p) => ({ party: p, scope: H("display"), until: 0, feeRef: H("FEE"), endBy: 0, benefit: 0, follows: false, policy: 0, purpose: 0,
    valueCap: 0, counterparty: ethers.ZeroAddress, docRef: ethers.ZeroHash, needsAcceptance: false, licence: 0, nonExclusive: false });
  await tx(ag.grantRental(id, await vs(id), na(renter), o));
  ok("a rental gives use to the renter (ERC-4907 view)", (await ag.userOf(id)) === renter);
  ok("the rental did not move the token", (await core.ownerOf(id)) === me.address);

  // 4. sharing needs BOTH the giver and the receiver
  await tx(me.sendTransaction({ to: partner.address, value: ethers.parseEther("0.05"), ...o }));
  await tx(ver.connect(partner).attest(0, keyOfAddr(partner.address), H("kyc"), 30, o));
  const act = await core.A_SHARE();
  const data = coder.encode(["address", "address", "uint16"], [me.address, partner.address, 4000]);
  const v = await vs(id);
  const deadline = (await ethers.provider.getBlock("latest")).timestamp + 3600;
  const sign = async (signer) => signer.signTypedData(
    { name: "ARCOS Ownership", version: "1", chainId, verifyingContract: await core.getAddress() },
    { Approval: [{ name: "target", type: "address" }, { name: "id", type: "uint256" }, { name: "action", type: "bytes32" },
      { name: "dataHash", type: "bytes32" }, { name: "vA", type: "uint64" }, { name: "vB", type: "uint64" }, { name: "vC", type: "uint64" }, { name: "deadline", type: "uint256" }] },
    { target: await core.getAddress(), id, action: act, dataHash: ethers.keccak256(data), vA: v[0], vB: v[1], vC: v[2], deadline });
  const sMe = await sign(me);
  ok("the giver alone cannot move shares", await fails(core.executeJoint.staticCall(id, act, data, v, deadline, [me.address], [sMe])));
  await tx(core.executeJoint(id, act, data, v, deadline, [me.address, partner.address], [sMe, await sign(partner)], o));
  ok("the giver and the receiver moved 40%", (await core.sharesOf(id, me.address)) === 6000n && (await core.sharesOf(id, partner.address)) === 4000n);
  ok("the token holder is still an interest-holder", (await core.ownerOf(id)) === me.address);
  ok("the old request can't be replayed (versions moved)", await fails(core.executeJoint.staticCall(id, act, data, v, deadline, [me.address, partner.address], [sMe, await sign(partner)])));

  // 5. a Recovery hold suspends every action but moves nothing
  if ((await core.admin()) === me.address) {
    await tx(core.setAuthority(me.address, true, o));                             // this wallet acts as "court" for the test
    const before = [await core.ownerOf(id), (await core.getOwners(id)).join()].join("|");
    await tx(core.placeHold(id, 1, H("case-1"), H("reason"), 1, o));
    ok("a hold stops a transfer", await fails(core.transferToken.staticCall(id, await vs(id), renter, ethers.ZeroHash)));
    ok("the token reports Suspended", (await ext.stage(id)) === "Suspended" && (await core.held(id)) === true);
    await tx(core.liftHold(id, o));
    ok("the authority lifted it; nothing had moved", (await core.held(id)) === false && [await core.ownerOf(id), (await core.getOwners(id)).join()].join("|") === before);
  } else {
    console.log("SKIP  hold check (this wallet is not the Recovery admin)");
  }

  console.log(`\nVersions A/B/C: ${(await vs(id)).join("/")}. Every accepted change is a Transition event (History).`);
  console.log(`Token page data: ${(await core.tokenURI(id)).slice(0, 60)}…`);
}

main().catch((e) => { console.error(e); process.exit(1); });
