# Security Specification & Invariants

## 1. Data Invariants
1. **Strict Vault Ownership**: A `vaultProfiles/{userId}` document may only be read (`get`), created, updated, or deleted by an authenticated, email-verified user whose `request.auth.uid == userId` and `incoming().ownerUid == userId`.
2. **No Directory Scraping**: `allow list` on `/vaultProfiles` is permanently `false` so no user can enumerate other users' cloud profiles.
3. **Immutable Ownership & Creation Time**: `ownerUid` and `createdAt` are immutable after creation; `createdAt` and `updatedAt` must strictly equal `request.time`.
4. **Strict Schema & Bounded Sizes**: Only declared fields (`ownerUid`, `vaultName`, `displayName`, `defaultLockType`, `createdAt`, `updatedAt`) are permitted; all strings are size-bounded (`<= 80` or `<= 128`).

## 2. Adversarial "Dirty Dozen" Payloads (Expected: PERMISSION_DENIED)
1. Unauthenticated `get` on `/vaultProfiles/userA`
2. Unauthenticated `list` on `/vaultProfiles`
3. Authenticated `list` on `/vaultProfiles` by `userA`
4. Cross-user `get` on `/vaultProfiles/userB` by `userA`
5. Unverified email (`email_verified: false`) `create` on `/vaultProfiles/userA`
6. Spoofed `ownerUid` (`ownerUid: "userB"`) on `create` at `/vaultProfiles/userA` by `userA`
7. Ghost field (`isAdmin: true`) injected on `create` or `update`
8. Oversized `vaultName` (> 80 chars) on `create` or `update`
9. Invalid `defaultLockType` (`"none"`) on `create` or `update`
10. Client-forged `createdAt` timestamp not equal to `request.time`
11. Mutating `ownerUid` or `createdAt` during `update`
12. Invalid document ID (`userA$bad`) violating `^[a-zA-Z0-9_\-]+$`
