# Notice board and circulars

Module key `notice_board`. Off for new institutions. Delivery uses the notification foundation
(see [notifications.md](notifications.md)): an in-app bell row plus an instant Web Push for every
recipient. No email is sent for notices.

## Who can post what

| Role | Key | May target |
|---|---|---|
| ADMIN | `notices.post.institution` | Any audience. Only role that can use EMERGENCY priority. |
| HOD | `notices.post.department` | Their own department, and programs and sections inside it. |
| FACULTY | `notices.post.section` | Only class sections they are actively assigned to teach. |

HOD and FACULTY cannot target the whole institution, hostels or transport routes. Residents and
riders cannot be proven to sit inside one department or section, so those clauses are ADMIN-only.
Scope is checked on the server from the poster's own records at create, update, publish and again
when a scheduled notice goes out. The web form only offers what `GET /api/notices/audience/options`
returns for the poster.

Every non-applicant tenant role holds `notices.view_own` (board, detail, read, acknowledge,
attachments). `notices.stats.view` (ADMIN, HOD, FACULTY) shows delivery stats for notices you
posted. `notices.manage` (ADMIN) sees all notices and stats and can withdraw or pin any notice.

## Audience and snapshot

An audience is a list of clauses joined by union, de-duplicated by user: institution (optionally
limited to roles), department, program (optionally one semester), class section (optionally with
its faculty, ADMIN only), hostel residents (optionally one building) and transport riders
(optionally one route). Only ACTIVE accounts of the same institution receive it.

Recipients are resolved once, when the notice is published, and stored. People who join later do
not see old notices. The compose page shows a live recipient count (debounced 500 ms). An audience
of more than 20,000 people is refused; narrow it.

## Publishing and scheduling

Publish now returns right away and the fan-out runs in the background. To schedule, set a publish
time more than 60 seconds ahead. Scheduled notices are published by an in-process timer in the API
that claims due rows in the database, so a restart loses nothing and a notice that came due while
the API was down goes out shortly after start. If the poster has lost scope, the audience is empty
or the expiry has passed by then, the notice returns to DRAFT with a reason and the poster gets
an in-app message (no push).

A publish holds a 2-minute lease. A notice stuck in PUBLISHING past the lease is resumed without
duplicating notifications. After 5 stalled attempts it is marked "Publishing stalled" and the
poster is told; withdraw it and post again.

## Expiry, edits, withdrawal

- Expiry hides a notice from boards (turn on "Include expired" to see it). It is never deleted and
  stays readable by direct link. Expiry must be at least 5 minutes after the notice goes out.
- Drafts and scheduled notices are freely editable.
- After publishing, only typo-sized changes to the title and message are allowed (an edit distance of
  at most 20 characters or 10 % of the text, whichever is larger), plus pin and expiry. The notice shows
  "edited" and nobody is notified again. Once anyone has acknowledged, the text is frozen.
  Priority, audience, acknowledgement and attachments cannot change; withdraw and repost.
- Withdrawing hides the notice and sends nothing. Recipients who open it see "This notice was
  withdrawn".

## Read receipts and acknowledgement

Opening a notice marks it read and clears its bell row. "I acknowledge" appears only when the poster
required it. Posters (and managers) see recipients, push sent, read and acknowledged counts, and
the lists of people who have not read or acknowledged. "Push sent" counts pushes the push service
accepted. It is recorded in memory by the API, so a restart can lose a few updates.

## Attachments

Up to 5 per notice, PDF, PNG or JPEG, 10 MiB each, stored through the object store under
`notices/<institution>/<notice>/...`. Files upload after the draft is saved. Downloads use a 120 second
signed URL, issued only to recipients, the poster and managers. If the storage bucket has its own
MIME or size restriction that rejects an upload, the API answers 502.

## Lock-screen text

The push shows the title and the first 100 characters of the message. EMERGENCY titles start with
"EMERGENCY:" and IMPORTANT titles with "Important:". Attachment names are never included.

## Activation

1. Apply the migration `20270221000000_notice_board`.
2. Run `packages/db/activate-modules.mjs` for the institution (`notice_board` is in its list), or
   switch the module on from the platform console.
3. Users who are already logged in need to sign in again, or wait for the token to refresh, before
   the Notices entry appears. The migration does not bump `permissionsVersion`.

## Web

`/notices` (board, filters, load more), `/notices/<id>` (detail, attachments, acknowledge, delivery),
`/notices/new` and `/notices/<id>/edit` (compose), `/notices/mine` (posted notices with stats). The
nav entries use the shared nav list, so they appear in the module shell and in the legacy portal
"Campus services" list when `notices.view_own` is held and the module is active.
