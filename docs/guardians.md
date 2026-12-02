# Guardians (parents)
Module key `guardians`. Off for new institutions. A college links a parent or guardian account to a
student. The guardian gets a read-only portal and instant Web Push alerts (plus a bell row) when the
student leaves campus, comes back, or is overdue.

## Who manages links
| Role | Key | May do |
|---|---|---|
| ADMIN | `guardians.links.manage` | Add a guardian to a student, revoke a link, resend the activation email, see the summary. |
| ADMIN | `guardians.settings.manage` | Change the adult-student sharing setting. |
| STUDENT | `guardians.links.view_own` | See their own guardians (masked email) and whether sharing applies to them. |
| GUARDIAN | `guardians.view_own` | See linked children. This is the only key a guardian holds. |

Guardians cannot add or remove students themselves. A guardian holds no `notices.view_own`, so they
see no notice board. Limits: 5 active guardians per student, 10 active children per guardian. One
guardian account belongs to one college.

Adding a guardian creates the account (role GUARDIAN, no password) and sends an activation email
through the normal invite path. The link is saved even if the email fails: the admin sees
"Invite not sent" and uses Resend invite. If the email already belongs to a GUARDIAN of the same
college, that account is reused, the name already on file is kept (the submitted name is ignored),
and no new invite is needed. An email that belongs to any other kind of user is refused.

## The sharing setting and the under-18 rule
Students under 18 are always shared with their linked guardians. The college setting
"Share movements of adult students" only controls students aged 18 and over. It is off by default.
A change applies on the next gate event or portal read, with no backfill. Every change is audited
(`guardians.setting.changed`). Turning it from on to off also removes guardian alerts about adult and
unknown-DOB students from guardians' bells; alerts about minors stay.

Age is computed from the student's date of birth in the college time zone.

## Students with no readable date of birth
A student whose date of birth is missing or cannot be read is treated as an adult: sharing follows
the college setting. The admin page shows how many students are in this state (linked students and
all students; the all-students count reads at most 50,000 students and is marked partial beyond that,
and is cached for 60 seconds). The add-guardian dialog warns when the chosen student has no readable
date of birth. Students see on their own profile which rule applies to them.

## What parents see and receive
Shared: the exit time, the return time, an overdue alert, and whether the student is on or off campus
now, with the expected return time and the last 20 movements from the last 30 days (minutes late
included). Alerts use the student's first name only.

Never shared: the reason, the destination, the pass number, the gate, rejected or pending requests,
last name, enrollment number, department, phone, date of birth or photo. An unlinked, revoked or
other-college student id returns the same "Child not found".

Delivery is Web Push (instant) plus an in-app bell row. Guardians do not get email alerts. Email is
used only for the activation invite.

## Overdue rule and the grace period
The existing guard verify and return routes do not apply gracePeriod; the guardian alert and portal
OVERDUE state apply it deliberately so a parent is not alerted for a child a few minutes late. Guard
and parent states can differ by up to gracePeriod minutes. The default grace period is 10 minutes,
taken from the college's allowance policy.

Portal state: if any pass of the student is OUTSIDE, that decides the state (the most recent exit if
there are several). Otherwise the student is ON_CAMPUS, and a permitted window is shown only for a
recent approved pass whose QR has not expired and whose return time is in the future.

## Revoking a link
Revoking is immediate: the guardian's next read of that child returns "Child not found" and later
events send them nothing. Their existing alerts about that student are deleted from their bell; alerts
about other children and all other notifications stay. Push already delivered to a device cannot be
recalled.

## Limitations
- Email-only parents: a guardian needs an email address. Phone-only parents are not supported.
- One guardian account per college. No self-service to add or remove students. No bulk import.
- Fees, results and attendance are not shown to guardians.
- No approved or rejected alerts, and no student, HOD or warden overdue alerts (backlog).
- Emergency broadcasts to parents are deferred. Guardians are excluded from emergency announcements,
  institution-wide notices and live emergency sockets, and receive no staff broadcast.
- Overdue alerts are at-most-once. They are lost if the API restarts or crashes between the claim and
  the send (single instance; Railway deploys restart it). A pass first seen overdue more than 12 hours
  late is never alerted. One scheduler tick runs every 60 seconds by default
  (`GUARDIAN_OVERDUE_INTERVAL_MS`, minimum 15 seconds).
- Push already delivered cannot be recalled after a revoke.
- D19c: alerts delivered while a student was a minor stay in the guardian's bell after the student
  turns 18 with the setting off.
- A student with an unreadable date of birth is treated as an adult.
