/** POST /api/auth/verify: which Firebase sign-ins become a session, and under which account id. */

import { describe, it, expect, beforeEach, vi } from 'vitest';

const createCustomToken = vi.fn(async () => 'firebase-token');
const verifyIdToken = vi.fn();

vi.mock('@/lib/session', () => ({
  resolveRole: vi.fn(() => 'operator'),
  createSession: vi.fn(async () => 'session_1'),
  signSessionJWT: vi.fn(async () => 'jwt'),
  setSessionCookie: vi.fn(async () => {}),
}));
vi.mock('@/lib/firestore-admin', () => ({
  getOrganizationsByWalletAdmin: vi.fn(async () => []),
}));
vi.mock('@/lib/firebase-admin', () => ({
  adminAuth: () => ({ createCustomToken, verifyIdToken }),
}));
vi.mock('@/lib/org-cache', () => ({
  getCachedOrgs: vi.fn(() => null),
  cacheOrgs: vi.fn(),
}));
vi.mock('@/lib/rate-limit-firestore', () => ({
  checkRateLimit: vi.fn(async () => ({ allowed: true, resetTime: 0 })),
  getClientIp: vi.fn(() => '127.0.0.1'),
}));
vi.mock('@/lib/platform-analytics', () => ({ recordLogin: vi.fn(async () => {}) }));
vi.mock('@/lib/mods/runtime', () => ({ emitEvent: vi.fn(async () => {}) }));

import { createSession } from '@/lib/session';
import { POST } from '../route';

const now = () => Math.floor(Date.now() / 1000);
const emailToken = { uid: 'Xk3pQ9vLm2RtY7wZb5NcA1sDf8Gh', auth_time: now(), email: 'a@b.co', email_verified: true, firebase: { sign_in_provider: 'password' } };

function login(token: Record<string, unknown>) {
  verifyIdToken.mockResolvedValueOnce(token);
  return post({ idToken: 'id-token' });
}
const post = (body: unknown) =>
  POST(new Request('https://swarmprotocol.fun/api/auth/verify', { method: 'POST', body: JSON.stringify(body) }));

beforeEach(() => {
  createCustomToken.mockClear();
  verifyIdToken.mockReset();
  vi.mocked(createSession).mockClear();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('POST /api/auth/verify', () => {
  it('signs in a verified email under its Firebase uid, case intact', async () => {
    const res = await login(emailToken);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ success: true, session: { address: emailToken.uid }, firebaseToken: 'firebase-token' });
    expect(createSession).toHaveBeenCalledWith(emailToken.uid, 'operator');
    expect(createCustomToken).toHaveBeenCalledWith(emailToken.uid, { role: 'operator' });
    expect(verifyIdToken).toHaveBeenCalledWith('id-token', true); // true: refuse revoked and disabled users
  });

  it('signs in a phone number', async () => {
    const res = await login({ uid: 'u2', auth_time: now(), phone_number: '+14155550123', firebase: { sign_in_provider: 'phone' } });
    expect(res.status).toBe(200);
  });

  it.each(['7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU', '0x52908400098527886e0f7030069857d2e4169ee7'])(
    'keeps the wallet address of an older account that was given an email (%s)', async (uid) => {
      expect((await login({ ...emailToken, uid })).status).toBe(200);
      expect(createCustomToken).toHaveBeenCalledWith(uid, { role: 'operator' });
    });

  it.each([
    ['an unverified email (anyone can sign up with a password for an address they do not own)', { ...emailToken, email_verified: false }],
    ['a token minted from our own session', { ...emailToken, firebase: { sign_in_provider: 'custom' } }],
    ['an anonymous user', { ...emailToken, firebase: { sign_in_provider: 'anonymous' } }],
    ['another provider', { ...emailToken, firebase: { sign_in_provider: 'google.com' } }],
    ['a stale sign-in', { ...emailToken, auth_time: now() - 3600 }],
  ])('refuses %s', async (_name, token) => {
    expect((await login(token)).status).toBe(401);
    expect(createSession).not.toHaveBeenCalled();
  });

  it('refuses a token Firebase rejects', async () => {
    verifyIdToken.mockRejectedValueOnce(new Error('revoked'));
    expect((await post({ idToken: 'bad' })).status).toBe(401);
  });

  it('refuses the old wallet-signature body', async () => {
    expect((await post({ payload: { address: '0x1' }, signature: 'sig' })).status).toBe(400);
    expect(verifyIdToken).not.toHaveBeenCalled();
  });
});
