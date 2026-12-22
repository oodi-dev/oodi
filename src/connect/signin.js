// Passkey enrollment and sign-in for oodi connect (connect/passkeys.rs) and
// team mode (team/mod.rs), whose pages name their endpoints on <main>.
'use strict';

const endpoints = () => ({
  session: '/connect/session',
  loginStart: '/connect/passkeys/login/start',
  loginFinish: '/connect/passkeys/login/finish',
  ...document.querySelector('main')?.dataset,
});

const showStatus = (text, error = false) => {
  const status = document.getElementById('status');
  status.setAttribute('role', error ? 'alert' : 'status');
  status.textContent = text;
};

async function post(path, body) {
  const response = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body ?? {}),
    cache: 'no-store',
  });
  if (!response.ok) {
    const error = new Error((await response.text()) || `HTTP ${response.status}`);
    throw Object.assign(error, { status: response.status });
  }
  return response.status === 204 ? null : response.json();
}

// The server speaks WebAuthn's JSON forms (base64url for binary fields).
const base64url = {
  decode(text) {
    const base64 = text.replace(/-/g, '+').replace(/_/g, '/');
    const binary = atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4));
    return Uint8Array.from(binary, (c) => c.charCodeAt(0)).buffer;
  },
  encode(buffer) {
    let binary = '';
    for (const byte of new Uint8Array(buffer)) binary += String.fromCharCode(byte);
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  },
};

function creationOptions(json) {
  if (PublicKeyCredential.parseCreationOptionsFromJSON) return PublicKeyCredential.parseCreationOptionsFromJSON(json);
  return {
    ...json,
    challenge: base64url.decode(json.challenge),
    user: { ...json.user, id: base64url.decode(json.user.id) },
    excludeCredentials: (json.excludeCredentials ?? []).map((c) => ({ ...c, id: base64url.decode(c.id) })),
  };
}

function requestOptions(json) {
  if (PublicKeyCredential.parseRequestOptionsFromJSON) return PublicKeyCredential.parseRequestOptionsFromJSON(json);
  return {
    ...json,
    challenge: base64url.decode(json.challenge),
    allowCredentials: (json.allowCredentials ?? []).map((c) => ({ ...c, id: base64url.decode(c.id) })),
  };
}

function credentialJSON(credential) {
  if (credential.toJSON) return credential.toJSON();
  const response = {};
  for (const name of ['clientDataJSON', 'attestationObject', 'authenticatorData', 'signature', 'userHandle']) {
    if (credential.response[name]) response[name] = base64url.encode(credential.response[name]);
  }
  return {
    id: credential.id,
    rawId: base64url.encode(credential.rawId),
    type: credential.type,
    response,
    clientExtensionResults: credential.getClientExtensionResults(),
  };
}

function failed(error) {
  if (error.name === 'NotAllowedError') {
    showStatus('The passkey prompt was dismissed. Try again.', true);
  } else if (error.name === 'InvalidStateError') {
    showStatus('This device already has a passkey for this server. Sign in with it instead.', true);
  } else if (error instanceof DOMException) {
    showStatus('Could not use this passkey. Try another passkey or device.', true);
  } else if (error.status && error.status < 500) {
    showStatus(error.message, true);
  } else {
    showStatus('Could not complete sign-in. Check your connection and try again.', true);
  }
}

async function enroll(button, fragment) {
  // The code arrives in the fragment, which never reaches a server or a log.
  const code = new URLSearchParams(fragment.slice(1)).get('code');
  if (!code) {
    showStatus('This page has no enrollment code. Open the original link again or run oodi connect-enroll for a new link.', true);
    button.hidden = true;
    return;
  }
  let started;
  button.addEventListener('click', async () => {
    button.disabled = true;
    showStatus('');
    try {
      // A dismissed prompt keeps the started enrollment for a retry.
      started ??= await post('/connect/passkeys/register/start', { code });
      const credential = await navigator.credentials.create({ publicKey: creationOptions(started.options.publicKey) });
      await post('/connect/passkeys/register/finish', { id: started.id, credential: credentialJSON(credential) });
      showStatus('Passkey added. Opening oodi…');
      location.replace('/');
    } catch (error) {
      failed(error);
      if (error.status === 401 || error.name === 'InvalidStateError') button.hidden = true;
      else button.disabled = false;
    }
  });
}

// This page stands in for whatever URL asked for a sign-in, where a reload then
// opens it; at its own address, go where the app was (`?then=`), else home.
function proceed() {
  if (location.pathname !== '/connect/login') {
    location.reload();
    return;
  }
  location.replace(returnTo(new URLSearchParams(location.search).get('then')));
}

// Where `?then=` leads, resolved as the browser would, if on this site;
// else home. Checking the parsed URL, not the text, is what catches values
// the parser rewrites (tabs and newlines dropped, backslashes as slashes).
function returnTo(then) {
  try {
    const target = new URL(then ?? '/', location.origin);
    if (target.origin === location.origin && /^https?:$/.test(target.protocol)) return target.href;
  } catch {}
  return new URL('/', location.origin).href;
}

// Signed in all the same, after linking an account failed: say so beside why.
function stillSignedIn(note) {
  document.getElementById('ways').hidden = true;
  note.querySelector('a').href = returnTo(new URLSearchParams(location.search).get('then'));
  note.hidden = false;
}

async function login(button) {
  // `?reauth` asks for a fresh sign-in even with a session, as changes over
  // the relay require.
  const reauth = new URLSearchParams(location.search).has('reauth');
  const api = endpoints();
  let signingIn = false;
  button.addEventListener('click', async () => {
    signingIn = true;
    button.disabled = true;
    showStatus('');
    try {
      const started = await post(api.loginStart);
      const credential = await navigator.credentials.get({ publicKey: requestOptions(started.options.publicKey) });
      const answer = await post(api.loginFinish, {
        ceremony: started.ceremony,
        credential: credentialJSON(credential),
      });
      if (answer?.link) {
        linkAccount(answer.link);
        // For when that expires, which leads back here.
        button.disabled = false;
      } else {
        proceed();
      }
    } catch (error) {
      failed(error);
      button.disabled = false;
    }
  });

  if (!button.hidden) button.disabled = false;

  // A same-site reload sends a Strict cookie omitted on cross-site navigation.
  // Once a user starts signing in, ignore even a late success or network error.
  if (reauth) return;
  try {
    const response = await fetch(api.session, { cache: 'no-store' });
    if (signingIn || response.status !== 204) return;
    const note = document.getElementById('signed-in');
    if (note && new URLSearchParams(location.search).has('link')) stillSignedIn(note);
    else proceed();
  } catch (error) {
    if (!signingIn) failed(error);
  }
}

// Where this page was headed, if anywhere, for the provider to return to.
function headedTo() {
  if (location.pathname === '/connect/login') return new URLSearchParams(location.search).get('then');
  return location.pathname + location.search + location.hash;
}

// With a provider, a passkey signs in only admins; it leads others here, to
// link their account there.
function linkAccount(link) {
  const show = (linking) => {
    document.getElementById('sign-in').hidden = linking;
    document.getElementById('link').hidden = !linking;
  };
  show(true);
  const button = document.getElementById('link-start');
  // Replaces an expired link's.
  button.onclick = async () => {
    button.disabled = true;
    showStatus('');
    try {
      const { url } = await post(endpoints().link, { link, then: headedTo() });
      location.assign(url);
    } catch (error) {
      // Use the fixed SSO guidance even when a proxy supplied the body.
      if (error.status === 503) showStatus("The identity provider can't be reached. Try again later.", true);
      else if (error.status === 500) showStatus("oodi couldn't finish signing you in. Ask an admin to check its log.", true);
      else failed(error);
      // The passkey sign-in expired: only another gets further.
      if (error.status === 401) show(false);
    }
    // Also for coming back here from the provider's page.
    button.disabled = false;
  };
  button.focus();
}

// Team mode's identity provider, which returns to where this page was headed.
function singleSignOn(link) {
  const then = headedTo();
  if (then) link.href = `/sso/start?then=${encodeURIComponent(then)}`;
}

// Team mode's first admin: the access token (or a setup link from
// `oodi team-setup`, whose code is in the fragment), a name, and a passkey.
function bootstrap(form, fragment) {
  const api = endpoints();
  const button = form.querySelector('button');
  // Like enrollment codes, kept out of servers and logs, and the address bar.
  const setup = new URLSearchParams(fragment.slice(1)).get('setup');
  const token = form.elements.namedItem('token');
  if (setup) {
    token.required = false;
    token.closest('label').hidden = true;
  }
  let started;
  let sent;
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    button.disabled = true;
    showStatus('');
    const fields = {
      ...(setup ? { setup } : { token: token.value.trim() }),
      name: form.elements.namedItem('display-name').value.trim(),
      email: form.elements.namedItem('email').value.trim(),
    };
    try {
      const key = JSON.stringify(fields);
      if (sent !== key) started = undefined;
      started ??= await post(api.bootstrapStart, fields);
      sent = key;
      let credential;
      try {
        credential = await navigator.credentials.create({ publicKey: creationOptions(started.options.publicKey) });
      } catch (error) {
        // Only a dismissed prompt keeps the enrollment for a retry.
        if (error.name !== 'NotAllowedError') started = undefined;
        throw error;
      }
      // Finishing spends it, whatever the answer: a retry starts afresh.
      const { ceremony } = started;
      started = undefined;
      await post(api.bootstrapFinish, { ceremony, credential: credentialJSON(credential) });
      showStatus('Passkey added. Opening oodi…');
      proceed();
    } catch (error) {
      failed(error);
      button.disabled = false;
    }
  });
}

// An invite link (`/team/join#<code>`): a name, an email, and a passkey.
async function join(form, fragment) {
  const api = endpoints();
  const button = form.querySelector('button');
  // Kept out of servers, logs, and the address bar, like setup codes.
  const code = fragment.slice(1);
  const unavailable = () => {
    form.hidden = true;
    showStatus('This invite was used, revoked, or has expired. Ask an admin for a new one.', true);
  };
  if (!code) {
    showStatus('This page has no invite code. Open the original invite link again, or ask an admin for a new one.', true);
    return;
  }

  // join_start checks the invite before rejecting the empty profile (400).
  // No ceremony starts. Only a definitive refusal rules out submitting.
  showStatus('Checking invite…');
  try {
    await post(api.joinStart, { code, name: '', email: '' });
  } catch (error) {
    if (error.status === 401) return unavailable();
    if (error.status !== 400) {
      showStatus(error.status === 429
        ? 'Too many attempts. Open the original invite again in a minute.'
        : 'Could not check the invite. Open the original link again.', true);
      return;
    }
  }
  showStatus('');
  form.hidden = false;
  let started;
  let sent;
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    button.disabled = true;
    showStatus('');
    const fields = {
      code,
      name: form.elements.namedItem('display-name').value.trim(),
      email: form.elements.namedItem('email').value.trim(),
    };
    try {
      const key = JSON.stringify(fields);
      if (sent !== key) started = undefined;
      started ??= await post(api.joinStart, fields);
      sent = key;
      let credential;
      try {
        credential = await navigator.credentials.create({ publicKey: creationOptions(started.options.publicKey) });
      } catch (error) {
        // Only a dismissed prompt keeps the enrollment for a retry.
        if (error.name !== 'NotAllowedError') started = undefined;
        throw error;
      }
      const { ceremony } = started;
      started = undefined;
      await post(api.joinFinish, { ceremony, credential: credentialJSON(credential) });
      showStatus('Passkey added. Opening oodi…');
      location.replace('/');
    } catch (error) {
      if (error.status === 401 && error.message.startsWith('This invite ')) return unavailable();
      failed(error);
      button.disabled = false;
    }
  });
}

function hasEntryFragment() {
  return location.hash && (
    location.pathname === '/team/join' ||
    location.pathname === '/connect/enroll' ||
    new URLSearchParams(location.hash.slice(1)).has('setup')
  );
}

// Reopening a link in this tab can change only the fragment. Start with
// fresh forms and handlers so a previous code or ceremony can't be reused.
window.addEventListener('hashchange', () => {
  if (hasEntryFragment()) location.reload();
});

document.addEventListener('DOMContentLoaded', () => {
  const fragment = location.hash;
  if (hasEntryFragment()) {
    history.replaceState(null, '', location.pathname + location.search);
  }
  // Passkeys are bound to one address; elsewhere they can't work.
  const origin = document.querySelector('main')?.dataset.origin;
  if (origin && origin !== location.origin) {
    for (const control of document.querySelectorAll('button, input')) control.disabled = true;
    document.getElementById('sso')?.remove();
    const link = document.createElement('a');
    link.href = origin + '/';
    link.textContent = origin;
    const status = document.getElementById('status');
    status.textContent = 'Sign in at ';
    status.append(link, '.');
    return;
  }
  const ssoLink = document.getElementById('sso');
  const enrollButton = document.getElementById('enroll');
  let loginButton = document.getElementById('login');
  let bootstrapForm = document.getElementById('bootstrap');
  const joinForm = document.getElementById('join');
  if (ssoLink) {
    singleSignOn(ssoLink);
    // With a provider, the first admin's setup shows only for a setup link.
    if (bootstrapForm && new URLSearchParams(fragment.slice(1)).has('setup')) {
      document.getElementById('sign-in').hidden = true;
      document.getElementById('setup').hidden = false;
      loginButton = null;
    } else {
      bootstrapForm = null;
    }
  }
  if (!window.PublicKeyCredential) {
    if (ssoLink && loginButton) {
      loginButton.hidden = true;
      login(loginButton).catch(failed);
    } else {
      for (const control of [enrollButton, loginButton, bootstrapForm]) {
        if (control) control.hidden = true;
      }
      if (enrollButton || loginButton || bootstrapForm || joinForm) {
        showStatus('Open the original link in a browser that supports passkeys.', true);
      }
    }
    return;
  }
  if (enrollButton) enroll(enrollButton, fragment);
  if (loginButton) login(loginButton).catch(failed);
  if (bootstrapForm) bootstrap(bootstrapForm, fragment);
  if (joinForm) join(joinForm, fragment);
});
