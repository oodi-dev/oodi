/**
 * WebAuthn's JSON forms (base64url for binary fields), which the server
 * speaks, for adding a passkey from the app (Settings → Account). The
 * sign-in pages do the same in `src/connect/signin.js`.
 */

function decode(text: string): ArrayBuffer {
  const base64 = text.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4));
  return Uint8Array.from(binary, (c) => c.charCodeAt(0)).buffer;
}

function encode(buffer: ArrayBuffer): string {
  let binary = '';
  for (const byte of new Uint8Array(buffer)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

type Json = Record<string, unknown>;
type CredentialJson = { id: string; [key: string]: unknown };

function creationOptions(json: Json): PublicKeyCredentialCreationOptions {
  const parse = (
    PublicKeyCredential as unknown as {
      parseCreationOptionsFromJSON?: (json: Json) => PublicKeyCredentialCreationOptions;
    }
  ).parseCreationOptionsFromJSON;
  if (parse) return parse(json);
  const user = json.user as Json;
  return {
    ...json,
    challenge: decode(json.challenge as string),
    user: { ...user, id: decode(user.id as string) },
    excludeCredentials: ((json.excludeCredentials as CredentialJson[] | undefined) ?? []).map((c) => ({
      ...c,
      id: decode(c.id),
    })),
  } as unknown as PublicKeyCredentialCreationOptions;
}

function credentialJson(credential: PublicKeyCredential): Json {
  const toJSON = (credential as unknown as { toJSON?: () => Json }).toJSON;
  if (toJSON) return toJSON.call(credential);
  const response = credential.response as unknown as Record<string, ArrayBuffer | undefined>;
  const encoded: Record<string, string> = {};
  for (const name of ['clientDataJSON', 'attestationObject']) {
    const value = response[name];
    if (value) encoded[name] = encode(value);
  }
  return {
    id: credential.id,
    rawId: encode(credential.rawId),
    type: credential.type,
    response: encoded,
    clientExtensionResults: credential.getClientExtensionResults(),
  };
}

/** Creates a credential for the server's registration options. */
export async function createPasskey(options: Json): Promise<Json> {
  const credential = await navigator.credentials.create({ publicKey: creationOptions(options) });
  if (!credential) throw new Error('No passkey was created.');
  return credentialJson(credential as PublicKeyCredential);
}
