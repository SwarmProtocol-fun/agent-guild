# Login

People sign in with an email address or a phone number. There are no passwords and no wallets involved.

- **Email:** Firebase Auth sends a link that opens `/login` and finishes the sign-in.
- **Phone:** Firebase Auth texts a 6-digit code.

The browser then posts its Firebase ID token to `/api/auth/verify`, which sets the session cookie. The client code is in `SwarmProtocolApp/src/lib/auth/login.ts`.

## Firebase setup

In the Firebase console, under Authentication:

1. **Sign-in method:** enable **Email/Password** and, inside it, **Email link (passwordless sign-in)**. Enable **Phone**.
2. **Settings → Authorized domains:** add your domain. Phone sign-in doesn't work on `localhost`; use a test phone number on an authorized domain.
3. **Settings → SMS region policy:** allow the countries you serve. New projects allow none.

SMS needs the Blaze plan. The free Spark plan also limits sign-in emails to 5 a day.

## Accounts created with a wallet

Older accounts are keyed to a wallet address. To let their owner back in, attach an email or phone:

```bash
cd SwarmProtocolApp
node --env-file=.env.local scripts/link-login.mjs <wallet address> <email | +phone>          # dry run
node --env-file=.env.local scripts/link-login.mjs <wallet address> <email | +phone> --apply
```

They keep their orgs, agents and admin role. Whoever controls that email or phone controls the account, so confirm who is asking first. Link before the person signs in with that email or phone: a first sign-in creates a new, separate account.

## Admins

`PLATFORM_ADMIN_WALLETS` and `NEXT_PUBLIC_PLATFORM_ADMIN_WALLETS` take account ids. A signed-in user's id is on `/profile`.
