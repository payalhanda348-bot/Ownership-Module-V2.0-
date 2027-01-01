// Prints deploy gas, runtime size against the 24,576-byte limit, and the gas of the common actions.
//   npx hardhat run scripts/gas.js
const { ethers } = require("hardhat");
const H = (s) => ethers.id(s);
(async () => {
  const [a, b] = await ethers.getSigners();
  const size = async (c) => (((await ethers.provider.getCode(await c.getAddress())).length - 2) / 2);
  const ver = await (await ethers.getContractFactory("ARCOSVerification")).deploy(true);
  const core = await (await ethers.getContractFactory("ARCOSOwnership")).deploy(await ver.getAddress(), true, 0, 0);
  const ag = await (await ethers.getContractFactory("ARCOSAgreements")).deploy(await core.getAddress());
  const rt = await (await ethers.getContractFactory("ARCOSRights")).deploy(await core.getAddress());
  const st = await (await ethers.getContractFactory("ARCOSSettlement")).deploy(await core.getAddress(), a.address);
  const ex = await (await ethers.getContractFactory("ARCOSOwnershipExt")).deploy(await core.getAddress(), await st.getAddress(), 600, 3600, 6000, 60, 7776000);
  let total = 0n;
  for (const [n, c] of [["ARCOSVerification", ver], ["ARCOSOwnership", core], ["ARCOSAgreements", ag], ["ARCOSRights", rt], ["ARCOSSettlement", st], ["ARCOSOwnershipExt", ex]]) {
    const g = (await c.deploymentTransaction().wait()).gasUsed; total += g;
    console.log(n.padEnd(18), "deploy gas", g.toString().padStart(8), " runtime bytes", String(await size(c)).padStart(6), "(limit 24576)");
  }
  const w1 = await (await ver.setCore(await core.getAddress())).wait();
  const w2 = await (await core.setModules(await ag.getAddress(), await rt.getAddress())).wait();
  const w3 = await (await core.setExtensions(await ex.getAddress(), ethers.ZeroAddress)).wait();
  const w4 = await (await st.setConsumer(await core.getAddress(), true)).wait();
  const w5 = await (await st.setConsumer(await ex.getAddress(), true)).wait();
  total += w1.gasUsed + w2.gasUsed + w3.gasUsed + w4.gasUsed + w5.gasUsed;
  console.log("wiring".padEnd(18), "gas", (w1.gasUsed + w2.gasUsed + w3.gasUsed + w4.gasUsed + w5.gasUsed).toString());
  console.log("TOTAL deploy gas ", total.toString(), `  (about ${(Number(total) * 30e-9).toFixed(3)} POL at 30 gwei)`);
  const g = async (n, p) => console.log(n.padEnd(18), "gas", (await (await p).wait()).gasUsed.toString());
  const key = (x) => ethers.zeroPadValue(x, 32);
  const vv = async () => [...(await core.versions(1))];
  await g("mint", core.mint(a.address, [a.address, ethers.ZeroAddress, ethers.ZeroAddress, ethers.ZeroAddress], H("asset"), false));
  await g("attest (owner)", ver.attest(0, key(a.address), H("e"), 30));
  await ver.attest(2, H("asset"), H("e"), 30); await ver.attest(3, key(ethers.toBeHex(1)), H("e"), 30);
  await g("activate", core.activate(1, await vv()));
  const na = { party: b.address, scope: H("display"), until: 0, feeRef: H("fee"), endBy: 0, benefit: 0, follows: false, policy: 0, purpose: 0,
    valueCap: 0, counterparty: ethers.ZeroAddress, docRef: ethers.ZeroHash, needsAcceptance: false, licence: 0, nonExclusive: false };
  await g("grantRental", ag.grantRental(1, await vv(), na));
  await g("transferToken", ver.attest(0, key(b.address), H("e"), 30).then(async (t) => { await t.wait(); return core.transferToken(1, await vv(), b.address, ethers.ZeroHash); }));
})().catch((e) => { console.error(e.message); process.exit(1); });
