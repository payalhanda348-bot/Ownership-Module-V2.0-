// Deploys the ARCOS contracts and wires them together (TEST DEPLOYMENT). There are two modules:
//   Verification module:  ARCOSVerification  (attestations, asset registry)
//   Ownership Module:     ARCOSOwnership (the token, Domain A), ARCOSAgreements (B), ARCOSRights (C),
//                         ARCOSOwnershipExt (buy-sell offer, guardian recovery, token description),
//                         ARCOSSettlement (on-chain payments and the payment gate)
// The deploying wallet becomes the admin of all of them. It can add attesters and issuers. It cannot touch any token.
//
//   npx hardhat run scripts/deploy.js --network amoy
//
// Settings (all optional, in .env):
//   TEST_MODE=1        1 = anyone may verify themselves (testnet). 0 = only approved attesters (the pilot). Cannot be changed later.
//   OPEN_MINT=1        1 = anyone may mint. 0 = only the admin.
//   MAX_TOKENS=500     cap on tokens ever minted (0 = none)
//   MAX_PER_WALLET=5   cap per minting wallet, the faucet limit (0 = none)
//   PAYMENT_GATE=1     1 = a whole-token sale and a transfer need a settled payment. 0 = no gate.
//   OFFER_ANSWER_SECONDS=600    buy-sell: time the holdout has to answer (production: 30 days = 2592000)
//   OFFER_PAY_SECONDS=3600      buy-sell: time the buyer has to pay after the answer (production: 30 days)
//   BUYOUT_LINE_PCT=60          share needed to make a buy-sell offer, 51 to 99
//   RECOVERY_MIN_SECONDS=60     shortest guardian waiting period (production: 7 days = 604800)
//   RECOVERY_MAX_SECONDS=7776000  longest guardian waiting period (90 days)
//   PAYMENT_TOKEN=0x...  the layer 2 payment token Settlement accepts (for example USDC on Polygon). If not set, a TEST token
//                        (MockStable, "tUSD", anyone can mint) is deployed and listed. Payments are in a token only: the native coin is never accepted.
const fs = require("fs");
const { ethers, network, artifacts } = require("hardhat");

const GWEI = 10n ** 9n;

async function feeOverrides() {
  // Polygon networks refuse a priority fee under 25 gwei. Use a safe floor when we are on Amoy or Polygon.
  if (!["amoy", "polygon"].includes(network.name)) return {};
  const f = await ethers.provider.getFeeData();
  const tip = f.maxPriorityFeePerGas && f.maxPriorityFeePerGas > 30n * GWEI ? f.maxPriorityFeePerGas : 30n * GWEI;
  const max = f.maxFeePerGas && f.maxFeePerGas > tip * 2n ? f.maxFeePerGas : tip * 2n;
  return { maxPriorityFeePerGas: tip, maxFeePerGas: max };
}

async function main() {
  const [deployer] = await ethers.getSigners();
  const testMode = process.env.TEST_MODE !== "0";
  const openMint = process.env.OPEN_MINT !== "0";
  const maxTokens = BigInt(process.env.MAX_TOKENS ?? "500");
  const maxPerWallet = BigInt(process.env.MAX_PER_WALLET ?? "5");
  const bal = await ethers.provider.getBalance(deployer.address);
  const chainId = (await ethers.provider.getNetwork()).chainId;
  console.log(`Network:   ${network.name} (chain ${chainId})`);
  console.log(`Deployer:  ${deployer.address}`);
  console.log(`Balance:   ${ethers.formatEther(bal)}`);
  console.log(`Mode:      ${testMode ? "TEST (anyone may verify themselves)" : "STRICT (approved attesters only)"} · open mint ${openMint} · cap ${maxTokens} tokens, ${maxPerWallet} per wallet`);
  if (bal === 0n) throw new Error("This wallet has no test coin. On Amoy, get POL from https://faucet.polygon.technology and try again.");
  if (!testMode && ["amoy", "hardhat", "sepolia"].includes(network.name)) console.log("Note: strict mode on a testnet. Add attesters before anyone can activate a token.");

  const o = await feeOverrides();
  const deploy = async (name, ...args) => {
    const c = await (await ethers.getContractFactory(name)).deploy(...args, o);
    await c.waitForDeployment();
    const addr = await c.getAddress();
    const rc = await c.deploymentTransaction().wait();
    console.log(`${name.padEnd(18)} ${addr}   (block ${rc.blockNumber}, gas ${rc.gasUsed})`);
    return { c, addr, block: rc.blockNumber };
  };

  const ver = await deploy("ARCOSVerification", testMode);
  const core = await deploy("ARCOSOwnership", ver.addr, openMint, maxTokens, maxPerWallet);
  const ag = await deploy("ARCOSAgreements", core.addr);
  const rt = await deploy("ARCOSRights", core.addr);
  // The payment portal sits beside Ownership. It reads owners and shares; it cannot write any of them.
  const st = await deploy("ARCOSSettlement", core.addr, deployer.address);
  // The extension is part of the Ownership Module. It holds the buy-sell offer, guardian recovery and the token description.
  const num = (k, d) => BigInt(process.env[k] ?? d);
  const gate = process.env.PAYMENT_GATE !== "0";
  const line = Number(num("BUYOUT_LINE_PCT", "60")) * 100;
  const ext = await deploy("ARCOSOwnershipExt", core.addr, st.addr, num("OFFER_ANSWER_SECONDS", "600"), num("OFFER_PAY_SECONDS", "3600"), line, num("RECOVERY_MIN_SECONDS", "60"), num("RECOVERY_MAX_SECONDS", "7776000"));

  // Payments are layer 2 token payments only. List one token. On a test network deploy a test token anyone can mint.
  let payToken = process.env.PAYMENT_TOKEN;
  if (!payToken) {
    if (["polygon", "mainnet"].includes(network.name)) throw new Error("Set PAYMENT_TOKEN to the real token's address. A test token must not be used on a main network.");
    payToken = (await deploy("MockStable")).addr;
  }
  await (await st.c.setAsset(payToken, true, o)).wait();
  console.log(`Payment token listed in Settlement: ${payToken}`);

  await (await ver.c.setCore(core.addr, o)).wait();
  await (await core.c.setModules(ag.addr, rt.addr, o)).wait();
  await (await core.c.setExtensions(ext.addr, gate ? st.addr : ethers.ZeroAddress, o)).wait();
  await (await st.c.setConsumer(core.addr, true, o)).wait();
  await (await st.c.setConsumer(ext.addr, true, o)).wait();
  console.log(`Wired: setCore and setModules (once each), the extension, and the payment gate (${gate ? "ON" : "off"}).`);

  fs.mkdirSync("deployments", { recursive: true });
  const out = {
    network: network.name, chainId: Number(chainId), version: "V2.0", testMode, openMint,
    maxTokens: maxTokens.toString(), maxPerWallet: maxPerWallet.toString(),
    verification: ver.addr, ownership: core.addr, agreements: ag.addr, rights: rt.addr, settlement: st.addr, extension: ext.addr, paymentToken: payToken, paymentGate: gate,
    offerAnswerSeconds: num("OFFER_ANSWER_SECONDS", "600").toString(), offerPaySeconds: num("OFFER_PAY_SECONDS", "3600").toString(), buyoutLinePct: line / 100, recoveryMinSeconds: num("RECOVERY_MIN_SECONDS", "60").toString(),
    admin: deployer.address, firstBlock: Math.min(ver.block, core.block, ag.block, rt.block, st.block, ext.block), deployedAt: new Date().toISOString(),
  };
  fs.writeFileSync(`deployments/${network.name}.json`, JSON.stringify(out, null, 2));
  // ABIs for the portal and for reading the contracts from any tool
  fs.mkdirSync("abi", { recursive: true });
  for (const n of ["ARCOSVerification", "ARCOSOwnership", "ARCOSAgreements", "ARCOSRights", "ARCOSSettlement", "ARCOSOwnershipExt", "MockStable"]) {
    fs.writeFileSync(`abi/${n}.json`, JSON.stringify((await artifacts.readArtifact(n)).abi, null, 2));
  }
  // The portal reads this file when it sits next to portal/index.html
  fs.mkdirSync("portal", { recursive: true });
  fs.writeFileSync("portal/deployment.js", `window.ARCOS_DEPLOYMENT = ${JSON.stringify({ ...out, rpc: network.name === "amoy" ? "https://polygon-amoy-bor-rpc.publicnode.com" : (network.config.url || "http://127.0.0.1:8545"), explorer: network.name === "amoy" ? "https://amoy.polygonscan.com" : "" })};\n`);
  console.log(`Saved deployments/${network.name}.json, portal/deployment.js and abi/*.json`);
  if (network.name === "amoy") {
    console.log(`\nExplorer: https://amoy.polygonscan.com/address/${core.addr}`);
    console.log(`Verify the source (optional): npx hardhat verify is not set up; paste contracts/ into the explorer's "Verify" page.`);
  }
  console.log(`\nNext: npx hardhat run scripts/prove.js --network ${network.name}\n      npx hardhat run scripts/prove-v20.js --network ${network.name}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
