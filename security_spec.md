# EARNFLOW Security Specification (Phase 0 — Payload-First Security TDD)

## 1. Core Data Invariants
1. **Profile & PII Isolation**: A user profile (`/profiles/{userId}`) may only be read or created by the authenticated owner (`request.auth.uid == userId`) or a verified administrator. Role/privilege escalation fields cannot be self-assigned.
2. **Immutable Financial Ledger**: Documents in `/walletTransactions/{txId}` and `/adminAuditLogs/{logId}` are append-only (`allow update, delete: if false;`). Neither users nor administrators may silently edit or delete historical financial or audit records.
3. **Zero Client-Side Balance Forging**: New wallets must initialize with `0` across all balances (`pendingUsdCents`, `availableUsdCents`, `paidUsdCents`, `lifetimeUsdCents`). Approving pending rewards, completing payouts, or reversing conversions requires verified admin authorization.
4. **Anti-Self-Referral & Loop Prevention**: A referral record (`/referrals/{referralId}`) cannot have `referrerUid == referredUid`.
5. **Withdrawal Floor & Terminal State Lock**: Withdrawal requests require `amountUsdCents >= 500` ($5.00 default minimum) and start in `pending` status. Once a withdrawal reaches a terminal state (`paid`, `failed`, `cancelled`), non-admins cannot mutate it.
6. **Strict ID & String Bounds**: Every document ID matches `^[a-zA-Z0-9_\-]+$` (`<= 128` chars), and all strings enforce explicit `.size()` upper bounds.
7. **Temporal Integrity**: `createdAt` and `updatedAt` timestamps must match `request.time`.

## 2. The "Dirty Dozen" Adversarial Payloads
1. **Unauthenticated Profile Read**: Anonymous client attempts `GET /profiles/user_123` -> `PERMISSION_DENIED`.
2. **Cross-User PII Read**: Authenticated User A attempts `GET /profiles/user_B` -> `PERMISSION_DENIED`.
3. **Ghost Field Shadow Injection on Profile Create**: User A creates `/profiles/user_A` with `{ ..., isAdmin: true, role: "superadmin" }` -> `PERMISSION_DENIED` (blocked by `hasOnly`).
4. **Wallet Initialization Spoofing**: User A creates `/wallets/user_A` with `{ availableUsdCents: 999999 }` -> `PERMISSION_DENIED` (initial balances must be `0`).
5. **Immutable Ledger Tampering**: User A or Admin attempts `UPDATE /walletTransactions/tx_001` to inflate `amountUsdCents` -> `PERMISSION_DENIED`.
6. **Ledger History Deletion**: Admin attempts `DELETE /walletTransactions/tx_001` -> `PERMISSION_DENIED`.
7. **Self-Referral Injection**: User A creates `/referrals/ref_1` with `{ referrerUid: userA, referredUid: userA }` -> `PERMISSION_DENIED`.
8. **User Self-Approving Withdrawal**: User A updates `/withdrawalRequests/req_1` to `{ status: "paid" }` -> `PERMISSION_DENIED`.
9. **Below-Minimum Withdrawal Request**: User A creates `/withdrawalRequests/req_2` with `{ amountUsdCents: 100 }` -> `PERMISSION_DENIED`.
10. **Blanket Query Scraping**: User A attempts `LIST /walletTransactions` without `where("userId", "==", userA)` -> `PERMISSION_DENIED`.
11. **ID Poisoning / Oversized Payload**: Client writes `/supportTickets/<2000-char-id>` or `message` > 4000 chars -> `PERMISSION_DENIED`.
12. **Unverified Email Admin Spoof**: Client with `email: "onwuchiegbe@gmail.com"` and `email_verified: false` attempts admin write -> `PERMISSION_DENIED`.
