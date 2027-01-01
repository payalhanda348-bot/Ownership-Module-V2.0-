
require("@nomicfoundation/hardhat-ethers");
require("dotenv").config();

// Optional: compile with the solc npm package instead of downloading a compiler.
// Only used when USE_SOLCJS=1 (helpful on locked-down networks). Normal users can ignore this.
if (process.env.USE_SOLCJS === "1") {
  const { subtask } = require("hardhat/config");
  const { TASK_COMPILE_SOLIDITY_GET_SOLC_BUILD } = require("hardhat/builtin-tasks/task-names");
  subtask(TASK_COMPILE_SOLIDITY_GET_SOLC_BUILD, async (args, hre, runSuper) => {
    if (args.solcVersion === "0.8.24") {
      const solc = require("solc");
      return {
        compilerPath: require.resolve("solc/soljson.js"),
        isSolcJs: true,
        version: "0.8.24",
        longVersion: solc.version(),
      };
    }
    return runSuper();
  });
}

const { AMOY_RPC_URL, SEPOLIA_RPC_URL, PRIVATE_KEY } = process.env;

module.exports = {
  // runs: 1 keeps the Ownership contract under the 24,576-byte deployment limit (it is about 24,350 bytes). Do not raise it.
  solidity: { version: "0.8.24", settings: { evmVersion: "cancun", optimizer: { enabled: true, runs: 1 } } },
  networks: {
    // Polygon Amoy testnet (chain id 80002). The test token is POL.
    ...(PRIVATE_KEY
      ? { amoy: { url: AMOY_RPC_URL || "https://polygon-amoy-bor-rpc.publicnode.com", accounts: [PRIVATE_KEY], chainId: 80002 } }
      : {}),
    ...(SEPOLIA_RPC_URL && PRIVATE_KEY
      ? { sepolia: { url: SEPOLIA_RPC_URL, accounts: [PRIVATE_KEY] } }
      : {}),
  },
};
