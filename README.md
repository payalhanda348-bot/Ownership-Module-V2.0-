# Ownership-Module-V2.0-
 
ARCOS — Module & Ownership Module

- ARCOS Ownership Module V2.0 Amoy testnet onchain:https://ownership-module.netlify.app/ 
- ARCOS Ownership Module V1.7 demo in html (https://ownershipmodule.netlify.app)
- ARCOS Ownership Module V1.2 demo in html( https://payalhanda348-bot.github.io/Ownership-Module-V1.2./Ownership%20Module%20demo%20V1.2..html)
- ARCOS Ownership Module V1.0 Html interactive demo (https://flourishing-druid-5ba266.netlify.app)
- ARCOS Ownership Module V0.5 [ARCOS V0.5 Prototype demo]( https://arcos-prototype-v0-5.vercel.app/)
- ARCOS Website: https://arcos-ac.netlify.app/


# ARCOS — Module & Ownership Module

**Infrastructure that makes an NFT a Programmable, Operational Digital Asset.**

An NFT today can be held and traded. ARCOS makes it something that can also be operated: shared, rented, delegated, licensed, sold and recovered, under rules the contract enforces.

This page explains two things:

- **Module**: the structure every ARCOS capability is built on
- **Ownership Module (V2.0)**: the first module built on that structure

> **Status:** under test on Polygon Amoy. Not audited, no legal review, not on mainnet. Do not use it to hold real value.

## The problem

An ERC-721 token proves that one wallet holds a token. It does not say:

- whether several people own the asset, and in what shares
- who may use it, and until when
- who holds the rights over the work
- which agreements end and which continue when it is sold
- what happens when owners disagree or a key is lost

Existing standards each cover a fragment. ERC-4907 names a temporary user, ERC-2981 signals a royalty, ERC-5218 records a licence. None of them knows about the others, and none decides who may change what.

A strong team can write that coordination itself for one project. The next project then has to build it again. ARCOS turns that work into reusable infrastructure.

---

# Part 1: Module

A Module is a **governed state machine**. It holds state, decides who may change that state, and refuses any change that breaks its rules.

It is not a list of features. Rental or custody is the visible output. The module is the structure underneath that makes the output enforceable.

| Part | Question it answers |
|---|---|
| **Governed State** | What is true now? |
| **Authority Root** | Who may change it, and against which version? |
| **Transitions** | What changes are possible? |
| **Invariants** | What must still hold after any change? |
| **Lifecycle** | What stage is the asset in? |
| **History** | What happened? A log only; it never decides anything. |
| **Recovery** | What happens when normal authority is lost or blocked? |

Three rules apply to every module:

1. **One path for change.** Nothing reaches the state except through the Authority Root.
2. **No duplicate state.** If one module already answers a question, others ask it instead of keeping a copy.
3. **ERCs at the boundary.** A standard interface is used where one fits. The state, the authority and the enforcement belong to the module.

---

# Part 2: Ownership Module (V2.0)

The Ownership Module makes ownership something the token *operates*, not only something a wallet *has*.

| Question | Plain NFT | With the Ownership Module |
|---|---|---|
| Who owns it? | One wallet | Up to 20 owners, each with a share |
| Who decides? | The holder | Owners above a threshold; some acts need more |
| Who may use it? | Not recorded | Agreements with parties, conditions and an end |
| Who holds the rights over the work? | Often assumed to be the owner | A named holder for each right |
| What does a sale do to agreements? | Nothing is recorded | Each one ends or follows the token, as marked |

## Governed State

| Domain | What it holds |
|---|---|
| **A. Ownership** | Owners and shares, decision threshold, life stage, holds, buy-sell offers, forced sale, guardian recovery |
| **B. Agreements and Relationships** | Rental, custody and delegation |
| **C. Rights over the Work** | Copyright, trademark, patent and design: the holder of each, licences and assignments |

**A** is the accountability layer: who owns this token, how much each owner holds, and whether each owner is verified.

**B** never changes who owns the token. A conflict check refuses an agreement that contradicts one already in force, such as a second exclusive rental.

**C** is a record and evidence layer. It stores a fingerprint of a signed document, not the document. Legal effect comes from the document and the law, not from the contract.

## Authority Root

Every change to A, B or C takes one path:

```
Request (carries the versions it was made against)
       ↓
Read current state, refuse if stale
       ↓
Check authority
       ↓
Check verification, life stage and preconditions
       ↓
Apply the change, test the invariants
       ↓
Commit: versions rise, History event recorded
```

A failure at any step undoes the whole change.

| Act | Who must approve |
|---|---|
| Ordinary change | Owners holding more than the threshold |
| Irreversible or rule-changing act | More than the threshold or 66%, whichever is larger |
| Sale of the whole token | Every owner |

The table covers acts by the owners. A right that is held separately from the token is controlled by its named holder.

The token is transfer-locked. An ordinary ERC-721 transfer cannot move it; only a governed action can.

## Lifecycle

```
Minted  →  Active  →  Ended
```

A token becomes Active only after its owner, token, asset and rights claim are all verified. It is suspended if its token or asset check lapses, or if a hold is placed on it.

## When owners disagree or a key is lost

- **Buy-sell offer:** a majority owner above a set line can name a price to a holdout, who must sell at that price or buy the offerer out at it. No answer counts as selling.
- **Forced sale:** opens when an owner misses a payment they had accepted. Paying late, before the sale completes, stops it.
- **Guardian recovery:** two of three named guardians can move an owner's share to a new address after a delay. The current owner can cancel it.

## What it connects to

| Component | What it does |
|---|---|
| **Verification** (separate module) | Records who vouched for the owner, token, asset and rights claim, and until when. Read live. It does not prove that a claim is true. |
| **Settlement** (supporting contract) | Takes payment in a listed ERC-20 token and credits owners by share. A priced change can wait for payment. It cannot write ownership. |

The Ownership Module reads both directly on-chain today. **MAS**, the planned layer for coordinating many modules, is at design stage and is not part of V2.0.

## Why it is native

The rules live in the token's own contract from mint. A layer wrapped around an existing NFT can be bypassed by calling `transferFrom` directly. The cost is that NFTs already minted elsewhere cannot join today.

## Known limits

- The chain records authority and payment. It cannot stop someone copying a file or ignoring a licence.
- Verification is only as honest as its attesters and the admin who approves them.
- Granting a licence in domain C does not yet wait for payment.
- Art, Membership and AI Agent are labels on a token. They change no rule yet.

## Open questions

- Should a membership token ever be transferable?
- Should an AI agent token be locked while its operator is live?
- Should a licensee be able to sublicense?
- Should there be a wrapper for existing NFTs?

## Contributing

Contributions from Solidity engineers and ERC authors are welcome. The most useful help now: review the Ownership Module, try to break its rules on testnet, and challenge the open questions. Please open an issue.
