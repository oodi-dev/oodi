# Access boundary

Every backend route, WebSocket upgrade, and MCP call passes through `auth.rs`.
A profile's owner-only `state.token` contains its access credential, or
`OODI_AUTH_TOKEN` supplies one. Browsers use the token as their password; Vite's
frontend has an access-token form. Automation sends `Authorization: Bearer …`.
The token must be at least 4 URL-safe ASCII characters. Host and browser Origin
are checked against the local authority and explicit `--public-url` values;
forwarded headers do not grant trust.
PTY shells receive `OODI_AUTH_TOKEN` so generated notification hooks work
(in team mode, a member's pane gets a pane token instead).
`--public-url` adds explicit origins/authorities for Vite or a reverse proxy.
`--tailscale` (`tailscale.rs`) runs `tailscale serve` for the listening port and
allows that tailnet HTTPS origin once Tailscale reports it (`Auth::allow`). The
Serve config is machine-wide: oodi refuses a port whose route serves anything
else, and removes only a route it created, recorded in `state.tailscale` before
the command runs; setup and shutdown share a lock, so shutdown waits for a
command in flight. Once serving, it rechecks the route every 30 s and sets it
up again if it's gone.
Tailscale's identity headers are not trusted, since local processes can reach
the loopback listener too.
Its status (`TailscaleStatus`: starting, serving, error) is pushed to control
sockets as `ServerMessage::Tailscale` and is in `/api/info`; the side nav's
`TailscaleButton` shows it, with a QR code of a pairing link while its
popover is open and a button copying a link with a fresh code (issued in the
click, a `ClipboardItem` promise, as Safari requires): `POST /api/pair` issues
a random code (single use, valid 2 min, at most 16 pending). `GET
/pair?code=` is a page that leaves the code unspent, so link previews and
scanners can't use it up; its Sign in button posts it to `POST /pair` (Origin
required), which `protect` exchanges for the auth cookie and a redirect to
`/`, same-site since the post is. These are
the only unauthenticated routes. An unavailable pairing link returns a
script-free 401 page with the same no-store and framing policies as a live link.
The pairing and passkey pages inline `src/connect/entry.css` so they need
no app assets before sign-in. The
token itself never enters the URL. The desktop picker can start a kept-running desktop
server with `--tailscale`, on a saved port (`tailnet-port`, chosen below the
ephemeral port ranges); its card polls the status while shown.
Never print credentials, put them in URLs, or bypass this middleware for new APIs.

## WebSocket compression

The browser's hostname hint only selects [output encoding](architecture.md#remote-socket-compression).
It confers no authority. Only the tunnel marks a request relayed. Authentication,
Host, Origin and surface restrictions apply before compression. Cookies,
authentication headers and pairing exchanges stay outside the compressed data.

The former oodi connect pane stream kept a dictionary across writes.
An observer who could influence later output and measure encrypted lengths
could probe for matches with earlier sensitive terminal output. To remove
that cross-message leak, even live pane output starts each message with an
empty dictionary. Repeated redraws can therefore cost more bandwidth over
oodi connect, especially when most repetition is across frames. In the
[spinner benchmark](testing.md#remote-sockets), 300 redraws took about
28 KB with independent messages and 10 KB with the former stream, down
from 115 KB plain.

A single replay, chat or task can still mix untrusted text with sensitive content.
An observer able to vary that text repeatedly and measure lengths could infer
matches within that message. Keep credentials out of these messages and avoid
reflecting attacker-controlled strings alongside secrets. The shared cache
matches entire equal payloads after client-specific filtering. It keeps a
bounded amount of plaintext and encoded output in server memory.

## Backups

A backup (`src/backup/`, `POST /api/server/backup` and `…/{id}/saved`) holds the
token, `state.session-key`, the members, and their sessions, so both routes
refuse non-admins (`auth::refuse_non_admin`; an admin's pane token may; checked
again as the keys are read, `Team::unchanged_for_admin`) and
guests, and refuse every request marked `Tunneled`, also the owner's. The
archive is streamed to the client, not written to a path it names, and isn't
encrypted. Copies made on the way are in an owner-only directory, removed when
the archive ends; `remove_abandoned` clears one a crash left after a day.

A restore (`backup/restore.rs`) is only a command, on a stopped profile. It takes
the archive's names, links, and sizes as untrusted until checked, but not what
the files say: epics' folders come with their Git config and hooks. As an old
store would bring back access ended since, it ends member sessions,
personal tokens, and invites, and replaces `state.session-key`, which also signs pane tokens and relayed
sign-ins. Members, passkeys, and `state.token` are the backup's. The old state is
left in an owner-only directory, with its keys.

## oodi connect

oodi connect reaches servers through a relay that routes by TLS SNI and never
decrypts. A registration beside the state file (`state.connect`, owner-only)
comes from sign-up: `oodi connect [INVITE]` or Settings → Connect post an
invite code to `POST /api/connect/register`, which redeems it with the relay's
sign-up API (`connect/signup.rs`, `https://connect.btmux.net/v1/machines`; the
hidden `OODI_CONNECT_SERVICE`, `OODI_CONNECT_SERVICE_CA`, and
`OODI_CONNECT_ACME` = `none`/`staging`/URL override it for tests; a lost
answer is retried under the same random request ID, for which the relay gives
the same machine), saves the registration, once `Registration::check` finds it
can start, with a self-signed placeholder and Let's Encrypt as its CA (the
owner agrees to its terms there), and calls `connect::start`, which startup
calls too: relayed sign-in, the status, and the tunnel come up without a
restart. The hidden `oodi connect-dev` writes a registration by hand for
development. `connect/tunnel.rs` keeps one
outbound QUIC connection to the relay (ALPN `btmux-tunnel/1`, verified against
the relay's tunnel CA, `relay_ca`, so renewing its certificate breaks nothing),
registers its hostname (one JSON line, answered `ok`; the relay is
`relay/` in oodi-connect), and serves each stream the relay opens: TLS with the machine's
certificate, then HTTP/1.1 with upgrades into the same app, behind `auth.rs`.
A handshake gets 10 s, and a stream dropped before its handshake finished is
reset, not finished, since a stream's slot (1,024 per tunnel) frees only once
the relay closes its side too, which a relay does on a reset but not on a
FIN. It tries the relay's addresses staggered (RFC 8305) and reconnects with
backoff, including after an upgrade's exec; the relay closes a hostname's old
tunnel when it registers again, with code `0x10`, on which the client waits
the longest backoff (30 s), as two copies of a registration would otherwise
take turns. Shutdown closes the tunnel (code 0, waiting up to 1 s for the
relay to see it), so the relay drops the route at once rather than after its
idle timeout. With `acme` in the registration (`connect-dev --acme
staging|production|URL --accept-acme-terms`), `connect/acme.rs` gets the
machine's certificate from that CA by TLS-ALPN-01 through the relay: the CA
connects to the hostname with ALPN `acme-tls/1`, the relay routes it here by
name, and the tunnel's cert resolver (`Certificates`) answers with the
challenge certificate; such connections never reach the app. Orders wait for
the tunnel; certificates are reissued when self-signed, from another CA, or at
a time drawn once in the CA's renewal window (ACME Renewal Info, refreshed as
its `Retry-After` says; such orders name the certificate they replace, which
exempts them from rate limits), else at two thirds of their lifetime, and
saved into the registration with the account they were issued to
(`issued_to`); the account is in `state.acme`, as is an order being finalized,
so an interrupted attempt collects its certificate instead of ordering again.
Requests have no deadline of their own, so each attempt gets 10 minutes; a
rate limit waits for the CA's `Retry-After`. A registration that changes name
or CA stops renewal until a restart.
Until btmux.net is on the Public Suffix List, Let's Encrypt issues at most 50
new certificates a week for all of it. `connect/mod.rs` marks
relayed requests with `Tunneled`, from the tunnel or the hidden
`--connect-listen` listener that accepted them, never from a header.
`protect_relayed` never accepts the access token in any form (Bearer, Basic,
its cookie, `/pair`, the guest token): with no registration loaded it refuses
relayed requests outright, and otherwise requires the registration's exact
Host and Origin, refuses `Sec-Fetch-Site: same-site` (other machines share the
parent domain), and requires Origin on changes and upgrades. Signing in takes
a passkey enrolled on the machine (`connect/passkeys.rs`, webauthn-rs, user
verification required): the hidden `oodi connect-enroll` asks the server
(`POST /api/connect/enrollments`) for a one-time link (5 min, code in the URL
fragment), and the server's own pages (`/connect/login`, `/connect/enroll`,
`connect/signin.js`, strict CSP) run the ceremonies. Reopening an enrollment,
invite or setup link in the same tab can change only the fragment. The page
reloads in that case to discard the previous ceremony and clear the new
fragment as on first load. Passkeys live in
`state.passkeys`, bound to the registration's hostname. A sign-in sets
`__Host-oodi_session`, HMAC-signed under `state.session-key`
(`connect/session.rs`, 7 days), valid only while its passkey is enrolled;
sign-in state is sealed (AES-GCM, under a key that also takes a per-process
salt, so a restart can't revive a finished sign-in) into the response rather
than stored, so unauthenticated starts can't crowd out the owner's, and starts
are rate-limited per client (`sign_in_limit.rs`: the peer address, IPv6 by
/64, or the last `X-Forwarded-For` entry from a `[team] trusted-proxies`
peer; relayed and loopback clients share one bucket; a global ceiling over
all). A machine holds at most 10 passkeys, which keeps that state
within the 64 KiB request limit. Relayed connections are served by
`connect::serve`, whose I/O can be cut: a signed-in request registers its
connection with `Passkeys::track`, and removing its passkey, signing out
everywhere, or expiry (checked each minute) cuts it, ending the WebSockets
(terminals) it carries. Without a session, page loads get the sign-in page
(401) at their own URL, which points to enrolling while no passkey is, and other requests a 401 marked `X-Oodi-Login:
passkey`, on which the app reloads; `/connect/login` itself goes home once
signed in, and `?reauth` signs in again despite a session. Over the relay,
enrolling, removing passkeys (`oodi connect-passkeys`), and signing out
everywhere take a sign-in under 5 minutes old, and `POST /api/pair` is
refused. Relayed
tabs get no browser or VS Code surface, and team mode turns off those and
Neovim for everyone (`surfaces.rs`, `Off`): their routes return 403
(`refuse_off` for team mode, without the relay too), team mode resolves the
config without them (never probing or spawning them, nor the Health tab's
checks), `oodi open-editor` naming one gets 403 and runs `$EDITOR`, and
`client_event` rewrites each control socket's config (`relayed`, no
`browser`, `editors` without those off, `editor` falling back to `native`),
which the store's surface setters check, toasting why.
`connect/status.rs` keeps what Settings' Connect section shows (`ConnectStatus`:
the tunnel's state, the certificate, ACME renewal, the passkeys), updated by
the tunnel, the ACME maintainer, and `Passkeys`, and pushed as
`ServerMessage::Connect` on connect and on change. The tab manages passkeys
through the `/api/connect/*` routes the CLI uses; over the relay, a 403 asking
for a fresh sign-in shows a link to `/connect/login?reauth`.

## Team mode

Team mode (`src/team/`) starts when `[team] url` is set.
`config::load_at_startup` reads it even if another part of the config
is invalid. Once `oodi.db` has a team row or `state.users` exists, an
unreadable or ambiguous config stops startup so a typo can't turn off
team mode.

Members sign in with discoverable passkeys at the team URL. Its host is
the RP ID. `/connect/login` serves the page and `signin.js` reads the
endpoints from `data-*` on `<main>`.
Connect and team pages serve the passkey sign-in button disabled,
including the alternative to SSO. `signin.js`
enables it after attaching the click handler and before checking the
session. Once manual sign-in starts, late session results are ignored.

Ceremonies under `/team/` have a
per-client start rate limit. The join page clears the fragment and keeps
the form hidden while posting the code with an empty profile to the existing
`/team/join/start`. This counts as one start. Keep the checks in order.
A missing or spent invite returns 401 before the profile check. A pending
invite reaches the empty-name rejection (400), without starting a ceremony.
Submission checks the invite again and only successful completion spends it.
No separate invite lookup route is public. `seal_for` binds each ceremony to its
purpose. The `__Host-oodi_member` cookie is signed with `state.session-key`
under the label `team:<host>`. It names a random session ID that the
[member store](sessions.md#sqlite) maps to an enabled member whose passkey
is still enrolled. The server stages passkey updates and session eviction
together. A failed sign-in save leaves all existing sessions unchanged.
Signing out (`/team/logout`) removes that session first.
Team mode turns off oodi connect's owner passkeys (409), since signing out everywhere
rotates `state.session-key`, which must never rotate in team mode. `protect_team` resolves each request to
an `auth::Principal` in its extensions: `Member` by that cookie, `Admin` by
the token only as Bearer (never relayed), `Pane` and `Token` by members' tokens
(below), `Guest` as before; Basic and the
token cookie fail, `/pair` and `/api/pair` are refused, and others get 401
with `X-Oodi-Login: passkey` (page loads, the sign-in page). Outside team
mode every signed-in request is `Admin`. `auth::refuse_non_admin` guards
admin-only routes (upgrade, shutdown). While no enabled admin has a passkey,
the sign-in page is the bootstrap form: the token (never relayed) or a setup
code from `oodi team-setup` (`POST /api/team/setup`, Bearer only; single
use, 15 min, in the link's fragment), a name, and a passkey make the first
admin. Relayed requests reach team sign-in only when the connect
registration's URL is the team URL. Admins invite members (`team/api.rs`: `POST
/api/team/invites`, `oodi invite`): a hashed, single-use code good for 72
hours in a `/team/join#<code>` link, whose page (`/team/join/*`) takes a
name and email and enrolls a passkey (at most 100 pending; an admin's end
when they stop being one, `drop_orphaned_invites`); Settings → Members (`TeamSettings.tsx`)
changes roles, disables, and removes (`Team::remove_member`, `team/removal.rs`,
spawned so a dropped request still finishes, all under the manager's write
lock: the plan is checked again, tasks, epics, and workspaces' creators pass
to the remover or with the access token the first enabled admin
(`Store::successor`). `Tasks::reassign` commits the transfer, member deletion,
credential deletion and handle retirement in one transaction. A failed commit
leaves the member and ownership unchanged. On success their panes close, acting as the
successor, and `homes::archive` moves their home to
`<homes>/.archived/<handle>-<date>`, refusing a linked or open `.archived`
and remembering it so no queued `ensure` makes it again. Work published
later for a removed owner is refused (`team::check_owner`, under the
manager's lock: task insertion, promotion, epic and workspace creation), and
the runner re-reads a task's owner before advancing it, drops an old
owner's errors, and launches a step only while its actor owns the task.
`GET /api/team/members/{id}/removal` previews the counts), and Settings → Account a member's own
name, email, passkeys, and sessions. A failed revocation returns an error
and leaves access unchanged. `Team::prepare_change` refuses edits and
removals that would leave no enabled admin with a passkey (or with SSO,
no enabled admin at all). After commit, `cut_ended` cuts tracked
connections whose member or session no longer signs in. The requesting
connection carries the reply with `Connection: close`.
`protect_team` tracks the connection each member
request came on (`Team::sign_in_request`, checking and tracking under one
store lock, so no revocation slips between): direct connections are cuttable like relayed ones
(`connection.rs`: `Listener` wraps accepted sockets in `Cuttable`, whose I/O
fails once cut, and which drops the socket at once, so a socket nothing
reads closes too), and `Service` puts the `Connection` and `ConnectInfo` in each
request. `oodi team-seed` (hidden) enrolls
members whose keys tests hold; `// browser-test-stack: team` seeds Ada
(admin) and Bob, `team bootstrap` both as members, and `signInAs` in
`browser-test-utils.ts` signs one in with a virtual authenticator. The app
sends passkey 401s to `/connect/login?then=<path>` (`lib/signIn.ts`), which
Vite proxies with `/team/`; `signin.js` follows `then` only to its own
origin, judged from the parsed URL.
With `[sso]` (`team/sso.rs`; `config::SsoConfig`, checked as a whole and read
once at startup with `[team] url`, so one that is incomplete, or whose secret
file can't be read, stops startup), members also sign in at an OpenID Connect
provider: one Entra tenant or one Google Workspace domain. `GET /sso/start`
(public, rate-limited like the ceremonies) seals the state, nonce, PKCE
verifier, and where to return (`return_to`, the same rule as `signin.js`'s)
into `__Host-oodi_sso`, 10 minutes, `SameSite=Lax`, since `GET /sso/callback`
is a cross-site navigation. The callback spends that state before it asks the
provider anything, so a replay never does, trades the code (the
`openidconnect` crate over our `reqwest`: no redirects, 10 s, 1 MiB), and
checks the ID token's signature (RS256, PS256, or ES256, never HMAC), issuer,
audience, nonce, expiry, and `nbf` (ours: the crate skips it; a minute's
leeway), then the provider's rules (`identify`): Entra's `tid` and, if set,
`member-role`; Google's `hd`. The answer is a page of our own whose `Refresh`
goes on into the app, as a redirect from the provider's site would arrive
without the `Strict` session cookie; it replaces the callback, which holds the
code, in the history. Failures redirect to `/connect/login?sso=<code>`, which
shows `Failure`'s fixed text; the log has the provider's error code, never its
text, tokens, or codes. They clear the state cookie, unless the answer was to
another start (an older tab's), so that the latest one can still finish.
Discovery and keys are fetched on demand and kept an hour, or until a token
names an unknown key.
An account is `SignInMethod::Sso`, found by issuer and subject (Entra's `oid`,
Google's `sub`), never by email: a member with the same address is someone
else. The first sign-in makes the member; each one sets the role from the
claims (`sso_admit`, which bypasses `Team::change`'s last-admin check, as the
provider's demotion always applies) and replaces the refresh token in
`sign_in_methods`. It also cuts the connections a demotion ends.
The database enforces uniqueness of the issuer and subject
pair. Protect the database, its sidecars, migration copies and backups as
credentials. Never log record contents or parser errors that quote them.

Write connections use `secure_delete=ON` so SQLite overwrites deleted
credentials on database pages, including when restore ends access. Old
WAL frames can still contain them until overwritten or truncated. Previous
backups and migration copies can also contain credentials that have since
been removed. Keep them private and apply the server's retention policy.

With SSO, only admins sign in with passkeys. `Store::settle_sso` holds that at
startup, in `Team::change`, and on each sign-in: passkey sessions of anyone
else end, and their passkeys go once they are linked (hold an identity at the
configured issuer). Until then a passkey sign-in gives them no session but a
sealed `Link` (`Purpose::Link`, 10 minutes), which `POST /team/link` takes to
the provider; admins link from their session, `POST /api/team/account/link`
(browser sessions only, never a pane token). Both seal the `Link` into the
state cookie, and the callback checks it again (`Link::check`): the member is
enabled, the passkey or session that proved them is still theirs, and the
identity is nobody else's. Linking adds the identity to the member and takes
the role from the claims, and ends the session it was started from (the new one
takes its place in that browser), but is refused if that leaves no admin with a
passkey (`keeps_admin`, as for `Team::change`). A failed link returns to the
sign-in page with `&link`, which then doesn't go on by itself for a browser
still signed in. Roles of linked members can't be changed here (409). Invites
are refused (409), and pending ones dropped at startup. `POST
/team/bootstrap/start` takes a setup link's code only, not the token. Google
gives a refresh token only with the first consent, so a callback without one,
for an account we hold none for, goes to the provider once more with
`prompt=consent`, and only the same subject may answer. A `MemberSession` names
its method (`SessionMethod`) and lasts `session-hours`; sessions from a
provider no longer configured end at startup (`use_sso`). The sign-in page
leads with the provider's button, and shows the first admin's setup form only
for a setup link.
`team/sso_checks.rs` (started by `spawn_maintenance`) uses each linked
member's refresh token every 50 to 60 minutes, also without a session and while
disabled. A refusal of the person (`check_failure`: `invalid_grant`,
`interaction_required`, `login_required`, `consent_required`, `access_denied`,
or an ID token that breaks the provider's rules) sets `Member::suspended`,
clears their sessions, cuts their connections, and drops the spent token, so
Google asks for consent again. `Member::active` (neither disabled nor suspended)
is what sessions, pane tokens, `is_admin`, `work_home`, passkey sign-in, and
"has an admin" ask; only `sso_admit` lifts a suspension. Any other error suspends
nobody, known or not: 5xx and 429 whatever their body says (`HttpError::Busy`),
`invalid_client`, unreadable answers, invalid ID tokens. It is kept in memory
(`check_failures`) as `MemberView::check_error` and retried after 5 to 10
minutes; `SsoIdentity::checked` is the last success. A rotated token is kept even
then. A refreshed ID token, if any, sets the role as a sign-in does, past the
last-admin check; it has no nonce to match, and must be the same subject's.
Google doesn't promise `hd` or `email` in it, so missing ones change nothing.
Answers to an older token, or from before a newer sign-in, don't undo it
(`settle_check`). Another subject's
replacement token is never kept. `SsoIdentity::client_id` is the client a token
was issued to: after `client-id` changes, old tokens aren't sent, since the
provider would refuse them as it does people, but reported, until a sign-in (for
Google, with consent) replaces them. Without a refresh token, a member is
suspended when their last SSO session ends; passkey sessions don't count
(`Store::suspend_ended`). Signing out applies that at once, and after expiry
`Team::store`, the only way to lock the store outside tests, does before anyone
reads it; `cut_expired` then closes connections, apart from provider requests. What a check finds applies even
if the store can't be saved. At startup, suspended members not linked at the
configured issuer become disabled (`disable_stranded`), as nothing could lift it.
After the callback answers, a task fetches the member's photo
(`Team::fetch_photo`, `team/photos.rs`), so it can't delay or fail a sign-in:
Google's `picture` claim, only from `https://*.googleusercontent.com`, or
Microsoft Graph's `/me/photo/$value` with the access token (scope
`User.Read`), which is kept nowhere else. No redirects, 1 MiB, and PNG, JPEG,
or WebP by content, never SVG. None, or one that breaks these rules, removes
the old photo; an answer that says nothing (errors, redirects) keeps it. Photos
are owner-only files in `state.avatars`, named `<member>-<version>`;
`Member::photo` holds the version, a digest, and `Team::save` deletes photos no
member names, by that exact name pattern, since a profile named
`state.avatars` shares the directory; a symlink in its place is refused. Each
sign-in takes a turn under the store lock (`next_photo_turn`), and only the
latest one's photo is saved. `GET /api/team/members/{id}/avatar` serves them
to any member and the access token, with a bounded read that checks the
digest, and revalidates by `ETag`, so a signed-out browser shows none. In
tests with an `http://localhost` issuer, photos come from the issuer's origin.
Vite forwards `/sso/` with `dev-sso-proxy.ts`, not `server.proxy`, which logs
URLs, and so codes, when the backend is down.
`// browser-test-stack: team sso` runs a fake Entra tenant
(`frontend/test-sso-provider.ts`), changed with `provider()`.
Panes have owners (`Pane::owner`, in `PaneSnapshot`, saved and handed
off; tabs name them from `ServerMessage::Members`, every member's id,
name, and photo version, sent on connect and when `Team::save` changes one of
these, an email, or a role
(which tell a tab to refetch `/api/team/me`, `useSyncTeamMe`), in the title bar
or corner and Go to's window paths): the member a request or command acts as (`Principal::member`) is
scoped onto its future with `team::acting` (a task-local: `protect_team`
for HTTP, the control and files sockets for their commands, MCP's
`call_tool`, since rmcp runs tools on the session's task), and `Pane::new`
takes `team::actor()` (`launch_pty` too, before a command spawns); spawned
tasks act as nobody (startup) unless they carry it over (epic actions;
standalone workspaces through `Workspace::created_by`, also after a
restart). Tasks and epics have owners (`Task::owner`, `Epic::owner`, from
`team::actor()`; a draft from a task's or planner's pane takes the pane's
owner, `control::create`; amending, starting, or promoting keeps it), and the
runner (`advance`), task actions (`act_within`), planners
(`planner::start`/`adopt`/`tend`), compactions, and an epic's or task's
workspace (`workspaces::control::created_by`) act as them, after
`RunAs::member` checks the owner: one gone, disabled, or suspended fails visibly, never
falling back to the server (but `Cancel` and `CleanUp` then run as whoever
asks, `tasks::acts_as`). Only the owner's idle agent or shell is reused
(`promote::idle_agent`, `planner::found_agent`, `target_pane`). Commands for
the actor take `RunAs::apply_actor`: `workspaces::git` (so `tasks/git.rs`)
and the forge CLIs (`forge::run`), so a task's commits, pushes, and pull
requests are its owner's. In team mode an owned pane's shell, and its popups, get the pane token
`p1.<pane>.<HMAC>` (`Keys::pane_token`, under `state.session-key`, derived,
never stored) as `OODI_AUTH_TOKEN`; `protect_team` takes it only as Bearer,
never relayed, as `Principal::Pane { pane, owner }` while the pane exists and
its owner is active (`Team::pane_principal` reads the `SessionManager`).
It acts as the owner, role included. Unowned panes keep the access token,
guests' shells the guest token, and `load_token` ignores a pane token in the
server's environment (`auth::env_token`). `team::while_valid` ends what a
pane token keeps open (its handler and streamed body in `protect_team`, and
each WebSocket handler) once the pane closes or its owner is disabled or suspended.
`oodi upgrade` in a pane uses the pane's URL and token, as other commands do.
Personal access tokens (`team/tokens.rs`; `oodi_pat_` and 256 random bits, at
most 20 a member and a year long) let members' own machines in. `Member::tokens`
keeps a SHA-256 hash, label, expiry, and last use, which is saved at most once a
minute. `protect_team` takes one only as Bearer, never relayed, as
`Principal::Token { token, owner, grant }` while it works (`Member::token_until`):
unexpired, its member active and, with SSO, an admin or linked at the configured
issuer, as nothing else asks the provider about them.
It acts as the member, role included, but `Team::admin` (members, invites),
`passkey_member`, and `browser_member` refuse it; a new route that gives or
takes away access must too. `browser_member` guards the token routes and takes
only `Principal::Member`, as a pane's token could otherwise make one that
outlives its pane. `is_admin` checks that the token still works, not only its
member. `while_valid` ends what one keeps open as it does for panes, but without
the grace second, and before polling it again. Each time a token is let in anew
it gets a grant; every store that may take access away goes through
`end_grants` (from `cut_ended` and `apply`), which drops the grants of tokens
that don't work in it for good. So giving access back revives nothing that was
open. `grant_ended` also wakes at the earlier of the token's expiry and, without
a refresh token, the last SSO session's. MCP sessions run tools outside their
requests, so `call_tool` guards those itself (personal tokens only: a pane's tool
may close its own pane and go on). A streamed body that is cut fails instead of
ending (`cut_when`), so a cut backup isn't taken for a whole one. `while_valid`
drops its work, so WebSocket handlers put only their loop in it and clean up
after it, and what they spawn must end with it (`ws/files.rs`). Disabling or suspending refuses tokens without
deleting them. `auth::env_token` ignores one in a server's environment.
With a personal token, the CLI takes the server for another machine's
(`send_notification::elsewhere`): it drops `OODI_PANE_ID`, and sends neither its
directory nor its environment, which may hold secrets.
Members have a `handle` (`users.rs`: from the email or name, unique, assigned
by `Store::add` and on load, never changed, and kept in `retired_handles` once
removed, so never reused) naming their home, `<[team] homes>/<handle>`
(`team/homes.rs`, Unix only), made on sign-in before the reply (`make_home`),
or when first needed: built beside it (0700, the skeleton copied with links
kept as links, `.gitconfig` from the member) and renamed into place, then
`oodi skill setup` runs in it in the background, refused if a step's path
resolves outside the home (`stays_inside`). `PtyHandle::set_owner` keeps an
owned pane's home; at spawn (guests aside) `homes::prepare` makes or checks it,
failing the spawn if it can't, and its environment (`HOME`, `XDG_*`, `PATH`,
the account's `CARGO_HOME`/`RUSTUP_HOME`, minus variables naming the account's
own config) goes over any caller's (`oodi popup`, command panes). Settings →
Account runs `oodi skill status`/`setup` in the home
(`/api/team/account/agents`).

Copilot CLI stores account metadata in each home's `.copilot/config.json`
(JSONC), but its default [OAuth token store](https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/authenticate-copilot-cli)
is the Unix account's keychain under `copilot-cli`. Members with access to
that keychain can access the same entries. Clearing `COPILOT_HOME` and token
overrides does not isolate the keychain. oodi leaves `storeTokenPlaintext`
alone because it puts the token in a file readable by the same Unix account.

For Antigravity, `env_for` clears the plugin CLI shim paths
(`ANTIGRAVITY_GEMINI_DIR`, `ANTIGRAVITY_CONFIG_REL_DIR`, and
`JETSKI_APP_DATA_DIR`) and both data paths used by the Swarm Board sidecar
(`ANTIGRAVITY_SIDECAR_APP_DATA_DIR`, then `ANTIGRAVITY_EXECUTABLE_DATA_DIR`).
It sets `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=true` so agy 1.5.30 keeps OAuth
tokens in each member's `~/.gemini/antigravity-cli` and avoids a fixed
keyring item (service `gemini`, account `antigravity`) on shared services
such as Linux Secret Service. With `AGY_ADC_AUTH=true`, agy uses Google
Cloud Application Default Credentials instead. `env_for` removes the inherited
`GOOGLE_APPLICATION_CREDENTIALS` path so the CLI checks the member's
`~/.config/gcloud/application_default_credentials.json` for local credentials.
Members still share the Unix account and its filesystem permissions.

Work outside panes runs as a `team::RunAs`: `RunAs::actor()` (the
request's member, home made or an error, else the server; a member gone,
disabled, or without a valid handle is an error, `Team::work_home`), whose `apply`
puts the member environment on a `Command` with `PATH` continuing from what
the server would use. Plan limits, model lists (caches and shell `PATH`s
keyed by `RunAs::key`, so per member, `None` for the server), Health (agents
and Git), `file_git_ops::run_git` from the files socket, and `worktree.rs`
(its `git` reads `RunAs::thread()`, set by `as_actor`'s blocking work) run
this way. Forge status, the native editor's language servers and blame, and
chat hosts' version checks use `RunAs::server()`; Health notes forge CLIs
run as the server's login. `env_for` gives members a `GIT_SSH_COMMAND`
naming their `~/.ssh` files (OpenSSH reads the account's from the password
database, not `HOME`) and removes service credential variables (`GH_TOKEN`
and the like) and the server's Git identity overrides (`GIT_AUTHOR_NAME`
and the like), which the server path keeps for forge status. Shell `PATH`s
are locked per member. Team test stacks give the server an empty `HOME`
(`account`), as members' `PATH`s put the account's `~/.local/bin` before the
fake CLIs, and dummy `GH_TOKEN` and Git identity variables, which members'
work must not see.

## Team audit log

`auth::protect_team`, the control socket and MCP scope the authenticated
`Principal` with `audit::request`. Use `audit::spawn` for detached mutations.
Keep this separate from `team::acting`, which can switch to the owner of work
that another member requested. With no request, the actor is the server
working for the effective owner. Read display identity from the committed
member snapshot under the database lock, never by taking the team lock there.

`database/audit.rs` compares committed and staged records in the live
transaction. Only copy display identity, public identifiers, action names
and fixed details. Never serialize records, prompts, labels, credentials,
invite hashes, provider responses or errors. Successful sign-ins follow new
sessions. Failures require a known member, with one per member per minute
and a global cap of 10,000. A failed attempt identifies the claimed account.
Account linking from a signed-in session and provider outages don't count.
Provider decisions, including those retained after a failed save, and
invite expiry belong to the server even during a member request. Use
`actor` for handles or UUIDs and `kind` for the authentication method.
Hourly maintenance prunes by `[team] audit-days` (365 by default).

`GET /api/server/audit` checks the current admin role under the member lock.
The CLI uses this endpoint. The log is append-only through oodi apart from
retention. It isn't tamper-proof because the Unix account can edit SQLite.
