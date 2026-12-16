---
title: "Single sign-on"
sidebar:
  order: 7
---

On a [team server](access.md#team-mode), members can sign in with their
company account from Microsoft Entra ID or Google Workspace. Nobody needs an
invite: your provider decides who gets in, and each person's account and
[home](access.md#homes) are made the first time they sign in.

Set up team mode first, since you need its address, `[team] url`. Read its
[trust model](access.md#trust-model) too: everyone the provider lets in shares
one Unix account.

:::caution
Single sign-on is new. It's tested against a simulated provider, but hasn't yet
been tried against real Microsoft Entra ID and Google Workspace tenants. Keep
[an admin with a passkey](#keep-an-admin-with-a-passkey), so you can still get
in if it doesn't work with yours. After setting it up, check that people who
shouldn't get in are refused, and that [removing someone's
access](#losing-access) at the provider ends it here.
:::

## Microsoft Entra ID

In the [Microsoft Entra admin center](https://entra.microsoft.com):

1. Under **Entra ID → App registrations**, select **New registration**. Choose
   accounts in this organizational directory only. Add a redirect URI for the
   **Web** platform: your team URL followed by `/sso/callback`, for example
   `https://oodi.example.com/sso/callback`.
2. From the app's **Overview**, copy the **Application (client) ID** and the
   **Directory (tenant) ID**.
3. Under **Certificates & secrets**, make a client secret and copy its
   **Value**, which is shown once. Note when it expires.
4. Under **App roles**, create a role for admins with the value `oodi.admin`,
   for users and groups. Create `oodi.member` too if you want to name who may
   sign in by role.
5. Under **Entra ID → Enterprise apps**, open the app. In **Properties**, set
   **Assignment required?** to **Yes**, so only people you assign get in.
   Otherwise everyone in the tenant can sign in, unless you set `member-role`.
6. Under **Users and groups**, assign people, and pick their role.
7. Back in the app registration, under **API permissions**, check that
   Microsoft Graph's delegated permission **User.Read** is listed, and add it
   if not. oodi asks for it to fetch [profile photos](#profile-photos). Select
   **Grant admin consent**, so people aren't asked themselves. If your tenant
   doesn't let people consent to apps, nobody can sign in without this.

Save the secret in a file only oodi's account can read, then add the provider
to `config.toml`:

```toml
[sso]
issuer = "https://login.microsoftonline.com/<tenant ID>/v2.0"
client-id = "<client ID>"
client-secret-file = "/etc/oodi/sso-secret"
admin-role = "oodi.admin"
member-role = "oodi.member"   # optional
```

Use your own tenant's ID. oodi refuses `common`, `organizations`, and
`consumers`, which other tenants' accounts could sign in through.

## Google Workspace

In the [Google Cloud console](https://console.cloud.google.com), with a
project that belongs to your organization:

1. Under **Google Auth Platform → Audience**, set the user type to
   **Internal**, so only your organization's accounts can sign in.
2. Under **Clients**, create a client of type **Web application**. Add your
   team URL followed by `/sso/callback` to its **Authorized redirect URIs**.
3. Copy the client ID and secret.

Save the secret in a file only oodi's account can read, then add the provider
to `config.toml`:

```toml
[sso]
issuer = "https://accounts.google.com"
client-id = "<client ID>"
client-secret-file = "/etc/oodi/sso-secret"
hosted-domain = "example.com"
admins = ["ada@example.com"]
```

`hosted-domain` is required: oodi refuses accounts of any other domain, and
personal Google accounts. Google has no app roles, so `admins` lists the
admins' addresses.

## Settings

Restart oodi after a change: `[sso]` and the secret file are read when it
starts. If the table is incomplete, or the secret can't be read, oodi doesn't
start, rather than start without your provider. If only the provider can't be
reached, oodi starts, and signing in works once it can be.

| Key | Meaning |
| --- | --- |
| `issuer` | The provider, as above |
| `client-id` | The app's client ID |
| `client-secret-file` | A file holding only the client secret: an absolute path, or one from `~/` |
| `admin-role` | Entra: the app role that makes an admin. Without it, nobody becomes an admin through Entra |
| `member-role` | Entra: if set, only people with this role or the admin role can sign in |
| `hosted-domain` | Google: your Workspace domain |
| `admins` | Google: the admins' addresses |
| `session-hours` | How long a sign-in through the provider lasts, from 1 to 168 hours; 12 by default |

## Signing in

The sign-in page shows **Sign in with Microsoft** or **Sign in with Google**,
and **Sign in with a passkey** below it, for admins and for
[members who joined before](#members-who-joined-before).

- The provider sets a person's role when they sign in through it and at each
  [hourly check](#losing-access), so their role can't be changed in
  **Settings → Members**.
- Their name and email come from the provider the first time. They can change
  both in **Settings → Account**, and later sign-ins don't change them back.
- People are recognized by their account at the provider, never by their
  address.
- Invites are off: `oodi invite` is refused, and pending invites are dropped
  when oodi starts with `[sso]`.

Signing in through the provider lasts up to `session-hours`.

## Members who joined before

Members who joined with a passkey link their company account once. They keep
their tasks, epics, panes, and home.

- **Members** are signed out when oodi restarts with `[sso]`. They select
  **Sign in with a passkey**, then **Continue with Microsoft** (or **Google**),
  and sign in there. From then on they use only their company account, and
  their passkeys here are removed.
- **Admins** still sign in with their passkey. They link in **Settings →
  Account** and keep their passkeys if the provider makes them an admin too.
  Otherwise they become a member. Linking replaces that browser's session, so
  its other tabs reconnect. oodi refuses a link that would leave no
  admin with a passkey.

Tell everyone, admins included, to use their passkey first. Someone who starts
with **Sign in with Microsoft** gets a second, separate account, even with the
same email. The company account then belongs to that one, so linking it is
refused. To fix this, remove the new member in **Settings → Members**, and have
them sign in with their passkey.

A link can't be undone. If you later turn `[sso]` off or change the provider,
members without a passkey can't get back into their accounts.

## Keep an admin with a passkey

Only admins have passkeys. Signing in with one doesn't ask the provider, so it
works when the provider is down or the client secret has expired. The session
lasts 7 days. It doesn't work for an admin the provider has
[refused](#losing-access), until they sign in through it again.

Keep one admin who isn't linked, with a passkey stored somewhere safe. The
provider can't demote that admin, whatever changes there. An admin it demotes
loses their passkeys, even the last admin.

If no admin has a passkey, the sign-in page stays as it is, and doesn't take
the access token. Run `oodi team-setup` on the server for a link that sets up a
new admin with a passkey (see [The first admin](access.md#the-first-admin)).

## Profile photos

Avatars show people's photos from Entra or Google, and their initials without
one. oodi's server fetches the photo each time someone signs in through the
provider, so a new one shows after their next sign-in. Browsers get photos
only from oodi.

oodi takes PNG, JPEG, and WebP photos of up to 1 MiB. It keeps them in
`state.avatars` beside `state.json`, readable only by the server's account, and
deletes a member's photo when they are removed. A problem with a photo never
stops a sign-in; oodi's log says what it was.

## Losing access

About once an hour, oodi asks the provider whether it still admits each linked
member, signed in or not. Someone it refuses, or whose answer shows they no
longer qualify, is **suspended**:

- Their sessions end, and their tabs, terminals, and other connections close.
- The tokens in their panes' shells stop working, so `oodi` and agents there
  can't use oodi's API.
- Their [personal access tokens](access.md#personal-access-tokens) stop working
  until they have access again.
- An admin's passkeys are refused too.
- Nothing new starts for them. Their tasks and epics stop with an error.

So access ends here within about an hour of when the provider starts refusing
them. That can be later than when you remove their access there: the provider
decides when a change reaches the apps people have signed in to, and oodi goes
by its answer. When timing matters, also [disable them
here](#removing-access).

What already runs in their panes keeps running, as the server's account. To
stop it, close the panes, or [remove the member](access.md#removing-a-member).

They get access back by signing in through the provider again, with their
tasks, panes, and home as they were. Tasks that stopped need **Retry**. A
revoked sign-in, a password reset, or a new sign-in rule at the provider can
suspend someone who should have access: they only have to sign in again.

The check also follows roles. With Entra, someone who lost the admin role
becomes a member, and someone without a required `member-role` is suspended.
With Google, a changed address can have the same effect on an admin, if Google
includes it in its answer.

Nobody is suspended because the provider is down, or because it refuses oodi
itself, such as when the client secret has expired. oodi tries again every few
minutes. **Settings → Members** shows admins the error and the last successful
check. Access isn't checked until this is fixed, so look at it soon, and disable
anyone who has to be out meanwhile.

If you change `client-id`, the permissions oodi holds were given to the old one.
Nobody is suspended, but oodi can't check anyone until they sign in through the
provider again, so ask everyone to.

If the provider gave oodi no refresh token for someone, there is nothing to
check with. They are suspended once their last session through the provider
ends: when they sign out, or at most `session-hours` after they signed in. An
admin's passkey session doesn't prolong this, and their personal access tokens
stop working then too.

If you turn `[sso]` off or change the provider, suspended members become
disabled, and an admin can enable them.

## Removing access

To keep someone out at once, disable them in **Settings → Members**, as well as
removing their access at the provider. Disabling ends their sessions within
seconds and refuses both their company account and their passkeys.

- Removing access only at the provider takes [up to about an hour from when the
  provider starts refusing them](#losing-access), which may not be at once.
- Disabling a member who isn't linked yet doesn't cover their company account:
  the provider could still let them in as a new member.
- Removing the member here isn't enough either: for as long as the provider
  lets them in, they can come back as a new member.

## When it doesn't work

The sign-in page says what kind of problem it was, and oodi's log says more.

| Message | What to check |
| --- | --- |
| The identity provider didn't sign you in | They canceled, or aren't assigned to the app |
| Your account has no access to this server | They lack the member role, or belong to another tenant or domain |
| oodi couldn't finish signing you in | The client ID or secret is wrong, or the secret has expired |
| That company account already belongs to another member | They signed in with it before linking. See [Members who joined before](#members-who-joined-before) |
| That company account isn't an admin's | Give the account the admin role, or add its address to `admins`, then link it |
| Your access is suspended | The provider [refused them, or oodi can't check with it](#losing-access). They sign in through it instead of with a passkey |
| The identity provider can't be reached | The server's network, and the tenant ID in `issuer` |

If the provider itself reports a redirect URI that doesn't match, register
exactly `[team] url` followed by `/sso/callback`. If Microsoft says that the
app needs admin approval, grant admin consent as in step 7 of
[its setup](#microsoft-entra-id).

oodi asks the provider for your members' basic profile, photo, and email
address, and for permission to [check on their access](#losing-access) later. It keeps that
permission, a refresh token, in `oodi.db` beside `state.json`, readable only by the
server's account. Members' shells run as that account, so they can read it too.
