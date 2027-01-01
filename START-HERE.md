# ARCOS Ownership Module V2.0: start here (Polygon Amoy test deployment)

Not audited. Test coin only. Not for real assets.

You need: Node.js 18 or newer (https://nodejs.org), and a wallet with Amoy test POL (https://faucet.polygon.technology).

1. Unzip this folder and open a terminal inside it (the folder that contains package.json).
2. Install: `npm install`
3. Make your settings file: copy `.env.example` to `.env` (the file name starts with a dot and may be hidden; `env.example.txt` is the same file with a visible name).
   Open `.env` and set `PRIVATE_KEY` to the key of a THROW-AWAY test wallet. Never use a wallet that holds real money.
4. Check everything works on your computer first: `npm test` (152 tests pass)
5. Deploy to Amoy: `npm run deploy:amoy`
   It deploys the contracts and a test payment token, wires them, and writes `deployments/amoy.json` and `portal/deployment.js`.
6. Test the V2.0 rules on the chain: `npm run prove-v20:amoy` (takes a few minutes, prints PASS or FAIL for each check)
7. Open `portal/index.html` in your browser, connect your wallet (Amoy), and use the cards.

If a command cannot download the Solidity compiler on a locked-down network, use `USE_SOLCJS=1 npm test` (it uses the bundled compiler).

The full description is in README.md.
