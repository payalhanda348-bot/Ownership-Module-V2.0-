# ARCOS Ownership Module V1.7: Polygon Amoy test deployment

**Status: a test deployment. Not audited. Not legal advice. Not for real assets.** Amoy test coin has no value.
These contracts follow the V1.7 demo, which is the spec. Where they differ, the differences are listed at the bottom.

## What is in the box
Four contracts. Three run the same Authority Root path, one per domain of governed state. One, Verification, is an outside input that is read live. Holds (the Recovery box) are a function inside the Ownership contract.

| Contract | What it is | Holds |
|---|---|---|
| `ARCOSOwnership` | Domain A, the token | the ERC-721 (transfer-locked), ownership interests, threshold, lifecycle, joint approval, ERC-4907 and ERC-5192 reads |
| `ARCOSAgreements` | Domain B | rental (exclusive or non-exclusive), custody (possession only), delegation, acceptance, extension, revoke |
| `ARCOSRights` | Domain C | copyright, trademark, patent, design: holders, licences, assignments, **Separate and Attached modes** with a signed assignment per right |
| `ARCOSVerification` | outside input | owner, token, asset and rights-claim attestations; the **asset registry** (duplicates and fakes flagged) |

`AuthorityRoot.sol` is the single path every change passes. Ownership state is written only in the token contract, so an agreement,
a right, a verification or a hold can never change an owner.

### The Authority Root path (same in all three)
1. read the versions of **every domain the action reads**, and check the request against them
2. pick the rule (ordinary: more than the threshold; strict: more than max(threshold, 66%); share: giver and receiver; sale: every owner)
3. judge authority on the state **before** the change
4. judge any delegation under its declared policy
5. outside inputs and stage (read live from Verification, and the token's own hold), preconditions, apply, then the invariants on the result
6. commit: **every domain the change wrote rises once, together, in the same transaction**

**The write rule (enforced in code):** a change may write only what it read. `_apply` reports what it wrote and the root reverts with
"a change wrote a domain it did not read" if that is more than `_reads`. So `shareOwnership`, `transferToken` and `sellToken` read B (they can end
agreements) and read C when a right is attached and effective (it changes hands with the token).

Versions only catch stale requests. Current state decides. History (the `Transition` event) is only a log.

## Key V1.7 rules, as built
- **Token holder vs interests.** `ownerOf` is one representative with no authority. Authority comes from the recorded interests (basis points).
  The holder must always be an interest-holder (an invariant). If it leaves, the token goes to the owner above the threshold, else the largest owner.
- **Share:** the giver and the receiver both consent (EIP-712, `executeJoint`). No threshold. Even the lead cannot move another owner's interest.
- **Sale of a shared token:** every owner approves, plus a **sale terms reference**. A sole owner uses `transferToken`. Agreements that do not follow the token end at the sale (B written).
- **Use and possession are different.** Rental = use (fee reference, money outside). Custody = possession only. Exclusive rentals are alone; non-exclusive rentals can run side by side; custody never blocks a rental.
- **Attached mode:** fixed at mint. One signed assignment per right. Trademark, patent and design also need a registry change record. Pending until complete, then the owners above the threshold act as the holder. An attached right cannot be assigned to a third party.
- **Verification:** each owner who approves must hold a live Owner attestation. Whoever becomes an owner must hold one too. Token, Asset and Rights claim are read live; expiry is computed on read.
- **Holds (the Recovery box, inside the Ownership contract):** placed only by an approved hold authority (set by the admin). One hold per token at a time, 1 to 365 days, with a reference and a reason fingerprint. Only the authority that placed it lifts it; the admin cannot. It lapses by itself. Admin changes take two steps. There is no all-token stop and no separate block-only order: a hold stops every action. The Compliance module was removed.
- **Stage label:** a token that is not yet verified reads `Minted, waiting for verification`; a hold or a lost verification reads `Suspended`.
- **Rules version:** each token is pinned to the rules version it was minted under (`rulesVersion`, 17 = V1.7).
- **Transfer lock:** `transferFrom`, `safeTransferFrom` and approved operators always revert. The lock opens only inside an approved change.

## Test mode and strict mode (two separate deployments)
`ARCOSVerification` takes `testMode` in its constructor and it can never change.
- **Test mode (Amoy):** anyone may verify themselves, and a minted token gets its "ARCOS Minter Check" automatically. Claims are marked `self`.
- **Strict mode (the pilot):** only attesters the admin has approved, and only for subjects their kind may vouch for. No automatic token check.

## Deploy to Polygon Amoy (you deploy from your own wallet; nobody else ever holds your key)
1. Make a **brand-new test wallet**. Never reuse a wallet that holds anything real.
2. Get Amoy test POL: https://faucet.polygon.technology (choose Polygon Amoy). A full deployment needs well under 1 POL.
3. `cp .env.example .env` and put the test wallet's private key in `.env` (`AMOY_RPC_URL` is optional; the public one is the default).
4. `npm install`
5. `npm test` (91 tests, including the randomized invariant runs)
6. `npx hardhat run scripts/deploy.js --network amoy` writes `deployments/amoy.json` and `abi/*.json`
7. `npx hardhat run scripts/prove.js --network amoy` mints a real test token and runs the checks on-chain

If compiling is blocked on your network, set `USE_SOLCJS=1` to use the bundled compiler.
Settings you can put in `.env`: `TEST_MODE`, `OPEN_MINT`, `MAX_TOKENS` (default 500), `MAX_PER_WALLET` (default 5, the faucet cap).

## The portal (black and metallic green)

`portal/index.html` is one self-contained file: open it in a browser with a wallet extension (MetaMask or similar). No server, no install.

- After `npm run deploy:amoy` the deploy script writes `portal/deployment.js` next to it, so the portal opens already pointed at your contracts. Otherwise paste the four addresses on the Connect page.
- It is one scrolling page that follows the V1.7 demo: Open a token, Mint a test token, A. Ownership, B. Agreements and Relationships, C. Rights over the Work, the Verification module, the Recovery box (holds), Make a change, the Authority Root, History, and Failure and recovery. Connection settings are at the bottom.
- A share or a sale needs several people. One person creates a request, each signer pastes it on the Signatures page and signs in their own wallet, and anyone submits the request with the signatures. Requests expire and stop working the moment the token changes.
- It never holds a key. Every write is a transaction your wallet asks you to confirm.
- Rebuild after editing `portal/src`: `python3 portal/build.py` (needs `npm install` first, for the bundled ethers library).
- Tested end to end in a headless browser on a local chain: mint, verify, activate, rental, two-signature share, history. Not yet tested with a real wallet extension on Amoy: do one pass yourself and tell me what looks wrong.

## Caps (pilot limits that keep every loop bounded)
20 owners per token · 32 agreements per token · 32 rights records per token · 32 attestations per subject · 32 orders per token.
Worst-case rights commit: about 3.3M gas.

## Things to know before anyone relies on this
- **`ARCOSOwnership` is 24,354 bytes against the 24,576 limit.** There is about 220 bytes of room, so adding anything means moving code out first. The optimizer is set to `runs: 1` on purpose.
- Everything is TEST. `testMode` lets anyone verify anything; it must never be used with real assets.
- Direct `shareOwnership` is gone: a share always needs two signatures, so it goes through `executeJoint`. A portal has to collect the signatures.
- Access control: the admin can add attesters and issuers and set the one-time wiring. The admin **cannot** touch a token, an owner, a share or an agreement.

## Not built yet (the demo is ahead, or the item is still design)
- **Rules migration** (opt-in by all owners, refused if a live agreement would break) and **restrict-only emergency fixes**. Only the pin (`rulesVersion`) exists. Needed before a V2.0.
- **A separate commit-number stamp.** The `Transition` event carries the versions of A, B and C and the bitmask of what was written.
- **Recovery** (guardians, waiting period, owner cancel).
- **The Economic module.** Money is references only (rental fee, sale terms).
- **An audit and the legal review.** Both come after Recovery, because Recovery is in the pilot.

## Decisions I made that you should confirm
1. Every owner who approves a change must be verified (my recommendation, still open on your side).
2. Whoever becomes an owner (receiver of a share, buyer) must be verified.
3. Attestations must have an end date (1 to 730 days). The demo allowed none.
4. The Compliance module is removed. Its one job, a legal stop, became a hold: a function of the Recovery box inside the Ownership contract, not a separate module. The operator all-token pause is gone, and the old Block-only order too.
5. A faucet cap per wallet (default 5) and a pilot cap (default 500) are on by default.

## Tests
`test/ownership.test.js` (89 tests, 92 with the invariants): the lock, minting and caps, Verification (test and strict), holds in the Recovery box, A, read and write sets, B, C (Separate and Attached), the gas guard.
`test/invariants.test.js`: three seeded runs of 120 random steps. After every step: shares total 100%, no owner at 0%, the holder is an interest-holder, an exclusive rental is alone, at most one custody, the token stays locked, and a refused step leaves the state exactly as it was.

## V2.0 additions (built on top of the above)

There are two modules: the **Ownership Module** and the **Verification module**. The Ownership Module is built from six contracts so that each stays under the 24,576-byte limit. They are one module and share one Authority Root.

| Contract | Part of | Job |
| --- | --- | --- |
| ARCOSOwnership | Ownership Module, A | the ERC-721, shares, threshold, lifecycle, the Authority Root, holds |
| ARCOSAgreements | Ownership Module, B | rental, custody, delegation |
| ARCOSRights | Ownership Module, C | copyright, trademark, patent, design |
| ARCOSOwnershipExt | Ownership Module, A | buy-sell offer, forced sale on a breach, guardian recovery of a lost key, token type and description |
| ARCOSSettlement | Ownership Module | on-chain payments in a layer 2 token, obligations, split by share, withdrawals, the payment gate |
| MockStable | test only | a test payment token (tUSD, anyone can mint). Not part of the module. Not deployed when `PAYMENT_TOKEN` is set |
| ARCOSVerification | Verification module | attestations, asset registry |

**Payment gate.** With the gate on (the default, `PAYMENT_GATE=1`), a whole-token sale and a sole-owner transfer need a paid Settlement price record whose reference matches the sale reference. Each paid record can be used once. One reference can have only one live record.

**Buy-sell offer.** An owner holding at least the buyout line (default 60%) offers another owner a price per 1%. The holdout answers: sell, or buy the offerer out at the same price. Silence for the answer window counts as selling. The price is paid in Settlement to the seller alone, in a BuySell record whose reference matches the offer. Anyone then calls `complete`, and the seller's whole share moves to the buyer through the Authority Root. While an offer is open, share moves, sales and transfers are locked. An unpaid offer lapses and unlocks by itself.

**Payments are layer 2 token payments only.** Settlement accepts only tokens the admin has listed (on Amoy, the test token `tUSD` that the deploy script creates and lists; on a real chain, set `PAYMENT_TOKEN` to the real token such as USDC on Polygon). The native coin is never accepted, and nothing is listed until the admin lists it. A payer first approves Settlement, then pays.

**Forced sale on a breach.** An owner records an *obligation* in Settlement: an owner owes an amount by a time, and a forced-sale price per 1% is written into it at that moment. The payer must `accept` it. If the date passes unpaid, an owner at or above the buyout line calls `declareBreach`. That opens an offer through the Authority Root (raising the A version) at the price written in advance. The owner in default can sell, or stay silent (which counts as selling after the answer window), but cannot buy out in return. Payment is a BuySell record in Settlement with the reference printed by the portal, paid to the owner in default alone. Paying the overdue obligation, even late, cures it: `closeIfCured` ends the forced sale, and `complete` refuses once it is cured. An obligation that was never accepted can never lead to a forced sale.

**Token type.** The token holder sets the type once with `setKind`: 1 Art, 2 Membership, 3 AI Agent. It shows in the token description. It changes no rule: the same rules apply to every type.

**Guardian recovery.** The token holder names three guardians (none an owner) and a waiting period. Two guardians approve a recovery of one owner's key to a new key. After the wait, anyone commits it, unless a hold is in force. The owner can cancel while their key works. Replacing guardians waits the same period.

**Settings for the test chain** (`.env`): `OFFER_ANSWER_SECONDS` (default 600), `OFFER_PAY_SECONDS` (3600), `BUYOUT_LINE_PCT` (60), `RECOVERY_MIN_SECONDS` (60). Production values are 30 days, 30 days, 60 and 7 days. These are fixed at deploy.

**Test it on Amoy**

```
npm install
npm run deploy:amoy          # deploys all six contracts, wires them, saves deployments/amoy.json
npm run prove-v20:amoy       # runs the V2.0 rules end to end on the chain and prints PASS or FAIL for each
```

`prove-v20` funds a few throw-away wallets from yours (0.25 POL each by default, `FUND_POL` to change), and waits about 70 seconds twice: for the obligation date and for the recovery waiting period. It mints 4 tokens from your wallet, so if you already minted some, raise `MAX_PER_WALLET` in `.env` before you deploy.

**The portal.** Open `portal/index.html` (it reads `portal/deployment.js`, written by the deploy script). Connect a wallet on Amoy. Mint an Art, Membership or AI Agent token from the presets, then use the cards under Rights: Token type, Payments (get test USD, record a price or an obligation, pay, withdraw), Buy-sell offer and forced sale, and Guardian recovery. Change of ownership, agreements and rights still use the existing cards.

**Known differences from the demo and the specification**

- The buyout line is one value for the whole deployment, not set per token.
- The payment gate is on or off for the whole deployment, not per token.
- The ERC-4907 style `userOf` and `userExpires` views are on ARCOSAgreements, no longer on the token contract (the token had no room left). A marketplace that reads them from the token will not find them.
- `stage(id)` and the token description are served by ARCOSOwnershipExt. `tokenURI` on the token calls it.
- The forced-sale price is written by the owner who records the obligation, and the payer accepts it. The contract cannot judge whether that price is fair. The protections are acceptance in advance, the right to cure, and that the price cannot be chosen after the breach.
- A breach here means one thing: an accepted obligation in Settlement went unpaid past its date. Other breaches (a broken agreement term, a missed vote) are not detected by the contracts.
- Token type is a label. Rental, delegation and rights work the same for all three types.
- 152 tests pass (`npm test`). Ownership is 24,432 bytes of 24,576. Nothing is audited.
