import { expect, test } from 'bun:test';
import { disableNote, signInMethods } from './src/lib/memberSignIn';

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
