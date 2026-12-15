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
and **Sign in with a passkey** below it. Passkeys and invites keep working.

- The provider sets a person's role each time they sign in through it. A role
  changed in **Settings → Members** lasts until then.
- Their name and email come from the provider the first time. They can change
  both in **Settings → Account**, and later sign-ins don't change them back.
- People are recognized by their account at the provider, not by their
  address. Someone who already has a passkey here and signs in with their
  company account gets a second, separate account, even with the same email.

Signing in through the provider lasts up to `session-hours`. Members can also
add a passkey in **Settings → Account**. Signing in with it doesn't ask the
provider: it works whatever the provider says by then, with the role they last
had here, and lasts 7 days.

Keep one admin with a passkey, so you can still get in when the provider is
down or the client secret has expired. The first admin can also be set up with
`oodi team-setup` on the server (see [The first admin](access.md#the-first-admin)).

## Profile photos

Avatars show people's photos from Entra or Google, and their initials without
one. oodi's server fetches the photo each time someone signs in through the
provider, so a new one shows after their next sign-in. Browsers get photos
only from oodi.

oodi takes PNG, JPEG, and WebP photos of up to 1 MiB. It keeps them in
`state.avatars` beside `state.json`, readable only by the server's account, and
deletes a member's photo when they are removed. A problem with a photo never
stops a sign-in; oodi's log says what it was.

## Removing access

To keep someone out, disable them in **Settings → Members**, as well as
removing their access at the provider. Disabling ends their sessions at once
and refuses both their company account and their passkeys.

- Removing access only at the provider stops their next sign-in through it.
  Sessions they already have go on until they expire, and a passkey they added
  here still signs them in.
- Removing the member here isn't enough either: for as long as the provider
  lets them in, they can come back as a new member.

## When it doesn't work

The sign-in page says what kind of problem it was, and oodi's log says more.

| Message | What to check |
| --- | --- |
| The identity provider didn't sign you in | They canceled, or aren't assigned to the app |
| Your account has no access to this server | They lack the member role, or belong to another tenant or domain |
| oodi couldn't finish signing you in | The client ID or secret is wrong, or the secret has expired |
| The identity provider can't be reached | The server's network, and the tenant ID in `issuer` |

If the provider itself reports a redirect URI that doesn't match, register
exactly `[team] url` followed by `/sso/callback`. If Microsoft says that the
app needs admin approval, grant admin consent as in step 7 of
[its setup](#microsoft-entra-id).

oodi asks the provider for your members' basic profile, photo, and email
address, and for permission to check on their access later. It keeps that
permission, a refresh token, in `state.users` beside `state.json`, readable only by the
server's account. Members' shells run as that account, so they can read it too.
