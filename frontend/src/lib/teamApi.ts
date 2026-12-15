import { needsPasskey } from '../components/AuthGate';

/** A failed request, with the server's message. */
export class Failed extends Error {}

/** A team API request; JSON in and out. Passkey 401s go to the sign-in page. */
export async function call<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      cache: 'no-store',
      ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    });
  } catch {
    throw new Failed("Couldn't reach oodi.");
  }
  if (needsPasskey(response)) throw new Failed('Sign in again.');
  if (!response.ok) throw new Failed((await response.text()) || response.statusText);
  return (response.status === 204 ? null : await response.json()) as T;
}

export const message = (error: unknown) => (error instanceof Error ? error.message : 'The request failed.');
