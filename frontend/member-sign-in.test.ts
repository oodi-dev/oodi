import { expect, test } from 'bun:test';
import { checkSummary, disableNote, failedTitle, signInMethods } from './src/lib/memberSignIn';

test('says how each member signs in', () => {
  const says = (linked: boolean, passkeys: number, sso: string | null) => signInMethods({ linked, passkeys }, sso);
  expect(says(false, 1, null)).toBe('1 passkey');
  expect(says(false, 2, null)).toBe('2 passkeys');
  expect(says(true, 0, 'Microsoft')).toBe('Microsoft');
  expect(says(true, 1, 'Google')).toBe('Google and 1 passkey');
  expect(says(false, 1, 'Microsoft')).toBe('1 passkey, not linked to Microsoft');
  expect(says(false, 0, 'Microsoft')).toBe('not linked to Microsoft');
});

test('disabling keeps out only whom the provider is linked to', () => {
  expect(disableNote({ linked: true }, 'Microsoft')).not.toContain('Microsoft');
  expect(disableNote({ linked: false }, null)).not.toContain('new member');
  expect(disableNote({ linked: false }, 'Microsoft')).toContain('remove their access there too');
});

test('sums up the checks with the provider', () => {
  const member = (name: string, checked: number | null, check_error: string | null = null, suspended = false) => ({
    name,
    linked: true,
    disabled: false,
    suspended,
    checked,
    check_error,
  });
  expect(checkSummary([])).toBeNull();
  expect(checkSummary([{ ...member('Ada', null), linked: false }, member('Bob', 5, null, true)])).toBeNull();
  expect(checkSummary([member('Ada', 10), member('Bob', 20)])).toEqual({ at: 20, failed: null });
  expect(checkSummary([member('Ada', 30), member('Bob', 20, 'Down.'), member('Cy', 10, 'Down.')])).toEqual({
    at: 10,
    failed: { names: ['Bob', 'Cy'], reason: 'Down.' },
  });
  expect(checkSummary([member('Ada', null, 'Down.')])?.at).toBeNull();
  // Disabled members are checked too, but have no access to keep.
  const off = { ...member('Bob', 5, 'Down.'), disabled: true };
  expect(checkSummary([off])).toBeNull();
  expect(checkSummary([member('Ada', 10), off])).toEqual({ at: 10, failed: null });
  expect(failedTitle(['Bob', 'Cy'], 'Google')).toBe('Couldn’t check Bob and Cy with Google');
  expect(failedTitle(['A', 'B', 'C'], 'Google')).toBe('Couldn’t check 3 members with Google');
});
