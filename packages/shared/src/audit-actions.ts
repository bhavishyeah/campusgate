// Phase 0 audit-action catalogue — single source of truth for the generic
// `audit_events.action` string (design §4.1). Unlike the permission catalogue
// there is NO pg enum and NO seeded rows for audit actions, so this catalogue
// needs no migration mirror; validation lives in the single `recordAuditEvent`
// writer, which rejects any key not in AUDIT_ACTION_KEY_SET.
//
// Keys are "<module>.<action>" (lower snake segments). This file stays free of
// any @campusgate/db / @prisma/client dependency: the legacy `AuditAction` enum
// is mirrored here as the local LegacyAuditAction string-literal union so the
// enum→key map is exhaustively type-checked without pulling Prisma into shared.

export interface AuditActionDef {
  key: string; // "<module>.<action>"
  module: string; // "campus_movement" | "admin" | "platform" | ...
  description: string;
}

export const AUDIT_ACTIONS = [
  // campus_movement.* (14)
  { key: "campus_movement.pass.requested", module: "campus_movement", description: "Student requested a gate pass" },
  { key: "campus_movement.pass.approved", module: "campus_movement", description: "Pass approved" },
  { key: "campus_movement.pass.rejected", module: "campus_movement", description: "Pass rejected" },
  { key: "campus_movement.pass.cancelled", module: "campus_movement", description: "Pass cancelled by requester" },
  { key: "campus_movement.pass.revoked", module: "campus_movement", description: "Pass revoked by staff" },
  { key: "campus_movement.pass.expired", module: "campus_movement", description: "Pass auto-expired" },
  { key: "campus_movement.pass.override", module: "campus_movement", description: "Emergency/allowance override applied to a pass" },
  { key: "campus_movement.gate.exit", module: "campus_movement", description: "Gate exit scanned" },
  { key: "campus_movement.gate.return", module: "campus_movement", description: "Gate return scanned" },
  { key: "campus_movement.shift.created", module: "campus_movement", description: "Guard shift created" },
  { key: "campus_movement.shift.started", module: "campus_movement", description: "Guard shift started" },
  { key: "campus_movement.shift.ended", module: "campus_movement", description: "Guard shift ended" },
  { key: "campus_movement.emergency.declared", module: "campus_movement", description: "Emergency declared" },
  { key: "campus_movement.emergency.resolved", module: "campus_movement", description: "Emergency resolved" },
  // admin.* (17)
  { key: "admin.user.invite_sent", module: "admin", description: "Account activation invite sent" },
  { key: "admin.users.invites_bulk_sent", module: "admin", description: "Bulk account activation invites sent" },
  { key: "admin.user.rejected", module: "admin", description: "Pending registration rejected" },
  { key: "admin.user.created", module: "admin", description: "Institution user created" },
  { key: "admin.user.updated", module: "admin", description: "Institution user updated" },
  { key: "admin.user.deactivated", module: "admin", description: "Institution user deactivated" },
  { key: "admin.user.reactivated", module: "admin", description: "Institution user reactivated" },
  { key: "admin.students.imported", module: "admin", description: "Bulk student import" },
  { key: "admin.gate.created", module: "admin", description: "Gate created" },
  { key: "admin.gate.updated", module: "admin", description: "Gate updated" },
  { key: "admin.department.created", module: "admin", description: "Department created" },
  { key: "admin.department.updated", module: "admin", description: "Department updated" },
  { key: "admin.reason.created", module: "admin", description: "Pass reason created" },
  { key: "admin.reason.updated", module: "admin", description: "Pass reason updated" },
  { key: "admin.allowance_policy.updated", module: "admin", description: "Allowance policy updated" },
  { key: "admin.institution_config.updated", module: "admin", description: "Institution config updated" },
  { key: "admin.academic_calendar.updated", module: "admin", description: "Academic calendar updated" },
  // platform.* (9)
  { key: "platform.institution.created", module: "platform", description: "Institution created (platform)" },
  { key: "platform.institution.status_changed", module: "platform", description: "Institution status changed" },
  { key: "platform.support_grant.created", module: "platform", description: "Support grant created" },
  { key: "platform.support_grant.activated", module: "platform", description: "Support grant activated" },
  { key: "platform.support_grant.accessed", module: "platform", description: "Tenant data accessed under a support grant" },
  { key: "platform.support_grant.revoked", module: "platform", description: "Support grant revoked" },
  { key: "platform.support_grant.expired", module: "platform", description: "Support grant expired" },
  { key: "platform.mfa.enrolled", module: "platform", description: "Platform MFA enrolled" },
  { key: "platform.mfa.step_up", module: "platform", description: "Platform MFA step-up assertion" },
  { key: "platform.module.entitled", module: "platform", description: "Platform granted a module entitlement to an institution" },
  { key: "platform.module.revoked", module: "platform", description: "Platform revoked a module entitlement" },
  // admin.module.* (2)
  { key: "admin.module.activated", module: "admin", description: "Institution activated a module" },
  { key: "admin.module.suspended", module: "admin", description: "Institution suspended a module" },
  // academics.* (11)
  { key: "academics.session.created", module: "academics", description: "Academic session created" },
  { key: "academics.session.updated", module: "academics", description: "Academic session updated" },
  { key: "academics.session.activated", module: "academics", description: "Academic session activated" },
  { key: "academics.session.closed", module: "academics", description: "Academic session closed" },
  { key: "academics.term.created", module: "academics", description: "Academic term created" },
  { key: "academics.term.updated", module: "academics", description: "Academic term updated" },
  { key: "academics.term.activated", module: "academics", description: "Academic term activated" },
  { key: "academics.term.closed", module: "academics", description: "Academic term closed" },
  { key: "academics.program.created", module: "academics", description: "Academic program created" },
  { key: "academics.program.updated", module: "academics", description: "Academic program updated" },
  { key: "academics.calendar.updated", module: "academics", description: "Academic calendar entry created, updated or deleted" },
  // students.* (8) — Phase 2 SIS student lifecycle
  { key: "students.student.created", module: "students", description: "Student record created" },
  { key: "students.student.updated", module: "students", description: "Student permitted profile fields updated" },
  { key: "students.student.program_assigned", module: "students", description: "Student assigned a structured program" },
  { key: "students.student.enrolled", module: "students", description: "Student enrolled into a session/term" },
  { key: "students.student.promoted", module: "students", description: "Student promoted (term/semester advanced)" },
  { key: "students.student.transferred", module: "students", description: "Student transferred (department/program changed)" },
  { key: "students.student.deactivated", module: "students", description: "Student archived via status change" },
  { key: "students.student.imported", module: "students", description: "Bulk student import (SIS model)" },
  // classes.* (18) — Phase 3 Class & Course Management mutations (past-tense)
  { key: "classes.course.created", module: "classes", description: "Course created" },
  { key: "classes.course.updated", module: "classes", description: "Course updated" },
  { key: "classes.subject.created", module: "classes", description: "Subject created" },
  { key: "classes.subject.updated", module: "classes", description: "Subject updated" },
  { key: "classes.section.created", module: "classes", description: "Class section created" },
  { key: "classes.section.updated", module: "classes", description: "Class section updated" },
  { key: "classes.enrollment.enrolled", module: "classes", description: "Student enrolled into a class section" },
  { key: "classes.enrollment.dropped", module: "classes", description: "Student dropped from a class section" },
  { key: "classes.faculty.profile_created", module: "classes", description: "Faculty profile created" },
  { key: "classes.faculty.assigned", module: "classes", description: "Faculty assigned to a subject/section" },
  { key: "classes.faculty.substituted", module: "classes", description: "Faculty substituted (reassignment, prior assignment ended)" },
  { key: "classes.faculty.unassigned", module: "classes", description: "Faculty assignment ended (unassigned)" },
  { key: "classes.timetable.created", module: "classes", description: "Timetable created" },
  { key: "classes.timetable.published", module: "classes", description: "Timetable published" },
  { key: "classes.timetable.archived", module: "classes", description: "Timetable archived" },
  { key: "classes.scheduled_class.added", module: "classes", description: "Scheduled class added to a timetable" },
  { key: "classes.scheduled_class.updated", module: "classes", description: "Scheduled class updated" },
  { key: "classes.scheduled_class.cancelled", module: "classes", description: "Scheduled class cancelled" },
  // attendance.* (9) — Phase 4 Attendance mutations (past-tense)
  { key: "attendance.session.opened", module: "attendance", description: "AttendanceSession created (OPEN)" },
  { key: "attendance.records.marked", module: "attendance", description: "Records marked/updated inside an OPEN/SUBMITTED session" },
  { key: "attendance.session.submitted", module: "attendance", description: "Session OPEN -> SUBMITTED" },
  { key: "attendance.session.finalized", module: "attendance", description: "Session SUBMITTED -> FINALIZED" },
  { key: "attendance.correction.requested", module: "attendance", description: "Correction row created (PENDING)" },
  { key: "attendance.correction.approved", module: "attendance", description: "Correction PENDING -> APPROVED (record rewritten, history row written)" },
  { key: "attendance.correction.rejected", module: "attendance", description: "Correction PENDING -> REJECTED" },
  { key: "attendance.exported", module: "attendance", description: "Attendance export performed" },
  { key: "attendance.low_attendance.alerted", module: "attendance", description: "Low-attendance alert emitted" },
  // library.* (18) — Phase 5 Library circulation mutations (past-tense)
  { key: "library.title.created", module: "library", description: "BookTitle created" },
  { key: "library.title.updated", module: "library", description: "BookTitle bibliographic fields updated" },
  { key: "library.copy.registered", module: "library", description: "BookCopy registered (acquisition)" },
  { key: "library.copy.updated", module: "library", description: "BookCopy shelf/condition updated" },
  { key: "library.copy.withdrawn", module: "library", description: "BookCopy withdrawn from circulation" },
  { key: "library.copy.marked_lost", module: "library", description: "BookCopy marked lost (loan closed)" },
  { key: "library.copy.marked_damaged", module: "library", description: "BookCopy marked damaged" },
  { key: "library.loan.issued", module: "library", description: "Loan issued (copy -> student)" },
  { key: "library.loan.returned", module: "library", description: "Loan returned (copy freed)" },
  { key: "library.loan.renewed", module: "library", description: "Loan renewed (due date extended)" },
  { key: "library.reservation.created", module: "library", description: "Reservation (hold) created on a title" },
  { key: "library.reservation.fulfilled", module: "library", description: "Reservation fulfilled (copy designated)" },
  { key: "library.reservation.cancelled", module: "library", description: "Reservation cancelled" },
  { key: "library.reservation.expired", module: "library", description: "Reservation expired (uncollected hold swept)" },
  { key: "library.fine.created", module: "library", description: "LibraryFine created (rule-driven)" },
  { key: "library.fine.waived", module: "library", description: "LibraryFine waived" },
  { key: "library.fine.paid", module: "library", description: "LibraryFine marked paid" },
  { key: "library.overdue.reminded", module: "library", description: "Overdue reminder emitted to a student" },
  // admissions.* (17) — Phase 6 Admissions mutations (past-tense)
  { key: "admissions.applicant.registered", module: "admissions", description: "Applicant self-registered (User + ACTIVE membership + APPLICANT role)" },
  { key: "admissions.campaign.created", module: "admissions", description: "Admission campaign created" },
  { key: "admissions.campaign.updated", module: "admissions", description: "Admission campaign updated" },
  { key: "admissions.campaign.opened", module: "admissions", description: "Admission campaign opened (DRAFT/CLOSED -> OPEN)" },
  { key: "admissions.campaign.closed", module: "admissions", description: "Admission campaign closed (OPEN -> CLOSED)" },
  { key: "admissions.application.submitted", module: "admissions", description: "Application submitted (DRAFT -> SUBMITTED)" },
  { key: "admissions.application.withdrawn", module: "admissions", description: "Application withdrawn by applicant" },
  { key: "admissions.application.status_changed", module: "admissions", description: "Application status advanced via the state machine" },
  { key: "admissions.application.rejected", module: "admissions", description: "Application rejected" },
  { key: "admissions.application.enrolled", module: "admissions", description: "Application enrolled (create-or-link StudentProfile)" },
  { key: "admissions.document.added", module: "admissions", description: "Application document added" },
  { key: "admissions.document.verified", module: "admissions", description: "Application document verified" },
  { key: "admissions.review.recorded", module: "admissions", description: "Append-only ApplicationReview decision recorded" },
  { key: "admissions.offer.issued", module: "admissions", description: "Admission offer issued" },
  { key: "admissions.offer.accepted", module: "admissions", description: "Admission offer accepted by applicant" },
  { key: "admissions.offer.declined", module: "admissions", description: "Admission offer declined by applicant" },
  { key: "admissions.offer.expired", module: "admissions", description: "Admission offer expired" },
  { key: "admissions.student.access_granted", module: "admissions", description: "STUDENT role granted to an enrolled applicant" },
  // fees.* (16) — Phase 7 Fees & Payments slice 1 mutations (past-tense). No
  // migration mirror (validated in recordAuditEvent). The webhook-level audits
  // that occur before/without a tenant tx (signature rejected, duplicate
  // ignored, module inactive) are written via privilegedPrisma (design §D.13).
  { key: "fees.structure.created", module: "fees", description: "Fee structure created" },
  { key: "fees.structure.updated", module: "fees", description: "Fee structure updated" },
  { key: "fees.component.added", module: "fees", description: "Fee component added to a structure" },
  { key: "fees.charge.posted", module: "fees", description: "Charge posted to a single student" },
  { key: "fees.charges.bulk_posted", module: "fees", description: "Charges bulk-posted by program/session" },
  { key: "fees.payment.order_created", module: "fees", description: "Razorpay order created (PaymentTransaction CREATED)" },
  { key: "fees.payment.signature_verified", module: "fees", description: "Checkout payment signature verified (CREATED -> AUTHORIZED)" },
  { key: "fees.payment.signature_rejected", module: "fees", description: "Checkout payment signature rejected (nothing authoritative written)" },
  { key: "fees.payment.captured", module: "fees", description: "Payment captured via webhook (authoritative)" },
  { key: "fees.payment.failed", module: "fees", description: "Payment marked FAILED (reconciliation)" },
  { key: "fees.payment.reconciled", module: "fees", description: "Stuck transaction reconciled against Razorpay" },
  { key: "fees.receipt.issued", module: "fees", description: "Receipt issued after server-verified capture" },
  { key: "fees.webhook.received", module: "fees", description: "Razorpay webhook received (signature-verified)" },
  { key: "fees.webhook.duplicate_ignored", module: "fees", description: "Duplicate webhook event id ignored (idempotent no-op)" },
  { key: "fees.webhook.signature_rejected", module: "fees", description: "Razorpay webhook HMAC rejected (nothing written)" },
  { key: "fees.webhook.skipped_module_inactive", module: "fees", description: "Webhook skipped: fees module not ACTIVE for the resolved tenant" },
  // fees.* (5) — Phase 7 Fees & Payments slice 7.1 money-OUT + corrections
  // mutations (past-tense). No migration mirror (validated in recordAuditEvent).
  // refund.created webhook acknowledgements reuse fees.webhook.received (NIT-2).
  { key: "fees.concession.posted", module: "fees", description: "Concession/scholarship posted as credit allocations against charges" },
  { key: "fees.refund.requested", module: "fees", description: "Refund requested (Refund row REQUESTED) under step-up" },
  { key: "fees.refund.processed", module: "fees", description: "Refund settled PROCESSED (reversing credits inserted, status recomputed)" },
  { key: "fees.refund.failed", module: "fees", description: "Refund settled FAILED (no reversals; reservation released)" },
  { key: "fees.adjustment.posted", module: "fees", description: "Adjustment posted (waiver/write-off/correction credit or debit)" },
  // exams.* (15) — Phase 8 Examinations & Results slice 8.1 mutations
  // (past-tense). No migration mirror (validated only in recordAuditEvent). Every
  // examination status transition (incl. MARKS_OPEN->MARKS_LOCKED,
  // MARKS_LOCKED->MODERATION, MODERATION->APPROVED) is audited under the single
  // exams.examination.status_changed key with {from,to} metadata — there is NO
  // per-transition key (no exams.marks.locked / exams.moderation.opened /
  // exams.exam.approved). exams.marks.entered is also the key used for the DENIED
  // out-of-scope marks audit (result DENIED).
  { key: "exams.examination.created", module: "examinations", description: "Examination created" },
  { key: "exams.examination.updated", module: "examinations", description: "Examination fields updated" },
  { key: "exams.examination.status_changed", module: "examinations", description: "Examination status advanced via the forward-only lifecycle" },
  { key: "exams.schedule.created", module: "examinations", description: "Exam schedule created (per exam+subject sitting + room)" },
  { key: "exams.schedule.updated", module: "examinations", description: "Exam schedule updated" },
  { key: "exams.candidate.registered", module: "examinations", description: "Candidate registered for an examination" },
  { key: "exams.candidate.allocated", module: "examinations", description: "Candidate(s) allocated to a schedule's room (capacity-aware)" },
  { key: "exams.assessment.created", module: "examinations", description: "Weighted assessment component created" },
  { key: "exams.assessment.updated", module: "examinations", description: "Weighted assessment component updated" },
  { key: "exams.marks.entered", module: "examinations", description: "Marks entered (first write) or an out-of-scope write DENIED" },
  { key: "exams.marks.corrected", module: "examinations", description: "Marks corrected (MARKS_OPEN later edit or a MODERATION correction)" },
  { key: "exams.grading_scheme.created", module: "examinations", description: "Grading scheme (+ bands) created" },
  { key: "exams.grading_scheme.updated", module: "examinations", description: "Grading scheme (+ bands) updated" },
  { key: "exams.results.published", module: "examinations", description: "Results published (new append-only version + immutable snapshots)" },
  { key: "exams.results.exported", module: "examinations", description: "Results exported (XLSX)" },
  // exams.* (4) — Phase 8 slice 8.2 re-evaluation + supersede. Plural-consistent
  // with the 8.1 exams.results.* family. No migration mirror (validated only in
  // recordAuditEvent). Every key is emitted by a route (no dead keys); the
  // migration backfill emits none.
  { key: "exams.reeval.requested", module: "examinations", description: "Student requested re-evaluation of a published result" },
  { key: "exams.reeval.transitioned", module: "examinations", description: "Re-evaluation request advanced ({from,to}) incl. REJECTED" },
  { key: "exams.reeval.remarked", module: "examinations", description: "A marks_records row re-marked under an UNDER_REVIEW re-eval request (CORRECTED history row)" },
  { key: "exams.results.superseded", module: "examinations", description: "Prior published version flipped to SUPERSEDED on re-publication" },
  // faculty.* (8) — Phase 9.1 Faculty Management mutations (past-tense). No
  // migration mirror (validated only in recordAuditEvent). The permission/audit
  // KEY prefix is faculty.*; the module registry key is faculty_management.
  { key: "faculty.qualification.created", module: "faculty_management", description: "Faculty qualification created" },
  { key: "faculty.qualification.updated", module: "faculty_management", description: "Faculty qualification updated (audits the staff action, no field diff)" },
  { key: "faculty.qualification.deleted", module: "faculty_management", description: "Faculty qualification deleted (staff removal of an erroneous record)" },
  { key: "faculty.workload.recomputed", module: "faculty_management", description: "Faculty workload recomputed from ACTIVE assignments + Subject.contactHoursPerWeek" },
  { key: "faculty.workload.updated", module: "faculty_management", description: "Faculty workload updated (nonTeachingHours / override)" },
  { key: "faculty.workload.overallocated", module: "faculty_management", description: "Faculty workload written over the policy max with an explicit override + reason" },
  { key: "faculty.workload_policy.updated", module: "faculty_management", description: "Per-institution faculty workload policy upserted" },
  { key: "faculty.teaching_history.reconciled", module: "faculty_management", description: "Teaching-history ledger reconciled from FacultyAssignment rows (append-only)" },
  // hr.* (15) — Phase 9.2 HR Management mutations (past-tense). No migration
  // mirror (validated only in recordAuditEvent). The permission/audit KEY prefix
  // is hr.*; the module registry key is hr_management. Every key is emitted by a
  // route (no dead keys); DENIED branches reuse the same key with result "DENIED".
  { key: "hr.employee.created", module: "hr_management", description: "Employee record created (also binds the target user to the EMPLOYEE role in-tx)" },
  { key: "hr.employee.updated", module: "hr_management", description: "Employee record updated" },
  { key: "hr.contract.created", module: "hr_management", description: "Employment contract created (incl. the new version of a supersede)" },
  { key: "hr.contract.superseded", module: "hr_management", description: "Prior contract flipped ACTIVE -> SUPERSEDED on replacement" },
  { key: "hr.contract.ended", module: "hr_management", description: "Contract flipped ACTIVE -> ENDED" },
  { key: "hr.leave_policy.updated", module: "hr_management", description: "Leave policy upserted (per institution + leave type)" },
  { key: "hr.leave.requested", module: "hr_management", description: "Leave application created (REQUESTED) by staff or self-service" },
  { key: "hr.leave.approved", module: "hr_management", description: "Leave application REQUESTED -> APPROVED (or DENIED on balance)" },
  { key: "hr.leave.rejected", module: "hr_management", description: "Leave application REQUESTED -> REJECTED" },
  { key: "hr.leave.cancelled", module: "hr_management", description: "Leave application REQUESTED -> CANCELLED (self-cancel)" },
  { key: "hr.shift.created", module: "hr_management", description: "Shift definition created" },
  { key: "hr.shift.updated", module: "hr_management", description: "Shift definition updated" },
  { key: "hr.attendance.recorded", module: "hr_management", description: "Employee attendance recorded (+ append-only history row)" },
  { key: "hr.attendance.corrected", module: "hr_management", description: "Employee attendance corrected (+ append-only history row)" },
  { key: "hr.reports.exported", module: "hr_management", description: "HR report exported (XLSX)" },
  // hostel.* (15) — Phase 9.3 Hostel Management mutations (past-tense). No
  // migration mirror (validated only in recordAuditEvent). The permission/audit
  // KEY prefix and the module registry key are both `hostel`. DENIED decisions
  // (capacity full / already-allocated / capacity-below-occupancy / dest full)
  // reuse the corresponding mutation key with result DENIED.
  { key: "hostel.building.created", module: "hostel", description: "Hostel building created" },
  { key: "hostel.building.updated", module: "hostel", description: "Hostel building updated" },
  { key: "hostel.room.created", module: "hostel", description: "Hostel room created" },
  { key: "hostel.room.updated", module: "hostel", description: "Hostel room updated (DENIED on capacity below current occupancy)" },
  { key: "hostel.allocation.created", module: "hostel", description: "Room allocation created (DENIED on room full / student already allocated / room not accepting)" },
  { key: "hostel.allocation.transferred", module: "hostel", description: "Student transferred between rooms (source TRANSFERRED, new ACTIVE in destination; DENIED on destination full)" },
  { key: "hostel.allocation.vacated", module: "hostel", description: "Room allocation vacated (ACTIVE -> VACATED)" },
  { key: "hostel.checkevent.recorded", module: "hostel", description: "Check-in/out event recorded (append-only)" },
  { key: "hostel.leave.applied", module: "hostel", description: "Student applied for hostel leave (REQUESTED)" },
  { key: "hostel.leave.approved", module: "hostel", description: "Hostel leave approved (REQUESTED -> APPROVED)" },
  { key: "hostel.leave.rejected", module: "hostel", description: "Hostel leave rejected (REQUESTED -> REJECTED)" },
  { key: "hostel.leave.cancelled", module: "hostel", description: "Hostel leave cancelled by the student (REQUESTED -> CANCELLED)" },
  { key: "hostel.maintenance.created", module: "hostel", description: "Maintenance request created (OPEN)" },
  { key: "hostel.maintenance.transitioned", module: "hostel", description: "Maintenance request advanced ({from,to}) incl. CANCELLED/RESOLVED" },
  { key: "hostel.allocation.exported", module: "hostel", description: "Allocation list exported (XLSX)" },
  // transport.* (18) — Phase 9.4 Transport Management mutations (past-tense). No
  // migration mirror (validated only in recordAuditEvent). The permission/audit
  // KEY prefix and the module registry key are both `transport`. DENIED decisions
  // (capacity full / already-enrolled / no active assignment) reuse the
  // corresponding mutation key with result DENIED.
  { key: "transport.vehicle.created", module: "transport", description: "Transport vehicle created" },
  { key: "transport.vehicle.updated", module: "transport", description: "Transport vehicle updated" },
  { key: "transport.driver.created", module: "transport", description: "Transport driver created" },
  { key: "transport.driver.updated", module: "transport", description: "Transport driver updated" },
  { key: "transport.route.created", module: "transport", description: "Transport route created" },
  { key: "transport.route.updated", module: "transport", description: "Transport route updated" },
  { key: "transport.stop.created", module: "transport", description: "Transport route stop created" },
  { key: "transport.stop.updated", module: "transport", description: "Transport route stop updated" },
  { key: "transport.assignment.created", module: "transport", description: "Route assignment created (vehicle+driver -> route)" },
  { key: "transport.assignment.ended", module: "transport", description: "Route assignment ended (ACTIVE -> ENDED)" },
  { key: "transport.enrollment.created", module: "transport", description: "Student enrolled on a route (DENIED on capacity full / already enrolled / no active assignment)" },
  { key: "transport.enrollment.suspended", module: "transport", description: "Transport enrollment suspended (ACTIVE -> SUSPENDED)" },
  { key: "transport.enrollment.ended", module: "transport", description: "Transport enrollment ended (ACTIVE/SUSPENDED -> ENDED)" },
  { key: "transport.schedule.created", module: "transport", description: "Route schedule created" },
  { key: "transport.schedule.updated", module: "transport", description: "Route schedule updated" },
  { key: "transport.maintenance.created", module: "transport", description: "Vehicle maintenance request created (OPEN)" },
  { key: "transport.maintenance.transitioned", module: "transport", description: "Vehicle maintenance request advanced ({from,to}) incl. CANCELLED/RESOLVED" },
  { key: "transport.roster.exported", module: "transport", description: "Transport roster exported (XLSX)" },
  // inventory.* (15) — Phase 9.5 Inventory & Assets Management mutations
  // (past-tense). No migration mirror (validated only in recordAuditEvent). The
  // permission/audit KEY prefix and the module registry key are both `inventory`.
  // DENIED decisions (terminal asset transfer/dispose, insufficient stock) reuse
  // the corresponding mutation key with result DENIED.
  { key: "inventory.category.created", module: "inventory", description: "Asset category created" },
  { key: "inventory.category.updated", module: "inventory", description: "Asset category updated" },
  { key: "inventory.asset.created", module: "inventory", description: "Asset created" },
  { key: "inventory.asset.updated", module: "inventory", description: "Asset updated" },
  { key: "inventory.custody.transferred", module: "inventory", description: "Asset custody transferred (DENIED if asset terminal)" },
  { key: "inventory.maintenance.created", module: "inventory", description: "Asset maintenance request created (OPEN); asset -> IN_MAINTENANCE (DENIED if terminal/already open)" },
  { key: "inventory.maintenance.transitioned", module: "inventory", description: "Maintenance request advanced ({from,to}); asset restored to priorAssetStatus or maintenance-only flip if asset terminal" },
  { key: "inventory.asset.disposed", module: "inventory", description: "Asset disposed/retired (terminal) + disposal record (DENIED if already terminal)" },
  { key: "inventory.stock.received", module: "inventory", description: "Consumable stock RECEIPT recorded" },
  { key: "inventory.stock.issued", module: "inventory", description: "Consumable stock ISSUE recorded (DENIED on insufficient stock)" },
  { key: "inventory.stock.adjusted", module: "inventory", description: "Consumable stock ADJUSTMENT recorded (DENIED on insufficient stock)" },
  { key: "inventory.audit.created", module: "inventory", description: "Stock-take audit session created (OPEN)" },
  { key: "inventory.audit.line_added", module: "inventory", description: "Stock-take audit line appended" },
  { key: "inventory.audit.closed", module: "inventory", description: "Stock-take audit session closed (OPEN -> CLOSED)" },
  { key: "inventory.register.exported", module: "inventory", description: "Asset register exported (XLSX)" },
  // service_requests.* (15) — Phase 9.6 Service Requests Management mutations
  // (past-tense). No migration mirror (validated only in recordAuditEvent). The
  // permission/audit KEY prefix and the module registry key are both
  // `service_requests`. DENIED decisions (illegal transition, frozen field defs,
  // approval-type mismatch, owner/state checks, feedback dup) reuse the
  // corresponding mutation key with result DENIED.
  { key: "service_requests.type.created", module: "service_requests", description: "Service request type created" },
  { key: "service_requests.type.updated", module: "service_requests", description: "Service request type updated" },
  { key: "service_requests.field.created", module: "service_requests", description: "Request type field definition created (DENIED if type has requests)" },
  { key: "service_requests.field.updated", module: "service_requests", description: "Request type field definition updated (DENIED if type has requests)" },
  { key: "service_requests.request.raised", module: "service_requests", description: "Service request raised (OPEN); dueAt = raisedAt + slaTargetHours" },
  { key: "service_requests.request.assigned", module: "service_requests", description: "Service request assigned/reassigned to an agent (DENIED on illegal transition)" },
  { key: "service_requests.request.transitioned", module: "service_requests", description: "Service request lifecycle advanced ({from,to}) (DENIED on illegal/approval-mismatch)" },
  { key: "service_requests.request.resolved", module: "service_requests", description: "Service request resolved (-> RESOLVED) with resolution note" },
  { key: "service_requests.request.approved", module: "service_requests", description: "PENDING_APPROVAL request approved (-> RESOLVED) (DENIED if not pending/approver)" },
  { key: "service_requests.request.rejected", module: "service_requests", description: "PENDING_APPROVAL request rejected (-> REJECTED) (DENIED if not pending/approver)" },
  { key: "service_requests.request.closed", module: "service_requests", description: "RESOLVED request closed (-> CLOSED) (DENIED if not RESOLVED/own)" },
  { key: "service_requests.request.cancelled", module: "service_requests", description: "Service request cancelled (-> CANCELLED) (DENIED on illegal transition/not own OPEN)" },
  { key: "service_requests.comment.added", module: "service_requests", description: "Comment appended to a request activity ledger (DENIED if not own/CLOSED)" },
  { key: "service_requests.feedback.submitted", module: "service_requests", description: "Feedback submitted on own RESOLVED/CLOSED request (DENIED if not terminal/own/dup)" },
  { key: "service_requests.register.exported", module: "service_requests", description: "Service request register exported (XLSX)" },
  // documents.* (11) — Phase 9.7 Document Management mutations (past-tense). No
  // migration mirror (validated only in recordAuditEvent). The permission/audit
  // KEY prefix and the module registry key are both `documents`. DENIED decisions
  // (not-public-by-default visibility, illegal transition, storage failures)
  // reuse the corresponding mutation key with result DENIED. Metadata views
  // (GET /:id) are NOT audited — they are ordinary authorized reads.
  { key: "documents.document.created", module: "documents", description: "Document created (metadata row + v1 version)" },
  { key: "documents.version.uploaded", module: "documents", description: "New document version uploaded (append-only version + object; pointer advanced)" },
  { key: "documents.download_url.minted", module: "documents", description: "Short-lived signed download URL minted after the ownership-or-grant check (+ access-log row)" },
  { key: "documents.grant.created", module: "documents", description: "Access grant created (to a user or a department; READ|MANAGE)" },
  { key: "documents.grant.revoked", module: "documents", description: "Access grant revoked (stops future signed-URL mints)" },
  { key: "documents.retention_policy.upserted", module: "documents", description: "Retention policy created or updated" },
  { key: "documents.document.archived", module: "documents", description: "Document archived (ACTIVE -> ARCHIVED)" },
  { key: "documents.document.unarchived", module: "documents", description: "Document un-archived (ARCHIVED -> ACTIVE)" },
  { key: "documents.document.purge_requested", module: "documents", description: "Document marked for purge (-> PURGE_PENDING)" },
  { key: "documents.purged", module: "documents", description: "Document purged (every version blob deleted via adapter; -> PURGED terminal, metadata tombstone retained)" },
  { key: "documents.report.exported", module: "documents", description: "Document management report exported (XLSX)" },
  // notices.* (10) — Notice board mutations (past-tense). No migration mirror
  // (validated only in recordAuditEvent). The audit KEY prefix is `notices`; the
  // module registry key is `notice_board`. DENIED decisions (posting-scope
  // refusals) reuse the corresponding mutation key with result DENIED.
  { key: "notices.notice.created", module: "notice_board", description: "Notice draft created" },
  { key: "notices.notice.updated", module: "notice_board", description: "Notice edited (draft/scheduled fields, or a typo-level post-publish title/body fix, pin or expiry change)" },
  { key: "notices.notice.scheduled", module: "notice_board", description: "Notice scheduled for a future publish time" },
  { key: "notices.notice.unscheduled", module: "notice_board", description: "Scheduled notice returned to DRAFT" },
  { key: "notices.notice.publish_requested", module: "notice_board", description: "Publish claimed; recipient snapshot and fan-out started" },
  { key: "notices.notice.published", module: "notice_board", description: "Fan-out completed (recipient count recorded)" },
  { key: "notices.notice.publish_failed", module: "notice_board", description: "Publishing failed or stalled (scope lost, empty audience, expiry, attempts exhausted)" },
  { key: "notices.notice.withdrawn", module: "notice_board", description: "Notice withdrawn (hidden from boards; nothing further sent)" },
  { key: "notices.attachment.added", module: "notice_board", description: "Attachment uploaded to a draft/scheduled notice" },
  { key: "notices.attachment.removed", module: "notice_board", description: "Attachment removed from a draft/scheduled notice" },
  // guardians.* (5) - Guardian link administration (past-tense). No migration
  // mirror. Metadata never contains email or DOB. There is deliberately no
  // link.denied action: an unknown or other-tenant studentId gets a plain 404.
  { key: "guardians.link.created", module: "guardians", description: "Guardian linked to a student" },
  { key: "guardians.link.revoked", module: "guardians", description: "Guardian link revoked" },
  { key: "guardians.account.created", module: "guardians", description: "Guardian account created while adding a link" },
  { key: "guardians.invite.sent", module: "guardians", description: "Guardian activation invite sent" },
  { key: "guardians.setting.changed", module: "guardians", description: "Adult-student movement sharing setting changed (metadata from/to)" },
] as const satisfies readonly AuditActionDef[];

export type AuditActionKey = (typeof AUDIT_ACTIONS)[number]["key"];
export const AUDIT_ACTION_KEYS: readonly AuditActionKey[] = AUDIT_ACTIONS.map((a) => a.key);
export const AUDIT_ACTION_KEY_SET: ReadonlySet<string> = new Set<string>(AUDIT_ACTION_KEYS);

/**
 * The live `AuditAction` Prisma enum (28 values, verified in schema.prisma)
 * mirrored as a string-literal union so LEGACY_AUDIT_ACTION_MAP is exhaustively
 * type-checked WITHOUT importing @prisma/client into @campusgate/shared.
 */
export type LegacyAuditAction =
  | "PASS_REQUESTED"
  | "PASS_APPROVED"
  | "PASS_REJECTED"
  | "PASS_CANCELLED"
  | "PASS_REVOKED"
  | "PASS_EXPIRED"
  | "GATE_EXIT"
  | "GATE_RETURN"
  | "SHIFT_CREATED"
  | "SHIFT_STARTED"
  | "SHIFT_ENDED"
  | "EMERGENCY_DECLARED"
  | "EMERGENCY_RESOLVED"
  | "EMERGENCY_OVERRIDE"
  | "USER_CREATED"
  | "USER_UPDATED"
  | "USER_DEACTIVATED"
  | "USER_REACTIVATED"
  | "GATE_CREATED"
  | "GATE_UPDATED"
  | "DEPARTMENT_CREATED"
  | "DEPARTMENT_UPDATED"
  | "REASON_CREATED"
  | "REASON_UPDATED"
  | "BULK_IMPORT"
  | "ALLOWANCE_POLICY_UPDATED"
  | "INSTITUTION_CONFIG_UPDATED"
  | "ACADEMIC_CALENDAR_UPDATED";

/**
 * Full legacy enum → new catalogue-key mapping (design §4.4). Every one of the
 * 28 `AuditAction` enum values maps to exactly one AuditActionKey. Note the two
 * previously-ambiguous cases, now pinned:
 *   - EMERGENCY_OVERRIDE → campus_movement.pass.override
 *   - SHIFT_*            → campus_movement.shift.*
 */
export const LEGACY_AUDIT_ACTION_MAP: Record<LegacyAuditAction, AuditActionKey> = {
  PASS_REQUESTED: "campus_movement.pass.requested",
  PASS_APPROVED: "campus_movement.pass.approved",
  PASS_REJECTED: "campus_movement.pass.rejected",
  PASS_CANCELLED: "campus_movement.pass.cancelled",
  PASS_REVOKED: "campus_movement.pass.revoked",
  PASS_EXPIRED: "campus_movement.pass.expired",
  GATE_EXIT: "campus_movement.gate.exit",
  GATE_RETURN: "campus_movement.gate.return",
  SHIFT_CREATED: "campus_movement.shift.created",
  SHIFT_STARTED: "campus_movement.shift.started",
  SHIFT_ENDED: "campus_movement.shift.ended",
  EMERGENCY_DECLARED: "campus_movement.emergency.declared",
  EMERGENCY_RESOLVED: "campus_movement.emergency.resolved",
  EMERGENCY_OVERRIDE: "campus_movement.pass.override",
  USER_CREATED: "admin.user.created",
  USER_UPDATED: "admin.user.updated",
  USER_DEACTIVATED: "admin.user.deactivated",
  USER_REACTIVATED: "admin.user.reactivated",
  BULK_IMPORT: "admin.students.imported",
  GATE_CREATED: "admin.gate.created",
  GATE_UPDATED: "admin.gate.updated",
  DEPARTMENT_CREATED: "admin.department.created",
  DEPARTMENT_UPDATED: "admin.department.updated",
  REASON_CREATED: "admin.reason.created",
  REASON_UPDATED: "admin.reason.updated",
  ALLOWANCE_POLICY_UPDATED: "admin.allowance_policy.updated",
  INSTITUTION_CONFIG_UPDATED: "admin.institution_config.updated",
  ACADEMIC_CALENDAR_UPDATED: "admin.academic_calendar.updated",
};
